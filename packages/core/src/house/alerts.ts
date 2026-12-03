/**
 * House alerts & What Whombat watches definitions:
 * - Declares the 9 house watch checks with calm defaults (5 ON, 4 OFF).
 * - Evaluates active alerts purely from a `HouseSnapshot` (no I/O).
 * - Projects alerts per viewer (`alerts` permission + device/capability/source visibility).
 * - Formats short, plain EN / NL titles, details, and tile notes for apps and pushes.
 */
import type {
  HouseAlert,
  HouseAlertTone,
  HouseCapability,
  HouseColdWatchKind,
  HouseDevice,
  HouseSnapshot,
  HouseTempUnit,
  HouseViewer,
  HouseWatchCheckId,
} from '../domain/house.js';
import { type CoreMessageKey, tCore } from '../i18n/catalog.js';
import { convertTemp, convertTempExact, formatTempUnit, parseTempUnit } from './classify.js';

export const HOUSE_THING_PREFIX = 'house:';
export const HOUSE_HREF = '/house';

/** Builds the What Whombat watches thing id for a house (`house:<houseId>`). */
export function houseThingId(houseId: string): string {
  return `${HOUSE_THING_PREFIX}${houseId}`;
}

/** Extracts `houseId` from `house:<houseId>`, or returns null if `value` is not a house thing id. */
export function parseHouseThingId(value: string): string | null {
  if (!value.startsWith(HOUSE_THING_PREFIX)) return null;
  const id = value.slice(HOUSE_THING_PREFIX.length);
  if (!id || !/^[A-Za-z0-9_-]{1,80}$/.test(id)) return null;
  return id;
}

/** Builds the relative link path for a house room (or the house overview when `roomId` is absent). */
export function houseRoomHref(roomId?: string | null): string {
  return roomId ? `${HOUSE_HREF}?room=${encodeURIComponent(roomId)}` : HOUSE_HREF;
}

export const HOUSE_COLD_WATCH_DEFAULTS: Record<HouseColdWatchKind, { maxTemp: number; unit: HouseTempUnit }> =
  {
    freezer: { maxTemp: -12, unit: 'C' },
    fridge: { maxTemp: 8, unit: 'C' },
  };

/** Battery percentage at or below which `house.low_battery` triggers. */
export const HOUSE_LOW_BATTERY_PCT = 15;

/** How long a door must stay open continuously before `house.door_open` triggers. */
export const HOUSE_DOOR_OPEN_MS = 15 * 60_000;

/** Numeric carbon monoxide sensor reading (ppm) at or above which `house.carbon_monoxide` triggers. */
export const HOUSE_CO_PPM_THRESHOLD = 50;

export interface HouseWatchCheckSpec {
  readonly check: HouseWatchCheckId;
  readonly nature: 'problem' | 'you' | 'fyi';
  readonly perItem: true;
  readonly startsOn: boolean;
  readonly urgent: boolean;
  readonly tone: HouseAlertTone;
}

/**
 * Every house check in What Whombat watches, in display/priority order.
 * Only high-stakes checks start on (5 ON, 4 OFF), matching calm watch defaults.
 */
export const HOUSE_WATCH_CHECKS: readonly HouseWatchCheckSpec[] = [
  { check: 'house.leak', nature: 'you', perItem: true, startsOn: true, urgent: true, tone: 'bad' },
  { check: 'house.smoke', nature: 'you', perItem: true, startsOn: true, urgent: true, tone: 'bad' },
  { check: 'house.carbon_monoxide', nature: 'you', perItem: true, startsOn: true, urgent: true, tone: 'bad' },
  { check: 'house.cold_warm', nature: 'you', perItem: true, startsOn: true, urgent: false, tone: 'bad' },
  {
    check: 'house.source_down',
    nature: 'problem',
    perItem: true,
    startsOn: true,
    urgent: false,
    tone: 'bad',
  },
  { check: 'house.low_battery', nature: 'you', perItem: true, startsOn: false, urgent: false, tone: 'warn' },
  {
    check: 'house.device_offline',
    nature: 'you',
    perItem: true,
    startsOn: false,
    urgent: false,
    tone: 'warn',
  },
  { check: 'house.door_open', nature: 'you', perItem: true, startsOn: false, urgent: false, tone: 'warn' },
  { check: 'house.warning', nature: 'you', perItem: true, startsOn: false, urgent: false, tone: 'warn' },
];

const CHECK_PRIORITY: ReadonlyMap<HouseWatchCheckId, number> = new Map(
  HOUSE_WATCH_CHECKS.map((spec, idx) => [spec.check, idx]),
);

const CHECK_SPEC_BY_ID: ReadonlyMap<HouseWatchCheckId, HouseWatchCheckSpec> = new Map(
  HOUSE_WATCH_CHECKS.map((spec) => [spec.check, spec]),
);

export function houseWatchCheckSpec(check: HouseWatchCheckId): HouseWatchCheckSpec {
  return CHECK_SPEC_BY_ID.get(check) as HouseWatchCheckSpec;
}

const LEAK_CLASSES = new Set(['moisture', 'water', 'leak']);
const CO_CLASSES = new Set(['carbon_monoxide', 'co']);
const WARNING_BINARY_CLASSES = new Set(['problem', 'safety', 'gas', 'heat', 'tamper']);

function toEpochMs(value: string | number | Date | undefined): number {
  if (value === undefined) return Date.now();
  if (typeof value === 'number') return value;
  if (value instanceof Date) return value.getTime();
  return Date.parse(value);
}

/** True when a capability is a temperature sensor that can be marked as a freezer or fridge watch. */
export function isColdWatchCapableSensor(cap: Pick<HouseCapability, 'kind' | 'meta' | 'state'>): boolean {
  if (cap.kind !== 'sensor') return false;
  return (
    cap.meta.deviceClass?.toLowerCase() === 'temperature' ||
    parseTempUnit(cap.state.unit ?? cap.meta.unit) !== null
  );
}

/** Compares two house alerts in priority order (urgent -> bad -> check priority -> name -> id). */
export function compareHouseAlerts(a: HouseAlert, b: HouseAlert): number {
  if (a.urgent !== b.urgent) return a.urgent ? -1 : 1;
  if (a.tone !== b.tone) return a.tone === 'bad' ? -1 : 1;
  const pa = CHECK_PRIORITY.get(a.check) ?? 99;
  const pb = CHECK_PRIORITY.get(b.check) ?? 99;
  if (pa !== pb) return pa - pb;
  const na = a.subjectName.toLowerCase();
  const nb = b.subjectName.toLowerCase();
  if (na !== nb) return na < nb ? -1 : 1;
  if (a.id !== b.id) return a.id < b.id ? -1 : 1;
  return 0;
}

function alertId(check: HouseWatchCheckId, subjectId: string): string {
  return `${check}:${subjectId}`;
}

/**
 * Evaluates every active house alert from `snapshot` across all 9 house checks (before What Whombat
 * watches quiet/off filtering and before viewer permission projection).
 */
export function evaluateHouseAlerts(
  snapshot: Pick<HouseSnapshot, 'rooms' | 'devices' | 'sourcesNotAnswering' | 'temperatureUnit'>,
  now?: string | number | Date,
): HouseAlert[] {
  const alerts: HouseAlert[] = [];
  const nowMs = toEpochMs(now);
  const houseTempUnit: HouseTempUnit = snapshot.temperatureUnit ?? 'C';
  const roomNames = new Map(snapshot.rooms.map((r) => [r.id, r.name]));
  const downSourceIds = new Set(snapshot.sourcesNotAnswering.map((s) => s.sourceId));

  const allCapsById = new Map<string, HouseCapability>();
  const pairedContactIds = new Set<string>();
  for (const device of snapshot.devices) {
    for (const cap of device.capabilities) {
      allCapsById.set(cap.id, cap);
      if (cap.meta.doorKind === 'pulse' && cap.meta.pairedContactId) {
        pairedContactIds.add(cap.meta.pairedContactId);
      }
    }
  }

  // 1. Sources stopped answering
  for (const src of snapshot.sourcesNotAnswering) {
    const subjectId = `source:${src.sourceId}`;
    alerts.push({
      id: alertId('house.source_down', subjectId),
      check: 'house.source_down',
      subjectId,
      subjectName: src.name,
      tone: 'bad',
      urgent: false,
      roomId: null,
      roomName: null,
      deviceId: null,
      capabilityId: null,
      sourceId: src.sourceId,
      since: src.since,
    });
  }

  // 2. Device & capability checks
  for (const device of snapshot.devices) {
    if (device.hidden || device.gone) continue;
    const roomId = device.placement === 'room' ? device.roomId : null;
    const roomName = roomId ? (roomNames.get(roomId) ?? null) : null;

    // Device offline (skip when its whole source is already down to avoid noisy cascades)
    if (!device.available && !downSourceIds.has(device.source.sourceId)) {
      const subjectId = `device:${device.id}`;
      alerts.push({
        id: alertId('house.device_offline', subjectId),
        check: 'house.device_offline',
        subjectId,
        subjectName: device.name,
        tone: 'warn',
        urgent: false,
        roomId,
        roomName,
        deviceId: device.id,
        capabilityId: null,
        sourceId: device.source.sourceId,
        since: device.missingSince,
      });
    }

    let lowBatteryAlert: HouseAlert | null = null;

    for (const cap of device.capabilities) {
      if (!cap.available) continue;
      const dc = cap.meta.deviceClass?.toLowerCase() ?? null;
      const capSubjectId = `cap:${cap.id}`;

      // Water leak
      if (cap.kind === 'binary' && dc && LEAK_CLASSES.has(dc) && cap.state.on === true) {
        alerts.push({
          id: alertId('house.leak', capSubjectId),
          check: 'house.leak',
          subjectId: capSubjectId,
          subjectName: device.name,
          tone: 'bad',
          urgent: true,
          roomId,
          roomName,
          deviceId: device.id,
          capabilityId: cap.id,
          sourceId: device.source.sourceId,
          since: cap.state.lastChanged ?? null,
        });
      }

      // Smoke
      if (cap.kind === 'binary' && dc === 'smoke' && cap.state.on === true) {
        alerts.push({
          id: alertId('house.smoke', capSubjectId),
          check: 'house.smoke',
          subjectId: capSubjectId,
          subjectName: device.name,
          tone: 'bad',
          urgent: true,
          roomId,
          roomName,
          deviceId: device.id,
          capabilityId: cap.id,
          sourceId: device.source.sourceId,
          since: cap.state.lastChanged ?? null,
        });
      }

      // Carbon monoxide (binary or numeric ppm sensor)
      const coTriggered =
        (cap.kind === 'binary' && dc !== null && CO_CLASSES.has(dc) && cap.state.on === true) ||
        (cap.kind === 'sensor' &&
          dc !== null &&
          CO_CLASSES.has(dc) &&
          typeof cap.state.value === 'number' &&
          Number.isFinite(cap.state.value) &&
          cap.state.value >= HOUSE_CO_PPM_THRESHOLD);
      if (coTriggered) {
        alerts.push({
          id: alertId('house.carbon_monoxide', capSubjectId),
          check: 'house.carbon_monoxide',
          subjectId: capSubjectId,
          subjectName: device.name,
          tone: 'bad',
          urgent: true,
          roomId,
          roomName,
          deviceId: device.id,
          capabilityId: cap.id,
          sourceId: device.source.sourceId,
          since: cap.state.lastChanged ?? null,
        });
      }

      // Warm freezer or fridge (owner-marked temperature sensor with limit)
      const coldWatch = cap.meta.coldWatch;
      if (coldWatch && isColdWatchCapableSensor(cap)) {
        const rawTemp =
          typeof cap.state.value === 'number'
            ? cap.state.value
            : typeof cap.state.temperature === 'number'
              ? cap.state.temperature
              : null;
        if (rawTemp !== null && Number.isFinite(rawTemp)) {
          const capUnit =
            parseTempUnit(cap.state.unit ?? cap.meta.unit) ?? cap.source.temperatureUnit ?? houseTempUnit;
          const readingC = convertTempExact(rawTemp, capUnit, 'C');
          const limitC = convertTempExact(coldWatch.maxTemp, coldWatch.unit, 'C');
          if (readingC > limitC) {
            alerts.push({
              id: alertId('house.cold_warm', capSubjectId),
              check: 'house.cold_warm',
              subjectId: capSubjectId,
              subjectName: device.name,
              tone: 'bad',
              urgent: false,
              roomId,
              roomName,
              deviceId: device.id,
              capabilityId: cap.id,
              sourceId: device.source.sourceId,
              since: cap.state.lastChanged ?? null,
              temperature: convertTemp(rawTemp, capUnit, houseTempUnit),
              limitTemp: convertTemp(coldWatch.maxTemp, coldWatch.unit, houseTempUnit),
              tempUnit: houseTempUnit,
              coldKind: coldWatch.kind,
            });
          }
        }
      }

      // Low battery (deduplicated per device; prefer numeric percentage sensor over binary flag)
      if (
        cap.kind === 'sensor' &&
        dc === 'battery' &&
        typeof cap.state.value === 'number' &&
        Number.isFinite(cap.state.value) &&
        cap.state.value >= 0 &&
        cap.state.value <= HOUSE_LOW_BATTERY_PCT
      ) {
        const subjectId = `device:${device.id}`;
        lowBatteryAlert = {
          id: alertId('house.low_battery', subjectId),
          check: 'house.low_battery',
          subjectId,
          subjectName: device.name,
          tone: 'warn',
          urgent: false,
          roomId,
          roomName,
          deviceId: device.id,
          capabilityId: cap.id,
          sourceId: device.source.sourceId,
          since: cap.state.lastChanged ?? null,
          batteryPct: Math.round(cap.state.value),
        };
      } else if (!lowBatteryAlert && cap.kind === 'binary' && dc === 'battery' && cap.state.on === true) {
        const subjectId = `device:${device.id}`;
        lowBatteryAlert = {
          id: alertId('house.low_battery', subjectId),
          check: 'house.low_battery',
          subjectId,
          subjectName: device.name,
          tone: 'warn',
          urgent: false,
          roomId,
          roomName,
          deviceId: device.id,
          capabilityId: cap.id,
          sourceId: device.source.sourceId,
          since: cap.state.lastChanged ?? null,
          batteryPct: null,
        };
      }

      // Door left open
      const doorOpen = detectDoorOpen(device, cap, allCapsById, pairedContactIds, nowMs);
      if (doorOpen) {
        alerts.push({
          id: alertId('house.door_open', capSubjectId),
          check: 'house.door_open',
          subjectId: capSubjectId,
          subjectName: cap.name || device.name,
          tone: 'warn',
          urgent: false,
          roomId,
          roomName,
          deviceId: device.id,
          capabilityId: cap.id,
          sourceId: device.source.sourceId,
          since: doorOpen.since,
        });
      }

      // House device warning (problem / safety / gas / heat / tamper)
      if (cap.kind === 'binary' && dc && WARNING_BINARY_CLASSES.has(dc) && cap.state.on === true) {
        alerts.push({
          id: alertId('house.warning', capSubjectId),
          check: 'house.warning',
          subjectId: capSubjectId,
          subjectName: device.name,
          tone: 'warn',
          urgent: false,
          roomId,
          roomName,
          deviceId: device.id,
          capabilityId: cap.id,
          sourceId: device.source.sourceId,
          since: cap.state.lastChanged ?? null,
        });
      }
    }

    if (lowBatteryAlert) alerts.push(lowBatteryAlert);
  }

  alerts.sort(compareHouseAlerts);
  return alerts;
}

function detectDoorOpen(
  _device: HouseDevice,
  cap: HouseCapability,
  allCapsById: ReadonlyMap<string, HouseCapability>,
  pairedContactIds: ReadonlySet<string>,
  nowMs: number,
): { since: string } | null {
  let open = false;
  let since: string | null = null;

  if (cap.meta.doorKind === 'cover') {
    open =
      cap.state.coverState === 'open' ||
      (typeof cap.state.position === 'number' && cap.state.position > 0 && cap.state.coverState !== 'closed');
    since = cap.state.lastChanged ?? null;
  } else if (cap.meta.doorKind === 'pulse') {
    const contact = cap.meta.pairedContactId ? allCapsById.get(cap.meta.pairedContactId) : undefined;
    if (contact?.available) {
      open = contact.state.contactOpen === true || contact.state.on === true;
      since = contact.state.lastChanged ?? null;
    }
  } else if (
    !pairedContactIds.has(cap.id) &&
    (cap.meta.isContact === true ||
      (cap.kind === 'binary' &&
        (cap.meta.deviceClass?.toLowerCase() === 'door' ||
          cap.meta.deviceClass?.toLowerCase() === 'garage_door' ||
          cap.meta.deviceClass?.toLowerCase() === 'opening')))
  ) {
    open = cap.state.contactOpen === true || cap.state.on === true;
    since = cap.state.lastChanged ?? null;
  }

  if (!open || !since) return null;
  const sinceMs = Date.parse(since);
  if (!Number.isFinite(sinceMs) || !Number.isFinite(nowMs)) return null;
  if (nowMs - sinceMs < HOUSE_DOOR_OPEN_MS) return null;
  return { since };
}

export interface HouseAlertVisibility {
  visibleCapIds: ReadonlySet<string>;
  visibleDeviceIds: ReadonlySet<string>;
  visibleSourceIds: ReadonlySet<string>;
  includeAllSourcesForOwner?: boolean;
}

/**
 * Filters alerts for `viewer`:
 * - Returns `null` when the viewer does not hold `alerts`.
 * - Otherwise keeps only alerts whose underlying capability, device, or source is visible to `viewer`
 *   (so door or Technical alerts stay hidden from members without those permissions).
 */
export function projectHouseAlerts(
  alerts: readonly HouseAlert[],
  viewer: HouseViewer,
  visibility: HouseAlertVisibility,
): HouseAlert[] | null {
  if (viewer.role !== 'owner' && (!viewer.permissions.see || !viewer.permissions.alerts)) {
    return null;
  }

  const out: HouseAlert[] = [];
  for (const alert of alerts) {
    if (alert.check === 'house.source_down') {
      if (
        (viewer.role === 'owner' && visibility.includeAllSourcesForOwner) ||
        (alert.sourceId !== null && visibility.visibleSourceIds.has(alert.sourceId))
      ) {
        out.push(alert);
      }
      continue;
    }
    if (alert.capabilityId !== null && !visibility.visibleCapIds.has(alert.capabilityId)) {
      continue;
    }
    if (alert.deviceId !== null && !visibility.visibleDeviceIds.has(alert.deviceId)) {
      continue;
    }
    out.push(alert);
  }
  out.sort(compareHouseAlerts);
  return out;
}

export interface FormattedHouseAlert {
  title: string;
  detail: string;
  note: string;
}

function formatTempDisplay(value: number, unit: HouseTempUnit, locale?: string | null): string {
  const rounded = Math.round(value * 10) / 10;
  const isDutch = typeof locale === 'string' && locale.toLowerCase().startsWith('nl');
  const absStr = Number.isInteger(rounded)
    ? String(Math.abs(rounded))
    : Math.abs(rounded)
        .toFixed(1)
        .replace('.', isDutch ? ',' : '.');
  const sign = rounded < 0 ? '−' : '';
  return `${sign}${absStr}${formatTempUnit(unit)}`;
}

function formatClock(iso: string | null | undefined, timeZone?: string): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  try {
    return new Intl.DateTimeFormat('en-GB', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
      timeZone: timeZone || 'UTC',
    }).format(date);
  } catch {
    return new Intl.DateTimeFormat('en-GB', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
      timeZone: 'UTC',
    }).format(date);
  }
}

/** Localizes a house watch check's name in EN or NL. */
export function formatHouseAlertCheckName(check: HouseWatchCheckId, locale?: string | null): string {
  return tCore(locale, `house.watch.name.${check}` as CoreMessageKey);
}

/** Localizes a house watch check's Ignore description ("Until it’s dry again.") in EN or NL. */
export function formatHouseAlertIgnoreWords(check: HouseWatchCheckId, locale?: string | null): string {
  return tCore(locale, `house.watch.words.${check}` as CoreMessageKey);
}

/** Formats one `HouseAlert` into short, plain EN or NL copy for the alert line, tile notes, and pushes. */
export function formatHouseAlert(
  alert: HouseAlert,
  locale?: string | null,
  opts?: { timeZone?: string },
): FormattedHouseAlert {
  const name = alert.subjectName;
  const where = alert.roomName;
  const time = formatClock(alert.since, opts?.timeZone);

  switch (alert.check) {
    case 'house.leak':
      return {
        title: where
          ? tCore(locale, 'house.alert.leak.title', { where })
          : tCore(locale, 'house.alert.leak.titleNoRoom', { name }),
        detail: tCore(locale, 'house.alert.leak.detail', { name }),
        note: tCore(locale, 'house.alert.leak.note'),
      };
    case 'house.smoke':
      return {
        title: where
          ? tCore(locale, 'house.alert.smoke.title', { where })
          : tCore(locale, 'house.alert.smoke.titleNoRoom', { name }),
        detail: tCore(locale, 'house.alert.smoke.detail', { name }),
        note: tCore(locale, 'house.alert.smoke.note'),
      };
    case 'house.carbon_monoxide':
      return {
        title: where
          ? tCore(locale, 'house.alert.carbon_monoxide.title', { where })
          : tCore(locale, 'house.alert.carbon_monoxide.titleNoRoom', { name }),
        detail: tCore(locale, 'house.alert.carbon_monoxide.detail', { name }),
        note: tCore(locale, 'house.alert.carbon_monoxide.note'),
      };
    case 'house.cold_warm': {
      const unit: HouseTempUnit = alert.tempUnit ?? 'C';
      const temp =
        typeof alert.temperature === 'number' ? formatTempDisplay(alert.temperature, unit, locale) : '—';
      const limit =
        typeof alert.limitTemp === 'number' ? formatTempDisplay(alert.limitTemp, unit, locale) : '—';
      return {
        title: tCore(locale, 'house.alert.cold_warm.title', { name }),
        detail: time
          ? tCore(locale, 'house.alert.cold_warm.detailWithSince', { temp, time, limit })
          : tCore(locale, 'house.alert.cold_warm.detail', { temp, limit }),
        note: tCore(locale, 'house.alert.cold_warm.note', { temp }),
      };
    }
    case 'house.source_down':
      return {
        title: tCore(locale, 'house.alert.source_down.title', { name }),
        detail: time
          ? tCore(locale, 'house.alert.source_down.detailWithSince', { time })
          : tCore(locale, 'house.alert.source_down.detail'),
        note: tCore(locale, 'house.alert.source_down.note'),
      };
    case 'house.low_battery': {
      const pct = typeof alert.batteryPct === 'number' ? Math.round(alert.batteryPct) : null;
      return {
        title: tCore(locale, 'house.alert.low_battery.title', { name }),
        detail:
          pct !== null
            ? tCore(locale, 'house.alert.low_battery.detailPct', { pct })
            : tCore(locale, 'house.alert.low_battery.detail'),
        note:
          pct !== null
            ? tCore(locale, 'house.alert.low_battery.notePct', { pct })
            : tCore(locale, 'house.alert.low_battery.note'),
      };
    }
    case 'house.device_offline':
      return {
        title: tCore(locale, 'house.alert.device_offline.title', { name }),
        detail: where
          ? tCore(locale, 'house.alert.device_offline.detailInRoom', { where })
          : tCore(locale, 'house.alert.device_offline.detail'),
        note: tCore(locale, 'house.alert.device_offline.note'),
      };
    case 'house.door_open':
      return {
        title: tCore(locale, 'house.alert.door_open.title', { name }),
        detail: time
          ? tCore(locale, 'house.alert.door_open.detailWithSince', { time })
          : tCore(locale, 'house.alert.door_open.detail'),
        note: tCore(locale, 'house.alert.door_open.note'),
      };
    case 'house.warning':
      return {
        title: tCore(locale, 'house.alert.warning.title', { name }),
        detail: where
          ? tCore(locale, 'house.alert.warning.detailInRoom', { where })
          : tCore(locale, 'house.alert.warning.detail'),
        note: tCore(locale, 'house.alert.warning.note'),
      };
  }
}
