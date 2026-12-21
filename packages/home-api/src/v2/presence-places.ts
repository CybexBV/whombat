import { z } from 'zod';
import { Timestamp } from '../common.js';
import { HOME_PEOPLE_MAX, PersonId } from './people.js';

export const HOME_PLACES_MINOR = 49;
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
      }),
    )
    .max(HOME_PEOPLE_MAX),
  visits: z
    .array(z.strictObject({ place: position, since: Timestamp, until: Timestamp.nullable() }))
    .max(168),
});
export type PresencePlacesOutput = z.infer<typeof PresencePlacesOutput>;
const jpeg = z
  .string()
  .max(48000)
  .regex(/^\/9j\/[A-Za-z0-9+/]+={0,2}$/);
export const PresencePhotoInput = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('read'), person: PersonId }),
  z.strictObject({ action: z.literal('set'), jpeg: jpeg.nullable() }),
]);
export const PresencePhotoOutput = z.strictObject({ jpeg: jpeg.nullable() });
