/** The phone stores circles and at most the latest match. No fix, names, photos or visit history. */
import { SavedPlace } from '@whombat/home-api/v2';
import { z } from 'zod';
import type { GeofenceFix, GeofenceTarget } from './geofence';

const Circle = SavedPlace.pick({ id: true, latitude: true, longitude: true, radiusM: true });
const Match = z.strictObject({ place: z.union([Circle.shape.id, z.literal('away')]), at: z.int() });
export const GeofencePlaces = z.strictObject({
  person: z.string().min(1),
  joined: z.string().min(1),
  revision: z.int(),
  circles: z.array(Circle).min(1).max(32),
  seen: Match.nullable(),
  sent: Match.nullable(),
});
export type GeofencePlaces = z.infer<typeof GeofencePlaces>;
export type GeofencePlan = Omit<GeofencePlaces, 'seen' | 'sent'>;
export type GeofencePlaceSend = (
  box: string,
  places: GeofencePlaces,
  match: NonNullable<GeofencePlaces['seen']>,
  current: () => boolean,
) => Promise<'sent' | 'not_sharing' | 'failed'>;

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

/** A crossing wakes the app to check ALL circles, including any that don't fit in the OS. */
export function placeRegionKey(target: GeofenceTarget, id: string): string {
  return `place:${target.places?.revision}:${id}:${target.box}`;
}
