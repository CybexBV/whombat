/**
 * Controlling the home by hand from the Home section (Home API 1.2; docs/design-handoff/home-controls/NOTES.md): which
 * control a writable value gets, what it shows while the device hasn't reported back, the notes under a row, the pause
 * card and the owners' Control row, and how an app paces what it sends. Pure, so the web and the phone draw the same
 * controls and send the same way, and the rules are tested once.
 *
 * A control never runs ahead of its device: the value beside it says what the device reports, and what was asked shows
 * only as a waiting look until the device says so.
 */
import {
  type ControlValue,
  type DeviceId,
  type DeviceKind,
  type DeviceRow,
  type LastSet,
  type Maker,
  type NumberRange,
  type PauseState,
  type Reading,
  type RequestId,
  type SetBy,
  snapToRange,
  type Value,
  type ValueId,
  type ValueRange,
} from '@whombat/home-api';
import type { HomeError, TargetIntent } from '@whombat/home-api/v2';
import { clientTree } from '../i18n/catalog';
import { HOME_BOX_WORDS } from '../i18n/messages/homeBox';
import { HOME_RULES_WORDS } from '../i18n/messages/homeBoxRules';
import { HOME_DEVICE_SETUP_WORDS } from '../i18n/messages/homeDeviceSetup';
import { colourHex, type HueSaturation, kelvinTrackStops } from './colour';
import { formatHomeNumber, formatHomeReading, formatHomeStateWord, formatHomeWatts } from './format';
import { formatHomePercent, type HomeViewOptions, homeClock, homeSince } from './when';

const words = (o: HomeViewOptions) => clientTree(o.locale, HOME_BOX_WORDS);
const colourWords = (o: HomeViewOptions) => clientTree(o.locale, HOME_DEVICE_SETUP_WORDS).colour;
const isColour = (v: unknown): v is HueSaturation =>
  typeof v === 'object' && v !== null && typeof (v as HueSaturation).hue === 'number';
const sameControlValue = (a: ControlValue | null, b: ControlValue): boolean => {
  if (a === b) return true;
  if (isColour(a) && isColour(b)) return a.hue === b.hue && a.saturation === b.saturation;
  return false;
};
const homeRulesWordsOf = (o: HomeViewOptions) => clientTree(o.locale, HOME_RULES_WORDS);
const fill = (text: string, vars: Record<string, string | number>) =>
  text.replace(/\{(\w+)\}/g, (all, key: string) => (key in vars ? String(vars[key]) : all));
const lowerFirst = (s: string) => (s ? s[0]?.toLocaleLowerCase() + s.slice(1) : s);
const upperFirst = (s: string) => (s ? s[0]?.toLocaleUpperCase() + s.slice(1) : s);

/* What the person looking may do now ------------------------------------------------------------------------------ */

/**
 * A refusal or a send that the device has yet to confirm. A later reading resolves the latter.
 * From Home API 2.46
 * Home's engine may hold one: another choice stands (`held`, which Home's review may replace), protection holds it
 * (`protected`), Home is checking it first (`not_now`), or the setting is set to Ask me and waits for the person's
 * own confirmation (`ask`).
 */
type RefusalWord = 'paused' | 'no_answer' | 'failed' | 'held' | 'protected' | 'not_now' | 'ask';
export type HomeControlRefusal = RefusalWord | Extract<HomeError, { code: 'not_confirmed' }>;

export interface HomeControlContext {
  /** The Home box switches: Home API 1.2 on both sides and its mode `switching`. Otherwise no control shows. */
  switching: boolean;
  /** An owner paused control: every control greys. */
  paused: boolean;
  /** Whombat reaches the Home box; while it can't, every control is off and the values are as of then. */
  reachable: boolean;
  /** The person looking, by their name on this Whombat: their own sets read “You”. */
  me?: string | null;
  /** Refusals this app got, by value id. */
  refusals?: ReadonlyMap<string, HomeControlRefusal>;
}

/** How long a set stays on its row: a note about it after a day would be news nobody needs. */
export const LAST_SET_ON_ROW_MS = 24 * 3_600_000;
/** A set still `waiting` after this was answered long ago; the Home box waits 1.5 s. */
const WAITING_AT_MOST_MS = 60_000;
/** A blind or valve is there within a few minutes or not at all. */
const ON_ITS_WAY_AT_MOST_MS = 5 * 60_000;

/* What a control sends ------------------------------------------------------------------------------------------- */

/** What `control` needs: the device, the value's own word and its range, which nothing sent may leave. */
export interface HomeControlTarget {
  device: DeviceId;
  /** The value's own word on the device (`on`, `level`, `set-to`). */
  control: string;
  value: ValueId;
  range: ValueRange;
}

/**
 * A value's channel on its device, as the Home box names a device with several (a two-channel dimmer, a double blind):
 * its word past the first part, `-2` of `on-2` and `level-2`, nothing of `on`. A light's switch and level share it, and
 * so do a blind's position and its Stop (`position-2`, `move-2`).
 */
export function homeControlChannel(value: string): string {
  return value.slice(value.indexOf('.') + 1).replace(/^[a-z]+/, '');
}

export function homeControlTarget(device: DeviceId, v: Value): HomeControlTarget | null {
  if (!v.writable || !v.range || !v.id.startsWith(`${device}.`)) return null;
  return { device, control: v.id.slice(device.length + 1), value: v.id, range: v.range };
}

/** The value a reading stands for, as a control sends it. */
export function controlValueOf(reading: Reading | null): ControlValue | null {
  if (!reading) return null;
  switch (reading.kind) {
    case 'on':
      return reading.on;
    case 'open':
      return reading.open;
    case 'number':
      return reading.value;
    case 'state':
      return reading.state;
    case 'colour':
      return { hue: reading.hue, saturation: reading.saturation };
    case 'presence':
      return null;
  }
}

/**
 * Whether a device reports what was asked, as the Home box judges it: a dimmer's percent within one (the bus has 255
 * steps), a temperature within 0.05 °C, a colour temperature within 50 K (lights round it to mireds, which is off by
 * up to about 40 K near 6500 K), a colour's hue within 3° around the circle and its saturation within 3 (hue doesn't
 * count when both are nearly white).
 */
export function readingIsWanted(reading: Reading | null, wanted: Reading): boolean {
  if (!reading || reading.kind !== wanted.kind) return false;
  if (reading.kind === 'number' && wanted.kind === 'number') {
    if (reading.unit !== wanted.unit) return false;
    const off = Math.abs(reading.value - wanted.value);
    if (wanted.unit === '%') return off <= 1;
    if (wanted.unit === '°C') return off <= 0.05;
    if (wanted.unit === 'K') return off <= 50;
    return off <= 0.01;
  }
  if (reading.kind === 'colour' && wanted.kind === 'colour') {
    if (Math.abs(reading.saturation - wanted.saturation) > 3) return false;
    if (reading.saturation <= 3 && wanted.saturation <= 3) return true;
    const around = (((wanted.hue - reading.hue) % 360) + 360) % 360;
    return Math.min(around, 360 - around) <= 3;
  }
  return controlValueOf(reading) === controlValueOf(wanted);
}

/* A value's moment: waiting, on its way, not confirmed, changed by something else -------------------------------- */

export interface HomeControlLine {
  text: string;
  /** Amber for “Not confirmed” and “Doesn’t answer”. */
  warn: boolean;
  /** Waiting for the device: a small spinner before the words. */
  busy: boolean;
}

export interface HomeControlNote {
  /** `overridden`: something else changed what Whombat set; `not_confirmed`: the device didn't report back. */
  kind: 'overridden' | 'not_confirmed';
  text: string;
}

interface Moment {
  /** What was asked and isn't reported yet: drawn hollow, never as the value. */
  want: ControlValue | null;
  line: HomeControlLine | null;
  note: HomeControlNote | null;
  /** A blind or valve that has started. */
  moving: boolean;
}

/** What the value is, for the words: a light, a blind, a valve, a set point, or anything else. */
type ValueSort = 'light' | 'blind' | 'valve' | 'thermostat' | 'other';

function sortOf(kind: DeviceKind, range: ValueRange): ValueSort {
  if (range.kind === 'number' && range.unit === '°C') return 'thermostat';
  if (kind === 'light') return 'light';
  if (kind === 'blind') return 'blind';
  if (kind === 'valve') return 'valve';
  return 'other';
}

/** A valve's position (0 shut, 100 fully open) as words: `Shut`, `Fully open`, `35 % open`. */
export function homeValveText(value: number, o: HomeViewOptions = {}): string {
  const w = words(o).control.valve;
  if (value <= 0) return w.shut;
  if (value >= 100) return w.fullyOpen;
  return fill(w.open, { percent: formatHomePercent(value, o.locale) });
}

/** A blind's `closed` (0 open, 100 closed) as words: `Open`, `Closed`, `30 % closed`. */
export function homeBlindText(value: number, o: HomeViewOptions = {}): string {
  const w = words(o);
  if (value <= 0) return w.readings.open;
  if (value >= 100) return w.readings.closed;
  return fill(w.room.positionClosed, { percent: formatHomePercent(value, o.locale) });
}

function decimalsOf(n: number): number {
  return (String(n).split('.')[1] ?? '').length;
}

/** A number of a range as a control says it: `21.5 °C`, `16 A`, `50 W`, `80 %`. */
export function homeControlNumber(range: NumberRange, value: number, o: HomeViewOptions = {}): string {
  switch (range.unit) {
    case '°C':
      return `${formatHomeNumber(value, Math.max(1, decimalsOf(range.step)), o.locale)} °C`;
    case '%':
      return formatHomePercent(value, o.locale);
    case 'W':
      return formatHomeWatts(value, o.locale);
    default:
      return `${formatHomeNumber(value, decimalsOf(range.step), o.locale)} ${range.unit}`;
  }
}

/** A value asked for, as the words after “set” say it: `on`, `60 % open`, `21.5 °C`. */
function wantedText(sort: ValueSort, wanted: Reading, o: HomeViewOptions, range?: ValueRange): string {
  const w = words(o).control.wanted;
  switch (wanted.kind) {
    case 'on':
      return wanted.on ? w.on : w.off;
    case 'open':
      return wanted.open ? w.open : w.closed;
    case 'state':
      return lowerFirst(formatHomeStateWord(wanted.state, o.locale));
    case 'presence':
      return lowerFirst(formatHomeReading(wanted, o.locale));
    case 'colour':
      return formatHomeReading(wanted, o.locale);
    case 'number':
      if (sort === 'blind') return lowerFirst(homeBlindText(wanted.value, o));
      if (sort === 'valve') return lowerFirst(homeValveText(wanted.value, o));
      if (wanted.unit === '%') return formatHomePercent(wanted.value, o.locale);
      // As the control writes it: `10 A` for a range in whole amps, `21.5 °C` for one in halves.
      if (range?.kind === 'number' && range.unit === wanted.unit)
        return homeControlNumber(range, wanted.value, o);
      return formatHomeReading(wanted, o.locale);
  }
}

/**
 * Who did it, in the two places a sentence puts them: as who did it (“You set …”, Dutch “… zette je …”, each language
 * wording it for where its sentences put it) and after “by” (“by you”, “door jou”).
 */
export interface HomeWho {
  who: string;
  whoObject: string;
}

function whoOf(
  by: SetBy | { who: 'owner'; name: string | null },
  me: string | null | undefined,
  o: HomeViewOptions,
): HomeWho {
  const w = words(o).control;
  if (by.who === 'system') {
    // From Home API 2.1 the Home box sets values itself: an automation by its name, or its own doing as “Home”.
    const r = homeRulesWordsOf(o).who;
    if (!by.rule) return { who: r.home, whoObject: r.homeObject };
    return { who: fill(r.rule, { name: by.name }), whoObject: fill(r.ruleObject, { name: by.name }) };
  }
  if (by.who === 'screen') {
    if (!by.name) return { who: w.aScreen, whoObject: w.aScreenObject };
    const name = by.name;
    return { who: fill(w.screen, { name }), whoObject: fill(w.screenObject, { name }) };
  }
  if (by.name && me && by.name === me) return { who: w.you, whoObject: w.youObject };
  if (!by.name) return { who: w.anOwner, whoObject: w.anOwnerObject };
  return { who: by.name, whoObject: by.name };
}

/** When, as a sentence says it: `13:50` today, `13:50 on Thursday` before. */
export function homeAt(iso: string, o: HomeViewOptions = {}): string {
  const day = homeSince(iso, o);
  const time = homeClock(iso, o);
  return day === time ? time : fill(words(o).control.atDay, { time, day });
}

function somethingElse(maker: Maker, o: HomeViewOptions): string {
  return words(o).control.somethingElse[maker];
}

/** The note when something else changed what Whombat set: who set what when, and what else may have. */
export function homeOverriddenText(
  set: Pick<LastSet, 'by' | 'at' | 'wanted'>,
  device: { kind: DeviceKind; maker: Maker },
  range: ValueRange,
  ctx: Pick<HomeControlContext, 'me'>,
  o: HomeViewOptions = {},
): string {
  return fill(words(o).control.overridden, {
    ...whoOf(set.by, ctx.me, o),
    value: wantedText(sortOf(device.kind, range), set.wanted, o, range),
    time: homeAt(set.at, o),
    what: somethingElse(device.maker, o),
  });
}

function notConfirmedText(sort: ValueSort, o: HomeViewOptions): string {
  return words(o).control.notConfirmedNote[sort];
}

function refusalLine(refusal: RefusalWord, o: HomeViewOptions): HomeControlLine {
  const w = words(o).control;
  switch (refusal) {
    case 'paused':
      return { text: w.refusedPaused, warn: false, busy: false };
    case 'no_answer':
      return { text: w.noAnswer, warn: true, busy: false };
    case 'failed':
      return { text: w.failed, warn: true, busy: false };
    case 'held':
      return { text: w.held, warn: false, busy: false };
    case 'protected':
      return { text: w.protected, warn: false, busy: false };
    case 'not_now':
      return { text: w.notNow, warn: false, busy: false };
    case 'ask':
      return { text: w.askFirst, warn: false, busy: false };
  }
}

/** A value's moment now, from its `lastSet`, what it reports and what this app was told. */
function momentOf(
  v: Value,
  device: { kind: DeviceKind; maker: Maker },
  range: ValueRange,
  ctx: HomeControlContext,
  o: HomeViewOptions,
): Moment {
  const w = words(o).control;
  const now = (o.now ?? new Date()).getTime();
  const calm: Moment = { want: null, line: null, note: null, moving: false };
  const sort = sortOf(device.kind, range);
  const set = v.lastSet ?? null;
  const age = set ? now - new Date(set.at).getTime() : Number.POSITIVE_INFINITY;
  const onRow = age < LAST_SET_ON_ROW_MS;
  let note: HomeControlNote | null = null;
  if (set && onRow && set.state === 'overridden')
    note = { kind: 'overridden', text: homeOverriddenText(set, device, range, ctx, o) };
  // Not confirmed, until the device reports anything after it.
  const refusal = ctx.refusals?.get(v.id);
  // A reviewed connector send has no optimistic lastSet. Keep its uncertainty only until a
  // newer reading or command, or Home's final result for this very request.
  let sentAt = set && onRow && set.state === 'not_confirmed' ? set.at : null;
  if (typeof refusal === 'object') {
    const resolved =
      set &&
      (set.request === refusal.request
        ? set.state === 'confirmed' || set.state === 'overridden'
        : Date.parse(set.at) >= Date.parse(refusal.sentAt));
    if (!resolved) sentAt = refusal.sentAt;
  }
  const unconfirmed = sentAt && !(v.since && Date.parse(v.since) > Date.parse(sentAt));
  if (unconfirmed) note = { kind: 'not_confirmed', text: notConfirmedText(sort, o) };

  if (typeof refusal === 'string') return { ...calm, line: refusalLine(refusal, o), note };
  // Paused or out of reach: nothing waits, so nothing shows as waiting.
  if (ctx.paused || !ctx.reachable) return { ...calm, note };
  if (unconfirmed) return { ...calm, line: { text: w.notConfirmed, warn: true, busy: false }, note };
  if (!set || readingIsWanted(v.reading, set.wanted)) return { ...calm, note };
  if (set.state === 'waiting' && age < WAITING_AT_MOST_MS)
    return {
      want: controlValueOf(set.wanted),
      line: { text: w.waiting, warn: false, busy: true },
      note,
      moving: false,
    };
  if (set.state === 'on_its_way' && age < ON_ITS_WAY_AT_MOST_MS) {
    const to =
      set.wanted.kind === 'number' && set.wanted.unit === '%'
        ? formatHomePercent(set.wanted.value, o.locale)
        : wantedText(sort, set.wanted, o, range);
    return {
      want: controlValueOf(set.wanted),
      line: { text: fill(w.onItsWay, { value: to }), warn: false, busy: true },
      note,
      moving: true,
    };
  }
  return { ...calm, note };
}

/* The controls --------------------------------------------------------------------------------------------------- */

interface ControlBase {
  target: HomeControlTarget;
  /** Its accessible name. */
  label: string;
  /** Greyed: paused, out of reach. Keeps its name and says why. */
  disabled: boolean;
  disabledWhy: string | null;
}

export interface HomeSwitchView extends ControlBase {
  kind: 'switch';
  /** What the device reports. */
  on: boolean;
  /** What was asked, until the device says so: the knob there, hollow. */
  want: boolean | null;
  /** Orange for a light, the app's green for anything else. */
  lit: boolean;
}

export interface HomeSliderView extends ControlBase {
  kind: 'slider';
  range: NumberRange;
  /** What the device reports: the fill. */
  now: number;
  /** What was asked: the knob, hollow and dashed until the device reports it. */
  want: number | null;
  lit: boolean;
  /** Sends while dragged, at most every 0.6 s (a dimmer), or only when let go. */
  live: boolean;
  /** The figure for any position, for the bubble and the accessible value. */
  textOf: (value: number) => string;
  /**
   * A light's colour temperature (a range in K, Home API 2.8): the track's colours from warm at min to cool at max, in
   * place of the fill. Absent on any other slider.
   */
  track?: readonly string[];
  /** The words at the track's ends (`Warm`, `Cool`), with `track`. */
  ends?: readonly [string, string];
}

/**
 * A light's colour (a `colour` range, Home API 2.8): a swatch that opens a disc of hue and saturation. What the light
 * reports is the swatch; what was asked shows hollow until it reports it.
 */
export interface HomeColourView extends ControlBase {
  kind: 'colour';
  now: HueSaturation | null;
  want: HueSaturation | null;
  /** The swatch's colour: what was asked while it waits, else what the light reports. */
  hex: string | null;
  /** The button's words that open the picker. */
  pickLabel: string;
  hueLabel: string;
  saturationLabel: string;
}

export interface HomeStepperView extends ControlBase {
  kind: 'stepper';
  range: NumberRange;
  now: number;
  want: number | null;
  lowerLabel: string;
  raiseLabel: string;
  textOf: (value: number) => string;
}

export interface HomeChoicesView extends ControlBase {
  kind: 'choices';
  options: { state: string; label: string; asks: HomeAsk | null }[];
  now: string | null;
  want: string | null;
}

/** A choice that asks once before it goes (the inverter's Off). */
export interface HomeAsk {
  title: string;
  text: string;
  confirm: string;
  cancel: string;
}

export type HomeControlView =
  | HomeSwitchView
  | HomeSliderView
  | HomeStepperView
  | HomeChoicesView
  | HomeColourView;

export interface HomeStopView {
  target: HomeControlTarget;
  /** The word that stops it (`stop`). */
  word: string;
  label: string;
  disabled: boolean;
  disabledWhy: string | null;
  /** It moves now: Stop is ready. */
  moving: boolean;
}

/** Choices that stop a blind rather than set a value: the blind's `move`. */
const STOP_WORD = 'stop';

function isStopRange(range: ValueRange): boolean {
  return range.kind === 'state' && range.states.includes(STOP_WORD);
}

function greyed(
  ctx: HomeControlContext,
  o: HomeViewOptions,
): { disabled: boolean; disabledWhy: string | null } {
  const w = words(o).control;
  if (!ctx.reachable) return { disabled: true, disabledWhy: w.greyedUnreachable };
  if (ctx.paused) return { disabled: true, disabledWhy: w.greyedPaused };
  return { disabled: false, disabledWhy: null };
}

/** The Victron's inverter switched off cuts power to what runs on it: that one choice asks once. */
function asksFirst(
  device: { kind: DeviceKind; maker: Maker },
  state: string,
  o: HomeViewOptions,
): HomeAsk | null {
  if (device.maker !== 'victron' || state !== 'off') return null;
  const w = words(o).control.inverterOff;
  return { title: w.title, text: w.text, confirm: w.confirm, cancel: w.cancel };
}

/**
 * The control a writable value gets, from its range (NOTES decision 3): a switch for on and off, a slider for a
 * brightness, a blind, a valve or any other number, minus and plus for a temperature or a power, a row of choices for a
 * few states. `name` is what the control is named after: the device on a device's row, the value on a value's.
 */
export function homeValueControl(
  v: Value,
  device: { id: DeviceId; name: string; kind: DeviceKind; maker: Maker },
  name: string,
  ctx: HomeControlContext,
  o: HomeViewOptions = {},
): { control: HomeControlView; moment: Moment } | null {
  if (!ctx.switching) return null;
  const target = homeControlTarget(device.id, v);
  if (!target) return null;
  const range = target.range;
  if (range.kind === 'open' || isStopRange(range)) return null;
  const w = words(o).control;
  const moment = momentOf(v, device, range, ctx, o);
  const grey = greyed(ctx, o);
  const reported = controlValueOf(v.reading);
  switch (range.kind) {
    case 'colour': {
      const cw = colourWords(o);
      const now = isColour(reported) ? reported : null;
      const want = isColour(moment.want) ? moment.want : null;
      const shown = want ?? now;
      return {
        control: {
          kind: 'colour',
          target,
          label: fill(cw.colour, { name }),
          ...grey,
          now,
          want,
          hex: shown ? colourHex(shown) : null,
          pickLabel: cw.pick,
          hueLabel: cw.hue,
          saturationLabel: cw.saturation,
        },
        moment,
      };
    }
    case 'on':
      return {
        control: {
          kind: 'switch',
          target,
          label: name,
          ...grey,
          on: reported === true,
          want: typeof moment.want === 'boolean' ? moment.want : null,
          lit: device.kind === 'light',
        },
        moment,
      };
    case 'state':
      return {
        control: {
          kind: 'choices',
          target,
          label: name,
          ...grey,
          options: range.states.map((state) => ({
            state,
            label: formatHomeStateWord(state, o.locale),
            asks: asksFirst(device, state, o),
          })),
          now: typeof reported === 'string' ? reported : null,
          want: typeof moment.want === 'string' ? moment.want : null,
        },
        moment,
      };
    case 'number': {
      const sort = sortOf(device.kind, range);
      const now = snapToRange(range, typeof reported === 'number' ? reported : range.min);
      const want = typeof moment.want === 'number' ? moment.want : null;
      if (range.unit === '°C' || range.unit === 'W') {
        const what = sort === 'thermostat' ? w.setPoint : lowerFirst(v.name);
        return {
          control: {
            kind: 'stepper',
            target,
            label: upperFirst(what),
            ...grey,
            range,
            now,
            want,
            lowerLabel: fill(w.lower, { what }),
            raiseLabel: fill(w.raise, { what }),
            textOf: (n) => homeControlNumber(range, n, o),
          },
          moment,
        };
      }
      if (range.unit === 'K') {
        const cw = colourWords(o);
        return {
          control: {
            kind: 'slider',
            target,
            label: fill(cw.warmth, { name }),
            ...grey,
            range,
            now,
            want,
            lit: false,
            live: true,
            textOf: (n) => homeControlNumber(range, n, o),
            track: kelvinTrackStops(range.min, range.max),
            ends: [cw.warm, cw.cool],
          },
          moment,
        };
      }
      const label =
        sort === 'light'
          ? fill(w.brightness, { name })
          : sort === 'blind'
            ? fill(w.howFarClosed, { name })
            : sort === 'valve'
              ? fill(w.howFarOpen, { name })
              : name;
      const textOf =
        sort === 'blind'
          ? (n: number) => homeBlindText(n, o)
          : sort === 'valve'
            ? (n: number) => homeValveText(n, o)
            : (n: number) => homeControlNumber(range, n, o);
      return {
        control: {
          kind: 'slider',
          target,
          label,
          ...grey,
          range,
          now,
          want,
          lit: sort === 'light',
          live: sort === 'light',
          textOf,
        },
        moment,
      };
    }
  }
}

/* A device's row ------------------------------------------------------------------------------------------------- */

export interface HomeRowControlsView {
  /** On the name's line, last: a switch, or a blind's Stop. */
  toggle: HomeSwitchView | null;
  stop: HomeStopView | null;
  /** A slider (its own line on a phone) or minus and plus (beside the name). */
  slot: HomeSliderView | HomeStepperView | null;
  /** A light's colour (Home API 2.8): its swatch beside the switch. */
  colour: HomeColourView | null;
  /** A light's colour temperature (Home API 2.8): drawn with the colour, in its picker. */
  warmth: HomeSliderView | null;
  /** Under the value, instead of its small line: waiting, on its way, not confirmed, refused. */
  line: HomeControlLine | null;
  /** Under the row. */
  note: HomeControlNote | null;
  /** The values the controls draw: the row's small line leaves them out. */
  drawn: readonly ValueId[];
}

/**
 * A device row's controls (NOTES decisions 2–8): its switch, its slider or stepper, and a blind's Stop, with the line
 * under the value and the note under the row. Null when it has nothing to set, or the Home box only watches.
 */
export function homeRowControls(
  row: DeviceRow,
  ctx: HomeControlContext,
  o: HomeViewOptions = {},
): HomeRowControlsView | null {
  if (!ctx.switching) return null;
  const values = [...(row.main ? [row.main] : []), ...row.more];
  // The slot beside a measured temperature belongs to its own set point. An imported valve
  // or a second zone may come first in the equipment's list of extra readings.
  const channel = row.main ? homeControlChannel(row.main.id) : '';
  const setpoint = row.kind === 'climate' ? values.find((v) => v.id === `${row.id}.set-to${channel}`) : null;
  if (setpoint) values.sort((a, b) => Number(b === setpoint) - Number(a === setpoint));
  const device = { id: row.id, name: row.name, kind: row.kind, maker: row.maker };
  let toggle: HomeSwitchView | null = null;
  let slot: HomeSliderView | HomeStepperView | null = null;
  let colour: HomeColourView | null = null;
  let warmth: HomeSliderView | null = null;
  let stop: HomeStopView | null = null;
  const moments: Moment[] = [];
  const drawn: ValueId[] = [];
  for (const v of values) {
    const target = homeControlTarget(row.id, v);
    if (!target) continue;
    if (row.kind === 'blind' && row.main && homeControlChannel(v.id) !== channel) continue;
    if (
      row.kind === 'blind' &&
      (target.range.kind === 'open' || (target.range.kind === 'state' && !isStopRange(target.range)))
    ) {
      // The room card draws the direction buttons. Keep their feedback even without a position slider.
      moments.push(momentOf(v, device, target.range, ctx, o));
      continue;
    }
    if (target.range.kind === 'number' && (row.kind === 'blind' || row.kind === 'climate')) {
      if (row.kind === 'blind' && row.main && v !== row.main) continue;
      if (setpoint && v !== setpoint) continue;
      if (row.kind === 'climate' && row.main && target.control.startsWith('set-to') && v !== setpoint)
        continue;
      // The control otherwise defaults to its minimum. That isn't a measured temperature or position.
      if (v.reading?.kind !== 'number' || v.reading.unit !== target.range.unit) {
        // An absolute request can still be waiting for its first report.
        moments.push(momentOf(v, device, target.range, ctx, o));
        continue;
      }
    }
    if (isStopRange(target.range)) {
      if (!stop && row.kind === 'blind') {
        stop = {
          target,
          word: STOP_WORD,
          label: fill(words(o).control.stop, { name: row.name }),
          ...greyed(ctx, o),
          moving: false,
        };
        moments.push(momentOf(v, device, target.range, ctx, o));
        drawn.push(v.id);
      }
      continue;
    }
    const made = homeValueControl(v, device, row.name, ctx, o);
    if (!made) continue;
    const c = made.control;
    if (c.kind === 'switch' && !toggle) toggle = c;
    else if (c.kind === 'colour') {
      if (colour) continue;
      colour = c;
    } else if (c.kind === 'slider' && c.track) {
      if (warmth) continue;
      warmth = c;
    } else if ((c.kind === 'slider' || c.kind === 'stepper') && !slot) slot = c;
    else continue;
    moments.push(made.moment);
    drawn.push(v.id);
  }
  if (!toggle && !slot && !stop && !colour && !warmth && !moments.some((m) => m.line || m.note)) return null;
  if (stop) stop.moving = moments.some((m) => m.moving);
  return {
    toggle,
    stop,
    slot,
    colour,
    warmth,
    line: moments.find((m) => m.line)?.line ?? null,
    note: moments.find((m) => m.note)?.note ?? null,
    drawn,
  };
}

/* A value's row: a device's Set it here, Energy ------------------------------------------------------------------ */

export interface HomeValueControlRowView {
  id: ValueId;
  name: string;
  /** Small under the name: the range in words (`From 5 to 30 °C, in steps of 0.5 °C`). */
  range: string | null;
  /** What it reads now; null where the control says it (a stepper). */
  value: string | null;
  /** Small under the value: who set it last, or its moment. */
  sub: string | null;
  line: HomeControlLine | null;
  note: HomeControlNote | null;
  control: HomeControlView;
}

/** `From 5 to 30 °C, in steps of 0.5 °C`; `From 6 to 32 A` when it goes in ones. On and off, and states, need no words. */
export function homeRangeText(range: ValueRange, o: HomeViewOptions = {}): string | null {
  if (range.kind !== 'number') return null;
  const w = words(o).control;
  // The ends as they are (`5`, `30 °C`), the unit once, after the last.
  const bare = (x: number) => formatHomeNumber(x, decimalsOf(x), o.locale);
  const max =
    range.unit === '%' ? formatHomePercent(range.max, o.locale) : `${bare(range.max)} ${range.unit}`;
  if (range.step === 1) return fill(w.rangeOnly, { min: bare(range.min), max });
  return fill(w.range, { min: bare(range.min), max, step: homeControlNumber(range, range.step, o) });
}

/** “Last set by the Kitchen wall screen at 14:10”. */
export function homeLastSetText(
  set: LastSet,
  ctx: Pick<HomeControlContext, 'me'>,
  o: HomeViewOptions = {},
): string {
  return fill(words(o).control.lastSetBy, { ...whoOf(set.by, ctx.me, o), time: homeAt(set.at, o) });
}

/**
 * Each writable value of a device as a row of its own, with its control: the device page's Set it here, the Victron's
 * and the car charger's rows on Energy. `withRange` writes the range under the name; `withLastSet` who set it last
 * beside it, and keeps a note about something else changing it after a day too.
 */
export function homeValueControlRows(
  values: readonly Value[],
  device: { id: DeviceId; name: string; kind: DeviceKind; maker: Maker },
  ctx: HomeControlContext,
  o: HomeViewOptions & { withRange?: boolean; withLastSet?: boolean } = {},
): HomeValueControlRowView[] {
  if (!ctx.switching) return [];
  return values.flatMap((v): HomeValueControlRowView[] => {
    const made = homeValueControl(v, device, v.name, ctx, o);
    if (!made) return [];
    const { control, moment } = made;
    const last = v.lastSet && o.withLastSet ? homeLastSetText(v.lastSet, ctx, o) : null;
    return [
      {
        id: v.id,
        name: v.name,
        range: o.withRange && control.kind !== 'switch' ? homeRangeText(control.target.range, o) : null,
        value:
          control.kind === 'stepper'
            ? null
            : control.kind === 'slider'
              ? control.textOf(control.now)
              : control.kind === 'colour'
                ? null
                : formatHomeReading(v.reading, o.locale),
        sub: last,
        line: moment.line,
        // On a device's page the note stays after a day: it is where the person looks for what happened.
        note:
          moment.note ??
          (o.withLastSet && v.lastSet?.state === 'overridden'
            ? {
                kind: 'overridden',
                text: homeOverriddenText(v.lastSet, device, control.target.range, ctx, o),
              }
            : null),
        control,
      },
    ];
  });
}

/** What Set it here says it sends to (`the thermostat`). */
export function homeSetItHereSub(kind: DeviceKind, o: HomeViewOptions = {}): string {
  const w = words(o).control;
  const deviceWords = w.deviceWords as Record<string, string>;
  return fill(w.setItHereSub, { device: deviceWords[kind] ?? w.deviceWords.other });
}

/** A room's Blinds card while blinds move: “One on its way”. */
export function homeOnTheirWay(count: number, o: HomeViewOptions = {}): string {
  return words(o).control.onTheirWay(count);
}

/* The pause ------------------------------------------------------------------------------------------------------ */

export interface HomePauseCardView {
  title: string;
  line: string;
  /** Owners only: to Settings → This Whombat → Whombat Home. */
  settings: string | null;
}

/** The card every Home page starts with while control is paused; null while it isn't. */
export function homePauseCardView(
  pause: PauseState | null | undefined,
  viewer: { me?: string | null; owner: boolean; rules?: boolean },
  o: HomeViewOptions = {},
): HomePauseCardView | null {
  if (!pause?.paused) return null;
  const w = words(o).control;
  const who = whoOf({ who: 'owner', name: pause.by }, viewer.me, o);
  // A Home box that runs automations says they don't act while paused either.
  const line = viewer.rules ? homeRulesWordsOf(o).control21.pausedLine : w.pausedLine;
  return {
    title: w.pausedTitle,
    line: fill(line, { ...who, time: pause.since ? homeAt(pause.since, o) : '' }),
    settings: viewer.owner ? w.settings : null,
  };
}

export interface HomeControlSettingView {
  label: string;
  /** The switch: on while control works, off while paused. */
  on: boolean;
  /** `On.` or `Paused`, set bold before the text. */
  lead: string;
  text: string;
  note: string;
}

/** Settings → This Whombat → Whombat Home's first row: the owners' Control switch. */
export function homeControlSettingView(
  pause: PauseState | null | undefined,
  me: string | null | undefined,
  o: HomeViewOptions & { rules?: boolean } = {},
): HomeControlSettingView {
  const w = words(o).control;
  if (!pause?.paused) {
    const note = o.rules ? homeRulesWordsOf(o).control21.settingOnNote : w.settingOnNote;
    return { label: w.setting, on: true, lead: w.settingOn, text: w.settingOnText, note };
  }
  const who = whoOf({ who: 'owner', name: pause.by }, me, o);
  return {
    label: w.setting,
    on: false,
    lead: w.settingPaused,
    text: fill(w.settingPausedText, { ...who, time: pause.since ? homeAt(pause.since, o) : '' }),
    note: w.settingPausedNote,
  };
}

/* Sending, within the Home box's limit per device ---------------------------------------------------------------- */

/** A dimmer sends at most this often while dragged; taps on minus or plus this close together go as one. */
export const CONTROL_PACE_MS = 600;
/** One app sends at most this many controls per device in any `CONTROL_WINDOW_MS` (the Home box takes 10). */
export const CONTROL_PER_DEVICE = 8;
export const CONTROL_WINDOW_MS = 5000;

/**
 * A new request id, made once per control sent. A control whose answer was lost is never sent again by itself: Home may
 * have it, so the page reads what Home has and the person decides.
 */
export function newControlRequest(): RequestId {
  const bytes = new Uint8Array(16);
  const c = (globalThis as { crypto?: { getRandomValues?: (a: Uint8Array) => Uint8Array } }).crypto;
  if (c?.getRandomValues) c.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  return `w${[...bytes].map((b) => alphabet[b % alphabet.length]).join('')}`;
}

/**
 * Whether Home's `held` answer (Home API 2.46) is for exactly the control this app sent: the same value and request, and
 * the change the person made as Home's target intent (a switch's on or off, a figure, Stop). Only such an answer may open
 * Home's review; any other is said under the value and nothing more is sent.
 */
export function homeHeldFits(
  held: { value: string; request: string; intent: TargetIntent },
  sent: { value: string; request: string; set: ControlValue },
): boolean {
  if (held.value !== sent.value || held.request !== sent.request) return false;
  const { intent } = held;
  const set = sent.set;
  if (typeof set === 'boolean') return intent.action === 'power' && intent.value === set;
  if (set === 'stop') return intent.action === 'stop';
  if (typeof set === 'number')
    return intent.action !== 'power' && intent.action !== 'stop' && intent.value === set;
  return false;
}

export interface HomeControlSend {
  target: HomeControlTarget;
  value: ControlValue;
  request: RequestId;
}

export interface PacerClock {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

const realClock: PacerClock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

/**
 * How an app sends controls (NOTES decision 7). `tap` sends at once; `drag` while a dimmer is dragged, at most every
 * 0.6 s; `release` the last value when let go (unless just sent); `step` waits 0.6 s for another tap on minus or plus
 * and sends the last figure. Whatever is sent keeps within 8 per device in any 5 s: a control past that waits its turn
 * and only the newest waiting value of each value goes. Every control sent gets a request id of its own, and `sent` is
 * told it before it goes, so the app can show it waiting at once.
 */
export class HomeControlPacer {
  private readonly sentAt = new Map<DeviceId, number[]>();
  private readonly waiting = new Map<ValueId, HomeControlSend>();
  private readonly deviceTimers = new Map<DeviceId, unknown>();
  private readonly drags = new Map<
    ValueId,
    { lastAt: number; lastValue: ControlValue | null; timer: unknown; next: ControlValue | null }
  >();
  private readonly steps = new Map<ValueId, { timer: unknown; value: ControlValue }>();

  constructor(
    private readonly send: (s: HomeControlSend) => void,
    private readonly clock: PacerClock = realClock,
  ) {}

  /** A tap: a switch, Stop, a choice. */
  tap(target: HomeControlTarget, value: ControlValue): void {
    this.cancelGesture(target.value);
    this.deliver(target, value);
  }

  /** A dimmer moved under the finger. */
  drag(target: HomeControlTarget, value: ControlValue): void {
    const now = this.clock.now();
    const d = this.drags.get(target.value) ?? {
      lastAt: Number.NEGATIVE_INFINITY,
      lastValue: null,
      timer: null,
      next: null,
    };
    this.drags.set(target.value, d);
    if (now - d.lastAt >= CONTROL_PACE_MS && d.timer === null) {
      d.lastAt = now;
      d.lastValue = value;
      this.deliver(target, value);
      return;
    }
    d.next = value;
    if (d.timer === null)
      d.timer = this.clock.setTimeout(
        () => {
          d.timer = null;
          if (d.next === null) return;
          const v = d.next;
          d.next = null;
          d.lastAt = this.clock.now();
          d.lastValue = v;
          this.deliver(target, v);
        },
        CONTROL_PACE_MS - (now - d.lastAt),
      );
  }

  /** Let go (or a key pressed): the last value goes, unless the drag just sent it. */
  release(target: HomeControlTarget, value: ControlValue): void {
    const d = this.drags.get(target.value);
    this.cancelGesture(target.value);
    if (d && sameControlValue(d.lastValue, value)) return;
    this.deliver(target, value);
  }

  /** A tap on minus or plus: waits for the next within 0.6 s, then the last figure goes. */
  step(target: HomeControlTarget, value: ControlValue): void {
    const s = this.steps.get(target.value);
    if (s) this.clock.clearTimeout(s.timer);
    const timer = this.clock.setTimeout(() => {
      this.steps.delete(target.value);
      this.deliver(target, value);
    }, CONTROL_PACE_MS);
    this.steps.set(target.value, { timer, value });
  }

  /** A step tapped and not sent yet: what minus and plus count on from. */
  pendingStep(value: ValueId): ControlValue | null {
    return this.steps.get(value)?.value ?? null;
  }

  dispose(): void {
    for (const d of this.drags.values()) if (d.timer !== null) this.clock.clearTimeout(d.timer);
    for (const s of this.steps.values()) this.clock.clearTimeout(s.timer);
    for (const t of this.deviceTimers.values()) this.clock.clearTimeout(t);
    this.drags.clear();
    this.steps.clear();
    this.deviceTimers.clear();
    this.waiting.clear();
  }

  private cancelGesture(value: ValueId): void {
    const d = this.drags.get(value);
    if (d?.timer != null) this.clock.clearTimeout(d.timer);
    this.drags.delete(value);
    const s = this.steps.get(value);
    if (s) this.clock.clearTimeout(s.timer);
    this.steps.delete(value);
  }

  private recent(device: DeviceId): number[] {
    const now = this.clock.now();
    const list = (this.sentAt.get(device) ?? []).filter((t) => now - t < CONTROL_WINDOW_MS);
    this.sentAt.set(device, list);
    return list;
  }

  private deliver(target: HomeControlTarget, value: ControlValue): void {
    const recent = this.recent(target.device);
    if (recent.length < CONTROL_PER_DEVICE && !this.deviceTimers.has(target.device)) {
      recent.push(this.clock.now());
      this.send({ target, value, request: newControlRequest() });
      return;
    }
    // Past the limit: the newest value of each value waits for the device's next free turn.
    this.waiting.set(target.value, { target, value, request: '' });
    if (this.deviceTimers.has(target.device)) return;
    const oldest = recent[0] ?? this.clock.now();
    const wait = Math.max(0, CONTROL_WINDOW_MS - (this.clock.now() - oldest));
    this.deviceTimers.set(
      target.device,
      this.clock.setTimeout(() => {
        this.deviceTimers.delete(target.device);
        const ready = [...this.waiting.values()].filter((s) => s.target.device === target.device);
        for (const s of ready) this.waiting.delete(s.target.value);
        for (const s of ready) this.deliver(s.target, s.value);
      }, wait),
    );
  }
}

/** Minus or plus from a figure: one step of the range, never past its ends. */
export function homeStep(range: NumberRange, from: number, by: -1 | 1): number {
  return snapToRange(range, from + by * range.step);
}
