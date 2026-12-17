/**
 * Home API 2.27: app sensors (`app.sensors`), a person's own phone reporting a few readings of itself to the Home box,
 * by that person's consent on that phone. One call with an `action` in and a `status` out.
 *
 * It keeps presence's rules (2.8, `presence.ts`) and notifications' way of tying a phone to its session (`notify.ts`):
 *
 * - **Off until the person binds it, on that phone.** Nobody, not even the owner, binds a phone for someone else: a
 *   binding names no person and no phone, it is for the person and the phone of the session that asks (a way in of kind
 *   `phone`), so a browser, a linked Whombat, its screen or its assistant never makes one. Another phone of the same
 *   person binds itself; consent never carries over.
 * - **Exactly what the person allowed, for as long as they said.** A binding lists its sensors (its scopes), who sees
 *   the readings (only the person, or everyone on the Home box) and a term of 1, 7, 30 or 90 days, all chosen
 *   explicitly; it ends by itself after that. Binding the phone again replaces it with what the person chose this time
 *   and starts with no readings, so nothing is ever widened without them. Rules don't read app sensors in this minor; a
 *   later minor that lets them asks for consent of its own.
 * - **Low-risk readings only, typed by the Home box.** The battery's level and whether it is charging. There are no
 *   names a phone makes up, no attributes, no coordinates, no zones, no network names, addresses or carriers: the strict
 *   schemas refuse them. Presence stays home or away through `presence.report`.
 * - **Reports only from the phone that made the binding.** A report naming any other binding, even the same person's
 *   other phone's, is `unknown_ref`, so the answer never says whether it exists. A report after the binding ended or
 *   with a sensor it doesn't grant stores nothing. A reading from the future, older than `APP_SENSOR_FRESH_SECONDS`,
 *   not newer than the one kept, or the same value again within `APP_SENSOR_REPEAT_SECONDS` is ignored, so a lost
 *   answer is safe to send again.
 * - **Gone at once when it ends.** Revoking (the person, from any of their phones or browsers), the term running out,
 *   removing the phone's way in or the person clears its readings immediately. A reading older than
 *   `APP_SENSOR_FRESH_SECONDS` shows as stale, never as now.
 *
 * Everyone on the Home box reads the readings people share with the household (`household`), in their own session;
 * each person reads their own bindings (`mine`). A linked Whombat's screen or assistant never asks it. Refusals are
 * answers of the call (`refused`), so no new error reaches an older app, and the call is unknown below 2.27, where no
 * answer changes. A binding made, replaced, revoked or ended reaches the person's own sessions as `changed` with `you`,
 * and when it reaches the household, everyone as `changed` with `people`; a report sends nothing live.
 */
import { z } from 'zod';
import { Name, Timestamp } from '../common.js';
import { RequestId } from '../control.js';
import { HOME_PASSKEY_DEVICES_MAX, HOME_PEOPLE_MAX, HOME_WAYS_MAX, PersonId, WayInId } from './people.js';
import { fitsHomePage } from './targets.js';

/** The minor of major 2 that brings app sensors (`app.sensors`). */
export const HOME_APP_SENSORS_MINOR = 27;

/** The Home box's own reference for one binding: random, made when the person binds, never reused. */
export const AppSensorBindingRef = z.string().regex(/^as_[a-z2-7]{16}$/);
export type AppSensorBindingRef = z.infer<typeof AppSensorBindingRef>;

/** What a phone may report of itself: its battery's level and whether it is charging. */
export const APP_SENSOR_KINDS = ['battery_level', 'battery_charging'] as const;
export const AppSensorKind = z.enum(APP_SENSOR_KINDS);
export type AppSensorKind = z.infer<typeof AppSensorKind>;

/** Who sees the readings besides the person: nobody (`self`) or everyone on the Home box (`household`). */
export const APP_SENSOR_AUDIENCES = ['self', 'household'] as const;
export const AppSensorAudience = z.enum(APP_SENSOR_AUDIENCES);
export type AppSensorAudience = z.infer<typeof AppSensorAudience>;

/** How long a binding holds, in days. There is no binding without an end. */
export const APP_SENSOR_TERMS_DAYS = [1, 7, 30, 90] as const;
export const AppSensorDays = z.literal(APP_SENSOR_TERMS_DAYS);
export type AppSensorDays = z.infer<typeof AppSensorDays>;
const DAY_MS = 86_400_000;
const TERM_MAX_MS = Math.max(...APP_SENSOR_TERMS_DAYS) * DAY_MS;

/** A reading counts as now for this long (a phone reports when it can); older, it shows as stale and is never taken. */
export const APP_SENSOR_FRESH_SECONDS = 1_800;
/** The same value of one sensor again within this long is ignored, so a phone can't flood the Home box. */
export const APP_SENSOR_REPEAT_SECONDS = 60;
/** How far ahead of the Home box's clock a phone's clock may be. */
export const APP_SENSOR_CLOCK_SKEW_SECONDS = 60;

/** One reading as the phone reports it, with when the phone measured it. */
export const AppSensorReading = z.discriminatedUnion('sensor', [
  z.strictObject({ sensor: z.literal('battery_level'), percent: z.int().min(0).max(100), at: Timestamp }),
  z.strictObject({ sensor: z.literal('battery_charging'), charging: z.boolean(), at: Timestamp }),
]);
export type AppSensorReading = z.infer<typeof AppSensorReading>;

/** One reading as the Home box shows it, and whether it is fresh now. */
export const AppSensorShown = z.discriminatedUnion('sensor', [
  z.strictObject({
    sensor: z.literal('battery_level'),
    percent: z.int().min(0).max(100),
    at: Timestamp,
    fresh: z.boolean(),
  }),
  z.strictObject({
    sensor: z.literal('battery_charging'),
    charging: z.boolean(),
    at: Timestamp,
    fresh: z.boolean(),
  }),
]);
export type AppSensorShown = z.infer<typeof AppSensorShown>;

const unique = <T>(all: readonly T[]) => new Set(all).size === all.length;
const Sensors = z.array(AppSensorKind).min(1).max(APP_SENSOR_KINDS.length).refine(unique, 'each sensor once');
const Shown = z
  .array(AppSensorShown)
  .max(APP_SENSOR_KINDS.length)
  .refine((r) => unique(r.map((x) => x.sensor)), 'each sensor once');

/** The most phones one person binds: one binding per phone. */
export const APP_SENSOR_BINDINGS_MAX = HOME_WAYS_MAX + HOME_PASSKEY_DEVICES_MAX;

/**
 * One of the person's own bindings: the phone it is for (by the name the person gave it), whether that is the phone
 * asking, its sensors, its audience, when it began and ends, and the latest reading of each sensor. An ended binding
 * holds no readings.
 */
export const AppSensorBinding = z
  .strictObject({
    binding: AppSensorBindingRef,
    way: WayInId,
    device: Name,
    thisOne: z.boolean(),
    sensors: Sensors,
    audience: AppSensorAudience,
    since: Timestamp,
    expires: Timestamp,
    state: z.enum(['active', 'ended']),
    readings: Shown,
  })
  .refine((b) => {
    const span = Date.parse(b.expires) - Date.parse(b.since);
    return span > 0 && span <= TERM_MAX_MS;
  }, 'a binding ends within its term')
  .refine((b) => b.readings.every((r) => b.sensors.includes(r.sensor)), 'only the sensors it grants')
  .refine((b) => b.readings.every((r) => duringConsent(b, Date.parse(r.at))), 'reading outside consent')
  .refine((b) => b.state === 'active' || b.readings.length === 0, 'an ended binding holds nothing');
export type AppSensorBinding = z.infer<typeof AppSensorBinding>;

/** The most phones the household list names; the rest are counted. */
export const APP_SENSOR_HOUSEHOLD_MAX = 64;

/** A phone whose person shares its readings with the household: the person, the phone's name and its readings. */
export const AppSensorShared = z.strictObject({
  person: PersonId,
  name: Name,
  device: Name,
  readings: Shown,
});
export type AppSensorShared = z.infer<typeof AppSensorShared>;

export const AppSensorsInput = z.discriminatedUnion('action', [
  /** Your own bindings, on all your phones. */
  z.strictObject({ action: z.literal('mine') }),
  /** What people share with the household, active bindings only. */
  z.strictObject({ action: z.literal('household') }),
  /** Bind this phone, for you: these sensors, seen by whom, for how long. Replaces this phone's binding. */
  z.strictObject({
    action: z.literal('bind'),
    request: RequestId,
    sensors: Sensors,
    audience: AppSensorAudience,
    days: AppSensorDays,
  }),
  /** This phone's readings for its own binding. */
  z.strictObject({
    action: z.literal('report'),
    binding: AppSensorBindingRef,
    readings: z
      .array(AppSensorReading)
      .min(1)
      .max(APP_SENSOR_KINDS.length)
      .refine((r) => unique(r.map((x) => x.sensor)), 'each sensor once'),
  }),
  /** End one of your bindings now; its readings go at once. */
  z.strictObject({ action: z.literal('revoke'), request: RequestId, binding: AppSensorBindingRef }),
]);
export type AppSensorsInput = z.infer<typeof AppSensorsInput>;
export type AppSensorBind = Extract<AppSensorsInput, { action: 'bind' }>;
export type AppSensorReport = Extract<AppSensorsInput, { action: 'report' }>;
export type AppSensorRevoke = Extract<AppSensorsInput, { action: 'revoke' }>;

/**
 * Why a binding, report or revocation did nothing: this session's way in isn't a phone (`not_phone`); a binding that
 * isn't this person's, or for a report this phone's (`unknown_ref`); a binding whose term ran out (`ended`); a reading
 * of a sensor the binding doesn't grant (`not_granted`); a request id that already made a different change
 * (`request_reused`). Nothing was stored.
 */
export const APP_SENSOR_REFUSALS = [
  'not_phone',
  'unknown_ref',
  'ended',
  'not_granted',
  'request_reused',
] as const;
export const AppSensorRefusal = z.enum(APP_SENSOR_REFUSALS);
export type AppSensorRefusal = z.infer<typeof AppSensorRefusal>;

/** Why one reading of a report was ignored: from the future, too old, not newer than the one kept, or a repeat. */
export const APP_SENSOR_IGNORED = ['future', 'stale', 'older', 'repeat'] as const;
export const AppSensorIgnored = z.enum(APP_SENSOR_IGNORED);
export type AppSensorIgnored = z.infer<typeof AppSensorIgnored>;

export const AppSensorsOutput = z.discriminatedUnion('status', [
  z
    .strictObject({
      status: z.literal('mine'),
      bindings: z.array(AppSensorBinding).max(APP_SENSOR_BINDINGS_MAX),
    })
    .refine(
      (m) => unique(m.bindings.map((b) => b.binding)) && unique(m.bindings.map((b) => b.way)),
      'one binding per phone',
    )
    .refine((m) => m.bindings.filter((b) => b.thisOne).length <= 1, 'one phone asks')
    .refine(fitsHomePage),
  z
    .strictObject({
      status: z.literal('household'),
      phones: z.array(AppSensorShared).max(APP_SENSOR_HOUSEHOLD_MAX),
      more: z
        .int()
        .min(0)
        .max(HOME_PEOPLE_MAX * APP_SENSOR_BINDINGS_MAX),
    })
    .refine(fitsHomePage),
  /** This phone is bound (or, `again`, already was by this request), as it was bound: no readings yet. */
  z
    .strictObject({
      status: z.literal('bound'),
      request: RequestId,
      again: z.boolean(),
      binding: AppSensorBinding,
    })
    .refine(
      (b) =>
        b.binding.thisOne && b.binding.state === 'active' && (b.again || b.binding.readings.length === 0),
      'a new binding is this phone’s, active and empty',
    ),
  /** What the Home box kept of a report, and what it ignored and why. */
  z
    .strictObject({
      status: z.literal('reported'),
      binding: AppSensorBindingRef,
      kept: z.array(AppSensorKind).max(APP_SENSOR_KINDS.length),
      ignored: z
        .array(z.strictObject({ sensor: AppSensorKind, why: AppSensorIgnored }))
        .max(APP_SENSOR_KINDS.length),
    })
    .refine((r) => unique([...r.kept, ...r.ignored.map((i) => i.sensor)]), 'each reading once'),
  /** The binding ended now (or, `again`, already had by this request), and its readings are gone. */
  z.strictObject({
    status: z.literal('revoked'),
    request: RequestId,
    again: z.boolean(),
    binding: AppSensorBindingRef,
  }),
  z.strictObject({ status: z.literal('refused'), why: AppSensorRefusal }),
]);
export type AppSensorsOutput = z.infer<typeof AppSensorsOutput>;

/* Checks the Home box makes, in order -------------------------------------------------------------------------- */

const sameSet = <T>(a: readonly T[], b: readonly T[]) => {
  const all = new Set(a);
  return all.size === new Set(b).size && b.every((x) => all.has(x));
};

/**
 * What the Home box does with `bind`, in this order, so a lost answer is safe to ask again:
 *
 * 1. A request id that already bound: the same choice is answered as the first time (`again`); anything else is
 *    `request_reused`.
 * 2. A session whose way in isn't a phone: `not_phone`.
 *
 * Only `bind` changes anything: it replaces this phone's binding, if any, with a new reference and no readings.
 */
export function appSensorBindCheck(
  input: Readonly<Omit<AppSensorBind, 'sensors'>> & { readonly sensors: readonly AppSensorKind[] },
  box: {
    /** The kind of this session's way in. */
    readonly way: 'phone' | 'browser' | 'whombat' | 'passkey';
    /** The bind this request id made before, for this person; null when it made none. */
    readonly earlier:
      | (Readonly<Omit<AppSensorBind, 'sensors'>> & { readonly sensors: readonly AppSensorKind[] })
      | null;
  },
):
  | { readonly do: 'bind' }
  | { readonly do: 'again' }
  | { readonly do: 'refuse'; readonly why: 'request_reused' | 'not_phone' } {
  const { earlier } = box;
  if (earlier !== null) {
    const same =
      earlier.audience === input.audience &&
      earlier.days === input.days &&
      sameSet(earlier.sensors, input.sensors);
    return same ? { do: 'again' } : { do: 'refuse', why: 'request_reused' };
  }
  if (box.way !== 'phone') return { do: 'refuse', why: 'not_phone' };
  return { do: 'bind' };
}

/**
 * What the Home box does with one reading of a report it takes, in this order: from the future beyond the allowed
 * skew (`future`); older than `APP_SENSOR_FRESH_SECONDS` (`stale`); not newer than the reading kept (`older`); the same
 * value as the one kept, within `APP_SENSOR_REPEAT_SECONDS` of it (`repeat`). Otherwise it is kept.
 */
export function appSensorReadingCheck(
  reading: AppSensorReading,
  kept: AppSensorReading | null,
  now: number,
): { readonly do: 'keep' } | { readonly do: 'ignore'; readonly why: AppSensorIgnored } {
  const at = Date.parse(reading.at);
  if (!Number.isFinite(now) || !Number.isFinite(at)) return { do: 'ignore', why: 'stale' };
  if (at > now + APP_SENSOR_CLOCK_SKEW_SECONDS * 1000) return { do: 'ignore', why: 'future' };
  if (now - at > APP_SENSOR_FRESH_SECONDS * 1000) return { do: 'ignore', why: 'stale' };
  if (kept !== null && kept.sensor === reading.sensor) {
    const keptAt = Date.parse(kept.at);
    if (at <= keptAt) return { do: 'ignore', why: 'older' };
    const same =
      (reading.sensor === 'battery_level' &&
        kept.sensor === 'battery_level' &&
        reading.percent === kept.percent) ||
      (reading.sensor === 'battery_charging' &&
        kept.sensor === 'battery_charging' &&
        reading.charging === kept.charging);
    if (same && at - keptAt < APP_SENSOR_REPEAT_SECONDS * 1000) return { do: 'ignore', why: 'repeat' };
  }
  return { do: 'keep' };
}

// A cached measurement from a previous grant may still be fresh when the audience changes.
function duringConsent(binding: { readonly since: string; readonly expires: string }, at: number): boolean {
  return Date.parse(binding.since) <= at && at < Date.parse(binding.expires);
}

/**
 * What the Home box does with a report, in this order: a binding that isn't this person's and this phone's
 * (`unknown_ref`); one whose term ran out (`ended`, and its readings are cleared if they weren't yet); a reading of a
 * sensor it doesn't grant (`not_granted`). Each refusal stores nothing. Otherwise each reading goes through
 * `appSensorReadingCheck`.
 */
export function appSensorReportCheck(
  input: { readonly binding: AppSensorBindingRef; readonly readings: readonly AppSensorReading[] },
  box: {
    readonly now: number;
    /** The binding as the Home box holds it for this person and this phone; null when it holds none by that ref. */
    readonly binding: {
      readonly binding: AppSensorBindingRef;
      readonly sensors: readonly AppSensorKind[];
      readonly since: string;
      readonly expires: string;
    } | null;
    /** The reading kept for a sensor of it; null when none. */
    readonly kept: (sensor: AppSensorKind) => AppSensorReading | null;
  },
):
  | {
      readonly do: 'take';
      readonly keep: readonly AppSensorReading[];
      readonly ignored: readonly { readonly sensor: AppSensorKind; readonly why: AppSensorIgnored }[];
    }
  | { readonly do: 'refuse'; readonly why: 'unknown_ref' | 'ended' | 'not_granted' } {
  const { binding } = box;
  if (binding === null || binding.binding !== input.binding) return { do: 'refuse', why: 'unknown_ref' };
  if (!duringConsent(binding, box.now)) return { do: 'refuse', why: 'ended' };
  if (!input.readings.every((r) => binding.sensors.includes(r.sensor)))
    return { do: 'refuse', why: 'not_granted' };
  const keep: AppSensorReading[] = [];
  const ignored: { sensor: AppSensorKind; why: AppSensorIgnored }[] = [];
  for (const reading of input.readings) {
    if (!duringConsent(binding, Date.parse(reading.at))) {
      ignored.push({ sensor: reading.sensor, why: 'stale' });
      continue;
    }
    const check = appSensorReadingCheck(reading, box.kept(reading.sensor), box.now);
    if (check.do === 'keep') keep.push(reading);
    else ignored.push({ sensor: reading.sensor, why: check.why });
  }
  return { do: 'take', keep, ignored };
}

/**
 * What the Home box does with `revoke`, in this order: a request id that already revoked is answered as the first time
 * when it names the same binding (`again`), else `request_reused`; a binding that isn't this person's is
 * `unknown_ref`. Otherwise the binding ends now and its readings go, ended or not.
 */
export function appSensorRevokeCheck(
  input: Readonly<AppSensorRevoke>,
  box: {
    /** The binding this request id revoked before, for this person; null when it revoked none. */
    readonly earlier: AppSensorBindingRef | null;
    /** Whether this person holds a binding by that ref, on any of their phones. */
    readonly holds: (binding: AppSensorBindingRef) => boolean;
  },
):
  | { readonly do: 'revoke' }
  | { readonly do: 'again' }
  | { readonly do: 'refuse'; readonly why: 'request_reused' | 'unknown_ref' } {
  if (box.earlier !== null)
    return box.earlier === input.binding ? { do: 'again' } : { do: 'refuse', why: 'request_reused' };
  if (!box.holds(input.binding)) return { do: 'refuse', why: 'unknown_ref' };
  return { do: 'revoke' };
}

/* For the apps --------------------------------------------------------------------------------------------------- */

/** Whether a reading shown at `at` is fresh at `now`: not from the future and within `APP_SENSOR_FRESH_SECONDS`. */
export function appSensorFresh(at: string, now: number): boolean {
  const t = Date.parse(at);
  return (
    Number.isFinite(t) &&
    Number.isFinite(now) &&
    t <= now + APP_SENSOR_CLOCK_SKEW_SECONDS * 1000 &&
    now - t <= APP_SENSOR_FRESH_SECONDS * 1000
  );
}

/**
 * The report a phone sends for its binding, from what it measured: only the sensors the binding grants, only while it
 * is active and before it ends, never a reading the phone would have to make up. Null when there is nothing to send.
 */
export function appSensorReportInput(
  binding: {
    readonly binding: AppSensorBindingRef;
    readonly sensors: readonly AppSensorKind[];
    readonly state: AppSensorBinding['state'];
    readonly since: string;
    readonly expires: string;
  } | null,
  measured: readonly AppSensorReading[],
  now: number,
): AppSensorReport | null {
  if (binding === null || binding.state !== 'active' || !duringConsent(binding, now)) return null;
  const seen = new Set<AppSensorKind>();
  const readings = measured.filter((r) => {
    if (!binding.sensors.includes(r.sensor) || seen.has(r.sensor)) return false;
    if (!AppSensorReading.safeParse(r).success || !appSensorFresh(r.at, now)) return false;
    if (!duringConsent(binding, Date.parse(r.at))) return false;
    seen.add(r.sensor);
    return true;
  });
  if (readings.length === 0) return null;
  return { action: 'report', binding: binding.binding, readings };
}
