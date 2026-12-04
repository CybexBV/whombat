/**
 * Lifecycle entrypoints for Whombat House: startup sweep for open actions, 30-day action pruning,
 * serialized per-source registry syncs with backoff retry on incomplete reads, hourly scheduled syncs,
 * and clean shutdown.
 */
import { and, eq, lt } from 'drizzle-orm';
import { smartHomePrincipal } from '../automations/home-triggers';
import { catalogConnections, houseActions, houseSources, houses } from '../db/schema/index';
import type { Services } from '../services';
import { alarmStillFollowUp } from './alarm-stills';
import { syncHouseAlertsPass } from './alerts';
import { registerHouseAppleHomeHaReader } from './apple-home';
import { houseAutomationsFor } from './automations-service';
import {
  housePruneActions,
  houseRecoverActions,
  houseSetExcludedEntities,
  houseSyncSource,
} from './commands';
import { setHouseHaOriginalsFollower } from './ha-automations-hook';
import { closeHaOriginalsWatch, haOriginalsWatchFor } from './ha-automations-originals-watch';
import type { ExcludedEntityRecord } from './ha-bridge';
import { closeHistoryImportWorkers, resumePendingHistoryImports } from './history-import';
import {
  HISTORY_FORGET_INTERVAL_MS,
  HISTORY_PRUNE_INTERVAL_MS,
  houseHistoryRecorderFor,
} from './history-recorder';
import { houseTriggersFor } from './house-triggers';
import { pruneExpiredInventoryTokens, readHaAppleHomeBridges } from './inventory-reads';
import { followHaAutomationReplacements } from './moving';
import './automations-watch';
import { syncHouseNativeMarker } from './native-marker';
import { sweepExpiredHouseSetups, sweepHouseSetupUploads } from './native-setup';
import { checkHousePresenceTransitions } from './presence';
import { houseServiceFor } from './service';
import { loadHouseSnapshot } from './snapshot';

const PRUNE_EVERY_MS = 24 * 60 * 60 * 1000;
const INVENTORY_TOKEN_PRUNE_MS = 15 * 60 * 1000;
const VICTRON_REFRESH_MS = 30_000;
const ALERTS_CHECK_MS = 30_000;
const SYNC_EVERY_MS = 60 * 60 * 1000;
const SYNC_RETRY_FIRST_MS = 5_000;
const SYNC_RETRY_MAX_MS = 5 * 60 * 1000;

interface SourceSyncSlot {
  running: Promise<boolean> | null;
  rerun: boolean;
  nextWaiters: Array<(changed: boolean) => void>;
  retryTimer: NodeJS.Timeout | null;
  retryBackoffMs: number | null;
}

interface SyncRegistry {
  closed: boolean;
  retryFirstMs: number;
  retryMaxMs: number;
  slots: Map<string, SourceSyncSlot>;
}

const syncRegistries = new WeakMap<Services, SyncRegistry>();
const stopReplacementListeners = new WeakMap<Services, () => void>();

function syncRegistryFor(services: Services): SyncRegistry {
  let reg = syncRegistries.get(services);
  if (!reg) {
    reg = {
      closed: false,
      retryFirstMs: SYNC_RETRY_FIRST_MS,
      retryMaxMs: SYNC_RETRY_MAX_MS,
      slots: new Map(),
    };
    syncRegistries.set(services, reg);
  }
  return reg;
}

/** Tests only: shortens the incomplete-sync retry backoff for a `Services` instance. */
export function setHouseSyncRetryTimingForTest(
  services: Services,
  timing: { firstMs: number; maxMs: number },
): void {
  const reg = syncRegistryFor(services);
  reg.retryFirstMs = timing.firstMs;
  reg.retryMaxMs = timing.maxMs;
}

/** Cancels any pending incomplete-sync retry timer for a source (e.g. when its connection is removed or disabled). */
export function cancelHouseSourceSyncRetry(services: Services, sourceId: string): void {
  const reg = syncRegistries.get(services);
  const slot = reg?.slots.get(sourceId);
  if (!slot) return;
  if (slot.retryTimer) {
    clearTimeout(slot.retryTimer);
    slot.retryTimer = null;
  }
  slot.retryBackoffMs = null;
  slot.rerun = false;
  const waiters = slot.nextWaiters.splice(0);
  for (const w of waiters) w(false);
}

/** Tests only: reports whether a retry timer is currently pending for `sourceId`. */
export function hasHouseSyncRetryScheduled(services: Services, sourceId: string): boolean {
  return Boolean(syncRegistries.get(services)?.slots.get(sourceId)?.retryTimer);
}

async function runOneSyncPass(
  services: Services,
  sourceId: string,
): Promise<{ complete: boolean; changed: boolean }> {
  if (services.schemaAccess === 'read-only') return { complete: true, changed: false };
  const [src] = await services.db
    .select()
    .from(houseSources)
    .where(and(eq(houseSources.id, sourceId), eq(houseSources.enabled, true)));
  if (!src) return { complete: true, changed: false };
  const svc = houseServiceFor(services);
  const engine = svc.engineFor(src.engine);
  if (!engine) return { complete: true, changed: false };

  // A source whose connection was removed or switched off stops retrying and stays marked not answering.
  if (src.engine === 'homeassistant' || src.engine === 'victron' || src.engine === 'protect') {
    if (!src.connectionId) {
      if (src.engine === 'homeassistant') svc.ha.markDisconnected(src.id, src.name, null);
      else if (src.engine === 'victron') svc.victron.markDisconnected(src.id, src.name, null);
      else svc.protect.markDisconnected(src.id, src.name, null);
      return { complete: true, changed: false };
    }
    const [conn] = await services.db
      .select({ status: catalogConnections.status })
      .from(catalogConnections)
      .where(eq(catalogConnections.id, src.connectionId));
    if (conn?.status !== 'active') {
      if (src.engine === 'homeassistant') svc.ha.markDisconnected(src.id, src.name, src.connectionId);
      else if (src.engine === 'victron') svc.victron.markDisconnected(src.id, src.name, src.connectionId);
      else svc.protect.markDisconnected(src.id, src.name, src.connectionId);
      return { complete: true, changed: false };
    }
  }

  const discovery = await engine.discover(src.id, src.connectionId);
  if (!discovery.complete) return { complete: false, changed: false };

  const actorId = await smartHomePrincipal.ensure(services, src.burrowId);
  const res = await services.pipeline.commit(
    houseSyncSource,
    { sourceId: src.id, discovery },
    { burrowId: src.burrowId, actorId },
  );
  const changed = res.status === 'ok' ? res.result.changed : false;
  if (changed) houseHistoryRecorderFor(services).invalidateSource(src.id);
  return { complete: true, changed };
}

/**
 * Re-reads one source outside the burrow lock and commits any registry differences as `smart_home`.
 *
 * Serialized per source: at most one sync runs per source at a time; a newer request waits until the
 * current pass finishes and runs a fresh pass afterwards so an older read never commits after a newer one.
 * An incomplete read commits nothing and schedules a retry with exponential backoff.
 */
export function syncHouseSource(services: Services, sourceId: string): Promise<boolean> {
  const reg = syncRegistryFor(services);
  if (reg.closed || services.schemaAccess === 'read-only') return Promise.resolve(false);

  let slot = reg.slots.get(sourceId);
  if (!slot) {
    slot = { running: null, rerun: false, nextWaiters: [], retryTimer: null, retryBackoffMs: null };
    reg.slots.set(sourceId, slot);
  }

  if (slot.running) {
    slot.rerun = true;
    return new Promise<boolean>((resolve) => {
      slot.nextWaiters.push(resolve);
    });
  }

  if (slot.retryTimer) {
    clearTimeout(slot.retryTimer);
    slot.retryTimer = null;
  }

  const startPass = (waiters: Array<(changed: boolean) => void>): Promise<boolean> => {
    const pass = runOneSyncPass(services, sourceId)
      .catch(() => ({ complete: false, changed: false }))
      .then((outcome) => {
        for (const w of waiters) w(outcome.changed);

        if (reg.closed) {
          slot.running = null;
          const pending = slot.nextWaiters.splice(0);
          for (const w of pending) w(false);
          return outcome.changed;
        }

        if (outcome.complete) {
          slot.retryBackoffMs = null;
        }

        if (slot.rerun) {
          slot.rerun = false;
          const next = slot.nextWaiters.splice(0);
          slot.running = startPass(next);
          return outcome.changed;
        }

        slot.running = null;
        if (!outcome.complete) {
          slot.retryBackoffMs =
            slot.retryBackoffMs === null
              ? reg.retryFirstMs
              : Math.min(reg.retryMaxMs, slot.retryBackoffMs * 2);
          slot.retryTimer = setTimeout(() => {
            slot.retryTimer = null;
            if (!reg.closed) void syncHouseSource(services, sourceId);
          }, slot.retryBackoffMs);
          slot.retryTimer.unref?.();
        }
        return outcome.changed;
      });
    return pass;
  };

  slot.running = startPass([]);
  return slot.running;
}

/** Syncs every enabled Home Assistant source across all houses. */
export async function syncAllHaSources(services: Services): Promise<void> {
  if (services.schemaAccess === 'read-only') return;
  const haSources = await services.db
    .select({ id: houseSources.id })
    .from(houseSources)
    .where(and(eq(houseSources.engine, 'homeassistant'), eq(houseSources.enabled, true)));
  for (const s of haSources) {
    await syncHouseSource(services, s.id);
  }
}

/** Syncs every enabled native house-service source across all houses. */
export async function syncAllNativeSources(services: Services): Promise<void> {
  if (services.schemaAccess === 'read-only') return;
  const nativeSources = await services.db
    .select({ id: houseSources.id })
    .from(houseSources)
    .where(and(eq(houseSources.engine, 'native'), eq(houseSources.enabled, true)));
  for (const s of nativeSources) {
    await syncHouseSource(services, s.id);
  }
}

/** Syncs every enabled UniFi Protect source across all houses. */
export async function syncAllProtectSources(services: Services): Promise<void> {
  if (services.schemaAccess === 'read-only') return;
  const protectSources = await services.db
    .select({ id: houseSources.id })
    .from(houseSources)
    .where(and(eq(houseSources.engine, 'protect'), eq(houseSources.enabled, true)));
  for (const s of protectSources) {
    await syncHouseSource(services, s.id);
  }
}

/** Start-up sweep: turns open `pending` actions created before `before` into `not_confirmed` without resending. */
export async function recoverPendingHouseActions(
  services: Services,
  before: Date = services.clock(),
): Promise<number> {
  if (services.schemaAccess === 'read-only') return 0;
  const pendingRows = await services.db
    .selectDistinct({ burrowId: houseActions.burrowId })
    .from(houseActions)
    .where(and(eq(houseActions.state, 'pending'), lt(houseActions.createdAt, before)));

  const beforeIso = before.toISOString();
  let total = 0;
  for (const row of pendingRows) {
    const actorId = await smartHomePrincipal.ensure(services, row.burrowId);
    const res = await services.pipeline.commit(
      houseRecoverActions,
      { before: beforeIso },
      { burrowId: row.burrowId, actorId },
    );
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

/** Persists one Home Assistant source's excluded oversized entities through the commit pipeline. */
export async function saveHouseExcludedEntities(
  services: Services,
  sourceId: string,
  excluded: readonly ExcludedEntityRecord[],
): Promise<boolean> {
  if (services.schemaAccess === 'read-only') return false;
  const [src] = await services.db
    .select({ id: houseSources.id, burrowId: houseSources.burrowId })
    .from(houseSources)
    .where(eq(houseSources.id, sourceId));
  if (!src) return false;
  const actorId = await smartHomePrincipal.ensure(services, src.burrowId);
  const res = await services.pipeline.commit(
    houseSetExcludedEntities,
    {
      sourceId: src.id,
      excludedEntities: excluded.map((e) => ({
        entityId: e.entityId,
        excludedAt: e.excludedAt.toISOString(),
      })),
    },
    { burrowId: src.burrowId, actorId },
  );
  return res.status === 'ok' ? res.result.changed : false;
}

/** Binds the House service's snapshot loader, sync handler, retry canceller, and exclusion saver. */
export function bindHouseService(services: Services): void {
  const reg = syncRegistryFor(services);
  reg.closed = false;
  const svc = houseServiceFor(services);
  svc.bind({
    syncSource: async (sourceId) => {
      await syncHouseSource(services, sourceId);
    },
    cancelSyncRetry: (sourceId) => {
      cancelHouseSourceSyncRetry(services, sourceId);
    },
    saveExclusions: async (sourceId, excluded) => {
      await saveHouseExcludedEntities(services, sourceId, excluded);
    },
    loadSnapshot: loadHouseSnapshot,
  });
  // Home Assistant's own copies of brought-over automations, followed live: what the bridge sees goes to the watch,
  // and an import or removal follows the new set at once.
  const originals = haOriginalsWatchFor(services);
  setHouseHaOriginalsFollower(services, {
    seen: (sourceId, seen) => originals.seen(sourceId, seen),
    followAgain: (burrowId) => svc.refreshBurrow(burrowId),
  });
}

/**
 * Attaches one house at startup: its bridges, and its alarm. Refreshing starts the alarm too; when the refresh
 * fails (a source that can't be reached, a sync that throws), the alarm is started anyway, since an armed house must
 * stay armed whatever its bridges do, and an alarm that fails to load tries again by itself.
 */
export async function attachHouseAtStartup(services: Services, burrowId: string): Promise<void> {
  const svc = houseServiceFor(services);
  try {
    await svc.refreshBurrow(burrowId);
  } catch (err) {
    services.log.warn(
      { burrowId, err: err instanceof Error ? err.name : typeof err },
      'house startup attach failed for one house',
    );
    await svc.alarm.startBurrow(burrowId);
  }
}

/**
 * Starts Whombat House on the running server: sweeps pre-start pending actions, attaches sources, runs an
 * initial startup sync for Home Assistant sources, and schedules hourly syncs, Victron polling, and pruning.
 */
export function startHouseService(services: Services): void {
  const startedAt = services.clock();
  bindHouseService(services);
  const svc = houseServiceFor(services);
  // A fired alarm's alert is followed by its room's camera, for the people who may see it.
  svc.alarm.setStillFollowUp(alarmStillFollowUp(services));
  // House automations listen before the house service connects: its first `hello` asks to be brought in step.
  houseAutomationsFor(services).start();
  svc.native.start();
  // Devices moved off Home Assistant that live automations listen to, signed so they start (house-moving.md).
  houseTriggersFor(services).start();
  // A brought-over automation turned on or off moves the handoff of a move that holds Home Assistant's original, so the
  // original is offered for switching off only while its replacement runs.
  stopReplacementListeners.set(services, followHaAutomationReplacements(services));
  // “Start with what Home Assistant showed” reads Home Assistant's HomeKit Bridges from the stored inventory.
  registerHouseAppleHomeHaReader(services, readHaAppleHomeBridges);
  houseHistoryRecorderFor(services).start();

  void recoverPendingHouseActions(services, startedAt).catch((err) => {
    services.log.warn(
      { err: err instanceof Error ? err.message : String(err) },
      'house startup action sweep failed',
    );
  });

  void pruneExpiredInventoryTokens(services, startedAt).catch((err) => {
    services.log.warn(
      { err: err instanceof Error ? err.message : String(err) },
      'house startup inventory token sweep failed',
    );
  });

  // Reconcile `/var/lib/whombat/house-native` at every server start before syncing native sources so
  // `whombat-house.service` starts (or stops) right away after a boot or backup restore. Then attach live bridges
  // for any existing houses, recover alarm state/siren deadlines, and run startup sync.
  void (async () => {
    await syncHouseNativeMarker(services);
    const existing = await services.db.select({ burrowId: houses.burrowId }).from(houses);
    // Each house on its own: one that fails doesn't keep the next one's bridges and alarm from starting.
    for (const h of existing) await attachHouseAtStartup(services, h.burrowId);
    svc.ha.retryDueExclusions();
    await syncAllHaSources(services);
    await syncAllNativeSources(services);
    await syncAllProtectSources(services);
    await houseHistoryRecorderFor(services).recoverUnwrittenHours();
    await resumePendingHistoryImports(services);
  })().catch((err) => {
    services.log.warn(
      { err: err instanceof Error ? err.message : String(err) },
      'house startup attach failed',
    );
  });

  services.housekeeping.add('house sync sources', SYNC_EVERY_MS, async () => {
    await syncHouseNativeMarker(services);
    svc.ha.retryDueExclusions();
    await syncAllHaSources(services);
    await syncAllNativeSources(services);
    await syncAllProtectSources(services);
  });

  // Native setups the person left (15 minutes without a turn, 2 minutes after their session ended): cancelled in the
  // house service, and their upload leftovers removed.
  services.housekeeping.add('house native setups', 30_000, async () => {
    sweepExpiredHouseSetups(services);
    await sweepHouseSetupUploads(services);
  });

  services.housekeeping.add('house prune actions', PRUNE_EVERY_MS, async () => {
    await pruneOldHouseActions(services);
  });

  services.housekeeping.add('house prune history', HISTORY_PRUNE_INTERVAL_MS, async () => {
    await houseHistoryRecorderFor(services).pruneShortHistory();
  });

  services.housekeeping.add('house forget removed history', HISTORY_FORGET_INTERVAL_MS, async () => {
    await houseHistoryRecorderFor(services).forgetRemovedHistory();
  });

  services.housekeeping.add('house prune inventory tokens', INVENTORY_TOKEN_PRUNE_MS, async () => {
    await pruneExpiredInventoryTokens(services);
  });

  services.housekeeping.add('house victron poll', VICTRON_REFRESH_MS, async () => {
    const polledSources = await services.db
      .select({
        id: houseSources.id,
        engine: houseSources.engine,
        connectionId: houseSources.connectionId,
        burrowId: houseSources.burrowId,
      })
      .from(houseSources)
      .where(eq(houseSources.enabled, true));
    for (const s of polledSources) {
      if (s.engine === 'victron') {
        await svc.victron.refresh(s.id, s.connectionId);
        svc.appleHome.sourceChanged(s.id);
        svc.scheduleUpdate(s.burrowId);
      } else if (s.engine === 'protect') {
        await svc.protect.refresh(s.id, s.connectionId);
      }
    }
  });

  services.housekeeping.add('house alerts check', ALERTS_CHECK_MS, async () => {
    await checkHousePresenceTransitions(services);
    const allHouses = await services.db.select({ burrowId: houses.burrowId }).from(houses);
    for (const h of allHouses) {
      const snapshot = await loadHouseSnapshot(services, h.burrowId, { includeAlerts: false });
      if (!snapshot) continue;
      const result = await syncHouseAlertsPass(services, h.burrowId, snapshot);
      if (result.openedCount > 0 || result.resolvedCount > 0) {
        svc.scheduleUpdate(h.burrowId);
      }
    }
  });
}

export function closeHouseService(services: Services): void {
  const reg = syncRegistries.get(services);
  if (reg) {
    reg.closed = true;
    for (const slot of reg.slots.values()) {
      if (slot.retryTimer) {
        clearTimeout(slot.retryTimer);
        slot.retryTimer = null;
      }
      const pending = slot.nextWaiters.splice(0);
      for (const w of pending) w(false);
    }
    reg.slots.clear();
  }
  stopReplacementListeners.get(services)?.();
  stopReplacementListeners.delete(services);
  setHouseHaOriginalsFollower(services, null);
  closeHaOriginalsWatch(services);
  registerHouseAppleHomeHaReader(services, null);
  houseTriggersFor(services).close();
  closeHistoryImportWorkers(services);
  void houseHistoryRecorderFor(services).close();
  houseAutomationsFor(services).close();
  houseServiceFor(services).close();
}

export * from './access';
export * from './alarm-commands';
export * from './alarm-notify';
export * from './alarm-reads';
export * from './alarm-runtime';
export * from './alarm-tools';
export * from './alerts';
export * from './automations-commands';
export * from './automations-lookup';
export * from './automations-service';
export * from './automations-state';
export * from './automations-watch';
export * from './commands';
export * from './commands-inventory';
export * from './commands-moving';
export * from './engine';
export * from './ha-bridge';
export * from './ha-inventory';
export * from './ha-mapper';
export * from './history-import';
export * from './history-reads';
export * from './history-recorder';
export * from './inventory-reads';
export * from './moving';
export * from './native-engine';
export * from './native-marker';
export * from './native-setup';
export * from './native-token';
export * from './presence';
export * from './protect-engine';
export * from './reads';
export * from './room-screens';
export * from './routes';
export * from './service';
export * from './snapshot';
export * from './stills';
export * from './tools';
export * from './victron-engine';
export * from './visibility';
export * from './watch';
export * from './weather';
export * from './why-on';
