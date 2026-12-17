/**
 * The energy and charger sections of a Home dashboard as the apps draw them (HOM-287, decisions 24 and 25). Energy is
 * Home's own Energy tab: its four tiles (sun, battery, grid, using now), today's chart of using and sun, the battery
 * today and the rows measured by plugs, with Home's figures and words. The charger is its tiles (now, the last charge,
 * the current), its Charging switch and its current. Pure: the web and the phone app draw the same figures.
 */
import { formatLocaleOf } from '@whombat/core/i18n';
import type { Energy, History, Value } from '@whombat/home-api';
import { formatHomeNumber } from '../homeBox/format';
import { homeEnergyView } from '../homeBox/views';
import type { HomeViewOptions } from '../homeBox/when';
import { type DashTarget, type DashTileView, dashFigure, homeDashboardWords } from './dashboards';

const fill = (text: string, vars: Record<string, string | number>) =>
  text.replace(/\{(\w+)\}/g, (all, key: string) => (key in vars ? String(vars[key]) : all));

const watts = (w: number, locale: string | null | undefined) =>
  dashFigure({ kind: 'number', value: w, unit: 'W' }, locale);

export interface DashEnergyView {
  /** Nothing is read yet: the section says so instead. */
  none: boolean;
  /** Home's Energy tiles: sun, the battery when there is one, the grid and using now. */
  tiles: DashTileView[];
  /** The values today's charts read: using and sun in one chart, the battery's percentage in its own. */
  chart: { using: string | null; sun: string | null; battery: string | null };
  /** “Lowest 41 % at 08:30”, under Battery today. */
  batteryLowest: string | null;
  measured: { device: string; name: string; room: string | null; watts: string; off: boolean }[];
  /** “3 meters and plugs”. */
  measuredSub: string;
}

export function dashEnergyView(e: Energy, o: HomeViewOptions): DashEnergyView {
  const home = homeEnergyView(e, {}, o);
  const chart = e.chart;
  return {
    none: !chart?.using && e.now.using === 0 && e.now.sun === 0 && !e.now.battery,
    tiles: home.tiles.map((t) => ({
      key: t.id,
      label: t.label,
      figure: t.figure.value,
      unit: t.figure.unit,
      sub: t.sub,
      spoken: `${t.label}: ${t.figure.unit ? `${t.figure.value} ${t.figure.unit}` : t.figure.value}`,
      page: null,
    })),
    chart: { using: chart?.using ?? null, sun: chart?.sun ?? null, battery: chart?.battery ?? null },
    batteryLowest: home.batteryLowest,
    measured: home.shellys.rows.map((r) => ({
      device: r.id,
      name: r.name,
      room: r.room,
      watts: r.watts,
      off: r.off,
    })),
    measuredSub: home.shellys.sub,
  };
}

/** One line of today's energy chart, in kW: using (`chart1`) or the sun (`chart2`, with a light fill). */
export interface DashEnergyLine {
  key: string;
  which: 'using' | 'sun';
  values: (number | null)[];
}

/** Today's using and sun lines from `history`, in kW; empty while it isn't read. */
export function dashEnergyLines(e: Energy, day: History | undefined): DashEnergyLine[] {
  if (!day) return [];
  return day.series.flatMap((s) => {
    const which = s.value === e.chart?.sun ? 'sun' : s.value === e.chart?.using ? 'using' : null;
    if (!which) return [];
    return [
      {
        key: s.value,
        which,
        values: s.home.map((v) => (v === null ? null : s.unit === 'W' ? v / 1000 : v)),
      },
    ];
  });
}

export interface DashChargerView {
  carIn: boolean;
  /** “Car connected”, “No car connected”, “Charging”: the Car charger card's line. */
  state: string;
  /** Now, the last charge and the current, as Home's tiles. */
  tiles: DashTileView[];
  /** The charger's own on/off for charging, when it has one; off and disabled without a car. */
  charging: { on: boolean; target: DashTarget } | null;
  /** The current it may draw, as a slider, when it can be set. */
  current: {
    value: number;
    text: string;
    min: number;
    max: number;
    step: number;
    target: DashTarget;
  } | null;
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
  const target = (v: Value): DashTarget => ({
    device: charger.device,
    control: v.id.slice(charger.device.length + 1),
    value: v.id,
  });
  const switching = values.find((v) => v.reading?.kind === 'on' && v.writable && v.range?.kind === 'on');
  const current = values.find((v) => v.reading?.kind === 'number' && v.reading.unit === 'A');
  const range = current?.range?.kind === 'number' ? current.range : null;
  const amps = (n: number) => {
    const figure = formatHomeNumber(n, Number.isInteger(n) ? 0 : 1, loc);
    return { figure, unit: 'A', text: `${figure} A` };
  };
  const now = watts(charger.watts, loc);
  const tiles: DashTileView[] = [
    {
      key: 'now',
      label: w.now,
      figure: now.figure,
      unit: now.unit,
      sub: [state, range ? fill(w.max, { kw: watts(range.max * 230, loc).text }) : null]
        .filter(Boolean)
        .join(' · '),
      spoken: `${w.now}: ${now.text}`,
      page: null,
    },
  ];
  if (charger.lastCharge) {
    const kwh = dashFigure({ kind: 'number', value: charger.lastCharge.kWh, unit: 'kWh' }, loc);
    const day = new Intl.DateTimeFormat(formatLocaleOf(loc), {
      weekday: 'long',
      ...(o.timeZone ? { timeZone: o.timeZone } : {}),
    }).format(new Date(charger.lastCharge.ended));
    tiles.push({
      key: 'last',
      label: w.last,
      figure: kwh.figure,
      unit: kwh.unit,
      sub: day.replace(/^./, (c) => c.toLocaleUpperCase()),
      spoken: `${w.last}: ${kwh.text}`,
      page: null,
    });
  }
  if (current?.reading?.kind === 'number') {
    const a = amps(current.reading.value);
    tiles.push({
      key: 'current',
      label: w.current,
      figure: a.figure,
      unit: a.unit,
      sub: range ? fill(w.currentSub, { min: amps(range.min).figure, max: amps(range.max).text }) : null,
      spoken: `${w.current}: ${a.text}`,
      page: null,
    });
  }
  return {
    carIn: state !== w.noCar,
    state,
    tiles,
    charging: switching
      ? { on: switching.reading?.kind === 'on' && switching.reading.on, target: target(switching) }
      : null,
    current:
      current?.reading?.kind === 'number' && current.writable && range
        ? {
            value: current.reading.value,
            text: amps(current.reading.value).text,
            min: range.min,
            max: range.max,
            step: range.step,
            target: target(current),
          }
        : null,
  };
}
