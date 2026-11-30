/**
 * Whether an account is a member the owner invited (docs/decisions/members-channels.md): its person principal has an
 * access and wasn't removed, and whether the owner made them an admin. Read when a session opens and again before each of its requests, so what the owner changes
 * holds at once and a removed member's session ends even if one of its devices were somehow still live.
 */
import { and, asc, eq, isNotNull } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import { principals } from '../db/schema/index';
import type { MemberSession } from '../managed/trust';
import type { PrincipalRow } from '../read/principals';

/** A person principal that is a member (removed or not): anyone with an access the owner gave. */
export function isMemberRow(row: Pick<PrincipalRow, 'memberAccess'>): boolean {
  return row.memberAccess !== null && row.memberAccess !== undefined;
}

/**
 * The account's membership: `null` for the owner (and anyone who isn't a member), `removed` once the owner removed
 * them, else who they are on the Whombat.
 */
export async function memberSessionOf(
  db: Db | Tx,
  accountId: string,
): Promise<MemberSession | null | 'removed'> {
  const [row] = await db
    .select({
      id: principals.id,
      burrowId: principals.burrowId,
      access: principals.memberAccess,
      removedAt: principals.memberRemovedAt,
      role: principals.memberRole,
    })
    .from(principals)
    .where(
      and(
        eq(principals.accountId, accountId),
        eq(principals.kind, 'person'),
        isNotNull(principals.memberAccess),
      ),
    )
    .orderBy(asc(principals.createdAt))
    .limit(1);
  if (!row?.access) return null;
  if (row.removedAt) return 'removed';
  return { principalId: row.id, burrowId: row.burrowId, access: row.access, admin: row.role === 'admin' };
}
