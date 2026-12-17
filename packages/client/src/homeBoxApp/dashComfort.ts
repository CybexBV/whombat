/**
 * The comfort widgets of a Home dashboard (Home API 2.38), the part the web and the phone share: Air and ventilation
 * (temperature and humidity as two gauges, the fan's speed as choices, a slider or a switch) and a colour light (its
 * switch, brightness, warmth and a row of colours). Each control is one the device itself has: the light's other
 * values come from its device page, and a light without colour or warmth simply doesn't show those. Nothing here is
 * made up: a value that is gone, unread, out of date or of another kind says so.
 */
import {
  type ControlValue,
  type DevicePage,
  deviceOfValue,
  type Reading,
  type ValueRange,
} from '@whombat/home-api';
import { kelvinTrackStops } from '../homeBox/colour';
import { formatHomeNumber, formatHomeStateWord } from '../homeBox/format';
import { type HomeViewOptions, homeSince } from '../homeBox/when';
import { DASH_COMFORT_WORDS, type DashComfortWords, dashComfortWords } from '../i18n/messages/dashComfort';
import type { DashTarget } from './dashboards';

export { DASH_COMFORT_WORDS, type DashComfortWords, dashComfortWords };

/** What a comfort control sends, for the apps, which don't read the Home API's own types. */
export type DashComfortValue = ControlValue;

/* What the widgets name ----------------------------------------------------------------------------------------- */

/** An `air` section as it is kept. Read field by field so a section of another kind gives nothing. */
export interface DashAirWidget {
  title: string | null;
  temperature: string | null;
  humidity: string | null;
  fan: string | null;
}

export interface DashColourLightWidget {
  title: string | null;
  light: string | null;
}

type Loose = { kind?: unknown } & Record<string, unknown>;
const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v : null);

export function dashAirWidget(widget: { kind: string }): DashAirWidget | null {
  const w = widget as Loose;
  if (w.kind !== 'air') return null;
  return {
    title: text(w.title),
    temperature: text(w.temperature),
    humidity: text(w.humidity),
    fan: text(w.fan),
  };
}

export function dashColourLightWidget(widget: { kind: string }): DashColourLightWidget | null {
  const w = widget as Loose;
  if (w.kind !== 'colour_light') return null;
  return { title: text(w.title), light: text(w.light) };
}

/** What the dashboard's answer has of a value: enough of `DashboardView` for these widgets. */
export interface DashComfortValues {
  values: readonly {
    value: string;
    deviceName: string;
    name: string;
    reading: Reading | null;
    control: { word: string; range: ValueRange } | null;
    /** From Home API 2.38: when it was last read, and whether that is recent enough to trust. */
    observed?: string;
    fresh?: boolean;
  }[];
  lights: readonly {
    value: string;
    name: string;
    on: boolean;
    control?: boolean;
    level?: { value: string; percent: number | null; control: boolean } | null;
  }[];
  missing: readonly { kind: string; value?: string }[];
}

type ViewValue = DashComfortValues['values'][number];

/** How a value stands: read now, gone from the Home, never read, read too long ago, or of a kind this can't show. */
export type DashComfortState = 'ok' | 'missing' | 'unknown' | 'stale' | 'unsupported';

function findValue(view: DashComfortValues, id: string | null): ViewValue | 'missing' {
  if (!id) return 'missing';
  return view.values.find((v) => v.value === id) ?? 'missing';
}

function targetOf(id: string, word: string): DashTarget {
  return { device: deviceOfValue(id), control: word, value: id };
}

/** The line under a value that isn't read now: gone, never read, or since when it hasn't been. */
function stateNote(
  state: DashComfortState,
  observed: string | undefined,
  w: DashComfortWords,
  o: HomeViewOptions,
): string | null {
  switch (state) {
    case 'ok':
      return null;
    case 'missing':
      return w.state.missing;
    case 'unknown':
      return w.state.unknown;
    case 'unsupported':
      return w.state.unsupported;
    case 'stale':
      return observed ? w.state.stale.replace('{when}', homeSince(observed, o)) : w.state.unknown;
  }
}

/* Air and ventilation -------------------------------------------------------------------------------------------- */

/** The gauges' scales, as the design draws them: 10–30 °C and 0–100 %. */
export const DASH_AIR_SCALES = {
  temperature: { min: 10, max: 30, unit: '°C' },
  humidity: { min: 0, max: 100, unit: '%' },
} as const;

export interface DashAirGaugeView {
  kind: 'temperature' | 'humidity';
  label: string;
  /** `21.6°`, `46%`; `–` without a reading to show. */
  figure: string;
  /** How far round the arc is filled, 0 to 100; null leaves it empty. */
  progress: number | null;
  /** The scale under it: `10–30 °C`, `0–100%`. */
  scale: string;
  state: DashComfortState;
  note: string | null;
  /** Spoken: “Temperature 21.6 °C”. */
  spoken: string;
}

function gauge(
  kind: 'temperature' | 'humidity',
  id: string | null,
  view: DashComfortValues,
  w: DashComfortWords,
  o: HomeViewOptions,
): DashAirGaugeView {
  const scale = DASH_AIR_SCALES[kind];
  const label = kind === 'temperature' ? w.air.temperature : w.air.humidity;
  const range =
    kind === 'temperature'
      ? `${formatHomeNumber(scale.min, 0, o.locale)}–${formatHomeNumber(scale.max, 0, o.locale)} °C`
      : `${formatHomeNumber(scale.min, 0, o.locale)}–${formatHomeNumber(scale.max, 0, o.locale)}%`;
  const v = findValue(view, id);
  const empty = (state: DashComfortState, observed?: string): DashAirGaugeView => {
    const note = stateNote(state, observed, w, o);
    return {
      kind,
      label,
      figure: '–',
      progress: null,
      scale: range,
      state,
      note,
      spoken: [label, note].filter(Boolean).join(', '),
    };
  };
  if (v === 'missing') return empty('missing');
  const r = v.reading;
  if (!r) return empty('unknown');
  if (r.kind !== 'number' || r.unit !== scale.unit) return empty('unsupported');
  const figure =
    kind === 'temperature'
      ? `${formatHomeNumber(r.value, 1, o.locale)}°`
      : `${formatHomeNumber(Math.round(r.value), 0, o.locale)}%`;
  const progress = Math.min(100, Math.max(0, ((r.value - scale.min) / (scale.max - scale.min)) * 100));
  const state: DashComfortState = v.fresh === false ? 'stale' : 'ok';
  const note = stateNote(state, v.observed, w, o);
  const spokenFigure =
    kind === 'temperature'
      ? `${formatHomeNumber(r.value, 1, o.locale)} °C`
      : `${formatHomeNumber(Math.round(r.value), 0, o.locale)} %`;
  return {
    kind,
    label,
    figure,
    progress: Math.round(progress * 10) / 10,
    scale: range,
    state,
    note,
    spoken: [`${label} ${spokenFigure}`, note].filter(Boolean).join(', '),
  };
}

/** One choice of the fan's speed. */
export interface DashFanChoice {
  key: string;
  /** In the segments: `Auto`, `Low`, `2`. */
  label: string;
  value: ControlValue;
  pressed: boolean;
}

export type DashFanControl =
  /** A few speeds or states: segments. */
  | { kind: 'choices'; choices: DashFanChoice[] }
  /** A speed in many steps: a slider. */
  | { kind: 'slider'; min: number; max: number; step: number; value: number | null; unit: string }
  /** Only on or off. */
  | { kind: 'switch'; on: boolean | null }
  /** Read only here. */
  | { kind: 'none' };

export interface DashFanView {
  name: string;
  /** What it runs at now, beside the fan icon: `Automatic`, `Low`, `40%`; null without a reading. */
  now: string | null;
  control: DashFanControl;
  target: DashTarget | null;
  state: DashComfortState;
  note: string | null;
}

/** At most this many speeds show as segments; more show as a slider. */
const FAN_SEGMENTS_MAX = 5;

function speedWord(state: string, words: Record<string, string>, locale?: string | null): string {
  return Object.hasOwn(words, state) ? (words[state] as string) : formatHomeStateWord(state, locale);
}

function fanNumber(value: number, unit: string, locale?: string | null): string {
  return unit === '%'
    ? `${formatHomeNumber(Math.round(value), 0, locale)}%`
    : formatHomeNumber(value, 0, locale);
}

function fanView(id: string, view: DashComfortValues, w: DashComfortWords, o: HomeViewOptions): DashFanView {
  const v = findValue(view, id);
  if (v === 'missing')
    return {
      name: w.air.fan,
      now: null,
      control: { kind: 'none' },
      target: null,
      state: 'missing',
      note: w.air.fanMissing,
    };
  const r = v.reading;
  const range = v.control?.range ?? null;
  const target = v.control ? targetOf(v.value, v.control.word) : null;
  const short = w.air.speeds as Record<string, string>;
  const long = w.air.speedsLong as Record<string, string>;
  let now: string | null = null;
  if (r?.kind === 'state') now = speedWord(r.state, long, o.locale);
  else if (r?.kind === 'on') now = r.on ? w.air.fanOn : w.air.fanOff;
  else if (r?.kind === 'number') now = fanNumber(r.value, r.unit, o.locale);
  let control: DashFanControl = { kind: 'none' };
  if (range?.kind === 'state')
    control = {
      kind: 'choices',
      choices: range.states.map((s) => ({
        key: s,
        label: speedWord(s, short, o.locale),
        value: s,
        pressed: r?.kind === 'state' && r.state === s,
      })),
    };
  else if (range?.kind === 'number') {
    const steps = Math.floor((range.max - range.min) / range.step + 1e-9) + 1;
    const at = r?.kind === 'number' ? r.value : null;
    if (steps <= FAN_SEGMENTS_MAX)
      control = {
        kind: 'choices',
        choices: Array.from({ length: steps }, (_, i) => {
          const value = Number((range.min + i * range.step).toFixed(6));
          return {
            key: String(value),
            label: fanNumber(value, range.unit, o.locale),
            value,
            pressed: at !== null && Math.abs(at - value) < range.step / 2,
          };
        }),
      };
    else
      control = {
        kind: 'slider',
        min: range.min,
        max: range.max,
        step: range.step,
        value: at,
        unit: range.unit,
      };
  } else if (range?.kind === 'on') control = { kind: 'switch', on: r?.kind === 'on' ? r.on : null };
  const state: DashComfortState = !r ? 'unknown' : v.fresh === false ? 'stale' : 'ok';
  const note =
    control.kind === 'none' && state === 'ok' ? w.air.fanReadOnly : stateNote(state, v.observed, w, o);
  return { name: v.name, now, control, target: control.kind === 'none' ? null : target, state, note };
}

export interface DashAirView {
  title: string;
  temperature: DashAirGaugeView;
  humidity: DashAirGaugeView;
  /** Null when the section names no fan. */
  fan: DashFanView | null;
}

/** Air and ventilation from the dashboard's answer. */
export function dashAirView(widget: DashAirWidget, view: DashComfortValues, o: HomeViewOptions): DashAirView {
  const w = dashComfortWords(o.locale);
  return {
    title: widget.title ?? w.air.title,
    temperature: gauge('temperature', widget.temperature, view, w, o),
    humidity: gauge('humidity', widget.humidity, view, w, o),
    fan: widget.fan ? fanView(widget.fan, view, w, o) : null,
  };
}

/* A colour light ------------------------------------------------------------------------------------------------- */

/** One of a light's values a control sets, as its device page has it. */
interface LampValue {
  target: DashTarget;
  writable: boolean;
}

export interface DashLampPower extends LampValue {
  on: boolean | null;
}
export interface DashLampLevel extends LampValue {
  value: number | null;
  min: number;
  max: number;
  step: number;
}
export interface DashLampWarmth extends LampValue {
  kelvin: number | null;
  min: number;
  max: number;
  step: number;
}
export interface DashLampColour extends LampValue {
  hue: number | null;
  saturation: number | null;
}

/** A light's controls: each only where the device has that value. */
export interface DashLampParts {
  name: string;
  power: DashLampPower | null;
  brightness: DashLampLevel | null;
  warmth: DashLampWarmth | null;
  colour: DashLampColour | null;
}

type PageValue = DevicePage['values'][number];

const wordOf = (id: string) => id.slice(deviceOfValue(id).length + 1);
const isSwitch = (v: PageValue) => v.range?.kind === 'on' || (!v.range && v.reading?.kind === 'on');
const isLevel = (v: PageValue) =>
  (v.range?.kind === 'number' && v.range.unit === '%') ||
  (!v.range && v.reading?.kind === 'number' && v.reading.unit === '%');
const isWarmth = (v: PageValue) =>
  (v.range?.kind === 'number' && v.range.unit === 'K') ||
  (!v.range && v.reading?.kind === 'number' && v.reading.unit === 'K');
const isColour = (v: PageValue) => v.range?.kind === 'colour' || (!v.range && v.reading?.kind === 'colour');

/** Of several values of a kind: the one the section names, else one called as lights call it, else the first. */
function pick(values: readonly PageValue[], test: (v: PageValue) => boolean, named: string, words: string[]) {
  const all = values.filter(test);
  return (
    all.find((v) => v.id === named) ??
    words.map((word) => all.find((v) => wordOf(v.id) === word)).find(Boolean) ??
    all[0] ??
    null
  );
}

const writableOf = (v: PageValue) => v.writable !== false && !!v.range;
const numberOf = (r: Reading | null) => (r?.kind === 'number' ? r.value : null);

/**
 * A light's controls from its device page: its switch, its level in %, its colour temperature in K and its colour, each
 * set by its own word. `named` is the value the section names (its switch or level), which wins among several.
 */
export function dashLampParts(page: DevicePage, named: string): DashLampParts {
  const values = page.values;
  const sw = pick(values, isSwitch, named, ['on', 'switch', 'power']);
  const level = pick(values, isLevel, named, ['brightness', 'level', 'dim']);
  const warm = pick(values, isWarmth, named, [
    'colour-temperature',
    'colour-temp',
    'color-temperature',
    'warmth',
  ]);
  const colour = pick(values, isColour, named, ['colour', 'color']);
  const numberRange = (v: PageValue, min: number, max: number) =>
    v.range?.kind === 'number'
      ? { min: v.range.min, max: v.range.max, step: v.range.step }
      : { min, max, step: 1 };
  return {
    name: page.device.name,
    power: sw
      ? {
          target: targetOf(sw.id, wordOf(sw.id)),
          writable: writableOf(sw),
          on: sw.reading?.kind === 'on' ? sw.reading.on : null,
        }
      : null,
    brightness: level
      ? {
          target: targetOf(level.id, wordOf(level.id)),
          writable: writableOf(level),
          value: numberOf(level.reading),
          ...numberRange(level, 0, 100),
        }
      : null,
    warmth: warm
      ? {
          target: targetOf(warm.id, wordOf(warm.id)),
          writable: writableOf(warm),
          kelvin: numberOf(warm.reading),
          ...numberRange(warm, 2200, 6500),
        }
      : null,
    colour: colour
      ? {
          target: targetOf(colour.id, wordOf(colour.id)),
          writable: writableOf(colour),
          hue: colour.reading?.kind === 'colour' ? colour.reading.hue : null,
          saturation: colour.reading?.kind === 'colour' ? colour.reading.saturation : null,
        }
      : null,
  };
}

/**
 * The light as the dashboard's own answer has it, before or without its device page: only its switch and level. The
 * section names one of the two; a `lights` entry carries both from 2.16.
 */
export function dashLampFromView(view: DashComfortValues, named: string): DashLampParts | null {
  const light = view.lights.find((l) => l.value === named || l.level?.value === named);
  if (light) {
    const level = light.level ?? null;
    const switchIsLevel = level?.value === light.value;
    return {
      name: light.name,
      power: switchIsLevel
        ? null
        : {
            target: targetOf(light.value, wordOf(light.value)),
            writable: light.control !== false,
            on: light.on,
          },
      brightness: level
        ? {
            target: targetOf(level.value, wordOf(level.value)),
            writable: level.control,
            value: level.percent,
            min: 0,
            max: 100,
            step: 1,
          }
        : null,
      warmth: null,
      colour: null,
    };
  }
  const v = findValue(view, named);
  if (v === 'missing') return null;
  const range = v.control?.range;
  const target = v.control ? targetOf(v.value, v.control.word) : targetOf(v.value, wordOf(v.value));
  const on = v.reading?.kind === 'on' || range?.kind === 'on';
  const level = (v.reading?.kind === 'number' && v.reading.unit === '%') || range?.kind === 'number';
  return {
    name: v.deviceName,
    power: on ? { target, writable: !!v.control, on: v.reading?.kind === 'on' ? v.reading.on : null } : null,
    brightness:
      !on && level
        ? {
            target,
            writable: !!v.control,
            value: numberOf(v.reading),
            ...(range?.kind === 'number'
              ? { min: range.min, max: range.max, step: range.step }
              : { min: 0, max: 100, step: 1 }),
          }
        : null,
    warmth: null,
    colour: null,
  };
}

/** Whether the light is on now: its switch, else a level above nothing. */
export function dashLampOn(parts: DashLampParts): boolean | null {
  if (parts.power?.on != null) return parts.power.on;
  const level = parts.brightness?.value;
  return level == null ? null : level > 0;
}

/* Colours -------------------------------------------------------------------------------------------------------- */

export type DashSwatchKey = 'amber' | 'warm' | 'ivory' | 'cool' | 'blue' | 'lilac' | 'rose';

/**
 * The design's row of colours. Whites go to the light's colour temperature where it has one, else as a pale colour;
 * the others only to a light with colour. `show` is the swatch's own paint, a fixed colour of light.
 */
const SWATCHES: readonly {
  key: DashSwatchKey;
  kelvin: number | null;
  colour: { hue: number; saturation: number };
  show: { h: number; s: number; l: number };
}[] = [
  { key: 'amber', kelvin: null, colour: { hue: 34, saturation: 85 }, show: { h: 34, s: 93, l: 72 } },
  { key: 'warm', kelvin: 2700, colour: { hue: 38, saturation: 45 }, show: { h: 38, s: 100, l: 84 } },
  { key: 'ivory', kelvin: 4000, colour: { hue: 43, saturation: 20 }, show: { h: 43, s: 100, l: 93 } },
  { key: 'cool', kelvin: 5500, colour: { hue: 218, saturation: 15 }, show: { h: 218, s: 100, l: 93 } },
  { key: 'blue', kelvin: null, colour: { hue: 218, saturation: 50 }, show: { h: 218, s: 91, l: 81 } },
  { key: 'lilac', kelvin: null, colour: { hue: 254, saturation: 45 }, show: { h: 254, s: 70, l: 79 } },
  { key: 'rose', kelvin: null, colour: { hue: 352, saturation: 45 }, show: { h: 352, s: 80, l: 79 } },
];

export interface DashSwatch {
  key: DashSwatchKey;
  label: string;
  /** A CSS colour (`hsl(34 93% 72%)`) the web paints and the phone parses. */
  paint: string;
  send: { target: DashTarget; value: ControlValue };
  pressed: boolean;
}

/** How near a reading must be to a swatch to show it chosen. */
const HUE_NEAR = 12;
const SATURATION_NEAR = 12;
const KELVIN_NEAR = 150;

function snapTo(n: number, min: number, max: number, step: number) {
  const steps = Math.round((Math.min(max, Math.max(min, n)) - min) / step);
  return Math.min(max, min + steps * step);
}

const hueGap = (a: number, b: number) => {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
};

/**
 * The colours this light can take: whites by warmth where it has it, colours by colour where it has it. `chosen` is
 * the one the person last pressed here, shown chosen until the light reads otherwise; else the reading picks one.
 */
export function dashSwatches(
  parts: DashLampParts,
  w: DashComfortWords,
  chosen?: DashSwatchKey | null,
): DashSwatch[] {
  const { warmth, colour } = parts;
  const out: DashSwatch[] = [];
  for (const s of SWATCHES) {
    const label = w.light.swatches[s.key];
    const paint = `hsl(${s.show.h} ${s.show.s}% ${s.show.l}%)`;
    if (s.kelvin !== null && warmth) {
      const kelvin = snapTo(s.kelvin, warmth.min, warmth.max, warmth.step);
      out.push({ key: s.key, label, paint, send: { target: warmth.target, value: kelvin }, pressed: false });
    } else if (colour) {
      out.push({
        key: s.key,
        label,
        paint,
        send: { target: colour.target, value: { ...s.colour } },
        pressed: false,
      });
    }
  }
  const at = pressedSwatch(out, parts, chosen ?? null);
  return out.map((s) => (s.key === at ? { ...s, pressed: true } : s));
}

function pressedSwatch(all: readonly DashSwatch[], parts: DashLampParts, chosen: DashSwatchKey | null) {
  const near = (s: DashSwatch) => {
    const v = s.send.value;
    if (typeof v === 'number') {
      const k = parts.warmth?.kelvin;
      return k != null && Math.abs(k - v) <= KELVIN_NEAR;
    }
    if (typeof v === 'object' && v !== null) {
      const { hue, saturation } = parts.colour ?? {};
      return (
        hue != null &&
        saturation != null &&
        hueGap(hue, v.hue) <= HUE_NEAR &&
        Math.abs(saturation - v.saturation) <= SATURATION_NEAR
      );
    }
    return false;
  };
  const mine = chosen ? all.find((s) => s.key === chosen) : undefined;
  if (mine && near(mine)) return mine.key;
  // A clear colour says more about the light than its warmth, which many lights keep while showing a colour.
  const saturated = all.find(
    (s) => typeof s.send.value === 'object' && near(s) && (parts.colour?.saturation ?? 0) >= 25,
  );
  if (saturated) return saturated.key;
  return all.find((s) => typeof s.send.value === 'number' && near(s))?.key ?? null;
}

/* Warmth --------------------------------------------------------------------------------------------------------- */

/** The warmth track's colours from the light's lowest to its highest colour temperature, as the device page has them. */
export function dashWarmthStops(min: number, max: number): string[] {
  return kelvinTrackStops(min, max);
}

/** `3850 K`. */
export function dashKelvinText(kelvin: number, locale?: string | null): string {
  return `${formatHomeNumber(Math.round(kelvin), 0, locale)} K`;
}

/** `72%`. */
export function dashPercentText(percent: number, locale?: string | null): string {
  return `${formatHomeNumber(Math.round(percent), 0, locale)}%`;
}

/** The press keys of one widget's controls, the same on both platforms. */
export function dashComfortKey(widget: 'air' | 'colour_light', of: string | null, part: string): string {
  return `${widget}:${of ?? '-'}:${part}`;
}
