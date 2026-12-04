/**
 * Whether the owner paused a Home Assistant connection in House. Paused, nothing of Whombat talks to that connection:
 * House's bridge, Dusty's tools, older automations (following it and their action steps), widgets, desk screens, the
 * health pass and the connection's own controls. Each refuses with the same plain reason. Kept free of House's service
 * so the connections, automations and desk code can ask it without loading House.
 */
import { type AnyColumn, and, eq, inArray, isNotNull, type SQL, sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import { houseSources } from '../db/schema/index';
import { tServer } from '../i18n/catalog';
import { ApiError } from '../lib/errors';

/** Why nothing reaches a paused Home Assistant, in the reader's language (English when unknown). */
export function haPausedReason(locale?: string | null): string {
  return tServer(locale, 'house.ha.paused');
}

/** The first of these connections that is a Home Assistant paused in House, or null. */
export async function pausedHaConnectionAmong(
  db: Db | Tx,
  connectionIds: readonly string[],
): Promise<string | null> {
  const ids = [...new Set(connectionIds)];
  if (ids.length === 0) return null;
  const [row] = await db
    .select({ connectionId: houseSources.connectionId })
    .from(houseSources)
    .where(
      and(
        inArray(houseSources.connectionId, ids),
        eq(houseSources.engine, 'homeassistant'),
        isNotNull(houseSources.pausedAt),
      ),
    )
    .limit(1);
  return row?.connectionId ?? null;
}

/** The refusal of anything that would reach a paused Home Assistant: a conflict with the plain reason. */
export function haPausedError(locale?: string | null): ApiError {
  return new ApiError('conflict', haPausedReason(locale), { details: { code: 'source_paused' } });
}

/** Whether this Home Assistant connection is paused in House. */
export async function haConnectionPaused(db: Db | Tx, connectionId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: houseSources.id })
    .from(houseSources)
    .where(
      and(
        eq(houseSources.connectionId, connectionId),
        eq(houseSources.engine, 'homeassistant'),
        isNotNull(houseSources.pausedAt),
      ),
    )
    .limit(1);
  return Boolean(row);
}

/**
 * A condition for a query over connections: this connection isn't paused in House. Part of the same query, so
 * following connections costs no extra read.
 */
export function notPausedInHouse(connectionId: AnyColumn): SQL {
  return sql`not exists (select 1 from ${houseSources} where ${houseSources.connectionId} = ${connectionId} and ${houseSources.engine} = 'homeassistant' and ${houseSources.pausedAt} is not null)`;
}
