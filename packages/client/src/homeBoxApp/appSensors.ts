/**
 * A person's own phone sharing its battery with a Home box (Home API 2.27, `app.sensors`,
 * `docs/contracts/home-move-in.md`): who may see it and where it may be started, the person's explicit choice (what,
 * for whom, how long; nothing chosen for them), their phones' sharings with when each ends, what the household sees,
 * and the report a phone sends from what it measured itself. Pure and shared by the web and the phone;
 * `appSensorsReact.ts` reads and sends.
 *
 * Only the phone app on a phone starts sharing, for itself; a browser, a shared screen or a linked Whombat never does,
 * and a shared screen shows none of it. A reading shows as current only while it truly is now, whatever the answer
 * said when it was read; a sharing past its end shows as ended, with nothing, even before the Home box says so. A
 * report carries only what the sharing grants, measured now by the phone, never a value it would have to make up.
 */
import {
  APP_SENSOR_KINDS,
  APP_SENSOR_TERMS_DAYS,
  type AppSensorAudience,
  type AppSensorBind,
  type AppSensorBinding,
  type AppSensorDays,
  type AppSensorKind,
  type AppSensorReading,
  type AppSensorRefusal,
  type AppSensorReport,
  type AppSensorShown,
  type AppSensorsInput,
  AppSensorsInput as AppSensorsInputSchema,
  type AppSensorsOutput,
  appSensorFresh,
  appSensorReportInput,
  HOME_APP_SENSORS_MINOR,
  type HomeApiVersion,
  type RequestId,
  type WayInKind,
} from '@whombat/home-api/v2';
import { homeList } from '../homeBox/views';
import type { HomeViewOptions } from '../homeBox/when';
import { clientTree } from '../i18n/catalog';
import { HOME_APP_SENSORS_WORDS } from '../i18n/messages/homeAppSensors';
import { homeMoveInWhen } from './homeMove';
import { fillWords } from './words';

export type {
  AppSensorAudience,
  AppSensorBinding,
  AppSensorDays,
  AppSensorKind,
  AppSensorRefusal,
  AppSensorShown,
} from '@whombat/home-api/v2';
export { APP_SENSOR_KINDS, APP_SENSOR_TERMS_DAYS };

/** The sharing's words, in the page's language. */
export function homeAppSensorsWords(locale?: string | null) {
  return clientTree(locale, HOME_APP_SENSORS_WORDS);
}
export type HomeAppSensorsWords = ReturnType<typeof homeAppSensorsWords>;

const words = (o: HomeViewOptions) => homeAppSensorsWords(o.locale);
const fill = (text: string, vars: Record<string, string | number>) =>
  fillWords(text, Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, String(v)])));

/* Who sees it, and where it starts ------------------------------------------------------------------------------- */

/** Whether a Home box has app sensors: Home API 2 from the minor that brought them. Below it nothing shows. */
export function homeAppSensorsSpoken(
  api: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined,
): boolean {
  return !!api && api.major === 2 && api.minor >= HOME_APP_SENSORS_MINOR;
}

/** Where a page is drawn: the phone app, the web app, or a shared screen (a wall display or a guest's view). */
export type HomeAppSensorSurface = 'phone' | 'web' | 'wall';

/** The kind of the way in this session came by, from the person's own ways (`me`); null until it is known. */
export function homeThisWayKind(
  ways: readonly { readonly kind: WayInKind; readonly thisOne: boolean }[] | null | undefined,
): WayInKind | null {
  return ways?.find((w) => w.thisOne)?.kind ?? null;
}

export type HomeAppSensorsAccess =
  /** Below 2.27: nothing. */
  | { view: 'older' }
  /** A shared screen: nobody's phone shows there. */
  | { view: 'hidden' }
  | {
      view: 'shown';
      /** This is the phone app on a phone, connected: it may start sharing, for itself. */
      canBind: boolean;
      /** Why it can't start here: not a phone, or offline; null when it can. */
      noBind: 'not_phone' | 'offline' | null;
      /** Connected: the person may stop any of their sharings, from any of their phones or browsers. */
      canStop: boolean;
    };

export function homeAppSensorsAccess(input: {
  version: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined;
  surface: HomeAppSensorSurface;
  /** The kind of this session's way in; null until known (a phone that doesn't know yet doesn't offer to start). */
  way: WayInKind | null;
  connected: boolean;
}): HomeAppSensorsAccess {
  if (!homeAppSensorsSpoken(input.version)) return { view: 'older' };
  if (input.surface === 'wall') return { view: 'hidden' };
  const phone = input.surface === 'phone' && input.way === 'phone';
  return {
    view: 'shown',
    canBind: phone && input.connected,
    noBind: !phone ? 'not_phone' : !input.connected ? 'offline' : null,
    canStop: input.connected,
  };
}

/* The person's choice -------------------------------------------------------------------------------------------- */

/** What the person picked so far: nothing is picked for them. */
export interface HomeAppSensorDraft {
  sensors: readonly AppSensorKind[];
  audience: AppSensorAudience | null;
  days: AppSensorDays | null;
}

export const HOME_APP_SENSOR_EMPTY_DRAFT: HomeAppSensorDraft = { sensors: [], audience: null, days: null };

/** A whole choice: each part picked by the person. */
export interface HomeAppSensorChoice {
  sensors: readonly AppSensorKind[];
  audience: AppSensorAudience;
  days: AppSensorDays;
}

/** The choice when every part is picked, else what is still missing, in the order the page asks. */
export function homeAppSensorChoice(
  draft: HomeAppSensorDraft,
): { ok: true; choice: HomeAppSensorChoice } | { ok: false; missing: ('sensors' | 'audience' | 'days')[] } {
  const sensors = APP_SENSOR_KINDS.filter((k) => draft.sensors.includes(k));
  const missing = [
    sensors.length === 0 ? ('sensors' as const) : null,
    draft.audience === null ? ('audience' as const) : null,
    draft.days === null || !(APP_SENSOR_TERMS_DAYS as readonly number[]).includes(draft.days)
      ? ('days' as const)
      : null,
  ].filter((x) => x !== null);
  if (missing.length > 0 || draft.audience === null || draft.days === null) return { ok: false, missing };
  return { ok: true, choice: { sensors, audience: draft.audience, days: draft.days } };
}

/** The same choice, whatever order its sensors were picked in. */
export function homeAppSensorChoiceKey(choice: HomeAppSensorChoice): string {
  return JSON.stringify([[...choice.sensors].sort(), choice.audience, choice.days]);
}

/** The binding as sent: with its request id, checked against the contract, so nothing else rides along. */
export function homeAppSensorBindInput(choice: HomeAppSensorChoice, request: RequestId): AppSensorBind {
  return AppSensorsInputSchema.parse({
    action: 'bind',
    request,
    sensors: [...choice.sensors],
    audience: choice.audience,
    days: choice.days,
  }) as AppSensorBind;
}

/** Stopping a sharing as sent. */
export function homeAppSensorRevokeInput(
  binding: string,
  request: RequestId,
): Extract<AppSensorsInput, { action: 'revoke' }> {
  return AppSensorsInputSchema.parse({ action: 'revoke', request, binding }) as Extract<
    AppSensorsInput,
    { action: 'revoke' }
  >;
}

export function homeAppSensorTermLabel(days: AppSensorDays, o: HomeViewOptions = {}): string {
  const w = words(o).days;
  return days === 1 ? w.d1 : days === 7 ? w.d7 : days === 30 ? w.d30 : w.d90;
}

/** The terms the person picks from, shortest first. */
export function homeAppSensorTermOptions(o: HomeViewOptions = {}): { days: AppSensorDays; label: string }[] {
  return APP_SENSOR_TERMS_DAYS.map((days) => ({ days, label: homeAppSensorTermLabel(days, o) }));
}

/* Sharings and readings ------------------------------------------------------------------------------------------ */

/** Whether a sharing holds at `now`: active by the Home box's word, and not past its end by the clock. */
export function homeAppSensorActive(
  b: Pick<AppSensorBinding, 'state' | 'since' | 'expires'>,
  now: number,
): boolean {
  return b.state === 'active' && Date.parse(b.since) <= now && now < Date.parse(b.expires);
}

export interface HomeAppSensorReadingView {
  sensor: AppSensorKind;
  label: string;
  value: string;
  when: string;
  /** Current now: fresh by the answer and still within the time a reading counts as now. */
  fresh: boolean;
}

/** One reading in words: the value, when it was measured, and whether it is current now. */
export function homeAppSensorReadingView(
  r: AppSensorShown,
  now: number,
  o: HomeViewOptions = {},
): HomeAppSensorReadingView {
  const w = words(o);
  const fresh = r.fresh && appSensorFresh(r.at, now);
  const at = homeMoveInWhen(r.at, { ...o, now: new Date(now) });
  return {
    sensor: r.sensor,
    label: w.sensors[r.sensor],
    value:
      r.sensor === 'battery_level'
        ? fill(w.readings.level, { percent: r.percent })
        : r.charging
          ? w.readings.charging
          : w.readings.notCharging,
    when: fill(fresh ? w.readings.at : w.readings.stale, { when: at }),
    fresh,
  };
}

function sensorsText(sensors: readonly AppSensorKind[], o: HomeViewOptions): string {
  const w = words(o).sensors;
  return homeList(
    APP_SENSOR_KINDS.filter((k) => sensors.includes(k)).map((k) => w[k]),
    o.locale,
  );
}

export interface HomeAppSensorBindingView {
  binding: string;
  device: string;
  thisOne: boolean;
  /** Holds now, by the Home box and the clock. */
  active: boolean;
  /** `Battery level and whether it's charging · Everyone in this home`. */
  shares: string;
  /** `Shared until Thursday 24 December`, or when it ended. */
  until: string;
  /** Only while it holds; an ended sharing shows nothing. */
  readings: HomeAppSensorReadingView[];
  noReading: string | null;
}

export function homeAppSensorBindingView(
  b: AppSensorBinding,
  now: number,
  o: HomeViewOptions = {},
): HomeAppSensorBindingView {
  const w = words(o);
  const active = homeAppSensorActive(b, now);
  const at = { ...o, now: new Date(now) };
  const readings = active ? b.readings.map((r) => homeAppSensorReadingView(r, now, o)) : [];
  return {
    binding: b.binding,
    device: b.device,
    thisOne: b.thisOne,
    active,
    shares: fill(w.mine.sharesWith, {
      sensors: sensorsText(b.sensors, o),
      audience: b.audience === 'self' ? w.audience.self : w.audience.household,
    }),
    // A sharing that ran its term ended when it said; one stopped before that says only that it stopped.
    until: active
      ? fill(w.mine.until, { when: homeMoveInWhen(b.expires, at) })
      : Date.parse(b.expires) <= now
        ? fill(w.mine.ended, { when: homeMoveInWhen(b.expires, at) })
        : w.mine.stoppedEarly,
    readings,
    noReading: active && readings.length === 0 ? w.readings.none : null,
  };
}

/** The person's own sharings: this phone first, then the active ones, then those that ended. */
export function homeAppSensorMineView(
  out: Extract<AppSensorsOutput, { status: 'mine' }>,
  now: number,
  o: HomeViewOptions = {},
): HomeAppSensorBindingView[] {
  return out.bindings
    .map((b) => homeAppSensorBindingView(b, now, o))
    .sort((a, b) => Number(b.thisOne) - Number(a.thisOne) || Number(b.active) - Number(a.active));
}

/** This phone's own sharing while it holds now; null when it shares nothing, or it ended. */
export function homeAppSensorThisBinding(
  out: Extract<AppSensorsOutput, { status: 'mine' }> | null | undefined,
  now: number,
): AppSensorBinding | null {
  return out?.bindings.find((b) => b.thisOne && homeAppSensorActive(b, now)) ?? null;
}

export interface HomeAppSensorHouseholdView {
  phones: { key: string; title: string; readings: HomeAppSensorReadingView[]; noReading: string | null }[];
  more: string | null;
  none: string | null;
}

/** What people share with everyone: each phone by its person and name, with its readings current or not. */
export function homeAppSensorHouseholdView(
  out: Extract<AppSensorsOutput, { status: 'household' }>,
  now: number,
  o: HomeViewOptions = {},
): HomeAppSensorHouseholdView {
  const w = words(o);
  const phones = out.phones.map((p, i) => {
    const readings = p.readings.map((r) => homeAppSensorReadingView(r, now, o));
    return {
      key: `${p.person}:${i}`,
      title: fill(w.household.of, { device: p.device, name: p.name }),
      readings,
      noReading: readings.length === 0 ? w.readings.none : null,
    };
  });
  return {
    phones,
    more: out.more > 0 ? w.household.more(out.more, { count: out.more }) : null,
    none: phones.length === 0 && out.more === 0 ? w.household.none : null,
  };
}

/* What the phone measures ---------------------------------------------------------------------------------------- */

/** What the phone's own battery said: its level as a whole percent and whether it charges; null for what it didn't say. */
export interface HomePhoneBattery {
  percent: number | null;
  charging: boolean | null;
}

/** The readings a phone has from its battery, measured at `at`: only those it actually said, each a value it read. */
export function homeAppSensorMeasured(battery: HomePhoneBattery | null, at: Date): AppSensorReading[] {
  if (!battery) return [];
  const when = at.toISOString();
  const out: AppSensorReading[] = [];
  const p = battery.percent;
  if (typeof p === 'number' && Number.isInteger(p) && p >= 0 && p <= 100)
    out.push({ sensor: 'battery_level', percent: p, at: when });
  if (typeof battery.charging === 'boolean')
    out.push({ sensor: 'battery_charging', charging: battery.charging, at: when });
  return out;
}

/**
 * The report this phone sends for its own sharing, from what it measured now: only what the sharing grants, only while
 * it holds. Null when there is nothing to send.
 */
export function homeAppSensorReport(
  binding: AppSensorBinding | null,
  battery: HomePhoneBattery | null,
  now: number,
): AppSensorReport | null {
  if (!binding?.thisOne) return null;
  return appSensorReportInput(binding, homeAppSensorMeasured(battery, new Date(now)), now);
}

/** What a report's answer says: nothing new, sent, or why a reading wasn't kept. */
export function homeAppSensorReportText(
  out: Extract<AppSensorsOutput, { status: 'reported' }>,
  o: HomeViewOptions = {},
): string {
  const w = words(o);
  const ignored = out.ignored
    .filter((i) => i.why !== 'repeat' && i.why !== 'older')
    .map((i) => fill(w.ignoredLine, { sensor: w.sensors[i.sensor], why: w.ignored[i.why] }));
  return [out.kept.length > 0 ? w.kept : w.keptNothing, ...ignored].join(' ');
}

/** A refusal, in words. */
export function homeAppSensorRefusalText(why: AppSensorRefusal, o: HomeViewOptions = {}): string {
  return words(o).refused[why];
}
