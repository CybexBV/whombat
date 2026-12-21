import { z } from 'zod';
import { Timestamp } from '../common.js';
import { HOME_PEOPLE_MAX, PersonId } from './people.js';

export const HOME_PLACES_MINOR = 49;
/** The minor that brings “almost home”: which place someone left and when they expect to be home. */
export const HOME_ARRIVAL_MINOR = 51;
/** The longest wait a phone may announce. */
export const HOME_ARRIVAL_MAX_MINUTES = 180;
/** How long an expected time still counts once it has passed: it is about, and nearly home is no reason to forget it. */
export const HOME_ARRIVAL_GRACE_MINUTES = 10;
const label = z
  .string()
  .trim()
  .min(1)
  .max(40)
  .regex(/^[^\p{Cc}\p{Bidi_Control}]+$/u);
export const PlaceIcon = z.enum(['home', 'office', 'school', 'gym', 'shop', 'heart', 'pin']);
export type PlaceIcon = z.infer<typeof PlaceIcon>;
export const SavedPlace = z.strictObject({
  id: z.string().regex(/^(home|pl_[a-z0-9]{16})$/),
  name: label,
  icon: PlaceIcon,
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  radiusM: z.int().min(100).max(2000),
});
export type SavedPlace = z.infer<typeof SavedPlace>;
const position = z.union([SavedPlace.shape.id, z.literal('away')]);
export const PlacePreferences = z.strictObject({
  sharing: z.boolean(),
  history: z.boolean(),
  device: z.boolean(),
  /**
   * A choice of its own next to `sharing`: the household also sees the place this person left and, from halfway, about
   * when they'll be home. Starts off. A box answers it from 2.51; leave it out for a box that doesn't.
   */
  arrival: z.boolean().optional(),
});
export type PlacePreferences = z.infer<typeof PlacePreferences>;
export const PresencePlacesInput = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('read') }),
  z.strictObject({
    action: z.literal('save'),
    place: SavedPlace.extend({ id: SavedPlace.shape.id.optional() }),
    revision: z.int(),
  }),
  z.strictObject({ action: z.literal('delete'), id: SavedPlace.shape.id, revision: z.int() }),
  z.strictObject({ action: z.literal('settings'), settings: PlacePreferences }),
  z.strictObject({ action: z.literal('source'), enabled: z.boolean() }),
  z.strictObject({
    action: z.literal('report'),
    place: position,
    at: Timestamp,
    revision: z.int(),
    device: label.optional(),
  }),
  /**
   * From 2.51, only with `settings.arrival` on. The phone passed halfway home from a saved place and expects to be
   * there `minutes` after `at`; null takes that back. It works this out itself and sends nothing about the route.
   */
  z.strictObject({
    action: z.literal('arrival'),
    at: Timestamp,
    revision: z.int(),
    minutes: z.int().min(1).max(HOME_ARRIVAL_MAX_MINUTES).nullable(),
  }),
]);
export type PresencePlacesInput = z.infer<typeof PresencePlacesInput>;
export const PresencePlacesOutput = z.strictObject({
  now: Timestamp,
  revision: z.int(),
  canEdit: z.boolean(),
  places: z.array(SavedPlace).max(32),
  settings: PlacePreferences,
  source: z.enum(['this', 'other', 'none']),
  people: z
    .array(
      z.strictObject({
        person: PersonId,
        photo: z.string().max(40).optional(),
        place: position.optional(),
        since: Timestamp.optional(),
        updated: Timestamp.optional(),
        device: label.optional(),
        /** The saved place they left for `away` within the last hour, or on the trip `expected` is about. */
        left: SavedPlace.shape.id.optional(),
        /** An estimate by their phone from halfway. It never makes anyone home, and goes ten minutes after it has passed. */
        expected: Timestamp.optional(),
      }),
    )
    .max(HOME_PEOPLE_MAX),
  visits: z
    .array(z.strictObject({ place: position, since: Timestamp, until: Timestamp.nullable() }))
    .max(168),
});
export type PresencePlacesOutput = z.infer<typeof PresencePlacesOutput>;

/** An older app's strict schema refuses what 2.51 added. */
export function withoutArrival(output: PresencePlacesOutput): PresencePlacesOutput {
  const { arrival: _arrival, ...settings } = output.settings;
  return {
    ...output,
    settings,
    people: output.people.map(({ left: _left, expected: _expected, ...row }) => row),
  };
}
const jpeg = z
  .string()
  .max(48000)
  .regex(/^\/9j\/[A-Za-z0-9+/]+={0,2}$/);
export const PresencePhotoInput = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('read'), person: PersonId }),
  z.strictObject({ action: z.literal('set'), jpeg: jpeg.nullable() }),
]);
export const PresencePhotoOutput = z.strictObject({ jpeg: jpeg.nullable() });
