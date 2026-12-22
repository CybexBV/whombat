/**
 * Whombat Home's automations and scenes as the apps show them (Home API 2.1; the design in
 * `docs/design-handoff/home-automations/`): a rule's row with its sentence, its last run and why, where it stands with
 * Home Assistant and what keeps it from working; the Automations tab's groups and counts, and its line of the move
 * while Home Assistant still runs some; a rule's page; and the line under a room's scene buttons. Pure: the web, the phone and the screens read the same
 * words. Inside, one of Home's own is a rule; people read “routine”.
 */
import { formatLocaleList, formatLocaleOf } from '@whombat/core/i18n';
import type { DeviceRow, Reading, RoomCard, SetBy } from '@whombat/home-api';
import {
  HOME_MAINTENANCE_MINOR,
  HOME_RULES_MINOR,
  HOME_UPDATE_CHANNEL_MINOR,
  type HomeApiVersion,
  type HomeRole,
  INCIDENT_ACKNOWLEDGE,
  type OwnWayIn,
  type RuleBody,
  type RuleDetail,
  type RuleDo,
  type RuleRow,
  type RuleRun,
  type RunSummary,
  type You,
} from '@whombat/home-api/v2';
import { clientTree } from '../i18n/catalog';
import { HOME_BOX_WORDS } from '../i18n/messages/homeBox';
import { HOME_RULES_WORDS } from '../i18n/messages/homeBoxRules';
import { HOME_MOVE_WORDS } from '../i18n/messages/homeMove';
import { formatHomeNumber, formatHomeReading } from './format';
import { homeInSeason, homeMonthAt, homeMonths, homeWholeDay } from './lightSteps';
import { homeMediaSceneWords, homeSceneMediaMissed, type SceneMediaOutcome } from './mediaScene';
import { homeRoutineWords } from './routinesPage';
import { type HomeViewOptions, homeClock, homeDayKey } from './when';

// A scene's player steps (2.40) are read beside its buttons, editor and press, through the same entry.
export * from './mediaScene';
// The one Routines page (2.13) is the same rules, folded by room.
export * from './routinesPage';
// A rule's burst (2.37) is read beside its row and page, through the same entry as every other rule view.
export * from './ruleBurst';

/** The automations' words, in the page's language. */
export function homeRulesWords(locale?: string | null) {
  return clientTree(locale, HOME_RULES_WORDS);
}
export type HomeRulesWords = ReturnType<typeof homeRulesWords>;

/**
 * Fills `{holes}`. The English lines put “the” before a device or value name, which reads wrong when the person's name
 * for it already starts with one or with where it is (“Under the cupboards”): that “the” goes.
 */
const fill = (text: string, vars: Record<string, string>) =>
  text
    .replace(/\{(\w+)\}/g, (all, key: string) => vars[key] ?? all)
    .replace(/\bthe (the|a|an|under|above|over|behind|beside|outside|inside|next to|by|on) /g, '$1 ');

/** Whether a Home box speaks rules and scenes: Home API 2 from the minor that brought them. */
export function homeRulesSpoken(api: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined): boolean {
  return !!api && api.major === 2 && api.minor >= HOME_RULES_MINOR;
}

/** Whether a Home box lets its owner choose the update channel (`updates.channel.set`, HOM-109): Home API 2.2 on. */
export function homeUpdateChannelSpoken(
  api: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined,
): boolean {
  return !!api && api.major === 2 && api.minor >= HOME_UPDATE_CHANNEL_MINOR;
}

/** Owner maintenance calls are available only on a direct session that negotiated Home API 2.10. */
export function homeMaintenanceSpoken(api: HomeApiVersion | null | undefined): boolean {
  return !!api && api.major === 2 && api.minor >= HOME_MAINTENANCE_MINOR;
}

/** Whether this role switches, deletes and switches over automations (and drafts them with an assistant). */
export function homeRulesMayChange(role: HomeRole | null | undefined): boolean {
  return role === 'owner' || role === 'admin';
}

/* Names ---------------------------------------------------------------------------------------------------------- */

/** How a rule's lines name what they read: each device, value and room by the names the Home box gives them. */
export interface HomeRuleNames {
  device(id: string): string | null;
  /** A value's own name (“Humidity”) and its device's (“Presence”). */
  value(id: string): { name: string; device: string | null; unit: string | null } | null;
  room(id: string): string | null;
  /** The room a device is in. */
  roomOf(device: string): string | null;
}

/** The names a rule's lines use, from the devices list and the rooms (what the tab reads anyway). */
export function homeRuleNames(
  devices: readonly Pick<DeviceRow, 'id' | 'name' | 'room' | 'roomName' | 'main' | 'more'>[],
  rooms: readonly Pick<RoomCard, 'id' | 'name'>[] = [],
): HomeRuleNames {
  const deviceNames = new Map<string, string>();
  const deviceRooms = new Map<string, string>();
  const values = new Map<string, { name: string; device: string | null; unit: string | null }>();
  const roomNames = new Map<string, string>();
  for (const r of rooms) roomNames.set(r.id, r.name);
  for (const d of devices) {
    deviceNames.set(d.id, d.name);
    if (d.room) {
      deviceRooms.set(d.id, d.room);
      if (d.roomName && !roomNames.has(d.room)) roomNames.set(d.room, d.roomName);
    }
    for (const v of [d.main, ...(d.more ?? [])]) {
      if (!v) continue;
      const unit = v.reading?.kind === 'number' ? v.reading.unit : null;
      values.set(v.id, { name: v.name, device: d.name, unit });
    }
  }
  return {
    device: (id) => deviceNames.get(id) ?? null,
    value: (id) => values.get(id) ?? null,
    room: (id) => roomNames.get(id) ?? null,
    roomOf: (device) => deviceRooms.get(device) ?? null,
  };
}

/** No names known: every line falls back to its general words. */
export const NO_RULE_NAMES: HomeRuleNames = {
  device: () => null,
  value: () => null,
  room: () => null,
  roomOf: () => null,
};

export interface HomeRulesOptions extends HomeViewOptions {
  /** The Home API 2 minor the Home box speaks: below 13 its words are the Automations tab's. Absent: today's. */
  minor?: number | null;
  /** The Home Assistant lines a list says once above its rows; a row whose line is one of them leaves it out. */
  haSaid?: ReadonlySet<HomeRuleHaShared>;
  names?: HomeRuleNames;
  /** The assistant who changes automations for this person (“Dusty”); null when they have none here. */
  agent?: string | null;
}

/** A name inside a sentence: its first letter small, unless the name starts with a short capital word (“KNX”). */
function inline(name: string): string {
  if (name.length > 1 && name[1] === name[1]?.toUpperCase() && /[A-Z]/.test(name[1] ?? '')) return name;
  return name.charAt(0).toLocaleLowerCase() + name.slice(1);
}

const deviceOfValue = (value: string) => value.slice(0, value.lastIndexOf('.'));

/* Times ---------------------------------------------------------------------------------------------------------- */

/** A run's moment in one of two sets of words: today, yesterday, a weekday within a week, else the date. */
function runWhen(
  iso: string,
  w: { today: string; yesterday: string; weekday: string; onDay: string },
  o: HomeViewOptions,
): string {
  const at = new Date(iso);
  const now = o.now ?? new Date();
  const time = homeClock(at, o);
  const tz = o.timeZone ? { timeZone: o.timeZone } : {};
  if (homeDayKey(at, o) === homeDayKey(now, o)) return fill(w.today, { time });
  const yesterday = new Date(now.getTime() - 86_400_000);
  if (homeDayKey(at, o) === homeDayKey(yesterday, o)) return fill(w.yesterday, { time });
  const days = (now.getTime() - at.getTime()) / 86_400_000;
  const locale = formatLocaleOf(o.locale);
  if (days > 0 && days < 6.5) {
    const day = new Intl.DateTimeFormat(locale, { weekday: 'long', ...tz }).format(at);
    return fill(w.weekday, { day, time });
  }
  const date = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'long', ...tz }).format(at);
  return fill(w.onDay, { date, time });
}

/** When a run was, as a run line says it: “at 13:05”, “yesterday at 16:24”, “Thursday at 16:42”, “on 2 December at …”. */
export function homeRunWhen(iso: string, o: HomeViewOptions = {}): string {
  return runWhen(iso, homeRulesWords(o.locale).run, o);
}

/**
 * When a run was, as an automation's page lists its runs beside their lines: “13:05”, “Yesterday 16:41”,
 * “Thursday 16:38”, “2 December 10:00”. It starts a line, so its first letter is a capital in every language.
 */
export function homeRunTime(iso: string, o: HomeViewOptions = {}): string {
  const text = runWhen(iso, homeRulesWords(o.locale).page.runTime, o);
  return text.charAt(0).toLocaleUpperCase(formatLocaleOf(o.locale)) + text.slice(1);
}

/** A day as the Home Assistant line says it: “9 December”. */
function dayText(iso: string, o: HomeViewOptions): string {
  return new Intl.DateTimeFormat(formatLocaleOf(o.locale), {
    day: 'numeric',
    month: 'long',
    ...(o.timeZone ? { timeZone: o.timeZone } : {}),
  }).format(new Date(iso));
}

/* The run line --------------------------------------------------------------------------------------------------- */

/** How a run went, as the mark beside its line shows it (never colour alone). */
export type HomeRunMark = 'done' | 'not_met' | 'partly' | 'failed' | 'paused' | 'never';

export interface HomeRunLineView {
  mark: HomeRunMark;
  text: string;
  /** Partly and didn't work take the amber words. */
  warn: boolean;
}

type RunReadingLike = RunSummary['because'] extends infer B
  ? B extends { reading: infer R }
    ? R
    : never
  : never;

function readingText(
  reading: RunReadingLike | Reading | null | undefined,
  o: HomeViewOptions,
): string | null {
  if (!reading) return null;
  if (reading.kind === 'sun') return `${Math.round(reading.degrees)}°`;
  return formatHomeReading(reading as Reading, o.locale);
}

/** A threshold as a person would say it: `15 °C`, `75 %`, `12.5 m/s`, without decimals it doesn't have. */
function thanText(than: number, unit: string | null, o: HomeViewOptions): string {
  if (unit === 'W' || unit === 'kWh')
    return formatHomeReading({ kind: 'number', value: than, unit } as Reading, o.locale);
  const number = formatHomeNumber(than, Number.isInteger(than) ? 0 : 1, o.locale);
  return unit ? `${number} ${unit}` : number;
}

/** Why a `when` started it, in a few words (“the sun came round to 201°”); null when there are none to say. */
function whyOfWhen(
  because: Extract<RunSummary['because'], { by: 'when' }>,
  o: HomeRulesOptions & RunAnswerOptions,
): { why: string } | { event: string } | null {
  const w = homeRulesWords(o.locale);
  const names = o.names ?? NO_RULE_NAMES;
  const when = because.when;
  switch (when.on) {
    case 'alert_answer': {
      // Who answered is never said: the run names only the answer, by the label the rule gave it.
      if (when.action === INCIDENT_ACKNOWLEDGE) return { event: w.run.atAcknowledge };
      const answer = o.answerLabel?.(when.incident, when.action) ?? null;
      return { event: answer ? fill(w.run.atAnswerNamed, { answer }) : w.run.atAnswer };
    }
    case 'time':
      return { event: w.run.atTime };
    case 'every':
      return { event: w.run.every(when.minutes) };
    case 'start':
      return { event: w.run.atStart };
    case 'sun': {
      const off = when.offset;
      if (off === 0) return { event: when.event === 'sunset' ? w.run.atSunset : w.run.atSunrise };
      const n = Math.abs(off);
      if (when.event === 'sunset') return { event: off > 0 ? w.run.afterSunset(n) : w.run.beforeSunset(n) };
      return { event: off > 0 ? w.run.afterSunrise(n) : w.run.beforeSunrise(n) };
    }
    case 'button': {
      // By its device's name, with the key's own where the device has several.
      const id = when.button.value;
      const key = names.value(id);
      const device = names.device(deviceOfValue(id)) ?? key?.device ?? null;
      const button = key && device && key.name !== device ? `${device} · ${key.name}` : (device ?? key?.name);
      return { event: button ? fill(w.run.atButton, { button }) : w.run.atSomeButton };
    }
    case 'mode':
    case 'presence':
    case 'alarm':
      return null;
    case 'value':
      break;
  }
  const test = when.test;
  const reading = because.reading;
  const sunDeg = reading?.kind === 'sun' ? `${Math.round(reading.degrees)}` : null;
  const forMinutes = (why: string) =>
    when.for && when.for >= 60 && test.is !== 'present'
      ? w.why.forMinutes(Math.round(when.for / 60), { why })
      : why;
  if (when.value === 'sun.azimuth' && (test.is === 'above' || test.is === 'below')) {
    const degrees = sunDeg ?? `${Math.round(test.than)}`;
    return { why: fill(because.part === 'until' ? w.why.sunPast : w.why.sunRound, { degrees }) };
  }
  if (when.value === 'sun.elevation' && (test.is === 'above' || test.is === 'below')) {
    const degrees = `${Math.round(test.than)}`;
    return { why: fill(test.is === 'above' ? w.why.sunUp : w.why.sunDown, { degrees }) };
  }
  const value = names.value(when.value);
  const device = names.device(deviceOfValue(when.value)) ?? value?.device ?? null;
  const room = names.room(names.roomOf(deviceOfValue(when.value)) ?? '');
  switch (test.is) {
    case 'above':
    case 'below': {
      if (!value) return { why: w.why.aValue };
      const r = readingText(reading, o);
      const than = thanText(test.than, value.unit, o);
      const text = fill(test.is === 'above' ? w.why.above : w.why.below, {
        value: inline(value.name),
        than,
        reading: r ?? than,
      });
      return { why: forMinutes(r ? text : text.replace(/\s*\([^)]*\)$/, '')) };
    }
    case 'present': {
      if (test.present)
        return { why: room ? fill(w.why.someone, { room: inline(room) }) : w.why.someoneThere };
      const minutes = Math.max(1, Math.round((when.for ?? 60) / 60));
      return { why: room ? w.why.nobody(minutes, { room: inline(room) }) : w.why.nobodyThere };
    }
    case 'on':
      if (!device) return { why: w.why.aValue };
      return { why: forMinutes(fill(test.on ? w.why.wentOn : w.why.wentOff, { device: inline(device) })) };
    case 'open':
      if (!device) return { why: w.why.aValue };
      return { why: forMinutes(fill(test.open ? w.why.opened : w.why.closed, { device: inline(device) })) };
    case 'state': {
      if (!value) return { why: w.why.aValue };
      const state = readingText(reading, o) ?? test.states.join(', ');
      return { why: forMinutes(fill(w.why.became, { value: inline(value.name), state: inline(state) })) };
    }
  }
}

/** Why a program acted (“sun to spare, 4.2 kW from the sun with the battery at 96 %”); null for a reason it can't say. */
function whyOfProgram(
  because: Extract<RunSummary['because'], { by: 'program' }>,
  o: HomeRulesOptions,
): string | null {
  const w = homeRulesWords(o.locale).program;
  const names = o.names ?? NO_RULE_NAMES;
  const figure = (test: (unit: string | null) => boolean) =>
    because.figures.find((f) => test(f.reading.kind === 'number' ? f.reading.unit : null));
  switch (because.reason) {
    case 'sun_to_spare': {
      const sun = figure((u) => u === 'W');
      const battery = figure((u) => u === '%');
      if (!sun || !battery) return w.sun_to_spare_short;
      return fill(w.sun_to_spare, {
        sun: readingText(sun.reading, o) ?? '',
        battery: readingText(battery.reading, o) ?? '',
      });
    }
    case 'cheap_hour': {
      const price = because.figures[0];
      const text = price ? readingText(price.reading, o) : null;
      return text ? fill(w.cheap_hour, { price: text }) : w.cheap_hour_short;
    }
    case 'rooms_ask_heat': {
      const rooms = [
        ...new Set(
          because.figures
            .map((f) => names.roomOf(deviceOfValue(f.value)))
            .map((r) => (r ? names.room(r) : null))
            .filter((r): r is string => !!r),
        ),
      ];
      if (rooms.length === 0) return w.rooms_ask_heat_short;
      const list = formatLocaleList(
        rooms.map((room) => fill(w.theRoom, { room })),
        o.locale,
      );
      return fill(w.rooms_ask_heat, { rooms: list });
    }
    default:
      return null;
  }
}

/** What didn't hold when it didn't act (“the garden door was open”). */
function whyNotMet(run: RunSummary, o: HomeRulesOptions): string {
  const w = homeRulesWords(o.locale).notMet;
  const names = o.names ?? NO_RULE_NAMES;
  const notMet = run.notMet;
  if (!notMet) return w.something;
  const cond = notMet.onlyIf;
  const reading = notMet.reading;
  switch (cond.if) {
    case 'any':
      return w.none;
    case 'sun':
      return cond.is === 'up' ? w.sunDown : w.sunUp;
    case 'time': {
      // From 2.32 a window may hold only in some months: the month it was is said first, as the day is.
      const month = homeMonthAt(run.at, o.timeZone);
      if (!homeInSeason(cond.months, month))
        return fill(w.month, { month: homeMonths(o.locale)[month - 1]?.long ?? String(month) });
      if (cond.days) {
        const day = new Intl.DateTimeFormat(formatLocaleOf(o.locale), {
          weekday: 'long',
          ...(o.timeZone ? { timeZone: o.timeZone } : {}),
        }).format(new Date(run.at));
        const key = new Intl.DateTimeFormat('en', {
          weekday: 'short',
          ...(o.timeZone ? { timeZone: o.timeZone } : {}),
        })
          .format(new Date(run.at))
          .toLowerCase()
          .slice(0, 3);
        if (!cond.days.includes(key as (typeof cond.days)[number])) return fill(w.day, { day });
      }
      // A whole day fails only on its days or months, said above.
      if (homeWholeDay(cond)) return w.something;
      return fill(w.outsideTimes, { from: cond.from, to: cond.to });
    }
    case 'mode':
    case 'presence':
    case 'alarm':
      return w.something;
    case 'value':
      break;
  }
  const test = cond.test;
  const than = test.is === 'above' || test.is === 'below' ? `${Math.round(test.than)}` : '';
  if (cond.value === 'sun.elevation' && (test.is === 'above' || test.is === 'below'))
    return fill(test.is === 'above' ? w.sunLow : w.sunHigh, { than });
  if (cond.value === 'sun.azimuth' && (test.is === 'above' || test.is === 'below'))
    return fill(test.is === 'below' ? w.sunPast : w.sunNotYet, { than });
  const value = names.value(cond.value);
  const device = names.device(deviceOfValue(cond.value)) ?? value?.device ?? null;
  switch (test.is) {
    case 'above':
    case 'below': {
      if (!value) return w.something;
      const r = readingText(reading, o);
      return fill(test.is === 'above' ? w.wasAbove : w.wasBelow, {
        value: inline(value.name),
        reading: r ?? '',
        than: thanText(test.than, value.unit, o),
      });
    }
    case 'open': {
      if (!device) return w.something;
      const open = reading?.kind === 'open' ? reading.open : !test.open;
      return fill(open ? w.wasOpen : w.wasClosed, { device: inline(device) });
    }
    case 'on': {
      if (!device) return w.something;
      const on = reading?.kind === 'on' ? reading.on : !test.on;
      return fill(on ? w.wasOn : w.wasOff, { device: inline(device) });
    }
    case 'present': {
      const present = reading?.kind === 'presence' ? reading.present : !test.present;
      return present ? w.someone : w.nobody;
    }
    case 'state': {
      if (!value) return w.something;
      return fill(w.wasState, { value: inline(value.name), reading: inline(readingText(reading, o) ?? '') });
    }
  }
}

type RunSentRow = RuleRun['sent'][number];

/** A step the Home box left out because a scene from Home Assistant never sets it (from Home API 2.17). */
const leftOutOfScene = (s: RunSentRow) => s.state === 'refused' && s.refused === 'not_for_scenes';

/** Some of a run's devices: each once (`ids`), and those with a name named (“the right blind”). */
interface RunDevices {
  ids: Set<string>;
  named: string[];
}

/**
 * The devices of the steps `pick` takes, leaving out those `told` names already; none without what the run sent. With
 * `some`, devices without a name are said as “some of it”.
 */
function runDevices(
  run: RunSummary | RuleRun,
  o: HomeRulesOptions,
  pick: (s: RunSentRow) => boolean,
  told?: RunDevices,
  some = false,
): RunDevices {
  if (!('sent' in run)) return { ids: new Set(), named: [] };
  const w = homeRulesWords(o.locale);
  const names = o.names ?? NO_RULE_NAMES;
  const ids = new Set(run.sent.filter(pick).map((s) => s.device));
  for (const id of told?.ids ?? []) ids.delete(id);
  const known = [...new Set([...ids].map((id) => names.device(id)).filter((n): n is string => !!n))];
  const named = known.map((device) => fill(w.run.theDevice, { device: inline(device) }));
  if (some && [...ids].some((id) => !names.device(id))) named.push(w.scenes.someOfIt);
  return { ids, named };
}

/** The devices a run sent to that didn't arrive, named (“the right blind”); empty without what it sent. */
function notArrived(run: RunSummary | RuleRun, o: HomeRulesOptions, told?: RunDevices): string[] {
  return runDevices(
    run,
    o,
    (s) => (s.state === 'not_confirmed' || s.state === 'refused') && !leftOutOfScene(s),
    told,
  ).named;
}

/**
 * Why a run went partly or didn't work when it left a step out of a scene from Home Assistant: what Home left out, then
 * what didn't report back (a device with both is told once, as left out); null when it left nothing out.
 */
function leftOutWhy(run: RunSummary | RuleRun, o: HomeRulesOptions): string | null {
  // A step left out is said even when its device has no name, so it never reads as one that didn't arrive.
  const left = runDevices(run, o, leftOutOfScene, undefined, true);
  if (!left.named.length) return null;
  const w = homeRulesWords(o.locale).run;
  const late = notArrived(run, o, left);
  const devices = formatLocaleList(left.named, o.locale);
  return late.length
    ? fill(w.leftOutAndLate, { notSet: devices, late: formatLocaleList(late, o.locale) })
    : fill(w.leftOut, { devices });
}

/** What a run line may know of the rule's own alerts: the label of an answer that started a run. */
interface RunAnswerOptions {
  answerLabel?: (incident: string, action: string) => string | null;
}

/**
 * The labels of a rule's own answers by alert and answer, for the lines of the runs they started: the first label a
 * message of that alert gives it.
 */
export function homeRuleAnswerLabels(body: RuleBody): (incident: string, action: string) => string | null {
  const labels = new Map<string, string>();
  if (body.kind === 'steps')
    for (const step of [...body.do, ...(body.until?.do ?? [])]) {
      if (step.do !== 'notify' || !step.incident) continue;
      for (const a of step.incident.actions) {
        const key = `${step.incident.key}\u0000${a.id}`;
        if (!labels.has(key)) labels.set(key, a.label);
      }
    }
  return (incident, action) => labels.get(`${incident}\u0000${action}`) ?? null;
}

/** A rule's run in one line: what started it and what it read, or what didn't hold; how it went as its mark. */
export function homeRunLine(
  run: RunSummary | RuleRun | null,
  o: HomeRulesOptions &
    RunAnswerOptions & {
      /** Without its time, for an automation's page, which lists the time beside it: “Ran: the sun came round to 201°.” */
      bare?: boolean;
    } = {},
): HomeRunLineView {
  const w = homeRulesWords(o.locale).run;
  if (!run) return { mark: 'never', text: w.never, warn: false };
  const when = o.bare ? '' : homeRunWhen(run.at, o);
  // Without its time the words lose the time's place with the space before it: “Ran {when}: …” reads “Ran: …”.
  const t = (template: string) => (o.bare ? template.replace(/\s*\{when\}/, '') : template);
  switch (run.outcome) {
    case 'paused':
      return { mark: 'paused', text: fill(t(w.paused), { when }), warn: false };
    case 'rehearsal':
      return { mark: 'not_met', text: fill(t(w.rehearsal), { when }), warn: false };
    case 'not_met':
      return { mark: 'not_met', text: fill(t(w.notMet), { when, why: whyNotMet(run, o) }), warn: false };
    case 'partly': {
      const devices = notArrived(run, o);
      const why =
        leftOutWhy(run, o) ??
        (devices.length ? fill(w.notReported, { devices: formatLocaleList(devices, o.locale) }) : null);
      const text = why ? fill(t(w.partly), { when, why }) : fill(t(w.partlyNoWhy), { when });
      return { mark: 'partly', text, warn: true };
    }
    case 'failed': {
      const left = leftOutWhy(run, o);
      if (left) return { mark: 'failed', text: fill(t(w.failed), { when, why: left }), warn: true };
      const devices = notArrived(run, o);
      const first = devices[0];
      const text = first
        ? fill(t(w.failed), { when, why: fill(w.notAnswered, { device: first.replace(/^the /, '') }) })
        : fill(t(w.failedNoWhy), { when });
      return { mark: 'failed', text, warn: true };
    }
    case 'done':
      break;
  }
  const because = run.because;
  const undo = because.by === 'when' && because.part === 'until';
  if (because.by === 'program') {
    const why = whyOfProgram(because, o);
    return {
      mark: 'done',
      text: why ? fill(t(w.ran), { when, why }) : fill(t(w.ranNoWhy), { when }),
      warn: false,
    };
  }
  const said = whyOfWhen(because, o);
  let text: string;
  if (!said) text = fill(t(undo ? w.undidNoWhy : w.ranNoWhy), { when });
  else if ('event' in said) text = fill(t(undo ? w.undidAt : w.ranAt), { when, event: said.event });
  else text = fill(t(undo ? w.undid : w.ran), { when, why: said.why });
  return { mark: 'done', text, warn: false };
}

/* Home Assistant ------------------------------------------------------------------------------------------------- */

/** How long “just now” lasts after Home switched Home Assistant's version off. */
const JUST_NOW_MS = 2 * 60_000;

/** The Home Assistant lines many rules can share: it can't be read now, or it still runs its own version. */
export type HomeRuleHaShared = 'unknown' | 'stillRuns';

/** Which of those lines a rule has; null for a line of its own, or none. */
export function homeRuleHaShared(row: Pick<RuleRow, 'on' | 'takesOver'>): HomeRuleHaShared | null {
  const takes = row.takesOver;
  if (takes.some((c) => c.state === 'unknown')) return 'unknown';
  const still = row.on
    ? takes.some((c) => c.state === 'on')
    : takes.length > 0 && !takes.every((c) => c.state === 'off');
  return still ? 'stillRuns' : null;
}

/** Where a rule stands with Home Assistant, in one line; null when it takes nothing over. */
export function homeRuleHaLine(
  row: Pick<RuleRow, 'on' | 'takesOver'>,
  o: HomeRulesOptions & { switching?: 'on' | 'off' | null } = {},
): string | null {
  const w = homeRulesWords(o.locale).ha;
  if (o.switching === 'on') return w.switchingOff;
  if (o.switching === 'off') return w.switchingOn;
  const takes = row.takesOver;
  if (takes.length === 0) return null;
  const shared = homeRuleHaShared(row);
  if (shared) return w[shared];
  if (row.on) {
    const at = takes
      .map((c) => c.switched?.at)
      .filter((x): x is string => !!x)
      .sort()
      .at(-1);
    const now = o.now ?? new Date();
    if (at && now.getTime() - new Date(at).getTime() < JUST_NOW_MS) return w.tookNow;
    const day = at ? dayText(at, o) : null;
    if (!day) return w.tookNow;
    return takes.length > 1 ? fill(w.tookMany, { count: String(takes.length), day }) : fill(w.took, { day });
  }
  return w.offBoth;
}

/* Problems ------------------------------------------------------------------------------------------------------- */

/** What keeps a rule from doing what it says, with what to do; null when nothing does. */
export function homeRuleProblemNote(
  row: Pick<RuleRow, 'problem' | 'takesOver'>,
  o: HomeRulesOptions = {},
): string | null {
  const w = homeRulesWords(o.locale).note;
  const problem = row.problem;
  if (!problem) return null;
  const agent = o.agent ?? w.yourAssistant;
  switch (problem.problem) {
    case 'needs_place':
      return w.needsPlace;
    case 'device_gone':
      return fill(w.deviceGone, { agent });
    case 'not_controllable': {
      const value = (o.names ?? NO_RULE_NAMES).value(problem.value);
      const name = value ? (value.device ? `${value.device} ${inline(value.name)}` : value.name) : null;
      return fill(w.notControllable, { agent, value: name ?? problem.value });
    }
    case 'scene_gone':
      return fill(w.sceneGone, { agent });
    case 'counterpart': {
      const name = row.takesOver.find((c) => c.entity === problem.entity)?.name ?? problem.entity;
      return fill(w.counterpart[problem.why], { name });
    }
    case 'room_gone':
      return w.roomGone;
    case 'button_gone':
      return w.buttonGone;
    case 'person_gone':
      return null;
  }
}

/** Whether a rule needs a look: Home handed it back and Home Assistant hasn't taken it yet. */
export function homeRuleNeedsLook(row: Pick<RuleRow, 'problem'>): boolean {
  return row.problem?.problem === 'counterpart';
}

/* A row ---------------------------------------------------------------------------------------------------------- */

export interface HomeRuleRowView {
  rule: string;
  name: string;
  says: string;
  on: boolean;
  /** The rooms under the name when it acts in several. */
  where: string | null;
  run: HomeRunLineView;
  ha: string | null;
  note: string | null;
  /** The switch's accessible name: the automation's. */
  switchLabel: string;
}

export function homeRuleRowView(
  row: RuleRow,
  o: HomeRulesOptions & { switching?: 'on' | 'off' | null; failed?: boolean } = {},
): HomeRuleRowView {
  const w = homeRulesWords(o.locale);
  const names = o.names ?? NO_RULE_NAMES;
  const rooms = row.rooms.map((r) => names.room(r)).filter((n): n is string => !!n);
  // While its switch waits, the line says what Home Assistant is asked to do, which no other row says.
  const shared = o.switching ? null : homeRuleHaShared(row);
  return {
    rule: row.rule,
    name: row.name,
    says: row.says,
    on: row.on,
    where: row.rooms.length > 1 && rooms.length ? formatLocaleList(rooms, o.locale) : null,
    run: homeRunLine(row.lastRun, o),
    ha: shared && o.haSaid?.has(shared) ? null : homeRuleHaLine(row, o),
    note: o.failed ? w.note.notTaken : homeRuleProblemNote(row, o),
    switchLabel: row.name,
  };
}

/* The tab -------------------------------------------------------------------------------------------------------- */

export type HomeRulesShow = 'all' | 'on' | 'off';

export interface HomeRulesGroup {
  /** `home`, `several`, or the room's id. */
  key: string;
  title: string;
  rules: RuleRow[];
}

export interface HomeRulesTabView {
  counts: { all: number; on: number; off: number };
  groups: HomeRulesGroup[];
  /** Nothing matches the search or the chosen switch. */
  empty: boolean;
}

/** Whether a rule matches a search: its name or its sentence. */
function matches(row: RuleRow, find: string, locale?: string | null): boolean {
  const q = find.trim().toLocaleLowerCase(formatLocaleOf(locale));
  if (!q) return true;
  return `${row.name} ${row.says}`.toLocaleLowerCase(formatLocaleOf(locale)).includes(q);
}

/**
 * The tab's groups: Whole home (no rooms), Several rooms (two or more), then each room in Rooms' order, by name inside
 * a group. The counts are the search's, before the switch filter, so All · On · Off always add up.
 */
export function homeRulesTabView(
  rules: readonly RuleRow[],
  options: HomeRulesOptions & { show?: HomeRulesShow; find?: string; roomOrder?: readonly string[] } = {},
): HomeRulesTabView {
  const w = homeRulesWords(options.locale).tab;
  const names = options.names ?? NO_RULE_NAMES;
  const found = rules.filter((r) => matches(r, options.find ?? '', options.locale));
  const counts = {
    all: found.length,
    on: found.filter((r) => r.on).length,
    off: found.filter((r) => !r.on).length,
  };
  const show = options.show ?? 'all';
  const shown = found.filter((r) => show === 'all' || (show === 'on' ? r.on : !r.on));
  const order = options.roomOrder ?? [];
  const byName = (a: RuleRow, b: RuleRow) => a.name.localeCompare(b.name, formatLocaleOf(options.locale));
  const groups: HomeRulesGroup[] = [];
  const home = shown.filter((r) => r.rooms.length === 0).sort(byName);
  if (home.length) groups.push({ key: 'home', title: w.wholeHome, rules: home });
  const several = shown.filter((r) => r.rooms.length > 1).sort(byName);
  if (several.length) groups.push({ key: 'several', title: w.severalRooms, rules: several });
  const single = shown.filter((r) => r.rooms.length === 1);
  const roomIds = [...new Set(single.map((r) => r.rooms[0] as string))].sort((a, b) => {
    const ia = order.indexOf(a);
    const ib = order.indexOf(b);
    return (ia < 0 ? 1e6 : ia) - (ib < 0 ? 1e6 : ib) || a.localeCompare(b);
  });
  for (const room of roomIds)
    groups.push({
      key: room,
      title: names.room(room) ?? room,
      rules: single.filter((r) => r.rooms[0] === room).sort(byName),
    });
  return { counts, groups, empty: shown.length === 0 };
}

/**
 * The list's closing line, by who reads it and whether they have an assistant here. Owners and admins change a
 * routine themselves with Edit and New routine, so the line never says an assistant is needed for it.
 */
export function homeRulesClosing(
  role: HomeRole | null | undefined,
  agent: string | null,
  _home: string,
  o: HomeViewOptions & Pick<HomeRulesOptions, 'minor'> = {},
): string {
  const w = homeRoutineWords(o.locale, o.minor).tab;
  if (!homeRulesMayChange(role)) return `${w.closing} ${w.closingEditorMember}`;
  if (agent) return `${w.closing} ${fill(w.closingEditorAgent, { agent })}`;
  return `${w.closing} ${w.closingEditor}`;
}

/* Where the automations Home brought in stand -------------------------------------------------------------------- */

/**
 * Where a Home Assistant automation Home brought in stands: Home runs it, it needs a look, Home Assistant still runs
 * it, or neither does.
 */
export type HomeRulesStand = 'taken' | 'look' | 'still' | 'both';

function standOf(row: RuleRow, state: 'on' | 'off' | 'unknown'): HomeRulesStand {
  if (homeRuleNeedsLook(row)) return 'look';
  if (row.on) return state === 'on' ? 'still' : 'taken';
  return state === 'off' ? 'both' : 'still';
}

/** How many Home Assistant automations Home brought in (one per counterpart), and where they stand. */
export function homeRulesStanding(rules: readonly RuleRow[]): {
  total: number;
  counts: Record<HomeRulesStand, number>;
} {
  const counts: Record<HomeRulesStand, number> = { taken: 0, look: 0, still: 0, both: 0 };
  let total = 0;
  for (const rule of rules)
    for (const c of rule.takesOver) {
      counts[standOf(rule, c.state)] += 1;
      total += 1;
    }
  return { total, counts };
}

export interface HomeRulesMoveLineView {
  /** The move's own name: Migrate from Home Assistant. */
  title: string;
  line: string;
  /** “1 needs a look.”; null when none does. */
  look: string | null;
  counts: Record<HomeRulesStand, number>;
  /** The bar's figures as its label. */
  barLabel: string;
  /** Open, into the move; null for a member, whose move it isn't. */
  open: string | null;
}

/**
 * The Automations tab's line of the move while Home Assistant still runs an automation Home brought in, or one needs
 * a look; null once neither. Open goes to the move, which takes everything over in its order.
 */
export function homeRulesMoveLine(
  rules: readonly RuleRow[],
  o: HomeViewOptions & { role?: HomeRole | null } = {},
): HomeRulesMoveLineView | null {
  const { total, counts } = homeRulesStanding(rules);
  if (total === 0 || (counts.still === 0 && counts.look === 0)) return null;
  const w = homeRulesWords(o.locale).card;
  const move = clientTree(o.locale, HOME_MOVE_WORDS);
  return {
    title: move.kick,
    line: w.line(total, { taken: String(counts.taken), still: String(counts.still) }),
    look: counts.look ? w.look(counts.look) : null,
    counts,
    barLabel: fill(w.barLabel, {
      taken: String(counts.taken),
      look: String(counts.look),
      still: String(counts.still),
      both: String(counts.both),
    }),
    open: homeRulesMayChange(o.role) ? move.open : null,
  };
}

/* Who set it ----------------------------------------------------------------------------------------------------- */

/** Who did something, as a person reads it: a person or screen by name, an automation by its own, or Home. */
export function whoName(by: SetBy, o: HomeViewOptions = {}): string {
  if (by.who === 'person') return by.name;
  if (by.who === 'screen') return by.name ?? clientTree(o.locale, HOME_BOX_WORDS).control.aScreen;
  const w = homeRulesWords(o.locale).who;
  return by.rule ? fill(w.rule, { name: by.name }) : w.home;
}

/* An automation's page ------------------------------------------------------------------------------------------- */

export interface HomeRuleSentView {
  text: string;
  /** The same words with the value it sent left as `{wanted}`, for a page that draws the figure apart (in mono). */
  lead: string;
  wanted: string;
  state: string;
  warn: boolean;
}

export interface HomeRulePageRunView extends HomeRunLineView {
  run: string;
  sent: HomeRuleSentView[];
  /** Its time, for the column beside the line: “13:05”, “Yesterday 16:41”. */
  time: string;
  /** The line without its time, beside that column: “Ran: the sun came round to 201°.” */
  said: string;
}

/** From 2.30: one of a rule's messages that is an incident alert, as its page lists it. */
export interface HomeRuleAlertView {
  /** Its place in the rule (`do.0`, `until.do.1`). */
  at: string;
  title: string;
  /** What it does and whom it goes to: “Opens an alert · To admins and the owner”. */
  line: string;
  /** Its quiet hours, least role and how long answers work: “comes through quiet hours · only admins and the owner”. */
  detail: string;
  /** The answers it offers, “Acknowledge” first; null for a resolution, which offers none. */
  answers: string | null;
}

export interface HomeRulePageView {
  where: string;
  made: string;
  runs: HomeRulePageRunView[];
  /** From 2.30: its incident alerts, in the order they come; empty for a rule without. */
  alerts: HomeRuleAlertView[];
  takesOver: { entity: string; name: string; state: string }[];
  sets: { value: string; device: string; text: string }[];
  settings: { word: string; name: string; value: string; range: string }[];
  settingsSub: string;
  /** What Delete asks. */
  deleteAsk: string;
  deleteNote: string;
}

function controlValueText(value: unknown, o: HomeViewOptions): string {
  if (typeof value === 'boolean') return formatHomeReading({ kind: 'on', on: value }, o.locale);
  if (typeof value === 'number')
    return formatHomeReading({ kind: 'number', value, unit: '%' }, o.locale).replace(/\s*%$/, '');
  if (
    value &&
    typeof value === 'object' &&
    'hue' in value &&
    'saturation' in value &&
    typeof value.hue === 'number' &&
    typeof value.saturation === 'number'
  ) {
    return formatHomeReading({ kind: 'colour', hue: value.hue, saturation: value.saturation }, o.locale);
  }
  return String(value);
}

export function homeRulePageView(
  detail: RuleDetail,
  o: HomeRulesOptions & { runs?: readonly (RunSummary | RuleRun)[] } = {},
): HomeRulePageView {
  const w = homeRulesWords(o.locale);
  const names = o.names ?? NO_RULE_NAMES;
  const rooms = detail.rooms.map((r) => names.room(r) ?? r);
  // The rule's five newest unless the page read more (Show all runs).
  const runs = o.runs ?? detail.runs.slice(0, 5);
  const sentOf = (run: RunSummary | RuleRun): HomeRuleSentView[] =>
    'sent' in run
      ? run.sent.map((s) => {
          const value = names.value(s.value);
          const state = leftOutOfScene(s)
            ? w.page.leftOut
            : s.state === 'refused'
              ? w.page.sentState.refused
              : (w.page.sentState[s.state] ?? s.state);
          const lead = fill(w.page.sent, {
            device: names.device(s.device) ?? s.device,
            value: value ? inline(value.name) : s.value,
          });
          const wanted = formatHomeReading(s.wanted, o.locale);
          return {
            text: fill(lead, { wanted }),
            lead,
            wanted,
            state,
            warn: s.state === 'refused' || s.state === 'not_confirmed',
          };
        })
      : [];
  // From 2.8 a run also says how each of its phone messages went. The count is of phones the push was handed to,
  // never of phones it arrived on; when some were and others weren't, it says both.
  const notifiedOf = (run: RunSummary | RuleRun): HomeRuleSentView[] =>
    'notified' in run && run.notified
      ? run.notified.map((m) => {
          const wanted = `“${m.title}”`;
          const lead = w.page.notified;
          const reached = w.page.notifiedReached(m.reached);
          const why = m.why ? w.page.notifiedWhy[m.why] : null;
          const state = !why ? reached : m.reached > 0 ? fill(w.page.notifiedPartly, { reached, why }) : why;
          return { text: fill(lead, { wanted }), lead, wanted, state, warn: m.why !== null };
        })
      : [];
  const answerLabel = homeRuleAnswerLabels(detail.body);
  const program = detail.body.kind === 'program' ? detail.body.program : null;
  const counterparts = detail.takesOver;
  const first = counterparts[0];
  return {
    where: rooms.length ? formatLocaleList(rooms, o.locale) : w.page.wholeHome,
    made: fill(w.page.made, { name: detail.made.by, day: dayText(detail.made.at, o) }),
    runs: runs.map((run) => ({
      ...homeRunLine(run, { ...o, answerLabel }),
      run: run.run,
      sent: [...sentOf(run), ...notifiedOf(run)],
      time: homeRunTime(run.at, o),
      said: homeRunLine(run, { ...o, answerLabel, bare: true }).text,
    })),
    alerts: homeRuleAlertsView(detail.body, o),
    takesOver: counterparts.map((c) => ({
      entity: c.entity,
      name: c.name,
      state:
        c.state === 'unknown'
          ? w.page.unknownThere
          : c.state === 'on'
            ? w.page.onThere
            : c.switched?.to === 'off'
              ? fill(w.page.offSince, { day: dayText(c.switched.at, o), name: whoName(c.switched.by, o) })
              : w.page.offThere,
    })),
    sets: detail.sets.map((v) => {
      const value = names.value(v);
      const device = deviceOfValue(v);
      const deviceName = names.device(device) ?? value?.device ?? device;
      return { value: v, device, text: value ? `${deviceName} · ${value.name}` : deviceName };
    }),
    settings: detail.settings.map((s) => {
      const range = s.range;
      let text: string;
      let value = controlValueText(s.value, o);
      if (range.kind === 'number') {
        const n = (v: number) => formatHomeReading({ kind: 'number', value: v, unit: range.unit }, o.locale);
        text = fill(w.page.range, { min: n(range.min), max: n(range.max), step: n(range.step) });
        if (typeof s.value === 'number') value = n(s.value);
      } else if (range.kind === 'on' || range.kind === 'open') text = w.page.onOrOff;
      else if (range.kind === 'state') text = range.states.join(', ');
      else text = '0–360° · 0–100 %';
      return { word: s.word, name: s.name, value, range: text };
    }),
    settingsSub: program === 'floor_heating_demand' ? w.page.settingsSubHeat : w.page.settingsSub,
    deleteAsk:
      counterparts.length === 0
        ? fill(w.page.deleteAskNone, { name: detail.name })
        : counterparts.length === 1 && first
          ? fill(w.page.deleteAsk, { name: detail.name, counterpart: first.name })
          : fill(w.page.deleteAskMany, { name: detail.name, count: String(counterparts.length) }),
    deleteNote: counterparts.length ? w.page.deleteNote : w.page.deleteNoteNone,
  };
}

/** How long an alert's answers work, as a person says it: “30 minutes”, “2 hours”. */
function alertTime(seconds: number, o: HomeViewOptions): string {
  const w = homeRulesWords(o.locale).page;
  if (seconds >= 3600 && seconds % 3600 === 0) return w.alertHours(seconds / 3600);
  return w.alertMinutes(Math.max(1, Math.round(seconds / 60)));
}

/**
 * A rule's incident alerts in plain words (2.30), from the rule as the Home box keeps it: so a person reads every part
 * of each alert even where the app can't change it, such as on a rule an older app may only read.
 */
export function homeRuleAlertsView(body: RuleBody, o: HomeViewOptions = {}): HomeRuleAlertView[] {
  if (body.kind !== 'steps') return [];
  const w = homeRulesWords(o.locale).page;
  const steps: [string, readonly RuleDo[]][] = [
    ['do', body.do],
    ['until.do', body.until?.do ?? []],
  ];
  const out: HomeRuleAlertView[] = [];
  for (const [part, list] of steps)
    list.forEach((step, n) => {
      if (step.do !== 'notify' || !step.incident) return;
      const i = step.incident;
      const to =
        'people' in step.to
          ? w.alertTo.people(step.to.people.length)
          : i.roles
            ? fill(w.alertTo.roles, {
                roles: formatLocaleList(
                  i.roles.map((r) => w.alertRoles[r]),
                  o.locale,
                ),
              })
            : w.alertTo.everyone;
      const detail = [
        w.alertQuiet[i.quiet],
        ...(i.minRole === 'member' ? [] : [w.alertLeast[i.minRole]]),
        fill(w.alertExpires, { time: alertTime(i.expiresInS, o) }),
      ];
      const answers =
        i.change === 'resolved'
          ? null
          : fill(w.alertAnswers, {
              answers: formatLocaleList(
                [
                  w.alertAcknowledge,
                  ...i.actions.map((a) =>
                    a.minRole && a.minRole !== 'member'
                      ? fill(w.alertAnswerRole[a.minRole], { answer: a.label })
                      : a.label,
                  ),
                ],
                o.locale,
              ),
            });
      out.push({
        at: `${part}.${n}`,
        title: step.title,
        line: `${w.alertChange[i.change]} · ${to}`,
        detail: detail.join(' · '),
        answers,
      });
    });
  return out;
}

/** The line under a program's settings, by who reads it. */
export function homeRuleSettingsLine(
  role: HomeRole | null | undefined,
  agent: string | null,
  home: string,
  o: HomeViewOptions = {},
): string {
  const w = homeRulesWords(o.locale).page;
  if (!homeRulesMayChange(role)) return w.settingsMember;
  return agent ? fill(w.settingsAgent, { agent }) : fill(w.settingsNoAgent, { home });
}

/* Scenes --------------------------------------------------------------------------------------------------------- */

export interface HomeSceneOutcome {
  outcome: 'confirmed' | 'on_its_way' | 'partly';
  values: { value: string; outcome: 'confirmed' | 'on_its_way' | 'not_confirmed' | 'refused' }[];
  /** From 2.40: how each player step went, in order (`scenes.apply`'s `media`). */
  media?: readonly Pick<SceneMediaOutcome, 'index' | 'player' | 'status' | 'why' | 'uncertain'>[];
}

export interface HomeSceneLineView {
  text: string;
  warn: boolean;
  /** How long it stays, in ms; null until the next press. */
  clearAfterMs: number | null;
}

/** How long “Dinner is set.” stays under the buttons. */
export const HOME_SCENE_SET_MS = 5_000;

/**
 * The line under a room's scene buttons after a press, and the note a dashboard's scene button leaves. A press that
 * went partly says what the Home box didn't set (it refused or left out those values) apart from what didn't report
 * back, by name, and one where nothing was set says so. From 2.40 it says which players' steps didn't go and which may
 * have acted, by name, with the reason they share when it is one a person can act on (they ask first, they wait for
 * approval, they aren't connected, control is off). `nameOf` names a value (else its device's name) and, where
 * `player` doesn't, a player by its key; `most` names at most that many of each, the rest counted.
 */
export function homeSceneLine(
  scene: string,
  result: HomeSceneOutcome | { paused: true } | { failed: true },
  o: HomeRulesOptions & {
    nameOf?: (value: string) => string | null;
    player?: (player: string) => string | null;
    most?: number;
  } = {},
): HomeSceneLineView {
  const w = homeRulesWords(o.locale).scenes;
  if ('paused' in result) return { text: w.paused, warn: false, clearAfterMs: HOME_SCENE_SET_MS };
  if ('failed' in result) return { text: fill(w.failed, { scene }), warn: true, clearAfterMs: null };
  const names = o.names ?? NO_RULE_NAMES;
  const media = result.media ?? [];
  if (result.outcome === 'confirmed')
    return { text: fill(w.set, { scene }), warn: false, clearAfterMs: HOME_SCENE_SET_MS };
  if (result.outcome === 'on_its_way') {
    const moving = result.values.filter((v) => v.outcome === 'on_its_way');
    const blinds =
      moving.length > 0 &&
      moving.every((v) => /blind|position|closed/i.test(v.value)) &&
      !media.some((m) => m.status === 'sent');
    return {
      text: fill(blinds ? w.onItsWay : w.onItsWayOther, { scene }),
      warn: false,
      clearAfterMs: HOME_SCENE_SET_MS,
    };
  }
  const run = homeRulesWords(o.locale).run;
  const nameOf = o.nameOf ?? ((value: string) => names.device(deviceOfValue(value)));
  const notSet = sceneMissed(result.values, 'refused', nameOf);
  // A device of which one value wasn't set and another didn't report back is told once, as not set.
  const late = sceneMissed(result.values, 'not_confirmed', nameOf, notSet);
  const list = (missed: SceneMissed): string | null => {
    if (!missed.names.length) return null;
    const most = Math.max(1, o.most ?? missed.names.length);
    const shown = missed.names
      .slice(0, most)
      .map((device) => fill(run.theDevice, { device: inline(device) }));
    const more = missed.names.length - shown.length + missed.unnamed.size;
    return formatLocaleList(more > 0 ? [...shown, fill(w.more, { count: String(more) })] : shown, o.locale);
  };
  const players = sceneMediaLine(scene, result, {
    ...o,
    name: (player) => o.player?.(player) ?? o.nameOf?.(player) ?? null,
    the: (name) => fill(run.theDevice, { device: inline(name) }),
  });
  const valuesWent = !notSet.any && !late.any;
  if (players && valuesWent) return { text: players.alone, warn: true, clearAfterMs: null };
  const notSetList = list(notSet);
  const lateList = list(late);
  let text: string;
  if (!notSet.any)
    text = lateList ? fill(w.partly, { scene, devices: lateList }) : fill(w.partlyNoNames, { scene });
  // A press whose player steps went (or may have acted) is partly set, even with none of its values set.
  else if (result.values.every((v) => v.outcome === 'refused') && !media.some(stepWent))
    text = notSetList ? fill(w.notSet, { scene, devices: notSetList }) : fill(w.notSetNoNames, { scene });
  else if (!late.any)
    text = notSetList
      ? fill(w.partlyNotSet, { scene, devices: notSetList })
      : fill(w.partlyNotSetNoNames, { scene });
  else if (!notSetList && !lateList) text = fill(w.partlyBothNoNames, { scene });
  else
    text = fill(w.partlyBoth, {
      scene,
      notSet: notSetList ?? w.someOfIt,
      late: lateList ?? w.someOfIt,
    });
  return { text: players ? `${text} ${players.after}` : text, warn: true, clearAfterMs: null };
}

/**
 * What a press's player steps add to its line, or null when they all went: `alone` when every value went (the whole
 * line), `after` to follow what the values say. Players are said by name, the first `most` named and the rest counted; a player without a name is counted,
 * never said by its key, and when none has a name the line says “some player steps”.
 */
function sceneMediaLine(
  scene: string,
  result: HomeSceneOutcome,
  o: HomeViewOptions & {
    name: (player: string) => string | null;
    the: (name: string) => string;
    most?: number;
  },
): { alone: string; after: string } | null {
  const missed = homeSceneMediaMissed(result.media);
  if (!missed.notDone.length && !missed.unsure.length) return null;
  const w = homeMediaSceneWords(o.locale).line;
  const named = (keys: readonly string[]) => {
    const known = keys.map((k) => o.name(k)).filter((n): n is string => !!n);
    if (!known.length) return null;
    const most = Math.max(1, o.most ?? known.length);
    const shown = known.slice(0, most).map((n) => o.the(n));
    const more = keys.length - shown.length;
    return formatLocaleList(more > 0 ? [...shown, fill(w.more, { count: String(more) })] : shown, o.locale);
  };
  const reason =
    missed.shared === 'needs_confirm'
      ? w.asked
      : missed.shared === 'no_grant'
        ? w.waits
        : missed.shared === 'offline'
          ? w.offline
          : missed.shared === 'permission_off'
            ? w.off
            : null;
  // A sentence that opens with the players opens with a capital; a scene's or player's name inside one keeps its case.
  const say = (text: string, players: string | null) => {
    const said = fill(text, { scene, players: players ?? '' });
    return text.startsWith('{players}') ? capital(said) : said;
  };
  const notDone = missed.notDone.length ? named(missed.notDone) : null;
  const unsure = missed.unsure.length ? named(missed.unsure) : null;
  const tail = (parts: (string | null)[]) => parts.filter((p): p is string => !!p).join(' ');
  const alsoNot = missed.notDone.length ? say(notDone ? w.alsoNot : w.alsoNotNoNames, notDone) : null;
  const alsoUnsure = missed.unsure.length ? say(unsure ? w.alsoUnsure : w.alsoUnsureNoNames, unsure) : null;
  const media = result.media ?? [];
  const nothingWent =
    result.values.every((v) => v.outcome === 'refused') &&
    media.every((m) => m.status === 'refused' || m.status === 'failed') &&
    !missed.unsure.length;
  let alone: string;
  if (nothingWent) alone = tail([fill(w.notSet, { scene }), reason]);
  else if (missed.notDone.length)
    alone = tail([say(notDone ? w.partly : w.partlyNoNames, notDone), reason, alsoUnsure]);
  else alone = say(unsure ? w.unsure : w.unsureNoNames, unsure);
  const after = tail([alsoNot, missed.notDone.length ? reason : null, alsoUnsure]);
  return { alone, after };
}

/** Whether a player step went, or may have acted. */
const stepWent = (m: Pick<SceneMediaOutcome, 'status' | 'uncertain'>) =>
  m.status === 'confirmed' || m.status === 'sent' || (m.status === 'failed' && m.uncertain);

/** A sentence's first letter, made a capital, unless it opens with a name written that way (“iPad”). */
const capital = (text: string) =>
  /^\p{Ll}\p{Lu}/u.test(text) ? text : text.charAt(0).toLocaleUpperCase() + text.slice(1);

interface SceneMissed {
  /** Whether any value went this way (and isn't told already). */
  any: boolean;
  /** Their names, each once, in the scene's order. */
  names: string[];
  /** The devices among them without a name. */
  unnamed: Set<string>;
}

/** The values of a press that went `how`, named; what `told` already names or counts is left to it. */
function sceneMissed(
  values: HomeSceneOutcome['values'],
  how: 'refused' | 'not_confirmed',
  nameOf: (value: string) => string | null,
  told?: SceneMissed,
): SceneMissed {
  let any = false;
  const names: string[] = [];
  const unnamed = new Set<string>();
  for (const v of values) {
    if (v.outcome !== how) continue;
    const name = nameOf(v.value);
    const device = deviceOfValue(v.value);
    if (name ? told?.names.includes(name) : told?.unnamed.has(device)) continue;
    any = true;
    if (!name) unnamed.add(device);
    else if (!names.includes(name)) names.push(name);
  }
  return { any, names, unnamed };
}

/* A room's automations ------------------------------------------------------------------------------------------- */

/** “3 routines · 2 on”. */
export function homeRoomRulesCount(
  rules: readonly Pick<RuleRow, 'on'>[],
  o: HomeViewOptions & Pick<HomeRulesOptions, 'minor'> = {},
): string {
  const w = homeRoutineWords(o.locale, o.minor).room;
  return w.count(rules.length, { on: String(rules.filter((r) => r.on).length) });
}

/** One of the person's own ways in that has a key: a Whombat, a phone or a browser. */
export type HomeWayWithKey = Extract<OwnWayIn, { key: string }>;

/* Edit with the assistant ---------------------------------------------------------------------------------------- */

/**
 * The person's Whombat whose assistant changes this home's automations: one of their own ways in that is a Whombat
 * with the Assistant job. The one carrying the session comes first when it has the job. Null for a member (a draft
 * needs an admin) or when none of their Whombats has the job.
 */
export function homeRulesAssistantWay(
  me: Pick<You, 'role' | 'ways'> | null | undefined,
  carrying?: string | null,
): HomeWayWithKey | null {
  if (!me || !homeRulesMayChange(me.role)) return null;
  const whombats = me.ways.filter(
    (w): w is HomeWayWithKey => w.kind === 'whombat' && w.jobs.includes('agents'),
  );
  return whombats.find((w) => w.key === carrying) ?? whombats[0] ?? null;
}

/** The first message of a chat that Edit with the assistant starts: which automation, scenes or new one, on which home. */
export function homeRulesAssistantAsk(
  about: { kind: 'rule'; name: string } | { kind: 'new' } | { kind: 'scenes'; room: string | null },
  home: string,
  o: HomeViewOptions = {},
): string {
  const w = homeRulesWords(o.locale).agent;
  switch (about.kind) {
    case 'rule':
      return fill(w.editRule, { name: about.name, home });
    case 'new':
      return fill(w.newRule, { home });
    case 'scenes':
      return about.room ? fill(w.roomScenes, { room: about.room, home }) : fill(w.homeScenes, { home });
  }
}
