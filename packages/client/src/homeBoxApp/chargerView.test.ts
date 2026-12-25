import {
  CHARGER_BLOCKS,
  CHARGER_WAITS,
  ChargerOutput,
  type EnergyPriceInterval,
  HOME_CHARGER_MINOR,
  type HomeCharger,
} from '@whombat/home-api/v2';
import { CHARGER_CALL_EXAMPLES, CHARGER_EXAMPLES } from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import {
  createFakeCharger,
  FAKE_CHARGER_STORIES,
  type FakeChargerSetup,
  fakeChargerSetup,
} from '../homeBox/fakeCharger';
import { createFakeHomeEnergy } from '../homeBox/fakeEnergy';
import {
  chargerHistoryView,
  chargerMonthStep,
  chargerNoPower,
  chargerPowerChart,
  chargerPriceAt,
  chargerPriceChart,
  chargerProgress,
  chargerScale,
} from './chargerCharts';
import { chargerAmountStep, chargerPlanWords, chargerReadyStep } from './chargerPlan';
import { chargerSceneShapes, chargerWires } from './chargerScene';
import { chargerModeSays, chargerView, homeChargerSpoken, homeChargerWords } from './chargerView';

const NOW = new Date('2026-12-10T18:30:00Z');
const LOCALES = ['en', 'nl'] as const;
const zone = { timeZone: 'Europe/Amsterdam', now: NOW };
const en = { locale: 'en', ...zone };

// The clock and tariff never change. The charger has its own mutable state for every read.
const quarters = createFakeHomeEnergy({ now: () => NOW, prices: 'contract' }).quarters();
function read(setup: FakeChargerSetup): HomeCharger {
  const fake = createFakeCharger({ now: () => NOW, setup, prices: () => quarters });
  const answer = fake.answer('charger', {});
  if (!answer?.ok) throw new Error('no charger');
  const { charger } = ChargerOutput.parse(answer.output);
  if (!charger) throw new Error('no charger');
  return charger;
}

const example = (name: keyof typeof CHARGER_EXAMPLES, over: Partial<HomeCharger> = {}): HomeCharger => ({
  ...(structuredClone(CHARGER_EXAMPLES[name]) as unknown as HomeCharger),
  ...over,
});
const energyNow = { sun: 3200, grid: -2100, using: 1100, battery: { percent: 64, watts: 0 } };
const around = { energy: energyNow, price: { perKwh: 0.21, basis: 'contract' as const } };

/** Every word a view would put on the screen. */
function said(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (value && typeof value === 'object') return Object.values(value).flatMap(said);
  return [];
}

describe('the version', () => {
  it('needs the Home API the charger’s calls came with', () => {
    expect(homeChargerSpoken({ major: 2, minor: HOME_CHARGER_MINOR })).toBe(true);
    expect(homeChargerSpoken({ major: 2, minor: HOME_CHARGER_MINOR - 1 })).toBe(false);
    expect(homeChargerSpoken({ major: 3, minor: HOME_CHARGER_MINOR })).toBe(false);
    expect(homeChargerSpoken(null)).toBe(false);
  });
});

describe('every state, in both languages', () => {
  // Every phase on a metered home. Vary the meters where they change the view: sources and
  // costs during a charge, planning, solar availability and the choices with and without a car.
  it.each([
    ...FAKE_CHARGER_STORIES.map((story) => [story, 'all'] as const),
    ['charging', 'prices'],
    ['battery', 'none'],
    ['waiting', 'prices'],
    ['waiting', 'market'],
    ['waiting', 'none'],
    ['sun', 'none'],
    ['ready', 'market'],
    ['full', 'none'],
    ['nocar', 'none'],
  ] as const)('%s in a home with %s', (story, home) => {
    const c = read({ story, home });
    const [a, b] = LOCALES.map((locale) => {
      const v = chargerView(c, around, { ...zone, locale });
      const texts = said({ ...v, scene: null }).concat(
        chargerSceneShapes(v.scene).map((s) => s.key),
        said(chargerPowerChart(c, { ...zone, locale })),
        said(chargerNoPower(c, null, { ...zone, locale })),
        said(chargerProgress(c.plan, locale)),
      );
      expect(
        texts.filter((text) => !text || /undefined|null|NaN|Invalid|\{\w+\}|homeCharger\./.test(text)),
        locale,
      ).toEqual([]);
      expect(v.facts.length).toBeLessThanOrEqual(4);
      expect(v.tabs.map((t) => t.tab)).toContain(v.tab);
      return v;
    });
    expect(a?.stage).toBe(b?.stage);
    expect(a?.chip.text).not.toBe(b?.chip.text);
    expect(a?.lead.line).not.toBe(b?.lead.line);
    expect(a?.facts.map((f) => f.key)).toEqual(b?.facts.map((f) => f.key));
  });
});

describe('what leads', () => {
  const w = homeChargerWords('en');
  const stage = (c: HomeCharger) => chargerView(c, around, en).stage;

  it('follows the phase', () => {
    expect(FAKE_CHARGER_STORIES.map((story) => stage(read({ story })))).toEqual([
      'charging',
      'charging',
      'plan',
      'sun',
      'ready',
      'full',
      'nocar',
      'problem',
      'away',
      'unknown',
    ]);
  });

  it('waits with the time the plan begins, and stops waiting once that time is there', () => {
    const c = example('waiting');
    const v = chargerView(c, around, en);
    expect(v.lead).toMatchObject({ label: w.lead.startsAt, figure: '02:00', word: false });
    expect(v.scene.lamp).toEqual({ show: 'clock', hour: 2 });
    const later = chargerView(c, around, { ...en, now: new Date('2026-12-11T01:10:00Z') });
    expect(later.stage).toBe('ready');
    expect(later.lead.line).toBe(w.lead.soon);
  });

  it('is done once the goal is in the car, though the charger still waits', () => {
    const base = example('waiting');
    const c = { ...base, plan: base.plan && { ...base.plan, done: 24 } };
    const v = chargerView(c, around, en);
    expect(v.stage).toBe('full');
    expect(v.lead.line).toBe(w.lead.goal);
    expect(chargerView({ ...c, phase: 'full' }, around, en).lead.line).not.toBe(w.lead.goal);
  });

  it('names nothing but the sun only when nothing else gives power', () => {
    const c = example('charging', { control: { ...example('charging').control, mode: 'sun' } });
    const only = { ...c, watts: 3000, sources: { sun: 3000, battery: 0, grid: 0 } };
    expect(chargerView(only, around, en).lead.line).toBe(w.lead.sunOnly);
    expect(chargerView(c, around, en).lead.line).not.toBe(w.lead.sunOnly);
    expect(chargerView({ ...only, sources: null }, around, en).lead.line).not.toBe(w.lead.sunOnly);
  });

  it('shows the sun that is left over, and no figure without a reading of it', () => {
    const c = read({ story: 'sun' });
    expect(chargerView(c, around, en).lead).toMatchObject({ label: w.lead.spare, figure: '2.1', unit: 'kW' });
    expect(chargerView(c, { energy: null }, en).lead.word).toBe(true);
    const buying = { energy: { ...energyNow, grid: 900 } };
    expect(chargerView(c, buying, en).lead.figure).toBe('0.0');
  });

  it('keeps old readings grey, with the time they are from', () => {
    const v = chargerView(read({ story: 'away' }), around, en);
    expect(v.lead.old).toBe(true);
    expect(v.lead.label).toMatch(/\d\d:\d\d/);
    expect(v.facts.every((f) => f.old)).toBe(true);
    expect(v.scene).toMatchObject({ car: 'hidden', faded: true, power: null });
    expect(v.choice.held).toBe(true);
    const older = example('waiting', { reachable: false, watts: null, asOf: '2026-12-01T10:00:00Z' });
    expect(chargerView(older, {}, en).lead.word).toBe(true);
    expect(chargerView(older, {}, en).lead.label).toContain('1 December');
  });

  it('maps a fault to its own words, and any other to general ones', () => {
    const titles = new Set(
      [
        'residual_current_detected',
        'welded_contacts_test_error',
        'cp_input_test_error',
        'undervoltage_detected',
        'overvoltage_detected',
        'overheating_detected',
        'fault',
      ].map((state) => {
        const v = chargerView(read({ story: 'problem', state }), around, en);
        expect(v.problem?.steps).toHaveLength(3);
        expect(v.note?.tone).toBe('bad');
        expect(v.choice.held).toBe(true);
        return v.lead.figure;
      }),
    );
    expect(titles.size).toBe(7);
    const odd = chargerView(read({ story: 'problem', state: 'something_new' }), around, en);
    expect(odd.lead.figure).toBe(w.problem.fault.title);
  });
});

describe('what a home does not have', () => {
  it('leaves out what is null instead of a zero', () => {
    const bare = chargerView(read({ story: 'charging', home: 'none' }), {}, en);
    expect(bare.facts.map((f) => f.key)).not.toContain('cost');
    expect(bare.facts.map((f) => f.key)).not.toContain('sun');
    expect(bare.sources).toEqual([]);
    expect(bare.scene.power?.sources).toBeNull();
    const c = example('charging');
    const priceless = { ...c, charge: c.charge && { ...c.charge, cost: null, from: null } };
    expect(chargerView(priceless, around, en).facts.map((f) => f.key)).not.toEqual(
      expect.arrayContaining(['cost']),
    );
    expect(chargerView({ ...c, watts: null, sources: null }, around, en).lead.figure).toBe('—');
  });

  it('never shows a charge of a car: only the goal, or that it charges', () => {
    expect(chargerView(read({ story: 'charging' }), around, en).scene.cells).toEqual({ show: 'running' });
    expect(chargerView(read({ story: 'ready' }), around, en).scene.cells).toEqual({ show: 'none' });
    const cells = chargerView(example('waiting'), around, en).scene.cells;
    expect(cells).toMatchObject({ show: 'goal', filling: false });
    expect(cells.show === 'goal' && cells.share).toBeCloseTo(6.4 / 24);
  });

  it('counts a month’s charges only when it knows them all', () => {
    const c = read({ story: 'nocar' });
    const month = structuredClone(CHARGER_CALL_EXAMPLES['charger.history'].output) as never;
    const known = chargerView(c, { ...around, month }, en).facts.map((f) => f.key);
    expect(known).toContain('charges');
    const partly = { ...(month as object), chargesFrom: '2026-12-05T10:00:00Z' } as never;
    expect(chargerView(c, { ...around, month: partly }, en).facts.map((f) => f.key)).not.toContain('charges');
    expect(chargerView(c, around, en).facts[0]?.figure).toBe('—');
  });

  it('counts the time of a charge without a pause, and otherwise says when it began', () => {
    const keys = (c: HomeCharger) => chargerView(c, around, en).facts.map((f) => f.key);
    expect(keys(read({ story: 'charging' }))).toContain('time');
    expect(keys(example('charging'))).toContain('started');
  });
});

describe('the choice', () => {
  it('has the modes the home has, in its order', () => {
    const modes = (setup: FakeChargerSetup) =>
      chargerView(read(setup), around, en).choice.modes.map((m) => m.mode);
    expect(modes({ story: 'ready' })).toEqual(['off', 'sun', 'cheapest', 'now']);
    expect(modes({ story: 'ready', home: 'prices' })).toEqual(['off', 'cheapest', 'now']);
    expect(modes({ story: 'ready', home: 'none' })).toEqual(['off', 'now']);
    expect(modes({ story: 'nocar' })).toEqual(['off', 'sun', 'cheapest']);
  });

  it('is plain text when there is only one thing to choose', () => {
    const v = chargerView(read({ story: 'nocar', home: 'none' }), around, en).choice;
    expect(v.modes).toEqual([]);
    expect(v.only?.label).toBe(homeChargerWords('en').modes.off);
    expect(v.blocked).toBeNull();
    expect(chargerView(read({ story: 'ready' }), around, en).choice.only).toBeNull();
  });

  it.each(CHARGER_BLOCKS)('says why there is none: %s', (blocked) => {
    const sentences = LOCALES.map((locale) => {
      const v = chargerView(read({ story: 'waiting', blocked }), around, { ...zone, locale });
      expect(v.choice).toMatchObject({ modes: [], mode: null });
      return v.choice.blocked;
    });
    expect(sentences[0]).toBeTruthy();
    expect(sentences[1]).toBeTruthy();
    expect(sentences[0]).not.toBe(sentences[1]);
  });

  it('gives each reason its own sentence', () => {
    const all = CHARGER_BLOCKS.map(
      (blocked) => chargerView(read({ story: 'waiting', blocked }), around, en).choice.blocked,
    );
    expect(new Set(all).size).toBe(CHARGER_BLOCKS.length);
    const waits = CHARGER_WAITS.map(
      (wait) => chargerView(read({ story: 'ready', wait }), around, en).choice.wait,
    );
    expect(new Set(waits).size).toBe(CHARGER_WAITS.length);
    expect(waits.every(Boolean)).toBe(true);
  });

  it('keeps the plan as advice only where hours have their own price', () => {
    const tabs = (setup: FakeChargerSetup) => chargerView(read(setup), around, en).tabs.map((t) => t.tab);
    expect(tabs({ story: 'ready', blocked: 'no_manager' })).toContain('plan');
    expect(tabs({ story: 'ready', blocked: 'no_manager', home: 'none' })).not.toContain('plan');
    expect(tabs({ story: 'problem' })).not.toContain('plan');
    expect(tabs({ story: 'nocar' })).toEqual(['history', 'plan']);
  });

  it('explains each mode', () => {
    const c = read({ story: 'ready' });
    const all = (['off', 'sun', 'cheapest', 'now'] as const).map((m) => chargerModeSays(c, m, 'en'));
    expect(new Set(all).size).toBe(4);
    expect(chargerModeSays({ ...c, phase: 'no_car' }, 'off', 'en')).not.toBe(all[0]);
  });
});

describe('where the power comes from', () => {
  it('has a row for what the home measures', () => {
    const rows = chargerView(example('charging'), around, en).sources;
    expect(rows.map((r) => [r.key, r.on])).toEqual([
      ['sun', false],
      ['battery', true],
      ['grid', true],
    ]);
    const c = example('charging', { has: { ...example('charging').has, battery: false } });
    expect(chargerView(c, around, en).sources.map((r) => r.key)).toEqual(['sun', 'grid']);
    expect(chargerView(read({ story: 'full' }), around, en).sources).toEqual([]);
  });

  it('draws a stripe per source, as long as its share, and faster with more power', () => {
    const shapes = (watts: number, sources: { sun: number; battery: number; grid: number } | null) =>
      chargerSceneShapes({
        car: 'here',
        cells: { show: 'running' },
        lamp: { show: 'bolt' },
        power: { watts, sources },
        faded: false,
      }).filter((s) => s.move?.kind === 'flow');
    const two = shapes(9000, { sun: 3000, battery: 0, grid: 6000 });
    expect(two.map((s) => s.stroke?.paint)).toEqual(['chart2', 'chart1']);
    const [sun, grid] = two.map((s) => s.stroke?.dash?.[0] ?? 0);
    expect((grid ?? 0) / (sun ?? 1)).toBeCloseTo(2, 0);
    expect(shapes(9000, null).map((s) => s.stroke?.paint)).toEqual(['carCell']);
    const seconds = (watts: number) => {
      const move = shapes(watts, null)[0]?.move;
      return move?.kind === 'flow' ? move.seconds : 0;
    };
    expect(seconds(11_000)).toBeLessThan(seconds(5_000));
  });

  it('moves only the wires in use', () => {
    const wires = chargerWires([
      { paint: 'chart2', watts: 0 },
      { paint: 'chart1', watts: 6000 },
    ]);
    expect(wires.filter((w) => w.move).map((w) => w.stroke?.paint)).toEqual(['chart1']);
  });
});

describe('the plan', () => {
  const o = { ...en, advice: false };
  const goal = { kWh: 24, readyBy: '07:00' };
  const plan = CHARGER_EXAMPLES.waiting.plan as unknown as NonNullable<HomeCharger['plan']>;

  it('says the hours and the cost, and what starting now adds', () => {
    const v = chargerPlanWords(goal, plan, o);
    expect(v.day).toBe(homeChargerWords('en').plan.tomorrow);
    expect(v.sum?.tone).toBe('ok');
    expect(v.sum?.text).toContain('02:00–04:00');
    expect(v.sum?.text).toContain('€3.17');
    expect(v.sum?.text).toContain('€2.11');
  });

  it('claims no cost on the market price', () => {
    const market = { ...plan, basis: 'market' as const, cost: null, nowCost: null };
    const text = chargerPlanWords(goal, market, o).sum?.text ?? '';
    expect(text).toContain('02:00–04:00');
    expect(text).not.toContain('€');
  });

  it('says it when the time is too short, and when prices are still missing', () => {
    const w = homeChargerWords('en').plan;
    const priceless = { ...plan, fits: false, cost: null, nowCost: null };
    const hours = [{ start: '2026-12-10T18:30:00Z', end: '2026-12-10T19:30:00Z' }];
    const soon = { ...priceless, readyBy: '2026-12-10T19:30:00Z', hours };
    const short = chargerPlanWords({ kWh: 24, readyBy: '20:00' }, soon, o).sum;
    expect(short).toMatchObject({ tone: 'warn' });
    expect(short?.text).toContain(w.tooSoonStarts);
    // An hour at 10.5 kW on top of the 6.4 kWh that is in already.
    expect(short?.text).toContain('16');
    const missing = chargerPlanWords(goal, priceless, o).sum;
    expect(missing).toMatchObject({ tone: 'warn' });
    expect(missing?.text).not.toContain(w.tooSoonStarts);
  });

  it('never promises that Home starts it when it is only advice', () => {
    const v = chargerPlanWords(goal, plan, { ...o, advice: true });
    expect(v.sum?.text).toContain('02:00–04:00');
    expect(v.sum?.text).not.toBe(chargerPlanWords(goal, plan, o).sum?.text);
    const w = homeChargerWords('en').plan;
    const late = { ...plan, fits: false, cost: null, nowCost: null };
    const soon = { ...late, hours: [{ start: '2026-12-10T18:30:00Z', end: '2026-12-10T19:30:00Z' }] };
    expect(chargerPlanWords(goal, soon, { ...o, advice: true }).sum?.text).not.toContain(w.tooSoonStarts);
    // The last hours that still fit aren't the cheapest, so nobody is told to pick them.
    expect(chargerPlanWords(goal, late, { ...o, advice: true }).sum?.text).not.toContain('02:00');
  });

  it('is done when the goal is in the car', () => {
    const w = homeChargerWords('en').plan;
    expect(chargerPlanWords(goal, { ...plan, hours: [] }, o).sum).toEqual({ tone: 'ok', text: w.enough });
    expect(chargerPlanWords(goal, { ...plan, done: 24 }, o).sum).toEqual({ tone: 'ok', text: w.enough });
  });

  it('steps on whole fives and half hours', () => {
    expect([chargerAmountStep(20, 1), chargerAmountStep(24, 1), chargerAmountStep(24, -1)]).toEqual([
      25, 25, 20,
    ]);
    expect([chargerAmountStep(5, -1), chargerAmountStep(200, 1), chargerAmountStep(3, 1)]).toEqual([
      null,
      null,
      5,
    ]);
    expect([
      chargerReadyStep('07:00', 1),
      chargerReadyStep('00:00', -1),
      chargerReadyStep('23:30', 1),
    ]).toEqual(['07:30', '23:30', '00:00']);
    expect([chargerReadyStep('07:10', 1), chargerReadyStep('07:10', -1)]).toEqual(['07:30', '07:00']);
  });
});

describe('the price of the coming hours', () => {
  const HOUR = 3_600_000;
  const from = Date.parse('2026-12-10T18:00:00Z');
  const quarters = (count: number, price: (hour: number) => number): EnergyPriceInterval[] =>
    Array.from({ length: count }, (_, i) => {
      const start = from + (i * HOUR) / 4;
      const value = price(Math.floor(i / 4));
      return {
        start: new Date(start).toISOString(),
        end: new Date(start + HOUR / 4).toISOString(),
        marketPerKwh: value - 0.1,
        importPerKwh: value,
        exportPerKwh: value,
      };
    });
  const plan = CHARGER_EXAMPLES.waiting.plan as unknown as NonNullable<HomeCharger['plan']>;

  it('fills the picked hours and greys what comes after the goal', () => {
    const chart = chargerPriceChart(
      quarters(96, (h) => 0.3 - h / 100),
      'contract',
      plan,
      en,
    );
    expect(chart?.bars).toHaveLength(24);
    const picked = chart?.bars.flatMap((b, i) => (b.picked.length ? [i] : []));
    expect(picked).toEqual([7, 8]);
    expect(chart?.bars.findIndex((b) => b.out)).toBe(12);
    expect(chart?.ready).toMatchObject({ at: 50, label: '07:00' });
    expect(chart?.until).toBeNull();
    expect(chart?.spoken).toContain('02:00–04:00');
  });

  it('fills only the part of an hour that is picked', () => {
    const half = { ...plan, hours: [{ start: '2026-12-11T01:30:00Z', end: '2026-12-11T02:15:00Z' }] };
    const chart = chargerPriceChart(
      quarters(96, () => 0.2),
      'contract',
      half,
      en,
    );
    expect(chart?.bars[7]?.picked).toEqual([[50, 100]]);
    expect(chart?.bars[8]?.picked).toEqual([[0, 25]]);
  });

  it('leaves unknown hours empty, and draws a price under zero below the line', () => {
    const chart = chargerPriceChart(
      quarters(20, (h) => (h === 2 ? -0.1 : 0.2)),
      'contract',
      plan,
      en,
    );
    expect(chart?.bars[5]?.bar).toBeNull();
    expect(chart?.until).toContain('00:00');
    const below = chart?.bars[2]?.bar;
    const above = chart?.bars[1]?.bar;
    expect((below?.bottom ?? 0) + (below?.height ?? 0)).toBeCloseTo(above?.bottom ?? -1, 0);
  });

  it('has no chart without a price for now', () => {
    expect(chargerPriceChart([], 'contract', plan, en)).toBeNull();
    expect(
      chargerPriceAt(
        quarters(4, () => 0.2),
        'market',
        NOW,
      ),
    ).toBeCloseTo(0.1);
  });
});

describe('charts', () => {
  it('has round steps with room above the highest bar', () => {
    for (const hi of [0.31, 1.4, 4.2, 11.04, 38]) {
      const scale = chargerScale(hi);
      expect(scale.max).toBeGreaterThan(hi);
      expect(scale.ticks.length).toBeGreaterThanOrEqual(2);
      expect(scale.ticks.length).toBeLessThanOrEqual(5);
    }
    expect(chargerScale(0).ticks[0]).toBe(0);
  });

  it('draws this charge per step, with a gap where nothing was read', () => {
    const chart = chargerPowerChart(example('waiting'), en);
    expect(chart?.bars[0]?.parts.map((p) => p.paint)).toEqual(['chart2']);
    expect(chart?.bars[2]?.parts).toEqual([]);
    expect(chargerPowerChart(example('readOnly'), en)).toBeNull();
    const plain = chargerPowerChart(read({ story: 'charging', home: 'none' }), en);
    expect(plain?.keys).toEqual([]);
    expect(plain?.bars[0]?.parts.map((p) => p.paint)).toEqual(['ok']);
  });
});

describe('a month', () => {
  const history = structuredClone(CHARGER_CALL_EXAMPLES['charger.history'].output) as never;
  const c = example('waiting');

  it('has its totals, a bar per day and its charges, newest first', () => {
    const v = chargerHistoryView(history, c, '2026-12-10', en);
    expect(v.bars).toHaveLength(31);
    expect(v.tiles.map((t) => t.key)).toEqual(['total', 'cost', 'sun']);
    expect(v.rows).toHaveLength(2);
    expect(v.previous).toBe('2026-11');
    expect(v.next).toBeNull();
    expect(v.note).toBeNull();
  });

  it('goes back to the first month, and says from when single charges are kept', () => {
    const old = {
      ...(history as object),
      month: '2026-10',
      days: Array(31).fill(null),
      charges: [],
    } as never;
    const v = chargerHistoryView(old, c, '2026-12-10', en);
    expect(v.previous).toBeNull();
    expect(v.next).toBe('2026-11');
    expect(v.note).toBeTruthy();
    expect([chargerMonthStep('2026-01', -1), chargerMonthStep('2026-12', 1)]).toEqual(['2025-12', '2027-01']);
  });
});

describe('the made-up charger', () => {
  it('reads its story from one line', () => {
    expect(fakeChargerSetup('charging home=market chargers=2')).toEqual({
      story: 'charging',
      home: 'market',
      chargers: 2,
    });
  });

  it('takes a choice, and refuses Cheapest without a goal', () => {
    const energy = createFakeHomeEnergy({ now: () => NOW, prices: 'contract' });
    const fake = createFakeCharger({ now: () => NOW, setup: { story: 'ready' }, prices: energy.quarters });
    const device = 'car-charger';
    expect(fake.answer('charger.set', { device, mode: 'cheapest' })).toMatchObject({ ok: false });
    expect(
      fake.answer('charger.set', { device, mode: 'cheapest', goal: { kWh: 20, readyBy: '07:00' } }),
    ).toMatchObject({
      ok: true,
      output: { charger: { control: { mode: 'cheapest' }, plan: { fits: true } } },
    });
    expect(fake.answer('energy', {})).toBeNull();
  });
});
