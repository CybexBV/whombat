/**
 * Lifecycle entrypoints for Whombat House: startup sweep for open actions, 30-day action pruning,
 * debounced registry syncs, and clean shutdown.
 */
import { and, eq } from 'drizzle-orm';
import { smartHomePrincipal } from '../automations/home-triggers';
import { houseActions, houseSources, houses } from '../db/schema/index';
import type { Services } from '../services';
import { housePruneActions, houseRecoverActions, houseSyncSource } from './commands';
import { houseServiceFor } from './service';
import { loadHouseSnapshot } from './snapshot';

const PRUNE_EVERY_MS = 24 * 60 * 60 * 1000;
const VICTRON_REFRESH_MS = 30_000;

/** Re-reads one source outside the burrow lock and commits any registry differences as `smart_home`. */
export async function syncHouseSource(services: Services, sourceId: string): Promise<boolean> {
  if (services.schemaAccess === 'read-only') return false;
  const [src] = await services.db
    .select()
    .from(houseSources)
    .where(and(eq(houseSources.id, sourceId), eq(houseSources.enabled, true)));
  if (!src) return false;
  const svc = houseServiceFor(services);
  const engine = svc.engineFor(src.engine);
  if (!engine) return false;

  const discovery = await engine.discover(src.id, src.connectionId);
  if (!discovery.complete) return false;

  const actorId = await smartHomePrincipal.ensure(services, src.burrowId);
  const res = await services.pipeline.commit(
    houseSyncSource,
    { sourceId: src.id, discovery },
    { burrowId: src.burrowId, actorId },
  );
  return res.status === 'ok' ? res.result.changed : false;
}

/** Start-up sweep: turns every pending house action into `not_confirmed` without resending. */
export async function recoverPendingHouseActions(services: Services): Promise<number> {
  if (services.schemaAccess === 'read-only') return 0;
  const pendingRows = await services.db
    .selectDistinct({ burrowId: houseActions.burrowId })
    .from(houseActions)
    .where(eq(houseActions.state, 'pending'));

  let total = 0;
  for (const row of pendingRows) {
    const actorId = await smartHomePrincipal.ensure(services, row.burrowId);
    const res = await services.pipeline.commit(houseRecoverActions, {}, { burrowId: row.burrowId, actorId });
    if (res.status === 'ok') total += res.result.recovered;
  }
  return total;
}

/** Prunes house action records older than 30 days across all burrows with a house. */
export async function pruneOldHouseActions(services: Services): Promise<number> {
  if (services.schemaAccess === 'read-only') return 0;
  const rows = await services.db.select({ burrowId: houses.burrowId }).from(houses);
  let deleted = 0;
  for (const row of rows) {
    const actorId = await smartHomePrincipal.ensure(services, row.burrowId);
    const res = await services.pipeline.commit(housePruneActions, {}, { burrowId: row.burrowId, actorId });
    if (res.status === 'ok') deleted += res.result.deleted;
  }
  return deleted;
}

/** Binds the House service's snapshot loader and sync handler (called in server startup and tests). */
export function bindHouseService(services: Services): void {
  const svc = houseServiceFor(services);
  svc.bind({
    syncSource: async (sourceId) => {
      await syncHouseSource(services, sourceId);
    },
    loadSnapshot: loadHouseSnapshot,
  });
}

/** Starts Whombat House on the running server: sweeps pending actions, attaches sources, schedules pruning. */
export function startHouseService(services: Services): void {
  bindHouseService(services);
  const svc = houseServiceFor(services);

  void recoverPendingHouseActions(services).catch((err) => {
    services.log.warn(
      { err: err instanceof Error ? err.message : String(err) },
      'house startup action sweep failed',
    );
  });

  // Attach live bridges for any existing houses.
  void (async () => {
    const existing = await services.db.select({ burrowId: houses.burrowId }).from(houses);
    for (const h of existing) {
      await svc.refreshBurrow(h.burrowId);
    }
  })().catch((err) => {
    services.log.warn(
      { err: err instanceof Error ? err.message : String(err) },
      'house startup attach failed',
    );
  });

  services.housekeeping.add('house prune actions', PRUNE_EVERY_MS, async () => {
    await pruneOldHouseActions(services);
  });

  services.housekeeping.add('house victron poll', VICTRON_REFRESH_MS, async () => {
    const victronSources = await services.db
      .select({
        id: houseSources.id,
        connectionId: houseSources.connectionId,
        burrowId: houseSources.burrowId,
      })
      .from(houseSources)
      .where(and(eq(houseSources.engine, 'victron'), eq(houseSources.enabled, true)));
    for (const s of victronSources) {
      await svc.victron.refresh(s.id, s.connectionId);
      svc.scheduleUpdate(s.burrowId);
    }
  });
}

export function closeHouseService(services: Services): void {
  houseServiceFor(services).close();
}

export * from './access';
export * from './commands';
export * from './engine';
export * from './ha-bridge';
export * from './ha-mapper';
export * from './reads';
export * from './routes';
export * from './service';
export * from './snapshot';
export * from './victron-engine';
export * from './watch';
export * from './weather';
export * from './why-on';
