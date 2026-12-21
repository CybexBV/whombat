import type { DevicePage } from '@whombat/home-api';
import {
  EnergyPricesOutput,
  energyPriceHighlights,
  type HomeCallName,
  type RuleDecisions,
  type TargetsPage,
} from '@whombat/home-api/v2';
import { ENERGY_PRICE_CALL_EXAMPLES, TARGET_CALL_EXAMPLES } from '@whombat/home-api/v2/examples';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createFakeHomeApp } from './fake';
import {
  homeDeviceDecisions,
  homeDeviceDiagnostics,
  homeDeviceHistory,
  homeEnergySetupLines,
  homeEnergyShares,
  homeEnergyTariff,
} from './homeEvidence';
import { homeQuestionText, homeQuestionWords, homeSnapshot } from './homeSnapshot';

const words = homeQuestionWords('en').evidence;
const now = Date.parse('2026-12-19T09:00:00Z');
const hours = (n: number) => new Date(now - n * 3_600_000).toISOString();
const clock = (at: string) =>
  new Intl.DateTimeFormat('en', {
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(new Date(at));
// Last night: charging from 18:00 until 23:45 (UTC), then nothing.
const stopped = hours(9.25);

function decision(over: Partial<RuleDecisions['decisions'][number]> = {}) {
  return {
    rule: 'hr_energymanageraaa',
    run: 'hn_energymanageraaa',
    at: stopped,
    evidence: {
      version: '0123456789abcdef0123456789abcdef',
      part: 'do',
      trigger: 'energy_manager',
      when: null,
      energy: {
        gridWatts: 3300,
        solarWatts: 0,
        batteryPercent: 40,
        perKwh: 0.41,
        phaseAmps: [16, null, null],
      },
      readings: [],
      failed: [{ kind: 'value', value: 'smart-meter.power', operator: 'gt', threshold: 3000 }],
      intended: [{ device: 'car-charger', value: 'car-charger.charging', wanted: { kind: 'on', on: false } }],
      steps: ['program'],
      hold: 'backed_off',
      truncated: false,
    },
    replies: [{ device: 'car-charger', value: 'car-charger.charging', status: 'failed', confirmed: null }],
    repliesTruncated: false,
    ...over,
  } as RuleDecisions['decisions'][number];
}

async function charger() {
  const app = createFakeHomeApp({ now: () => new Date(now) });
  const session = app.session;
  const real = session.call.bind(session);
  const page = await real('device', { device: 'car-charger' });
  page.device.name = 'secret alias';
  page.health = {
    state: 'not_responding',
    since: hours(9),
    lastSeen: hours(9.1),
    battery: null,
    reason: 'secret reason',
  };
  page.values = page.values.map((v) =>
    v.id === 'car-charger.charging'
      ? {
          ...v,
          lastSet: {
            request: 'req-energy-1234',
            by: { who: 'system', rule: 'hr_energymanageraaa', name: 'secret rule' },
            at: stopped,
            wanted: { kind: 'on', on: false },
            state: 'not_confirmed',
          },
        }
      : v,
  );
  const answers: Partial<Record<HomeCallName, (input: unknown) => unknown>> = {
    device: () => page,
    history: (input) => {
      const { day, values } = input as { day: string; values: string[] };
      const start = Date.parse(`${day}T00:00:00Z`);
      const step = 900;
      const point = (i: number) => {
        const at = start + i * step * 1000;
        if (at < now - 15 * 3_600_000 || at >= Date.parse(stopped)) return 0;
        return 7400;
      };
      return {
        day,
        start: new Date(start).toISOString(),
        step,
        series: values.map((value) => ({
          value,
          unit: value.endsWith('.current') ? 'A' : 'W',
          home: Array.from({ length: 96 }, (_, i) => (value.endsWith('.power') ? point(i) : 16)),
          homeAssistant: null,
        })),
      };
    },
    'rules.decisions': () => ({
      decisions: [
        decision(),
        decision({
          run: 'hn_otherdeviceaaaaa',
          evidence: { ...decision().evidence, intended: [] } as never,
          replies: [],
        }),
        decision({ run: 'hn_privateaaaaaaaaa', evidence: { trigger: 'private' }, replies: null }),
        decision({ run: 'hn_lastweekaaaaaaaa', at: hours(24 * 7) }),
      ],
      next: null,
    }),
    targets: () => ({
      ...TARGET_CALL_EXAMPLES.targets.output,
      targets: [
        {
          ...TARGET_CALL_EXAMPLES.targets.output.targets[0],
          device: 'car-charger',
          decision: {
            request: 'req-energy-1234',
            at: stopped,
            requested: { action: 'current', value: 16 },
            reason: 'rule',
            result: { kind: 'held', problem: 'stale' },
          },
        },
      ],
    }),
    'energy.diagnostics': () => TARGET_CALL_EXAMPLES['energy.diagnostics'].output,
  };
  const calls = vi.spyOn(session, 'call').mockImplementation(async (call, input) => {
    const answer = answers[call];
    return (answer ? answer(input) : real(call, input)) as never;
  });
  return { session, page, calls };
}
afterEach(() => vi.restoreAllMocks());

describe('what Home has on record', () => {
  it('explains a stopped charge from the night’s readings and decisions, only when shared', async () => {
    const { session } = await charger();
    const snapshot = await homeSnapshot(session, { device: 'car-charger' }, 'en', () => now);
    const question = 'Why did my car stop charging last night?';
    const plain = homeQuestionText('device', question, snapshot, false);
    const full = homeQuestionText('device', question, snapshot, true);
    if (!plain || !full) throw new Error('no text');
    // Always: how it answers and what Home last set, without names, rules or reasons.
    expect(plain).toContain(clock(hours(9)));
    expect(plain).toContain(words.by.system);
    expect(plain).toContain(words.setState.not_confirmed);
    expect(plain).not.toContain(words.history);
    // With readings: when power fell to zero, what the energy manager saw and decided, and how the device answered.
    expect(full).toContain(words.history);
    expect(full).toContain(`${clock(stopped)} 0`);
    expect(full).toContain('7400');
    expect(full).toContain(words.trigger.energy);
    expect(full).toContain(words.hold.backed_off);
    expect(full).toContain('3300 W');
    expect(full).toContain('16/–/– A');
    expect(full).toContain('€0.41/kWh');
    expect(full).toContain(`${words.answered} ${words.reply.failed}`);
    expect(full).toContain(words.problem.stale);
    expect(full).toContain(words.mode.schaduw);
    expect(full.split(words.trigger.energy)).toHaveLength(2);
    expect(full).not.toMatch(/secret|hr_|hn_|Garage|car-charger|smart-meter/i);
  });

  it('reads nothing a Home box before 2.13 doesn’t have and leaves out a source that refuses', async () => {
    const { session, page, calls } = await charger();
    const state = session.state();
    if (state.state !== 'open') throw new Error('test app');
    vi.spyOn(session, 'state').mockReturnValue({ ...state, api: { ...state.api, minor: 12 } });
    expect(await homeDeviceDecisions(session, page, now, 'en')).toEqual([]);
    expect(calls.mock.calls.map(([call]) => call)).not.toContain('rules.decisions');
    vi.restoreAllMocks();
    const other = await charger();
    other.calls.mockImplementation(async () => {
      throw new Error('refused');
    });
    expect(await homeDeviceHistory(other.session, other.page, now, 'en')).toEqual([]);
    expect(await homeDeviceDecisions(other.session, other.page, now, 'en')).toEqual([]);
  });

  it('says how a device answers and what last changed it', () => {
    const page = {
      device: { id: 'hall-light', health: undefined },
      health: { state: 'ok', since: hours(50), lastSeen: hours(0.1), battery: null, reason: null },
      values: [
        {
          id: 'hall-light.on',
          compare: 'differs',
          lastSet: {
            request: 'req-manual-1234',
            by: { who: 'person', name: 'Mara' },
            at: hours(40),
            wanted: { kind: 'on', on: true },
            state: 'confirmed',
          },
        },
      ],
    } as unknown as DevicePage;
    expect(homeDeviceDiagnostics(page, now, 'en')).toEqual([words.differs]);
  });

  it('gives energy advice the setup and shares of use, the price only with cost', () => {
    const d = TARGET_CALL_EXAMPLES['energy.diagnostics'].output as never;
    const plain = homeEnergySetupLines(d, false, 'en').join('\n');
    expect(plain).toContain(words.mode.schaduw);
    expect(plain).toContain(words.health.stale);
    expect(plain).not.toContain('€');
    const shared = homeEnergySetupLines(d, true, 'nl').join('\n');
    expect(shared).toContain(homeQuestionWords('nl').evidence.controllerPrice);
    expect(shared).toContain('€0.23/kWh');
    expect(homeEnergySetupLines(null, true)).toEqual([]);
    const shares = homeEnergyShares(
      { gridImport: 6, gridExport: 4, solar: 10, batteryIn: 0, batteryOut: 0, car: 3 },
      'en',
    );
    expect(shares.join(' ')).toContain('60%');
    expect(shares.join(' ')).toContain('25%');
    expect(
      homeEnergyShares({
        gridImport: 6,
        gridExport: null,
        solar: null,
        batteryIn: null,
        batteryOut: null,
        car: null,
      }),
    ).toEqual([]);
  });

  it('adds the fixed tariff only with cost on older boxes, without asking for prices', async () => {
    const { session } = createFakeHomeApp({ minor: 47, now: () => new Date('2026-12-10T12:00:00.000Z') });
    const calls = vi.spyOn(session, 'call');
    const view = await homeSnapshot(session, { period: 'day', day: '2026-12-09' }, 'en');
    expect(view.info).not.toContain('€');
    expect(view.extra).toContain('€0.31/kWh');
    expect(view.extra).toContain('23:00–07:00');
    expect(calls.mock.calls.map(([call]) => call)).not.toContain('energy.prices');
  });

  it('pages decisions only while they are recent', async () => {
    const { session, page, calls } = await charger();
    const old = decision({ at: hours(48) });
    let pages = 0;
    calls.mockImplementation(async (call) => {
      if (call !== 'rules.decisions') throw new Error(call);
      pages++;
      return { decisions: [decision(), old], next: 'more' } as never;
    });
    expect(await homeDeviceDecisions(session, page, now, 'en')).toHaveLength(2);
    expect(pages).toBe(1);
    expect((TARGET_CALL_EXAMPLES.targets.output as unknown as TargetsPage).targets).toHaveLength(1);
  });
});

const autumn = () => EnergyPricesOutput.parse(ENERGY_PRICE_CALL_EXAMPLES['energy.prices'].output);

function priceSession(answer: unknown) {
  const { session } = createFakeHomeApp({ minor: 48, now: () => new Date('2026-10-25T22:52:00Z') });
  const real = session.call.bind(session);
  const calls = vi.spyOn(session, 'call').mockImplementation(async (call, input) => {
    return (call === 'energy.prices' ? answer : real(call, input)) as never;
  });
  return { session, calls };
}

// The last quarter today and four hours tomorrow. A negative market price can still cost money.
function midnightPrices() {
  const prices = autumn();
  prices.asOf = '2026-10-25T22:52:00Z';
  const start = Date.parse('2026-10-25T22:45:00Z');
  const at = (i: number) => new Date(start + i * 900_000).toISOString();
  const quarters = Array.from({ length: 17 }, (_, i) => ({
    start: at(i),
    end: at(i + 1),
    marketPerKwh: -0.87654,
    importPerKwh: i === 0 ? 0.012345 : i <= 4 ? 0 : i <= 8 ? 0.1 : 0.2,
    exportPerKwh: i === 0 ? -0.1234 : 0.03,
  }));
  for (const [i, day] of prices.days.entries()) {
    day.status = 'partial';
    day.settlement = 'quarter';
    day.intervals = i === 0 ? quarters.slice(0, 1) : quarters.slice(1);
  }
  return { ...prices, ...energyPriceHighlights(prices.asOf, prices.days) };
}

describe('electricity prices in a Home question', () => {
  it('shares only the reviewed cost preview and the box’s bounded contract highlights', async () => {
    const { session, calls } = priceSession(midnightPrices());
    const view = await homeSnapshot(session, { period: 'day', day: '2026-10-24' }, 'nl');
    const ask = (extra: boolean) =>
      homeQuestionText('energy', 'Wanneer kan ik laden?', view, extra, undefined, 'nl');
    const w = homeQuestionWords('nl').evidence.prices;
    expect(ask(false)).not.toMatch(/€|Amsterdam|2026-10-26/);
    expect(ask(false)).not.toContain(w.next);
    expect(ask(true)).toContain(view.extra);
    expect(view.targets).toEqual([]);
    expect(view.extra).not.toMatch(/0[.,]87654|energy-charts|Linden|23:00–07:00/);
    expect(view.extra).toContain('23:52');
    expect(view.extra).toMatch(/Nu .*23:45.*00:00.*€0,012345\/kWh.*−€0,1234\/kWh/);
    expect(view.extra).toMatch(/Volgend kwartier .*00:00.*00:15.*€0,00\/kWh.*€0,03\/kWh/);
    expect(view.extra).toMatch(/1 uur .*00:00.*01:00.*€0,00\/kWh/);
    expect(view.extra).toMatch(/2 uur .*00:00.*02:00.*€0,05\/kWh/);
    expect(view.extra).toMatch(/4 uur .*00:00.*04:00.*€0,125\/kWh/);
    expect(view.extra).toMatch(/Morgen .*2026-10-26.*16\/96/);
    expect(
      calls.mock.calls.filter(([name]) => name.startsWith('energy.') && name !== 'energy.diagnostics'),
    ).toEqual([['energy.prices', {}]]);
  });

  it('distinguishes the repeated Amsterdam hour and tomorrow’s unpublished prices', async () => {
    const { session } = priceSession(autumn());
    const rates = await homeEnergyTariff(session, 'en');
    expect(rates).toHaveLength(5);
    expect(rates[1]).toContain('−€0.0605/kWh');
    expect(rates[2]).toContain('−€0.165/kWh');
    expect(rates[3]).toMatch(/1 h .*02:00 GMT\+2.*02:00 GMT\+1/);
    expect(rates[4]).toContain(words.prices.unpublished);
  });

  it('keeps a missing quarter empty even if the next one has a rate', async () => {
    const prices = midnightPrices();
    const today = prices.days[0];
    if (!today) throw new Error('test day');
    today.status = 'missing';
    today.fetchedAt = null;
    today.intervals = [];
    const { session } = priceSession({ ...prices, ...energyPriceHighlights(prices.asOf, prices.days) });
    const rates = await homeEnergyTariff(session, 'en');
    expect(rates[1]).toContain(words.prices.unavailable);
    expect(rates[2]).toContain('€0.00/kWh');
  });

  it('keeps the fixed tariff when the household only downloads market prices', async () => {
    const prices = midnightPrices();
    for (const day of prices.days) {
      day.settlement = null;
      for (const p of day.intervals) {
        p.importPerKwh = null;
        p.exportPerKwh = null;
      }
    }
    const { session, calls } = priceSession({
      ...prices,
      ...energyPriceHighlights(prices.asOf, prices.days),
    });
    const rates = await homeEnergyTariff(session, 'en');
    expect(rates.join(' ')).toContain('€0.31/kWh');
    expect(rates.join(' ')).not.toContain('0.87654');
    expect(calls.mock.calls).toEqual([
      ['energy.prices', {}],
      ['energy.tariff', {}],
    ]);
  });

  it('never substitutes a market or fixed rate for incomplete contract hours', async () => {
    const prices = midnightPrices();
    for (const day of prices.days) {
      day.settlement = 'hour';
      day.intervals = day.intervals.filter((p) => new Date(p.start).getUTCMinutes() !== 30);
      for (const p of day.intervals) {
        p.importPerKwh = null;
        p.exportPerKwh = null;
      }
    }
    const { session, calls } = priceSession({
      ...prices,
      ...energyPriceHighlights(prices.asOf, prices.days),
    });
    const rates = await homeEnergyTariff(session, 'en');
    expect(rates).toHaveLength(4);
    expect(rates[1]).toContain(words.prices.unavailable);
    expect(rates[2]).toContain(words.prices.unavailable);
    expect(rates[3]).toMatch(/12\/96.*0\/96/);
    expect(rates.join(' ')).not.toContain('€');
    expect(calls.mock.calls).toEqual([['energy.prices', {}]]);
  });

  it.each([0, 1])('withholds the fixed rate when downloads stop but day %i has a contract', async (index) => {
    const prices = autumn();
    for (const [i, day] of prices.days.entries()) {
      day.status = 'disabled';
      day.settlement = i === index ? 'quarter' : null;
      day.intervals = [];
      day.fetchedAt = null;
    }
    const { session, calls } = priceSession(
      EnergyPricesOutput.parse({
        ...prices,
        ...energyPriceHighlights(prices.asOf, prices.days),
      }),
    );
    expect(await homeEnergyTariff(session)).toEqual([]);
    expect(calls.mock.calls).toEqual([['energy.prices', {}]]);
  });

  it.each(['disabled', 'missing'] as const)(
    'uses the fixed tariff only without a dynamic contract (%s)',
    async (status) => {
      const prices = autumn();
      for (const day of prices.days) {
        day.status = status;
        if (status === 'disabled') day.settlement = null;
        day.intervals = [];
        day.fetchedAt = null;
      }
      const { session, calls } = priceSession({
        ...prices,
        ...energyPriceHighlights(prices.asOf, prices.days),
      });
      const rates = await homeEnergyTariff(session);
      if (status === 'missing') {
        expect(rates.at(-1)).toContain(words.prices.unavailable);
        expect(rates.join(' ')).not.toContain('€');
        expect(calls.mock.calls).toEqual([['energy.prices', {}]]);
        return;
      }
      expect(rates.join(' ')).toContain('€0.31/kWh');
      expect(calls.mock.calls).toEqual([
        ['energy.prices', {}],
        ['energy.tariff', {}],
      ]);
    },
  );

  it('omits a refused, mismatched or inconsistent answer without falling back to the fixed tariff', async () => {
    const prices = autumn();
    const { session, calls } = priceSession(prices);
    calls.mockRejectedValueOnce(new Error('refused'));
    expect(await homeEnergyTariff(session)).toEqual([]);
    for (const bad of [
      { ...prices, days: prices.days.slice(0, 1) },
      { ...prices, asOf: '2026-10-26T00:00:00Z' },
      { ...prices, current: prices.next },
      { ...prices, cheapest: [] },
    ]) {
      calls.mockResolvedValueOnce(bad);
      expect(await homeEnergyTariff(session)).toEqual([]);
    }
    expect(calls.mock.calls.every(([call]) => call === 'energy.prices')).toBe(true);
  });
});
