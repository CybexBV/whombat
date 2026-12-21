/**
 * Presence on a Home box (2.8; docs/decisions/home.md): who is home, opt-in per person, home/away only, never
 * coordinates or network names.
 *
 * Every person starts opted out (`sharing: false`), and nobody — not even the owner — can turn presence sharing on for
 * someone else. A person opts in or out for themselves (`presence.share.set`); turning it off immediately clears their
 * stored presence state and timestamp. While sharing is on, their phone reports `{at: 'home' | 'away', via}` from its
 * own geofence, home Wi-Fi check, or manual tap (`presence.report`). Coordinates, SSIDs and BSSIDs never leave the
 * phone and are refused by the strict schema. Reports sent while sharing is off are ignored without storing anything.
 *
 * Everyone on the Home box (and linked assistants) may read `presence`, seeing only the people who opted in, with
 * `home`, `away` or `unknown` and `since` — never `via` and never people who opted out. Changes emit `changed` with
 * `presence` to askers at 2.8 or later.
 */
import { z } from 'zod';
import { Name, Timestamp } from '../common.js';
import { HOME_PEOPLE_MAX, PersonId } from './people.js';

/** The minor of major 2 that brings opt-in home/away presence. */
export const HOME_PRESENCE_MINOR = 8;

/** A sharing person's presence state as others see it (`unknown` until their first report, or when stale). */
export const PRESENCE_STATES = ['home', 'away', 'unknown'] as const;
export const PresenceState = z.enum(PRESENCE_STATES);
export type PresenceState = z.infer<typeof PresenceState>;

/** What a person's phone reports: home or away only, never coordinates. */
export const PRESENCE_REPORTS = ['home', 'away'] as const;
export const PresenceReport = z.enum(PRESENCE_REPORTS);
export type PresenceReport = z.infer<typeof PresenceReport>;

/** How the phone noticed the person arrived or left (kept private to the Home box, never shown to others). */
export const PRESENCE_VIAS = ['geofence', 'wifi', 'manual'] as const;
export const PresenceVia = z.enum(PRESENCE_VIAS);
export type PresenceVia = z.infer<typeof PresenceVia>;

/** One person who opted in to share presence: home, away or unknown, and since when. */
export const PresencePerson = z.object({
  person: PersonId,
  name: Name,
  state: PresenceState,
  since: Timestamp.nullable(),
});
export type PresencePerson = z.infer<typeof PresencePerson>;

export const HomePresenceNothing = z.strictObject({});

/** Who is home among the people sharing presence, plus whether the caller themselves is sharing. */
export const PresenceOutput = z.object({
  /** A 2.47+ box offering private check-ins in the app. No check-in data is ever part of presence. */
  location: z.literal(true).optional(),
  /** Optional on 2.47. Separate from check-ins and home/away consent. */
  liveLocation: z.literal(true).optional(),
  places: z.literal(true).optional(),
  sharing: z.boolean(),
  people: z.array(PresencePerson).max(HOME_PEOPLE_MAX),
});
export type PresenceOutput = z.infer<typeof PresenceOutput>;

/** Report your own phone's home/away state. Strict: coordinates or extra fields are refused. */
export const PresenceReportInput = z.strictObject({
  at: PresenceReport,
  via: PresenceVia,
});
export type PresenceReportInput = z.infer<typeof PresenceReportInput>;

export const PresenceReportOutput = z.object({
  /** Whether this person is sharing presence; when false, the report was ignored and nothing was kept. */
  sharing: z.boolean(),
  state: PresenceState,
  since: Timestamp.nullable(),
});
export type PresenceReportOutput = z.infer<typeof PresenceReportOutput>;

/** Turn your own presence sharing on or off. Turning it off clears your stored state immediately. */
export const PresenceShareSetInput = z.strictObject({
  sharing: z.boolean(),
});
export type PresenceShareSetInput = z.infer<typeof PresenceShareSetInput>;

export const PresenceShareSetOutput = z.object({
  sharing: z.boolean(),
  state: PresenceState,
  since: Timestamp.nullable(),
});
export type PresenceShareSetOutput = z.infer<typeof PresenceShareSetOutput>;
