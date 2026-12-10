/**
 * Home modes on a Home box (2.8; docs/decisions/home.md): whether the home is in `home`, `away`, `night` or
 * `holiday` mode, plus a `guests` switch so rules know guests are staying even when residents leave.
 *
 * Everyone on the Home box (`member`, `admin`, `owner`) may read and set the mode and guests switch; linked assistants
 * may read `mode`, never set it. Whenever `mode` or `guests` changes (set by a person, a rule, or presence), the Home
 * box emits `changed` with `mode` to askers at 2.8 or later.
 */
import { z } from 'zod';
import { Name, RuleId, Timestamp } from '../common.js';
import { PersonId } from './people.js';

/** The minor of major 2 that brings home modes and the guests switch. */
export const HOME_MODE_MINOR = 8;

/** The four modes of a home. Distinct from control's `HomeMode` (`watching` | `switching`). */
export const PLACE_MODES = ['home', 'away', 'night', 'holiday'] as const;
export const PlaceMode = z.enum(PLACE_MODES);
export type PlaceMode = z.infer<typeof PlaceMode>;

/** Who last changed the home's mode or guests switch: a person on the Home box, a rule, or automatic presence. */
export const ModeSetBy = z.discriminatedUnion('who', [
  z.object({ who: z.literal('person'), person: PersonId, name: Name }),
  z.object({ who: z.literal('rule'), rule: RuleId, name: Name }),
  z.object({ who: z.literal('presence') }),
]);
export type ModeSetBy = z.infer<typeof ModeSetBy>;

/** The home's current mode, guests switch, since when, and who set it (null for the initial default `home`). */
export const PlaceModeState = z.object({
  mode: PlaceMode,
  guests: z.boolean(),
  since: Timestamp,
  by: ModeSetBy.nullable(),
});
export type PlaceModeState = z.infer<typeof PlaceModeState>;

export const HomeModeNothing = z.strictObject({});

/** Set the home's mode, its guests switch, or both. Strict so nothing rides along. */
export const PlaceModeSetInput = z
  .strictObject({
    mode: PlaceMode.optional(),
    guests: z.boolean().optional(),
  })
  .refine((v) => v.mode !== undefined || v.guests !== undefined, 'set mode or guests');
export type PlaceModeSetInput = z.infer<typeof PlaceModeSetInput>;
