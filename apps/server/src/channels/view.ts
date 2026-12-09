/**
 * Channels as people see them (docs/decisions/members-channels.md): conversations of kind `channel`, open to everyone
 * on the Whombat or only to the members picked, with each viewer's own unread threads and mentions, and the people their
 * messages come from. Who sees which channel is `./access.ts`. Reads only; the changes are `./commands.ts`.
 */
import {
  type Channel,
  type ChannelPerson,
  type ChannelThread,
  type ChatThread,
  HUMAN_TONES,
  initialsOf,
  type NotifyLevel,
} from '@whombat/core';
import { and, asc, eq, isNotNull, isNull, or } from 'drizzle-orm';
import type { ThreadPlace } from '../chats/read';
import { workingRooms } from '../chats/thread-state';
import type { Db, Tx } from '../db/client';
import { conversations, principals } from '../db/schema/index';
import { type Standing, standingIn } from '../domain/people-on-whombat';
import { thePerson } from '../domain/the-person';
import { notFound } from '../lib/errors';
import { iso, isoOrNull } from '../lib/time';
import { memberReader } from '../members/approval-view';
import { type ConversationRow, loadConversationRow, unreadCounts } from '../read/conversations';
import { loadAgentRow, lookOf, type PrincipalRow, shortName } from '../read/principals';
import {
  type ChannelViewer,
  channelMemberIds,
  channelRoleOf,
  pickedChannelIds,
  seesChannel,
  seesChannelRow,
  viewerOf,
} from './access';
import { CHANNEL_NOTIFY_DEFAULT, viewerChannelLevels } from './notify-levels';

/** The session minor whose apps know channels: older ones are never sent one. */
export const CHANNELS_MINOR = 24;

/** Whether the app that asked knows channels: undefined is the assistant, a test or anything outside an app. */
export function knowsChannels(protocolMinor: number | undefined): boolean {
  return protocolMinor === undefined || protocolMinor >= CHANNELS_MINOR;
}

/** What a channel says besides its row: the viewer's counts, the members picked and whether the assistant works there. */
export interface ChannelExtras {
  unread: number;
  mentions: number;
  memberIds?: readonly string[];
  working?: boolean;
  /** What the viewer hears about it; absent: the default. */
  notify?: NotifyLevel;
}

/** A channel row as the viewer sees it. */
export function toChannel(row: ConversationRow, extras: ChannelExtras): Channel {
  const picked = row.channelVisibility === 'picked';
  return {
    id: row.id,
    slug: row.slug.slice(0, 60),
    name: row.title,
    topic: row.topic,
    assistantListens: row.assistantListens ?? 'mentions',
    archived: row.chatArchivedAt !== null,
    createdAt: iso(row.createdAt),
    lastMessageAt: isoOrNull(row.lastMessageAt),
    unread: extras.unread,
    mentions: extras.mentions,
    visibility: picked ? 'picked' : 'everyone',
    memberIds: picked ? [...(extras.memberIds ?? [])] : [],
    working: extras.working ?? false,
    notify: extras.notify ?? CHANNEL_NOTIFY_DEFAULT,
  };
}

/** The burrow's channels, by name: those that aren't archived, or only the archived ones; never a deleted one. */
export async function channelRows(
  db: Db | Tx,
  burrowId: string,
  archived: boolean,
): Promise<ConversationRow[]> {
  return db
    .select()
    .from(conversations)
    .where(
      and(
        eq(conversations.burrowId, burrowId),
        eq(conversations.kind, 'channel'),
        archived ? isNotNull(conversations.chatArchivedAt) : isNull(conversations.chatArchivedAt),
        isNull(conversations.channelDeletedAt),
      ),
    )
    .orderBy(asc(conversations.title), asc(conversations.id));
}

/** The channels as the viewer sees them: their counts, the members picked and whether the assistant works there. */
async function channelsAsSeen(
  db: Db,
  viewerId: string,
  rows: readonly ConversationRow[],
): Promise<Channel[]> {
  const ids = rows.map((r) => r.id);
  const picked = rows.filter((r) => r.channelVisibility === 'picked').map((r) => r.id);
  const owner = rows[0] ? await thePerson(db, rows[0].burrowId) : null;
  const [counts, members, working, levels] = await Promise.all([
    unreadCounts(db, viewerId, ids),
    channelMemberIds(db, picked),
    workingRooms(db, ids),
    viewerChannelLevels(db, viewerId, rows, owner?.id === viewerId),
  ]);
  return rows.map((r) => {
    const notify = levels.get(r.id);
    return toChannel(r, {
      ...(counts.get(r.id) ?? { unread: 0, mentions: 0 }),
      memberIds: members.get(r.id) ?? [],
      working: working.has(r.id),
      ...(notify ? { notify } : {}),
    });
  });
}

/**
 * `channels.list` for a viewer: the channels they see (a member never an archived one), with their own unread threads
 * and mentions on each.
 */
export async function listChannels(db: Db, burrowId: string, viewer: ChannelViewer, archived: boolean) {
  const rows = await channelRows(db, burrowId, archived);
  const picked =
    viewer.role === 'member' ? await pickedChannelIds(db, viewer.principalId) : new Set<string>();
  const seen = rows.filter((r) => seesChannelRow(r, viewer, picked.has(r.id)));
  return channelsAsSeen(db, viewer.principalId, seen);
}

/** One channel as the viewer sees it. */
export async function channelFor(db: Db, viewerId: string, row: ConversationRow): Promise<Channel> {
  const [channel] = await channelsAsSeen(db, viewerId, [row]);
  if (!channel) throw notFound('Channel');
  return channel;
}

/**
 * A channel of the burrow, or `not_found`: anything else, and a deleted channel, is never named. With a viewer, also
 * `not_found` for a channel they don't see, as for one that doesn't exist.
 */
export async function channelRow(
  db: Db | Tx,
  burrowId: string,
  conversationId: string,
  viewer?: ChannelViewer,
): Promise<ConversationRow> {
  const row = await loadConversationRow(db as Db, conversationId);
  if (!row || row.burrowId !== burrowId || row.kind !== 'channel' || row.channelDeletedAt)
    throw notFound('Channel');
  if (viewer && !(await seesChannel(db, viewer, row))) throw notFound('Channel');
  return row;
}

/** Where the caller stands and how they see the channels. */
export type ChannelReader = Standing & { viewer: ChannelViewer };

/**
 * Where the caller stands, or `not_found`: only people on the Whombat (the owner and its members) read channels; the
 * agent's own reads go through its tools.
 */
export async function channelReader(
  db: Db | Tx,
  burrowId: string,
  principalId: string,
): Promise<ChannelReader> {
  const standing = await standingIn(db, burrowId, principalId);
  if (!standing) throw notFound('Channel');
  return { ...standing, viewer: viewerOf(principalId, standing) };
}

/** A channel's threads are its owner's with the Whombat's agent: what waits in them waits for the owner. */
export async function channelPlace(db: Db, row: ConversationRow, readerId?: string): Promise<ThreadPlace> {
  const [agent, owner, member] = await Promise.all([
    loadAgentRow(db, row.burrowId),
    thePerson(db, row.burrowId),
    readerId ? memberReader(db, readerId) : null,
  ]);
  if (!agent || !owner) throw notFound('Channel');
  return {
    id: row.id,
    agentId: agent.id,
    burrowId: row.burrowId,
    personId: owner.id,
    room: 'channel',
    member,
  };
}

/**
 * A Chat thread as a channel's: no room of anyone's, and no runtime choice (nobody's own). For a member its repository
 * keeps its name but not its picture: that is the owner's GitHub's, which a member's session can't open.
 */
export function toChannelThread(thread: ChatThread, viewer: Standing): ChannelThread {
  const { room: _room, place: _place, code: _code, runtime: _runtime, ...rest } = thread;
  if (viewer.role === 'member' && rest.repo?.iconUrl) {
    const { iconUrl: _iconUrl, ...repo } = rest.repo;
    return { ...rest, repo, runtime: null };
  }
  return { ...rest, runtime: null };
}

/** A person or the agent as a channel shows them. */
function channelPerson(row: PrincipalRow, ownerId: string | null): ChannelPerson {
  const agent = row.kind === 'agent';
  const name = row.name.slice(0, 80) || 'Someone';
  return {
    id: row.id,
    kind: agent ? 'agent' : 'person',
    name,
    shortName: shortName(row).slice(0, 40) || name.slice(0, 40),
    initials: (row.initials ?? initialsOf(row.name)).slice(0, 3) || '?',
    tone: row.tone ?? HUMAN_TONES[2],
    avatarUrl: !agent && row.avatarAttachmentId && row.avatarUrl ? row.avatarUrl.slice(0, 300) : null,
    role: agent ? null : row.id === ownerId ? 'owner' : 'member',
    access: agent || row.id === ownerId ? null : (row.memberAccess ?? null),
    ...(!agent && row.memberRemovedAt ? { removed: true } : {}),
    ...(!agent && row.id !== ownerId && row.memberAccess && channelRoleOf(row) === 'admin'
      ? { admin: true }
      : {}),
    ...(agent ? { look: lookOf(row) } : {}),
  };
}

/**
 * Everyone a channel's messages can come from (`channels.people`): the owner, every member — also one the owner removed,
 * marked `removed` so their messages keep their name but apps don't list or mention them — and the agent. People from
 * before the box had members are left out.
 */
export async function channelPeople(db: Db, burrowId: string): Promise<ChannelPerson[]> {
  const [owner, agent, members] = await Promise.all([
    thePerson(db, burrowId),
    loadAgentRow(db, burrowId),
    db
      .select()
      .from(principals)
      .where(
        and(
          eq(principals.burrowId, burrowId),
          eq(principals.kind, 'person'),
          or(isNotNull(principals.memberAccess), isNotNull(principals.memberRemovedAt)),
        ),
      )
      .orderBy(asc(principals.position), asc(principals.createdAt), asc(principals.id)),
  ]);
  const ownerId = owner?.id ?? null;
  return [
    ...(owner ? [channelPerson(owner, ownerId)] : []),
    ...members.filter((m) => m.id !== ownerId && m.memberAccess).map((m) => channelPerson(m, ownerId)),
    ...(agent ? [channelPerson(agent, ownerId)] : []),
  ];
}
