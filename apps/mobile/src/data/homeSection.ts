/**
 * Whombat Home's section on the phone (docs/decisions/home.md; Whombat Home's design reference): what the phone adds to
 * the shared views of `@whombat/client/home-box` — which tab a link opens, the Devices list's call as the hooks key it,
 * and today's charts as the phone draws them (one unit per chart, the figures' digits, the end labels, “Both” where
 * Home's and Home Assistant's lines end on the same value). Words and figures come from the shared views. Pure.
 */
import {
  type DevicesList,
  formatHomeNumber,
  HOME_TABS,
  type HomeChartScale,
  type HomeDevicesFilter,
  type HomeTab,
  homeChartScale,
} from '@whombat/client/home-box';
import { HOUSEHOLD_PLACES, type HouseholdPlace } from '@whombat/client/home-box-app';

/** The tab a link or a saved place names; Rooms for anything else. */
export function homeTabOf(value: unknown): HomeTab {
  return (HOME_TABS as readonly unknown[]).includes(value) ? (value as HomeTab) : 'rooms';
}

/**
 * A tab of a Home box that speaks the household views (Home API 2.13): Home, Rooms, Routines, Energy and Activity, then
 * today's Devices, Automations and Compare, so every link that names one of those still opens it.
 */
export type HomeHouseholdTab = HouseholdPlace | HomeTab;

/** The tab a link names on such a Home box; Home for anything else. */
export function homeHouseholdTabOf(value: unknown): HomeHouseholdTab {
  if ((HOUSEHOLD_PLACES as readonly unknown[]).includes(value)) return value as HouseholdPlace;
  return (HOME_TABS as readonly unknown[]).includes(value) ? (value as HomeTab) : 'home';
}

/** `{name}`-style words filled in, as the shared views fill theirs. */
export function homeFill(text: string, vars: Record<string, string | number>): string {
  return text.replace(/\{(\w+)\}/g, (all, key: string) => (key in vars ? String(vars[key]) : all));
}

/** The `devices` call for a filter and what is typed in Find, keyed as `useHomeDevices` keys it. */
export function homeDevicesInput(
  filter: HomeDevicesFilter,
  find: string,
  after?: string | null,
): Record<string, unknown> {
  const input: Record<string, unknown> = {};
  if (filter.kind === 'maker') input.maker = filter.maker;
  if (filter.kind === 'differs') input.differs = true;
  const typed = find.trim();
  if (typed) input.find = typed.slice(0, 80);
  if (after) input.after = after;
  return input;
}

/** The pages of the Devices list read so far as one list: the first page's counts, every page's rows, the last's `next`. */
export function homeDevicesPages(pages: readonly (DevicesList | undefined)[]): DevicesList | null {
  const first = pages[0];
  if (!first) return null;
  const read: DevicesList[] = [];
  for (const page of pages) {
    if (!page) break;
    read.push(page);
  }
  const seen = new Set<string>();
  const rows = read.flatMap((p) => p.rows).filter((r) => !seen.has(r.id) && !!seen.add(r.id));
  return { ...first, rows, next: read[read.length - 1]?.next ?? null };
}

/* Charts ------------------------------------------------------------------------------------------------------------ */

/** One series of a `history` answer: its unit and its points (Home's, and Home Assistant's while Compare runs). */
export interface HomeSeriesIn {
  unit: string;
  home: readonly (number | null)[];
  homeAssistant?: readonly (number | null)[] | null;
}

/** A line as the phone draws it. */
export interface HomeChartLine {
  key: string;
  name: string;
  values: (number | null)[];
  swatch: 'chart1' | 'chart2' | 'chart3' | 'chart4' | 'mut';
  dash?: boolean;
  area?: boolean;
}

export interface HomeChartPlan {
  lines: HomeChartLine[];
  /** The unit the chart is drawn in: watts become kilowatts once a line reaches 1 kW. */
  unit: string;
  scale: HomeChartScale;
  /** A tick's words (`18`, `1.0`, `50`). */
  tick: (value: number) => string;
  /** A value with its unit, as a line's end and the chart's spoken value say it (`21.8 °C`, `1.9 kW`). */
  value: (value: number) => string;
}

/** Digits a figure keeps in a unit: one for °C, kW and kWh, none for %, W and the rest, as the tiles write them. */
function unitDigits(unit: string): number {
  return unit === '°C' || unit === 'kW' || unit === 'kWh' || unit === 'V' || unit === 'A' ? 1 : 0;
}

/** Digits a tick needs for its step (`0.5` → 1), and at least the unit's own for kilowatts (`1.0`, as drawn). */
function tickDigits(ticks: readonly number[], unit: string): number {
  const step = ticks.length > 1 ? Math.abs((ticks[1] as number) - (ticks[0] as number)) : 1;
  const own = step > 0 && step < 1 ? Math.min(2, Math.ceil(-Math.log10(step) - 1e-9)) : 0;
  return Math.max(own, unit === 'kW' ? 1 : 0);
}

/**
 * Today's chart for some lines of one unit: watts in kilowatts once any line reaches 1 kW; a percentage on 0 to 100
 * (the battery's day, as drawn); anything else on a tidy scale over its values (`homeChartScale`), from 0 for power.
 */
export function homeChartPlan(
  lines: readonly HomeChartLine[],
  unit: string,
  locale?: string | null,
): HomeChartPlan {
  const all = lines.flatMap((l) => l.values).filter((v): v is number => typeof v === 'number');
  const kilo = unit === 'W' && all.some((v) => Math.abs(v) >= 1000);
  const shown = kilo ? 'kW' : unit;
  const drawn = kilo
    ? lines.map((l) => ({ ...l, values: l.values.map((v) => (v === null ? null : v / 1000)) }))
    : lines.map((l) => ({ ...l, values: [...l.values] }));
  const values = drawn.flatMap((l) => l.values);
  const scale: HomeChartScale =
    shown === '%'
      ? { min: 0, max: 100, ticks: [0, 50, 100] }
      : homeChartScale(values, shown === 'W' || shown === 'kW' ? 0 : undefined);
  const digits = tickDigits(scale.ticks, shown);
  return {
    lines: drawn,
    unit: shown,
    scale,
    tick: (v) => formatHomeNumber(v, digits, locale),
    value: (v) => `${formatHomeNumber(v, unitDigits(shown), locale)} ${shown}`,
  };
}

/** The newest value of a line, or null before any was read. */
export function homeLastValue(values: readonly (number | null)[]): { index: number; value: number } | null {
  for (let i = values.length - 1; i >= 0; i--) {
    const v = values[i];
    if (typeof v === 'number') return { index: i, value: v };
  }
  return null;
}

export interface HomeEndLabel {
  key: string;
  /** The line's name, or the one word for lines that end together (“Both”). */
  name: string;
  value: string;
  /** The value it stands at, for its height. */
  at: number;
  index: number;
}

/**
 * The words at the end of the lines (“Using 1.9 kW”): one per line, or one for all where every line ends on the same
 * figure (“Both 21.8 °C”, the design's phone width).
 */
export function homeEndLabels(plan: HomeChartPlan, both: string): HomeEndLabel[] {
  const ends = plan.lines.flatMap((l) => {
    const last = homeLastValue(l.values);
    return last
      ? [{ key: l.key, name: l.name, value: plan.value(last.value), at: last.value, index: last.index }]
      : [];
  });
  const first = ends[0];
  if (first && ends.length > 1 && ends.every((e) => e.value === first.value))
    return [{ ...first, key: 'both', name: both }];
  return ends;
}

/** A series of a `history` answer as a chart's lines: Home's solid, Home Assistant's dashed under it when there. */
export function homeCompareLines(
  series: HomeSeriesIn,
  names: { home: string; homeAssistant: string },
): HomeChartLine[] {
  const lines: HomeChartLine[] = [];
  if (series.homeAssistant)
    lines.push({
      key: 'ha',
      name: names.homeAssistant,
      values: [...series.homeAssistant],
      swatch: 'mut',
      dash: true,
    });
  lines.push({ key: 'home', name: names.home, values: [...series.home], swatch: 'chart1' });
  return lines;
}

const SERIES_SWATCHES = ['chart1', 'chart2', 'chart3', 'chart4'] as const;

/**
 * A device page's chart of today, as the web draws it: one value with Home Assistant's reading of it gives Home's line
 * and Home Assistant's dashed beside it (`beside`); several values one line each in the chart colours. Drawn in the
 * first value's unit.
 */
export function homeDeviceLines(
  series: readonly (HomeSeriesIn & { value: string })[],
  names: readonly { id: string; name: string }[],
  words: { home: string; homeAssistant: string },
): { lines: HomeChartLine[]; unit: string; beside: boolean } | null {
  const first = series[0];
  if (!first) return null;
  const beside = series.length === 1 && !!first.homeAssistant;
  const lines = beside
    ? homeCompareLines(first, words)
    : series.map(
        (s, i): HomeChartLine => ({
          key: s.value,
          name: names.find((n) => n.id === s.value)?.name ?? s.value,
          values: [...s.home],
          swatch: SERIES_SWATCHES[i % SERIES_SWATCHES.length] ?? 'chart1',
        }),
      );
  return { lines, unit: first.unit, beside };
}
