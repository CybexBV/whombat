/**
 * Pure presence helpers for Whombat House:
 * - Phone-side geofence decision with outward hysteresis and accuracy gating (no coordinates ever leave the phone).
 * - Server/app effective status calculation (12-hour staleness timeout, background permission check, opt-in sharing).
 * - Viewer projection enforcing `see` and excluding room screens.
 */
import type {
  HouseMyPresence,
  HousePersonPresence,
  HousePresenceReportState,
  HousePresenceSnapshotEntry,
  HousePresenceStatus,
  HousePresenceUnknownReason,
  HouseSpot,
  HouseViewer,
} from '../domain/house.js';
import { tCore } from '../i18n/catalog.js';

/** A person becomes Unknown if their phone has not reported Home or Away for 12 hours. */
export const HOUSE_PRESENCE_STALE_MS = 12 * 60 * 60 * 1000;

/** Maximum clock skew into the future accepted for a phone-reported `seenAt` timestamp. */
export const HOUSE_PRESENCE_MAX_FUTURE_SKEW_MS = 5 * 60 * 1000;

export const HOUSE_PRESENCE_HYSTERESIS_MIN_M = 20;
export const HOUSE_PRESENCE_HYSTERESIS_MAX_M = 100;
export const HOUSE_PRESENCE_HYSTERESIS_RATIO = 0.2;

const EARTH_RADIUS_M = 6_371_000;

export interface PresenceCoordinate {
  lat: number;
  lon: number;
}

export interface PresenceFix extends PresenceCoordinate {
  /** Horizontal accuracy radius in metres reported by the phone OS, when known. */
  accuracyM?: number | null;
}

export interface DecidePresenceInput {
  spot: Pick<HouseSpot, 'lat' | 'lon' | 'radiusM'>;
  fix: PresenceFix;
  /** The last reported state on this phone (`null` before the first decision). */
  current: HousePresenceReportState | null;
  /** Optional explicit outward hysteresis margin in metres; defaults to `defaultPresenceHysteresisM(spot.radiusM)`. */
  hysteresisM?: number;
}

export type PresenceIgnoreReason = 'invalid_fix' | 'low_accuracy' | 'in_band';

export interface DecidePresenceResult {
  state: HousePresenceReportState | null;
  changed: boolean;
  distanceM: number;
  enterRadiusM: number;
  exitRadiusM: number;
  ignoredReason?: PresenceIgnoreReason;
}

function isValidLatLon(lat: number, lon: number): boolean {
  return Number.isFinite(lat) && Number.isFinite(lon) && lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180;
}

/** Great-circle distance in metres between two WGS-84 coordinates (Haversine formula). */
export function haversineDistanceMeters(a: PresenceCoordinate, b: PresenceCoordinate): number {
  const toRad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * toRad;
  const dLon = (b.lon - a.lon) * toRad;
  const lat1 = a.lat * toRad;
  const lat2 = b.lat * toRad;
  const sinLat = Math.sin(dLat / 2);
  const sinLon = Math.sin(dLon / 2);
  const h = sinLat * sinLat + Math.cos(lat1) * Math.cos(lat2) * sinLon * sinLon;
  const c = 2 * Math.atan2(Math.sqrt(h), Math.sqrt(Math.max(0, 1 - h)));
  return EARTH_RADIUS_M * c;
}

/**
 * Default outward hysteresis band for a house geofence radius: 20% of the radius, clamped between
 * 20 m and 100 m so a phone sitting on the edge never bounces between Home and Away.
 */
export function defaultPresenceHysteresisM(radiusM: number): number {
  if (!Number.isFinite(radiusM) || radiusM <= 0) return HOUSE_PRESENCE_HYSTERESIS_MIN_M;
  return Math.round(
    Math.min(
      HOUSE_PRESENCE_HYSTERESIS_MAX_M,
      Math.max(HOUSE_PRESENCE_HYSTERESIS_MIN_M, radiusM * HOUSE_PRESENCE_HYSTERESIS_RATIO),
    ),
  );
}

/**
 * Pure phone-side geofence decision: given the house's spot and radius, a fresh location fix, and the
 * phone's previous state, decides whether the phone is Home or Away without flipping on boundary jitter
 * or coarse fixes. Only `'home'` or `'away'` ever leaves the phone.
 */
export function decidePresenceFromFix(input: DecidePresenceInput): DecidePresenceResult {
  const enterRadiusM = input.spot.radiusM;
  const hysteresisM =
    typeof input.hysteresisM === 'number' && Number.isFinite(input.hysteresisM) && input.hysteresisM >= 0
      ? input.hysteresisM
      : defaultPresenceHysteresisM(enterRadiusM);
  const exitRadiusM = enterRadiusM + hysteresisM;

  if (
    !Number.isFinite(enterRadiusM) ||
    enterRadiusM <= 0 ||
    !isValidLatLon(input.spot.lat, input.spot.lon) ||
    !isValidLatLon(input.fix.lat, input.fix.lon)
  ) {
    return {
      state: input.current,
      changed: false,
      distanceM: Number.NaN,
      enterRadiusM,
      exitRadiusM,
      ignoredReason: 'invalid_fix',
    };
  }

  const distanceM = haversineDistanceMeters(input.spot, input.fix);
  const rawAcc = input.fix.accuracyM;
  if (rawAcc !== undefined && rawAcc !== null && (!Number.isFinite(rawAcc) || rawAcc < 0)) {
    return {
      state: input.current,
      changed: false,
      distanceM,
      enterRadiusM,
      exitRadiusM,
      ignoredReason: 'invalid_fix',
    };
  }
  const accuracyM = typeof rawAcc === 'number' && rawAcc > 0 ? rawAcc : 0;

  if (input.current === 'home') {
    if (distanceM < exitRadiusM) {
      return {
        state: 'home',
        changed: false,
        distanceM,
        enterRadiusM,
        exitRadiusM,
        ...(distanceM > enterRadiusM ? { ignoredReason: 'in_band' as const } : {}),
      };
    }
    if (accuracyM > 0 && distanceM - accuracyM < enterRadiusM) {
      return {
        state: 'home',
        changed: false,
        distanceM,
        enterRadiusM,
        exitRadiusM,
        ignoredReason: 'low_accuracy',
      };
    }
    return { state: 'away', changed: true, distanceM, enterRadiusM, exitRadiusM };
  }

  if (input.current === 'away') {
    if (distanceM > enterRadiusM) {
      return {
        state: 'away',
        changed: false,
        distanceM,
        enterRadiusM,
        exitRadiusM,
        ...(distanceM < exitRadiusM ? { ignoredReason: 'in_band' as const } : {}),
      };
    }
    if (accuracyM > 0 && distanceM + accuracyM > exitRadiusM) {
      return {
        state: 'away',
        changed: false,
        distanceM,
        enterRadiusM,
        exitRadiusM,
        ignoredReason: 'low_accuracy',
      };
    }
    return { state: 'home', changed: true, distanceM, enterRadiusM, exitRadiusM };
  }

  // First decision (`current === null`): decide Home inside `enterRadiusM`, Away outside `enterRadiusM`,
  // provided the fix accuracy does not span across the hysteresis band.
  if (distanceM <= enterRadiusM) {
    if (accuracyM > 0 && distanceM + accuracyM > exitRadiusM) {
      return {
        state: null,
        changed: false,
        distanceM,
        enterRadiusM,
        exitRadiusM,
        ignoredReason: 'low_accuracy',
      };
    }
    return { state: 'home', changed: true, distanceM, enterRadiusM, exitRadiusM };
  }

  if (accuracyM > 0 && distanceM - accuracyM < enterRadiusM) {
    return {
      state: null,
      changed: false,
      distanceM,
      enterRadiusM,
      exitRadiusM,
      ignoredReason: 'low_accuracy',
    };
  }
  return { state: 'away', changed: true, distanceM, enterRadiusM, exitRadiusM };
}

function toEpochMs(value: string | number | Date | undefined): number {
  if (value === undefined) return Date.now();
  if (typeof value === 'number') return value;
  if (value instanceof Date) return value.getTime();
  return Date.parse(value);
}

/**
 * Derives a person's effective presence status from their stored report:
 * - Sharing off -> `not_sharing`
 * - Background location denied -> `unknown` (`background_denied`)
 * - Never reported -> `unknown` (`no_report`)
 * - Last report 12 hours or older -> `unknown` (`stale`)
 * - Otherwise -> `home` or `away`
 */
export function effectivePresenceStatus(
  entry: Pick<HousePresenceSnapshotEntry, 'sharing' | 'reportedState' | 'reportedAt' | 'backgroundAllowed'>,
  now?: string | number | Date,
): { status: HousePresenceStatus; unknownReason: HousePresenceUnknownReason | null } {
  if (!entry.sharing) {
    return { status: 'not_sharing', unknownReason: null };
  }
  if (!entry.backgroundAllowed) {
    return { status: 'unknown', unknownReason: 'background_denied' };
  }
  if (!entry.reportedState || !entry.reportedAt) {
    return { status: 'unknown', unknownReason: 'no_report' };
  }
  const reportedMs = Date.parse(entry.reportedAt);
  const nowMs = toEpochMs(now);
  if (
    !Number.isFinite(reportedMs) ||
    !Number.isFinite(nowMs) ||
    nowMs - reportedMs >= HOUSE_PRESENCE_STALE_MS
  ) {
    return { status: 'unknown', unknownReason: 'stale' };
  }
  return { status: entry.reportedState, unknownReason: null };
}

/** Projects a viewer's own stored presence row into `HouseMyPresence`. */
export function projectMyPresence(
  entry: Pick<
    HousePresenceSnapshotEntry,
    'sharing' | 'reportedState' | 'reportedAt' | 'stateChangedAt' | 'backgroundAllowed'
  > | null,
  now?: string | number | Date,
): HouseMyPresence {
  if (!entry) {
    return {
      sharing: false,
      status: 'not_sharing',
      seenAt: null,
      since: null,
      backgroundAllowed: true,
      unknownReason: null,
    };
  }
  const { status, unknownReason } = effectivePresenceStatus(entry, now);
  return {
    sharing: entry.sharing,
    status,
    seenAt: entry.sharing ? entry.reportedAt : null,
    since: entry.sharing ? (entry.stateChangedAt ?? entry.reportedAt) : null,
    backgroundAllowed: entry.backgroundAllowed,
    unknownReason,
  };
}

/**
 * Projects the house's People presence list for `viewer`.
 * Returns `null` when the viewer lacks `see` or when rendering a room screen (room screens never show People).
 */
export function projectPeoplePresence(
  entries: readonly HousePresenceSnapshotEntry[],
  viewer: HouseViewer,
  opts?: { now?: string | number | Date; roomScreen?: boolean },
): HousePersonPresence[] | null {
  if (opts?.roomScreen || viewer.roomScreen) return null;
  if (viewer.role !== 'owner' && !viewer.permissions.see) return null;

  return entries.map((entry) => {
    const { status, unknownReason } = effectivePresenceStatus(entry, opts?.now);
    return {
      principalId: entry.principalId,
      name: entry.name,
      ...(entry.shortName ? { shortName: entry.shortName } : {}),
      status,
      seenAt: entry.sharing ? entry.reportedAt : null,
      since: entry.sharing ? (entry.stateChangedAt ?? entry.reportedAt) : null,
      ...(unknownReason ? { unknownReason } : {}),
    };
  });
}

/** Localizes a person's presence status in EN or NL. */
export function formatPresenceStatus(status: HousePresenceStatus, locale?: string | null): string {
  switch (status) {
    case 'home':
      return tCore(locale, 'house.presence.home');
    case 'away':
      return tCore(locale, 'house.presence.away');
    case 'unknown':
      return tCore(locale, 'house.presence.unknown');
    case 'not_sharing':
      return tCore(locale, 'house.presence.notSharing');
  }
}
