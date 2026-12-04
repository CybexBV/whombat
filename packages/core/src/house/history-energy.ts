/**
 * Pure calendar bucketing, energy role classification, meter deduplication, and energy aggregation
 * for Whombat House (`house.energy`).
 *
 * Pure ES2023 (no I/O, no Node-only APIs). Works across Home Assistant, Victron GX, and native
 * integrations without double-counting multi-phase or dual-tariff meters.
 */
import type { HouseDevicePlacement, HousePhase } from '../domain/house.js';
import type {
  HouseEnergyBucket,
  HouseEnergyBucketResolution,
  HouseEnergyDeviceConsumption,
  HouseEnergyPeriod,
  HouseEnergyPicks,
  HouseEnergyPicksSetting,
  HouseEnergyResponse,
  HouseEnergyRole,
  HouseEnergyTotals,
  HouseHaEnergyPrefs,
  HouseHistoryStatKind,
} from '../domain/house-history.js';
import type { HouseNameKey } from '../domain/house-names.js';
import { utf8ByteLength } from '../text/utf8.js';
import { HOUSE_HISTORY_MAX_BYTES, localDateKeyInZone, roundStat } from './history-rollup.js';

export const HOUSE_ENERGY_DEVICES_DEFAULT_LIMIT = 25;
export const HOUSE_ENERGY_DEVICES_MAX_LIMIT = 50;

// ---------------------------------------------------------------------------------------------------------------
// Timezone-Aware Calendar Ranges (`day`, `week`, `month`, `year`)
// ---------------------------------------------------------------------------------------------------------------

interface Ymd {
  year: number;
  month: number;
  day: number;
}

export interface EnergyCalendarBucket {
  startMs: number;
  endMs: number;
  labelKey: string;
}

export interface EnergyPeriodSpec {
  period: HouseEnergyPeriod;
  date: string;
  timeZone: string;
  rangeStartMs: number;
  rangeEndMs: number;
  bucketResolution: HouseEnergyBucketResolution;
  buckets: EnergyCalendarBucket[];
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function formatYmd(ymd: Ymd): string {
  return `${String(ymd.year).padStart(4, '0')}-${pad2(ymd.month)}-${pad2(ymd.day)}`;
}

/** Validates and parses `YYYY-MM-DD`, returning null for invalid calendar dates (e.g. `2026-02-30`). */
export function parseCalendarDate(raw: string): Ymd | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw.trim());
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (year < 1970 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (probe.getUTCFullYear() !== year || probe.getUTCMonth() + 1 !== month || probe.getUTCDate() !== day) {
    return null;
  }
  return { year, month, day };
}

function addCalendarDays(ymd: Ymd, deltaDays: number): Ymd {
  const d = new Date(Date.UTC(ymd.year, ymd.month - 1, ymd.day + deltaDays));
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

/** The house's time zone when `Intl` knows it, else UTC (so a bad stored zone never breaks a read). */
export function houseTimeZoneOrUtc(tz: string | null | undefined): string {
  if (!tz) return 'UTC';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz }).format(new Date(0));
    return tz;
  } catch {
    return 'UTC';
  }
}

function zonedWallParts(
  utcMs: number,
  timeZone: string,
): { year: number; month: number; day: number; hour: number; minute: number; second: number } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(utcMs));
  const num = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const hour = num('hour');
  return {
    year: num('year'),
    month: num('month'),
    day: num('day'),
    hour: hour === 24 ? 0 : hour,
    minute: num('minute'),
    second: num('second'),
  };
}

/** Returns the UTC epoch ms corresponding to `00:00:00` local time on `ymd` in `timeZone`. */
export function zonedMidnightUtcMs(ymd: Ymd, timeZone: string): number {
  const targetUtc = Date.UTC(ymd.year, ymd.month - 1, ymd.day, 0, 0, 0);
  let guess = targetUtc;
  for (let i = 0; i < 3; i++) {
    const p = zonedWallParts(guess, timeZone);
    const observed = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
    const diff = observed - targetUtc;
    if (diff === 0) break;
    guess -= diff;
  }
  return guess;
}

/**
 * Builds the exact UTC range and local calendar buckets for `day`, `week` (Mon–Sun), `month`, or `year`
 * in the house's timezone, handling DST transitions and leap years cleanly.
 */
export function buildEnergyPeriodSpec(
  period: HouseEnergyPeriod,
  anchorDate: string | null | undefined,
  rawTimeZone: string | null | undefined,
  now: Date = new Date(),
): EnergyPeriodSpec | null {
  const timeZone = houseTimeZoneOrUtc(rawTimeZone);
  const resolvedDateStr = anchorDate ?? localDateKeyInZone(now, timeZone);
  const ymd = parseCalendarDate(resolvedDateStr);
  if (!ymd) return null;

  const buckets: EnergyCalendarBucket[] = [];

  if (period === 'day') {
    const startMs = zonedMidnightUtcMs(ymd, timeZone);
    const nextDay = addCalendarDays(ymd, 1);
    const endMs = zonedMidnightUtcMs(nextDay, timeZone);
    for (let t = startMs; t < endMs; t += 3_600_000) {
      const p = zonedWallParts(t, timeZone);
      const labelKey = `${String(p.year).padStart(4, '0')}-${pad2(p.month)}-${pad2(p.day)}T${pad2(p.hour)}`;
      buckets.push({ startMs: t, endMs: Math.min(t + 3_600_000, endMs), labelKey });
    }
    return {
      period,
      date: formatYmd(ymd),
      timeZone,
      rangeStartMs: startMs,
      rangeEndMs: endMs,
      bucketResolution: 'hour',
      buckets,
    };
  }

  if (period === 'week') {
    const dow = new Date(Date.UTC(ymd.year, ymd.month - 1, ymd.day)).getUTCDay();
    const daysSinceMonday = (dow + 6) % 7;
    const monday = addCalendarDays(ymd, -daysSinceMonday);
    for (let i = 0; i < 7; i++) {
      const day = addCalendarDays(monday, i);
      const next = addCalendarDays(monday, i + 1);
      buckets.push({
        startMs: zonedMidnightUtcMs(day, timeZone),
        endMs: zonedMidnightUtcMs(next, timeZone),
        labelKey: formatYmd(day),
      });
    }
    return {
      period,
      date: formatYmd(ymd),
      timeZone,
      rangeStartMs: buckets[0]?.startMs ?? 0,
      rangeEndMs: buckets.at(-1)?.endMs ?? 0,
      bucketResolution: 'day',
      buckets,
    };
  }

  if (period === 'month') {
    const daysInMonth = new Date(Date.UTC(ymd.year, ymd.month, 0)).getUTCDate();
    for (let d = 1; d <= daysInMonth; d++) {
      const day: Ymd = { year: ymd.year, month: ymd.month, day: d };
      const next = addCalendarDays(day, 1);
      buckets.push({
        startMs: zonedMidnightUtcMs(day, timeZone),
        endMs: zonedMidnightUtcMs(next, timeZone),
        labelKey: formatYmd(day),
      });
    }
    return {
      period,
      date: formatYmd(ymd),
      timeZone,
      rangeStartMs: buckets[0]?.startMs ?? 0,
      rangeEndMs: buckets.at(-1)?.endMs ?? 0,
      bucketResolution: 'day',
      buckets,
    };
  }

  // `year`: 12 calendar months.
  for (let m = 1; m <= 12; m++) {
    const start: Ymd = { year: ymd.year, month: m, day: 1 };
    const end: Ymd =
      m === 12 ? { year: ymd.year + 1, month: 1, day: 1 } : { year: ymd.year, month: m + 1, day: 1 };
    buckets.push({
      startMs: zonedMidnightUtcMs(start, timeZone),
      endMs: zonedMidnightUtcMs(end, timeZone),
      labelKey: `${String(ymd.year).padStart(4, '0')}-${pad2(m)}`,
    });
  }
  return {
    period,
    date: formatYmd(ymd),
    timeZone,
    rangeStartMs: buckets[0]?.startMs ?? 0,
    rangeEndMs: buckets.at(-1)?.endMs ?? 0,
    bucketResolution: 'month',
    buckets,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Energy Role Classification & Duplicate-Meter Deduplication
// ---------------------------------------------------------------------------------------------------------------

export interface EnergyCapabilityCandidate {
  capabilityId: string;
  deviceId: string;
  /** The source the device runs on; a Home Assistant source's own energy setup decides for its sensors. */
  sourceId: string;
  deviceName: string;
  deviceNameKey?: HouseNameKey | null;
  deviceNameNumber?: number | null;
  devicePlacement: HouseDevicePlacement;
  roomId: string | null;
  roomName: string | null;
  capName: string;
  capNameKey?: HouseNameKey | null;
  capPhase?: HousePhase | null;
  externalId: string;
  entityId: string | null;
  /** Originating Home Assistant source id when moved onto a native engine. */
  originHaSourceId?: string | null;
  /** Originating Home Assistant entity id when moved onto a native engine. */
  originHaEntityId?: string | null;
  deviceClass: string | null;
  statKind: HouseHistoryStatKind;
  canonicalUnit: string;
  visibleToViewer: boolean;
}

const SOLAR_WORDS =
  /\b(solar|pv|photovoltaic|zonnepanelen|zonnepaneel|zonnepanel|zonne|opbrengst|opwek|yield|pv yield|solar yield|solar energy|solar production)\b/i;
/** A device that makes solar power: its counters are the sun's or nothing, never a device using energy. */
const SOLAR_DEVICE_WORDS =
  /\b(solar|pv|photovoltaic|zonnepanelen|zonnepaneel|zonnepanel|omvormer|pv inverter|solar inverter|sunny boy|sunny tripower|tripower|fronius|solaredge|growatt|enphase|envoy|goodwe|solis|sofar)\b/i;
const BATTERY_WORDS = /\b(battery|batterij|accu|ess battery)\b/i;
const BATTERY_OUT_WORDS = /\b(discharge|discharged|discharging|out|ontlad|ontladen|export|from battery)\b/i;
const BATTERY_IN_WORDS = /\b(charge|charged|charging|in|laad|laden|opgeladen|import|to battery)\b/i;
const GRID_DEVICE_WORDS =
  /\b(grid|p1|dsmr|smart meter|slimme meter|utility meter|electricity meter|elektriciteitsmeter|mains|netmeter)\b/i;
const GRID_OUT_WORDS =
  /\b(export|exported|return|returned|feed in|teruglever|teruglevering|production|produced|productie|reverse|grid out|energy out)\b/i;
/** On a solar inverter, the words that make a counter its grid meter's rather than the sun's. */
const INVERTER_GRID_OUT_WORDS = /\b(grid export|export|exported|feed in|teruglever|teruglevering|to grid)\b/i;
const INVERTER_GRID_IN_WORDS = /\b(grid import|import|imported|from grid|consumption|verbruik)\b/i;
const GRID_IN_WORDS =
  /\b(import|imported|grid in|grid import|delivery|delivered|levering|consumed|consumption|verbruik|forward|tariff|tarif|tarief|t1|t2|energy in)\b/i;
/** What a device sent back or made: never what it used. */
const PRODUCTION_WORDS =
  /\b(export|exported|return|returned|feed in|teruglever|teruglevering|production|produced|productie|reverse|generated|yield)\b/i;
const TARIFF_SUB_WORDS =
  /\b(t1|t2|tariff ?[12]|tarif ?[12]|tarief ?[12]|low|normal|high|peak|off peak|dal|normaal|daltarief|piek)\b/i;
const PHASE_WORDS = /\b(phase ?[abc123]|fase ?[abc123]|l[123])\b/i;
const RESETTING_PERIOD_WORDS =
  /\b(daily|today|session|day|week|month|year|vandaag|dag|dagelijks|maand|jaar)\b/i;
const LIFETIME_WORDS = /\b(total|lifetime|totaal|cumulative)\b/i;

function words(...parts: (string | null | undefined)[]): string {
  return parts
    .map((p) => p ?? '')
    .join(' ')
    .replace(/[._()-]+/g, ' ')
    .replace(/\s+/g, ' ');
}

function matchText(c: EnergyCapabilityCandidate): string {
  return words(c.deviceName, c.capName, c.entityId, c.externalId);
}

function capText(c: EnergyCapabilityCandidate): string {
  return words(c.capName, c.entityId, c.externalId);
}

function isSolarDevice(c: EnergyCapabilityCandidate): boolean {
  return (
    c.deviceNameKey === 'solar_charger' ||
    c.deviceNameKey === 'pv_inverter' ||
    SOLAR_DEVICE_WORDS.test(words(c.deviceName))
  );
}

/**
 * Guesses a `kWh` total's household energy role (`grid_in`, `grid_out`, `solar`, `battery_in`, `battery_out`, or
 * `device`) from its device's and its own names, for a source without an energy setup of its own. Null when it counts
 * for nothing: a solar inverter's other counters, or what a device sent back.
 */
export function classifyEnergyCapability(c: EnergyCapabilityCandidate): HouseEnergyRole | null {
  if (c.statKind !== 'total' || c.canonicalUnit !== 'kWh') return null;

  const full = matchText(c);
  const capOnly = capText(c);

  // An inverter's own meter (SMA's "metering" counters) is the grid's, whatever else its name says.
  if (/\bmetering\b/i.test(capOnly)) {
    if (GRID_OUT_WORDS.test(capOnly)) return 'grid_out';
    if (GRID_IN_WORDS.test(capOnly)) return 'grid_in';
    return null;
  }

  // 1. Solar production.
  if (
    c.deviceNameKey === 'solar_charger' ||
    c.deviceNameKey === 'pv_inverter' ||
    c.capNameKey === 'daily_yield' ||
    c.capNameKey === 'solar' ||
    (SOLAR_WORDS.test(full) && !BATTERY_WORDS.test(capOnly) && !GRID_DEVICE_WORDS.test(capOnly))
  ) {
    return 'solar';
  }

  // 2. Battery charge / discharge.
  if (c.deviceNameKey === 'battery' || BATTERY_WORDS.test(full)) {
    if (c.capNameKey === 'energy_out' || BATTERY_OUT_WORDS.test(capOnly)) return 'battery_out';
    if (c.capNameKey === 'energy_in' || BATTERY_IN_WORDS.test(capOnly)) return 'battery_in';
    return null;
  }

  // A solar inverter's counters are the sun's, unless they say they are its grid meter's.
  if (isSolarDevice(c)) {
    if (INVERTER_GRID_OUT_WORDS.test(capOnly)) return 'grid_out';
    if (INVERTER_GRID_IN_WORDS.test(capOnly)) return 'grid_in';
    return 'solar';
  }

  // 3. Grid import / export.
  const isGridDevice =
    c.deviceNameKey === 'grid_meter' ||
    c.deviceNameKey === 'inverter_charger' ||
    c.deviceNameKey === 'inverter_charger_system' ||
    GRID_DEVICE_WORDS.test(full);
  if (isGridDevice) {
    if (c.capNameKey === 'energy_out' || GRID_OUT_WORDS.test(capOnly)) return 'grid_out';
    if (c.capNameKey === 'energy_in' || GRID_IN_WORDS.test(capOnly)) return 'grid_in';
  }

  // Standalone grid export/import sensors (not tied to a named meter device).
  if (/\b(grid export|grid out|teruglevering)\b/i.test(capOnly)) return 'grid_out';
  if (/\b(grid import|grid in)\b/i.test(capOnly)) return 'grid_in';

  // 4. A device's own use (smart plugs, heat pump, EV charger, appliances), never what a device sent back.
  if (PRODUCTION_WORDS.test(capOnly)) return null;
  return 'device';
}

export interface ClassifiedEnergyCapability extends EnergyCapabilityCandidate {
  role: HouseEnergyRole;
}

/** Home Assistant's energy setup as statistic id → role; a flow's role wins over a device's. */
export function rolesFromHaEnergyPrefs(prefs: HouseHaEnergyPrefs): Map<string, HouseEnergyRole> {
  const roles = new Map<string, HouseEnergyRole>();
  for (const id of prefs.devices) roles.set(id, 'device');
  for (const id of prefs.batteryIn) roles.set(id, 'battery_in');
  for (const id of prefs.batteryOut) roles.set(id, 'battery_out');
  for (const id of prefs.solar) roles.set(id, 'solar');
  for (const id of prefs.gridOut) roles.set(id, 'grid_out');
  for (const id of prefs.gridIn) roles.set(id, 'grid_in');
  return roles;
}

function stringsOf(list: unknown, key: string): string[] {
  if (!Array.isArray(list)) return [];
  const out: string[] = [];
  for (const item of list) {
    const v = item && typeof item === 'object' ? (item as Record<string, unknown>)[key] : undefined;
    if (typeof v === 'string' && v.length > 0 && v.length <= 256) out.push(v);
  }
  return out;
}

function oneString(v: unknown): string[] {
  return typeof v === 'string' && v.length > 0 && v.length <= 256 ? [v] : [];
}

/**
 * Reads Home Assistant's `energy/get_prefs` answer into statistic ids per role. A device another listed device
 * already includes (`included_in_stat`) is left out, so the list never counts one appliance twice. Null when the
 * setup names nothing House can use.
 */
export function parseHaEnergyPrefs(raw: unknown): HouseHaEnergyPrefs | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const prefs: HouseHaEnergyPrefs = {
    gridIn: [],
    gridOut: [],
    solar: [],
    batteryIn: [],
    batteryOut: [],
    devices: [],
  };
  for (const src of Array.isArray(r.energy_sources) ? r.energy_sources : []) {
    if (!src || typeof src !== 'object') continue;
    const e = src as Record<string, unknown>;
    if (e.type === 'grid') {
      prefs.gridIn.push(...stringsOf(e.flow_from, 'stat_energy_from'), ...oneString(e.stat_energy_from));
      prefs.gridOut.push(...stringsOf(e.flow_to, 'stat_energy_to'), ...oneString(e.stat_energy_to));
    } else if (e.type === 'solar') {
      prefs.solar.push(...oneString(e.stat_energy_from));
    } else if (e.type === 'battery') {
      // Energy from the battery is its discharge, energy to it its charge.
      prefs.batteryOut.push(...oneString(e.stat_energy_from));
      prefs.batteryIn.push(...oneString(e.stat_energy_to));
    }
  }
  for (const dev of Array.isArray(r.device_consumption) ? r.device_consumption : []) {
    if (!dev || typeof dev !== 'object') continue;
    const d = dev as Record<string, unknown>;
    if (typeof d.included_in_stat === 'string' && d.included_in_stat) continue;
    prefs.devices.push(...oneString(d.stat_consumption));
  }
  const cap = (list: string[], max: number) => [...new Set(list)].slice(0, max);
  const out: HouseHaEnergyPrefs = {
    gridIn: cap(prefs.gridIn, 50),
    gridOut: cap(prefs.gridOut, 50),
    solar: cap(prefs.solar, 50),
    batteryIn: cap(prefs.batteryIn, 50),
    batteryOut: cap(prefs.batteryOut, 50),
    devices: cap(prefs.devices, 300),
  };
  const any = Object.values(out).some((list) => list.length > 0);
  return any ? out : null;
}

function isPhase(c: EnergyCapabilityCandidate): boolean {
  return Boolean(c.capPhase) || PHASE_WORDS.test(capText(c));
}

/**
 * Of several counters of one device and role, the ones that together count its energy once: the overall counter over
 * its phases (L1–L3, phase A–C) and its tariffs (tarif 1 / 2), a lifetime counter over one that starts again each day,
 * and then one counter, unless what is left are phases or tariffs, which add up.
 */
function dedupeGuessed(list: ClassifiedEnergyCapability[]): ClassifiedEnergyCapability[] {
  if (list.length <= 1) return list;
  let working = list;
  const keep = (filtered: ClassifiedEnergyCapability[]) => {
    if (filtered.length > 0 && filtered.length < working.length) working = filtered;
  };
  keep(working.filter((c) => !isPhase(c)));
  keep(working.filter((c) => !TARIFF_SUB_WORDS.test(capText(c))));
  keep(working.filter((c) => !RESETTING_PERIOD_WORDS.test(capText(c))));
  if (working.length <= 1) return working;
  if (working.every(isPhase) || working.every((c) => TARIFF_SUB_WORDS.test(capText(c)))) return working;
  const sorted = [...working].sort(
    (a, b) =>
      Number(LIFETIME_WORDS.test(capText(b))) - Number(LIFETIME_WORDS.test(capText(a))) ||
      a.capabilityId.localeCompare(b.capabilityId),
  );
  return sorted.slice(0, 1);
}

/**
 * The energy counters that make up the house's figures, each with its role.
 *
 * Precedence:
 * 1. Whombat's own house picks (`energyPicks`, keyed by capability id):
 *    - Owner-saved picks (`origin: 'owner'`) apply exactly as saved for every role.
 *    - Home Assistant seeded picks (`origin: 'ha_seed'`) keep their picked meters across moves and Home Assistant
 *      pauses, and keep devices that have a picked meter exact (so a moved native P1's extra total counter is not
 *      counted twice). For devices without a picked meter: meters on other sources (Victron, native, another Home
 *      Assistant without an energy setup) still guess every role with duplicate removal; meters on (or moved off)
 *      a Home Assistant source with an energy setup only guess device meters when neither that setup nor the seeded
 *      picks listed any devices.
 * 2. Home Assistant's energy setup (`prefsBySource`, keyed by source and entity id): flow counters and listed devices
 *    apply exactly, guessing non-flow devices only when it lists none.
 * 3. Name-based guesses with duplicate-meter deduplication (overall over phase/tariff, lifetime over daily).
 */
export function selectEnergyCapabilities(
  candidates: readonly EnergyCapabilityCandidate[],
  prefsBySource?: ReadonlyMap<string, HouseHaEnergyPrefs>,
  energyPicks?: HouseEnergyPicksSetting | HouseEnergyPicks | null,
): ClassifiedEnergyCapability[] {
  const kwhTotals = candidates.filter((c) => c.statKind === 'total' && c.canonicalUnit === 'kWh');

  if (energyPicks) {
    const setting: HouseEnergyPicksSetting =
      'picks' in energyPicks ? energyPicks : { picks: energyPicks, origin: 'owner' };
    const pickedRoles = new Map<string, HouseEnergyRole>();
    for (const id of setting.picks.devices) pickedRoles.set(id, 'device');
    for (const id of setting.picks.batteryIn) pickedRoles.set(id, 'battery_in');
    for (const id of setting.picks.batteryOut) pickedRoles.set(id, 'battery_out');
    for (const id of setting.picks.solar) pickedRoles.set(id, 'solar');
    for (const id of setting.picks.gridOut) pickedRoles.set(id, 'grid_out');
    for (const id of setting.picks.gridIn) pickedRoles.set(id, 'grid_in');

    const pickedDevices = new Set<string>();
    for (const c of kwhTotals) {
      if (pickedRoles.has(c.capabilityId)) pickedDevices.add(c.deviceId);
    }

    const haSetupSourceOf = (c: EnergyCapabilityCandidate): string | null => {
      if (prefsBySource?.has(c.sourceId)) return c.sourceId;
      if (c.originHaSourceId && prefsBySource?.has(c.originHaSourceId)) return c.originHaSourceId;
      return null;
    };

    const explicit: ClassifiedEnergyCapability[] = [];
    const byDeviceRole = new Map<string, ClassifiedEnergyCapability[]>();
    for (const c of kwhTotals) {
      const picked = pickedRoles.get(c.capabilityId);
      if (picked) {
        explicit.push({ ...c, role: picked });
        continue;
      }
      if (setting.origin !== 'ha_seed') continue;
      // Devices that already have a picked meter stay exact so an unpicked sibling counter (such as a moved
      // P1 meter's overall total beside its picked tariff counters) is never double-counted.
      if (pickedDevices.has(c.deviceId)) continue;

      const haSetupSrc = haSetupSourceOf(c);
      let guessed: HouseEnergyRole | null;
      if (haSetupSrc) {
        // On (or moved off) a Home Assistant source with an energy setup, HA's setup owns its flow meters;
        // only guess device meters when neither HA's setup nor the seeded picks listed any devices.
        const listsDevices = (prefsBySource?.get(haSetupSrc)?.devices.length ?? 0) > 0;
        if (listsDevices || setting.picks.devices.length > 0) continue;
        guessed = classifyEnergyCapability(c) === 'device' ? 'device' : null;
      } else {
        // Meters on other sources (Victron, native, or a second Home Assistant without an energy setup)
        // keep name-based guessing for every role with the same duplicate-meter deduplication.
        guessed = classifyEnergyCapability(c);
      }
      if (!guessed) continue;
      const key = `${c.deviceId}:${guessed}`;
      const list = byDeviceRole.get(key) ?? [];
      list.push({ ...c, role: guessed });
      byDeviceRole.set(key, list);
    }

    const selected = [...explicit];
    for (const list of byDeviceRole.values()) selected.push(...dedupeGuessed(list));
    return selected;
  }

  const rolesBySource = new Map<string, Map<string, HouseEnergyRole>>();
  for (const [sourceId, prefs] of prefsBySource ?? [])
    rolesBySource.set(sourceId, rolesFromHaEnergyPrefs(prefs));

  const haLookupFor = (c: EnergyCapabilityCandidate): { sourceId: string; entityId: string } | null => {
    if (c.entityId && rolesBySource.has(c.sourceId)) return { sourceId: c.sourceId, entityId: c.entityId };
    if (c.originHaEntityId && c.originHaSourceId && rolesBySource.has(c.originHaSourceId)) {
      return { sourceId: c.originHaSourceId, entityId: c.originHaEntityId };
    }
    return null;
  };

  const flowDevices = new Set<string>();
  for (const c of kwhTotals) {
    const ref = haLookupFor(c);
    const role = ref ? rolesBySource.get(ref.sourceId)?.get(ref.entityId) : undefined;
    if (role && role !== 'device') flowDevices.add(c.deviceId);
  }

  const explicit: ClassifiedEnergyCapability[] = [];
  const byDeviceRole = new Map<string, ClassifiedEnergyCapability[]>();
  for (const c of kwhTotals) {
    const ref = haLookupFor(c);
    const roles = ref ? rolesBySource.get(ref.sourceId) : rolesBySource.get(c.sourceId);
    let role: HouseEnergyRole | null;
    if (roles) {
      const named = ref ? roles.get(ref.entityId) : undefined;
      if (named) {
        explicit.push({ ...c, role: named });
        continue;
      }
      const prefSourceId = ref?.sourceId ?? c.sourceId;
      const listsDevices = prefsBySource?.get(prefSourceId)?.devices.length ?? 0;
      const guessed = classifyEnergyCapability(c);
      role = guessed === 'device' && listsDevices === 0 && !flowDevices.has(c.deviceId) ? 'device' : null;
    } else {
      role = classifyEnergyCapability(c);
    }
    if (!role) continue;
    const key = `${c.deviceId}:${role}`;
    const list = byDeviceRole.get(key) ?? [];
    list.push({ ...c, role });
    byDeviceRole.set(key, list);
  }

  const selected = [...explicit];
  for (const list of byDeviceRole.values()) selected.push(...dedupeGuessed(list));
  return selected;
}

// ---------------------------------------------------------------------------------------------------------------
// Energy Aggregation
// ---------------------------------------------------------------------------------------------------------------

/**
 * Energy figures of one capability over one stretch of the period: an hour (`day` period, placed by `bucketStartMs`)
 * or a local day or month (`week`, `month`, `year`, placed by `labelKey`, as the database groups them).
 */
export interface EnergyRow {
  capabilityId: string;
  bucketStartMs: number | null;
  labelKey: string | null;
  /** kWh a counter added. */
  change: number | null;
  /**
   * Watt-hours of a power reading over the stretch, its positive and its negative side apart (each hour's mean times
   * the time it covered), for the power stand-ins.
   */
  positiveWh: number | null;
  negativeWh: number | null;
}

/** How the database groups a period's hours into its buckets: by local day or month (`to_char` form), or not. */
export function energyGroupFormat(resolution: HouseEnergyBucketResolution): 'YYYY-MM-DD' | 'YYYY-MM' | null {
  if (resolution === 'day') return 'YYYY-MM-DD';
  if (resolution === 'month') return 'YYYY-MM';
  return null;
}

export interface VictronFlowPowerFallback {
  capabilityId: string;
  flowKind: 'grid' | 'solar' | 'battery';
}

export function detectVictronFlowPowerFallback(
  candidates: readonly EnergyCapabilityCandidate[],
): VictronFlowPowerFallback[] {
  const out: VictronFlowPowerFallback[] = [];
  for (const c of candidates) {
    if (c.statKind !== 'measurement' || c.canonicalUnit !== 'W') continue;
    if (c.externalId === 'victron:flow:grid') out.push({ capabilityId: c.capabilityId, flowKind: 'grid' });
    else if (c.externalId === 'victron:flow:solar')
      out.push({ capabilityId: c.capabilityId, flowKind: 'solar' });
    else if (c.externalId === 'victron:flow:battery')
      out.push({ capabilityId: c.capabilityId, flowKind: 'battery' });
  }
  return out;
}

function findBucketIndex(buckets: readonly EnergyCalendarBucket[], ms: number): number {
  let lo = 0;
  let hi = buckets.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const b = buckets[mid];
    if (!b) return -1;
    if (ms < b.startMs) hi = mid - 1;
    else if (ms >= b.endMs) lo = mid + 1;
    else return mid;
  }
  return -1;
}

/**
 * Aggregates hourly statistics into household energy totals, period buckets, and paged per-device
 * consumption, enforcing `hasHouseFlow` and per-capability visibility plus a 48 KiB response budget.
 */
export function aggregateHouseEnergy(input: {
  houseId: string;
  spec: EnergyPeriodSpec;
  hasHouseFlow: boolean;
  selected: readonly ClassifiedEnergyCapability[];
  powerFallbacks?: readonly VictronFlowPowerFallback[];
  rows: readonly EnergyRow[];
  offset: number;
  limit: number;
  maxBytes?: number;
}): HouseEnergyResponse {
  const { houseId, spec, hasHouseFlow, selected, rows, offset, limit } = input;
  const maxBytes = input.maxBytes ?? HOUSE_HISTORY_MAX_BYTES;

  const byCapId = new Map(selected.map((c) => [c.capabilityId, c]));
  const hasCounterRole = new Set<HouseEnergyRole>(selected.map((c) => c.role));

  interface FlowBucketAcc {
    gridIn: number;
    hasGridIn: boolean;
    gridOut: number;
    hasGridOut: boolean;
    solar: number;
    hasSolar: boolean;
    batteryIn: number;
    hasBatteryIn: boolean;
    batteryOut: number;
    hasBatteryOut: boolean;
  }

  const emptyFlowAcc = (): FlowBucketAcc => ({
    gridIn: 0,
    hasGridIn: false,
    gridOut: 0,
    hasGridOut: false,
    solar: 0,
    hasSolar: false,
    batteryIn: 0,
    hasBatteryIn: false,
    batteryOut: 0,
    hasBatteryOut: false,
  });
  const bucketAccs: FlowBucketAcc[] = spec.buckets.map(emptyFlowAcc);

  const deviceSums = new Map<string, number>();
  const indexByLabel = new Map<string, number>();
  spec.buckets.forEach((b, i) => {
    if (!indexByLabel.has(b.labelKey)) indexByLabel.set(b.labelKey, i);
  });
  const bucketIndexOf = (row: EnergyRow): number =>
    row.labelKey !== null
      ? (indexByLabel.get(row.labelKey) ?? -1)
      : row.bucketStartMs !== null
        ? findBucketIndex(spec.buckets, row.bucketStartMs)
        : -1;

  for (const row of rows) {
    const idx = bucketIndexOf(row);
    if (idx < 0) continue;
    const cap = byCapId.get(row.capabilityId);
    if (!cap) continue;
    const kwh = row.change !== null && Number.isFinite(row.change) ? Math.max(0, row.change) : null;
    if (kwh === null) continue;

    const acc = bucketAccs[idx];
    if (!acc) continue;

    if (cap.role === 'device') {
      if (cap.visibleToViewer) {
        deviceSums.set(cap.capabilityId, (deviceSums.get(cap.capabilityId) ?? 0) + kwh);
      }
      continue;
    }

    if (!hasHouseFlow) continue;
    if (cap.role === 'grid_in') {
      acc.gridIn += kwh;
      acc.hasGridIn = true;
    } else if (cap.role === 'grid_out') {
      acc.gridOut += kwh;
      acc.hasGridOut = true;
    } else if (cap.role === 'solar') {
      acc.solar += kwh;
      acc.hasSolar = true;
    } else if (cap.role === 'battery_in') {
      acc.batteryIn += kwh;
      acc.hasBatteryIn = true;
    } else if (cap.role === 'battery_out') {
      acc.batteryOut += kwh;
      acc.hasBatteryOut = true;
    }
  }

  // A flow without any kWh counter falls back to Victron's mean power over the time it was recorded.
  if (hasHouseFlow && input.powerFallbacks?.length) {
    const fallbackByCap = new Map(input.powerFallbacks.map((f) => [f.capabilityId, f]));
    for (const row of rows) {
      const fb = fallbackByCap.get(row.capabilityId);
      if (!fb) continue;
      const idx = bucketIndexOf(row);
      const acc = idx >= 0 ? bucketAccs[idx] : undefined;
      if (!acc) continue;
      const inKwh = Math.max(0, row.positiveWh ?? 0) / 1000;
      const outKwh = Math.max(0, -(row.negativeWh ?? 0)) / 1000;
      if (fb.flowKind === 'grid') {
        if (!hasCounterRole.has('grid_in')) {
          acc.gridIn += inKwh;
          acc.hasGridIn = true;
        }
        if (!hasCounterRole.has('grid_out')) {
          acc.gridOut += outKwh;
          acc.hasGridOut = true;
        }
      } else if (fb.flowKind === 'solar' && !hasCounterRole.has('solar')) {
        acc.solar += inKwh;
        acc.hasSolar = true;
      } else if (fb.flowKind === 'battery') {
        // Victron's battery power is positive while charging.
        if (!hasCounterRole.has('battery_in')) {
          acc.batteryIn += inKwh;
          acc.hasBatteryIn = true;
        }
        if (!hasCounterRole.has('battery_out')) {
          acc.batteryOut += outKwh;
          acc.hasBatteryOut = true;
        }
      }
    }
  }

  let totalGridIn = 0;
  let anyGridIn = false;
  let totalGridOut = 0;
  let anyGridOut = false;
  let totalSolar = 0;
  let anySolar = false;
  let totalBattIn = 0;
  let anyBattIn = false;
  let totalBattOut = 0;
  let anyBattOut = false;

  const buckets: HouseEnergyBucket[] = spec.buckets.map((b, i) => {
    const acc = bucketAccs[i] ?? emptyFlowAcc();
    if (acc.hasGridIn) {
      totalGridIn += acc.gridIn;
      anyGridIn = true;
    }
    if (acc.hasGridOut) {
      totalGridOut += acc.gridOut;
      anyGridOut = true;
    }
    if (acc.hasSolar) {
      totalSolar += acc.solar;
      anySolar = true;
    }
    if (acc.hasBatteryIn) {
      totalBattIn += acc.batteryIn;
      anyBattIn = true;
    }
    if (acc.hasBatteryOut) {
      totalBattOut += acc.batteryOut;
      anyBattOut = true;
    }
    return {
      start: new Date(b.startMs).toISOString(),
      end: new Date(b.endMs).toISOString(),
      labelKey: b.labelKey,
      gridInKwh: hasHouseFlow && acc.hasGridIn ? roundStat(acc.gridIn) : null,
      gridOutKwh: hasHouseFlow && acc.hasGridOut ? roundStat(acc.gridOut) : null,
      solarKwh: hasHouseFlow && acc.hasSolar ? roundStat(acc.solar) : null,
      batteryInKwh: hasHouseFlow && acc.hasBatteryIn ? roundStat(acc.batteryIn) : null,
      batteryOutKwh: hasHouseFlow && acc.hasBatteryOut ? roundStat(acc.batteryOut) : null,
    };
  });

  const gridInKwh = hasHouseFlow && anyGridIn ? roundStat(totalGridIn) : null;
  const gridOutKwh = hasHouseFlow && anyGridOut ? roundStat(totalGridOut) : null;
  const solarKwh = hasHouseFlow && anySolar ? roundStat(totalSolar) : null;
  const batteryInKwh = hasHouseFlow && anyBattIn ? roundStat(totalBattIn) : null;
  const batteryOutKwh = hasHouseFlow && anyBattOut ? roundStat(totalBattOut) : null;

  let homeKwh: number | null = null;
  let selfSufficiencyPct: number | null = null;
  if (hasHouseFlow && (anyGridIn || anySolar || anyBattOut)) {
    const rawHome = Math.max(
      0,
      (anyGridIn ? totalGridIn : 0) +
        (anySolar ? totalSolar : 0) +
        (anyBattOut ? totalBattOut : 0) -
        (anyGridOut ? totalGridOut : 0) -
        (anyBattIn ? totalBattIn : 0),
    );
    homeKwh = roundStat(rawHome);
    if (rawHome > 0 && anyGridIn) {
      const pct = Math.max(0, Math.min(100, ((rawHome - totalGridIn) / rawHome) * 100));
      selfSufficiencyPct = roundStat(pct, 1);
    } else if (rawHome > 0 && !anyGridIn && (anySolar || anyBattOut)) {
      selfSufficiencyPct = 100;
    }
  }

  const allDeviceRows: HouseEnergyDeviceConsumption[] = [];
  for (const cap of selected) {
    if (cap.role !== 'device' || !cap.visibleToViewer) continue;
    const sum = deviceSums.get(cap.capabilityId);
    if (sum === undefined) continue;
    const rounded = roundStat(sum) ?? 0;
    const sharePct =
      homeKwh !== null && homeKwh > 0
        ? roundStat(Math.max(0, Math.min(100, (sum / homeKwh) * 100)), 1)
        : null;
    allDeviceRows.push({
      deviceId: cap.deviceId,
      capabilityId: cap.capabilityId,
      name: cap.deviceName,
      ...(cap.deviceNameKey ? { nameKey: cap.deviceNameKey } : {}),
      ...(cap.deviceNameNumber != null ? { nameNumber: cap.deviceNameNumber } : {}),
      roomId: cap.roomId,
      roomName: cap.roomName,
      energyKwh: rounded,
      sharePct,
    });
  }

  allDeviceRows.sort(
    (a, b) =>
      b.energyKwh - a.energyKwh || a.name.localeCompare(b.name) || a.deviceId.localeCompare(b.deviceId),
  );

  const totals: HouseEnergyTotals = {
    gridInKwh,
    gridOutKwh,
    solarKwh,
    batteryInKwh,
    batteryOutKwh,
    homeKwh,
    selfSufficiencyPct,
  };

  const baseEnvelope = {
    houseId,
    period: spec.period,
    date: spec.date,
    timeZone: spec.timeZone,
    rangeStart: new Date(spec.rangeStartMs).toISOString(),
    rangeEnd: new Date(spec.rangeEndMs).toISOString(),
    bucketResolution: spec.bucketResolution,
    hasHouseFlow,
    totals,
    buckets,
    devices: [] as HouseEnergyDeviceConsumption[],
    totalDevices: allDeviceRows.length,
    nextCursor: '999999' as string | null,
  };

  const pageSlice = allDeviceRows.slice(offset, offset + limit);
  const devices: HouseEnergyDeviceConsumption[] = [];
  let usedBytes = utf8ByteLength(JSON.stringify(baseEnvelope));
  let truncated = false;

  for (const item of pageSlice) {
    const itemBytes = utf8ByteLength(JSON.stringify(item)) + (devices.length > 0 ? 1 : 0);
    if (devices.length > 0 && usedBytes + itemBytes > maxBytes) {
      truncated = true;
      break;
    }
    devices.push(item);
    usedBytes += itemBytes;
  }

  const nextOffset = offset + devices.length;
  const nextCursor = truncated || nextOffset < allDeviceRows.length ? String(nextOffset) : null;

  return {
    ...baseEnvelope,
    devices,
    nextCursor,
  };
}
