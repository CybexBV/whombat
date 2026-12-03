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
import {
  ADMIN_SESSION_OPS,
  type AdminSessionOp,
  type MemberSessionOp,
  memberSessionOp,
} from '@whombat/protocol/session';
import { eq } from 'drizzle-orm';
import { seesChannel } from '../channels/access';
import { attachments, conversations, messages } from '../db/schema/index';
import { canMemberSeeHouseCapability, canMemberSeeHouseHistory } from '../house/history-reads';
import { ApiError, notFound } from '../lib/errors';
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
  // House history and energy reads (provisional minor 53): require House `see` permission, and `house.history`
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
): Promise<void> {
  const rule = memberSessionOp(spec.op)
    ? MEMBER_GUARD_RULES[spec.op as MemberSessionOp]
    : member.admin && ADMIN_OPS.has(spec.op)
      ? ADMIN_GUARD_RULES[spec.op as AdminSessionOp]
      : undefined;
  if (!rule) throw new ApiError('not_found', `No operation ${spec.op}.`);
  await rule(new Guard(services, member), fields(input) as Input);
}

/**
 * Where a member's notification tap opens, when it is about a channel: a message in one, or the channel itself.
 * Anything else answers the same “not found” as a ref that doesn't exist.
 */
export async function memberPushTarget<T extends { link: { type: string; messageId?: string; id?: string } }>(
  services: Services,
  member: MemberSession,
  target: T,
): Promise<T> {
  const g = new Guard(services, member);
  const nothing = () => new ApiError('not_found', 'Nothing to open for this notification.');
  try {
    if (target.link.type === 'message') await g.message(target.link.messageId);
    else if (target.link.type === 'chat') await g.channel(target.link.id);
    else throw nothing();
  } catch {
    throw nothing();
  }
  return target;
}
