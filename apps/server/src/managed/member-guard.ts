/**
 * The second check on every op a member's session runs (docs/decisions/members-channels.md). The allowlist decides first
 * which ops exist for a member at all (`MEMBER_SESSION_OPS`, and for an admin `ADMIN_SESSION_OPS` too); this looks at
 * each one's input: the conversation, message, thread or file it names must be a channel's the member sees
 * (`channels/access.ts`: never an archived one for a member, every one for an admin), a change to a message only to
 * their own, an upload only theirs in a channel. Ops about the member's own account (profile,
 * preferences, devices, pushes, passkeys) are scoped to it by their handlers already. An op without a rule here is refused, so a
 * new member op can't run unchecked.
 *
 * Anything that isn't a channel's answers “not found”, as for an id that doesn't exist: a member can't probe for the
 * owner's rooms.
 */
import { HouseTileRef, type HouseViewer } from '@whombat/core';
import {
  ADMIN_SESSION_OPS,
  type AdminSessionOp,
  type MemberSessionOp,
  memberSessionOp,
} from '@whombat/protocol/session';
import { and, eq, or } from 'drizzle-orm';
import { seesChannel } from '../channels/access';
import { attachments, burrows, conversations, houseRooms, houses, messages } from '../db/schema/index';
import { memberMayOpenHouseAlert } from '../house/alerts';
import { canMemberSeeHouseCapability, canMemberSeeHouseHistory } from '../house/history-reads';
import {
  assertTilesVisibleToViewer,
  houseViewerFor,
  loadDeviceVisibility,
  memberPinnableScenes,
  protocolKnowsHouseMembers,
  protocolKnowsHouseScenesFor,
} from '../house/index';
import { ApiError, notFound } from '../lib/errors';
import { loadPrincipalRow } from '../read/principals';
import type { Services } from '../services';
import type { MemberSession } from './trust';

type Input = { params?: unknown; query?: unknown; body?: unknown };
type Rule = (g: Guard, input: Input) => Promise<void>;

const fields = (v: unknown): Record<string, unknown> =>
  v !== null && typeof v === 'object' ? (v as Record<string, unknown>) : {};
const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);

/** The checks of one request, for one member. */
class Guard {
  constructor(
    readonly services: Services,
    readonly member: MemberSession,
    readonly protocolMinor?: number,
  ) {}

  /** The conversation, when it is a channel of the member's Whombat they see; else “not found”. */
  async channel(conversationId: unknown): Promise<{ id: string }> {
    const id = str(conversationId);
    if (!id) throw notFound('Channel');
    const [row] = await this.services.db
      .select({
        id: conversations.id,
        burrowId: conversations.burrowId,
        kind: conversations.kind,
        chatArchivedAt: conversations.chatArchivedAt,
        channelVisibility: conversations.channelVisibility,
      })
      .from(conversations)
      .where(eq(conversations.id, id));
    if (!row || row.burrowId !== this.member.burrowId) throw notFound('Channel');
    const viewer = {
      principalId: this.member.principalId,
      role: this.member.admin ? ('admin' as const) : ('member' as const),
    };
    if (!(await seesChannel(this.services.db, viewer, row))) throw notFound('Channel');
    return { id: row.id };
  }

  /** The message, when it is in a channel the member sees (and in `conversationId` when given); else “not found”. */
  async message(messageId: unknown, conversationId?: string): Promise<{ id: string; authorId: string }> {
    const id = str(messageId);
    if (!id) throw notFound('Message');
    const [row] = await this.services.db
      .select({ id: messages.id, conversationId: messages.conversationId, authorId: messages.authorId })
      .from(messages)
      .where(eq(messages.id, id));
    if (!row || (conversationId !== undefined && row.conversationId !== conversationId))
      throw notFound('Message');
    try {
      await this.channel(row.conversationId);
    } catch {
      throw notFound('Message');
    }
    return { id: row.id, authorId: row.authorId };
  }

  /** The member's own message in a channel they see. */
  async ownMessage(messageId: unknown): Promise<void> {
    const row = await this.message(messageId);
    if (row.authorId !== this.member.principalId)
      throw new ApiError('forbidden', 'You can change only your own messages.');
  }

  /** A file the member uploaded for a channel they see and hasn't sent yet (in `conversationId` when given). */
  async ownUpload(attachmentId: unknown, conversationId?: string): Promise<void> {
    const id = str(attachmentId);
    if (!id) throw notFound('Upload');
    const [row] = await this.services.db
      .select({
        uploadedById: attachments.uploadedById,
        conversationId: attachments.conversationId,
        messageId: attachments.messageId,
        burrowId: attachments.burrowId,
      })
      .from(attachments)
      .where(eq(attachments.id, id));
    if (
      !row ||
      row.burrowId !== this.member.burrowId ||
      row.uploadedById !== this.member.principalId ||
      row.messageId !== null ||
      !row.conversationId ||
      (conversationId !== undefined && row.conversationId !== conversationId)
    )
      throw notFound('Upload');
    try {
      await this.channel(row.conversationId);
    } catch {
      throw notFound('Upload');
    }
  }

  /** Confirms the `:burrow` parameter names this member's own Whombat (by id or slug); else “not found”. */
  async houseBurrow(burrowParam: unknown): Promise<string> {
    const raw = str(burrowParam);
    if (!raw) throw notFound('House');
    if (raw === this.member.burrowId) return this.member.burrowId;
    const [row] = await this.services.db
      .select({ id: burrows.id })
      .from(burrows)
      .where(and(eq(burrows.id, this.member.burrowId), or(eq(burrows.id, raw), eq(burrows.slug, raw))));
    if (!row) throw notFound('House');
    return row.id;
  }

  /**
   * Resolves the member's House viewer when their app knows House for members and the owner granted them `see`;
   * anything else answers plain “not found”.
   */
  async house(burrowParam?: unknown): Promise<{ houseId: string; burrowId: string; viewer: HouseViewer }> {
    const burrowId = burrowParam !== undefined ? await this.houseBurrow(burrowParam) : this.member.burrowId;
    if (!protocolKnowsHouseMembers(this.protocolMinor)) throw notFound('House');
    const principal = await loadPrincipalRow(this.services.db, this.member.principalId);
    if (!principal || principal.burrowId !== burrowId) throw notFound('House');
    const viewer = await houseViewerFor(
      this.services.db,
      { burrow: { id: burrowId }, principal },
      this.protocolMinor,
    );
    if (!viewer) throw notFound('House');
    const [house] = await this.services.db
      .select({ id: houses.id })
      .from(houses)
      .where(eq(houses.burrowId, burrowId));
    if (!house) throw notFound('House');
    return { houseId: house.id, burrowId, viewer };
  }

  /** A member's app learns scenes later than the owner's; an older one gets plain “not found”. */
  houseScenes(): void {
    if (!protocolKnowsHouseScenesFor({ memberAccess: this.member.access }, this.protocolMinor)) {
      throw notFound('House');
    }
  }

  /** Confirms a room id belongs to `houseId`; else “not found”. */
  async houseRoom(houseId: string, roomId: unknown): Promise<string> {
    const id = str(roomId);
    if (!id) throw notFound('Room');
    const [room] = await this.services.db
      .select({ id: houseRooms.id })
      .from(houseRooms)
      .where(and(eq(houseRooms.id, id), eq(houseRooms.houseId, houseId)));
    if (!room) throw notFound('Room');
    return room.id;
  }

  /** Confirms a device (and optional capability) is visible to this member; else “not found”. */
  async houseDevice(
    houseId: string,
    viewer: HouseViewer,
    deviceId: unknown,
    capabilityId?: unknown,
  ): Promise<void> {
    const id = str(deviceId);
    if (!id) throw notFound('Device');
    const loaded = await loadDeviceVisibility(this.services.db, houseId, id, viewer);
    if (!loaded?.visible) throw notFound('Device');
    if (capabilityId !== undefined) {
      const capId = str(capabilityId);
      if (!capId || !loaded.visibleCapIds.has(capId)) throw notFound('Device');
    }
  }
}

const params = (i: Input) => fields(i.params);
const body = (i: Input) => fields(i.body);

/** Nothing to check on the input: the op works on the member's own account, or on what every member sees. */
const ownAccount: Rule = async () => {};
/** A channel named in the path. */
const inChannel: Rule = async (g, i) => {
  await g.channel(params(i).conversationId);
};
/** A thread of a channel named in the path: the channel, and its root a message in it. */
const inChannelThread: Rule = async (g, i) => {
  const { id } = await g.channel(params(i).conversationId);
  await g.message(params(i).rootId, id);
};
/** A message of a channel named in the path. */
const onChannelMessage: Rule = async (g, i) => {
  await g.message(params(i).messageId);
};

/**
 * Each member op's rule. Typed by the list itself, so adding an op to `MEMBER_SESSION_OPS` without a rule here doesn't
 * build; `guardMemberOp` refuses one all the same.
 */
export const MEMBER_GUARD_RULES: Readonly<Record<MemberSessionOp, Rule>> = {
  // The channels list: the ones the member sees that aren't archived (an archived channel is the owner's and the
  // admins' to look back on).
  'channels.list': async (g, i) => {
    const archived = fields(i.query).archived;
    if ((archived === true || archived === 'true') && !g.member.admin)
      throw new ApiError('not_allowed', 'Only the owner and admins see archived channels.');
  },
  // Everyone a channel's messages can come from: names and faces only.
  'channels.people': ownAccount,
  'channels.threads': inChannel,
  'channels.unread': inChannel,
  'channels.readThread': async (g, i) => {
    await inChannelThread(g, i);
    const messageId = body(i).messageId;
    if (messageId !== undefined) await g.message(messageId, str(params(i).conversationId) ?? undefined);
  },
  'channels.markUnread': inChannelThread,
  'channels.settle': inChannelThread,
  // What they hear about a channel they see: their own choice, nobody else's.
  'channels.setNotify': inChannel,
  'messages.list': inChannel,
  'messages.thread': onChannelMessage,
  'messages.get': onChannelMessage,
  'messages.send': async (g, i) => {
    const { id } = await g.channel(params(i).conversationId);
    const b = body(i);
    if (b.threadRootId !== undefined) await g.message(b.threadRootId, id);
    if (b.question !== undefined) await g.message(b.question, id);
    const files = Array.isArray(b.attachmentIds) ? b.attachmentIds : [];
    for (const attachmentId of files) await g.ownUpload(attachmentId, id);
  },
  'messages.edit': async (g, i) => g.ownMessage(params(i).messageId),
  'messages.delete': async (g, i) => g.ownMessage(params(i).messageId),
  'messages.react': onChannelMessage,
  // “More detail” under the assistant's reply in a channel: the assistant posts it there.
  'messages.more': onChannelMessage,
  // Ignoring the assistant's question in a channel: anyone there could have answered it.
  'messages.ignore': onChannelMessage,
  'uploads.create': async (g, i) => {
    await g.channel(body(i).conversationId);
  },
  'uploads.discard': async (g, i) => g.ownUpload(params(i).attachmentId),
  'me.get': ownAccount,
  'me.getPreferences': ownAccount,
  'me.updatePreferences': ownAccount,
  'me.updateProfile': ownAccount,
  'me.setAvatar': ownAccount,
  'devices.register': ownAccount,
  'devices.update': ownAccount,
  'devices.remove': ownAccount,
  'endpoints.list': ownAccount,
  'endpoints.rename': ownAccount,
  'endpoints.revoke': ownAccount,
  // A link for one more device of the member's own account (the trust service makes it for the caller's account).
  'enroll.link.create': ownAccount,
  // Asking again to join after a lost answer: the service answers only the enrollment of the caller's own key.
  'enroll.invite.accept': ownAccount,
  'push.handles.set': ownAccount,
  'push.handles.clear': ownAccount,
  'push.token.set': ownAccount,
  'push.token.clear': ownAccount,
  // Checked on its answer: only a notification about a channel opens anything (`memberPushTarget`).
  'push.resolve': ownAccount,
  // What their own device has on screen: a view of something they don't hear about holds nothing back.
  'viewing.set': ownAccount,
  'health.get': ownAccount,
  'devices.vapidKey': ownAccount,
  'devices.reportErrors': ownAccount,
  // Their own passkeys: each handler works on the caller's account only (made, linked, listed and removed as theirs),
  // and a member's passkey arms no backup and is never declared to control.
  'personalPasskey.begin': ownAccount,
  'personalPasskey.register': ownAccount,
  'personalPasskey.record': ownAccount,
  'personalPasskey.link': ownAccount,
  'passkeys.list': ownAccount,
  'passkey.remove': ownAccount,
  // Whombat House: the member's own Whombat only, projected by their permissions; anything hidden answers “not found”.
  'house.status': async (g, i) => {
    await g.houseBurrow(params(i).burrow);
  },
  'house.overview': async (g, i) => {
    await g.house(params(i).burrow);
  },
  'house.room': async (g, i) => {
    const { houseId } = await g.house(params(i).burrow);
    await g.houseRoom(houseId, params(i).roomId);
  },
  'house.device': async (g, i) => {
    const { houseId, viewer } = await g.house(params(i).burrow);
    await g.houseDevice(houseId, viewer, params(i).deviceId);
  },
  'house.watch': async (g, i) => {
    const roomId = fields(i).roomId;
    if (roomId === null || roomId === undefined) return;
    const { houseId } = await g.house();
    await g.houseRoom(houseId, roomId);
  },
  'house.act': async (g, i) => {
    const { houseId, viewer } = await g.house(params(i).burrow);
    const b = body(i);
    await g.houseDevice(houseId, viewer, b.deviceId, b.capabilityId);
  },
  'house.door': async (g, i) => {
    const { houseId, viewer } = await g.house(params(i).burrow);
    const b = body(i);
    await g.houseDevice(houseId, viewer, b.deviceId, b.capabilityId);
  },
  'house.forYou.set': async (g, i) => {
    const { houseId, burrowId, viewer } = await g.house(params(i).burrow);
    const parsed = HouseTileRef.array().safeParse(body(i).tiles);
    if (!parsed.success) throw notFound('House');
    // Scenes only from an app that runs them for members, and only the ones they may run.
    if (parsed.data.some((t) => t.kind === 'scene')) g.houseScenes();
    const scenes = await memberPinnableScenes(g.services, burrowId, viewer, parsed.data);
    await assertTilesVisibleToViewer(g.services.db, houseId, viewer, parsed.data, scenes);
  },
  // Presence reads and writes only the member's own Home/Away (the command takes no one else's); People shows only
  // what their permissions allow.
  'house.presence': async (g, i) => {
    await g.house(params(i).burrow);
  },
  'house.presence.set': async (g, i) => {
    await g.house(params(i).burrow);
  },
  // A presence-only key for the member's own phone, in a house they see; the handler checks sharing.
  'house.presence.reporter.set': async (g, i) => {
    await g.house(fields(i).burrow);
  },
  // A still needs a camera the member may see: the handler checks the `cameras` permission and the camera's device
  // the same way a room projects it, and answers “not found” for anything hidden.
  'house.image': async (g, i) => {
    await g.house(params(i).burrow);
  },
  // House history and energy reads (session minor 59): require House `see` permission, and `house.history`
  // further verifies the member may see the named capability (answering `not_found` otherwise).
  'house.history': async (g, i) => {
    const capId = str(params(i).capabilityId);
    if (!capId || !(await canMemberSeeHouseCapability(g.services, g.member, capId))) {
      throw notFound('Capability');
    }
  },
  'house.energy': async (g) => {
    if (!(await canMemberSeeHouseHistory(g.services, g.member))) {
      throw notFound('House');
    }
  },
  // Scenes: the handlers list and run only scenes whose every action the member may see and use, the same way a room
  // projects them; changing or removing one stays the owner's.
  'house.scenes': async (g, i) => {
    g.houseScenes();
    const { houseId } = await g.house(params(i).burrow);
    const roomId = fields(i.query).roomId;
    if (roomId !== undefined && roomId !== null) await g.houseRoom(houseId, roomId);
  },
  'house.scene.run': async (g, i) => {
    g.houseScenes();
    await g.house(params(i).burrow);
  },
};

/**
 * Each admin op's rule, besides the member's. Who may do what of these is the handlers' to decide again (the commands
 * and the members service refuse a plain member and what only the owner does), so these check what the input names.
 */
export const ADMIN_GUARD_RULES: Readonly<Record<AdminSessionOp, Rule>> = {
  // A new channel names nothing yet; who it shows to is checked by the command.
  'channels.create': ownAccount,
  // Every channel, archived ones too: an admin sees them all.
  'channels.update': inChannel,
  // The people of the admin's own Whombat: the members service reads them for the caller's burrow only.
  'members.list': ownAccount,
  'members.invite': ownAccount,
  'members.withdrawInvite': ownAccount,
  'members.setChannels': ownAccount,
};

const ADMIN_OPS: ReadonlySet<string> = new Set(ADMIN_SESSION_OPS);

/**
 * Checks one op a member's session runs, with its parsed input; throws the refusal. Anything not on the member list (or
 * for an admin the admin list), or without a rule, is refused, the enrollment channel's ops too.
 */
export async function guardMemberOp(
  services: Services,
  member: MemberSession,
  spec: { op: string; channel: string },
  input: unknown,
  protocolMinor?: number,
): Promise<void> {
  const rule = memberSessionOp(spec.op)
    ? MEMBER_GUARD_RULES[spec.op as MemberSessionOp]
    : member.admin && ADMIN_OPS.has(spec.op)
      ? ADMIN_GUARD_RULES[spec.op as AdminSessionOp]
      : undefined;
  if (!rule) throw new ApiError('not_found', `No operation ${spec.op}.`);
  await rule(new Guard(services, member, protocolMinor), fields(input) as Input);
}

/**
 * Where a member's notification tap opens: a message in a channel they see, the channel itself,
 * or a House alert when they hold `see` and `alerts`. Anything else answers the same “not found”
 * as a ref that doesn't exist.
 */
export async function memberPushTarget<
  T extends { link: { type: string; messageId?: string; id?: string; roomId?: string } },
>(services: Services, member: MemberSession, target: T): Promise<T> {
  const g = new Guard(services, member);
  const nothing = () => new ApiError('not_found', 'Nothing to open for this notification.');
  try {
    if (target.link.type === 'message') await g.message(target.link.messageId);
    else if (target.link.type === 'chat') await g.channel(target.link.id);
    else if (target.link.type === 'house') {
      if (!(await memberMayOpenHouseAlert(services, member, target.link.roomId))) throw nothing();
    } else throw nothing();
  } catch {
    throw nothing();
  }
  return target;
}
