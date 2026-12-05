/**
 * Home or Away from this phone, the pure part: which houses this phone watches, the two circles it asks the phone's
 * own geofencing to watch around each, what a crossing or a location fix means, and when a report goes to the box.
 * Only `home` or `away` and the time it was seen ever leave the phone; where the phone is stays here.
 *
 * Each house gets two circles: the inner one is the house's own circle (arriving inside it is Home) and the outer one
 * is that circle plus the same margin the box's rule uses (leaving it is Away). So walking along the edge never flips
 * Home and Away, as `decidePresenceFromFix` rules for a single fix.
 */
import {
  decidePresenceFromFix,
  defaultPresenceHysteresisM,
  HOUSE_PRESENCE_STALE_MS,
  type HousePresenceReportState,
  type HousePresenceSetBody,
  type HouseSpot,
  haversineDistanceMeters,
  type PresenceFix,
} from '@whombat/core';

/**
 * A report the box has is renewed once it is this old and the phone has seen its state again since: a phone that
 * stays put still says so well before the box counts it as not known (12 hours).
 */
export const PRESENCE_RENEW_AFTER_MS = 3 * 60 * 60 * 1000;

/** A fix the phone already has is good enough when it is this fresh. */
export const PRESENCE_FIX_MAX_AGE_MS = 2 * 60 * 1000;

/** At most this many houses are watched: two circles each, and iPhone watches 20 at most for one app. */
export const PRESENCE_MAX_HOUSES = 8;

export type PresenceRing = 'inner' | 'outer';

/** What this phone saw: Home or Away, and when (ms since the epoch). */
export interface PresenceSeen {
  state: HousePresenceReportState;
  at: number;
}

/** A house this phone reports Home or Away to: the box it belongs to, its circle, and what was seen and sent. */
export interface PresenceTarget {
  /** `<org>/<device>`: one per Whombat, whichever is open. */
  key: string;
  orgId: string;
  device: string;
  /** The box's pinned identity, to reach it without the app open. */
  peerId: string;
  /** The phone's list of Whombats this one is in (the cloud account, or this phone's own list for a community box). */
  registry: string;
  /** A community box: reached on its direct ways only. */
  community: boolean;
  burrow: string;
  houseId: string;
  spot: Pick<HouseSpot, 'lat' | 'lon' | 'radiusM'>;
  /** The newest Home or Away this phone saw. */
  seen: PresenceSeen | null;
  /** The newest report the box took from this phone. */
  sent: PresenceSeen | null;
  /** What the box was last told about the phone's background location (null before it was told). */
  backgroundTold: boolean | null;
  /**
   * The peer id of this house's presence-only key once the box took it (null before): with it a report reaches the box
   * while the phone is locked.
   */
  reporter: string | null;
}

export function presenceTargetKey(orgId: string, device: string): string {
  return `${orgId}/${device}`;
}

/** The geofence the phone's OS watches for one ring of one house. */
export interface PresenceRegion {
  identifier: string;
  latitude: number;
  longitude: number;
  radius: number;
  notifyOnEnter: boolean;
  notifyOnExit: boolean;
}

const REGION_PREFIX = 'wbp';

export function presenceRegionId(ring: PresenceRing, key: string): string {
  return `${REGION_PREFIX}:${ring}:${key}`;
}

/** The ring and house a region event is about, or null for a region this app didn't set. */
export function parsePresenceRegionId(identifier: string): { ring: PresenceRing; key: string } | null {
  const m = /^wbp:(inner|outer):(.+)$/.exec(identifier);
  if (!m?.[1] || !m[2]) return null;
  return { ring: m[1] as PresenceRing, key: m[2] };
}

/** The outer circle: the house's circle plus the margin the box's rule leaves before Away. */
export function presenceOuterRadiusM(radiusM: number): number {
  return radiusM + defaultPresenceHysteresisM(radiusM);
}

/** Both circles of every house, arrivals on the inner one and departures on the outer one. */
export function presenceRegions(targets: readonly PresenceTarget[]): PresenceRegion[] {
  return targets.slice(0, PRESENCE_MAX_HOUSES).flatMap((t) => [
    {
      identifier: presenceRegionId('inner', t.key),
      latitude: t.spot.lat,
      longitude: t.spot.lon,
      radius: t.spot.radiusM,
      notifyOnEnter: true,
      notifyOnExit: false,
    },
    {
      identifier: presenceRegionId('outer', t.key),
      latitude: t.spot.lat,
      longitude: t.spot.lon,
      radius: presenceOuterRadiusM(t.spot.radiusM),
      notifyOnEnter: false,
      notifyOnExit: true,
    },
  ]);
}

export type PresenceEventKind = 'enter' | 'exit';

/**
 * What one geofence event means for one house. Arriving inside the inner circle is Home and leaving the outer one is
 * Away. The other two (leaving the inner circle, coming inside the outer one) happen in the margin: they say the
 * phone is where it was, and decide nothing before a first state.
 *
 * A fresh fix taken with the event checks it: one that clearly puts the phone on the other side, accuracy and all,
 * wins over a jumpy event (a Wi-Fi position that jumped); a rough one or one in the margin leaves the crossing as the OS
 * saw it.
 */
export function decideFromRegionEvent(input: {
  ring: PresenceRing;
  event: PresenceEventKind;
  spot: PresenceTarget['spot'];
  current: HousePresenceReportState | null;
  fix?: PresenceFix | null;
}): HousePresenceReportState | null {
  const crossed: HousePresenceReportState | null =
    input.ring === 'inner' && input.event === 'enter'
      ? 'home'
      : input.ring === 'outer' && input.event === 'exit'
        ? 'away'
        : null;
  if (crossed) return clearlyNot(crossed, input.spot, input.fix) ?? crossed;
  if (input.fix) {
    const byFix = decideFromFix(input.spot, input.fix, input.current);
    if (byFix) return byFix;
  }
  // In the margin: still where it was.
  if (input.current === 'home' && input.ring === 'outer' && input.event === 'enter') return 'home';
  if (input.current === 'away' && input.ring === 'inner' && input.event === 'exit') return 'away';
  return null;
}

/**
 * The other state when a fix clearly puts the phone on the other side of a crossing, even counting its accuracy;
 * null when it doesn't (no fix, a rough one, one in the margin).
 */
function clearlyNot(
  crossed: HousePresenceReportState,
  spot: PresenceTarget['spot'],
  fix: PresenceFix | null | undefined,
): HousePresenceReportState | null {
  if (!fix || !Number.isFinite(fix.lat) || !Number.isFinite(fix.lon)) return null;
  const accuracyM = typeof fix.accuracyM === 'number' && fix.accuracyM > 0 ? fix.accuracyM : 0;
  if (!Number.isFinite(accuracyM)) return null;
  const distanceM = haversineDistanceMeters(spot, fix);
  if (!Number.isFinite(distanceM)) return null;
  if (crossed === 'away' && distanceM + accuracyM <= spot.radiusM) return 'home';
  if (crossed === 'home' && distanceM - accuracyM >= presenceOuterRadiusM(spot.radiusM)) return 'away';
  return null;
}

/** Home or Away from one fix, with what the phone said before (null when the fix can't tell). */
export function decideFromFix(
  spot: PresenceTarget['spot'],
  fix: PresenceFix,
  current: HousePresenceReportState | null,
): HousePresenceReportState | null {
  const r = decidePresenceFromFix({ spot, fix, current });
  if (r.ignoredReason === 'invalid_fix' || r.ignoredReason === 'low_accuracy') return null;
  return r.state;
}

/** The phone saw a state now: the newest seen, unless an older observation arrived late. */
export function withSeen(
  target: PresenceTarget,
  state: HousePresenceReportState,
  at: number,
): PresenceTarget {
  if (target.seen && target.seen.at > at) return target;
  return { ...target, seen: { state, at } };
}

export type PresencePlanReason = 'first' | 'changed' | 'renewal';

/** The report to send now, or null: once per change, again only when the box's report is getting old. */
export function planPresenceReport(
  target: PresenceTarget,
  now: number,
  opts: { backgroundAllowed?: boolean | null } = {},
): { body: HousePresenceSetBody; reason: PresencePlanReason | 'background' } | null {
  const background =
    typeof opts.backgroundAllowed === 'boolean' && opts.backgroundAllowed !== target.backgroundTold
      ? { backgroundAllowed: opts.backgroundAllowed }
      : {};
  const seen = target.seen;
  const reason = seen ? reportReason(target, seen, now) : null;
  if (seen && reason) {
    return {
      body: { state: seen.state, seenAt: new Date(seen.at).toISOString(), ...background },
      reason,
    };
  }
  return 'backgroundAllowed' in background ? { body: background, reason: 'background' } : null;
}

function reportReason(target: PresenceTarget, seen: PresenceSeen, now: number): PresencePlanReason | null {
  // One the box would count as not known on arrival tells it nothing.
  if (now - seen.at >= HOUSE_PRESENCE_STALE_MS) return null;
  const sent = target.sent;
  if (!sent) return 'first';
  if (seen.at <= sent.at) return null;
  if (seen.state !== sent.state) return 'changed';
  return seen.at - sent.at >= PRESENCE_RENEW_AFTER_MS ? 'renewal' : null;
}

/** Whether the box's report from this phone is old enough that a fresh look is worth a location fix. */
export function presenceRenewalDue(target: PresenceTarget, now: number): boolean {
  if (!target.sent) return true;
  return now - target.sent.at >= PRESENCE_RENEW_AFTER_MS;
}

/** After the box took a report. */
export function withSent(target: PresenceTarget, body: HousePresenceSetBody): PresenceTarget {
  const next = { ...target };
  if (body.state && body.seenAt) {
    const at = Date.parse(body.seenAt);
    if (!target.sent || at >= target.sent.at) next.sent = { state: body.state, at };
  }
  if (typeof body.backgroundAllowed === 'boolean') next.backgroundTold = body.backgroundAllowed;
  return next;
}

/** Distance from a fix to the house's centre in metres; for a test or a log line, never sent anywhere. */
export function presenceDistanceM(spot: PresenceTarget['spot'], fix: PresenceFix): number {
  return haversineDistanceMeters(spot, fix);
}

/** Whether the circle the box sends differs from the one this phone watches (the owner moved it). */
export function presenceSpotChanged(
  a: PresenceTarget['spot'],
  b: Pick<HouseSpot, 'lat' | 'lon' | 'radiusM'> | null,
): boolean {
  if (!b) return true;
  return a.lat !== b.lat || a.lon !== b.lon || a.radiusM !== b.radiusM;
}

/** What the phone lets Whombat do with its location. */
export type PresenceAccess =
  /** Always: Home and Away also while the app is closed. */
  | 'always'
  /** Only while the app is open. */
  | 'while_using'
  /** Not asked yet. */
  | 'ask'
  /** Refused; only Settings can change it now. */
  | 'denied'
  /** Location is switched off for the whole phone. */
  | 'services_off'
  /** Android's approximate location: too rough for the house's circle. */
  | 'approximate'
  /** This build or phone has no location (the demo, a phone without the module). */
  | 'unavailable';

/** The sharing switch and the line under it, as the sheet draws them. */
export type PresenceSwitchView =
  | { kind: 'loading' }
  /** The owner hasn't set where the house is: nothing to compare with. */
  | { kind: 'no_spot'; owner: boolean }
  /** This phone can't tell where it is. */
  | { kind: 'unavailable' }
  | {
      kind: 'switch';
      on: boolean;
      /** Why the switch is off or why its Home or Away may wait, with the way to fix it. */
      problem: 'denied' | 'services_off' | 'approximate' | 'background' | null;
      /** Sharing is on for this person, but from another phone (or this one before a reinstall). */
      elsewhere: boolean;
    };

/** The switch from what the box says and what this phone allows and watches. */
export function presenceSwitchView(input: {
  loading: boolean;
  owner: boolean;
  spot: Pick<HouseSpot, 'lat' | 'lon' | 'radiusM'> | null;
  /** The box's sharing for this person. */
  sharing: boolean;
  /** Whether this phone watches this house. */
  watching: boolean;
  access: PresenceAccess | null;
}): PresenceSwitchView {
  if (input.loading || input.access === null) return { kind: 'loading' };
  if (input.access === 'unavailable') return { kind: 'unavailable' };
  const on = input.sharing && input.watching;
  if (!input.spot) return { kind: 'no_spot', owner: input.owner };
  const problem =
    input.access === 'denied' || input.access === 'services_off' || input.access === 'approximate'
      ? input.access
      : on && input.access !== 'always'
        ? 'background'
        : null;
  return { kind: 'switch', on, problem, elsewhere: input.sharing && !input.watching };
}
