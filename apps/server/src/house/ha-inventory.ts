/**
 * Home Assistant inventory reader & short-lived admin token helpers.
 *
 * - Seals the owner's short-lived Home Assistant admin token with `KeyCustody.seal` bound to
 *   `house_inventory_token:<houseId>:<sourceId>`, valid for at most 24 hours, never logged or returned.
 * - Opens a short-lived 32 MiB socket of its own (`HaLivePool.withReadSocket`) so bulk inventory reads
 *   never disturb the shared live trigger socket.
 * - Falls back gracefully when no admin token is held: reads what a non-admin user may (registries,
 *   states, services, scenes) and records structured `missingParts` for everything refused.
 * - Reads `search/related` on demand for a single device or entity, or for a move's devices together, never in bulk
 *   during refresh.
 */
import {
  type HouseInventoryMissingPart,
  type HouseInventoryStoredSnapshot,
  mapHaInventoryReplies,
  parseHomeKitDiagnostics,
  parseHomeKitFilter,
  type RawHaConfigEntry,
  type RawHaHomeKitDiagnostic,
  type RawHaInventoryArea,
  type RawHaInventoryDevice,
  type RawHaInventoryEntity,
  type RawHaInventoryState,
  type RawHaManifest,
} from '@whombat/core';
import { resolveCredential } from '../connections/credentials';
import { connectionFetch, pinOf } from '../connections/http';
import type { CatalogConnectionRow } from '../connections/types';
import type { KeyCustody } from '../keys/custody';
import type { Services } from '../services';
import { haLivePoolFor } from '../things/kinds/ha-live';
import { HaAuthInvalid, type HaLive, type HaResult } from '../things/kinds/ha-socket';

/** Admin tokens are held for at most 24 hours unless dropped sooner when closing the inventory. */
export const HOUSE_INVENTORY_TOKEN_TTL_MS = 24 * 60 * 60 * 1000;
/** Overall deadline for a single inventory refresh; unfinished parts are reported in `missingParts`. */
export const INVENTORY_REFRESH_DEADLINE_MS = 75_000;
/** Maximum per-entity config fetches for automations and for scripts before reporting an incomplete read. */
export const INVENTORY_MAX_CONFIG_CALLS = 300;

const INVENTORY_SOCKET_TIMEOUT_MS = 25_000;
const INVENTORY_CALL_TIMEOUT_MS = 15_000;
const RELATED_SOCKET_TIMEOUT_MS = 15_000;
const RELATED_CALL_TIMEOUT_MS = 10_000;
const CONFIG_CONCURRENCY = 8;
const MAX_REST_BYTES = 2 * 1024 * 1024;
/** HomeKit diagnostics JSON can be several MiB on large bridges; allow up to 8 MiB for that download only. */
export const HOMEKIT_DIAGNOSTICS_MAX_BYTES = 8 * 1024 * 1024;

export function houseInventoryTokenAad(houseId: string, sourceId: string): string {
  return `house_inventory_token:${houseId}:${sourceId}`;
}

export function sealInventoryAdminToken(
  custody: KeyCustody,
  houseId: string,
  sourceId: string,
  token: string,
): string {
  return custody.seal(houseInventoryTokenAad(houseId, sourceId), token);
}

export function openInventoryAdminToken(
  custody: KeyCustody,
  houseId: string,
  sourceId: string,
  sealed: string,
): string | null {
  try {
    return custody.open(houseInventoryTokenAad(houseId, sourceId), sealed);
  } catch {
    return null;
  }
}

export type InventoryRestFetcher = (
  row: CatalogConnectionRow,
  path: string,
  bearerToken: string,
  options?: { deadlineMs?: number; maxBytes?: number },
) => Promise<{ ok: boolean; status: number; json: unknown }>;

const restFetchers = new WeakMap<Services, InventoryRestFetcher>();
const refreshDeadlines = new WeakMap<Services, number>();

/** Tests only: stubs Home Assistant REST reads (HomeKit diagnostics / scene configs) for a `Services` instance. */
export function setInventoryRestFetcherForTest(
  services: Services,
  fetcher: InventoryRestFetcher | null,
): void {
  if (fetcher === null) restFetchers.delete(services);
  else restFetchers.set(services, fetcher);
}

/** Tests only: overrides the overall inventory refresh deadline (ms) for a `Services` instance. */
export function setInventoryRefreshDeadlineForTest(services: Services, ms: number | null): void {
  if (ms === null) refreshDeadlines.delete(services);
  else refreshDeadlines.set(services, ms);
}

export async function fetchHaRestJson(
  services: Services,
  row: CatalogConnectionRow,
  path: string,
  bearerToken: string,
  deadlineMs = 10_000,
  maxBytes = MAX_REST_BYTES,
): Promise<{ ok: boolean; status: number; json: unknown }> {
  const cappedDeadline = Math.max(1, deadlineMs);
  const custom = restFetchers.get(services);
  if (custom) {
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        custom(row, path, bearerToken, { deadlineMs: cappedDeadline, maxBytes }),
        new Promise<{ ok: boolean; status: number; json: unknown }>((resolve) => {
          timer = setTimeout(() => resolve({ ok: false, status: 0, json: null }), cappedDeadline);
          timer.unref?.();
        }),
      ]);
    } catch {
      return { ok: false, status: 0, json: null };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  const url = `${row.baseUrl.replace(/\/+$/, '')}${path}`;
  try {
    const res = await connectionFetch(
      services,
      url,
      {
        method: 'GET',
        headers: {
          authorization: `Bearer ${bearerToken}`,
          accept: 'application/json',
        },
      },
      {
        ...pinOf(row),
        deadlineMs: cappedDeadline,
        maxBytes,
        effect: 'house.inventory.read',
      },
    );
    if (res.status < 200 || res.status >= 300) {
      return { ok: false, status: res.status, json: null };
    }
    const text = Buffer.from(res.body).toString('utf8');
    return { ok: true, status: res.status, json: JSON.parse(text) as unknown };
  } catch {
    return { ok: false, status: 0, json: null };
  }
}

export async function resolveConnectionBearer(
  services: Services,
  row: CatalogConnectionRow,
): Promise<string | null> {
  try {
    const { credential } = await resolveCredential(services, row, { forceRefresh: false });
    const header = Object.entries(credential.headers).find(([k]) => k.toLowerCase() === 'authorization')?.[1];
    const match = header?.match(/^Bearer\s+(.+)$/i);
    return match?.[1] ?? null;
  } catch {
    return null;
  }
}

export function isAccessDenied(res: HaResult): boolean {
  if (res.success) return false;
  const code = res.code.toLowerCase();
  return code === 'unauthorized' || code === 'forbidden' || code === 'admin_required';
}

function isConfigNotFound(res: HaResult): boolean {
  if (res.success) return false;
  return res.code.toLowerCase() === 'not_found';
}

function isSocketLost(res: HaResult): boolean {
  if (res.success) return false;
  const code = res.code.toLowerCase();
  return code === 'closed' || code === 'not_sent';
}

function fallbackAreasFromSnapshot(
  prev: HouseInventoryStoredSnapshot | null | undefined,
): RawHaInventoryArea[] {
  if (!prev) return [];
  const ids = new Set<string>([
    ...Object.keys(prev.areaNames ?? {}),
    ...Object.keys(prev.areaFloorIds ?? {}),
    ...Object.keys(prev.areaLabels ?? {}),
  ]);
  const out: RawHaInventoryArea[] = [];
  for (const areaId of ids) {
    out.push({
      area_id: areaId,
      name: prev.areaNames?.[areaId],
      floor_id: prev.areaFloorIds?.[areaId] ?? null,
      labels: prev.areaLabels?.[areaId] ?? [],
    });
  }
  return out;
}

function asArray<T>(v: unknown): T[] {
  return Array.isArray(v) ? (v as T[]) : [];
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/** Runs `worker` over `items` with bounded concurrency, preserving order and stopping early when `shouldStop()` flips. */
async function mapBounded<T>(
  items: readonly T[],
  concurrency: number,
  shouldStop: () => boolean,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  let idx = 0;
  const run = async () => {
    while (!shouldStop()) {
      const i = idx++;
      if (i >= items.length) break;
      const item = items[i];
      if (item !== undefined) await worker(item);
    }
  };
  const slots = Math.min(concurrency, items.length);
  await Promise.all(Array.from({ length: slots }, () => run()));
}

export type VerifyAdminTokenResult =
  | { status: 'ok' }
  | { status: 'rejected' }
  | { status: 'not_admin' }
  | { status: 'unreachable' };

/**
 * Verifies a candidate Home Assistant admin token against the connection's Home Assistant instance:
 * confirms authentication (`auth_ok`) and administrator privilege via `auth/current_user` (`is_admin`).
 */
export async function verifyHaAdminToken(
  services: Services,
  row: CatalogConnectionRow,
  token: string,
): Promise<VerifyAdminTokenResult> {
  try {
    return await haLivePoolFor(services).withReadSocket(
      row,
      15_000,
      async (ha) => {
        const res = await ha.call('auth/current_user', {}, 10_000);
        if (!res.success) {
          if (isAccessDenied(res)) return { status: 'not_admin' as const };
          return { status: 'unreachable' as const };
        }
        const user = asRecord(res.result);
        if (user?.is_admin === true) return { status: 'ok' as const };
        if (user && typeof user.is_admin === 'boolean') return { status: 'not_admin' as const };
        return { status: 'unreachable' as const };
      },
      { accessToken: token },
    );
  } catch (err) {
    if (err instanceof HaAuthInvalid) return { status: 'rejected' };
    return { status: 'unreachable' };
  }
}

export type ReadHaInventoryOutcome =
  | { ok: true; snapshot: HouseInventoryStoredSnapshot }
  | { ok: false; reason: 'admin_token_rejected' | 'unreachable' };

async function readPerEntityConfigs(
  ha: HaLive,
  commandType: 'automation/config' | 'script/config',
  entityIds: readonly string[],
  deadlineAt: number,
): Promise<{
  configs: Record<string, Record<string, unknown> | null>;
  denied: boolean;
  incomplete: boolean;
}> {
  const configs: Record<string, Record<string, unknown> | null> = {};
  if (entityIds.length === 0) return { configs, denied: false, incomplete: false };

  const truncated = entityIds.length > INVENTORY_MAX_CONFIG_CALLS;
  const capped = entityIds.slice(0, INVENTORY_MAX_CONFIG_CALLS);
  let incomplete = truncated;
  const pastDeadline = () => Date.now() >= deadlineAt;

  if (pastDeadline()) {
    return { configs, denied: false, incomplete: true };
  }

  // Probe the first entity before fanning out so non-admin reads stop after one refusal.
  const firstId = capped[0];
  if (!firstId) return { configs, denied: false, incomplete };
  const firstTimeout = Math.max(1, Math.min(INVENTORY_CALL_TIMEOUT_MS, deadlineAt - Date.now()));
  const firstRes = await ha.call(commandType, { entity_id: firstId }, firstTimeout);
  if (isAccessDenied(firstRes)) {
    return { configs, denied: true, incomplete };
  }
  if (firstRes.success) {
    const rec = asRecord(firstRes.result);
    configs[firstId] = asRecord(rec?.config) ?? rec;
  } else if (isConfigNotFound(firstRes)) {
    configs[firstId] = null;
  } else {
    // Any non-`not_found` failure (`timeout`, `closed`, `not_sent`, etc.) marks this config section incomplete.
    if (isSocketLost(firstRes) || pastDeadline()) {
      return { configs, denied: false, incomplete: true };
    }
    incomplete = true;
    configs[firstId] = null;
  }

  let denied = false;
  let socketLost = false;
  await mapBounded(
    capped.slice(1),
    CONFIG_CONCURRENCY,
    () => denied || socketLost || pastDeadline(),
    async (eid) => {
      const rem = deadlineAt - Date.now();
      if (rem <= 0) {
        incomplete = true;
        return;
      }
      const res = await ha.call(
        commandType,
        { entity_id: eid },
        Math.max(1, Math.min(INVENTORY_CALL_TIMEOUT_MS, rem)),
      );
      if (isAccessDenied(res)) {
        denied = true;
        return;
      }
      if (res.success) {
        const rec = asRecord(res.result);
        configs[eid] = asRecord(rec?.config) ?? rec;
      } else if (isConfigNotFound(res)) {
        configs[eid] = null;
      } else {
        incomplete = true;
        if (isSocketLost(res)) {
          socketLost = true;
          return;
        }
        configs[eid] = null;
      }
    },
  );
  if (!denied && Object.keys(configs).length < capped.length) {
    incomplete = true;
  }
  return { configs, denied, incomplete };
}

/**
 * Reads the full Home Assistant inventory over a short-lived 32 MiB socket of its own, bounded by an
 * overall refresh deadline. Uses `adminToken` when supplied; checks `auth/current_user` (`is_admin`)
 * on every read so `readWithAdminToken` reflects actual administrator privilege, and marks any
 * refused, capped, or deadline-trimmed parts in `missingParts`.
 */
export async function readHaInventory(
  services: Services,
  row: CatalogConnectionRow,
  options: {
    adminToken: string | null;
    deviceDescriptionNames?: readonly string[];
    previousSnapshot?: HouseInventoryStoredSnapshot | null;
    deadlineMs?: number;
  },
): Promise<ReadHaInventoryOutcome> {
  const { adminToken } = options;
  const totalDeadlineMs =
    options.deadlineMs ?? refreshDeadlines.get(services) ?? INVENTORY_REFRESH_DEADLINE_MS;
  const deadlineAt = Date.now() + totalDeadlineMs;
  const remainingMs = (cap: number) => Math.max(0, Math.min(cap, deadlineAt - Date.now()));
  const pastDeadline = () => Date.now() >= deadlineAt;

  try {
    return await haLivePoolFor(services).withReadSocket(
      row,
      Math.max(1, remainingMs(INVENTORY_SOCKET_TIMEOUT_MS)),
      async (ha) => {
        const phase1Timeout = Math.max(1, remainingMs(INVENTORY_CALL_TIMEOUT_MS));
        const [
          currentUserRes,
          configRes,
          areasRes,
          devicesRes,
          entitiesRes,
          statesRes,
          servicesRes,
          entriesRes,
        ] = await Promise.all([
          ha.call('auth/current_user', {}, phase1Timeout),
          ha.call('get_config', {}, phase1Timeout),
          ha.call('config/area_registry/list', {}, phase1Timeout),
          ha.call('config/device_registry/list', {}, phase1Timeout),
          ha.call('config/entity_registry/list', {}, phase1Timeout),
          ha.call('get_states', {}, phase1Timeout),
          ha.call('get_services', {}, phase1Timeout),
          ha.call('config_entries/get', {}, phase1Timeout),
        ]);

        // Never overwrite a good stored snapshot if device, entity, or state reads failed.
        if (!devicesRes.success || !entitiesRes.success || !statesRes.success) {
          return { ok: false as const, reason: 'unreachable' as const };
        }

        const currentUser = currentUserRes.success ? asRecord(currentUserRes.result) : null;
        const hasAdminAccess = currentUser?.is_admin === true;

        const missingParts: HouseInventoryMissingPart[] = [];
        if (!areasRes.success) missingParts.push('areas');
        if (!entriesRes.success) missingParts.push('config_entries');
        if (!servicesRes.success) missingParts.push('services');

        const cfgRec = asRecord(configRes.success ? configRes.result : null);
        const haVersion =
          (typeof cfgRec?.version === 'string' ? cfgRec.version : null) ?? ha.haVersion ?? null;
        const areas = areasRes.success
          ? asArray<RawHaInventoryArea>(areasRes.result)
          : fallbackAreasFromSnapshot(options.previousSnapshot);
        const devices = asArray<RawHaInventoryDevice>(devicesRes.success ? devicesRes.result : null);
        const entities = asArray<RawHaInventoryEntity>(entitiesRes.success ? entitiesRes.result : null);
        const states = asArray<RawHaInventoryState>(statesRes.success ? statesRes.result : null);
        const rawServices = servicesRes.success
          ? (asRecord(servicesRes.result) as Record<string, Record<string, Record<string, unknown>>> | null)
          : null;
        const configEntries = entriesRes.success ? asArray<RawHaConfigEntry>(entriesRes.result) : null;

        // Fetch manifests only for the house's config entry domains when available, falling back to plain `manifest/list`.
        let manifests: RawHaManifest[] | null = null;
        const entryDomains =
          configEntries !== null
            ? [
                ...new Set(
                  configEntries
                    .filter((e) => e.source !== 'ignore')
                    .map((e) => e.domain.trim().toLowerCase())
                    .filter(Boolean),
                ),
              ].sort()
            : null;

        if (entryDomains !== null && entryDomains.length === 0) {
          manifests = [];
        } else if (pastDeadline()) {
          missingParts.push('manifests');
        } else {
          let manifestsRes: HaResult;
          if (entryDomains && entryDomains.length > 0) {
            manifestsRes = await ha.call(
              'manifest/list',
              { integrations: entryDomains },
              Math.max(1, remainingMs(INVENTORY_CALL_TIMEOUT_MS)),
            );
            if (!manifestsRes.success && !pastDeadline() && !isAccessDenied(manifestsRes)) {
              manifestsRes = await ha.call(
                'manifest/list',
                {},
                Math.max(1, remainingMs(INVENTORY_CALL_TIMEOUT_MS)),
              );
            }
          } else {
            manifestsRes = await ha.call(
              'manifest/list',
              {},
              Math.max(1, remainingMs(INVENTORY_CALL_TIMEOUT_MS)),
            );
          }
          if (manifestsRes.success) {
            manifests = asArray<RawHaManifest>(manifestsRes.result);
          } else {
            missingParts.push('manifests');
          }
        }

        const automationEntityIds = new Set<string>();
        const scriptEntityIds = new Set<string>();
        const scenesMissingEntities: { entityId: string; sceneId: string }[] = [];

        for (const st of states) {
          if (st.entity_id.startsWith('automation.')) automationEntityIds.add(st.entity_id);
          else if (st.entity_id.startsWith('script.')) scriptEntityIds.add(st.entity_id);
          else if (st.entity_id.startsWith('scene.')) {
            const hasAttrEntities =
              Array.isArray(st.attributes?.entity_id) && st.attributes.entity_id.length > 0;
            const sceneId = typeof st.attributes?.id === 'string' ? st.attributes.id : null;
            if (!hasAttrEntities && sceneId) {
              scenesMissingEntities.push({ entityId: st.entity_id, sceneId });
            }
          }
        }
        for (const ent of entities) {
          if (ent.entity_id.startsWith('automation.')) automationEntityIds.add(ent.entity_id);
          else if (ent.entity_id.startsWith('script.')) scriptEntityIds.add(ent.entity_id);
        }

        const [autoResult, scriptResult] = await Promise.all([
          readPerEntityConfigs(ha, 'automation/config', [...automationEntityIds].sort(), deadlineAt),
          readPerEntityConfigs(ha, 'script/config', [...scriptEntityIds].sort(), deadlineAt),
        ]);
        if (autoResult.denied || autoResult.incomplete) missingParts.push('automation_configs');
        if (scriptResult.denied || scriptResult.incomplete) missingParts.push('script_configs');

        // Optional admin-only REST enrichment (under connection destination policy) for HomeKit diagnostics
        // and scene configs when config_entries/get omitted options or scene state attributes lacked entities.
        const homekitNeedingDiag = (configEntries ?? []).filter((e) => {
          if (e.domain !== 'homekit' || e.source === 'ignore') return false;
          const inlineFilter =
            parseHomeKitFilter(asRecord(e.options)?.filter) ?? parseHomeKitFilter(asRecord(e.data)?.filter);
          return inlineFilter === null;
        });

        const homekitDiagnostics: Record<string, RawHaHomeKitDiagnostic> = {};
        const sceneConfigs: Record<string, Record<string, unknown> | null> = {};

        const needsRest =
          hasAdminAccess &&
          !pastDeadline() &&
          (homekitNeedingDiag.length > 0 || scenesMissingEntities.length > 0);
        const restToken = needsRest ? (adminToken ?? (await resolveConnectionBearer(services, row))) : null;

        if (restToken) {
          for (const hk of homekitNeedingDiag.slice(0, 20)) {
            if (pastDeadline()) break;
            const diagRes = await fetchHaRestJson(
              services,
              row,
              `/api/diagnostics/config_entry/${encodeURIComponent(hk.entry_id)}`,
              restToken,
              Math.max(1, remainingMs(10_000)),
              HOMEKIT_DIAGNOSTICS_MAX_BYTES,
            );
            if (diagRes.ok) {
              const extracted = parseHomeKitDiagnostics(diagRes.json);
              if (extracted) homekitDiagnostics[hk.entry_id] = extracted;
            }
          }

          let sceneDenied = false;
          let sceneIncomplete = scenesMissingEntities.length > 60;
          for (const sc of scenesMissingEntities.slice(0, 60)) {
            if (sceneDenied) break;
            if (pastDeadline()) {
              sceneIncomplete = true;
              break;
            }
            const res = await fetchHaRestJson(
              services,
              row,
              `/api/config/scene/config/${encodeURIComponent(sc.sceneId)}`,
              restToken,
              Math.max(1, remainingMs(10_000)),
            );
            if (res.status === 401 || res.status === 403) {
              sceneDenied = true;
              break;
            }
            if (res.ok) {
              sceneConfigs[sc.entityId] = asRecord(res.json);
            } else if (pastDeadline()) {
              sceneIncomplete = true;
              break;
            }
          }
          if (sceneDenied || sceneIncomplete) missingParts.push('scene_configs');
        } else if (scenesMissingEntities.length > 0) {
          missingParts.push('scene_configs');
        }

        if (!entriesRes.success && !missingParts.includes('homekit_filters')) {
          missingParts.push('homekit_filters');
        }

        const snapshot = mapHaInventoryReplies({
          haVersion,
          readWithAdminToken: hasAdminAccess,
          missingParts,
          configEntries,
          manifests,
          areas,
          devices,
          entities,
          states,
          services: rawServices,
          automationConfigs: autoResult.configs,
          scriptConfigs: scriptResult.configs,
          sceneConfigs,
          homekitDiagnostics,
          deviceDescriptionNames: options.deviceDescriptionNames,
        });
        return { ok: true as const, snapshot };
      },
      adminToken ? { accessToken: adminToken } : undefined,
    );
  } catch (err) {
    if (err instanceof HaAuthInvalid && adminToken) {
      return { ok: false, reason: 'admin_token_rejected' };
    }
    return { ok: false, reason: 'unreachable' };
  }
}

export type ReadHaRelatedOutcome =
  | {
      ok: true;
      accessDenied: boolean;
      related: Record<string, string[]>;
    }
  | { ok: false; reason: 'admin_token_rejected' | 'unreachable' };

/**
 * Calls Home Assistant's `search/related` for a single device or standalone entity on demand.
 */
export async function readHaRelated(
  services: Services,
  row: CatalogConnectionRow,
  options: {
    adminToken: string | null;
    itemType: 'device' | 'entity';
    itemId: string;
  },
): Promise<ReadHaRelatedOutcome> {
  const { adminToken, itemType, itemId } = options;
  try {
    return await haLivePoolFor(services).withReadSocket(
      row,
      RELATED_SOCKET_TIMEOUT_MS,
      async (ha) => {
        const res = await ha.call(
          'search/related',
          { item_type: itemType, item_id: itemId },
          RELATED_CALL_TIMEOUT_MS,
        );
        if (isAccessDenied(res)) {
          return { ok: true as const, accessDenied: true, related: {} };
        }
        if (!res.success) {
          return { ok: false as const, reason: 'unreachable' as const };
        }
        const raw = asRecord(res.result) ?? {};
        const related: Record<string, string[]> = {};
        for (const [k, v] of Object.entries(raw)) {
          if (Array.isArray(v)) {
            related[k] = v.filter((x): x is string => typeof x === 'string' && x.length > 0);
          }
        }
        return { ok: true as const, accessDenied: false, related };
      },
      adminToken ? { accessToken: adminToken } : undefined,
    );
  } catch (err) {
    if (err instanceof HaAuthInvalid && adminToken) {
      return { ok: false, reason: 'admin_token_rejected' };
    }
    return { ok: false, reason: 'unreachable' };
  }
}

/** One thing to ask `search/related` about: a Home Assistant device, or an entity without one. */
export interface HaRelatedItem {
  itemType: 'device' | 'entity';
  itemId: string;
}

export interface ReadHaRelatedManyOutcome {
  /** What Home Assistant said for each item it answered, by `relatedItemKey`. */
  related: Map<string, Record<string, string[]>>;
  /** Home Assistant refused the question (no admin token, or it was rejected). */
  accessDenied: boolean;
  /** False when Home Assistant didn't answer for every item in time: the caller says it used the stored list. */
  complete: boolean;
}

/** All of a move's related reads together, so a preview of a thousand KNX entities still answers quickly. */
export const RELATED_MANY_LIMIT_MS = 15_000;
const RELATED_MANY_CONCURRENCY = 8;
/** A preview's answers serve the prepare that follows it, so confirming never waits for the same reads again. */
const RELATED_REUSE_MS = 2 * 60_000;
const RELATED_REUSE_MAX = 10_000;
const relatedReads = new Map<string, { at: number; related: Record<string, string[]> }>();
/** A connection whose reads just ran out of time: until then its moves use the stored list straight away. */
const relatedTooSlow = new Map<string, number>();

export const relatedItemKey = (item: HaRelatedItem): string => `${item.itemType}:${item.itemId}`;

/** What to ask about a moving device: its Home Assistant device, else its first entity (one without a device). */
export function relatedItemOf(plan: {
  haDeviceId: string | null;
  haEntityIds: readonly string[];
}): HaRelatedItem | null {
  if (plan.haDeviceId) return { itemType: 'device', itemId: plan.haDeviceId };
  const [entityId] = plan.haEntityIds;
  return entityId ? { itemType: 'entity', itemId: entityId } : null;
}

function relatedOf(res: HaResult): Record<string, string[]> {
  const raw = res.success ? (asRecord(res.result) ?? {}) : {};
  const related: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (Array.isArray(v)) related[k] = v.filter((x): x is string => typeof x === 'string' && x.length > 0);
  }
  return related;
}

/**
 * Asks Home Assistant's `search/related` about many devices and entities over one socket, a few at a time, within one
 * time limit. With `reuse` (a prepare right after its preview) what it answered in the last two minutes isn't asked
 * again; without it (a preview the owner opens) it is, so an automation added meanwhile shows. After a read ran out of
 * time the connection isn't asked for two minutes, and the caller falls back to the stored inventory for what's missing.
 */
export async function readHaRelatedMany(
  services: Services,
  row: CatalogConnectionRow,
  options: {
    adminToken: string | null;
    items: readonly HaRelatedItem[];
    reuse?: boolean;
    limitMs?: number;
    now?: () => number;
    withSocket?: <T>(timeoutMs: number, fn: (ha: Pick<HaLive, 'call'>) => Promise<T>) => Promise<T>;
  },
): Promise<ReadHaRelatedManyOutcome> {
  const now = options.now ?? Date.now;
  const started = now();
  const deadline = started + (options.limitMs ?? RELATED_MANY_LIMIT_MS);
  const related = new Map<string, Record<string, string[]>>();
  const missingByKey = new Map<string, HaRelatedItem>();
  for (const item of options.items) {
    const key = relatedItemKey(item);
    const hit = relatedReads.get(`${row.id}\u0000${key}`);
    if (options.reuse && hit && started - hit.at < RELATED_REUSE_MS) related.set(key, hit.related);
    else missingByKey.set(key, item);
  }
  const missing = [...missingByKey.values()];
  if (missing.length === 0) return { related, accessDenied: false, complete: true };
  if ((relatedTooSlow.get(row.id) ?? 0) > started) return { related, accessDenied: false, complete: false };

  const withSocket =
    options.withSocket ??
    (<T>(timeoutMs: number, fn: (ha: Pick<HaLive, 'call'>) => Promise<T>) =>
      haLivePoolFor(services).withReadSocket(
        row,
        timeoutMs,
        fn,
        options.adminToken ? { accessToken: options.adminToken } : undefined,
      ));
  let accessDenied = false;
  let failed = false;
  const stop = () => accessDenied || failed || now() >= deadline;
  try {
    await withSocket(Math.min(RELATED_SOCKET_TIMEOUT_MS, deadline - started), (ha) =>
      mapBounded(missing, RELATED_MANY_CONCURRENCY, stop, async (item) => {
        const left = deadline - now();
        if (left <= 0) return;
        const res = await ha.call(
          'search/related',
          { item_type: item.itemType, item_id: item.itemId },
          Math.min(RELATED_CALL_TIMEOUT_MS, left),
        );
        if (isAccessDenied(res)) accessDenied = true;
        else if (!res.success) failed = true;
        else {
          const key = relatedItemKey(item);
          const answer = relatedOf(res);
          related.set(key, answer);
          if (relatedReads.size >= RELATED_REUSE_MAX) relatedReads.clear();
          relatedReads.set(`${row.id}\u0000${key}`, { at: now(), related: answer });
        }
      }),
    );
  } catch (err) {
    if (err instanceof HaAuthInvalid && options.adminToken) accessDenied = true;
    else failed = true;
  }
  const complete = [...missingByKey.keys()].every((key) => related.has(key));
  if (!complete && !accessDenied && now() >= deadline) relatedTooSlow.set(row.id, now() + RELATED_REUSE_MS);
  return { related, accessDenied, complete: complete || accessDenied };
}

/**
 * Home Assistant's states of these entities now, read once (`get_states`), by entity id in lower case; null when Home
 * Assistant didn't answer. An entity it doesn't list (its integration is off) is left out.
 */
export async function readHaEntityStates(
  services: Services,
  row: CatalogConnectionRow,
  entityIds: readonly string[],
): Promise<Map<string, string> | null> {
  const wanted = new Set(entityIds.map((e) => e.toLowerCase()));
  try {
    return await haLivePoolFor(services).withReadSocket(row, RELATED_SOCKET_TIMEOUT_MS, async (ha) => {
      const res = await ha.call('get_states', {}, RELATED_CALL_TIMEOUT_MS);
      if (!res.success || !Array.isArray(res.result)) return null;
      const out = new Map<string, string>();
      for (const item of res.result) {
        const rec = asRecord(item);
        const id = typeof rec?.entity_id === 'string' ? rec.entity_id.toLowerCase() : null;
        if (id && wanted.has(id) && typeof rec?.state === 'string') out.set(id, rec.state);
      }
      return out;
    });
  } catch {
    return null;
  }
}
