/**
 * Whether the owner paused a Home Assistant connection in House. Paused, nothing of Whombat uses that connection: House's
 * bridge, older automations that follow it, desk widgets and its own controls. Kept free of House's service so the
 * automations and desk code can ask it without loading House.
 */
import { type AnyColumn, and, eq, isNotNull, type SQL, sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import { houseSources } from '../db/schema/index';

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
