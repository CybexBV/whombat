/**
 * The dashboard's insight widgets: a reading's statistics over a day, week or month, where the power goes, and the
 * devices' activity timeline. Only the words and the arithmetic: web and phone draw them, each in its own SVG.
 *
 * - Statistics reads one number's ranged `history`: its low, average and high and a line over the period, with the
 *   bucket extremes the box sends for longer ranges. The person can step to earlier periods and back.
 * - Power breakdown shares out the live readings in watts of the values it names, or their average over today or the
 *   week from `history`. A reading in another unit, one giving power back and one that isn't current are said under it.
 * - The timeline lists what switched, opened or noticed someone: each value's last change from `devices` (`since`), and
 *   every change while the page is open, which the live `values` messages write into that list.
 *
 * Nothing is guessed: a reading the box no longer has, a period with nothing measured and an answer that couldn't be
 * read again each say so.
 */
import type {
  DashboardRoom,
  DashboardSection,
  DashboardValue,
  DeviceKind,
  DeviceRow,
  HistoryRange,
  HomeHistory,
  Reading,
  Unit,
  Value,
} from '@whombat/home-api/v2';
import { formatHomeNumber, formatHomeReading } from '../homeBox/format';
import { homeChartDay, homeList } from '../homeBox/views';
import { type HomeViewOptions, homeClock, homeDayKey } from '../homeBox/when';
import { dashInsightsWords } from '../i18n/messages/dashInsights';
import { type DashChartSwatch, dashChartFigure, dashSeenAt, dashStale } from './dashChartWidgets';
import { homeHistoryAxis, homeShiftDay } from './energy';
import { fillWords } from './words';

export { dashInsightsWords };

/** The sections these widgets draw, as the dashboard keeps them. */
export type DashStatisticsWidget = Extract<DashboardSection, { kind: 'statistics' }>;
export type DashDistributionWidget = Extract<DashboardSection, { kind: 'distribution' }>;
export type DashTimelineWidget = Extract<DashboardSection, { kind: 'timeline' }>;
export type DashInsightWidget = DashStatisticsWidget | DashDistributionWidget | DashTimelineWidget;
export const DASH_INSIGHT_KINDS = ['statistics', 'distribution', 'timeline'] as const;

/** Whether a section is one of the insight widgets. */
export function isDashInsightWidget(section: { kind: string }): section is DashInsightWidget {
  return (DASH_INSIGHT_KINDS as readonly string[]).includes(section.kind);
}

type ResolvedView = {
  values: readonly DashboardValue[];
  missing: readonly { kind: string; value?: string }[];
  rooms: readonly Pick<DashboardRoom, 'room' | 'name'>[];
};

/** A value the dashboard resolved; one it lists as missing is gone even when an old copy lingers. */
function resolved(view: Omit<ResolvedView, 'rooms'>, id: string): DashboardValue | null {
  if (view.missing.some((m) => m.kind === 'value' && m.value === id)) return null;
  return view.values.find((v) => v.value === id) ?? null;
}

const finite = (v: number | null | undefined): v is number => typeof v === 'number' && Number.isFinite(v);

/** When an answer on screen was read, said when reading it again failed. */
export function dashOldData(updatedAt: number, o: HomeViewOptions = {}): string {
  return fillWords(dashInsightsWords(o.locale).oldData, {
    when: dashSeenAt(new Date(updatedAt).toISOString(), o),
  });
}

/* Statistics -------------------------------------------------------------------------------------------------------- */

export const DASH_STAT_RANGES = ['day', 'week', 'month'] as const satisfies readonly HistoryRange[];
export type DashStatRange = (typeof DASH_STAT_RANGES)[number];

export interface DashStatsPlot {
  /** Points along the time axis, from the period's start to its newest sample. */
  points: number;
  min: number;
  max: number;
  /** The time axis's words and their place from the left (0) to the right (1). */
  timeTicks: { label: string; at: number }[];
  /** The plot's name for screen readers, with its low, average and high. */
  label: string;
  tip: (index: number) => { when: string; text: string; gap: boolean };
}

export interface DashStatsView {
  state: 'shown' | 'gone' | 'notNumber';
  title: string;
  /** The unit beside the title (`°C`); null before the box said one. */
  unit: string | null;
  /** Where the reading is: its room, else its device. */
  place: string;
  /** The live reading (`21.6°`), or null. */
  latest: string | null;
  /** `Last read 16:42` when the box says the reading is old. */
  stale: string | null;
  /** `Today`, `Wed 16 Dec`, `14 Dec – 20 Dec`; empty before the first answer. */
  period: string;
  /** Low, average and high, once the period has samples. */
  stats: { key: 'low' | 'average' | 'high'; label: string; text: string }[] | null;
  samples: readonly (number | null)[];
  plot: DashStatsPlot | null;
  /** The period was read and has no samples. */
  nothing: boolean;
}

/** Whether an answer is the one asked for: its range, and the day asked for inside its days. */
export function dashHistoryFits(history: HomeHistory | null, range: HistoryRange, day: string): boolean {
  if (!history || (history.range ?? 'day') !== range) return false;
  const to = history.to ?? history.day;
  return history.day <= day && day <= to;
}

/**
 * The day to ask for to see the period before (`-1`) or after (`1`) the one shown; null when there is none after
 * today, or nothing has been read yet.
 */
export function dashStatsStep(history: HomeHistory | null, dir: -1 | 1, today: string): string | null {
  if (!history) return null;
  if (dir < 0) return homeShiftDay(history.day, -1);
  const to = history.to ?? history.day;
  if (to >= today) return null;
  const next = homeShiftDay(to, 1);
  return next > today ? today : next;
}

function dayWords(day: string, today: string, o: HomeViewOptions): string {
  if (day === today) return dashInsightsWords(o.locale).statistics.today;
  return new Intl.DateTimeFormat(o.locale ?? undefined, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  }).format(new Date(`${day}T12:00:00Z`));
}

/** At most `n` words along an axis, keeping the first and spreading the rest. */
function thin<T>(ticks: readonly T[], n: number): T[] {
  if (ticks.length <= n) return [...ticks];
  const k = Math.ceil(ticks.length / n);
  return ticks.filter((_, i) => i % k === 0);
}

/**
 * Statistics of one reading: its live figure and, once the box answered `history` for the period asked for, its low,
 * average and high and the line. A reading the box no longer has, and one that isn't a number, say so instead.
 */
export function dashStatisticsView(
  widget: DashStatisticsWidget,
  view: ResolvedView,
  history: HomeHistory | null,
  range: DashStatRange,
  day: string,
  today: string,
  o: HomeViewOptions = {},
): DashStatsView {
  const w = dashInsightsWords(o.locale).statistics;
  const v = resolved(view, widget.value);
  const empty = {
    latest: null,
    stale: null,
    period: '',
    stats: null,
    samples: [],
    plot: null,
    nothing: false,
  };
  if (!v) return { ...empty, state: 'gone', title: widget.title ?? w.title, unit: null, place: '' };
  const place = (v.room && view.rooms.find((r) => r.room === v.room)?.name) || v.deviceName;
  const title = widget.title ?? v.name;
  const fits = dashHistoryFits(history, range, day) ? history : null;
  const series = fits?.series.find((s) => s.value === v.value) ?? null;
  const readingUnit = v.reading?.kind === 'number' ? v.reading.unit : null;
  const unit: Unit | null = series?.unit ?? readingUnit;
  if (v.reading !== null && v.reading.kind !== 'number' && !series)
    return { ...empty, state: 'notNumber', title, unit: null, place };
  const latest =
    v.reading?.kind === 'number' && finite(v.reading.value)
      ? dashChartFigure(v.reading.value, v.reading.unit, o.locale)
      : null;
  const base = { state: 'shown' as const, title, unit, place, latest, stale: dashStale(v, o) };
  if (!fits || !series || unit === null)
    return { ...base, period: '', stats: null, samples: [], plot: null, nothing: !!fits };

  const samples = series.home;
  const lows = series.min ?? samples;
  const highs = series.max ?? samples;
  const present = samples.filter(finite);
  let last = -1;
  for (let i = samples.length - 1; i >= 0; i--)
    if (finite(samples[i])) {
      last = i;
      break;
    }
  const axis = range === 'day' ? null : homeHistoryAxis(fits, o);
  const period = range === 'day' ? dayWords(fits.day, today, o) : (axis?.when ?? '');
  if (last < 0 || present.length === 0)
    return { ...base, period, stats: null, samples, plot: null, nothing: true };

  const figure = (x: number) => dashChartFigure(x, unit, o.locale);
  const low = Math.min(...lows.filter(finite), ...present);
  const high = Math.max(...highs.filter(finite), ...present);
  const average = present.reduce((a, b) => a + b, 0) / present.length;
  const stats = [
    { key: 'low' as const, label: w.low, text: figure(low) },
    { key: 'average' as const, label: w.average, text: figure(average) },
    { key: 'high' as const, label: w.high, text: figure(high) },
  ];
  const points = Math.max(2, last + 1);
  const at = (i: number) => i / (points - 1);
  let pointLabel: (i: number) => string;
  let raw: { index: number; label: string }[];
  if (axis) {
    pointLabel = axis.pointLabel;
    raw = axis.timeTicks;
  } else {
    const d = homeChartDay(fits);
    pointLabel = d.pointLabel;
    raw = d.timeTicks;
  }
  const lo = Math.min(...present);
  const hi = Math.max(...present);
  const pad = hi - lo < 1e-9 ? 1 : 0;
  return {
    ...base,
    period,
    stats,
    samples,
    nothing: false,
    plot: {
      points,
      min: lo - pad,
      max: hi + pad,
      timeTicks: thin(
        raw.filter((t) => t.index <= points - 1),
        4,
      ).map((t) => ({ label: t.label, at: at(t.index) })),
      label: `${fillWords(w.label, { name: `${place} ${title}`, period })}. ${stats.map((s) => `${s.label} ${s.text}`).join(', ')}`,
      tip: (index) => {
        const x = samples[index];
        return finite(x)
          ? { when: pointLabel(index), text: figure(x), gap: false }
          : { when: pointLabel(index), text: w.noReading, gap: true };
      },
    },
  };
}

/**
 * The area under a line drawn by `dashCurve`, one closed shape for each run without a gap, down to `height`.
 */
export function dashAreas(paths: readonly string[], height: number): string[] {
  return paths.flatMap((d) => {
    const first = /^M(-?[\d.]+)/.exec(d)?.[1];
    const last = /(-?[\d.]+) -?[\d.]+$/.exec(d)?.[1];
    if (first === undefined || last === undefined) return [];
    return [`${d} L${last} ${height} L${first} ${height} Z`];
  });
}

/* Power breakdown --------------------------------------------------------------------------------------------------- */

export const DASH_DISTRIBUTION_PERIODS = ['now', 'day', 'week'] as const;
export type DashDistributionPeriod = (typeof DASH_DISTRIBUTION_PERIODS)[number];

/** The design's order: the chart orange, blue, green, then violet for the rest. */
export const DASH_SHARE_SWATCHES: readonly DashChartSwatch[] = ['chart2', 'chart1', 'chart3', 'chart4'];

export interface DashSharePart {
  key: string;
  name: string;
  swatch: DashChartSwatch;
  watts: number;
  /** Its share of the total, 0–100. */
  share: number;
  /** `46%`. */
  percent: string;
  /** `1.24 kW · 46% of the total`, said when it is chosen. */
  detail: string;
  /** For Other: the names it holds. */
  members: string[];
}

export interface DashDistributionView {
  state: 'shown' | 'none' | 'nothing' | 'loading' | 'noneLeft';
  title: string;
  /** The total in the unit beside it: `2.68` and `kW in use`. */
  total: string;
  totalLine: string;
  parts: DashSharePart[];
  /** Where each part's arc starts and how long it is, out of 100 round the ring. */
  arcs: { start: number; length: number }[];
  /** `Oven uses the most · 1.24 kW`. */
  most: string | null;
  label: string;
  notes: string[];
}

/** Watts as the breakdown writes them: `460 W`, `1.24 kW`. */
export function dashWatts(watts: number, locale?: string | null): string {
  return Math.abs(watts) >= 1000
    ? `${formatHomeNumber(watts / 1000, 2, locale)} kW`
    : `${formatHomeNumber(Math.round(watts), 0, locale)} W`;
}

/** Names that tell the readings apart: their devices', else the device and the value together. */
function shareNames(values: readonly DashboardValue[]): string[] {
  const byDevice = values.map((v) => v.deviceName);
  if (new Set(byDevice).size === byDevice.length) return byDevice;
  return values.map((v) => `${v.deviceName} · ${v.name}`);
}

/** The arcs of a ring split into parts, with a hair's gap between them as the design draws it. */
export function dashRingArcs(shares: readonly number[]): { start: number; length: number }[] {
  if (shares.length <= 1) return shares.map(() => ({ start: 0, length: 100 }));
  let offset = 0;
  return shares.map((share) => {
    const start = offset;
    offset += share;
    return { start, length: Math.max(0, share - 0.85) };
  });
}

/** A series' average over the period, from the samples it has; null without any. */
export function dashSeriesAverage(samples: readonly (number | null)[]): number | null {
  const xs = samples.filter(finite);
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
}

/**
 * Power breakdown: the readings in watts it names, now or on average over the period (`averages`, by value, null while
 * reading). The three largest and Other when there are more than four; the largest uses the most.
 */
export function dashDistributionView(
  widget: DashDistributionWidget,
  view: Omit<ResolvedView, 'rooms'>,
  period: DashDistributionPeriod,
  averages: ReadonlyMap<string, number | null> | null,
  o: HomeViewOptions = {},
): DashDistributionView {
  const w = dashInsightsWords(o.locale).distribution;
  const title = widget.title ?? w.title;
  const here = widget.values.flatMap((id) => {
    const v = resolved(view, id);
    return v ? [v] : [];
  });
  const empty = { title, total: '—', totalLine: '', parts: [], arcs: [], most: null, label: '' };
  if (here.length === 0) return { ...empty, state: 'noneLeft', notes: [] };
  const notes: string[] = [];
  const gone = widget.values.length - here.length;
  if (gone > 0) notes.push(w.gone(gone));

  let notPower = 0;
  let giving = 0;
  let stale = 0;
  const counted: { v: DashboardValue; watts: number }[] = [];
  for (const v of here) {
    const r = v.reading;
    if (r !== null && (r.kind !== 'number' || r.unit !== 'W')) {
      notPower++;
      continue;
    }
    if (period === 'now') {
      if (r === null || !finite(r.value) || v.fresh === false) stale++;
      if (r === null || !finite(r.value)) continue;
      if (r.value < 0) giving++;
      else counted.push({ v, watts: r.value });
    } else {
      const avg = averages?.get(v.value) ?? null;
      if (avg === null) continue;
      if (avg < 0) giving++;
      else counted.push({ v, watts: avg });
    }
  }
  if (notPower > 0) notes.push(w.notPower(notPower));
  if (giving > 0) notes.push(w.giving(giving));
  if (stale > 0) notes.push(w.stale(stale));
  if (period !== 'now' && averages === null) return { ...empty, state: 'loading', notes };

  const sum = counted.reduce((a, c) => a + c.watts, 0);
  if (sum <= 0) return { ...empty, state: period === 'now' ? 'none' : 'nothing', notes };

  const names = shareNames(counted.map((c) => c.v));
  const rows = counted
    .map((c, i) => ({ key: c.v.value, name: names[i] ?? c.v.name, watts: c.watts }))
    .sort((a, b) => b.watts - a.watts);
  const top = rows.length > 4 ? rows.slice(0, 3) : rows;
  const rest = rows.length > 4 ? rows.slice(3) : [];
  const grouped = [
    ...top.map((r) => ({ ...r, members: [] as string[] })),
    ...(rest.length
      ? [
          {
            key: 'other',
            name: w.other,
            watts: rest.reduce((a, r) => a + r.watts, 0),
            members: rest.map((r) => r.name),
          },
        ]
      : []),
  ];
  const parts: DashSharePart[] = grouped.map((g, i) => {
    const share = (100 * g.watts) / sum;
    const percent = `${formatHomeNumber(Math.round(share), 0, o.locale)}%`;
    return {
      ...g,
      swatch: DASH_SHARE_SWATCHES[i] ?? 'chart4',
      share,
      percent,
      detail: fillWords(w.share, { value: dashWatts(g.watts, o.locale), share: percent }),
    };
  });
  const kilo = sum >= 1000;
  const total = kilo
    ? formatHomeNumber(sum / 1000, 2, o.locale)
    : formatHomeNumber(Math.round(sum), 0, o.locale);
  const unitWord = kilo ? 'kW' : 'W';
  const first = rows[0];
  const periodWord = dashInsightsWords(o.locale).distribution.periods[period];
  return {
    state: 'shown',
    title,
    total,
    totalLine: fillWords(period === 'now' ? w.inUse : w.average, { unit: unitWord }),
    parts,
    arcs: dashRingArcs(parts.map((p) => p.share)),
    most: first ? fillWords(w.most, { name: first.name, value: dashWatts(first.watts, o.locale) }) : null,
    label: fillWords(w.label, {
      period: periodWord,
      parts: homeList(
        parts.map((p) => `${p.name} ${p.percent}`),
        o.locale,
      ),
    }),
    notes,
  };
}

/* Activity timeline ------------------------------------------------------------------------------------------------- */

export const DASH_TIMELINE_FILTERS = ['all', 'devices', 'sensors'] as const;
export type DashTimelineFilter = (typeof DASH_TIMELINE_FILTERS)[number];
export const DASH_TIMELINE_RANGES = ['today', 'week'] as const;
export type DashTimelineRange = (typeof DASH_TIMELINE_RANGES)[number];

type EventReading = Extract<Reading, { kind: 'on' | 'open' | 'presence' | 'state' }>;

/** One change as it was read: kept raw so the words follow the language the page shows now. */
export interface DashTimelineEntry {
  key: string;
  value: string;
  at: string;
  reading: EventReading;
  deviceName: string;
  /** The value's own name when it isn't the device's main one; null for the main one. */
  part: string | null;
  room: string | null;
  deviceKind: DeviceKind;
  group: 'devices' | 'sensors';
}

/** What switches, opens or notices someone: measurements belong in charts, not in a list of moments. */
function eventReading(r: Reading | null): r is EventReading {
  return r !== null && (r.kind === 'on' || r.kind === 'open' || r.kind === 'presence' || r.kind === 'state');
}

/** What the person sets is a device; what only reports is a sensor. Before 1.2 the kind of reading says it. */
function groupOf(v: Value, r: EventReading): DashTimelineEntry['group'] {
  if (v.writable !== undefined) return v.writable ? 'devices' : 'sensors';
  return r.kind === 'on' || r.kind === 'state' ? 'devices' : 'sensors';
}

/** Each value's last change in the list `devices` answers, kept current by the live `values` messages. */
export function dashTimelineEntries(rows: readonly DeviceRow[]): DashTimelineEntry[] {
  const out: DashTimelineEntry[] = [];
  for (const row of rows)
    for (const [v, main] of [
      ...(row.main ? [[row.main, true] as const] : []),
      ...row.more.map((m) => [m, false] as const),
    ]) {
      if (!v.since || !eventReading(v.reading)) continue;
      out.push({
        key: `${v.id}@${v.since}`,
        value: v.id,
        at: v.since,
        reading: v.reading,
        deviceName: row.name,
        part: main ? null : v.name,
        room: row.roomName,
        deviceKind: row.kind,
        group: groupOf(v, v.reading),
      });
    }
  return out;
}

/**
 * The changes the dashboard's own values carry (`changed`), for when the device list can't be read: a value that is
 * set from here is a device, one only read a sensor.
 */
export function dashTimelineFromValues(values: readonly DashboardValue[]): DashTimelineEntry[] {
  return values.flatMap((v) =>
    v.changed && eventReading(v.reading)
      ? [
          {
            key: `${v.value}@${v.changed}`,
            value: v.value,
            at: v.changed,
            reading: v.reading,
            deviceName: v.deviceName,
            part: null,
            room: null,
            deviceKind: v.deviceKind,
            group: v.control ? ('devices' as const) : ('sensors' as const),
          },
        ]
      : [],
  );
}

/** The session's log with what the list says now: newest first, each change once, at most `max`. */
export function dashTimelineMerge(
  log: readonly DashTimelineEntry[],
  entries: readonly DashTimelineEntry[],
  max = 300,
): DashTimelineEntry[] {
  const byKey = new Map(log.map((e) => [e.key, e]));
  let added = false;
  for (const e of entries)
    if (!byKey.has(e.key)) {
      byKey.set(e.key, e);
      added = true;
    }
  if (!added && log.length <= max) return log as DashTimelineEntry[];
  return [...byKey.values()].sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, max);
}

/** The swatch of a change: switching orange, opening blue, someone there green, any other state violet. */
const TONE: Record<EventReading['kind'], DashChartSwatch> = {
  on: 'chart2',
  open: 'chart1',
  presence: 'chart3',
  state: 'chart4',
};

export interface DashTimelineRow {
  key: string;
  /** `17:58` today, else its day and time. */
  time: string;
  text: string;
  sub: string;
  swatch: DashChartSwatch;
  kind: EventReading['kind'];
  deviceKind: DeviceKind;
}

export interface DashTimelineView {
  rows: DashTimelineRow[];
  /** Changes in the period beyond `limit`. */
  more: number;
  /** Why the list is empty; null when it isn't. */
  empty: string | null;
}

/** The changes in the period and of the kind chosen, newest first, the first `limit` of them. */
export function dashTimelineView(
  log: readonly DashTimelineEntry[],
  filter: DashTimelineFilter,
  range: DashTimelineRange,
  limit: number,
  o: HomeViewOptions = {},
): DashTimelineView {
  const w = dashInsightsWords(o.locale).timeline;
  const now = o.now ?? new Date();
  const today = homeDayKey(now, o);
  const weekAgo = now.getTime() - 7 * 86_400_000;
  const shown = log.filter(
    (e) =>
      (filter === 'all' || e.group === filter) &&
      (range === 'today' ? homeDayKey(new Date(e.at), o) === today : Date.parse(e.at) >= weekAgo),
  );
  const rows = shown.slice(0, limit).map((e): DashTimelineRow => {
    const name = e.part ? `${e.deviceName} · ${e.part}` : e.deviceName;
    const r = e.reading;
    const text =
      r.kind === 'on'
        ? fillWords(r.on ? w.on : w.off, { name })
        : r.kind === 'open'
          ? fillWords(r.open ? w.opened : w.closed, { name })
          : r.kind === 'presence'
            ? fillWords(r.present ? w.present : w.absent, { name })
            : fillWords(w.state, { name, state: formatHomeReading(r, o.locale) });
    return {
      key: e.key,
      time: homeDayKey(new Date(e.at), o) === today ? homeClock(e.at, o) : dashSeenAt(e.at, o),
      text,
      sub: e.room ?? '',
      swatch: TONE[r.kind],
      kind: r.kind,
      deviceKind: e.deviceKind,
    };
  });
  return {
    rows,
    more: Math.max(0, shown.length - limit),
    empty: shown.length ? null : range === 'today' ? w.empty : w.emptyWeek,
  };
}
