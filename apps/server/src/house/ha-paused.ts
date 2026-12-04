/**
 * Whether the owner paused a Home Assistant connection in House. Paused, nothing of Whombat uses that connection: House's
 * bridge, older automations that follow it, desk widgets and its own controls. Kept free of House's service so the
 * automations and desk code can ask it without loading House.
 */
import { and, eq, isNotNull } from 'drizzle-orm';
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

/** The Home Assistant connections paused in House, of every burrow. */
export async function pausedHaConnectionIds(db: Db | Tx): Promise<Set<string>> {
  const rows = await db
    .select({ connectionId: houseSources.connectionId })
    .from(houseSources)
    .where(
      and(
        eq(houseSources.engine, 'homeassistant'),
        isNotNull(houseSources.pausedAt),
        isNotNull(houseSources.connectionId),
      ),
    );
  return new Set(rows.map((r) => r.connectionId as string));
}
