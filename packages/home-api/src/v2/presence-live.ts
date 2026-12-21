/** A personal phone's latest fix. Reporting never grants access. Only the sender can change the audience.
 * Gate on liveLocation in presence. Never cache, replay or include these answers in ordinary presence. */
import { z } from 'zod';
import { Timestamp } from '../common.js';
import { HOME_PEOPLE_MAX, PersonId } from './people.js';
import { PresenceLocationPoint } from './presence-location.js';

export const HOME_PRESENCE_LIVE_MINOR = 47;
export const PRESENCE_LIVE_TTL_MS = 60 * 60_000;

const recipients = z
  .array(PersonId)
  .max(HOME_PEOPLE_MAX - 1)
  .refine((ids) => new Set(ids).size === ids.length, 'each recipient once');
const fix = { at: Timestamp, point: PresenceLocationPoint };

export const PresenceLiveInput = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('read') }),
  z.strictObject({ action: z.literal('report'), ...fix }),
  z.strictObject({ action: z.literal('clear') }),
  z.strictObject({ action: z.literal('share'), recipients }),
]);
export type PresenceLiveInput = z.infer<typeof PresenceLiveInput>;

export const PresenceLiveLocation = z.strictObject({ person: PersonId, ...fix });
export type PresenceLiveLocation = z.infer<typeof PresenceLiveLocation>;

export const PresenceLiveOutput = z
  .strictObject({
    now: Timestamp,
    locations: z.array(PresenceLiveLocation).max(HOME_PEOPLE_MAX),
    /** The caller's own audience only. An empty list means private. */
    recipients,
  })
  .refine(({ now, locations }) => {
    const ms = Date.parse(now);
    return (
      locations.every((row) => {
        const age = ms - Date.parse(row.at);
        return age >= -60_000 && age < PRESENCE_LIVE_TTL_MS;
      }) && new Set(locations.map((row) => row.person)).size === locations.length
    );
  }, 'only recent fixes, one per person');
export type PresenceLiveOutput = z.infer<typeof PresenceLiveOutput>;
