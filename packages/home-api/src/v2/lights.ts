/**
 * Everything off on a Home box (2.8; docs/decisions/home.md): `lights.off` switches off the lights in the
 * whole home, on one floor or in one room, going through control's path.
 *
 * Paused control refuses with `paused` and sends nothing; an unknown floor or room is `not_found`. Every light
 * switched off is recorded with the caller as its doer (`SetBy`), and the answer reports how many were switched off,
 * how many were already off, and any that failed (`not_confirmed`, `unreachable`, `refused`). Everyone who may control
 * (`member`, `admin`, `owner`, and a wall screen whose widgets cover `where`) may call it; assistants never do.
 */
import { z } from 'zod';
import { Count, DeviceId, FloorId, Name, RoomId, Timestamp } from '../common.js';
import { RequestId } from '../control.js';
import { parseHomeWidgetRef } from '../widgets.js';

/** The minor of major 2 that brings `lights.off`. */
export const HOME_LIGHTS_OFF_MINOR = 8;

/** The most failed lights listed in one answer (keeps answers safely under 60 KiB). */
export const LIGHTS_OFF_FAILED_MAX = 200;

/** Where to switch lights off: the whole home, one floor, or one room. Strict so nothing rides along. */
export const LightsWhere = z.union([
  z.strictObject({ home: z.literal(true) }),
  z.strictObject({ floor: FloorId }),
  z.strictObject({ room: RoomId }),
]);
export type LightsWhere = z.infer<typeof LightsWhere>;

export const LightsOffInput = z.strictObject({
  where: LightsWhere,
  /** Optional idempotency key per press, as in `control`; repeated within 10 minutes, nothing is sent again. */
  request: RequestId.optional(),
});
export type LightsOffInput = z.infer<typeof LightsOffInput>;

/** A light that couldn't be switched off or didn't report back in time. */
export const LightsOffFailure = z.object({
  device: DeviceId,
  name: Name,
  why: z.enum(['not_confirmed', 'unreachable', 'refused']),
});
export type LightsOffFailure = z.infer<typeof LightsOffFailure>;

export const LightsOffOutput = z.object({
  where: LightsWhere,
  /** How many lights were switched off (confirmed or on their way). */
  switched: Count,
  /** Controllable lights in `where` that were already off and needed no command. */
  alreadyOff: Count,
  /** Lights that couldn't be switched off or didn't confirm in time. */
  failed: z.array(LightsOffFailure).max(LIGHTS_OFF_FAILED_MAX),
  at: Timestamp,
});
export type LightsOffOutput = z.infer<typeof LightsOffOutput>;

/**
 * Whether a wall screen showing `shows` may call `lights.off` for `where`:
 * - `{home: true}`: needs a whole-home Lights widget (`homebox:lights`).
 * - `{floor}`: needs `homebox:lights` or `homebox:lights:<floor>`.
 * - `{room}`: needs `homebox:lights`, `homebox:lights:<room>`, `homebox:lights:<roomFloor>` (when known), or
 *   `homebox:room:<room>`.
 */
export function screenMayLightsOff(
  shows: readonly string[],
  where: LightsWhere,
  roomFloor: FloorId | null = null,
): boolean {
  for (const ref of shows) {
    const shown = parseHomeWidgetRef(ref);
    if (!shown) continue;
    if (shown.view === 'lights') {
      if (shown.id === null) return true;
      if ('floor' in where && shown.id === where.floor) return true;
      if ('room' in where && (shown.id === where.room || (roomFloor !== null && shown.id === roomFloor))) {
        return true;
      }
    }
    if (shown.view === 'room' && 'room' in where && shown.id === where.room) return true;
  }
  return false;
}
