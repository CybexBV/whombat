import type { DevicePage } from '@whombat/home-api';
import type { HomeCallName, RuleDecisions, TargetsPage } from '@whombat/home-api/v2';
import { TARGET_CALL_EXAMPLES } from '@whombat/home-api/v2/examples';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createFakeHomeApp } from './fake';
import {
  homeDeviceDecisions,
  homeDeviceDiagnostics,
  homeDeviceHistory,
  homeEnergySetupLines,
  homeEnergyShares,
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
    expect(homeEnergySetupLines(d, true, 'nl').join('\n')).toContain('€0.23/kWh');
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

  it('adds the tariff to an energy question only with cost', async () => {
    const { session } = createFakeHomeApp({ now: () => new Date('2026-12-10T12:00:00.000Z') });
    const view = await homeSnapshot(session, { period: 'day', day: '2026-12-09' }, 'en');
    expect(view.info).not.toContain('€');
    expect(view.extra).toContain('€0.31/kWh');
    expect(view.extra).toContain('23:00–07:00');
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
