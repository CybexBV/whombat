/**
 * The energy and charger sections of a Home dashboard as the apps draw them: the four tiles of now (sun, grid, battery,
 * using) with their small lines, today's use per hour with the sun's part of it, and the charger's state, figure and
 * last charge. Pure: the web and the phone app draw the same figures.
 */
import { formatLocaleOf } from '@whombat/core/i18n';
import type { Energy, History, Value } from '@whombat/home-api';
import type { HomeViewOptions } from '../homeBox/when';
import { type DashFigure, dashFigure, homeDashboardWords } from './dashboards';

const fill = (text: string, vars: Record<string, string | number>) =>
  text.replace(/\{(\w+)\}/g, (all, key: string) => (key in vars ? String(vars[key]) : all));

const watts = (w: number, locale: string | null | undefined) =>
  dashFigure({ kind: 'number', value: w, unit: 'W' }, locale);
const kwh = (n: number, locale: string | null | undefined) =>
  dashFigure({ kind: 'number', value: n, unit: 'kWh' }, locale).text;

export interface DashEnergyTile {
  key: 'sun' | 'grid' | 'battery' | 'house';
  label: string;
  figure: DashFigure;
  sub: string;
  /** The value whose line today runs under the tile; null for the grid, which has none. */
  spark: string | null;
  accent: 'chart1' | 'chart2' | 'chart3' | 'ink2';
}

export interface DashEnergyView {
  /** Nothing is read yet: the section says so instead. */
  none: boolean;
  /** “Using 1.9 kW now”, the energy page's line. */
  using: string;
  tiles: DashEnergyTile[];
  battery: { percent: number; sub: string } | null;
  measured: { device: string; name: string; room: string | null; watts: string }[];
  /** The values `history` reads for today's lines. */
  charted: string[];
}

export function dashEnergyView(e: Energy, o: HomeViewOptions): DashEnergyView {
  const w = homeDashboardWords(o.locale).energy;
  const loc = o.locale;
  const chart = e.chart;
  const battery = e.now.battery;
  const batterySub = !battery
    ? ''
    : battery.watts > 50
      ? fill(w.charging, { kw: watts(battery.watts, loc).text })
      : battery.watts < -50
        ? fill(w.giving, { kw: watts(-battery.watts, loc).text })
        : w.resting;
  const tiles: DashEnergyTile[] = [
    {
      key: 'sun',
      label: w.sun,
      figure: watts(e.now.sun, loc),
      sub: fill(w.today, { kwh: kwh(e.today.sun, loc) }),
      spark: chart?.sun ?? null,
      accent: 'chart2',
    },
    {
      key: 'grid',
      label: w.grid,
      figure: watts(Math.abs(e.now.grid), loc),
      sub: e.now.grid >= 0 ? fill(w.fromGrid, { kwh: kwh(e.today.grid, loc) }) : w.toGrid,
      spark: null,
      accent: 'chart1',
    },
  ];
  if (battery)
    tiles.push({
      key: 'battery',
      label: w.battery,
      figure: dashFigure({ kind: 'number', value: battery.percent, unit: '%' }, loc),
      sub: batterySub,
      spark: chart?.battery ?? null,
      accent: 'chart3',
    });
  tiles.push({
    key: 'house',
    label: w.house,
    figure: watts(e.now.using, loc),
    sub: fill(w.today, { kwh: kwh(e.today.using, loc) }),
    spark: chart?.using ?? null,
    accent: 'ink2',
  });
  return {
    none: !chart?.using && e.now.using === 0 && e.now.sun === 0 && !battery,
    using: fill(w.sub, { kw: watts(e.now.using, loc).text }),
    tiles,
    battery: battery ? { percent: Math.max(0, Math.min(100, battery.percent)), sub: batterySub } : null,
    measured: e.shellys.slice(0, 6).map((p) => ({
      device: p.device,
      name: p.name,
      room: p.room,
      watts: watts(p.watts, loc).text,
    })),
    charted: [chart?.sun, chart?.using, chart?.battery].filter((v): v is string => !!v),
  };
}

/** One hour of today's bars: its height and the sun's share of it (0–1), or `later` for an hour still to come. */
export type DashHour = { later: true } | { later: false; height: number; sun: number };

/** Today's use per hour, and the part of it that came from the sun, from `history`'s points; null without a line. */
export function dashEnergyHours(e: Energy, day: History | undefined, o: HomeViewOptions): DashHour[] | null {
  const using = day?.series.find((x) => x.value === e.chart?.using);
  if (!day || !using) return null;
  const sun = day.series.find((x) => x.value === e.chart?.sun);
  const use = hourly(using.home, day.step);
  const fromSun = sun ? hourly(sun.home, day.step) : null;
  const top = Math.max(1, ...use.map((v) => v ?? 0));
  const nowHour = Number(
    new Intl.DateTimeFormat('en-GB', {
      hour: '2-digit',
      hour12: false,
      ...(o.timeZone ? { timeZone: o.timeZone } : {}),
    })
      .format(o.now ?? new Date())
      .slice(0, 2),
  );
  return use.map((v, hour) =>
    hour > nowHour || v === null
      ? { later: true }
      : {
          later: false,
          height: v / top,
          sun: v > 0 ? Math.min(1, Math.max(0, (fromSun?.[hour] ?? 0) / v)) : 0,
        },
  );
}

function hourly(series: readonly (number | null)[], step: number): (number | null)[] {
  const per = Math.max(1, Math.round(3600 / step));
  const out: (number | null)[] = [];
  for (let h = 0; h < 24; h++) {
    const slice = series.slice(h * per, (h + 1) * per).filter((v): v is number => v !== null);
    out.push(slice.length ? slice.reduce((a, b) => a + b, 0) / slice.length : null);
  }
  return out;
}

export interface DashChargerView {
  state: string;
  carIn: boolean;
  now: DashFigure;
  /** How full the bar is, 0–1: the power now against what the charger can give. */
  bar: number;
  last: { kwh: string; line: string } | null;
  current: string | null;
  /** The charger's own on/off for charging, when it has one. */
  charging: { on: boolean; target: { device: string; control: string; value: string } } | null;
}

/** The charger as its section draws it, with the device's values (`device`) for its switch and current. */
export function dashChargerView(
  charger: NonNullable<Energy['charger']>,
  values: readonly Value[],
  o: HomeViewOptions,
): DashChargerView {
  const w = homeDashboardWords(o.locale).charger;
  const loc = o.locale;
  const state =
    charger.state === 'charging'
      ? w.charging
      : charger.state === 'connected' ||
          charger.state === 'ready' ||
          charger.state === 'waiting' ||
          charger.state === 'paused'
        ? w.connected
        : w.noCar;
  const switching = values.find((v) => v.reading?.kind === 'on' && v.writable && v.range?.kind === 'on');
  const current = values.find((v) => v.reading?.kind === 'number' && v.reading.unit === 'A');
  const maxW = current?.range?.kind === 'number' ? current.range.max * 230 : 11_000;
  const lastDay = charger.lastCharge
    ? new Intl.DateTimeFormat(formatLocaleOf(loc), {
        weekday: 'long',
        ...(o.timeZone ? { timeZone: o.timeZone } : {}),
      }).format(new Date(charger.lastCharge.ended))
    : null;
  return {
    state,
    carIn: state !== w.noCar,
    now: watts(charger.watts, loc),
    bar: Math.max(0, Math.min(1, charger.watts / maxW)),
    last: charger.lastCharge
      ? { kwh: kwh(charger.lastCharge.kWh, loc), line: lastDay ? `${w.last} · ${lastDay}` : w.last }
      : null,
    current: current?.reading?.kind === 'number' ? dashFigure(current.reading, loc).text : null,
    charging: switching
      ? {
          on: switching.reading?.kind === 'on' && switching.reading.on,
          target: {
            device: charger.device,
            control: switching.id.slice(charger.device.length + 1),
            value: switching.id,
          },
        }
      : null,
  };
}
