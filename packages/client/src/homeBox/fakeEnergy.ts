/**
 * The fake Home box's energy for any home (Home API 2.8): `energy` with a Day, Week, Month or Year of bars and their
 * totals and cost, `energy.sources`/`energy.sources.set`, `energy.tariff`/`energy.tariff.set`, and `history` over a
 * week, a month or a year. The made-up home's Victron GX is the grid, the sun and the battery, its car charger the car;
 * it has no gas meter. Its days are simulated hour by hour from a seed of the date, so a day reads the same every time:
 * the sun by the season, a calm base with morning and evening peaks, the battery soaking up the sun's surplus and
 * giving it back in the evening, the car charging some evenings. Nothing after now is measured.
 */
import {
  ENERGY_ROLES,
  type EnergyBar,
  type EnergyPeriod,
  type EnergyPriceInterval,
  type EnergyRole,
  type EnergyRoleSetting,
  type EnergySourceAssignment,
  type EnergyTariff,
  type EnergyViewSources,
  type HomeError,
} from '@whombat/home-api/v2';
import { createFakeEnergyPrices, type FakePricePreset } from './fakeEnergyPrices';

type CallResult = { ok: true; output: unknown } | { ok: false; error: HomeError };

interface Candidate {
  device: string;
  deviceName: string;
  value: string;
  valueName: string;
}

/** What the made-up home has for each role (its Victron GX and car charger); nothing measures gas. */
const CANDIDATES: Record<EnergyRole, Candidate[]> = {
  grid: [
    { device: 'victron-gx', deviceName: 'Victron GX', value: 'victron-gx.grid', valueName: 'Grid' },
    { device: 'victron-gx', deviceName: 'Victron GX', value: 'victron-gx.using', valueName: 'Using now' },
  ],
  solar: [{ device: 'victron-gx', deviceName: 'Victron GX', value: 'victron-gx.sun', valueName: 'Sun' }],
  battery: [
    {
      device: 'victron-gx',
      deviceName: 'Victron GX',
      value: 'victron-gx.battery-power',
      valueName: 'Battery power',
    },
  ],
  car: [{ device: 'car-charger', deviceName: 'Car charger', value: 'car-charger.power', valueName: 'Power' }],
  gas: [],
};

/** What Home picks by itself: the first that fits, and the Victron's grid both ways. */
const AUTO: Record<EnergyRole, { value: string; returnValue: string | null } | null> = {
  grid: { value: 'victron-gx.grid', returnValue: 'victron-gx.grid' },
  solar: { value: 'victron-gx.sun', returnValue: null },
  battery: { value: 'victron-gx.battery-power', returnValue: 'victron-gx.battery-power' },
  car: { value: 'car-charger.power', returnValue: null },
  gas: null,
};

const START_TARIFF: EnergyTariff = {
  currency: 'EUR',
  importPerKwh: 0.31,
  exportPerKwh: 0.07,
  gasPerM3: 1.38,
  low: { importPerKwh: 0.25, exportPerKwh: 0.07, start: '23:00', end: '07:00', weekends: true },
};

/* Days in the home's time zone (Amsterdam) ---------------------------------------------------------------------- */

const ZONE = 'Europe/Amsterdam';

const noon = (day: string) => new Date(`${day}T12:00:00Z`);
const dayOf = (d: Date) => d.toISOString().slice(0, 10);
const shift = (day: string, days: number) => {
  const d = noon(day);
  d.setUTCDate(d.getUTCDate() + days);
  return dayOf(d);
};

/** Amsterdam's offset from UTC in minutes at a moment: 60 in winter, 120 in summer. */
function offsetAt(ms: number): number {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: ZONE, timeZoneName: 'shortOffset' })
    .formatToParts(new Date(ms))
    .find((p) => p.type === 'timeZoneName')?.value;
  const m = /GMT([+-])(\d{1,2})(?::(\d{2}))?/.exec(parts ?? '');
  if (!m) return 0;
  return (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] ?? 0));
}

/** Local midnight of a day as an instant. */
function midnight(day: string): number {
  const utc = Date.parse(`${day}T00:00:00Z`);
  return utc - offsetAt(utc - 12 * 3_600_000) * 60_000;
}

/** An instant written in Amsterdam's offset: `2026-12-12T14:00:00+01:00`. */
function stamp(ms: number): string {
  const off = offsetAt(ms);
  const local = new Date(ms + off * 60_000).toISOString().slice(0, 19);
  const sign = off < 0 ? '-' : '+';
  const a = Math.abs(off);
  return `${local}${sign}${String(Math.floor(a / 60)).padStart(2, '0')}:${String(a % 60).padStart(2, '0')}`;
}

/** The day in Amsterdam at an instant. */
function localDay(ms: number): string {
  return new Date(ms + offsetAt(ms) * 60_000).toISOString().slice(0, 10);
}

/* One simulated day --------------------------------------------------------------------------------------------- */

interface Hour {
  day: string;
  start: number;
  gridImport: number;
  gridExport: number;
  solar: number;
  batteryIn: number;
  batteryOut: number;
  car: number;
  /** Whether the low tariff applies. */
  low: boolean;
}

function seeded(text: string) {
  let seed = [...text].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 2_147_483_647, 11) || 11;
  const next = () => {
    seed = (seed * 16_807) % 2_147_483_647;
    return (seed - 1) / 2_147_483_646;
  };
  // Two dates a day apart start close together: a few draws first set them apart.
  for (let i = 0; i < 4; i++) next();
  return next;
}

const round = (v: number, d = 3) => Number(v.toFixed(d));

function inLow(tariff: EnergyTariff | null, hour: number, weekday: number): boolean {
  const low = tariff?.low;
  if (!low) return false;
  if (low.weekends && (weekday === 0 || weekday === 6)) return true;
  const from = Number(low.start.slice(0, 2));
  const to = Number(low.end.slice(0, 2));
  return from > to ? hour >= from || hour < to : hour >= from && hour < to;
}

/** A day's hours as the Victron GX and the car charger would have measured them. */
function simulateDay(day: string, tariff: EnergyTariff | null): Hour[] {
  const rnd = seeded(day);
  const start = midnight(day);
  const hours = Math.round((midnight(shift(day, 1)) - start) / 3_600_000);
  const doy = Math.floor((noon(day).getTime() - Date.UTC(noon(day).getUTCFullYear(), 0, 1)) / 86_400_000);
  // A 5 kWp roof: about 3 kWh on a winter day, 28 in June; clouds take some days down.
  const season = 0.55 + 0.45 * Math.cos((2 * Math.PI * (doy - 172)) / 365);
  const clouds = 0.35 + rnd() * 0.65;
  const sunrise = 8.6 - season * 3.6;
  const sunset = 16.6 + season * 5.2;
  const weekday = noon(day).getUTCDay();
  const carEvening = rnd() < 0.4;
  let battery = 1.5; // kWh in a 10 kWh battery at midnight, kept above 1
  const out: Hour[] = [];
  for (let h = 0; h < hours; h++) {
    const mid = h + 0.5;
    const solar =
      mid > sunrise && mid < sunset
        ? Math.sin(((mid - sunrise) / (sunset - sunrise)) * Math.PI) * (0.9 + season * 3.2) * clouds
        : 0;
    const using =
      0.28 +
      rnd() * 0.12 +
      (h >= 7 && h < 9 ? 0.55 : 0) +
      (h >= 17 && h < 21 ? 0.85 + rnd() * 0.3 : 0) +
      (h === 18 ? 0.6 : 0) +
      (1 - season) * 0.25;
    const car = carEvening && h >= 19 && h < 22 ? 7 + rnd() * 0.4 : 0;
    const need = using + car;
    let surplus = solar - need;
    let batteryIn = 0;
    let batteryOut = 0;
    if (surplus > 0) {
      batteryIn = Math.min(surplus, 2.5, 10 - battery);
      battery += batteryIn;
      surplus -= batteryIn;
    } else if (car === 0) {
      batteryOut = Math.min(-surplus, 2, Math.max(0, battery - 1));
      battery -= batteryOut;
      surplus += batteryOut;
    }
    out.push({
      day,
      start: start + h * 3_600_000,
      gridImport: round(Math.max(0, -surplus)),
      gridExport: round(Math.max(0, surplus)),
      solar: round(solar),
      batteryIn: round(batteryIn),
      batteryOut: round(batteryOut),
      car: round(car),
      low: inLow(tariff, h, weekday),
    });
  }
  return out;
}

/* The fake --------------------------------------------------------------------------------------------------------- */

export interface FakeHomeEnergy {
  /** Sources, fixed tariffs, dynamic contracts and prices. Null for every other call. */
  answer(call: string, input: Record<string, unknown>, minor?: number): CallResult | null;
  /** 2.7's `energy` answer with 2.8's `sources`, and `period` when asked for one. */
  energy(base: unknown, input: Record<string, unknown>): unknown;
  /** Whether `history` asks for more than a day (the made-up home answers a day itself). */
  isRange(input: Record<string, unknown>): boolean;
  /** A week, a month or a year of the values a day's `history` answer reads, ending on its day. */
  history(day: unknown, input: Record<string, unknown>): unknown;
  /** The quarters with a price, for the car charger's plan. */
  quarters(): readonly EnergyPriceInterval[];
}

type Chosen = { origin: 'auto' } | { origin: 'manual'; value: string | null; returnValue: string | null };

export function createFakeHomeEnergy(options: {
  now: () => Date;
  /** `none`: a home with no meter at all (no Victron, charger or Shellys), for the Energy tab's calm page. */
  meters?: 'some' | 'none';
  prices?: FakePricePreset;
}): FakeHomeEnergy {
  const none = options.meters === 'none';
  const prices = createFakeEnergyPrices(options.now, options.prices);
  const chosen: Record<EnergyRole, Chosen> = {
    grid: { origin: 'auto' },
    solar: { origin: 'auto' },
    battery: { origin: 'auto' },
    car: { origin: 'auto' },
    gas: { origin: 'auto' },
  };
  const candidates = (role: EnergyRole) => (none ? [] : CANDIDATES[role]);
  let tariff: EnergyTariff | null = START_TARIFF;
  const days = new Map<string, Hour[]>();
  const dayHours = (day: string) => {
    const key = `${day}|${JSON.stringify(tariff?.low ?? null)}`;
    let hours = days.get(key);
    if (!hours) {
      hours = simulateDay(day, tariff);
      days.set(key, hours);
    }
    return hours;
  };

  const refOf = (role: EnergyRole) => {
    const c = chosen[role];
    if (c.origin === 'auto') return none ? null : AUTO[role];
    return c.value ? { value: c.value, returnValue: c.returnValue } : null;
  };
  const deviceOf = (value: string) => value.slice(0, value.indexOf('.'));

  const sources = (): EnergySourceAssignment[] =>
    ENERGY_ROLES.map((role) => {
      const ref = refOf(role);
      return {
        role,
        ref: ref ? { device: deviceOf(ref.value), value: ref.value } : null,
        returnRef: ref?.returnValue ? { device: deviceOf(ref.returnValue), value: ref.returnValue } : null,
        origin: chosen[role].origin,
        candidates: candidates(role),
      };
    });

  const viewSources = (): EnergyViewSources => {
    const out = {} as Record<EnergyRole, EnergyViewSources[EnergyRole]>;
    for (const role of ENERGY_ROLES) {
      const ref = refOf(role);
      out[role] = ref
        ? {
            device: deviceOf(ref.value),
            value: ref.value,
            returnValue: ref.returnValue,
            origin: chosen[role].origin,
          }
        : null;
    }
    return out as EnergyViewSources;
  };

  /** One bar from hours, each role without a source null, nothing after now. */
  const bar = (start: number, hours: Hour[]): EnergyBar => {
    const now = options.now().getTime();
    const measured = hours.filter((h) => h.start < now);
    const elapsed = (h: Hour) => Math.min(1, (now - h.start) / 3_600_000);
    const has = (role: EnergyRole) => refOf(role) !== null;
    const sum = (k: 'gridImport' | 'gridExport' | 'solar' | 'batteryIn' | 'batteryOut' | 'car') =>
      measured.length === 0
        ? null
        : round(
            measured.reduce((a, h) => a + h[k] * elapsed(h), 0),
            2,
          );
    const grid = has('grid');
    let cost: number | null = grid && measured.length ? 0 : null;
    if (cost !== null) {
      for (const h of measured) {
        const dynamic = prices.cost(h.day, h.start, h.gridImport, h.gridExport, now);
        if (dynamic === undefined) {
          // A selected plan without applicable rates must not fall back to the fixed tariff.
          cost = null;
          break;
        }
        if (dynamic !== null) cost += dynamic;
        else if (tariff) {
          const low = h.low ? tariff.low : null;
          cost +=
            elapsed(h) *
            (h.gridImport * (low?.importPerKwh ?? tariff.importPerKwh) -
              h.gridExport * (low?.exportPerKwh ?? tariff.exportPerKwh ?? 0));
        } else {
          cost = null;
          break;
        }
      }
    }
    return {
      start: stamp(start),
      gridImport: grid ? sum('gridImport') : null,
      gridExport: grid ? sum('gridExport') : null,
      solar: has('solar') ? sum('solar') : null,
      batteryIn: has('battery') ? sum('batteryIn') : null,
      batteryOut: has('battery') ? sum('batteryOut') : null,
      car: has('car') ? sum('car') : null,
      gas: null,
      cost,
    };
  };

  const period = (kind: EnergyPeriod, day: string) => {
    let from = day;
    let to = day;
    if (kind === 'week') {
      const weekday = (noon(day).getUTCDay() + 6) % 7; // Monday first
      from = shift(day, -weekday);
      to = shift(from, 6);
    } else if (kind === 'month') {
      from = `${day.slice(0, 7)}-01`;
      const next = noon(from);
      next.setUTCMonth(next.getUTCMonth() + 1);
      to = shift(dayOf(next), -1);
    } else if (kind === 'year') {
      from = `${day.slice(0, 4)}-01-01`;
      to = `${day.slice(0, 4)}-12-31`;
    }
    let bars: EnergyBar[];
    if (kind === 'day') bars = dayHours(day).map((h) => bar(h.start, [h]));
    else if (kind === 'year')
      bars = Array.from({ length: 12 }, (_, m) => {
        const first = `${from.slice(0, 4)}-${String(m + 1).padStart(2, '0')}-01`;
        const hours: Hour[] = [];
        for (let d = first; d.slice(0, 7) === first.slice(0, 7); d = shift(d, 1)) hours.push(...dayHours(d));
        return bar(midnight(first), hours);
      });
    else {
      bars = [];
      for (let d = from; d <= to; d = shift(d, 1)) bars.push(bar(midnight(d), dayHours(d)));
    }
    const total = (k: keyof Omit<EnergyBar, 'start'>) => {
      if (k === 'cost' && bars.some((b) => b.gridImport !== null && b.cost === null)) return null;
      const xs = bars.map((b) => b[k]).filter((v): v is number => v !== null);
      return xs.length
        ? round(
            xs.reduce((a, v) => a + v, 0),
            2,
          )
        : null;
    };
    return {
      period: kind,
      day,
      from,
      to,
      bucket: kind === 'day' ? 'hour' : kind === 'year' ? 'month' : 'day',
      currency: 'EUR',
      bars,
      totals: {
        gridImport: total('gridImport'),
        gridExport: total('gridExport'),
        solar: total('solar'),
        batteryIn: total('batteryIn'),
        batteryOut: total('batteryOut'),
        car: total('car'),
        gas: null,
        cost: total('cost'),
      },
    };
  };

  const setRole = (role: EnergyRole, setting: EnergyRoleSetting | undefined) => {
    if (setting === undefined) return;
    if (setting === 'auto') chosen[role] = { origin: 'auto' };
    else if (setting === null) chosen[role] = { origin: 'manual', value: null, returnValue: null };
    else chosen[role] = { origin: 'manual', value: setting.value, returnValue: setting.returnValue ?? null };
  };

  return {
    quarters: prices.quarters,
    answer(call, input, minor) {
      switch (call) {
        case 'energy.sources':
          return { ok: true, output: { sources: sources() } };
        case 'energy.sources.set': {
          for (const role of ENERGY_ROLES) {
            const setting = input[role] as EnergyRoleSetting | undefined;
            if (setting && typeof setting === 'object') {
              const known = candidates(role).some((c) => c.value === setting.value);
              if (!known) return { ok: false, error: { code: 'not_found', what: 'value' } as HomeError };
            }
          }
          for (const role of ENERGY_ROLES) setRole(role, input[role] as EnergyRoleSetting | undefined);
          return { ok: true, output: { sources: sources() } };
        }
        case 'energy.tariff':
          return { ok: true, output: { tariff } };
        case 'energy.tariff.set':
          tariff = (input.tariff as EnergyTariff | null) ?? null;
          days.clear();
          return { ok: true, output: { tariff } };
        default:
          return prices.answer(call, input, minor);
      }
    },
    energy(base, input) {
      const kind = typeof input.period === 'string' ? (input.period as EnergyPeriod) : null;
      const day = typeof input.day === 'string' ? input.day : localDay(options.now().getTime());
      const meters = none
        ? {
            victron: null,
            charger: null,
            shellys: [],
            batteryLowest: null,
            now: { sun: 0, battery: null, grid: 0, using: 0 },
            today: { sun: 0, grid: 0, using: 0 },
            chart: { using: null, sun: null, battery: null },
          }
        : {};
      return {
        ...(base as object),
        ...meters,
        sources: viewSources(),
        ...(kind ? { period: period(kind, day) } : {}),
      };
    },
    isRange(input) {
      return typeof input.range === 'string' && input.range !== 'day';
    },
    history(dayAnswer, input) {
      const a = dayAnswer as {
        series: { value: string; unit: string; home: (number | null)[] }[];
      };
      const range = input.range as 'week' | 'month' | 'year';
      const to = String(input.day);
      const span = range === 'week' ? 7 : range === 'month' ? 30 : 365;
      const from = shift(to, -(span - 1));
      const step = range === 'week' ? 3_600 : 86_400;
      const startMs = midnight(from);
      const now = options.now().getTime();
      const points = range === 'week' ? Math.round((midnight(shift(to, 1)) - startMs) / 3_600_000) : span;
      const series = a.series.map((s) => {
        const known = s.home.filter((v): v is number => v !== null);
        const base = known.length ? (known[known.length - 1] as number) : 0;
        const rnd = seeded(`${s.value}|${from}|${range}`);
        const home: (number | null)[] = [];
        const min: (number | null)[] = [];
        const max: (number | null)[] = [];
        for (let i = 0; i < points; i++) {
          const at = startMs + i * step * 1000;
          if (at > now) {
            home.push(null);
            min.push(null);
            max.push(null);
            continue;
          }
          const hour = ((at + offsetAt(at) * 60_000) / 3_600_000) % 24;
          const d = Math.floor(i / (range === 'week' ? 24 : 1));
          const daily = s.unit === '°C' ? Math.sin(((hour - 9) / 24) * 2 * Math.PI) * 1.2 : 0;
          // Warmest in July, and back to today's reading at the end.
          const summer = (x: number) => Math.cos((2 * Math.PI * (x - 210)) / 365);
          const seasonal = range === 'year' && s.unit === '°C' ? 3 * (summer(d) - summer(span - 1)) : 0;
          // Rooms change slowly: temperatures by tenths an hour, by a degree or so from day to day.
          const wobble =
            (rnd() - 0.5) *
            (s.unit === '°C' ? (range === 'week' ? 0.3 : 1.2) : Math.max(0.4, Math.abs(base) * 0.15));
          let v = base + (range === 'week' ? daily : 0) + seasonal + wobble;
          if (s.unit === '%') v = Math.max(0, Math.min(100, v));
          if (s.unit === 'W' || s.unit === 'kW') v = Math.max(0, v);
          const spread = range === 'week' ? Math.abs(base) * 0.05 : Math.max(0.5, Math.abs(base) * 0.25);
          const digits = s.unit === '°C' ? 1 : 0;
          home.push(round(v, digits));
          min.push(round(s.unit === '%' ? Math.max(0, v - spread) : v - spread, digits));
          max.push(round(s.unit === '%' ? Math.min(100, v + spread) : v + spread, digits));
        }
        return { value: s.value, unit: s.unit, home, homeAssistant: null, min, max };
      });
      return {
        day: from,
        start: stamp(startMs),
        step,
        range,
        tier: range === 'week' ? 'hourly' : 'daily',
        to,
        series,
      };
    },
  };
}
