/**
 * The made-up home's car charger (Home API 2.51): the four calls, starting from a story. A choice changes it the way
 * a Home box would answer, so the apps' tests and pictures can press the buttons. No energy manager is copied here:
 * the plan is only the cheapest quarters of the made-up prices.
 */
import {
  type ChargerBlock,
  type ChargerGoal,
  ChargerHistoryOutput,
  type ChargerMode,
  ChargerOutput,
  type ChargerPlan,
  ChargerPlanOutput,
  type ChargerWait,
  type EnergyPriceInterval,
  type HomeCharger,
  type HomeError,
} from '@whombat/home-api/v2';
import { homeShiftDay } from '../homeBoxApp/energy';
import {
  homeEnergyPriceDay,
  homeEnergyPriceMidnight,
  HOME_PRICE_QUARTER_MS as QUARTER,
} from '../homeBoxApp/energyPrices';

const HOUR = 4 * QUARTER;

export const FAKE_CHARGER_STORIES = [
  'charging',
  'battery',
  'waiting',
  'sun',
  'ready',
  'full',
  'nocar',
  'problem',
  'away',
  'unknown',
] as const;
export type FakeChargerStory = (typeof FAKE_CHARGER_STORIES)[number];

export interface FakeChargerSetup {
  story?: FakeChargerStory;
  /** Home offers no choice, and why. */
  blocked?: ChargerBlock;
  wait?: ChargerWait;
  /** What this home measures and pays: `all` has sun, a home battery and a contract; `none` only the charger. */
  home?: 'all' | 'prices' | 'market' | 'none';
  chargers?: 1 | 2;
  /** Every choice is refused, as while control is paused for the home. */
  refuse?: boolean;
  /** The charger's own word, for a fault. */
  state?: string;
  /** How long a choice waits for the charger to confirm it. */
  confirmMs?: number;
}

type Answer = { ok: true; output: unknown } | { ok: false; error: HomeError };

/** `charging home=prices chargers=2`: a story with its settings, as the web's fixture key writes them. */
export function fakeChargerSetup(text: string): FakeChargerSetup {
  const [first = '', ...rest] = text.split(/\s+/);
  const setup: Record<string, unknown> = {};
  if ((FAKE_CHARGER_STORIES as readonly string[]).includes(first)) setup.story = first;
  for (const part of rest) {
    const [key = '', value = ''] = part.split('=');
    setup[key] = key === 'chargers' || key === 'confirmMs' ? Number(value) : key === 'refuse' ? true : value;
  }
  return setup as FakeChargerSetup;
}

const NAMES = { 'car-charger': 'Car charger', 'garage-charger': 'Garage charger' } as const;
type Device = keyof typeof NAMES;

/** Which part of this minute's power the sun gives in the stories, by the ten minutes since the charge began. */
const SUN_WATTS = [3_200, 3_700, 4_300, 5_100, 5_400, 4_500, 5_200, 5_500, 5_100, 4_800, 4_900] as const;
const FULL_WATTS = 11_040;

export function createFakeCharger(options: {
  now: () => Date;
  setup?: FakeChargerSetup | undefined;
  /** False for a home without a charger. */
  here?: boolean;
  /** The home's published quarters. */
  prices: () => readonly EnergyPriceInterval[];
}) {
  const { now, setup = {}, prices } = options;
  const story = setup.story ?? 'waiting';
  const home = setup.home ?? 'all';
  const measured = home === 'all';
  const has = {
    sun: measured,
    battery: measured,
    grid: measured,
    get prices(): HomeCharger['has']['prices'] {
      if (home === 'none') return null;
      // Without published quarters the home pays its fixed rate.
      if (prices().length === 0) return 'fixed';
      return home === 'market' ? 'market' : 'contract';
    },
  };
  const compares = () => has.prices === 'contract' || has.prices === 'market';
  /** Now is for a car that is there. */
  const modes = (car: boolean): ChargerMode[] => [
    'off',
    ...(measured ? (['sun'] as const) : []),
    ...(compares() ? (['cheapest'] as const) : []),
    ...(car ? (['now'] as const) : []),
  ];
  const first: ChargerMode =
    story === 'charging' || story === 'battery' || story === 'full'
      ? 'now'
      : story === 'waiting' && compares()
        ? 'cheapest'
        : story === 'sun' && measured
          ? 'sun'
          : 'off';
  let mode: ChargerMode = first;
  let goal: ChargerGoal | null = story === 'waiting' ? { kWh: 24, readyBy: '07:00' } : null;
  let amps = 16;
  let confirmAt = 0;
  let pressed = false;
  const devices: Device[] = setup.chargers === 2 ? ['car-charger', 'garage-charger'] : ['car-charger'];

  const iso = (ms: number) => new Date(ms).toISOString();
  const at = () => now().getTime();
  // The stories began a while ago; that moment stays put while the clock goes on.
  const opened = at();
  const watts = () => Math.round((amps / 16) * FULL_WATTS);

  const readyAt = (readyBy: string) => {
    const [h = 0, m = 0] = readyBy.split(':').map(Number);
    const today = homeEnergyPriceDay(at());
    const on = (day: string) => homeEnergyPriceMidnight(day) + h * HOUR + m * 60_000;
    return on(today) > at() ? on(today) : on(homeShiftDay(today, 1));
  };

  function plan(wanted: ChargerGoal, done: number, power = watts()): ChargerPlan | null {
    if (has.prices !== 'contract' && has.prices !== 'market') return null;
    const until = readyAt(wanted.readyBy);
    const perKwh = (p: EnergyPriceInterval) =>
      has.prices === 'contract' ? (p.importPerKwh ?? p.marketPerKwh) : p.marketPerKwh;
    const start = Math.floor(at() / QUARTER) * QUARTER;
    const ahead = prices().filter((p) => Date.parse(p.start) >= start && Date.parse(p.end) <= until);
    const known = prices().filter((p) => Date.parse(p.start) >= start);
    if (known.length === 0) return null;
    const each = (power / 1000) * 0.25;
    const need = Math.max(0, wanted.kWh - done);
    const count = Math.ceil(need / each - 0.02);
    // Enough time, but tomorrow's prices are still to come: then as late as it can.
    const left = Math.floor((until - start) / QUARTER);
    const fits = count <= ahead.length && ahead.length === left;
    const late = Array.from({ length: Math.min(count, left) }, (_, i) => {
      const from = until - (Math.min(count, left) - i) * QUARTER;
      return { start: iso(from), end: iso(from + QUARTER) };
    });
    const picked = fits
      ? [...ahead].sort((a, b) => perKwh(a) - perKwh(b) || a.start.localeCompare(b.start)).slice(0, count)
      : [];
    const hours: { start: string; end: string }[] = [];
    for (const q of (fits ? [...picked] : late).sort((a, b) => a.start.localeCompare(b.start))) {
      const last = hours.at(-1);
      if (last?.end === q.start) last.end = q.end;
      else hours.push({ start: q.start, end: q.end });
    }
    const cost = (quarters: readonly EnergyPriceInterval[]) =>
      has.prices === 'contract'
        ? Math.round(
            quarters.reduce((sum, q, i) => sum + Math.min(each, need - i * each) * perKwh(q), 0) * 100,
          ) / 100
        : null;
    return {
      goal: wanted,
      done,
      readyBy: iso(until),
      basis: has.prices,
      watts: power,
      hours: hours.slice(0, 48),
      fits,
      cost: fits ? cost(picked) : null,
      nowCost: fits ? cost(known.slice(0, count)) : null,
    };
  }

  const split = (kWh: number, sun: number, battery = 0) =>
    measured
      ? {
          sun: Math.round(kWh * sun * 10) / 10,
          battery: Math.round(kWh * battery * 10) / 10,
          grid: Math.round(kWh * (1 - sun - battery) * 10) / 10,
        }
      : null;
  const costOf = (kWh: number, sun: number) =>
    has.prices === 'contract' ? Math.round(kWh * (1 - sun) * 0.23 * 100) / 100 : null;

  /** The charge the story is in, or that a press on Now begins. */
  function charge(phase: HomeCharger['phase']): HomeCharger['charge'] {
    if (story === 'waiting') {
      const start = opened - 5 * HOUR;
      const hours = Array.from(
        { length: Math.ceil((at() - start) / HOUR) },
        (_, i) => [4_200, 2_200][i] ?? 0,
      );
      return {
        started: iso(start),
        ended: null,
        kWh: 6.4,
        from: split(6.4, 1),
        cost: costOf(6.4, 1),
        steps: {
          start: iso(start),
          seconds: 3600,
          watts: hours,
          from: measured ? { sun: hours, battery: hours.map(() => 0), grid: hours.map(() => 0) } : null,
        },
      };
    }
    if (!['charging', 'battery', 'full', 'problem', 'away'].includes(story)) {
      if (phase !== 'charging') return null;
      return {
        started: iso(at()),
        ended: null,
        kWh: 0,
        from: split(0, 0),
        cost: costOf(0, 0),
        steps: { start: iso(at()), seconds: 600, watts: [], from: null },
      };
    }
    const minutes = story === 'full' ? 200 : story === 'problem' ? 90 : 107;
    const start = Math.floor((opened - minutes * 60_000) / 600_000) * 600_000;
    const end = story === 'charging' || story === 'battery' ? at() : start + minutes * 60_000;
    const count = Math.min(96, Math.ceil((end - start) / 600_000));
    const total = Array.from({ length: count }, (_, i) =>
      story === 'full' && i === count - 1 ? 5_100 : FULL_WATTS,
    );
    const sun = total.map((w, i) => Math.min(w, SUN_WATTS[i] ?? Math.max(400, 4_900 - (i - 11) * 160)));
    const battery = total.map(() => (story === 'battery' ? 2_400 : 0));
    const grid = total.map((w, i) => w - (sun[i] ?? 0) - (battery[i] ?? 0));
    const kWh = Math.round((total.reduce((a, b) => a + b, 0) / 6_000) * 10) / 10;
    const sum = (of: number[]) => Math.round((of.reduce((a, b) => a + b, 0) / 6_000) * 10) / 10;
    return {
      started: iso(start + 2 * 60_000),
      ended: null,
      kWh,
      from: measured ? { sun: sum(sun), battery: sum(battery), grid: sum(grid) } : null,
      cost: has.prices === 'contract' ? Math.round(sum(measured ? grid : total) * 0.23 * 100) / 100 : null,
      steps: {
        start: iso(start),
        seconds: 600,
        watts: total,
        from: measured ? { sun, battery, grid } : null,
      },
    };
  }

  function last(): HomeCharger['last'] {
    const day = homeEnergyPriceMidnight(homeShiftDay(homeEnergyPriceDay(opened), -2));
    return {
      started: iso(day + 10.25 * HOUR),
      ended: iso(day + 14 * HOUR),
      kWh: 22.2,
      from: split(22.2, 0.7),
      cost: costOf(22.2, 0.7),
    };
  }

  function charger(device: Device): HomeCharger {
    const other = device !== 'car-charger';
    const blocked = setup.blocked ?? null;
    const confirming = pressed && at() < confirmAt;
    const settled = pressed && !confirming;
    const car = other ? 'nocar' : story;
    let phase: HomeCharger['phase'] = (
      {
        charging: 'charging',
        battery: 'charging',
        waiting: 'waiting',
        sun: 'waiting',
        ready: 'connected',
        full: 'full',
        nocar: 'no_car',
        problem: 'problem',
        away: 'charging',
        unknown: 'unknown',
      } as const
    )[car];
    if (settled && !['nocar', 'problem', 'away', 'unknown', 'full'].includes(car))
      phase = mode === 'now' ? 'charging' : mode === 'off' ? 'connected' : 'waiting';
    const charging = phase === 'charging' && car !== 'away';
    const power = charging ? watts() : 0;
    const now10 = Math.floor(at() / 600_000);
    const sun = measured && charging ? Math.min(power, SUN_WATTS[now10 % SUN_WATTS.length] ?? 0) : 0;
    const battery = charging && story === 'battery' ? 2_400 : 0;
    const now = car === 'nocar' ? null : charge(phase);
    const standing = goal && !blocked && mode === 'cheapest' ? plan(goal, now?.kWh ?? 0) : null;
    return {
      device,
      name: NAMES[device],
      room: other ? 'Garage' : 'Carport',
      // When the charger last reported.
      asOf: iso(car === 'away' ? opened - 40 * 60_000 : at()),
      state:
        setup.state ??
        (phase === 'no_car'
          ? 'disconnected'
          : phase === 'charging'
            ? 'charging'
            : phase === 'full'
              ? 'charged'
              : phase === 'problem'
                ? 'residual_current_detected'
                : phase === 'unknown'
                  ? 'unknown'
                  : 'connected'),
      since:
        car === 'unknown'
          ? null
          : phase === 'charging' && now
            ? now.started
            : iso(opened - (car === 'full' ? 12 : 20) * 60_000),
      phase,
      reachable: car !== 'away',
      program: blocked === 'own_program' ? 'schedule' : null,
      watts: car === 'unknown' ? null : car === 'away' ? FULL_WATTS : power,
      sources:
        measured && car !== 'away' && car !== 'unknown'
          ? { sun, battery, grid: power - sun - battery }
          : null,
      limitAmps: car === 'unknown' ? null : amps,
      has: { ...has },
      control: blocked
        ? { modes: [], mode: null, blocked, wait: null, goal: null, current: null }
        : {
            modes: modes(car !== 'nocar'),
            mode: other ? 'off' : mode,
            blocked: null,
            wait: confirming ? 'confirming' : pressed ? null : (setup.wait ?? null),
            goal,
            current: { amps, min: 6, max: 16 },
          },
      charge: now,
      last: last(),
      plan: standing,
    };
  }

  const output = (device: Device): Answer => ({
    ok: true,
    output: ChargerOutput.parse({
      charger: charger(device),
      chargers: devices.map((d) => ({ device: d, name: NAMES[d] })),
    }),
  });

  function history(device: Device, month: string | undefined): Answer {
    const today = homeEnergyPriceDay(at());
    const shown = month ?? today.slice(0, 7);
    const first = homeShiftDay(`${today.slice(0, 7)}-01`, -62).slice(0, 7);
    const [y = 0, m = 1] = shown.split('-').map(Number);
    const count = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const chargesFrom = homeEnergyPriceMidnight(homeShiftDay(today, -45));
    const charges: NonNullable<HomeCharger['last']>[] = [];
    const days = Array.from({ length: count }, (_, i) => {
      const day = `${shown}-${String(i + 1).padStart(2, '0')}`;
      if (day > today || shown < first) return null;
      const seed = (i * 7 + m * 3) % 11;
      const on = day !== today && [1, 4, 6, 9].includes(seed);
      const kWh = on ? 12.4 + seed * 2.3 : 0;
      const sun = on ? ([0.72, 0.15, 0.55, 0.31][seed % 4] ?? 0) : 0;
      const battery = on && measured ? ([0, 0.12, 0, 0.08][seed % 4] ?? 0) : 0;
      if (on) {
        const start = homeEnergyPriceMidnight(day) + (10 + seed) * HOUR;
        if (start >= chargesFrom)
          charges.unshift({
            started: iso(start),
            ended: iso(start + (kWh / 8) * HOUR),
            kWh: Math.round(kWh * 10) / 10,
            from: split(kWh, sun, battery),
            cost: costOf(kWh, sun + battery),
          });
      }
      return {
        kWh: Math.round(kWh * 10) / 10,
        from: split(kWh, sun, battery),
        cost: costOf(kWh, sun + battery),
      };
    });
    const now = shown === today.slice(0, 7) && device === 'car-charger' ? charger(device).charge : null;
    if (now) {
      const { steps: _steps, ...row } = now;
      charges.unshift(row);
      days[Number(today.slice(8)) - 1] = { kWh: row.kWh, from: row.from, cost: row.cost };
    }
    const sum = (pick: (d: NonNullable<(typeof days)[number]>) => number) =>
      Math.round(days.reduce((total, d) => total + (d ? pick(d) : 0), 0) * 100) / 100;
    return {
      ok: true,
      output: ChargerHistoryOutput.parse({
        device,
        month: shown,
        first,
        days,
        total: {
          kWh: sum((d) => d.kWh),
          from: measured
            ? {
                sun: sum((d) => d.from?.sun ?? 0),
                battery: sum((d) => d.from?.battery ?? 0),
                grid: sum((d) => d.from?.grid ?? 0),
              }
            : null,
          cost: has.prices === 'contract' ? sum((d) => d.cost ?? 0) : null,
        },
        charges,
        chargesFrom: iso(chargesFrom),
      }),
    };
  }

  /** The answer to one of the charger's calls, or null for any other. */
  function answer(call: string, input: Record<string, unknown>): Answer | null {
    if (call !== 'charger' && !call.startsWith('charger.')) return null;
    if (options.here === false)
      return call === 'charger'
        ? { ok: true, output: { charger: null, chargers: [] } }
        : { ok: false, error: { code: 'not_found', what: 'device' } };
    const device = (input.device as Device | undefined) ?? 'car-charger';
    if (!devices.includes(device)) return { ok: false, error: { code: 'not_found', what: 'device' } };
    if (call === 'charger') return output(device);
    if (call === 'charger.plan')
      return {
        ok: true,
        output: ChargerPlanOutput.parse({
          plan: plan(
            input.goal as ChargerGoal,
            charger(device).charge?.kWh ?? 0,
            typeof input.amps === 'number' ? Math.round((input.amps / 16) * FULL_WATTS) : undefined,
          ),
        }),
      };
    if (call === 'charger.history') return history(device, input.month as string | undefined);
    if (setup.refuse) return { ok: false, error: { code: 'paused', since: iso(opened), by: null } };
    if (setup.blocked)
      return { ok: false, error: { code: 'not_controllable', value: 'car-charger.state', why: 'read_only' } };
    const wanted = (input.goal as ChargerGoal | undefined) ?? goal;
    if (input.mode === 'cheapest' && !wanted)
      return { ok: false, error: { code: 'invalid_input', paths: ['goal'] } };
    goal = wanted;
    if (typeof input.mode === 'string') {
      mode = input.mode as ChargerMode;
      pressed = true;
      confirmAt = at() + (setup.confirmMs ?? 0);
    }
    if (typeof input.amps === 'number') amps = input.amps;
    return output(device);
  }
  return { answer };
}
