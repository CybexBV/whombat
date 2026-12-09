/**
 * Who sees a channel (docs/decisions/members-channels.md): the one rule every read of a channel asks — the channels
 * list, a channel's routes, a member's session guard, live frames, notifications, unread badges, file downloads and the
 * assistant's reads in a turn a member asked for. The owner and admins see every channel, archived ones too; a member
 * sees the channels open to everyone and those they were picked for (`channel_members`), never an archived one. Nobody
 * sees a deleted channel, the owner neither. A channel someone doesn't see answers “not found”, as one that doesn't
 * exist.
 */
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import { channelMembers, conversations, principals } from '../db/schema/index';
import { peopleOnWhombat, type Standing, standingIn } from '../domain/people-on-whombat';
import type { PrincipalRow } from '../read/principals';

/** How someone stands towards the channels: the owner and admins see all of them, a member what is open to them. */
export type ChannelRole = 'owner' | 'admin' | 'member';

export interface ChannelViewer {
  principalId: string;
  role: ChannelRole;
}

/** The fields of a conversation row the rule reads. */
export type ChannelAccessRow = {
  id: string;
  burrowId: string;
  kind: string;
  chatArchivedAt: Date | null;
  channelVisibility: string | null;
  channelDeletedAt: Date | null;
};

/** A viewer from where they stand. */
export function viewerOf(principalId: string, standing: Standing): ChannelViewer {
  return {
    principalId,
    role: standing.role === 'owner' ? 'owner' : standing.admin ? 'admin' : 'member',
  };
}

/** The viewer a principal is on the Whombat now, or null for anyone who isn't on it (removed, the agent, a stranger). */
export async function channelViewer(
  db: Db | Tx,
  burrowId: string,
  principalId: string,
): Promise<ChannelViewer | null> {
  const standing = await standingIn(db, burrowId, principalId);
  return standing ? viewerOf(principalId, standing) : null;
}

/** Whether the viewer sees every channel: the owner and admins. */
export function seesEveryChannel(viewer: Pick<ChannelViewer, 'role'>): boolean {
  return viewer.role !== 'member';
}

/** The rule itself, given whether the viewer was picked for the channel. */
export function seesChannelRow(
  row: Pick<ChannelAccessRow, 'kind' | 'chatArchivedAt' | 'channelVisibility' | 'channelDeletedAt'>,
  viewer: Pick<ChannelViewer, 'role'>,
  picked: boolean,
): boolean {
  if (row.kind !== 'channel' || row.channelDeletedAt) return false;
  if (seesEveryChannel(viewer)) return true;
  // An archived channel is the owner's and the admins' to look back on.
  if (row.chatArchivedAt) return false;
  return row.channelVisibility !== 'picked' || picked;
}

/** The channels among `conversationIds` (all of them when left out) the member was picked for. */
export async function pickedChannelIds(
  db: Db | Tx,
  principalId: string,
  conversationIds?: readonly string[],
): Promise<Set<string>> {
  if (conversationIds && conversationIds.length === 0) return new Set();
  const rows = await db
    .select({ id: channelMembers.conversationId })
    .from(channelMembers)
    .where(
      conversationIds
        ? and(
            eq(channelMembers.principalId, principalId),
            inArray(channelMembers.conversationId, [...new Set(conversationIds)]),
          )
        : eq(channelMembers.principalId, principalId),
    );
  return new Set(rows.map((r) => r.id));
}

/** Whether the viewer sees this channel row (of their burrow: the caller checked it). */
export async function seesChannel(
  db: Db | Tx,
  viewer: ChannelViewer,
  row: Pick<ChannelAccessRow, 'id' | 'kind' | 'chatArchivedAt' | 'channelVisibility' | 'channelDeletedAt'>,
): Promise<boolean> {
  if (row.kind !== 'channel') return false;
  if (
    seesEveryChannel(viewer) ||
    row.chatArchivedAt ||
    row.channelDeletedAt ||
    row.channelVisibility !== 'picked'
  )
    return seesChannelRow(row, viewer, false);
  return (await pickedChannelIds(db, viewer.principalId, [row.id])).has(row.id);
}

/**
 * Whether a member (an invited person, admins included) sees the conversation as a channel of their burrow, read now in
 * one query: what a member's live frames, uploads and downloads ask for each event and file. False for anyone who
 * isn't a live member, and for anything that isn't a channel of their burrow.
 */
export async function memberSeesChannel(
  db: Db | Tx,
  member: { id: string; burrowId: string },
  conversationId: string,
): Promise<boolean> {
  const [row] = await db
    .select({
      burrowId: conversations.burrowId,
      kind: conversations.kind,
      chatArchivedAt: conversations.chatArchivedAt,
      channelVisibility: conversations.channelVisibility,
      channelDeletedAt: conversations.channelDeletedAt,
      memberBurrowId: principals.burrowId,
      access: principals.memberAccess,
      removedAt: principals.memberRemovedAt,
      role: principals.memberRole,
      picked: sql<boolean>`exists (select 1 from ${channelMembers} where ${channelMembers.conversationId} = ${conversations.id} and ${channelMembers.principalId} = ${principals.id})`,
    })
    .from(conversations)
    .innerJoin(principals, eq(principals.id, member.id))
    .where(eq(conversations.id, conversationId));
  if (!row || row.burrowId !== member.burrowId || row.memberBurrowId !== member.burrowId) return false;
  if (!row.access || row.removedAt) return false;
  return seesChannelRow(row, { role: row.role === 'admin' ? 'admin' : 'member' }, row.picked === true);
}

/** The members picked for each of these channels, in the order they were added. */
export async function channelMemberIds(
  db: Db | Tx,
  conversationIds: readonly string[],
): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (!conversationIds.length) return out;
  const rows = await db
    .select({ conversationId: channelMembers.conversationId, principalId: channelMembers.principalId })
    .from(channelMembers)
    .where(inArray(channelMembers.conversationId, [...new Set(conversationIds)]))
    .orderBy(channelMembers.addedAt, channelMembers.principalId);
  for (const r of rows) out.set(r.conversationId, [...(out.get(r.conversationId) ?? []), r.principalId]);
  return out;
}

/** A person on the Whombat's role towards the channels, from their row (the owner has no member access). */
export function channelRoleOf(row: Pick<PrincipalRow, 'memberAccess' | 'memberRole'>): ChannelRole {
  if (!row.memberAccess) return 'owner';
  return row.memberRole === 'admin' ? 'admin' : 'member';
}

/**
 * Everyone on the Whombat who sees the channel now: the owner, every admin and the members it is open to. Who hears
 * about it — its notifications, badges and `channels.changed` — is always among these.
 */
export async function channelAudience(db: Db | Tx, row: ChannelAccessRow): Promise<PrincipalRow[]> {
  if (row.kind !== 'channel') return [];
  const people = await peopleOnWhombat(db, row.burrowId);
  const picked =
    row.channelVisibility === 'picked'
      ? new Set((await channelMemberIds(db, [row.id])).get(row.id) ?? [])
      : new Set<string>();
  return people.filter((p) => seesChannelRow(row, { role: channelRoleOf(p) }, picked.has(p.id)));
}

/**
 * The burrow's channels someone doesn't see: none for the owner and admins; for a member the picked ones they weren't
 * picked for and the archived ones; every channel for someone who isn't on the Whombat (any more). What an assistant's
 * turn a member asked for leaves out of what it reads and finds.
 */
export async function channelsHiddenFrom(
  db: Db | Tx,
  burrowId: string,
  principalId: string,
): Promise<string[]> {
  const viewer = await channelViewer(db, burrowId, principalId);
  if (viewer && seesEveryChannel(viewer)) return [];
  const rows = await db
    .select({
      id: conversations.id,
      kind: conversations.kind,
      chatArchivedAt: conversations.chatArchivedAt,
      channelVisibility: conversations.channelVisibility,
      channelDeletedAt: conversations.channelDeletedAt,
    })
    .from(conversations)
    .where(and(eq(conversations.burrowId, burrowId), eq(conversations.kind, 'channel')));
  const picked = viewer ? await pickedChannelIds(db, principalId) : new Set<string>();
  return rows.filter((r) => !viewer || !seesChannelRow(r, viewer, picked.has(r.id))).map((r) => r.id);
}

/**
 * The channels besides its own that the person who asked for a turn doesn't see (none in the owner's own turns): a turn
 * a member asked for reads and finds nothing there, and never carries on a session someone else's turn may have read
 * them in. The turn's own conversation stays readable: it answers there. A capped turn that can't name who asked sees
 * none of the others.
 */
export async function channelsHiddenFromTurn(
  db: Db | Tx,
  turn: { burrowId: string; conversationId: string; askedById: string | null; capped: boolean },
): Promise<string[]> {
  return (await turnChannelAccess(db, turn)).hidden;
}

/**
 * The channels a turn going on leaves out: those hidden from who asked now, and those its claim recorded as hidden
 * (`hiddenChannels`). A channel opened to them during the turn stays shut for it, so the turn never reads more than its
 * record says, and the record is what decides whether a later turn of theirs may carry on its session. A turn that
 * recorded nothing goes by what is hidden now.
 */
export async function channelsHiddenInTurn(
  db: Db | Tx,
  turn: {
    burrowId: string;
    conversationId: string;
    askedById: string | null;
    capped: boolean;
    hiddenChannels: readonly string[] | null;
  },
): Promise<string[]> {
  const now = await channelsHiddenFromTurn(db, turn);
  return turn.hiddenChannels?.length ? [...new Set([...turn.hiddenChannels, ...now])] : now;
}

/**
 * The channels hidden from a turn (`channelsHiddenFromTurn`), and whether the person who asked no longer sees the
 * channel the turn answers in: taken out of it, it was archived, or they left the Whombat since they asked.
 */
export async function turnChannelAccess(
  db: Db | Tx,
  turn: { burrowId: string; conversationId: string; askedById: string | null; capped: boolean },
): Promise<{ hidden: string[]; lostOwn: boolean }> {
  if (!turn.askedById && !turn.capped) return { hidden: [], lostOwn: false };
  const hidden = await channelsHiddenFrom(db, turn.burrowId, turn.askedById ?? '');
  return {
    hidden: hidden.filter((id) => id !== turn.conversationId),
    // A capped turn that can't name who asked still answers where it was asked.
    lostOwn: !!turn.askedById && hidden.includes(turn.conversationId),
  };
}
