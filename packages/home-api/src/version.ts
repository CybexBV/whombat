/**
 * The Home API's version, with Whombat's session rule: Whombat and the Home box speak the same major, or they don't
 * talk. Within a major a newer minor only adds: a call, an optional field, a live message kind, a widget view. Both
 * sides then speak the lower of their two minors: a call the Home box doesn't have yet is `unknown_call`, and a live
 * message kind an app doesn't know is skipped. A field a newer minor adds to an answer is sent only to an asker at that
 * minor or later. Taking a call away, or changing what one means, is a new major.
 */
import { z } from 'zod';

export const HomeApiVersion = z.object({
  major: z.number().int().min(1).max(65_535),
  minor: z.number().int().min(0).max(65_535),
});
export type HomeApiVersion = z.infer<typeof HomeApiVersion>;

/**
 * This definition's version. Major 1 began with the first step's watching (shadow mode). Minor 1 adds setting a Home box
 * up from Whombat (its sources, Compare's mapping, the shadow week), its backups and their recovery code, Bring in from
 * a GitHub repository or an upload, and Whombat reading Home Assistant for the Home box. Minor 2 adds control: mode
 * `switching`, the `control` call with a request id, the owners' pause (`pause`, `pause.set`), each value's range and
 * whether it is writable, what each source sends, valves as a kind of their own, its errors (`paused`, `out_of_range`,
 * `not_controllable`, `not_confirmed`, a device that is `unreachable`) and live values that say which request they
 * confirm or that something else overrode it. An asker at 1.1 hears none of it (`answerForMinor`).
 */
export const HOME_API: HomeApiVersion = { major: 1, minor: 2 };

/** Which side must update when the majors differ: this Whombat (its box and apps) or the Home box. */
export const WhoMustUpdate = z.enum(['whombat', 'home_box']);
export type WhoMustUpdate = z.infer<typeof WhoMustUpdate>;

export type HomeApiAgreement = { ok: true; minor: number } | { ok: false; whoMustUpdate: WhoMustUpdate };

/** Whether Whombat and the Home box can talk, and at which minor. */
export function homeApiAgreement(whombat: HomeApiVersion, homeBox: HomeApiVersion): HomeApiAgreement {
  if (whombat.major === homeBox.major) return { ok: true, minor: Math.min(whombat.minor, homeBox.minor) };
  return { ok: false, whoMustUpdate: whombat.major < homeBox.major ? 'whombat' : 'home_box' };
}

export function formatHomeApiVersion(v: HomeApiVersion): string {
  return `${v.major}.${v.minor}`;
}

export function parseHomeApiVersion(text: string): HomeApiVersion | null {
  const m = /^(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})$/.exec(text);
  if (!m) return null;
  const parsed = HomeApiVersion.safeParse({ major: Number(m[1]), minor: Number(m[2]) });
  return parsed.success ? parsed.data : null;
}
