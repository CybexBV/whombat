/**
 * The people on a shared Whombat (docs/decisions/members-channels.md): its owner (`thePerson`) and the members the
 * owner invited — person principals with `member_access` set and not removed. A removed member, and a person who was on
 * the box before it was one person's, is history: their messages keep their name, nothing reaches them.
 */
import { type MemberAccess, memberTurnCapped, memberWakesAssistant, topics } from '@whombat/core';
import { and, asc, eq, isNotNull, isNull } from 'drizzle-orm';
import type { TxSession } from '../commit/types';
import type { Db, Tx } from '../db/client';
import { conversations, principals } from '../db/schema/index';
import { ApiError } from '../lib/errors';
import type { PrincipalRow } from '../read/principals';
import { thePerson } from './the-person';

/**
 * Where a person stands on the Whombat: its owner, or a member with what they may do with the assistant and whether the
 * owner made them an admin (who sees every channel, makes channels and invites members).
 */
export type Standing =
  | { role: 'owner'; access: null; admin?: undefined }
  | { role: 'member'; access: MemberAccess; admin: boolean };

/** The members who are still on the Whombat, in join order. */
export async function liveMembers(db: Db | Tx, burrowId: string): Promise<PrincipalRow[]> {
  return db
    .select()
    .from(principals)
    .where(
      and(
        eq(principals.burrowId, burrowId),
        eq(principals.kind, 'person'),
        isNotNull(principals.memberAccess),
        isNull(principals.memberRemovedAt),
      ),
    )
    .orderBy(principals.position, principals.createdAt, principals.id);
}

/** The owner and every live member: everyone who reads the channels. */
export async function peopleOnWhombat(db: Db | Tx, burrowId: string): Promise<PrincipalRow[]> {
  const [owner, members] = await Promise.all([thePerson(db, burrowId), liveMembers(db, burrowId)]);
  return [...(owner ? [owner] : []), ...members.filter((m) => m.id !== owner?.id)];
}

/** A principal's standing from its row and the owner's id: null for anyone who isn't on the Whombat now. */
export function standingOf(
  row:
    | Pick<PrincipalRow, 'id' | 'kind' | 'memberAccess' | 'memberRemovedAt' | 'memberRole'>
    | undefined
    | null,
  ownerId: string | null,
): Standing | null {
  if (row?.kind !== 'person') return null;
  if (row.id === ownerId) return { role: 'owner', access: null };
  if (row.memberAccess && !row.memberRemovedAt)
    return { role: 'member', access: row.memberAccess, admin: row.memberRole === 'admin' };
  return null;
}

/** Where a principal stands on the Whombat, read now. */
export async function standingIn(
  db: Db | Tx,
  burrowId: string,
  principalId: string,
): Promise<Standing | null> {
  const [owner, [row]] = await Promise.all([
    thePerson(db, burrowId),
    db.select().from(principals).where(eq(principals.id, principalId)),
  ]);
  if (row?.burrowId !== burrowId) return null;
  return standingOf(row, owner?.id ?? null);
}

/** Whether a person's message may wake the assistant: the owner's, an `ask` or `work` member's. */
export function standingWakes(standing: Standing | null): boolean {
  return standing !== null && memberWakesAssistant(standing.access);
}

/** Whether a turn the person asked for is capped: an `ask` member's. */
export function standingCaps(standing: Standing | null): boolean {
  return standing !== null && memberTurnCapped(standing.access);
}

/** A refusal of what only the owner does (`not_allowed`, application code `owner_only`). */
export function ownerOnlyError(message: string): ApiError {
  return new ApiError('not_allowed', message, { details: { code: 'owner_only' } });
}

/**
 * Someone joined, was removed or changed their name or photo: everyone on the Whombat reads the people of the channels
 * again (`channels.changed`, which a member's device hears; it names the oldest channel because the frame names one).
 * Nothing while there's no channel: nobody shows the people then.
 */
export async function publishPeopleChanged(
  session: Pick<TxSession, 'tx' | 'publish'>,
  burrowId: string,
): Promise<void> {
  const [channel] = await session.tx
    .select({ id: conversations.id })
    .from(conversations)
    .where(
      and(
        eq(conversations.burrowId, burrowId),
        eq(conversations.kind, 'channel'),
        isNull(conversations.taskKey),
      ),
    )
    .orderBy(asc(conversations.createdAt), asc(conversations.id))
    .limit(1);
  if (!channel) return;
  for (const p of await peopleOnWhombat(session.tx, burrowId))
    session.publish(topics.me(p.id), { type: 'channels.changed', conversationId: channel.id });
}
