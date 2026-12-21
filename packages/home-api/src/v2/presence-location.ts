/**
 * One voluntary check-in at a time, separate from home/away presence. Only a person's own app session may
 * ask. The sender and every named recipient must be on the box and sharing presence. Opting out or leaving
 * ends the person's check-in and removes them from every audience, even if they return before expiry.
 *
 * Nothing is added to presence, fast start, live messages, history or rules. Read afresh while visible.
 * Forget the answer on expiry, loss of access or a failed read. Never persist it or retry a set automatically.
 */
import { z } from 'zod';
import { Timestamp } from '../common.js';
import { HOME_PEOPLE_MAX, PersonId } from './people.js';

/* Optional on 2.47. Ask only when the box advertises location: true on presence. */
export const HOME_PRESENCE_LOCATION_MINOR = 47;

/** One point in degrees with the reported horizontal accuracy in metres. */
export const PresenceLocationPoint = z.strictObject({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  accuracyM: z.number().min(0).max(100_000),
});
export type PresenceLocationPoint = z.infer<typeof PresenceLocationPoint>;

const recipients = z
  .array(PersonId)
  .min(1)
  .max(HOME_PEOPLE_MAX - 1)
  .refine((ids) => new Set(ids).size === ids.length, 'each recipient once');

const details = {
  /** A place or room the person names. */
  place: z
    .string()
    .min(1)
    .max(80)
    .refine((s) => s === s.trim() && !/[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/u.test(s), 'one line, trimmed')
    .optional(),
  point: PresenceLocationPoint.optional(),
  /** Estimated minutes until home, counted from the time of the check-in. */
  etaMinutes: z.int().min(1).max(1440).optional(),
};

function hasLocation(value: { place?: string; point?: PresenceLocationPoint }): boolean {
  return value.place !== undefined || value.point !== undefined;
}

export const PresenceLocationInput = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('read') }),
  /** End only the caller's own check-in, even if it already ended. */
  z.strictObject({ action: z.literal('clear') }),
  /** Replace the caller's entire check-in and audience. No sender or clock comes from the app. */
  z
    .strictObject({
      action: z.literal('set'),
      recipients,
      durationMinutes: z.literal([15, 60]),
      ...details,
    })
    .refine(hasLocation, 'a place or point'),
]);
export type PresenceLocationInput = z.infer<typeof PresenceLocationInput>;

export const PresenceLocation = z
  .strictObject({
    person: PersonId,
    at: Timestamp,
    expiresAt: Timestamp,
    ...details,
    /** Present only on the sender's own row. */
    recipients: recipients.optional(),
  })
  .refine(hasLocation, 'a place or point')
  .refine((row) => !row.recipients?.includes(row.person), 'other people only')
  .refine((row) => [15, 60].includes((Date.parse(row.expiresAt) - Date.parse(row.at)) / 60_000));
export type PresenceLocation = z.infer<typeof PresenceLocation>;

/** The current view after any action. Use box time to calculate the remaining lifetime. */
export const PresenceLocationOutput = z
  .strictObject({
    now: Timestamp,
    locations: z.array(PresenceLocation).max(HOME_PEOPLE_MAX),
  })
  .refine(({ now, locations }) => {
    const ms = Date.parse(now);
    return (
      locations.every((row) => Date.parse(row.at) <= ms && ms < Date.parse(row.expiresAt)) &&
      new Set(locations.map((row) => row.person)).size === locations.length &&
      locations.filter((row) => row.recipients).length <= 1
    );
  }, 'only current check-ins, one per person, at most one audience');
export type PresenceLocationOutput = z.infer<typeof PresenceLocationOutput>;
