/**
 * The charger's bars, as shares of their chart so the web and the phone draw the same: the power of this charge, the
 * price of the coming hours with the picked ones filled, and the energy of each day of a month.
 */
import { formatLocaleOf } from '@whombat/core/i18n';
import { CHARGER_CHARGES_MAX, type EnergyPriceInterval } from '@whombat/home-api/v2';
import { formatHomeNumber } from '../homeBox/format';
import { type HomeViewOptions, homeClock } from '../homeBox/when';
import {
  type ChargerFact,
  type ChargerHistory,
  type ChargerPlan,
  chargerDate,
  chargerDay,
  chargerGoalKwh,
  chargerKw,
  chargerKwh,
  chargerMonthWhole,
  chargerSunShare,
  chargerText,
  type HomeCharger,
  homeChargerWords,
} from './chargerView';
import { homeEnergyCost } from './energy';
import { fillWords } from './words';

const HOUR = 3_600_000;

export type ChargerPaint = 'chart1' | 'chart2' | 'chart3' | 'ok';
/** One part of a bar, in percent of the chart's height. */
export interface ChargerBarPart {
  paint: ChargerPaint;
  height: number;
}
export interface ChargerBar {
  key: string;
  /** From the top down. Empty where nothing was measured. */
  parts: ChargerBarPart[];
}
/** A line or a word along an axis, in percent from the left or the bottom. */
export interface ChargerMark {
  at: number;
  label: string;
}
export interface ChargerKey {
  paint: ChargerPaint;
  label: string;
}

/** A scale with round steps, some room over the highest bar and at most five lines. */
export function chargerScale(hi: number, lo = 0, least = 0): { min: number; max: number; ticks: number[] } {
  const top = Math.max(hi, 0);
  const bottom = Math.min(lo, 0);
  const span = top - bottom || 1;
  const raw = Math.max(span / 4, least, 1e-6);
  const mag = 10 ** Math.floor(Math.log10(raw) + 1e-9);
  const step = ([1, 2, 5, 10].find((m) => m * mag >= raw - 1e-9) ?? 10) * mag;
  const max = top === 0 && bottom === 0 ? 1 : top * 1.06;
  const min = bottom * 1.06;
  const ticks: number[] = [];
  for (let i = Math.ceil(min / step - 1e-9); i * step <= max + 1e-9; i++)
    ticks.push(Number((i * step).toFixed(6)));
  return { min, max, ticks };
}

const share = (part: number, of: number) => Math.round((part / of) * 10_000) / 100;

const PAINTS = [
  ['grid', 'chart1'],
  ['battery', 'chart3'],
  ['sun', 'chart2'],
] as const;

function partsOf(
  total: number,
  from: Record<'sun' | 'battery' | 'grid', number> | null,
  max: number,
): ChargerBarPart[] {
  if (!from) return total > 0 ? [{ paint: 'ok', height: share(total, max) }] : [];
  // A sliver under half a percent of the chart can't be seen, and would only add a gap.
  return PAINTS.map(([key, paint]) => ({ paint, height: share(from[key], max) })).filter(
    (p) => p.height >= 0.5,
  );
}

function keysOf(bars: readonly ChargerBar[], locale?: string | null): ChargerKey[] {
  const w = homeChargerWords(locale).source;
  const used = new Set(bars.flatMap((b) => b.parts.map((p) => p.paint)));
  if (used.has('ok')) return [];
  const all = [
    { paint: 'chart2', label: w.sun },
    { paint: 'chart3', label: w.battery },
    { paint: 'chart1', label: w.grid },
  ] as const;
  return all.filter((k) => used.has(k.paint));
}

/* This charge ----------------------------------------------------------------------------------------------------- */

export interface ChargerPowerChart {
  title: string;
  bars: ChargerBar[];
  ticks: ChargerMark[];
  marks: ChargerMark[];
  keys: ChargerKey[];
  spoken: string;
}

const MARK_HOURS = [0.5, 1, 2, 3, 6, 12, 24] as const;

/** The power of this charge, a bar per step. Null before the car took anything. */
export function chargerPowerChart(c: HomeCharger, o: HomeViewOptions): ChargerPowerChart | null {
  const steps = c.charge?.steps;
  if (!steps?.watts.some((w) => w !== null && w > 0)) return null;
  const w = homeChargerWords(o.locale).power;
  const highest = Math.max(...steps.watts.map((v) => v ?? 0));
  const scale = chargerScale(highest / 1000);
  const { from } = steps;
  // A short charge keeps slim bars, with the rest of the time still empty.
  const count = Math.max(steps.watts.length, steps.seconds === 600 ? 14 : 8);
  const start = Date.parse(steps.start);
  const ms = steps.seconds * 1000;
  const bars = Array.from({ length: count }, (_, i): ChargerBar => {
    const total = steps.watts[i] ?? null;
    const [sun, battery, grid] = [from?.sun[i], from?.battery[i], from?.grid[i]];
    const split =
      typeof sun === 'number' && typeof battery === 'number' && typeof grid === 'number'
        ? { sun, battery, grid }
        : null;
    return {
      key: String(start + i * ms),
      parts: total === null ? [] : partsOf(total, split, scale.max * 1000),
    };
  });
  const span = count * ms;
  const every = (MARK_HOURS.find((h) => span / (h * HOUR) <= 7.5) ?? 24) * HOUR;
  const marks: ChargerMark[] = [];
  // Marks stand on the home's own round hours, so a change of the clock moves them along.
  for (let at = Math.ceil(start / (HOUR / 2)) * (HOUR / 2); at < start + span * 0.97; at += HOUR / 2) {
    const label = homeClock(new Date(at), o);
    const [h = 0, m = 0] = label.split(':').map(Number);
    if ((h * HOUR + m * 60_000) % every === 0) marks.push({ at: share(at - start, span), label });
  }
  const end = Math.min(start + steps.watts.length * ms, Date.parse(c.charge?.ended ?? c.asOf));
  return {
    title: w.title,
    bars,
    ticks: scale.ticks.map((v) => ({
      at: share(v, scale.max),
      label: v === 0 ? '0' : `${formatHomeNumber(v, Number.isInteger(v) ? 0 : 1, o.locale)} kW`,
    })),
    marks,
    keys: keysOf(bars, o.locale),
    spoken: fillWords(w.chart, {
      from: homeClock(c.charge?.started ?? steps.start, o),
      to: homeClock(new Date(Math.max(end, start)), o),
      power: chargerText(chargerKw(highest, o.locale)),
    }),
  };
}

/** What stands there before there is any power to draw. */
export function chargerNoPower(c: HomeCharger, startsAt: string | null, o: HomeViewOptions) {
  const w = homeChargerWords(o.locale).power;
  if (c.phase === 'charging') return { title: w.just, line: w.justSub };
  return {
    title: w.none,
    line: startsAt ? fillWords(w.noneAt, { time: homeClock(startsAt, o) }) : w.noneSub,
  };
}

/** How far this charge is towards the goal in force, in percent. */
export function chargerProgress(plan: ChargerPlan | null, locale?: string | null) {
  if (!plan) return null;
  const w = homeChargerWords(locale).goal;
  const done = chargerText(chargerKwh(plan.done, locale));
  const goal = chargerText(chargerGoalKwh(plan.goal.kWh, locale));
  return {
    ...w,
    share: Math.min(100, share(plan.done, plan.goal.kWh)),
    doneText: done,
    goalText: goal,
    spoken: fillWords(w.spoken, { done, goal }),
  };
}

/* The price of the coming hours ------------------------------------------------------------------------------------ */

export interface ChargerPriceBar {
  key: string;
  /** `02:00 · €0.17`, shown over the chart while someone points at it. */
  label: string;
  /** Percent from the chart's bottom, and its height. Null without a price. */
  bar: { bottom: number; height: number } | null;
  /** Which stretches of the hour are picked, in percent of the bar's width. */
  picked: [from: number, to: number][];
  /** After the car has to be ready. */
  out: boolean;
}

export interface ChargerPriceChart {
  title: string;
  sub: string | null;
  now: string;
  bars: ChargerPriceBar[];
  ticks: ChargerMark[];
  marks: ChargerMark[];
  ready: ChargerMark | null;
  /** “Prices are known until 00:00.”, when that is before the car has to be ready. */
  until: string | null;
  spoken: string;
}

const BARS = 24;

/** A day of hours from now on, with the plan's hours filled. Null without a price for now. */
export function chargerPriceChart(
  intervals: readonly EnergyPriceInterval[],
  basis: 'contract' | 'market',
  plan: ChargerPlan | null,
  o: HomeViewOptions & { now: Date },
): ChargerPriceChart | null {
  const w = homeChargerWords(o.locale).plan;
  const priceOf = (p: EnergyPriceInterval) => (basis === 'contract' ? p.importPerKwh : p.marketPerKwh);
  const from = Math.floor(o.now.getTime() / HOUR) * HOUR;
  const current = chargerPriceAt(intervals, basis, o.now);
  if (current === null) return null;
  const hours = Array.from({ length: BARS }, (_, i) => {
    const start = from + i * HOUR;
    const inside = intervals.flatMap((p) => {
      const at = Date.parse(p.start);
      const value = priceOf(p);
      return at >= start && at < start + HOUR && value !== null ? [value] : [];
    });
    return { start, price: inside.length ? inside.reduce((a, b) => a + b, 0) / inside.length : null };
  });
  const known = hours.flatMap((h) => (h.price === null ? [] : [h.price]));
  const scale = chargerScale(Math.max(...known), Math.min(...known), 0.01);
  const height = scale.max - scale.min;
  const readyBy = plan ? Date.parse(plan.readyBy) : null;
  const picked = plan?.hours.map((h) => [Date.parse(h.start), Date.parse(h.end)] as const) ?? [];
  const clock = (at: number) => homeClock(new Date(at), o);
  const bars = hours.map(({ start, price }): ChargerPriceBar => {
    const lo = price === null ? 0 : Math.min(price, 0);
    return {
      key: String(start),
      label:
        price === null
          ? clock(start)
          : fillWords(w.hourPrice, { time: clock(start), price: homeEnergyCost(price, o.locale) }),
      bar:
        price === null
          ? null
          : { bottom: share(lo - scale.min, height), height: Math.max(1, share(Math.abs(price), height)) },
      picked: picked.flatMap(([a, b]): [number, number][] => {
        const s = Math.max(a, start);
        const e = Math.min(b, start + HOUR);
        return e > s ? [[share(s - start, HOUR), share(e - start, HOUR)]] : [];
      }),
      out: readyBy !== null && start >= readyBy,
    };
  });
  const last = intervals.reduce(
    (end, p) => (priceOf(p) === null ? end : Math.max(end, Date.parse(p.end))),
    0,
  );
  const readyAt = readyBy === null ? null : (readyBy - from) / (BARS * HOUR);
  return {
    title: basis === 'market' ? w.market : w.prices,
    sub: basis === 'market' ? w.marketSub : null,
    now: fillWords(w.nowPrice, { price: homeEnergyCost(current, o.locale) }),
    bars,
    ticks: scale.ticks.map((v) => ({
      at: share(v - scale.min, height),
      label: v === 0 ? '0' : homeEnergyCost(v, o.locale),
    })),
    marks: [
      { at: 0, label: w.now },
      ...hours.flatMap(({ start }, i) => {
        const hour = Number(clock(start).slice(0, 2));
        return i > 2 && hour % 3 === 0 ? [{ at: share(i, BARS), label: String(hour).padStart(2, '0') }] : [];
      }),
    ],
    ready:
      readyBy !== null && readyAt !== null && readyAt < 1
        ? { at: share(readyAt, 1), label: clock(readyBy) }
        : null,
    until: readyBy !== null && last < readyBy ? fillWords(w.until, { time: clock(last) }) : null,
    spoken: plan?.hours.length ? fillWords(w.chart, { hours: chargerHoursText(plan, o) }) : w.chartNone,
  };
}

/** The price of the quarter `at` falls in. */
export function chargerPriceAt(
  intervals: readonly EnergyPriceInterval[],
  basis: 'contract' | 'market',
  at: Date,
): number | null {
  const now = at.getTime();
  const p = intervals.find((i) => Date.parse(i.start) <= now && now < Date.parse(i.end));
  return p ? (basis === 'contract' ? p.importPerKwh : p.marketPerKwh) : null;
}

/** `02:00–04:00, 05:00–05:30 +1`: the first two runs, and how many more there are. */
export function chargerHoursText(plan: Pick<ChargerPlan, 'hours'>, o: HomeViewOptions): string {
  const runs = plan.hours.map((h) => `${homeClock(h.start, o)}–${homeClock(h.end, o)}`);
  return runs.length > 2 ? `${runs.slice(0, 2).join(', ')} +${runs.length - 2}` : runs.join(', ');
}

/* Past months ----------------------------------------------------------------------------------------------------- */

export interface ChargerHistoryRow {
  key: string;
  day: string;
  span: string;
  kWh: string;
  cost: string | null;
}

export interface ChargerHistoryView {
  title: string;
  previous: string | null;
  next: string | null;
  tiles: Omit<ChargerFact, 'old'>[];
  bars: ChargerBar[];
  ticks: ChargerMark[];
  marks: ChargerMark[];
  keys: ChargerKey[];
  rows: ChargerHistoryRow[];
  /** Nothing was charged. */
  empty: string | null;
  note: string | null;
  spoken: string;
}

export function chargerMonthStep(month: string, by: -1 | 1): string {
  const [y = 0, m = 1] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + by, 1)).toISOString().slice(0, 7);
}

/** A month of charging: its totals, a bar per day and the charges that began in it, newest first. */
export function chargerHistoryView(
  h: ChargerHistory,
  c: Pick<HomeCharger, 'has'>,
  today: string,
  o: HomeViewOptions,
): ChargerHistoryView {
  const words = homeChargerWords(o.locale);
  const w = words.history;
  const loc = o.locale;
  const { total } = h;
  const scale = chargerScale(Math.max(0, ...h.days.map((d) => d?.kWh ?? 0)));
  const bars = h.days.map(
    (d, i): ChargerBar => ({ key: String(i + 1), parts: d ? partsOf(d.kWh, d.from, scale.max) : [] }),
  );
  const sun = c.has.sun ? chargerSunShare(total.from) : null;
  const whole = chargerMonthWhole(h, o);
  const tiles: ChargerHistoryView['tiles'] = [
    { key: 'total', label: w.total, ...chargerKwh(total.kWh, loc) },
  ];
  if (c.has.prices && total.cost !== null)
    tiles.push({ key: 'cost', label: w.cost, figure: homeEnergyCost(total.cost, loc), unit: null });
  if (sun !== null) tiles.push({ key: 'sun', label: w.sun, figure: String(sun), unit: '%' });
  if (tiles.length < 3 && whole)
    tiles.push({ key: 'charges', label: w.charges, figure: String(h.charges.length), unit: null });
  const title = new Intl.DateTimeFormat(formatLocaleOf(loc), {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  })
    .format(new Date(`${h.month}-01`))
    .replace(/^./, (x) => x.toLocaleUpperCase());
  const kept = h.charges.length;
  return {
    title,
    previous: h.first !== null && h.month > h.first ? chargerMonthStep(h.month, -1) : null,
    next: h.month < today.slice(0, 7) ? chargerMonthStep(h.month, 1) : null,
    tiles,
    bars,
    ticks: scale.ticks.map((v) => ({
      at: share(v, scale.max),
      label: formatHomeNumber(v, Number.isInteger(v) ? 0 : 1, loc),
    })),
    marks: [1, 8, 15, 22, 29]
      .filter((d) => d <= h.days.length)
      .map((d) => ({ at: share(d - 0.5, h.days.length), label: String(d) })),
    keys: keysOf(bars, loc),
    rows: h.charges.map((r) => ({
      key: r.started,
      day: chargerDay(r.started, o),
      span: r.ended
        ? `${homeClock(r.started, o)}–${homeClock(r.ended, o)}`
        : fillWords(words.lead.since, { when: homeClock(r.started, o) }),
      kWh: chargerText(chargerKwh(r.kWh, loc)),
      cost: c.has.prices && r.cost !== null ? homeEnergyCost(r.cost, loc) : null,
    })),
    empty: total.kWh < 0.05 && kept === 0 ? w.empty : null,
    note: whole
      ? null
      : kept >= CHARGER_CHARGES_MAX
        ? w.newest(kept)
        : fillWords(w.from, { date: chargerDate(h.chargesFrom, o) }),
    spoken: fillWords(w.chart, { month: title, total: chargerText(chargerKwh(total.kWh, loc)) }),
  };
}
