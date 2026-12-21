/** Examples of the car charger's calls (`charger.ts`, 2.51), in the made-up home (Linden Lane), on a December evening. */

const goal = { kWh: 24, readyBy: '07:00' } as const;
const hours = [{ start: '2026-12-11T02:00:00+01:00', end: '2026-12-11T04:00:00+01:00' }] as const;
const plan = {
  goal,
  done: 6.4,
  readyBy: '2026-12-11T07:00:00+01:00',
  basis: 'contract',
  watts: 10_500,
  hours,
  fits: true,
  cost: 3.17,
  nowCost: 5.28,
} as const;
const chargers = [{ device: 'car-charger', name: 'Car charger' }] as const;
const last = {
  started: '2026-12-09T23:00:00+01:00',
  ended: '2026-12-10T02:15:00+01:00',
  kWh: 31.2,
  from: { sun: 0, battery: 2.1, grid: 29.1 },
  cost: 5.24,
} as const;

/** Connected this afternoon, 6.4 kWh of spare sun so far, now waiting for the cheap hours of tonight. */
const waiting = {
  device: 'car-charger',
  name: 'Car charger',
  room: 'Carport',
  asOf: '2026-12-10T19:30:00+01:00',
  state: 'connected',
  since: '2026-12-10T15:20:00+01:00',
  phase: 'waiting',
  reachable: true,
  program: null,
  watts: 0,
  sources: { sun: 0, battery: 0, grid: 0 },
  limitAmps: 16,
  has: { sun: true, battery: true, grid: true, prices: 'contract' },
  control: {
    modes: ['off', 'sun', 'cheapest', 'now'],
    mode: 'cheapest',
    blocked: null,
    wait: null,
    goal,
    current: { amps: 16, min: 6, max: 32 },
  },
  charge: {
    started: '2026-12-10T14:20:00+01:00',
    ended: null,
    kWh: 6.4,
    from: { sun: 6.4, battery: 0, grid: 0 },
    cost: 0,
    steps: {
      start: '2026-12-10T14:20:00+01:00',
      seconds: 3600,
      watts: [4200, 2200, null, 0, 0, 0],
      from: {
        sun: [4200, 2200, null, 0, 0, 0],
        battery: [0, 0, null, 0, 0, 0],
        grid: [0, 0, null, 0, 0, 0],
      },
    },
  },
  last,
  plan,
} as const;

/** Until today, the 10th. The charge that ran past midnight counts on both its days. */
const days = Array.from({ length: 31 }, (_, i) => {
  if (i > 9) return null;
  if (i === 8) return { kWh: 10.5, from: { sun: 0, battery: 2.1, grid: 8.4 }, cost: 1.66 };
  if (i === 9) return { kWh: 27.1, from: { sun: 6.4, battery: 0, grid: 20.7 }, cost: 3.58 };
  return { kWh: 0, from: { sun: 0, battery: 0, grid: 0 }, cost: 0 };
});
const { steps: _steps, ...thisCharge } = waiting.charge;

export const CHARGER_CALL_EXAMPLES = {
  charger: { input: {}, output: { charger: waiting, chargers } },
  'charger.plan': { input: { goal }, output: { plan } },
  'charger.history': {
    input: { month: '2026-12' },
    output: {
      device: 'car-charger',
      month: '2026-12',
      first: '2026-10',
      days,
      total: { kWh: 37.6, from: { sun: 6.4, battery: 2.1, grid: 29.1 }, cost: 5.24 },
      charges: [thisCharge, last],
      chargesFrom: '2026-11-10T19:30:00+01:00',
    },
  },
  'charger.set': {
    input: { device: 'car-charger', mode: 'cheapest', goal },
    output: { charger: waiting, chargers },
  },
} as const;

export const CHARGER_EXAMPLES = {
  waiting,
  /** Charging while the choice is `now`, most of it from the grid. */
  charging: {
    ...waiting,
    state: 'charging',
    since: '2026-12-10T19:10:00+01:00',
    phase: 'charging',
    watts: 11_040,
    sources: { sun: 0, battery: 2_400, grid: 8_640 },
    control: { ...waiting.control, mode: 'now' },
    plan: null,
  },
  /** A home that only reads its charger: no meter, no prices, nothing to choose. */
  readOnly: {
    ...waiting,
    state: 'waiting_for_start',
    sources: null,
    has: { sun: false, battery: false, grid: false, prices: null },
    control: { modes: [], mode: null, blocked: 'no_manager', wait: null, goal: null, current: null },
    charge: null,
    last: { ...last, from: null, cost: null },
    plan: null,
  },
} as const;

export const CHARGER_REFUSED = [
  { call: 'charger.set', input: { device: 'car-charger' }, why: 'nothing was chosen' },
  { call: 'charger.set', input: { mode: 'off' }, why: 'a choice names its charger' },
  { call: 'charger.set', input: { device: 'car-charger', mode: 'later' }, why: 'there is no such mode' },
  {
    call: 'charger.plan',
    input: { goal: { kWh: 24, readyBy: '24:00' } },
    why: 'the car is ready at a time of day',
  },
  { call: 'charger.history', input: { month: '2026-13' }, why: 'the month must exist' },
] as const;
