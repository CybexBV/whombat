/**
 * The dashboard's chart widgets (Home API 2.38): Compare readings, Energy use by week or month and a reading's gauge.
 * Only the words and the arithmetic: web and phone draw them, each in its own SVG. Compare plots two to four readings in
 * one unit from the box's ranged `history` and leaves a gap wherever a sample is missing; Energy use shows the grid
 * import of `energy`'s week or month with the estimated cost only when the box returns one; a gauge shows a live
 * reading on the range the dashboard saved. A reading the box no longer has, one it hasn't heard from lately and a
 * period with nothing measured each say so instead of drawing a guess.
 */
import { formatLocaleOf } from '@whombat/core/i18n';
import type {
  DashboardRoom,
  DashboardSection,
  DashboardValue,
  EnergyPeriodView,
  HistoryRange,
  HomeEnergy,
  HomeHistory,
  Unit,
} from '@whombat/home-api/v2';
import { formatHomeNumber, formatHomeReading } from '../homeBox/format';
import { homeChartScale, homeList } from '../homeBox/views';
import { type HomeViewOptions, homeClock } from '../homeBox/when';
import { dashChartsWords } from '../i18n/messages/dashCharts';
import { homeEnergyCost, homeEnergyRoles, homeHistoryAxis } from './energy';

export { dashChartsWords };

export type DashCompareWidget = Extract<DashboardSection, { kind: 'compare' }>;
export type DashGaugeWidget = Extract<DashboardSection, { kind: 'gauge' }>;
export type DashUsageWidget = Extract<DashboardSection, { kind: 'usage' }>;

/** A chart colour by token name: `var(--chart2)` on the web, the theme's `chart2` on the phone. */
export type DashChartSwatch = 'chart1' | 'chart2' | 'chart3' | 'chart4';

/** Compare's lines in order: the chart orange first, then blue, as the design has them. */
export const DASH_COMPARE_SWATCHES: readonly DashChartSwatch[] = ['chart2', 'chart1', 'chart3', 'chart4'];
export const DASH_COMPARE_RANGES: readonly HistoryRange[] = ['day', 'week', 'month', 'year'];
export const DASH_USAGE_PERIODS = ['week', 'month'] as const;
export type DashUsagePeriod = (typeof DASH_USAGE_PERIODS)[number];

const fill = (text: string, vars: Record<string, string>) =>
  text.replace(/\{(\w+)\}/g, (all, key: string) => vars[key] ?? all);

/* Figures ----------------------------------------------------------------------------------------------------------- */

/** A figure as a chart writes it: `21.6°`, `46%`, `1.9 kW`, `8.4 kWh`. */
export function dashChartFigure(value: number, unit: Unit, locale?: string | null): string {
  const n = (v: number, d: number) => formatHomeNumber(v, d, locale);
  switch (unit) {
    case '°C':
      return `${n(value, 1)}°`;
    case '%':
      return `${n(Math.round(value), 0)}%`;
    case 'W':
      return Math.abs(value) >= 1000 ? `${n(value / 1000, 1)} kW` : `${n(Math.round(value), 0)} W`;
    case 'm³':
      return `${n(value, 2)} m³`;
    case 'kWh':
    case 'V':
    case 'A':
    case 'm/s':
    case 'mm/h':
      return `${n(value, 1)} ${unit}`;
    default:
      return `${n(Math.round(value), 0)} ${unit}`;
  }
}

/** A gridline's word: `22°`, `50%`, `2.5`. */
export function dashChartTick(value: number, unit: Unit, locale?: string | null): string {
  const n = formatHomeNumber(value, Number.isInteger(Number(value.toFixed(6))) ? 0 : 1, locale);
  if (unit === '°C') return `${n}°`;
  if (unit === '%') return `${n}%`;
  return n;
}

/** A range as a gauge writes it under its figure: `10–30 °C`, `0–100%`, `0–3000 W`. */
export function dashGaugeRangeLabel(
  min: number,
  max: number,
  unit: Unit | null,
  locale?: string | null,
): string {
  const n = (v: number) => formatHomeNumber(v, Number.isInteger(v) ? 0 : 1, locale);
  const span = `${n(min)}–${n(max)}`;
  if (unit === null) return span;
  return unit === '%' ? `${span}%` : `${span} ${unit}`;
}

/** When a reading was last heard: its time today, else its day and time. */
export function dashSeenAt(iso: string, o: HomeViewOptions = {}): string {
  const at = new Date(iso);
  const zone = o.timeZone ? { timeZone: o.timeZone } : {};
  const loc = formatLocaleOf(o.locale);
  const day = (d: Date) => new Intl.DateTimeFormat('en-CA', { ...zone }).format(d);
  if (day(at) === day(o.now ?? new Date())) return homeClock(at, o);
  return new Intl.DateTimeFormat(loc, {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    ...zone,
  }).format(at);
}

/** Freshness as the box reports it: only `fresh: false` says a reading is old; no word proves nothing either way. */
export function dashStale(v: DashboardValue, o: HomeViewOptions = {}): string | null {
  if (v.fresh !== false) return null;
  const w = dashChartsWords(o.locale);
  return v.observed ? fill(w.lastRead, { when: dashSeenAt(v.observed, o) }) : w.notCurrent;
}

/** The values a dashboard resolved, by id; one it lists as missing is gone even when an old copy lingers. */
function resolved(
  view: { values: readonly DashboardValue[]; missing: readonly { kind: string; value?: string }[] },
  id: string,
): DashboardValue | null {
  if (view.missing.some((m) => m.kind === 'value' && m.value === id)) return null;
  return view.values.find((v) => v.value === id) ?? null;
}

/**
 * Names that tell readings apart: their rooms' (`Living room`, `Bedroom`) when each has its own, else their devices',
 * else the device and the value together.
 */
export function dashCompareNames(
  values: readonly DashboardValue[],
  rooms: readonly Pick<DashboardRoom, 'room' | 'name'>[],
): string[] {
  const distinct = (names: (string | null)[]): names is string[] =>
    names.every((n) => n !== null) && new Set(names).size === names.length;
  const byRoom = values.map((v) => (v.room ? (rooms.find((r) => r.room === v.room)?.name ?? null) : null));
  if (distinct(byRoom)) return byRoom;
  const byDevice = values.map((v) => v.deviceName);
  if (distinct(byDevice)) return byDevice;
  return values.map((v) => `${v.deviceName} · ${v.name}`);
}

/* Compare readings -------------------------------------------------------------------------------------------------- */

export interface DashCompareLine {
  value: string;
  name: string;
  swatch: DashChartSwatch;
  /** The live reading in the chart's words (`21.6°`); null before one or when it isn't a number. */
  latest: string | null;
  /** `Last read 16:42` when the box says the reading is old. */
  stale: string | null;
  /** The samples over the range; null is a gap. Empty while the history is being read. */
  samples: readonly (number | null)[];
}

export interface DashCompareTip {
  when: string;
  items: { value: string; name: string; swatch: DashChartSwatch; text: string; gap: boolean }[];
}

export interface DashComparePlot {
  /** Points along the time axis, from the range's start to its newest sample. */
  points: number;
  min: number;
  max: number;
  /** Gridlines: their word and place from the top (0) to the bottom (1). */
  ticks: { label: string; at: number }[];
  /** The time axis's words and their place from the left (0) to the right (1). */
  timeTicks: { label: string; at: number }[];
  /** The plot's name for screen readers and its newest figures. */
  label: string;
  tip: (index: number) => DashCompareTip;
}

export interface DashCompareView {
  title: string;
  lines: DashCompareLine[];
  /** Null while reading, or when nothing was recorded (`nothing`). */
  plot: DashComparePlot | null;
  nothing: boolean;
  /** Lines the box no longer has, and those in another unit than the first: each said under the chart. */
  notes: string[];
  /** None of its readings are left: the card says so instead of a chart. */
  noneLeft: boolean;
}

/** The point nearest to a place along the plot (0–1). */
export function dashPointAt(plot: Pick<DashComparePlot, 'points'>, fraction: number): number {
  const last = Math.max(0, plot.points - 1);
  return Math.max(0, Math.min(last, Math.round(Math.max(0, Math.min(1, fraction)) * last)));
}

/** Day ticks every few hours from midnight, at most five of them. */
function dayTicks(
  history: HomeHistory,
  last: number,
  o: HomeViewOptions,
): { index: number; label: string }[] {
  const perHour = 3_600 / Math.max(1, history.step);
  const hours = (last / perHour) | 0;
  const every = [1, 2, 3, 6, 12].find((h) => Math.floor(hours / h) + 1 <= 5) ?? 12;
  const start = Date.parse(history.start);
  const ticks: { index: number; label: string }[] = [];
  for (let h = 0; h * perHour <= last; h += every) {
    const index = Math.round(h * perHour);
    ticks.push({ index, label: homeClock(new Date(start + index * history.step * 1000), o) });
  }
  return ticks;
}

/** At most `n` words along an axis: every k-th, keeping the first. */
function thin<T>(ticks: readonly T[], n: number): T[] {
  if (ticks.length <= n) return [...ticks];
  const k = Math.ceil(ticks.length / n);
  return ticks.filter((_, i) => i % k === 0);
}

/**
 * Compare readings: the live figure of each reading it names, and once the box answered `history` for them, the plot
 * over the range in their shared unit, from the range's start to its newest sample. A reading the box no longer has
 * and one in another unit are left out and said under the chart.
 */
export function dashCompareView(
  widget: DashCompareWidget,
  view: {
    values: readonly DashboardValue[];
    rooms: readonly Pick<DashboardRoom, 'room' | 'name'>[];
    missing: readonly { kind: string; value?: string }[];
  },
  history: HomeHistory | null,
  range: HistoryRange,
  o: HomeViewOptions = {},
): DashCompareView {
  const w = dashChartsWords(o.locale);
  const title = widget.title ?? w.compare.title;
  const here = widget.values.flatMap((id) => {
    const v = resolved(view, id);
    return v ? [v] : [];
  });
  const gone = widget.values.length - here.length;
  const unitOf = (v: DashboardValue): Unit | null =>
    history?.series.find((s) => s.value === v.value)?.unit ??
    (v.reading?.kind === 'number' ? v.reading.unit : null);
  const unit = here.map(unitOf).find((u) => u !== null) ?? null;
  const shown = here.filter((v) => unit === null || unitOf(v) === null || unitOf(v) === unit);
  const otherUnit = here.length - shown.length;
  const names = dashCompareNames(shown, view.rooms);
  const lines: DashCompareLine[] = shown.map((v, i) => ({
    value: v.value,
    name: names[i] ?? v.name,
    swatch: DASH_COMPARE_SWATCHES[widget.values.indexOf(v.value) % 4] ?? 'chart1',
    latest: v.reading?.kind === 'number' ? dashChartFigure(v.reading.value, v.reading.unit, o.locale) : null,
    stale: dashStale(v, o),
    samples: history?.series.find((s) => s.value === v.value)?.home ?? [],
  }));
  const notes: string[] = [];
  if (gone > 0) notes.push(w.compare.gone(gone));
  if (otherUnit > 0) notes.push(w.compare.otherUnit(otherUnit));
  const base = { title, lines, notes, noneLeft: here.length === 0 };
  // The original one-day history shape may omit range.
  const answered = history?.range ?? 'day';
  if (!history || answered !== range || unit === null || lines.length === 0)
    return { ...base, plot: null, nothing: !!history && answered === range && lines.length > 0 };

  let last = -1;
  for (const l of lines)
    for (let i = l.samples.length - 1; i > last; i--)
      if (typeof l.samples[i] === 'number') {
        last = i;
        break;
      }
  if (last < 0) return { ...base, plot: null, nothing: true };
  const points = Math.max(2, last + 1);
  const all = lines.flatMap((l) => l.samples.slice(0, points));
  const scale = homeChartScale(all);
  const span = scale.max - scale.min || 1;
  const at = (i: number) => i / (points - 1);

  let pointLabel: (i: number) => string;
  let rawTicks: { index: number; label: string }[];
  let period: string;
  if (range === 'day') {
    const start = Date.parse(history.start);
    pointLabel = (i) => homeClock(new Date(start + i * history.step * 1000), o);
    rawTicks = dayTicks(history, points - 1, o);
    period = w.compare.today;
  } else {
    const axis = homeHistoryAxis(history, o);
    pointLabel = axis.pointLabel;
    rawTicks = thin(
      axis.timeTicks.filter((t) => t.index <= points - 1),
      range === 'week' ? 7 : 5,
    );
    period = axis.when;
  }
  const figure = (v: number) => dashChartFigure(v, unit, o.locale);
  const newest = lines
    .flatMap((l) => {
      const v = l.samples
        .slice(0, points)
        .reverse()
        .find((x) => typeof x === 'number');
      return typeof v === 'number' ? [`${l.name} ${figure(v)}`] : [];
    })
    .join(', ');
  const listed = homeList(
    lines.map((l) => l.name),
    o.locale,
  );
  return {
    ...base,
    nothing: false,
    plot: {
      points,
      min: scale.min,
      max: scale.max,
      ticks: scale.ticks.map((t) => ({
        label: dashChartTick(t, unit, o.locale),
        at: (scale.max - t) / span,
      })),
      timeTicks: rawTicks.map((t) => ({ label: t.label, at: at(t.index) })),
      label: `${fill(w.compare.label, { names: listed, period })}. ${newest}`,
      tip: (index) => ({
        when: pointLabel(index),
        items: lines.map((l) => {
          const v = l.samples[index];
          const gap = typeof v !== 'number';
          return {
            value: l.value,
            name: l.name,
            swatch: l.swatch,
            text: gap ? w.compare.noReading : figure(v),
            gap,
          };
        }),
      }),
    },
  };
}

export interface DashCurve {
  /** One smooth path for each run of samples without a gap. */
  paths: string[];
  /** Samples with a gap on both sides, drawn as dots. */
  dots: (readonly [number, number])[];
  /** The newest sample, with its dot. */
  end: readonly [number, number] | null;
}

/**
 * A line in a `width`×`height` box, as the design draws it: a smooth curve through each run of samples, broken where
 * one is missing, its lone samples as dots and a dot at its newest.
 */
export function dashCurve(
  samples: readonly (number | null)[],
  plot: Pick<DashComparePlot, 'points' | 'min' | 'max'>,
  width: number,
  height: number,
): DashCurve {
  const span = plot.max - plot.min || 1;
  const x = (i: number) => (plot.points <= 1 ? 0 : (i / (plot.points - 1)) * width);
  const y = (v: number) => ((plot.max - v) / span) * height;
  const runs: [number, number][][] = [];
  let run: [number, number][] = [];
  for (let i = 0; i < plot.points; i++) {
    const v = samples[i];
    if (typeof v === 'number' && Number.isFinite(v)) run.push([x(i), y(v)]);
    else if (run.length) {
      runs.push(run);
      run = [];
    }
  }
  if (run.length) runs.push(run);
  const f = (n: number) => n.toFixed(1);
  const paths: string[] = [];
  const dots: (readonly [number, number])[] = [];
  for (const r of runs) {
    const first = r[0] as [number, number];
    if (r.length === 1) {
      dots.push(first);
      continue;
    }
    let d = `M${f(first[0])} ${f(first[1])}`;
    for (let k = 1; k < r.length; k++) {
      const [px, py] = r[k - 1] as [number, number];
      const [cx, cy] = r[k] as [number, number];
      const mid = (px + cx) / 2;
      d += ` C${f(mid)} ${f(py)} ${f(mid)} ${f(cy)} ${f(cx)} ${f(cy)}`;
    }
    paths.push(d);
  }
  const lastRun = runs[runs.length - 1];
  const end = lastRun ? (lastRun[lastRun.length - 1] ?? null) : null;
  return { paths, dots, end };
}

/* Energy use -------------------------------------------------------------------------------------------------------- */

export interface DashUsageBar {
  key: string;
  /** Its word under the axis (`Mon`, `5`), or empty. */
  tick: string;
  /** Its moment and amount for the tooltip: `Wed 16 Dec · 8.7 kWh`. */
  tip: string;
  /** Height from 0 to 1; null where nothing was measured (a day to come, or a gap). */
  height: number | null;
}

export interface DashUsageView {
  title: string;
  /** The period's grid import (`43.7`, with `kWh`), or `—`. */
  total: string;
  /** The estimated net cost, only when the box returns one. */
  cost: { label: string; text: string } | null;
  bars: DashUsageBar[];
  /** `14–20 December · Grid import per day`. */
  caption: string;
  label: string;
  nothing: boolean;
  /** No electricity meter: the card says what it needs instead. */
  noMeter: boolean;
}

/** A period's days in words: `14–20 December`, `30 Nov – 6 Dec` across months. */
export function dashUsageSpan(from: string, to: string, o: HomeViewOptions = {}): string {
  const a = new Date(`${from}T12:00:00Z`);
  const b = new Date(`${to}T12:00:00Z`);
  const fmt = new Intl.DateTimeFormat(formatLocaleOf(o.locale), {
    day: 'numeric',
    month: 'long',
    timeZone: 'UTC',
    ...(from.slice(0, 4) !== to.slice(0, 4) ? { year: 'numeric' } : {}),
  });
  if (from === to) return fmt.format(a);
  const range = (fmt as { formatRange?: (x: Date, y: Date) => string }).formatRange;
  const words = typeof range === 'function' ? range.call(fmt, a, b) : `${fmt.format(a)} – ${fmt.format(b)}`;
  // Days of one month close up as the design writes them: `14–20 December`.
  return words.replace(/^(\d+)\s+–\s+(\d+)(?=\s)/u, '$1–$2');
}

/** Bars scaled to a round top three gridlines high. */
function thirdsTop(values: readonly (number | null)[]): number {
  const hi = Math.max(0, ...values.filter((v): v is number => typeof v === 'number'));
  if (hi <= 0) return 1;
  const raw = hi / 3;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = ([1, 2, 2.5, 5, 10].find((m) => m * mag >= raw - 1e-9) ?? 10) * mag;
  return step * 3;
}

/**
 * Energy use: the grid import of the week or the month around today per day, its total and, only when the box returns
 * it, the estimated net cost (earnings when export earned more). Without an electricity meter it says so.
 */
export function dashUsageView(
  widget: DashUsageWidget,
  energy: Pick<HomeEnergy, 'sources' | 'period'> | null,
  today: string,
  o: HomeViewOptions = {},
): DashUsageView | null {
  const w = dashChartsWords(o.locale);
  const title = widget.title ?? w.usage.title;
  if (!energy?.period) return null;
  const view: EnergyPeriodView = energy.period;
  const empty = { title, total: '—', cost: null, bars: [], caption: '', label: '' };
  if (!homeEnergyRoles(energy).has('grid')) return { ...empty, nothing: false, noMeter: true };
  const t = view.totals;
  const zone = o.timeZone ? { timeZone: o.timeZone } : {};
  const loc = formatLocaleOf(o.locale);
  const weekday = new Intl.DateTimeFormat(loc, { weekday: 'short', ...zone });
  const dayNum = new Intl.DateTimeFormat(loc, { day: 'numeric', ...zone });
  const full = new Intl.DateTimeFormat(loc, { weekday: 'short', day: 'numeric', month: 'short', ...zone });
  const values = view.bars.map((b) => b.gridImport);
  const top = thirdsTop(values);
  const week = view.period === 'week';
  const bars = view.bars.map((b, i): DashUsageBar => {
    const at = new Date(b.start);
    const when = full.format(at);
    return {
      key: b.start,
      tick: week ? weekday.format(at) : i % 4 === 0 ? dayNum.format(at) : '',
      tip:
        b.gridImport === null
          ? fill(w.usage.noBar, { when })
          : fill(w.usage.bar, {
              when,
              amount: `${formatHomeNumber(b.gridImport, b.gridImport >= 100 ? 0 : 1, o.locale)} kWh`,
            }),
      height: b.gridImport === null ? null : Math.max(0, Math.min(1, b.gridImport / top)),
    };
  });
  const end = view.to > today ? (today < view.from ? view.from : today) : view.to;
  const span = dashUsageSpan(view.from, end, o);
  return {
    title,
    total:
      t.gridImport === null ? '—' : formatHomeNumber(t.gridImport, t.gridImport >= 100 ? 0 : 1, o.locale),
    cost:
      t.cost === null
        ? null
        : {
            label: t.cost < 0 ? w.usage.earned : w.usage.cost,
            text: homeEnergyCost(Math.abs(t.cost), o.locale),
          },
    bars,
    caption: fill(w.usage.caption, { span, what: w.usage.perDay }),
    label: fill(w.usage.label, { span }),
    nothing: values.every((v) => v === null),
    noMeter: false,
  };
}

/* Gauge ------------------------------------------------------------------------------------------------------------ */

export interface DashGaugeView {
  title: string;
  /** The reading's own name under the figure (`Temperature`). */
  name: string;
  /** `21.6°`, or `—` without a number. */
  figure: string;
  /** How far round the arc (0–1). */
  progress: number;
  swatch: DashChartSwatch;
  /** `10–30 °C`. */
  range: string;
  /** Above or below the saved range: the arc stays full or empty and this says why. */
  out: string | null;
  stale: string | null;
  /** Why there is no figure: no reading yet, or not a number. */
  note: string | null;
  /** The reading is gone: the card says so instead of a gauge. */
  gone: boolean;
  label: string;
}

/** A gauge's colour: the chart orange for warmth, blue for humidity and other percentages, green otherwise. */
export function dashGaugeSwatch(unit: Unit | null): DashChartSwatch {
  if (unit === '°C' || unit === 'K') return 'chart2';
  if (unit === '%') return 'chart1';
  return 'chart3';
}

export function dashGaugeView(
  widget: DashGaugeWidget,
  view: { values: readonly DashboardValue[]; missing: readonly { kind: string; value?: string }[] },
  o: HomeViewOptions = {},
): DashGaugeView {
  const w = dashChartsWords(o.locale);
  const v = resolved(view, widget.value);
  const { min, max } = widget;
  if (!v)
    return {
      title: widget.title ?? w.gauge.title,
      name: '',
      figure: '—',
      progress: 0,
      swatch: 'chart3',
      range: dashGaugeRangeLabel(min, max, null, o.locale),
      out: null,
      stale: null,
      note: null,
      gone: true,
      label: w.gauge.gone,
    };
  const r = v.reading;
  const unit = r?.kind === 'number' ? r.unit : null;
  const range = dashGaugeRangeLabel(min, max, unit, o.locale);
  const num = (x: number) => formatHomeNumber(x, Number.isInteger(x) ? 0 : 1, o.locale);
  const spoken = `${fill(w.gauge.range, { min: num(min), max: num(max) })}${unit ? ` ${unit}` : ''}`;
  const number = r?.kind === 'number' && Number.isFinite(r.value) ? r.value : null;
  const figure = number !== null && unit ? dashChartFigure(number, unit, o.locale) : '—';
  const note = r === null ? w.gauge.noReading : number === null ? w.gauge.notNumber : null;
  const out = number === null ? null : number > max ? w.gauge.above : number < min ? w.gauge.below : null;
  const valueWords = number !== null ? figure : r ? formatHomeReading(r, o.locale) : w.gauge.noReading;
  return {
    title: widget.title ?? v.deviceName,
    name: v.name,
    figure,
    progress: number === null ? 0 : Math.max(0, Math.min(1, (number - min) / (max - min))),
    swatch: dashGaugeSwatch(unit),
    range,
    out,
    stale: dashStale(v, o),
    note,
    gone: false,
    label: fill(w.gauge.label, { name: `${v.deviceName} ${v.name}`, value: valueWords, range: spoken }),
  };
}

/** The gauge's arc as the design draws it: 240° open at the bottom, in a 144×106 box, with `pathLength` 100. */
export const DASH_GAUGE_ARC = 'M18 96A60 60 0 1 1 126 96';
