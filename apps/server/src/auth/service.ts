/**
 * Accounts as the session dispatcher and the commands see them. People reach Whombat only through enrolled devices
 * (MA-04, MR-05): there is no sign-in here.
 */
import type { Account, Membership } from '@whombat/core';
import { and, asc, eq } from 'drizzle-orm';
import { type accounts, burrowColumns, burrows, principals } from '../db/schema/index';
import { iso } from '../lib/time';
import type { Services } from '../services';

export type AccountRow = typeof accounts.$inferSelect;

/** The account as the person sees it. */
export function toAccount(row: AccountRow): Account {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    title: row.title,
    createdAt: iso(row.createdAt),
  };
}

/**
 * The burrows an account is on, as the owner or a member. `withRole`: whether its app reads who is the owner and what a
 * member may do (session minor 24; an older app is never sent them).
 */
export async function memberships(
  services: Services,
  accountId: string,
  withRole = true,
): Promise<Membership[]> {
  const rows = await services.db
    .select({ principal: principals, burrow: burrowColumns })
    .from(principals)
    .innerJoin(burrows, eq(burrows.id, principals.burrowId))
    .where(and(eq(principals.accountId, accountId), eq(principals.kind, 'person')))
    .orderBy(asc(burrows.createdAt));
  return rows
    .filter(({ principal }) => !principal.memberRemovedAt)
    .map(({ principal, burrow }) => ({
      burrowId: burrow.id,
      burrowSlug: burrow.slug,
      burrowName: burrow.name,
      principalId: principal.id,
      ...(withRole
        ? principal.memberAccess
          ? {
              role: 'member' as const,
              access: principal.memberAccess,
              ...(principal.memberRole === 'admin' ? { admin: true } : {}),
            }
          : { role: 'owner' as const }
        : {}),
    }));
}
