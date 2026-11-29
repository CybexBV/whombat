/**
 * Channels as people see them (docs/decisions/members-channels.md): conversations of kind `channel` that
 * everyone on the Whombat shares, with each viewer's own unread threads and mentions, and the people their messages come
 * from. Reads only; the changes are `./commands.ts`.
 */
import {
  type Channel,
  type ChannelPerson,
  type ChannelThread,
  type ChatThread,
  HUMAN_TONES,
  initialsOf,
} from '@whombat/core';
import { and, asc, eq, isNotNull, isNull, or } from 'drizzle-orm';
import type { ThreadPlace } from '../chats/read';
import type { Db, Tx } from '../db/client';
import { conversations, principals } from '../db/schema/index';
import { type Standing, standingIn } from '../domain/people-on-whombat';
import { thePerson } from '../domain/the-person';
import { notFound } from '../lib/errors';
import { iso, isoOrNull } from '../lib/time';
import { type ConversationRow, loadConversationRow, unreadCounts } from '../read/conversations';
import { loadAgentRow, type PrincipalRow, shortName } from '../read/principals';

/** The session minor whose apps know channels: older ones are never sent one. */
export const CHANNELS_MINOR = 24;

/** Whether the app that asked knows channels: undefined is the assistant, a test or anything outside an app. */
export function knowsChannels(protocolMinor: number | undefined): boolean {
  return protocolMinor === undefined || protocolMinor >= CHANNELS_MINOR;
}

/** A channel row as everyone sees it, with the viewer's counts. */
export function toChannel(row: ConversationRow, counts: { unread: number; mentions: number }): Channel {
  return {
    id: row.id,
    slug: row.slug.slice(0, 60),
    name: row.title,
    topic: row.topic,
    assistantListens: row.assistantListens ?? 'mentions',
    archived: row.chatArchivedAt !== null,
    createdAt: iso(row.createdAt),
    lastMessageAt: isoOrNull(row.lastMessageAt),
    unread: counts.unread,
    mentions: counts.mentions,
  };
}

/** The burrow's channels, by name: those that aren't archived, or only the archived ones. */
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
      ),
    )
    .orderBy(asc(conversations.title), asc(conversations.id));
}

/** `channels.list` for a viewer: their own unread threads and mentions on each. */
export async function listChannels(db: Db, burrowId: string, viewerId: string, archived: boolean) {
  const rows = await channelRows(db, burrowId, archived);
  const counts = await unreadCounts(
    db,
    viewerId,
    rows.map((r) => r.id),
  );
  return rows.map((r) => toChannel(r, counts.get(r.id) ?? { unread: 0, mentions: 0 }));
}

/** One channel as the viewer sees it. */
export async function channelFor(db: Db, viewerId: string, row: ConversationRow): Promise<Channel> {
  const counts = await unreadCounts(db, viewerId, [row.id]);
  return toChannel(row, counts.get(row.id) ?? { unread: 0, mentions: 0 });
}

/** A channel of the burrow, or `not_found`: anything else is never named. */
export async function channelRow(
  db: Db | Tx,
  burrowId: string,
  conversationId: string,
): Promise<ConversationRow> {
  const row = await loadConversationRow(db as Db, conversationId);
  if (!row || row.burrowId !== burrowId || row.kind !== 'channel') throw notFound('Channel');
  return row;
}

/**
 * Where the caller stands, or `not_found`: only people on the Whombat (the owner and its members) read channels; the
 * agent's own reads go through its tools.
 */
export async function channelReader(db: Db | Tx, burrowId: string, principalId: string): Promise<Standing> {
  const standing = await standingIn(db, burrowId, principalId);
  if (!standing) throw notFound('Channel');
  return standing;
}

/** A channel's threads are its owner's with the Whombat's agent: what waits in them waits for the owner. */
export async function channelPlace(db: Db, row: ConversationRow): Promise<ThreadPlace> {
  const [agent, owner] = await Promise.all([loadAgentRow(db, row.burrowId), thePerson(db, row.burrowId)]);
  if (!agent || !owner) throw notFound('Channel');
  return { id: row.id, agentId: agent.id, burrowId: row.burrowId, personId: owner.id, room: 'channel' };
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
