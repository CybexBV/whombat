/**
 * Home Assistant reader and switch-off helper for Whombat House automation migration.
 *
 * - Opens a short-lived 32 MiB socket of its own (`HaLivePool.withReadSocket`) so bulk automation,
 *   script, scene and helper config reads never disturb the shared live trigger socket.
 * - Reuses the owner's held Home Assistant admin token from `house_inventories` when available;
 *   checks `auth/current_user` (`is_admin`) on every read and records structured `missingParts` when
 *   configs are refused or cut off by the refresh deadline.
 * - Reads `/api/config/scene/config/{id}` for every scene that has an `attributes.id` so the pure
 *   translator receives the scene's target states, not just its entity id list.
 * - Switches off an original automation in Home Assistant only when the connection permits writing
 *   (`assertHaWritable`); Look-only connections return `'ha_read_only'` so the owner can switch it
 *   off manually in Home Assistant.
 */
import {
  HOUSE_INVENTORY_HELPER_KINDS,
  type HouseHaMigrationSnapshot,
  type HouseInventoryHelperKind,
  type HouseInventoryMissingPart,
  type RawHaInventoryArea,
  type RawHaInventoryDevice,
  type RawHaInventoryEntity,
  type RawHaInventoryState,
  type RawHaStoredAutomation,
  type RawHaStoredHelper,
  type RawHaStoredScene,
  type RawHaStoredScript,
} from '@whombat/core';
import type { CatalogConnectionRow } from '../connections/types';
import type { Services } from '../services';
import { haLivePoolFor } from '../things/kinds/ha-live';
import { HaAuthInvalid, type HaLive, type HaResult } from '../things/kinds/ha-socket';
import { assertHaWritable } from '../things/kinds/home/ha-plan';
import {
  fetchHaRestJson,
  type InventoryRestFetcher,
  isAccessDenied,
  resolveConnectionBearer,
} from './ha-inventory';

export const HA_AUTOMATIONS_REFRESH_DEADLINE_MS = 75_000;
export const HA_AUTOMATIONS_MAX_CONFIG_CALLS = 300;
export const HA_AUTOMATIONS_MAX_SCENE_CONFIGS = 100;

const SOCKET_TIMEOUT_MS = 25_000;
const CALL_TIMEOUT_MS = 15_000;
const SWITCH_OFF_SOCKET_TIMEOUT_MS = 15_000;
const SWITCH_OFF_CALL_TIMEOUT_MS = 10_000;
const CONFIG_CONCURRENCY = 8;

const HELPER_KIND_SET: ReadonlySet<string> = new Set(HOUSE_INVENTORY_HELPER_KINDS);

const customRestFetchers = new WeakMap<Services, InventoryRestFetcher>();
const customDeadlines = new WeakMap<Services, number>();

/** Tests only: stubs Home Assistant REST scene config fetches for a `Services` instance. */
export function setHaAutomationsRestFetcherForTest(
  services: Services,
  fetcher: InventoryRestFetcher | null,
): void {
  if (fetcher === null) customRestFetchers.delete(services);
  else customRestFetchers.set(services, fetcher);
}

/** Tests only: overrides the overall HA automation config refresh deadline (ms). */
export function setHaAutomationsRefreshDeadlineForTest(services: Services, ms: number | null): void {
  if (ms === null) customDeadlines.delete(services);
  else customDeadlines.set(services, ms);
}

function asArray<T>(v: unknown): T[] {
  return Array.isArray(v) ? (v as T[]) : [];
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function isConfigNotFound(res: HaResult): boolean {
  return !res.success && res.code.toLowerCase() === 'not_found';
}

function isSocketLost(res: HaResult): boolean {
  if (res.success) return false;
  const code = res.code.toLowerCase();
  return code === 'closed' || code === 'not_sent';
}

function nonEmptyStr(v: unknown, maxLen: number): string | null {
  if (typeof v !== 'string') return null;
  const trimmed = v.trim();
  return trimmed.length > 0 ? trimmed.slice(0, maxLen) : null;
}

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

async function fetchSceneRestConfig(
  services: Services,
  row: CatalogConnectionRow,
  sceneId: string,
  bearerToken: string,
  deadlineMs: number,
): Promise<{ ok: boolean; status: number; json: unknown }> {
  const path = `/api/config/scene/config/${encodeURIComponent(sceneId)}`;
  const custom = customRestFetchers.get(services);
  if (custom) {
    let timer: NodeJS.Timeout | undefined;
    const capped = Math.max(1, deadlineMs);
    try {
      return await Promise.race([
        custom(row, path, bearerToken, { deadlineMs: capped }),
        new Promise<{ ok: boolean; status: number; json: unknown }>((resolve) => {
          timer = setTimeout(() => resolve({ ok: false, status: 0, json: null }), capped);
          timer.unref?.();
        }),
      ]);
    } catch {
      return { ok: false, status: 0, json: null };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  return fetchHaRestJson(services, row, path, bearerToken, deadlineMs);
}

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

  const truncated = entityIds.length > HA_AUTOMATIONS_MAX_CONFIG_CALLS;
  const capped = entityIds.slice(0, HA_AUTOMATIONS_MAX_CONFIG_CALLS);
  let incomplete = truncated;
  const pastDeadline = () => Date.now() >= deadlineAt;

  if (pastDeadline()) return { configs, denied: false, incomplete: true };

  // Probe the first entity before fanning out so non-admin reads stop after one refusal.
  const firstId = capped[0];
  if (!firstId) return { configs, denied: false, incomplete };
  const firstRes = await ha.call(
    commandType,
    { entity_id: firstId },
    Math.max(1, Math.min(CALL_TIMEOUT_MS, deadlineAt - Date.now())),
  );
  if (isAccessDenied(firstRes)) {
    return { configs, denied: true, incomplete };
  }
  if (firstRes.success) {
    const rec = asRecord(firstRes.result);
    configs[firstId] = asRecord(rec?.config) ?? rec;
  } else if (isConfigNotFound(firstRes)) {
    configs[firstId] = null;
  } else {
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
      const res = await ha.call(commandType, { entity_id: eid }, Math.max(1, Math.min(CALL_TIMEOUT_MS, rem)));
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

/** Keeps only the plain scalar/array attributes needed to translate helpers cleanly. */
function pickHelperAttributes(attrs: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!attrs) return {};
  const keepKeys = [
    'friendly_name',
    'min',
    'max',
    'minimum',
    'maximum',
    'step',
    'unit_of_measurement',
    'mode',
    'pattern',
    'options',
    'duration',
    'remaining',
    'finishes_at',
    'restore',
    'initial',
    'has_date',
    'has_time',
    'year',
    'month',
    'day',
    'hour',
    'minute',
    'second',
    'timestamp',
  ];
  const out: Record<string, unknown> = {};
  for (const key of keepKeys) {
    if (attrs[key] !== undefined) out[key] = attrs[key];
  }
  return out;
}

const SCHEDULE_DAY_KEYS = [
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
  'sunday',
] as const;

function pickScheduleBlocks(entry: Record<string, unknown>): Record<string, unknown> | null {
  const out: Record<string, unknown> = {};
  let sawAny = false;
  for (const day of SCHEDULE_DAY_KEYS) {
    if (!(day in entry)) continue;
    sawAny = true;
    const list = entry[day];
    if (!Array.isArray(list)) continue;
    out[day] = list
      .map((item) => {
        const rec = asRecord(item);
        const from = typeof rec?.from === 'string' ? rec.from.trim() : null;
        const to = typeof rec?.to === 'string' ? rec.to.trim() : null;
        return from && to ? { from, to } : null;
      })
      .filter((x): x is { from: string; to: string } => x !== null);
  }
  return sawAny ? out : null;
}

export type ReadHaAutomationsOutcome =
  | { ok: true; snapshot: HouseHaMigrationSnapshot }
  | { ok: false; reason: 'admin_token_rejected' | 'unreachable' };

/**
 * Reads Home Assistant's automation, script, scene, and helper configurations plus area/device/entity
 * metadata over a bounded short-lived 32 MiB socket.
 */
export async function readHaAutomationConfigs(
  services: Services,
  row: CatalogConnectionRow,
  options: {
    adminToken: string | null;
    deadlineMs?: number;
  },
): Promise<ReadHaAutomationsOutcome> {
  const { adminToken } = options;
  const totalDeadlineMs =
    options.deadlineMs ?? customDeadlines.get(services) ?? HA_AUTOMATIONS_REFRESH_DEADLINE_MS;
  const deadlineAt = Date.now() + totalDeadlineMs;
  const remainingMs = (cap: number) => Math.max(0, Math.min(cap, deadlineAt - Date.now()));
  const pastDeadline = () => Date.now() >= deadlineAt;

  try {
    return await haLivePoolFor(services).withReadSocket(
      row,
      Math.max(1, remainingMs(SOCKET_TIMEOUT_MS)),
      async (ha) => {
        const phase1Timeout = Math.max(1, remainingMs(CALL_TIMEOUT_MS));
        const [currentUserRes, configRes, areasRes, devicesRes, entitiesRes, statesRes] = await Promise.all([
          ha.call('auth/current_user', {}, phase1Timeout),
          ha.call('get_config', {}, phase1Timeout),
          ha.call('config/area_registry/list', {}, phase1Timeout),
          ha.call('config/device_registry/list', {}, phase1Timeout),
          ha.call('config/entity_registry/list', {}, phase1Timeout),
          ha.call('get_states', {}, phase1Timeout),
        ]);

        if (!statesRes.success) {
          return { ok: false as const, reason: 'unreachable' as const };
        }

        const currentUser = currentUserRes.success ? asRecord(currentUserRes.result) : null;
        const hasAdminAccess = currentUser?.is_admin === true;

        const missingParts: HouseInventoryMissingPart[] = [];
        if (!areasRes.success) missingParts.push('areas');
        // Without the registries the read can't tell which areas hold what (an area target that seems empty).
        if (!devicesRes.success) missingParts.push('devices');
        if (!entitiesRes.success) missingParts.push('entities');

        const cfgRec = asRecord(configRes.success ? configRes.result : null);
        const haVersion =
          (typeof cfgRec?.version === 'string' ? cfgRec.version : null) ?? ha.haVersion ?? null;
        const areas = areasRes.success ? asArray<RawHaInventoryArea>(areasRes.result) : [];
        const devices = devicesRes.success ? asArray<RawHaInventoryDevice>(devicesRes.result) : [];
        const entities = entitiesRes.success ? asArray<RawHaInventoryEntity>(entitiesRes.result) : [];
        const states = asArray<RawHaInventoryState>(statesRes.result);

        // Build lookup maps for areas, labels, entity names, and entity areas.
        const areaNames: Record<string, string> = {};
        const areaFloorIds: Record<string, string> = {};
        const areaLabels: Record<string, string[]> = {};
        for (const a of areas) {
          if (!a.area_id) continue;
          const nm = nonEmptyStr(a.name, 120);
          if (nm) areaNames[a.area_id] = nm;
          if (typeof a.floor_id === 'string' && a.floor_id.trim())
            areaFloorIds[a.area_id] = a.floor_id.trim();
          if (Array.isArray(a.labels) && a.labels.length > 0) {
            areaLabels[a.area_id] = a.labels.filter(
              (x): x is string => typeof x === 'string' && x.length > 0,
            );
          }
        }

        const deviceAreaById = new Map<string, string>();
        const deviceLabels: Record<string, string[]> = {};
        for (const d of devices) {
          if (!d.id) continue;
          if (typeof d.area_id === 'string' && d.area_id.trim()) deviceAreaById.set(d.id, d.area_id.trim());
          if (Array.isArray(d.labels) && d.labels.length > 0) {
            deviceLabels[d.id] = d.labels.filter((x): x is string => typeof x === 'string' && x.length > 0);
          }
        }

        const entityById = new Map<string, RawHaInventoryEntity>();
        const entityNames: Record<string, string> = {};
        const entityAreaIds: Record<string, string> = {};
        const entityLabels: Record<string, string[]> = {};
        // Editor-made device triggers, conditions and actions name the entity by its registry id.
        const entityRegistryIds: Record<string, string> = {};
        for (const ent of entities) {
          if (!ent.entity_id) continue;
          const eid = ent.entity_id.trim().toLowerCase();
          entityById.set(eid, ent);
          if (typeof ent.id === 'string' && ent.id.trim()) entityRegistryIds[ent.id.trim()] = eid;
          const nm = nonEmptyStr(ent.name, 160) ?? nonEmptyStr(ent.original_name, 160);
          if (nm) entityNames[eid] = nm;
          const areaId =
            (typeof ent.area_id === 'string' && ent.area_id.trim()) ||
            (ent.device_id ? deviceAreaById.get(ent.device_id) : undefined);
          if (areaId) entityAreaIds[eid] = areaId;
          if (Array.isArray(ent.labels) && ent.labels.length > 0) {
            entityLabels[eid] = ent.labels.filter((x): x is string => typeof x === 'string' && x.length > 0);
          }
        }

        const stateById = new Map<string, RawHaInventoryState>();
        const automationEntityIds = new Set<string>();
        const scriptEntityIds = new Set<string>();
        const sceneEntityIds = new Set<string>();
        const helperEntityIds = new Set<string>();

        for (const st of states) {
          if (!st.entity_id) continue;
          const eid = st.entity_id.trim().toLowerCase();
          stateById.set(eid, st);
          const friendly = nonEmptyStr(st.attributes?.friendly_name, 160);
          if (friendly) entityNames[eid] = friendly;

          const domain = eid.split('.')[0] ?? '';
          if (domain === 'automation') automationEntityIds.add(eid);
          else if (domain === 'script') scriptEntityIds.add(eid);
          else if (domain === 'scene') sceneEntityIds.add(eid);
          else if (HELPER_KIND_SET.has(domain)) helperEntityIds.add(eid);
        }

        for (const ent of entities) {
          if (!ent.entity_id) continue;
          const eid = ent.entity_id.trim().toLowerCase();
          const domain = eid.split('.')[0] ?? '';
          if (domain === 'automation') automationEntityIds.add(eid);
          else if (domain === 'script') scriptEntityIds.add(eid);
          else if (domain === 'scene') sceneEntityIds.add(eid);
          else if (HELPER_KIND_SET.has(domain)) helperEntityIds.add(eid);
        }

        // Fetch per-entity automation/config and script/config over WebSocket.
        const [autoResult, scriptResult] = await Promise.all([
          readPerEntityConfigs(ha, 'automation/config', [...automationEntityIds].sort(), deadlineAt),
          readPerEntityConfigs(ha, 'script/config', [...scriptEntityIds].sort(), deadlineAt),
        ]);
        if (autoResult.denied || autoResult.incomplete) missingParts.push('automation_configs');
        if (scriptResult.denied || scriptResult.incomplete) missingParts.push('script_configs');

        // Fetch full scene target configs via admin REST for every scene carrying an `attributes.id`.
        const scenesWithId: { entityId: string; sceneId: string }[] = [];
        for (const eid of [...sceneEntityIds].sort()) {
          const st = stateById.get(eid);
          const sceneId = nonEmptyStr(st?.attributes?.id, 256);
          if (sceneId) scenesWithId.push({ entityId: eid, sceneId });
        }

        const sceneConfigs: Record<string, Record<string, unknown> | null> = {};
        if (scenesWithId.length > 0) {
          const restToken =
            hasAdminAccess && !pastDeadline()
              ? (adminToken ?? (await resolveConnectionBearer(services, row)))
              : null;
          if (restToken) {
            let sceneDenied = false;
            let sceneIncomplete = scenesWithId.length > HA_AUTOMATIONS_MAX_SCENE_CONFIGS;
            await mapBounded(
              scenesWithId.slice(0, HA_AUTOMATIONS_MAX_SCENE_CONFIGS),
              CONFIG_CONCURRENCY,
              () => sceneDenied || pastDeadline(),
              async (sc) => {
                const rem = remainingMs(10_000);
                if (rem <= 0) {
                  sceneIncomplete = true;
                  return;
                }
                const res = await fetchSceneRestConfig(services, row, sc.sceneId, restToken, rem);
                if (res.status === 401 || res.status === 403) {
                  sceneDenied = true;
                  return;
                }
                if (res.ok) {
                  sceneConfigs[sc.entityId] = asRecord(res.json);
                } else if (res.status !== 404) {
                  sceneIncomplete = true;
                }
              },
            );
            if (sceneDenied || sceneIncomplete) missingParts.push('scene_configs');
          } else {
            missingParts.push('scene_configs');
          }
        }

        // Assemble stored snapshot items in deterministic order.
        const storedAutomations: RawHaStoredAutomation[] = [];
        for (const eid of [...automationEntityIds].sort()) {
          const st = stateById.get(eid);
          const reg = entityById.get(eid);
          const cfg = autoResult.configs[eid] ?? null;
          const haAutomationId = nonEmptyStr(cfg?.id, 256) ?? nonEmptyStr(st?.attributes?.id, 256) ?? null;
          const alias =
            nonEmptyStr(cfg?.alias, 160) ??
            nonEmptyStr(st?.attributes?.friendly_name, 160) ??
            nonEmptyStr(reg?.name, 160) ??
            nonEmptyStr(reg?.original_name, 160) ??
            eid;
          const enabled = st ? st.state !== 'off' && st.state !== 'unavailable' : reg?.disabled_by == null;
          storedAutomations.push({
            entityId: eid,
            haAutomationId,
            alias,
            enabled,
            configReadable: cfg !== null,
            config: cfg,
          });
        }

        const storedScripts: RawHaStoredScript[] = [];
        for (const eid of [...scriptEntityIds].sort()) {
          const st = stateById.get(eid);
          const reg = entityById.get(eid);
          const cfg = scriptResult.configs[eid] ?? null;
          const alias =
            nonEmptyStr(cfg?.alias, 160) ??
            nonEmptyStr(st?.attributes?.friendly_name, 160) ??
            nonEmptyStr(reg?.name, 160) ??
            nonEmptyStr(reg?.original_name, 160) ??
            eid;
          storedScripts.push({
            entityId: eid,
            alias,
            configReadable: cfg !== null,
            config: cfg,
          });
        }

        const storedScenes: RawHaStoredScene[] = [];
        for (const eid of [...sceneEntityIds].sort()) {
          const st = stateById.get(eid);
          const reg = entityById.get(eid);
          const cfg = sceneConfigs[eid] ?? null;
          const haSceneId = nonEmptyStr(cfg?.id, 256) ?? nonEmptyStr(st?.attributes?.id, 256) ?? null;
          const name =
            nonEmptyStr(cfg?.name, 160) ??
            nonEmptyStr(st?.attributes?.friendly_name, 160) ??
            nonEmptyStr(reg?.name, 160) ??
            nonEmptyStr(reg?.original_name, 160) ??
            eid;
          const stateEntityIds = Array.isArray(st?.attributes?.entity_id)
            ? st.attributes.entity_id
                .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
                .map((x) => x.trim().toLowerCase())
            : [];
          storedScenes.push({
            entityId: eid,
            haSceneId,
            name,
            configReadable: cfg !== null,
            stateEntityIds,
            config: cfg,
          });
        }

        // Fetch weekly schedule blocks when any `schedule.*` helper exists in the snapshot.
        const hasScheduleHelpers = [...helperEntityIds].some((eid) => eid.startsWith('schedule.'));
        const scheduleBlocksById = new Map<string, Record<string, unknown>>();
        if (hasScheduleHelpers && !pastDeadline()) {
          const schedRes = await ha.call('schedule/list', {}, Math.max(1, remainingMs(CALL_TIMEOUT_MS)));
          if (schedRes.success) {
            for (const item of asArray<Record<string, unknown>>(schedRes.result)) {
              const rec = asRecord(item);
              const sid = nonEmptyStr(rec?.id, 256)?.toLowerCase();
              if (!rec || !sid) continue;
              const blocks = pickScheduleBlocks(rec);
              if (blocks) scheduleBlocksById.set(sid, blocks);
            }
          }
        }

        const storedHelpers: RawHaStoredHelper[] = [];
        for (const eid of [...helperEntityIds].sort()) {
          const domain = (eid.split('.')[0] ?? '') as HouseInventoryHelperKind;
          if (!HELPER_KIND_SET.has(domain)) continue;
          const st = stateById.get(eid);
          const reg = entityById.get(eid);
          const name =
            nonEmptyStr(st?.attributes?.friendly_name, 160) ??
            nonEmptyStr(reg?.name, 160) ??
            nonEmptyStr(reg?.original_name, 160) ??
            eid;
          const attributes = pickHelperAttributes(st?.attributes);
          if (domain === 'schedule') {
            const slug = eid.slice('schedule.'.length);
            const unique = nonEmptyStr(
              (reg as { unique_id?: unknown } | undefined)?.unique_id,
              256,
            )?.toLowerCase();
            const blocks =
              (unique ? scheduleBlocksById.get(unique) : undefined) ?? scheduleBlocksById.get(slug);
            if (blocks) attributes.schedule = blocks;
          }
          storedHelpers.push({
            entityId: eid,
            entryId: nonEmptyStr(reg?.config_entry_id, 256),
            kind: domain,
            name,
            state: typeof st?.state === 'string' ? st.state.slice(0, 200) : null,
            attributes,
          });
        }

        const snapshot: HouseHaMigrationSnapshot = {
          haVersion,
          readWithAdminToken: hasAdminAccess,
          missingParts,
          automations: storedAutomations,
          scripts: storedScripts,
          scenes: storedScenes,
          helpers: storedHelpers,
          areaNames,
          areaFloorIds,
          areaLabels,
          entityNames,
          entityAreaIds,
          entityLabels,
          deviceLabels,
          entityRegistryIds,
        };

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

export type SwitchOffHaInHaOutcome = 'switched_off' | 'ha_read_only' | 'ha_access_denied' | 'ha_unreachable';

/**
 * Calls Home Assistant's `automation.turn_off` service for one automation entity id, respecting the
 * connection's Look-only limit (`assertHaWritable`).
 */
export async function switchOffHaAutomationInHa(
  services: Services,
  row: CatalogConnectionRow,
  options: {
    adminToken: string | null;
    haEntityId: string;
  },
): Promise<SwitchOffHaInHaOutcome> {
  try {
    assertHaWritable(row);
  } catch {
    return 'ha_read_only';
  }

  const callWith = async (accessToken: string | null): Promise<SwitchOffHaInHaOutcome> => {
    return haLivePoolFor(services).withReadSocket(
      row,
      SWITCH_OFF_SOCKET_TIMEOUT_MS,
      async (ha) => {
        const res = await ha.call(
          'call_service',
          {
            domain: 'automation',
            service: 'turn_off',
            service_data: { entity_id: options.haEntityId },
          },
          SWITCH_OFF_CALL_TIMEOUT_MS,
        );
        if (isAccessDenied(res)) return 'ha_access_denied';
        return res.success ? 'switched_off' : 'ha_unreachable';
      },
      accessToken ? { accessToken } : undefined,
    );
  };

  try {
    return await callWith(options.adminToken);
  } catch (err) {
    if (err instanceof HaAuthInvalid && options.adminToken) {
      // Fall back to the connection's own bearer token if the held admin token expired or was revoked.
      try {
        return await callWith(null);
      } catch {
        return 'ha_unreachable';
      }
    }
    return 'ha_unreachable';
  }
}
