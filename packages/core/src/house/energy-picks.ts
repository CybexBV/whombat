/**
 * Pure helpers for Whombat House's own energy meter picks (`houses.energy_picks`, keyed by Whombat capability id).
 *
 * Pure ES2023 (no I/O, no Node-only APIs). Shared by server seeding/reads/commands, the switch-off check, web, and
 * phone.
 */
import {
  type HouseEnergyPicks,
  type HouseEnergyPicksSetting,
  HouseEnergyPicksSetting as HouseEnergyPicksSettingSchema,
  type HouseEnergyRole,
  type HouseHaEnergyPrefs,
  type HouseHistoryStatKind,
} from '../domain/house-history.js';
import {
  type ClassifiedEnergyCapability,
  type EnergyCapabilityCandidate,
  selectEnergyCapabilities,
} from './history-energy.js';

export const HOUSE_ENERGY_FLOW_PICKS_MAX = 50;
export const HOUSE_ENERGY_DEVICE_PICKS_MAX = 300;

export const EMPTY_HOUSE_ENERGY_PICKS: HouseEnergyPicks = {
  gridIn: [],
  gridOut: [],
  solar: [],
  batteryIn: [],
  batteryOut: [],
  devices: [],
};

const ROLE_TO_KEY: Record<HouseEnergyRole, keyof HouseEnergyPicks> = {
  grid_in: 'gridIn',
  grid_out: 'gridOut',
  solar: 'solar',
  battery_in: 'batteryIn',
  battery_out: 'batteryOut',
  device: 'devices',
};

const PRIORITY_KEYS: readonly (keyof HouseEnergyPicks)[] = [
  'gridIn',
  'gridOut',
  'solar',
  'batteryOut',
  'batteryIn',
  'devices',
];

/**
 * Deduplicates capability ids per role and ensures each capability appears in at most one role (flow roles take
 * precedence over `devices`, matching Home Assistant's energy dashboard rules).
 */
export function normalizeHouseEnergyPicks(picks: HouseEnergyPicks): HouseEnergyPicks {
  const seen = new Set<string>();
  const take = (list: readonly string[], max: number): string[] => {
    const out: string[] = [];
    for (const id of list) {
      if (!id || seen.has(id)) continue;
      seen.add(id);
      out.push(id);
      if (out.length >= max) break;
    }
    return out;
  };
  const gridIn = take(picks.gridIn, HOUSE_ENERGY_FLOW_PICKS_MAX);
  const gridOut = take(picks.gridOut, HOUSE_ENERGY_FLOW_PICKS_MAX);
  const solar = take(picks.solar, HOUSE_ENERGY_FLOW_PICKS_MAX);
  const batteryOut = take(picks.batteryOut, HOUSE_ENERGY_FLOW_PICKS_MAX);
  const batteryIn = take(picks.batteryIn, HOUSE_ENERGY_FLOW_PICKS_MAX);
  const devices = take(picks.devices, HOUSE_ENERGY_DEVICE_PICKS_MAX);
  return { gridIn, gridOut, solar, batteryIn, batteryOut, devices };
}

/** True when any role holds at least one capability id. */
export function energyPicksHasAny(picks: HouseEnergyPicks): boolean {
  return PRIORITY_KEYS.some((k) => picks[k].length > 0);
}

/** Distinct capability ids referenced across every energy role, in role priority order. */
export function allEnergyPickIds(picks: HouseEnergyPicks): string[] {
  const n = normalizeHouseEnergyPicks(picks);
  return [...n.gridIn, ...n.gridOut, ...n.solar, ...n.batteryIn, ...n.batteryOut, ...n.devices];
}

/** Capability id → role map for `picks`; flow roles win over `device`. */
export function rolesFromEnergyPicks(picks: HouseEnergyPicks): Map<string, HouseEnergyRole> {
  const roles = new Map<string, HouseEnergyRole>();
  for (const id of picks.devices) roles.set(id, 'device');
  for (const id of picks.batteryIn) roles.set(id, 'battery_in');
  for (const id of picks.batteryOut) roles.set(id, 'battery_out');
  for (const id of picks.solar) roles.set(id, 'solar');
  for (const id of picks.gridOut) roles.set(id, 'grid_out');
  for (const id of picks.gridIn) roles.set(id, 'grid_in');
  return roles;
}

/** The role assigned to `capabilityId` in `picks`, or null when unpicked. */
export function energyPickRoleOf(picks: HouseEnergyPicks, capabilityId: string): HouseEnergyRole | null {
  return rolesFromEnergyPicks(picks).get(capabilityId) ?? null;
}

/** Keeps only capability ids present in `allowedIds`, preserving role order. */
export function energyPicksWithin(
  picks: HouseEnergyPicks,
  allowedIds: ReadonlySet<string>,
): HouseEnergyPicks {
  return normalizeHouseEnergyPicks({
    gridIn: picks.gridIn.filter((id) => allowedIds.has(id)),
    gridOut: picks.gridOut.filter((id) => allowedIds.has(id)),
    solar: picks.solar.filter((id) => allowedIds.has(id)),
    batteryIn: picks.batteryIn.filter((id) => allowedIds.has(id)),
    batteryOut: picks.batteryOut.filter((id) => allowedIds.has(id)),
    devices: picks.devices.filter((id) => allowedIds.has(id)),
  });
}

/**
 * Picks made elsewhere (a backup file) on the capabilities here: each id through `here` (a capability that didn't come
 * back has no entry and is dropped), with the same origin. Null when the picks named meters and none came back, so the
 * house picks as it does with nothing saved rather than with an empty choice nobody made.
 */
export function remapHouseEnergyPicks(
  setting: HouseEnergyPicksSetting,
  here: ReadonlyMap<string, string>,
): HouseEnergyPicksSetting | null {
  const map = (ids: readonly string[]) => ids.flatMap((id) => here.get(id) ?? []);
  const { picks } = setting;
  const mapped = normalizeHouseEnergyPicks({
    gridIn: map(picks.gridIn),
    gridOut: map(picks.gridOut),
    solar: map(picks.solar),
    batteryIn: map(picks.batteryIn),
    batteryOut: map(picks.batteryOut),
    devices: map(picks.devices),
  });
  if (!energyPicksHasAny(mapped) && energyPicksHasAny(picks)) return null;
  return { picks: mapped, origin: setting.origin };
}

/** Assigns `capabilityId` to `role` (removing it from any other role), or clears it when `role` is null. */
export function setEnergyPickRole(
  picks: HouseEnergyPicks,
  capabilityId: string,
  role: HouseEnergyRole | null,
): HouseEnergyPicks {
  const without: HouseEnergyPicks = {
    gridIn: picks.gridIn.filter((id) => id !== capabilityId),
    gridOut: picks.gridOut.filter((id) => id !== capabilityId),
    solar: picks.solar.filter((id) => id !== capabilityId),
    batteryIn: picks.batteryIn.filter((id) => id !== capabilityId),
    batteryOut: picks.batteryOut.filter((id) => id !== capabilityId),
    devices: picks.devices.filter((id) => id !== capabilityId),
  };
  if (role === null) return normalizeHouseEnergyPicks(without);
  const key = ROLE_TO_KEY[role];
  return normalizeHouseEnergyPicks({
    ...without,
    [key]: [...without[key], capabilityId],
  });
}

/** True when `a` and `b` select the exact same capability ids per role, ignoring list order. */
export function sameHouseEnergyPicks(a: HouseEnergyPicks, b: HouseEnergyPicks): boolean {
  const na = normalizeHouseEnergyPicks(a);
  const nb = normalizeHouseEnergyPicks(b);
  for (const key of PRIORITY_KEYS) {
    const sa = [...na[key]].sort();
    const sb = [...nb[key]].sort();
    if (sa.length !== sb.length) return false;
    for (let i = 0; i < sa.length; i++) {
      if (sa[i] !== sb[i]) return false;
    }
  }
  return true;
}

/** Groups classified energy capabilities back into a `HouseEnergyPicks` object. */
export function energyPicksFromClassified(
  selected: readonly Pick<ClassifiedEnergyCapability, 'capabilityId' | 'role'>[],
): HouseEnergyPicks {
  const raw: HouseEnergyPicks = {
    gridIn: [],
    gridOut: [],
    solar: [],
    batteryIn: [],
    batteryOut: [],
    devices: [],
  };
  for (const item of selected) {
    raw[ROLE_TO_KEY[item.role]].push(item.capabilityId);
  }
  return normalizeHouseEnergyPicks(raw);
}

/** Safely parses a stored `houses.energy_picks` JSON value, returning null when absent or invalid. */
export function parseHouseEnergyPicksSetting(raw: unknown): HouseEnergyPicksSetting | null {
  if (!raw || typeof raw !== 'object') return null;
  const parsed = HouseEnergyPicksSettingSchema.safeParse(raw);
  if (!parsed.success) return null;
  return {
    origin: parsed.data.origin,
    picks: normalizeHouseEnergyPicks(parsed.data.picks),
  };
}

export interface HaEnergyPrefsSource {
  sourceId: string;
  enabled: boolean;
  energyPrefs: HouseHaEnergyPrefs | null;
}

export interface HaEnergyMappableCapability {
  capabilityId: string;
  sourceId: string;
  entityId: string | null;
  originHaSourceId?: string | null;
  originHaEntityId?: string | null;
  statKind: HouseHistoryStatKind;
  canonicalUnit: string;
}

/**
 * Maps Home Assistant `energy_prefs` (keyed by HA statistic/entity id per source) to Whombat capability ids.
 * Prefers enabled HA sources first, then disabled ones so paused sources still seed; matches live `entityId` on the
 * source first, then capabilities moved off that source via `originHaEntityId`. Returns null when nothing maps.
 */
export function mapHaEnergyPrefsToPicks(
  haSources: readonly HaEnergyPrefsSource[],
  capabilities: readonly HaEnergyMappableCapability[],
): HouseEnergyPicks | null {
  const withPrefs = haSources.filter((s): s is HaEnergyPrefsSource & { energyPrefs: HouseHaEnergyPrefs } =>
    Boolean(s.energyPrefs),
  );
  if (withPrefs.length === 0) return null;

  const kwhTotals = capabilities.filter((c) => c.statKind === 'total' && c.canonicalUnit === 'kWh');
  if (kwhTotals.length === 0) return null;

  // Enabled HA sources take priority over paused ones when mapping.
  const orderedSources = [...withPrefs].sort((a, b) => Number(b.enabled) - Number(a.enabled));

  const raw: HouseEnergyPicks = {
    gridIn: [],
    gridOut: [],
    solar: [],
    batteryIn: [],
    batteryOut: [],
    devices: [],
  };

  for (const src of orderedSources) {
    const byEntity = new Map<string, string>();
    // Live capabilities on this HA source win over moved ones.
    for (const c of kwhTotals) {
      if (c.sourceId === src.sourceId && c.entityId) {
        const key = c.entityId.toLowerCase();
        if (!byEntity.has(key)) byEntity.set(key, c.capabilityId);
      }
    }
    // Capabilities already moved off this HA source keep their originating entity id.
    for (const c of kwhTotals) {
      if (c.originHaSourceId === src.sourceId && c.originHaEntityId) {
        const key = c.originHaEntityId.toLowerCase();
        if (!byEntity.has(key)) byEntity.set(key, c.capabilityId);
      }
    }

    const resolveIds = (entityIds: readonly string[]): string[] => {
      const out: string[] = [];
      for (const eid of entityIds) {
        const capId = byEntity.get(eid.toLowerCase());
        if (capId) out.push(capId);
      }
      return out;
    };

    raw.gridIn.push(...resolveIds(src.energyPrefs.gridIn));
    raw.gridOut.push(...resolveIds(src.energyPrefs.gridOut));
    raw.solar.push(...resolveIds(src.energyPrefs.solar));
    raw.batteryIn.push(...resolveIds(src.energyPrefs.batteryIn));
    raw.batteryOut.push(...resolveIds(src.energyPrefs.batteryOut));
    raw.devices.push(...resolveIds(src.energyPrefs.devices));
  }

  const normalized = normalizeHouseEnergyPicks(raw);
  return energyPicksHasAny(normalized) ? normalized : null;
}

/** Builds the `sourceId -> energyPrefs` map for every Home Assistant source that holds an energy setup. */
export function haPrefsMapFromSources(
  haSources?: readonly HaEnergyPrefsSource[],
): Map<string, HouseHaEnergyPrefs> {
  const map = new Map<string, HouseHaEnergyPrefs>();
  for (const s of haSources ?? []) {
    if (s.energyPrefs) map.set(s.sourceId, s.energyPrefs);
  }
  return map;
}

/**
 * Computes what Whombat suggests for a house's energy meter picks right now: Home Assistant's `energy_prefs` mapped to
 * capability ids when available (keeping mixed-source name guesses and HA's unlisted device guesses through
 * `selectEnergyCapabilities`, matching `house.energy`), otherwise name-based guesses with duplicate-meter deduplication.
 */
export function suggestEnergyPicks(
  candidates: readonly EnergyCapabilityCandidate[],
  haSources?: readonly HaEnergyPrefsSource[],
): { picks: HouseEnergyPicks; fromHa: boolean } {
  const prefsBySource = haPrefsMapFromSources(haSources);
  const fromHa = haSources ? mapHaEnergyPrefsToPicks(haSources, candidates) : null;
  if (fromHa) {
    const selected = selectEnergyCapabilities(candidates, prefsBySource, {
      picks: fromHa,
      origin: 'ha_seed',
    });
    return { picks: energyPicksFromClassified(selected), fromHa: true };
  }
  const selected = selectEnergyCapabilities(candidates, prefsBySource);
  return { picks: energyPicksFromClassified(selected), fromHa: false };
}

export interface EnergyPickSourceRef {
  capabilityId: string;
  deviceId: string;
  deviceName: string;
  capabilityName: string;
  role: HouseEnergyRole;
}

/**
 * Lists every energy pick in `picks` whose capability still belongs to `sourceIds`.
 * Used by the Home Assistant switch-off check to report energy meters that still depend on a source.
 */
export function energyPicksOnSource(
  picks: HouseEnergyPicks | HouseEnergyPicksSetting | null | undefined,
  capabilities: readonly {
    id: string;
    deviceId: string;
    sourceId: string;
    name: string;
    deviceName?: string;
  }[],
  sourceIds: string | readonly string[],
): EnergyPickSourceRef[] {
  if (!picks) return [];
  const rawPicks = 'picks' in picks ? picks.picks : picks;
  const targets = new Set(typeof sourceIds === 'string' ? [sourceIds] : sourceIds);
  if (targets.size === 0) return [];
  const roles = rolesFromEnergyPicks(normalizeHouseEnergyPicks(rawPicks));
  if (roles.size === 0) return [];

  const refs: EnergyPickSourceRef[] = [];
  for (const cap of capabilities) {
    if (!targets.has(cap.sourceId)) continue;
    const role = roles.get(cap.id);
    if (!role) continue;
    refs.push({
      capabilityId: cap.id,
      deviceId: cap.deviceId,
      deviceName: cap.deviceName ?? cap.name,
      capabilityName: cap.name,
      role,
    });
  }
  return refs;
}
