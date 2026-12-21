/**
 * “Almost home”, worked out on the phone: when someone leaves a saved place, the phone also watches a ring halfway to
 * home. Crossing it gives the time the first half took, and from that about when they'll be home. The phone keeps how
 * far from home the trip began and the times, never where it was, and the Home box hears only a number of minutes.
 */
import { HOME_ARRIVAL_MAX_MINUTES } from '@whombat/home-api/v2';
import { z } from 'zod';

const MINUTE = 60_000;

export const GeofenceTrip = z.strictObject({
  /** The saved place it began at. */
  from: z.string().min(1).max(64),
  leftAt: z.int(),
  /** Metres from home when it began; says nothing about the direction. */
  distanceM: z.int().positive(),
  /** When it passed halfway. */
  halfAt: z.int().optional(),
  /** When this phone expects to be home. Missing when it can't say. */
  expected: z.int().optional(),
  /** The Home box took `expected`. */
  told: z.boolean().optional(),
  /** They turned away after halfway: the Home box still has to hear that the time is off. */
  off: z.boolean().optional(),
});
export type GeofenceTrip = z.infer<typeof GeofenceTrip>;

/** How long the second half took on earlier trips (ms), newest last, by the place they began at. */
export const GeofenceUsual = z.record(z.string(), z.array(z.int().positive()).max(5));
export type GeofenceUsual = z.infer<typeof GeofenceUsual>;

/** Shorter than this and they're home before anybody looks; longer, and halfway is no longer “almost”. */
export const TRIP_DISTANCE_M = { min: 1_500, max: 100_000 } as const;
const TRIP_MAX_MS = HOME_ARRIVAL_MAX_MINUTES * MINUTE;
/** Earlier trips count from this many on; before that, the first half of this one says how fast they go. */
const USUAL_MIN = 3;
/** Nobody covers the rest faster than this, in a straight line. */
const FASTEST_M_PER_S = 36;
/** Slower than walking, or on a longer trip slower than a bus with a wait: they stopped somewhere on the way. */
const slowest = (distanceM: number) => (distanceM > 4_000 ? 2 : 0.9);

interface Home {
  latitude: number;
  longitude: number;
  radiusM: number;
}

/** Halfway between the edge of home and where the trip began. */
export function tripHalfwayM(trip: GeofenceTrip, home: Pick<Home, 'radiusM'>): number {
  return Math.round(home.radiusM + (trip.distanceM - home.radiusM) / 2);
}
/** Past halfway, going back out beyond this is turning away. */
export function tripAwayM(trip: GeofenceTrip, home: Pick<Home, 'radiusM'>): number {
  return Math.round(tripHalfwayM(trip, home) * 1.15 + 100);
}

/** The ring to watch now; null when nothing more is to learn from one. */
export function tripRing(
  trip: GeofenceTrip | undefined,
  home: Pick<Home, 'radiusM'>,
): { ring: 'inner' | 'outer'; radiusM: number } | null {
  if (!trip || trip.off) return null;
  if (trip.halfAt === undefined) return { ring: 'inner', radiusM: tripHalfwayM(trip, home) };
  return trip.expected === undefined ? null : { ring: 'outer', radiusM: tripAwayM(trip, home) };
}

function expectedAt(
  trip: GeofenceTrip,
  home: Pick<Home, 'radiusM'>,
  distanceM: number,
  usual: readonly number[],
  now: number,
): number | undefined {
  const first = now - trip.leftAt;
  const covered = trip.distanceM - distanceM;
  const rest = Math.max(0, distanceM - home.radiusM);
  if (first <= 0 || covered <= 0) return;
  const guess = (first * rest) / covered;
  const known = usual.length >= USUAL_MIN ? [...usual].sort((a, b) => a - b)[usual.length >> 1] : undefined;
  let left: number;
  if (known === undefined) {
    if (covered / (first / 1000) < slowest(trip.distanceM)) return;
    left = guess;
  } else {
    // Much faster than usual means another way of travelling; much slower only means a stop on the way.
    left = guess < known / 2 ? guess : known;
  }
  left = Math.max(left, MINUTE, (rest / FASTEST_M_PER_S) * 1000);
  return left > TRIP_MAX_MS ? undefined : Math.round(now + left);
}

export interface TripState {
  trip?: GeofenceTrip;
  usual?: GeofenceUsual;
}

/**
 * The trip after one position. `before` and `place` are the matches before and after it (null: none yet, or this
 * position couldn't tell), `distanceM` how far from home it is, `accuracyM` how sure.
 */
export function tripAfter(
  state: TripState,
  see: {
    before: string | null;
    place: string | null;
    distanceM: number;
    accuracyM: number;
    home: Pick<Home, 'radiusM'>;
    now: number;
  },
): TripState {
  const { before, place, distanceM, accuracyM, home, now } = see;
  const { trip, usual } = state;
  const none: TripState = usual ? { usual } : {};
  if (place === 'home') {
    const took = trip?.halfAt === undefined ? 0 : now - trip.halfAt;
    if (!trip || trip.off || took <= 0 || took > TRIP_MAX_MS) return none;
    return { usual: { ...usual, [trip.from]: [...(usual?.[trip.from] ?? []), took].slice(-5) } };
  }
  if (place !== null && place !== 'away') return none;
  if (place === 'away' && before !== null && before !== 'away') {
    if (before === 'home' || distanceM < TRIP_DISTANCE_M.min || distanceM > TRIP_DISTANCE_M.max) return none;
    return { ...none, trip: { from: before, leftAt: now, distanceM: Math.round(distanceM) } };
  }
  if (!trip) return none;
  if (now - trip.leftAt > TRIP_MAX_MS) return none;
  if (trip.off) return state;
  // On a train a position can be a kilometre off. That is good enough for a ring of ten, not for one of two.
  const half = tripHalfwayM(trip, home);
  if (accuracyM > Math.max(200, half / 4)) return state;
  if (trip.halfAt === undefined) {
    if (distanceM - accuracyM <= half * 1.05) {
      const expected = expectedAt(trip, home, distanceM, usual?.[trip.from] ?? [], now);
      return { ...none, trip: { ...trip, halfAt: now, ...(expected !== undefined && { expected }) } };
    }
    return distanceM - accuracyM > trip.distanceM * 1.5 + 500 ? none : state;
  }
  if (distanceM - accuracyM >= tripAwayM(trip, home) - 50) {
    // Nothing to take back when the Home box never heard a time.
    if (!trip.told || trip.expected === undefined || trip.expected <= now) return none;
    return { ...none, trip: { ...trip, off: true } };
  }
  return state;
}

/** What the Home box should hear now: minutes until home, null to take that back, or nothing. */
export function tripDue(trip: GeofenceTrip | undefined, now: number): { minutes: number | null } | null {
  if (trip?.expected === undefined || trip.expected <= now) return null;
  if (trip.off) return { minutes: null };
  if (trip.told) return null;
  return { minutes: Math.min(HOME_ARRIVAL_MAX_MINUTES, Math.ceil((trip.expected - now) / MINUTE)) };
}

/** The trip once the Home box took what `tripDue` said. */
export function tripTold(trip: GeofenceTrip): GeofenceTrip | undefined {
  return trip.off ? undefined : { ...trip, told: true };
}
