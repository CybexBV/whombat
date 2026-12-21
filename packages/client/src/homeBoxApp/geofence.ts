/**
 * Home or away from the phone's location for a Whombat Home (Home API 2.8 `presence.report`), the part without the
 * phone: which homes this phone watches, the two circles it asks the phone's geofencing to watch around each, what a
 * crossing or a fix means, and when a report goes to the Home box. Named places send only a match through their own opt-in.
 * The phone's coordinates stay here (docs/decisions/home.md).
 *
 * Each home gets two circles: arriving inside the inner one (the circle the person picked) is home, leaving the outer
 * one (that circle plus a margin) is away. Walking along the edge, or a jumpy position near it, never flips home and
 * away: a crossing in the margin decides nothing, and a crossing undone before it was sent sends nothing.
 */
import type { PresenceReport, PresenceReportInput } from '@whombat/home-api/v2';

import {
  type GeofenceArrivalSend,
  type GeofencePlaceSend,
  GeofencePlaces,
  type GeofencePlan,
  keepTrip,
  matchPlace,
  placeRegionKey,
  placeTarget,
  tripRegionKey,
  withArrival,
} from './geofencePlaces';
import { tripAfter, tripDue, tripRing, tripTold } from './geofenceTrip';

export type {
  GeofenceArrivalSend,
  GeofencePlaceSend,
  GeofencePlaces,
  GeofencePlan,
} from './geofencePlaces';

/** The circle around the home: about 150 m, from 100 m (the phones' own geofencing is rougher below it) to 1 km. */
export const GEOFENCE_RADIUS_M = { min: 100, default: 150, max: 1_000 } as const;
/** The radii the screens offer. */
export const GEOFENCE_RADIUS_STEPS_M = [100, 150, 250, 500, 1_000] as const;
/**
 * At most this many homes are watched: two circles each, and an iPhone watches at most 20 regions for one app (Android
 * 100), which leaves room for others.
 */
export const GEOFENCE_HOMES_MAX = 8;
/**
 * A report the Home box has is sent again once it is this old, the next time the phone gets the chance: a phone that
 * stays put still says so before the Home box counts it as not known.
 */
export const GEOFENCE_RENEW_AFTER_MS = 3 * 60 * 60 * 1000;
/** How long a position answers for the crossings a phone repeats right after it. */
export const GEOFENCE_REPEAT_MS = 15_000;
/** A fix rougher than this tells nothing about a circle this small. */
export const GEOFENCE_FIX_ACCURACY_MAX_M = 200;

export type GeofenceRing = 'inner' | 'outer';
export type GeofenceCrossing = 'enter' | 'exit';

export interface GeofenceCentre {
  latitude: number;
  longitude: number;
}

/** What this phone saw: home or away, and when (ms since the epoch). */
export interface GeofenceSeen {
  state: PresenceReport;
  at: number;
}

/** A Home box this phone tells home or away: the home's circle and what was seen and sent. Never where the phone was. */
export interface GeofenceTarget {
  box: string;
  places?: GeofencePlaces;
  centre: GeofenceCentre;
  radiusM: number;
  /** The newest home or away this phone saw. */
  seen: GeofenceSeen | null;
  /** The newest report the Home box took from this phone. */
  sent: GeofenceSeen | null;
}

/** One circle the phone's own geofencing watches. */
export interface GeofenceRegion {
  identifier: string;
  latitude: number;
  longitude: number;
  radius: number;
  notifyOnEnter: boolean;
  notifyOnExit: boolean;
}

/** A position the phone took itself (never sent anywhere). */
export interface GeofenceFix {
  latitude: number;
  longitude: number;
  accuracyM: number | null;
}

/** The radius as a person may choose it: a whole number of metres within the bounds; the default for anything odd. */
export function geofenceRadius(metres: unknown): number {
  if (typeof metres !== 'number' || !Number.isFinite(metres)) return GEOFENCE_RADIUS_M.default;
  return Math.round(Math.min(GEOFENCE_RADIUS_M.max, Math.max(GEOFENCE_RADIUS_M.min, metres)));
}

/** The outer circle: the margin is half the circle, at least 50 m, so the edge never flips home and away. */
export function geofenceOuterRadiusM(radiusM: number): number {
  return Math.round(radiusM + Math.max(50, radiusM / 2));
}

const REGION = /^whombat\.home\.(inner|outer)\.(.+)$/;

export function geofenceRegionId(ring: GeofenceRing, box: string): string {
  return `whombat.home.${ring}.${box}`;
}

/** The ring and Home box a region event is about; null for a region this app didn't set. */
export function parseGeofenceRegionId(identifier: string): { ring: GeofenceRing; box: string } | null {
  const m = REGION.exec(identifier);
  if (!m?.[1] || !m[2]) return null;
  return { ring: m[1] as GeofenceRing, box: m[2] };
}

// Reserve two regions for each Home, then one for a trip going on, before adding named places in rounds across homes.
export function geofenceRegions(targets: readonly GeofenceTarget[], limit = 20): GeofenceRegion[] {
  const regions: GeofenceRegion[] = [];
  const homes = targets.slice(0, GEOFENCE_HOMES_MAX);
  for (let i = 0; i < 32; i++) {
    const before = regions.length;
    if (i === 1) {
      for (const t of homes) {
        const home = t.places?.circles[0];
        const ring = home && tripRing(t.places?.trip, home);
        if (!ring) continue;
        if (regions.length + 1 > limit) return regions;
        regions.push({
          identifier: geofenceRegionId(ring.ring, tripRegionKey(t)),
          latitude: home.latitude,
          longitude: home.longitude,
          radius: ring.radiusM,
          notifyOnEnter: ring.ring === 'inner',
          notifyOnExit: ring.ring === 'outer',
        });
      }
    }
    for (const t of homes) {
      if (regions.length + 2 > limit) return regions;
      const place = t.places?.circles[i];
      if (!place && i > 0) continue;
      const key = place ? placeRegionKey(t, place.id) : t.box;
      const { latitude, longitude } = place ?? t.centre;
      const radius = place?.radiusM ?? t.radiusM;
      for (const ring of ['inner', 'outer'] as const) {
        const inner = ring === 'inner';
        regions.push({
          identifier: geofenceRegionId(ring, key),
          latitude,
          longitude,
          radius: inner ? radius : geofenceOuterRadiusM(radius),
          notifyOnEnter: inner,
          notifyOnExit: !inner,
        });
      }
    }
    if (before === regions.length) break;
  }
  return regions;
}

/**
 * What one crossing means: entering the inner circle is home, leaving the outer one is away. The other two happen in
 * the margin and decide nothing: the phone is where it was.
 */
export function geofenceCrossing(ring: GeofenceRing, crossing: GeofenceCrossing): PresenceReport | null {
  if (ring === 'inner' && crossing === 'enter') return 'home';
  if (ring === 'outer' && crossing === 'exit') return 'away';
  return null;
}

/** Metres between two spots on the earth (haversine). */
export function geofenceDistanceM(a: GeofenceCentre, b: GeofenceCentre): number {
  const rad = Math.PI / 180;
  const dLat = (b.latitude - a.latitude) * rad;
  const dLon = (b.longitude - a.longitude) * rad;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.latitude * rad) * Math.cos(b.latitude * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * Home or away from one fix: home when the fix, accuracy and all, is inside the circle; away when it is clearly outside
 * the outer one; null when it is in the margin or too rough to tell.
 */
export function geofenceFromFix(
  target: Pick<GeofenceTarget, 'centre' | 'radiusM'>,
  fix: GeofenceFix,
): PresenceReport | null {
  if (!Number.isFinite(fix.latitude) || !Number.isFinite(fix.longitude)) return null;
  const accuracy = fix.accuracyM ?? 0;
  if (!Number.isFinite(accuracy) || accuracy > GEOFENCE_FIX_ACCURACY_MAX_M) return null;
  const d = geofenceDistanceM(target.centre, fix);
  if (d + Math.max(0, accuracy) <= target.radiusM) return 'home';
  if (d - Math.max(0, accuracy) >= geofenceOuterRadiusM(target.radiusM)) return 'away';
  return null;
}

/**
 * A position too rough to say home by itself (indoors, or still at the edge) that agrees with it: enough together with
 * the phone's own geofencing saying they came in, where nothing after it would report them home.
 */
export function geofenceMayBeHome(
  target: Pick<GeofenceTarget, 'centre' | 'radiusM'>,
  fix: GeofenceFix,
): boolean {
  if (fix.accuracyM === null || !(fix.accuracyM >= 0) || fix.accuracyM > GEOFENCE_FIX_ACCURACY_MAX_M)
    return false;
  const d = geofenceDistanceM(target.centre, fix);
  return d - fix.accuracyM <= target.radiusM && d <= geofenceOuterRadiusM(target.radiusM);
}

/**
 * The phone saw a state at `at`: the newest one counts. Seeing the same state again keeps when it was first seen, and
 * an older sighting that arrives late changes nothing.
 */
export function geofenceSee(target: GeofenceTarget, state: PresenceReport, at: number): GeofenceTarget {
  if (target.seen && target.seen.at > at) return target;
  if (target.seen?.state === state) return target;
  return { ...target, seen: { state, at } };
}

/**
 * The report to send now, or null: once for each change the Home box hasn't heard, and again when the one it has is
 * getting old. A crossing undone before it went out (away, then home again while the report waited) sends nothing.
 */
export function geofenceDue(target: GeofenceTarget, now: number): PresenceReportInput | null {
  const seen = target.seen;
  if (!seen) return null;
  const sent = target.sent;
  if (sent?.state === seen.state && now - sent.at < GEOFENCE_RENEW_AFTER_MS) return null;
  // Only these two keys: the Home box refuses anything more, and nothing more should leave the phone.
  return { at: seen.state, via: 'geofence' };
}

/* The engine ------------------------------------------------------------------------------------------------------- */

/** Where the phone keeps its homes (a small file: the background task reads it on a locked phone). */
export interface GeofenceStore {
  read(): Promise<GeofenceTarget[]>;
  write(targets: GeofenceTarget[]): Promise<void>;
}

/** The phone's own geofencing and, when asked, one position that never leaves it. */
export interface GeofenceOs {
  /** Watches exactly these circles (none: stops watching). */
  regionLimit?: number;
  watch(regions: GeofenceRegion[]): Promise<void>;
  fix?(): Promise<GeofenceFix | null>;
}

/**
 * Sends one report in the person's own session with the Home box: `sent` when it took it, `not_sharing` when the person
 * doesn't share there any more (the phone stops watching that home), `failed` when it couldn't be reached (tried again
 * at the next chance).
 */
export type GeofenceSend = (
  box: string,
  report: PresenceReportInput,
) => Promise<'sent' | 'not_sharing' | 'failed'>;

export interface GeofenceEngine {
  targets(): Promise<GeofenceTarget[]>;
  /** Starts (or moves) watching a home; looks once where the phone is, so the first report needn't wait for a crossing. */
  start(box: string, centre: GeofenceCentre, radiusM?: number): Promise<GeofenceTarget>;
  /** Replaces any home-only target. Only called following a successful source selection. */
  startPlaces(box: string, plan: GeofencePlan): Promise<void>;
  /** Number of places checked only on a fix because the phone has no more background slots. */
  overflow(box: string): Promise<number>;
  /** Stops watching a home; nothing more goes to it. */
  stop(box: string): Promise<void>;
  /** A crossing the phone's geofencing reported. */
  crossing(identifier: string, crossing: GeofenceCrossing): Promise<void>;
  /** Sends what waits (all homes, or one). */
  flush(box?: string): Promise<void>;
  /** Watches the stored homes again (the app started, after an update or a restart). */
  rearm(): Promise<void>;
}

/** Thrown when adding a home would exceed the platform geofence cap (`GEOFENCE_HOMES_MAX`). */
export class GeofenceLimitError extends Error {
  readonly code = 'geofence_limit' as const;
  readonly max: number;
  constructor(max: number = GEOFENCE_HOMES_MAX) {
    super(`At most ${max} homes can be watched at once.`);
    this.name = 'GeofenceLimitError';
    this.max = max;
  }
}

/** The engine over a store, the phone and a sender. One at a time: each step reads, changes and writes the list whole. */
export function createGeofenceEngine(deps: {
  store: GeofenceStore;
  os: GeofenceOs;
  send: GeofenceSend;
  sendPlace?: GeofencePlaceSend;
  sendArrival?: GeofenceArrivalSend;
  now?: () => number;
}): GeofenceEngine {
  const now = deps.now ?? (() => Date.now());
  let chain: Promise<unknown> = Promise.resolve();
  const serial = <T>(work: () => Promise<T>): Promise<T> => {
    const next = chain.then(work, work);
    chain = next.catch(() => {});
    return next;
  };

  const regions = (targets: GeofenceTarget[]) => geofenceRegions(targets, deps.os.regionLimit);
  const stopped = new Set<string>();
  /** A trip that began, passed halfway or ended changes its ring. If that fails, the time is just missing. */
  const rewatch = async (was: GeofenceTarget[], next: GeofenceTarget[]) => {
    const ids = (list: GeofenceTarget[]) => JSON.stringify(regions(list).map((r) => r.identifier));
    if (ids(next) !== ids(was)) await deps.os.watch(regions(next)).catch(() => {});
  };
  /** What the last position said for each home, to answer the crossings a phone repeats for every circle it is given. */
  const looked = new Map<string, { place: string; at: number }>();
  /** `arrived`: the phone's own geofencing just said they entered the circle around home. */
  const check = async (targets: GeofenceTarget[], only?: string, arrived = false) => {
    const selected = (t: GeofenceTarget) => t.places && !stopped.has(t.box) && (!only || t.box === only);
    if (!targets.some(selected)) return targets;
    const fix = await deps.os.fix?.().catch(() => null);
    if (!fix) return targets;
    const at = now();
    const next = targets.map((t) => {
      if (!selected(t) || !t.places) return t;
      const place =
        matchPlace(t.places, fix, geofenceFromFix) ?? (arrived && geofenceMayBeHome(t, fix) ? 'home' : null);
      const places = follow(t.places, place, fix, at);
      if (place) looked.set(t.box, { place, at });
      else looked.delete(t.box);
      if (place) return { ...t, places: { ...places, seen: { place, at } } };
      return places === t.places ? t : { ...t, places };
    });
    await deps.store.write(next);
    await rewatch(targets, next);
    return next;
  };
  const follow = (places: GeofencePlaces, place: string | null, fix: GeofenceFix, at: number) => {
    const home = places.circles[0];
    if (!places.arrival || !home || fix.accuracyM === null || !(fix.accuracyM >= 0)) return places;
    const { trip, usual, ...rest } = places;
    const after = tripAfter(
      { ...(trip && { trip }), ...(usual && { usual }) },
      {
        before: places.seen?.place ?? null,
        place,
        distanceM: geofenceDistanceM(home, fix),
        accuracyM: fix.accuracyM,
        home,
        now: at,
      },
    );
    return after.trip === trip && after.usual === usual ? places : { ...rest, ...after };
  };
  /**
   * Given new circles, a phone reports a crossing for each one, and would take a position every time. One that only
   * repeats what a position just said needs none.
   */
  const repeats = (box: string, id: string, state: PresenceReport, heard: number) => {
    const last = looked.get(box);
    if (!last || heard - last.at > GEOFENCE_REPEAT_MS) return false;
    return state === 'home' ? last.place === id : last.place !== id;
  };

  const flushPlaces = async (
    box: string,
    given: GeofencePlaces,
  ): Promise<{ places: GeofencePlaces; gone?: boolean }> => {
    let places = given;
    const current = () => !stopped.has(box);
    const { seen, sent } = places;
    if (!seen || !deps.sendPlace || now() - seen.at > 300_000 || seen.at > now() + 60_000) return { places };
    if (sent?.place !== seen.place || now() - sent.at >= GEOFENCE_RENEW_AFTER_MS) {
      const result = await deps.sendPlace(box, places, seen, current).catch(() => 'failed' as const);
      if (result === 'not_sharing') return { places, gone: true };
      if (result === 'failed') return { places };
      places = { ...places, sent: seen };
      if (typeof result === 'object') places = withArrival(places, result.arrival);
    }
    // Only after the Home box knows they left: the time belongs to that trip.
    const due = seen.place === 'away' && places.trip ? tripDue(places.trip, now()) : null;
    if (!due || !places.trip || !deps.sendArrival || !current()) return { places };
    const result = await deps.sendArrival(box, places, due.minutes, current).catch(() => 'failed' as const);
    if (result === 'off') return { places: withArrival(places, false) };
    if (result === 'failed') return { places };
    const { trip, ...rest } = places;
    const told = tripTold(trip);
    return { places: told ? { ...rest, trip: told } : rest };
  };

  const flushIn = async (targets: GeofenceTarget[], only?: string): Promise<GeofenceTarget[]> => {
    let out = targets;
    for (const t of targets) {
      if (only !== undefined && t.box !== only) continue;
      if (stopped.has(t.box)) continue;
      if (t.places) {
        const { places, gone } = await flushPlaces(t.box, t.places);
        if (gone) out = out.filter((x) => x !== t);
        else if (places !== t.places) out = out.map((x) => (x === t ? { ...x, places } : x));
        continue;
      }
      const due = geofenceDue(t, now());
      if (!due) continue;
      const result = await deps.send(t.box, due).catch(() => 'failed' as const);
      if (result === 'sent')
        out = out.map((x) => (x.box === t.box ? { ...x, sent: { state: due.at, at: now() } } : x));
      else if (result === 'not_sharing') out = out.filter((x) => x.box !== t.box);
    }
    await rewatch(targets, out);
    return out;
  };

  return {
    targets: () => deps.store.read(),
    overflow: async (box) => {
      // A trip borrows a circle for as long as it lasts; that is nothing to warn about.
      const targets = (await deps.store.read()).map((t) =>
        t.places?.trip ? { ...t, places: { ...t.places, trip: undefined } } : t,
      );
      const t = targets.find((t) => t.box === box);
      const watched = new Set(regions(targets).map((r) => r.identifier));
      return (
        t?.places?.circles.filter((c) => !watched.has(geofenceRegionId('inner', placeRegionKey(t, c.id))))
          .length ?? 0
      );
    },
    startPlaces: (box, plan) =>
      serial(async () => {
        const targets = await deps.store.read();
        const was = targets.find((t) => t.box === box);
        const fresh = placeTarget(box, plan);
        const target = fresh.places ? { ...fresh, places: keepTrip(fresh.places, was?.places) } : fresh;
        looked.delete(box);
        const next = was ? targets.map((t) => (t === was ? target : t)) : [...targets, target];
        if (next.length > GEOFENCE_HOMES_MAX) throw new GeofenceLimitError();
        await deps.os.watch(regions(next));
        await deps.store.write(next);
        await deps.store.write(await flushIn(await check(next, box), box));
      }),
    start: (box, centre, radiusM) =>
      serial(async () => {
        const targets = await deps.store.read();
        const was = targets.find((t) => t.box === box);
        if (!was && targets.length >= GEOFENCE_HOMES_MAX) throw new GeofenceLimitError(GEOFENCE_HOMES_MAX);
        const moved =
          !was ||
          was.centre.latitude !== centre.latitude ||
          was.centre.longitude !== centre.longitude ||
          (radiusM !== undefined && geofenceRadius(radiusM) !== was.radiusM);
        let target: GeofenceTarget = {
          box,
          centre,
          radiusM: geofenceRadius(radiusM ?? was?.radiusM),
          seen: moved ? null : (was?.seen ?? null),
          sent: was?.sent ?? null,
        };
        if (moved && deps.os.fix) {
          const fix = await deps.os.fix().catch(() => null);
          const state = fix ? geofenceFromFix(target, fix) : null;
          if (state) target = geofenceSee(target, state, now());
        }
        let next = was ? targets.map((t) => (t.box === box ? target : t)) : [...targets, target];
        await deps.os.watch(regions(next));
        next = await flushIn(next, box);
        await deps.store.write(next);
        return next.find((t) => t.box === box) ?? target;
      }),
    stop: (box) => {
      stopped.add(box);
      return serial(async () => {
        const next = (await deps.store.read()).filter((t) => t.box !== box);
        await deps.store.write(next);
        await deps.os.watch(regions(next));
      }).finally(() => {
        stopped.delete(box);
      });
    },
    crossing: (identifier, crossing) => {
      const heard = now();
      return serial(async () => {
        const region = parseGeofenceRegionId(identifier);
        if (!region) return;
        const state = geofenceCrossing(region.ring, crossing);
        if (!state) return;
        const targets = await deps.store.read();
        const circle = (t: GeofenceTarget) =>
          t.places?.circles.find((c) => placeRegionKey(t, c.id) === region.box);
        const owner = targets.find((t) => circle(t) || (t.places?.trip && tripRegionKey(t) === region.box));
        if (owner) {
          const id = circle(owner)?.id;
          if (id && repeats(owner.box, id, state, heard)) return;
          await deps.store.write(
            await flushIn(await check(targets, owner.box, id === 'home' && state === 'home'), owner.box),
          );
          return;
        }
        if (!targets.some((t) => !t.places && t.box === region.box)) return;
        let next = targets.map((t) => (t.box === region.box ? geofenceSee(t, state, now()) : t));
        // Saved before sending, so a send the phone cuts short still goes out at the next chance.
        await deps.store.write(next);
        next = await flushIn(next, region.box);
        await deps.store.write(next);
      });
    },
    flush: (box) =>
      serial(async () => {
        const targets = await deps.store.read();
        const next = await flushIn(await check(targets, box), box);
        if (next !== targets) await deps.store.write(next);
      }),
    rearm: () =>
      serial(async () => {
        await deps.os.watch(regions(await deps.store.read()));
      }),
  };
}

/** The saved list, as the store writes it. */
export function writeGeofenceTargets(targets: readonly GeofenceTarget[]): string {
  return JSON.stringify({ v: 1, targets });
}

function isSeen(v: unknown): v is GeofenceSeen {
  const s = v as GeofenceSeen | null;
  return !!s && (s.state === 'home' || s.state === 'away') && Number.isFinite(s.at);
}

/** The saved list; anything it can't read counts as no homes (the person turns it on again). */
export function readGeofenceTargets(text: string | null): GeofenceTarget[] {
  if (!text) return [];
  try {
    const saved = JSON.parse(text) as { v?: unknown; targets?: unknown };
    if (saved.v !== 1 || !Array.isArray(saved.targets)) return [];
    return saved.targets.flatMap((raw): GeofenceTarget[] => {
      const t = raw as GeofenceTarget | null;
      if (
        !t ||
        typeof t.box !== 'string' ||
        !t.centre ||
        !Number.isFinite(t.centre.latitude) ||
        !Number.isFinite(t.centre.longitude) ||
        !Number.isFinite(t.radiusM)
      )
        return [];
      if (t.places !== undefined) {
        const parsed = GeofencePlaces.safeParse(t.places);
        if (!parsed.success) return [];
        return [{ ...t, seen: null, sent: null, places: parsed.data }];
      }
      return [
        {
          box: t.box,
          centre: { latitude: t.centre.latitude, longitude: t.centre.longitude },
          radiusM: geofenceRadius(t.radiusM),
          seen: isSeen(t.seen) ? t.seen : null,
          sent: isSeen(t.sent) ? t.sent : null,
        },
      ];
    });
  } catch {
    return [];
  }
}
