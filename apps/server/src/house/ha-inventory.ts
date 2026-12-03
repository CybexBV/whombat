/**
 * Home Assistant inventory reader & short-lived admin token helpers.
 *
 * - Seals the owner's short-lived Home Assistant admin token with `KeyCustody.seal` bound to
 *   `house_inventory_token:<houseId>:<sourceId>`, valid for at most 24 hours, never logged or returned.
 * - Opens a short-lived 32 MiB socket of its own (`HaLivePool.withReadSocket`) so bulk inventory reads
 *   never disturb the shared live trigger socket.
 * - Falls back gracefully when no admin token is held: reads what a non-admin user may (registries,
 *   states, services, scenes) and records structured `missingParts` for everything refused.
 * - Reads `search/related` on demand for a single device or entity, never in bulk during refresh.
 */
import {
  type HouseInventoryMissingPart,
  type HouseInventoryStoredSnapshot,
  mapHaInventoryReplies,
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

const INVENTORY_SOCKET_TIMEOUT_MS = 25_000;
const INVENTORY_CALL_TIMEOUT_MS = 15_000;
const RELATED_SOCKET_TIMEOUT_MS = 15_000;
const RELATED_CALL_TIMEOUT_MS = 10_000;
const CONFIG_CONCURRENCY = 8;
const MAX_CONFIG_CALLS = 300;
const MAX_REST_BYTES = 2 * 1024 * 1024;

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
) => Promise<{ ok: boolean; status: number; json: unknown }>;

const restFetchers = new WeakMap<Services, InventoryRestFetcher>();

/** Tests only: stubs Home Assistant REST reads (HomeKit diagnostics / scene configs) for a `Services` instance. */
export function setInventoryRestFetcherForTest(
  services: Services,
  fetcher: InventoryRestFetcher | null,
): void {
  if (fetcher === null) restFetchers.delete(services);
  else restFetchers.set(services, fetcher);
}

async function fetchHaRestJson(
  services: Services,
  row: CatalogConnectionRow,
  path: string,
  bearerToken: string,
): Promise<{ ok: boolean; status: number; json: unknown }> {
  const custom = restFetchers.get(services);
  if (custom) return custom(row, path, bearerToken);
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
        deadlineMs: 10_000,
        maxBytes: MAX_REST_BYTES,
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

async function resolveConnectionBearer(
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

function isAccessDenied(res: HaResult): boolean {
  if (res.success) return false;
  const code = res.code.toLowerCase();
  return code === 'unauthorized' || code === 'forbidden' || code === 'admin_required';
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
 * confirms both authentication (`auth_ok`) and admin privilege (`config_entries/get`).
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
        const res = await ha.call('config_entries/get', {}, 10_000);
        if (res.success) return { status: 'ok' as const };
        if (isAccessDenied(res)) return { status: 'not_admin' as const };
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

function extractHomeKitDiagnostic(json: unknown): RawHaHomeKitDiagnostic | null {
  const root = asRecord(json);
  if (!root) return null;
  const data = asRecord(root.data) ?? root;
  const ce = asRecord(data.config_entry) ?? asRecord(data.entry);
  const options = asRecord(ce?.options) ?? asRecord(data.options);
  const ceData = asRecord(ce?.data);
  const filter = asRecord(options?.filter) ?? asRecord(ceData?.filter) ?? asRecord(data.filter);
  const modeVal = options?.mode ?? ceData?.mode ?? data.mode;
  const mode = typeof modeVal === 'string' ? modeVal : null;

  const exposedEntityIds: string[] = [];
  const accessories =
    asRecord(data.accessories) ?? (Array.isArray(data.accessories) ? data.accessories : null);
  if (Array.isArray(accessories)) {
    for (const acc of accessories) {
      const rec = asRecord(acc);
      if (typeof rec?.entity_id === 'string') exposedEntityIds.push(rec.entity_id);
    }
  } else if (accessories) {
    for (const acc of Object.values(accessories)) {
      const rec = asRecord(acc);
      if (typeof rec?.entity_id === 'string') exposedEntityIds.push(rec.entity_id);
    }
  }

  if (!filter && exposedEntityIds.length === 0 && !mode) return null;
  return {
    mode,
    filter,
    ...(exposedEntityIds.length > 0 ? { exposedEntityIds } : {}),
  };
}

async function readPerEntityConfigs(
  ha: HaLive,
  commandType: 'automation/config' | 'script/config',
  entityIds: readonly string[],
): Promise<{ configs: Record<string, Record<string, unknown> | null>; denied: boolean }> {
  const configs: Record<string, Record<string, unknown> | null> = {};
  if (entityIds.length === 0) return { configs, denied: false };

  const capped = entityIds.slice(0, MAX_CONFIG_CALLS);
  // Probe the first entity before fanning out so non-admin reads stop after one refusal.
  const firstId = capped[0];
  if (!firstId) return { configs, denied: false };
  const firstRes = await ha.call(commandType, { entity_id: firstId }, INVENTORY_CALL_TIMEOUT_MS);
  if (isAccessDenied(firstRes)) {
    return { configs, denied: true };
  }
  if (firstRes.success) {
    const rec = asRecord(firstRes.result);
    configs[firstId] = asRecord(rec?.config) ?? rec;
  } else {
    configs[firstId] = null;
  }

  let denied = false;
  await mapBounded(
    capped.slice(1),
    CONFIG_CONCURRENCY,
    () => denied,
    async (eid) => {
      const res = await ha.call(commandType, { entity_id: eid }, INVENTORY_CALL_TIMEOUT_MS);
      if (isAccessDenied(res)) {
        denied = true;
        return;
      }
      if (res.success) {
        const rec = asRecord(res.result);
        configs[eid] = asRecord(rec?.config) ?? rec;
      } else {
        configs[eid] = null;
      }
    },
  );
  return { configs, denied };
}

/**
 * Reads the full Home Assistant inventory over a short-lived 32 MiB socket of its own.
 * Uses `adminToken` when supplied; otherwise signs in with the connection's own credential and
 * records which admin-only parts could not be read.
 */
export async function readHaInventory(
  services: Services,
  row: CatalogConnectionRow,
  options: {
    adminToken: string | null;
    deviceDescriptionNames?: readonly string[];
  },
): Promise<ReadHaInventoryOutcome> {
  const { adminToken } = options;
  try {
    return await haLivePoolFor(services).withReadSocket(
      row,
      INVENTORY_SOCKET_TIMEOUT_MS,
      async (ha) => {
        const [
          configRes,
          areasRes,
          devicesRes,
          entitiesRes,
          statesRes,
          servicesRes,
          entriesRes,
          manifestsRes,
        ] = await Promise.all([
          ha.call('get_config', {}, INVENTORY_CALL_TIMEOUT_MS),
          ha.call('config/area_registry/list', {}, INVENTORY_CALL_TIMEOUT_MS),
          ha.call('config/device_registry/list', {}, INVENTORY_CALL_TIMEOUT_MS),
          ha.call('config/entity_registry/list', {}, INVENTORY_CALL_TIMEOUT_MS),
          ha.call('get_states', {}, INVENTORY_CALL_TIMEOUT_MS),
          ha.call('get_services', {}, INVENTORY_CALL_TIMEOUT_MS),
          ha.call('config_entries/get', {}, INVENTORY_CALL_TIMEOUT_MS),
          ha.call('manifest/list', {}, INVENTORY_CALL_TIMEOUT_MS),
        ]);

        // If core non-admin reads failed, Home Assistant did not answer cleanly.
        if (!statesRes.success && !entitiesRes.success) {
          return { ok: false as const, reason: 'unreachable' as const };
        }

        const missingParts: HouseInventoryMissingPart[] = [];
        if (!entriesRes.success) missingParts.push('config_entries');
        if (!manifestsRes.success) missingParts.push('manifests');
        if (!servicesRes.success) missingParts.push('services');

        const cfgRec = asRecord(configRes.success ? configRes.result : null);
        const haVersion =
          (typeof cfgRec?.version === 'string' ? cfgRec.version : null) ?? ha.haVersion ?? null;
        const areas = asArray<RawHaInventoryArea>(areasRes.success ? areasRes.result : null);
        const devices = asArray<RawHaInventoryDevice>(devicesRes.success ? devicesRes.result : null);
        const entities = asArray<RawHaInventoryEntity>(entitiesRes.success ? entitiesRes.result : null);
        const states = asArray<RawHaInventoryState>(statesRes.success ? statesRes.result : null);
        const rawServices = servicesRes.success
          ? (asRecord(servicesRes.result) as Record<string, Record<string, Record<string, unknown>>> | null)
          : null;
        const configEntries = entriesRes.success ? asArray<RawHaConfigEntry>(entriesRes.result) : null;
        const manifests = manifestsRes.success ? asArray<RawHaManifest>(manifestsRes.result) : null;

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
          readPerEntityConfigs(ha, 'automation/config', [...automationEntityIds].sort()),
          readPerEntityConfigs(ha, 'script/config', [...scriptEntityIds].sort()),
        ]);
        if (autoResult.denied) missingParts.push('automation_configs');
        if (scriptResult.denied) missingParts.push('script_configs');

        // Optional REST enrichment (under connection destination policy) for HomeKit diagnostics and scene configs
        // when config_entries/get omitted options or scene state attributes lacked entities.
        const hasAdminAccess = Boolean(adminToken || entriesRes.success);
        const homekitNeedingDiag = (configEntries ?? []).filter((e) => {
          if (e.domain !== 'homekit' || e.source === 'ignore') return false;
          const inlineFilter =
            parseHomeKitFilter(asRecord(e.options)?.filter) ?? parseHomeKitFilter(asRecord(e.data)?.filter);
          return inlineFilter === null;
        });

        const homekitDiagnostics: Record<string, RawHaHomeKitDiagnostic> = {};
        const sceneConfigs: Record<string, Record<string, unknown> | null> = {};

        const needsRest =
          hasAdminAccess && (homekitNeedingDiag.length > 0 || scenesMissingEntities.length > 0);
        const restToken = needsRest ? (adminToken ?? (await resolveConnectionBearer(services, row))) : null;

        if (restToken) {
          for (const hk of homekitNeedingDiag.slice(0, 20)) {
            const diagRes = await fetchHaRestJson(
              services,
              row,
              `/api/diagnostics/config_entry/${encodeURIComponent(hk.entry_id)}`,
              restToken,
            );
            if (diagRes.ok) {
              const extracted = extractHomeKitDiagnostic(diagRes.json);
              if (extracted) homekitDiagnostics[hk.entry_id] = extracted;
            }
          }

          let sceneDenied = false;
          for (const sc of scenesMissingEntities.slice(0, 60)) {
            if (sceneDenied) break;
            const res = await fetchHaRestJson(
              services,
              row,
              `/api/config/scene/config/${encodeURIComponent(sc.sceneId)}`,
              restToken,
            );
            if (res.status === 401 || res.status === 403) {
              sceneDenied = true;
              break;
            }
            if (res.ok) {
              sceneConfigs[sc.entityId] = asRecord(res.json);
            }
          }
          if (sceneDenied) missingParts.push('scene_configs');
        } else if (scenesMissingEntities.length > 0 && !hasAdminAccess) {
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
