/**
 * Energy for any home (Home API 2.8, docs/decisions/home.md): the Energy tab's Day, Week, Month and Year bars, their
 * totals and cost, the energy settings (which device value is the grid, the sun, the battery, the car and the gas, and
 * the tariff), and a device value's week, month and year. Only the words and the arithmetic: web and phone draw them.
 */
import { formatLocaleCurrency, formatLocaleOf } from '@whombat/core/i18n';
import {
  ENERGY_ROLES,
  type EnergyPeriod,
  type EnergyPeriodView,
  type EnergyRole,
  type EnergyRoleSetting,
  type EnergySourceAssignment,
  type EnergyTariff,
  type HistoryRange,
  HOME_ENERGY_MINOR,
  type HomeApiVersion,
  type HomeEnergy,
  type HomeHistory,
} from '@whombat/home-api/v2';
import { formatHomeNumber } from '../homeBox/format';
import type { HomeTileView } from '../homeBox/views';
import type { HomeViewOptions } from '../homeBox/when';
import { clientTree } from '../i18n/catalog';
import { HOME_ENERGY_WORDS } from '../i18n/messages/homeEnergy';

export type { EnergyPeriod, EnergyRole, HistoryRange } from '@whombat/home-api/v2';

/** The Energy tab's periods, in the switcher's order. */
export const HOME_ENERGY_PERIODS: readonly EnergyPeriod[] = ['day', 'week', 'month', 'year'];

/** Whether a Home box speaks energy for any home: periods, sources by role, the tariff and ranged history. */
export function homeEnergySpoken(api: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined): boolean {
  return !!api && api.major === 2 && api.minor >= HOME_ENERGY_MINOR;
}

export function homeEnergyWords(locale?: string | null) {
  return clientTree(locale, HOME_ENERGY_WORDS);
}

const fill = (text: string, vars: Record<string, string>) =>
  text.replace(/\{(\w+)\}/g, (all, key: string) => vars[key] ?? all);

/* Days ----------------------------------------------------------------------------------------------------------- */

/** A `YYYY-MM-DD` as a date at UTC noon: day arithmetic without time zones or summer time getting in the way. */
function dayDate(day: string): Date {
  return new Date(`${day}T12:00:00Z`);
}

function dayOf(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** The day `days` after `day` (before it when negative). */
export function homeShiftDay(day: string, days: number): string {
  const d = dayDate(day);
  d.setUTCDate(d.getUTCDate() + days);
  return dayOf(d);
}

/** Whole days from `from` to `to`. */
function daysBetween(from: string, to: string): number {
  return Math.round((dayDate(to).getTime() - dayDate(from).getTime()) / 86_400_000);
}

/**
 * The day to ask for the period before (`-1`) or after (`1`) the one around `day`: a day or a week on, the first of
 * the month next to it, or the first of the year next to it. The Home box answers the whole period around that day.
 */
export function homeEnergyStep(period: EnergyPeriod, day: string, by: -1 | 1): string {
  if (period === 'day') return homeShiftDay(day, by);
  if (period === 'week') return homeShiftDay(day, 7 * by);
  const year = Number(day.slice(0, 4));
  if (period === 'year') return `${year + by}-01-01`;
  const month = Number(day.slice(5, 7)) - 1 + by;
  const y = year + Math.floor(month / 12);
  const m = ((month % 12) + 12) % 12;
  return `${y}-${String(m + 1).padStart(2, '0')}-01`;
}

/** Whether there is a later period to step to: the one shown ends before today. */
export function homeEnergyHasNext(view: Pick<EnergyPeriodView, 'to'>, today: string): boolean {
  return view.to < today;
}

/* Words for amounts and periods ------------------------------------------------------------------------------------ */

/** Euros as the app writes them: `€4.12`, `€4,12` in Dutch, `−€1.20` when export earned more than the rest cost. */
export function homeEnergyCost(eur: number, locale?: string | null): string {
  const cents = Math.round(eur * 100);
  return formatLocaleCurrency(cents === 0 ? 0 : cents, 'EUR', locale);
}

/** An amount of energy or gas: one decimal below 100, whole above (`8.4 kWh`, `312 kWh`, `3.2 m³`). */
export function homeEnergyAmount(value: number, unit: 'kWh' | 'm³', locale?: string | null): string {
  return `${formatHomeNumber(value, Math.abs(value) >= 100 ? 0 : 1, locale)} ${unit}`;
}

const dateWords = (o: HomeViewOptions, options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat(formatLocaleOf(o.locale), { timeZone: 'UTC', ...options });

/**
 * The period's name: Today, Yesterday or `Mon 7 Dec`; This week, Last week or `30 Nov – 6 Dec`; `December 2026`;
 * `2026`. A date in another year says its year.
 */
export function homeEnergyTitle(
  view: Pick<EnergyPeriodView, 'period' | 'from' | 'to'>,
  today: string,
  o: HomeViewOptions = {},
): string {
  const w = homeEnergyWords(o.locale);
  const sameYear = view.from.slice(0, 4) === today.slice(0, 4);
  if (view.period === 'day') {
    if (view.from === today) return w.today;
    if (view.from === homeShiftDay(today, -1)) return w.yesterday;
    return dateWords(o, {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      ...(sameYear ? {} : { year: 'numeric' }),
    }).format(dayDate(view.from));
  }
  if (view.period === 'week') {
    if (view.from <= today && today <= view.to) return w.thisWeek;
    const lastWeek = homeShiftDay(today, -7);
    if (view.from <= lastWeek && lastWeek <= view.to) return w.lastWeek;
    const short = dateWords(o, { day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }) });
    return `${short.format(dayDate(view.from))} – ${short.format(dayDate(view.to))}`;
  }
  if (view.period === 'month')
    return dateWords(o, { month: 'long', year: 'numeric' }).format(dayDate(view.from));
  return view.from.slice(0, 4);
}

/* The period's bars ------------------------------------------------------------------------------------------------ */

export type HomeEnergySeriesKey =
  | 'gridImport'
  | 'gridExport'
  | 'solar'
  | 'batteryIn'
  | 'batteryOut'
  | 'car'
  | 'gas';

/** A chart colour by token name: `var(--chart1)` on the web, the theme's `chart1` on the phone. */
export type HomeEnergySwatch = 'chart1' | 'chart2' | 'chart3' | 'chart4';

export interface HomeEnergySeries {
  key: HomeEnergySeriesKey;
  name: string;
  swatch: HomeEnergySwatch;
  /** One value a bar; drawn below the line (minus) for what leaves the home (to the grid, into the battery). */
  values: (number | null)[];
  /** The lighter half of a pair (to the grid beside from the grid). */
  faint: boolean;
}

export interface HomeEnergyChart {
  title: string;
  /** `kWh per hour`. */
  note: string;
  unit: 'kWh' | 'm³';
  series: HomeEnergySeries[];
  /** The bars' scale: gridlines from below zero (what left) to above it. */
  min: number;
  max: number;
  ticks: number[];
  /** The plot's name for screen readers: `Electricity, Today`. */
  label: string;
}

export interface HomeEnergyPeriodWords {
  title: string;
  /** What `previous` and `next` say to a screen reader: Previous week, Next week. */
  previous: string;
  next: string;
  /** There is a later period (the one shown is over). */
  hasNext: boolean;
  /** The totals, each role with a source; cost last. */
  tiles: HomeTileView[];
  /** Electricity: from the grid, the sun and the battery above the line; to the grid and into the battery below. */
  electricity: HomeEnergyChart | null;
  car: HomeEnergyChart | null;
  gas: HomeEnergyChart | null;
  /** Each bar's moment for its tooltip (`14:00`, `Mon 7 Dec`, `December`). */
  barLabel: (index: number) => string;
  /** Home's signed net cost for the bar, including export and gas. Null when Home could not price it. */
  barCost: (index: number) => string | null;
  /** The time axis's words at bar indexes. */
  ticks: { index: number; label: string }[];
  /** The bar that is now, or -1 when the period is over or still to come. */
  now: number;
  /** Nothing was measured in the period yet. */
  nothing: boolean;
}

/** Which roles have a source: from the answer's `sources`, else whichever totals came back. */
export function homeEnergyRoles(energy: Pick<HomeEnergy, 'sources' | 'period'>): Set<EnergyRole> {
  const roles = new Set<EnergyRole>();
  if (energy.sources) {
    for (const role of ENERGY_ROLES) if (energy.sources[role]) roles.add(role);
    return roles;
  }
  const t = energy.period?.totals;
  if (!t) return roles;
  if (t.gridImport !== null || t.gridExport !== null) roles.add('grid');
  if (t.solar !== null) roles.add('solar');
  if (t.batteryIn !== null || t.batteryOut !== null) roles.add('battery');
  if (t.car !== null) roles.add('car');
  if (t.gas !== null) roles.add('gas');
  return roles;
}

/** A home with no energy source at all: the calm page that says which meters Home reads. */
export function homeEnergyEmpty(
  energy: Pick<HomeEnergy, 'sources' | 'period' | 'victron' | 'charger' | 'shellys'>,
) {
  return (
    homeEnergyRoles(energy).size === 0 &&
    energy.victron === null &&
    energy.charger === null &&
    energy.shellys.length === 0
  );
}

/** A scale for bars that stack up from zero and down from it, with four or five steps. */
export function homeEnergyScale(
  series: readonly Pick<HomeEnergySeries, 'values'>[],
  below: ReadonlySet<string> = new Set(),
  keys: readonly string[] = [],
): { min: number; max: number; ticks: number[] } {
  const n = Math.max(0, ...series.map((s) => s.values.length));
  let hi = 0;
  let lo = 0;
  for (let i = 0; i < n; i++) {
    let up = 0;
    let down = 0;
    series.forEach((s, j) => {
      const v = s.values[i];
      if (v == null || v === 0) return;
      if (below.has(keys[j] ?? '') || v < 0) down -= Math.abs(v);
      else up += v;
    });
    hi = Math.max(hi, up);
    lo = Math.min(lo, down);
  }
  if (hi - lo < 1e-9) hi = 2;
  const raw = (hi - lo) / 4;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = ([1, 2, 2.5, 5, 10].find((m) => m * mag >= raw) ?? 10) * mag;
  // Little below the line (a winter's export) takes half a step, not a whole one.
  const min = lo === 0 ? 0 : -lo <= step / 2 ? -step / 2 : Math.floor(lo / step) * step;
  const max = Math.ceil(hi / step) * step;
  const ticks: number[] = [];
  for (let v = 0; v <= max + step / 2; v += step) ticks.push(Number(v.toFixed(6)));
  for (let v = -step; v >= min - 1e-9; v -= step) ticks.unshift(Number(v.toFixed(6)));
  if (min < 0 && ticks[0] !== min) ticks.unshift(Number(min.toFixed(6)));
  return { min, max, ticks };
}

/** What leaves the home is drawn below the line. */
const BELOW: ReadonlySet<string> = new Set(['gridExport', 'batteryIn']);

/**
 * The Energy tab's period in words and bars (`energy` with `period`): its name, the totals of every role that has a
 * source with the cost last, the electricity bars (from the grid, the sun and the battery above the line; to the grid
 * and into the battery below it), the car's and the gas's own bars, and the bars' time words. Null without a period.
 */
export function homeEnergyPeriodView(
  energy: Pick<HomeEnergy, 'sources' | 'period'>,
  today: string,
  o: HomeViewOptions = {},
): HomeEnergyPeriodWords | null {
  const view = energy.period;
  if (!view) return null;
  const w = homeEnergyWords(o.locale);
  const roles = homeEnergyRoles(energy);
  const t = view.totals;
  const kwh = (v: number) => homeEnergyAmount(v, 'kWh', o.locale);
  const figure = (v: number | null, unit: 'kWh' | 'm³') => ({
    value: v === null ? '—' : formatHomeNumber(v, Math.abs(v) >= 100 ? 0 : 1, o.locale),
    unit: v === null ? null : unit,
    word: false,
  });
  const tiles: HomeTileView[] = [];
  if (roles.has('grid'))
    tiles.push({
      id: 'gridImport',
      label: w.totals.gridImport,
      figure: figure(t.gridImport, 'kWh'),
      sub:
        t.gridExport !== null && t.gridExport > 0
          ? fill(w.totals.gridExport, { amount: kwh(t.gridExport) })
          : null,
      to: null,
    });
  if (roles.has('solar'))
    tiles.push({ id: 'solar', label: w.totals.solar, figure: figure(t.solar, 'kWh'), sub: null, to: null });
  if (roles.has('battery'))
    tiles.push({
      id: 'batteryIn',
      label: w.totals.battery,
      figure: figure(t.batteryIn, 'kWh'),
      sub: t.batteryOut !== null ? fill(w.totals.batteryOut, { amount: kwh(t.batteryOut) }) : null,
      to: null,
    });
  if (roles.has('car'))
    tiles.push({ id: 'car', label: w.totals.car, figure: figure(t.car, 'kWh'), sub: null, to: null });
  if (roles.has('gas'))
    tiles.push({ id: 'gas', label: w.totals.gas, figure: figure(t.gas, 'm³'), sub: null, to: null });
  if (roles.has('grid') || roles.has('gas'))
    tiles.push({
      id: 'cost',
      label: t.cost !== null && t.cost < 0 ? w.totals.earned : w.totals.cost,
      figure: {
        value: t.cost === null ? '—' : homeEnergyCost(Math.abs(t.cost), o.locale),
        unit: null,
        word: false,
      },
      sub: t.cost === null ? w.totals.noTariff : w.totals.costNote,
      to: null,
    });

  const pick = (key: Exclude<HomeEnergySeriesKey, never>) =>
    view.bars.map((b) => {
      const v = b[key];
      return v === null ? null : BELOW.has(key) ? -v : v;
    });
  const series = (key: HomeEnergySeriesKey, swatch: HomeEnergySwatch, faint = false): HomeEnergySeries => ({
    key,
    name: w.series[key],
    swatch,
    values: pick(key),
    faint,
  });
  const title = homeEnergyTitle(view, today, o);
  const per = w.charts.per[view.bucket];
  const chart = (what: string, unit: 'kWh' | 'm³', list: HomeEnergySeries[]): HomeEnergyChart | null => {
    if (list.length === 0) return null;
    const scale = homeEnergyScale(
      list,
      BELOW,
      list.map((s) => s.key),
    );
    return {
      title: what,
      note: fill(per, { unit }),
      unit,
      series: list,
      ...scale,
      label: fill(w.charts.label, { what, period: title }),
    };
  };
  const electric: HomeEnergySeries[] = [];
  if (roles.has('grid')) electric.push(series('gridImport', 'chart1'));
  if (roles.has('solar')) electric.push(series('solar', 'chart2'));
  if (roles.has('battery')) electric.push(series('batteryOut', 'chart3'));
  if (roles.has('grid')) electric.push(series('gridExport', 'chart1', true));
  if (roles.has('battery')) electric.push(series('batteryIn', 'chart3', true));

  const axis = homeEnergyAxis(view, o);
  const now = view.bars.findIndex((b, i) => {
    const next = view.bars[i + 1]?.start;
    const at = (o.now ?? new Date()).getTime();
    return Date.parse(b.start) <= at && (next === undefined ? view.to >= today : at < Date.parse(next));
  });
  const measured = view.bars.some((b) =>
    (['gridImport', 'gridExport', 'solar', 'batteryIn', 'batteryOut', 'car', 'gas'] as const).some(
      (k) => b[k] !== null,
    ),
  );
  return {
    title,
    previous: w.previous[view.period],
    next: w.next[view.period],
    hasNext: homeEnergyHasNext(view, today),
    tiles,
    electricity: chart(w.charts.electricity, 'kWh', electric),
    car: roles.has('car') ? chart(w.charts.car, 'kWh', [series('car', 'chart4')]) : null,
    gas: roles.has('gas') ? chart(w.charts.gas, 'm³', [series('gas', 'chart4')]) : null,
    barLabel: axis.barLabel,
    barCost: (index) => {
      const cost = view.bars[index]?.cost;
      return cost == null ? null : homeEnergyCost(cost, o.locale);
    },
    ticks: axis.ticks,
    now,
    nothing: !measured,
  };
}

/**
 * The bars' time words: every six hours in a day, each weekday in a week, every seventh day in a month, each month in
 * a year; a bar's own moment for its tooltip.
 */
export function homeEnergyAxis(
  view: Pick<EnergyPeriodView, 'bucket' | 'bars'>,
  o: HomeViewOptions = {},
): { barLabel: (index: number) => string; ticks: { index: number; label: string }[] } {
  const zone = o.timeZone ? { timeZone: o.timeZone } : {};
  const loc = formatLocaleOf(o.locale);
  const at = (i: number) => new Date(view.bars[i]?.start ?? 0);
  if (view.bucket === 'hour') {
    const hour = new Intl.DateTimeFormat(loc, {
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      ...zone,
    });
    return {
      barLabel: (i) => hour.format(at(i)),
      ticks: view.bars.flatMap((_, i) => (i % 6 === 0 ? [{ index: i, label: hour.format(at(i)) }] : [])),
    };
  }
  if (view.bucket === 'day') {
    const full = new Intl.DateTimeFormat(loc, { weekday: 'short', day: 'numeric', month: 'short', ...zone });
    const week = view.bars.length <= 7;
    const tick = week
      ? new Intl.DateTimeFormat(loc, { weekday: 'short', ...zone })
      : new Intl.DateTimeFormat(loc, { day: 'numeric', ...zone });
    return {
      barLabel: (i) => full.format(at(i)),
      ticks: view.bars.flatMap((_, i) =>
        week || i % 7 === 0 ? [{ index: i, label: tick.format(at(i)) }] : [],
      ),
    };
  }
  const month = new Intl.DateTimeFormat(loc, { month: 'short', ...zone });
  const long = new Intl.DateTimeFormat(loc, { month: 'long', year: 'numeric', ...zone });
  return {
    barLabel: (i) => long.format(at(i)),
    ticks: view.bars.map((_, i) => ({ index: i, label: month.format(at(i)) })),
  };
}

/* A device value's week, month and year ---------------------------------------------------------------------------- */

export const HOME_HISTORY_RANGES: readonly HistoryRange[] = ['day', 'week', 'month', 'year'];

export interface HomeHistoryAxis {
  /** Points the whole range has at the answer's step. */
  points: number;
  timeTicks: { index: number; label: string }[];
  /** A point's moment (`Mon 14:00`, `7 Dec`). */
  pointLabel: (index: number) => string;
  /** The newest point read; -1 before any. */
  now: number;
  /** The range in words for a chart's title: `30 Nov – 6 Dec`. */
  when: string;
}

/**
 * A longer `history` answer's time axis (`range` week, month or year): the week's days, every seventh day of a month,
 * each month of a year, and each point's moment for the tooltip.
 */
export function homeHistoryAxis(history: HomeHistory, o: HomeViewOptions = {}): HomeHistoryAxis {
  const to = history.to ?? history.day;
  const days = daysBetween(history.day, to) + 1;
  const hourly = history.step < 86_400;
  // The box sends one point per real hour, so a week the clocks change has 167 or 169: its own length counts.
  const sent = Math.max(0, ...history.series.map((s) => s.home.length));
  const points = hourly && sent > 0 ? sent : Math.max(1, Math.round((days * 86_400) / history.step));
  const start = Date.parse(history.start);
  const zone = o.timeZone ? { timeZone: o.timeZone } : {};
  const loc = formatLocaleOf(o.locale);
  // Daily points are calendar days: a 23- or 25-hour day would shift a timestamp's date, so take the day itself.
  const pointAt = (i: number) =>
    hourly ? new Date(start + i * history.step * 1000) : dayDate(homeShiftDay(history.day, i));
  const dayZone = hourly ? zone : { timeZone: 'UTC' };
  const point = new Intl.DateTimeFormat(
    loc,
    hourly
      ? { weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', ...zone }
      : { day: 'numeric', month: 'short', ...dayZone },
  );
  const perDay = Math.max(1, Math.round(86_400 / history.step));
  const range = history.range ?? 'day';
  const ticks: { index: number; label: string }[] = [];
  if (range === 'week') {
    const wd = new Intl.DateTimeFormat(loc, { weekday: 'short', ...dayZone });
    for (let d = 0; d < days; d++) ticks.push({ index: d * perDay, label: wd.format(pointAt(d * perDay)) });
  } else if (range === 'month') {
    const dm = new Intl.DateTimeFormat(loc, { day: 'numeric', month: 'short', ...dayZone });
    for (let d = 0; d < days; d += 7)
      ticks.push({ index: d * perDay, label: dm.format(pointAt(d * perDay)) });
  } else {
    const m = new Intl.DateTimeFormat(loc, { month: 'short', timeZone: 'UTC' });
    for (let d = 0; d < days; d++) {
      const day = homeShiftDay(history.day, d);
      if (d === 0 || day.endsWith('-01')) ticks.push({ index: d * perDay, label: m.format(dayDate(day)) });
    }
  }
  let now = -1;
  for (const s of history.series)
    for (let i = s.home.length - 1; i > now; i--)
      if (s.home[i] != null) {
        now = i;
        break;
      }
  const sameYear = history.day.slice(0, 4) === to.slice(0, 4);
  const short = dateWords(o, { day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }) });
  const when =
    range === 'year' && history.day.endsWith('-01-01') && to.endsWith('-12-31')
      ? history.day.slice(0, 4)
      : `${short.format(dayDate(history.day))} – ${short.format(dayDate(to))}`;
  return { points, timeTicks: ticks, pointLabel: (i) => point.format(pointAt(i)), now, when };
}

/* Energy settings: sources -------------------------------------------------------------------------------------- */

export interface HomeEnergyChoice {
  /** `auto`, `none`, or the value's id. */
  id: string;
  label: string;
}

export interface HomeEnergySourceRow {
  role: EnergyRole;
  label: string;
  /** What is chosen now: `auto` while Home picks, `none`, or the value's id. */
  chosen: string;
  /** `Home picked this` or `Chosen by hand`; null when nothing reads it. */
  origin: string | null;
  choices: HomeEnergyChoice[];
  /** Grid and battery: the second value (to the grid, out of the battery), from the same device. */
  back: { label: string; chosen: string; choices: HomeEnergyChoice[] } | null;
}

const refName = (a: EnergySourceAssignment, value: string | null | undefined) => {
  const c = a.candidates.find((x) => x.value === value);
  return c ? `${c.deviceName} · ${c.valueName}` : null;
};

/** The energy settings' rows: each role's choice, with what Home picked by itself in Let Home pick's words. */
export function homeEnergySourceRows(
  sources: readonly EnergySourceAssignment[],
  o: HomeViewOptions = {},
): HomeEnergySourceRow[] {
  const w = homeEnergyWords(o.locale).settings;
  return ENERGY_ROLES.flatMap((role) => {
    const a = sources.find((s) => s.role === role);
    if (!a) return [];
    const picked = a.origin === 'auto' ? refName(a, a.ref?.value) : null;
    const chosen = a.origin === 'auto' ? 'auto' : (a.ref?.value ?? 'none');
    const choices: HomeEnergyChoice[] = [
      {
        id: 'auto',
        label: picked ? fill(w.autoPicked, { name: picked }) : a.origin === 'auto' ? w.autoNothing : w.auto,
      },
      { id: 'none', label: w.none },
      ...a.candidates.map((c) => ({ id: c.value, label: `${c.deviceName} · ${c.valueName}` })),
    ];
    const hasBack = role === 'grid' || role === 'battery';
    const device = a.ref?.device ?? null;
    return [
      {
        role,
        label: w.roles[role],
        chosen,
        origin: a.ref ? (a.origin === 'auto' ? w.pickedByHome : w.chosen) : null,
        choices,
        back:
          hasBack && a.origin === 'manual' && device
            ? {
                label: w.returns[role as 'grid' | 'battery'],
                chosen: a.returnRef?.value ?? 'none',
                choices: [
                  { id: 'none', label: w.none },
                  ...a.candidates
                    .filter((c) => c.device === device && c.value !== a.ref?.value)
                    .map((c) => ({ id: c.value, label: c.valueName })),
                ],
              }
            : null,
      },
    ];
  });
}

/** One role's setting from the settings' choice: Let Home pick, none, or the value (with its way back). */
export function homeEnergyRoleSetting(
  sources: readonly EnergySourceAssignment[],
  role: EnergyRole,
  chosen: string,
  back: string | null = null,
): EnergyRoleSetting {
  if (chosen === 'auto') return 'auto';
  if (chosen === 'none') return null;
  const a = sources.find((s) => s.role === role);
  const c = a?.candidates.find((x) => x.value === chosen);
  const device = c?.device ?? chosen.slice(0, chosen.indexOf('.'));
  const returnValue = back && back !== 'none' && back.slice(0, back.indexOf('.')) === device ? back : null;
  return { device, value: chosen, ...(role === 'grid' || role === 'battery' ? { returnValue } : {}) };
}

/* Energy settings: the tariff ------------------------------------------------------------------------------------- */

export interface HomeTariffForm {
  importPerKwh: string;
  exportPerKwh: string;
  gasPerM3: string;
  low: boolean;
  lowImport: string;
  lowExport: string;
  lowStart: string;
  lowEnd: string;
  weekends: boolean;
}

const priceText = (v: number | undefined | null, locale?: string | null) =>
  v == null
    ? ''
    : new Intl.NumberFormat(formatLocaleOf(locale), { maximumFractionDigits: 4, useGrouping: false }).format(
        v,
      );

/** The tariff form as the Home box's tariff fills it; empty fields without one. */
export function homeTariffForm(tariff: EnergyTariff | null, o: HomeViewOptions = {}): HomeTariffForm {
  return {
    importPerKwh: priceText(tariff?.importPerKwh, o.locale),
    exportPerKwh: priceText(tariff?.exportPerKwh, o.locale),
    gasPerM3: priceText(tariff?.gasPerM3, o.locale),
    low: !!tariff?.low,
    lowImport: priceText(tariff?.low?.importPerKwh, o.locale),
    lowExport: priceText(tariff?.low?.exportPerKwh, o.locale),
    lowStart: tariff?.low?.start ?? '23:00',
    lowEnd: tariff?.low?.end ?? '07:00',
    weekends: tariff?.low?.weekends ?? true,
  };
}

/** A price as typed: `0.31`, `0,31`, `€ 0,31`; null when it isn't one. An empty field is zero where `empty` says. */
export function homeParsePrice(text: string, min = 0, max = 100): number | null {
  const t = text.replace(/€/g, '').replace(/\s/g, '').replace(',', '.').replace('−', '-');
  if (!/^-?\d+(\.\d+)?$/.test(t)) return null;
  const v = Number(t);
  return Number.isFinite(v) && v >= min && v <= max ? v : null;
}

export type HomeTariffField = keyof Omit<HomeTariffForm, 'low' | 'weekends'>;

/** The tariff to send (`energy.tariff.set`), or the first field that isn't right. Gas may stay empty: zero. */
export function homeTariffFromForm(
  form: HomeTariffForm,
): { ok: true; tariff: EnergyTariff } | { ok: false; field: HomeTariffField } {
  const price = (field: HomeTariffField, min = 0, blank: number | null = null) => {
    const text = form[field].trim();
    if (text === '' && blank !== null) return blank;
    return homeParsePrice(text, min);
  };
  const importPerKwh = price('importPerKwh');
  if (importPerKwh === null) return { ok: false, field: 'importPerKwh' };
  const exportPerKwh = price('exportPerKwh', -10, 0);
  if (exportPerKwh === null) return { ok: false, field: 'exportPerKwh' };
  const gasPerM3 = price('gasPerM3', 0, 0);
  if (gasPerM3 === null) return { ok: false, field: 'gasPerM3' };
  if (!form.low)
    return { ok: true, tariff: { currency: 'EUR', importPerKwh, exportPerKwh, gasPerM3, low: null } };
  const lowImport = price('lowImport');
  if (lowImport === null) return { ok: false, field: 'lowImport' };
  const lowExport = form.lowExport.trim() === '' ? undefined : price('lowExport', -10);
  if (lowExport === null) return { ok: false, field: 'lowExport' };
  const time = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
  const start = form.lowStart.trim().padStart(5, '0');
  if (!time.test(start)) return { ok: false, field: 'lowStart' };
  const end = form.lowEnd.trim().padStart(5, '0');
  if (!time.test(end)) return { ok: false, field: 'lowEnd' };
  return {
    ok: true,
    tariff: {
      currency: 'EUR',
      importPerKwh,
      exportPerKwh,
      gasPerM3,
      low: {
        importPerKwh: lowImport,
        ...(lowExport !== undefined ? { exportPerKwh: lowExport } : {}),
        start,
        end,
        weekends: form.weekends,
      },
    },
  };
}
