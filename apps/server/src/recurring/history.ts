/** Database reads shared by the incident watcher and the commit that records a fix. */
import { parseThingId, type RecurringProblem, thingId } from '@whombat/core';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { Db } from '../db/client';
import { burrows, catalogConnections } from '../db/schema/index';
import { incidentsSince } from '../incidents/store';
import { HEALTH_POINT_MS } from '../things/points';
import { MONTH_MS, patternGroups } from './detection';

export const RECENT_LIMIT = 2000;

/** Reading a single thing in a fix's transaction must not call a server or wait for the hosts service. */
export async function history(db: Db, burrowId: string, now: Date, thing?: string) {
  const from = new Date(now.getTime() - MONTH_MS);
  const rows = await incidentsSince(db, burrowId, from, thing, RECENT_LIMIT);
  const servers = new Map<string, string>();
  if (rows.length < 3) return { patterns: [], servers, recent: [] };
  const ids = new Set<string>();
  for (const row of rows) {
    const parsed = parseThingId(row.thingId);
    if (parsed?.kind === 'connection') ids.add(parsed.id);
  }
  const [[burrow], connections] = await Promise.all([
    db.select({ timeZone: burrows.timeZone }).from(burrows).where(eq(burrows.id, burrowId)),
    ids.size
      ? db
          .select({
            id: catalogConnections.id,
            changed: catalogConnections.hubCheckChangedAt,
            runsOn: catalogConnections.runsOn,
            machine: sql<string | null>`${catalogConnections.glance}->'machine'->>'serverId'`,
            glanceAt: catalogConnections.glanceAt,
          })
          .from(catalogConnections)
          .where(and(eq(catalogConnections.burrowId, burrowId), inArray(catalogConnections.id, [...ids])))
      : [],
  ]);
  if (!burrow) return { patterns: [], servers, recent: [] };
  const changed = new Map<string, Date>();
  for (const row of connections) {
    const key = thingId('connection', row.id);
    if (row.changed) changed.set(key, row.changed);
    const fresh =
      row.glanceAt && row.glanceAt <= now && now.getTime() - row.glanceAt.getTime() <= 3 * HEALTH_POINT_MS;
    const server = row.runsOn ? row.runsOn.mode === 'chosen' && row.runsOn.serverId : fresh && row.machine;
    if (server) servers.set(key, thingId('server', server));
  }
  // Pointing a Website or address check elsewhere keeps its id. The previous target isn't evidence.
  const recent = rows.filter((r) => {
    const change = changed.get(r.thingId);
    return !change || r.startedAt >= change;
  });
  // Other things may have failed alongside a pattern fewer than three times. Keep those observations too.
  return { patterns: patternGroups(recent, now, burrow.timeZone), servers, recent };
}

export async function recurringForThing(
  db: Db,
  burrowId: string,
  now: Date,
  thing: string,
): Promise<RecurringProblem[]> {
  const { patterns } = await history(db, burrowId, now, thing);
  return patterns.map(({ problem }) => problem);
}
