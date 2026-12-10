/**
 * Per-person favourites on a Home box (2.8; docs/decisions/home.md): an ordered list of up to 24 device values
 * and scenes, kept per person for a quick screen and phone widgets.
 *
 * A person saves compact references (`FavouriteRef`: `{kind: 'value', value}` or `{kind: 'scene', scene}`, each at
 * most once) via `favourites.set`; the Home box checks every value and scene exists (`not_found`) and returns the
 * resolved rows (`FavouriteRow`) with names, rooms, current readings and control ranges so a quick screen or phone
 * widget renders in a single call. Changes emit `changed` with `favourites` to that person's own sessions.
 */
import { z } from 'zod';
import { DeviceId, DeviceKind, Name, Reading, RoomId, SceneId, ValueId } from '../common.js';
import { ValueRange, ValueWord } from '../control.js';

/** The minor of major 2 that brings per-person favourites. */
export const HOME_FAVOURITES_MINOR = 8;

/** The most favourites one person may keep. */
export const HOME_FAVOURITES_MAX = 24;

/** One favourite as saved by the person: a device's value or a scene. */
export const FavouriteRef = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('value'), value: ValueId }),
  z.strictObject({ kind: z.literal('scene'), scene: SceneId }),
]);
export type FavouriteRef = z.infer<typeof FavouriteRef>;

/** Canonical uniqueness key for a favourite reference. */
export function favouriteRefKey(item: FavouriteRef): string {
  return item.kind === 'value' ? `value:${item.value}` : `scene:${item.scene}`;
}

/** An ordered list of up to 24 distinct favourite references. */
export const FavouriteRefList = z
  .array(FavouriteRef)
  .max(HOME_FAVOURITES_MAX)
  .refine((items) => new Set(items.map(favouriteRefKey)).size === items.length, 'each favourite once');
export type FavouriteRefList = z.infer<typeof FavouriteRefList>;

/** A resolved favourite ready for a quick screen or phone widget. */
export const FavouriteRow = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('value'),
    value: ValueId,
    device: DeviceId,
    deviceName: Name,
    name: Name,
    deviceKind: DeviceKind,
    room: RoomId.nullable(),
    roomName: Name.nullable(),
    reading: Reading.nullable(),
    /** How to control this value (`control`'s `control` word and range); null when read-only. */
    control: z.object({ word: ValueWord, range: ValueRange }).nullable(),
  }),
  z.object({
    kind: z.literal('scene'),
    scene: SceneId,
    name: Name,
    room: RoomId.nullable(),
    roomName: Name.nullable(),
  }),
]);
export type FavouriteRow = z.infer<typeof FavouriteRow>;

export const HomeFavouritesNothing = z.strictObject({});

/** Replace this person's ordered list of favourites (`items: []` clears it). */
export const FavouritesSetInput = z.strictObject({
  items: FavouriteRefList,
});
export type FavouritesSetInput = z.infer<typeof FavouritesSetInput>;

/** This person's ordered favourites, resolved for display and direct control. */
export const FavouritesOutput = z.object({
  items: z.array(FavouriteRow).max(HOME_FAVOURITES_MAX),
});
export type FavouritesOutput = z.infer<typeof FavouritesOutput>;
