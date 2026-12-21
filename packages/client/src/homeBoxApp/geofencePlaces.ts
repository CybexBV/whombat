/**
 * The phone stores circles and the latest match and, for “almost home”, the trip going on and how long earlier ones
 * took. No fix, names, photos or visit history.
 */
import { SavedPlace } from '@whombat/home-api/v2';
import { z } from 'zod';
import type { GeofenceFix, GeofenceTarget } from './geofence';
import { GeofenceTrip, GeofenceUsual } from './geofenceTrip';

const Circle = SavedPlace.pick({ id: true, latitude: true, longitude: true, radiusM: true });
const Match = z.strictObject({ place: z.union([Circle.shape.id, z.literal('away')]), at: z.int() });
export const GeofencePlaces = z.strictObject({
  person: z.string().min(1),
  joined: z.string().min(1),
  revision: z.int(),
  circles: z.array(Circle).min(1).max(32),
  seen: Match.nullable(),
  sent: Match.nullable(),
  /** The person's own choice to show “almost home”. Without it the phone follows no trip. */
  arrival: z.boolean().optional(),
  trip: GeofenceTrip.optional(),
  usual: GeofenceUsual.optional(),
});
export type GeofencePlaces = z.infer<typeof GeofencePlaces>;
export type GeofencePlan = Omit<GeofencePlaces, 'seen' | 'sent' | 'trip' | 'usual'>;
/** A report the Home box took also says whether the person shows “almost home”, which they may change on another device. */
export type GeofencePlaceSend = (
  box: string,
  places: GeofencePlaces,
  match: NonNullable<GeofencePlaces['seen']>,
  current: () => boolean,
) => Promise<'sent' | 'not_sharing' | 'failed' | { arrival: boolean }>;
/** Minutes until home, or null to take that back. `off`: the person doesn't show it, or this Home box can't. */
export type GeofenceArrivalSend = (
  box: string,
  places: GeofencePlaces,
  minutes: number | null,
  current: () => boolean,
) => Promise<'sent' | 'off' | 'failed'>;

/** Unknown precision cannot establish a visit. Keep the last definite answer through the margin. */
export function matchPlace(
  places: GeofencePlaces,
  fix: GeofenceFix,
  classify: (target: Pick<GeofenceTarget, 'centre' | 'radiusM'>, fix: GeofenceFix) => 'home' | 'away' | null,
): string | null {
  if (
    fix.accuracyM === null ||
    fix.accuracyM < 0 ||
    Math.abs(fix.latitude) > 90 ||
    Math.abs(fix.longitude) > 180
  )
    return null;
  let uncertain = false;
  // Home wins overlaps so a nearby shop cannot set the house to Away while the phone is home.
  for (const circle of places.circles) {
    const state = classify({ centre: circle, radiusM: circle.radiusM }, fix);
    if (state === 'home') return circle.id;
    if (state === null) {
      if (circle.id === 'home' || circle.id === places.seen?.place) return null;
      uncertain = true;
    }
  }
  return uncertain ? null : 'away';
}

export function placeTarget(box: string, plan: GeofencePlan): GeofenceTarget {
  const circles = plan.circles
    .map(({ id, latitude, longitude, radiusM }) => ({ id, latitude, longitude, radiusM }))
    .sort((a, b) => Number(b.id === 'home') - Number(a.id === 'home'));
  const home = circles[0];
  if (home?.id !== 'home') throw new Error('Missing Home circle');
  return {
    box,
    centre: { latitude: home.latitude, longitude: home.longitude },
    radiusM: home.radiusM,
    seen: null,
    sent: null,
    places: GeofencePlaces.parse({ ...plan, circles, seen: null, sent: null }),
  };
}

/** Turning “almost home” off also forgets the trip and the earlier ones. */
export function withArrival(places: GeofencePlaces, arrival: boolean): GeofencePlaces {
  if (arrival) return places.arrival ? places : { ...places, arrival };
  const { arrival: _arrival, trip: _trip, usual: _usual, ...rest } = places;
  return rest;
}

/** A changed or renewed plan keeps the trip and what earlier ones taught, as far as they are still about these circles. */
export function keepTrip(places: GeofencePlaces, was: GeofencePlaces | undefined): GeofencePlaces {
  if (!places.arrival || !was?.arrival || was.person !== places.person || was.joined !== places.joined)
    return places;
  const [home, wasHome] = [places.circles[0], was.circles[0]];
  if (
    home?.latitude !== wasHome?.latitude ||
    home?.longitude !== wasHome?.longitude ||
    home?.radiusM !== wasHome?.radiusM
  )
    return places;
  const ids = new Set(places.circles.map((c) => c.id));
  const usual = Object.fromEntries(Object.entries(was.usual ?? {}).filter(([id]) => ids.has(id)));
  return {
    ...places,
    ...(Object.keys(usual).length > 0 && { usual }),
    // A renewed plan is one the Home box may have forgotten, so the time is said again.
    ...(was.trip && ids.has(was.trip.from) && { trip: { ...was.trip, told: undefined } }),
  };
}

/** The ring a trip is watched by, next to the circles. */
export function tripRegionKey(target: GeofenceTarget): string {
  return `trip:${target.places?.trip?.leftAt}:${target.box}`;
}

/** A crossing wakes the app to check ALL circles, including any that don't fit in the OS. */
export function placeRegionKey(target: GeofenceTarget, id: string): string {
  return `place:${target.places?.revision}:${id}:${target.box}`;
}
