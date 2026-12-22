// @vitest-environment jsdom
/**
 * Whombat Home on each screen against the made-up household: what Home, Routines, Energy, Activity, Settings and a
 * shared screen show for each story, and what reading, losing access and a shared choice send. The words come from the
 * catalog, so these check facts (names, values, times, which actions are offered, what was sent), not sentences.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import {
  type EnergyDiagnostics,
  HOME_NATIVE_CONTROL_MINOR,
  HOME_TARGETS_MINOR,
  type LogicalTarget,
  type PlansPage,
  type RuleDecisions,
  type SharedTargetsPage,
} from '@whombat/home-api/v2';
import { TARGET_CALL_EXAMPLES, TARGET_FIXTURES } from '@whombat/home-api/v2/examples';
import { createElement, type ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import { homeAppApi } from './api';
import { homeBigHomeWords } from './bigHome';
import {
  createFakeHomeApp,
  FAKE_IMPACT_DEVICE,
  type FakeHomePerson,
  type FakeHouseholdScenario,
} from './fake';
import {
  type HouseholdInput,
  homeHouseholdWords,
  householdActivityView,
  householdEditing,
  householdEnergyView,
  householdEvidenceText,
  householdHomeView,
  householdPreferencePreview,
  householdPrice,
  householdRoutinesView,
  householdSpoken,
  readHouseTargets,
} from './household';
import {
  type HouseholdHere,
  useEnergyDiagnostics,
  useHomePlans,
  useHouseTargets,
  useRuleDecisions,
  useSharedChoice,
  useSharedTargets,
} from './householdReact';
import {
  householdDiagnosticsView,
  householdImpactView,
  householdSettingsView,
  readSharedTargets,
  sharedScreenView,
} from './householdSetup';
import { applyHomeLiveMessage } from './live';
import { homeAppQueryKey, makeHomeBoxQueryClient } from './react';
import { roomPilotMemory } from './roomPilotMemory';

const NOW = Date.parse('2026-12-12T21:01:30Z');
const O = { locale: 'en', timeZone: 'Europe/Amsterdam', now: new Date(NOW) } as const;
const NL = { ...O, locale: 'nl' } as const;
const w = homeHouseholdWords('en');
const ROOMS = new Map([['living-room', 'Living room']]);

function must<T>(value: T | null | undefined, what = 'value'): T {
  if (value === null || value === undefined) throw new Error(`no ${what}`);
  return value;
}

function setup(scenario: FakeHouseholdScenario, as: FakeHomePerson = 'member', minor = HOME_TARGETS_MINOR) {
  const fake = createFakeHomeApp({ as, household: scenario, now: () => new Date(NOW) });
  const api = homeAppApi(() => fake.connection.session());
  const calls: { call: string; input: unknown }[] = [];
  const denied = new Set<string>();
  /**
   * What happens to a call's next use: the network loses it before Home gets it, loses Home's answer, Home answers this
   * instead, or Home's own answer arrives changed.
   */
  const once = new Map<
    string,
    'lose_before' | 'lose_after' | { answer: unknown } | { edit: (answer: unknown) => unknown }
  >();
  const lost = () => new HomeBoxV2Error({ code: 'unreachable', since: new Date(NOW).toISOString() });
  const app = {
    call: ((call: string, input: unknown) => {
      calls.push({ call, input });
      if (denied.has(call))
        return Promise.reject(new HomeBoxV2Error({ code: 'not_allowed', need: 'member' }));
      const trick = once.get(call);
      once.delete(call);
      if (trick === 'lose_before') return Promise.reject(lost());
      if (trick === 'lose_after')
        return api.call(call as never, input as never).then(() => {
          throw lost();
        });
      if (trick && 'edit' in trick) return api.call(call as never, input as never).then(trick.edit);
      if (trick) return Promise.resolve(trick.answer);
      return api.call(call as never, input as never);
    }) as typeof api.call,
  };
  const here: HouseholdHere = { app, connection: fake.connection, minor };
  const qc = makeHomeBoxQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: qc }, children);
  return { fake, here, qc, wrapper, calls, denied, once };
}

/** The household's reads for one story, as the views get them. */
async function read(scenario: FakeHouseholdScenario, as: FakeHomePerson = 'member') {
  const h = setup(scenario, as);
  const hook = renderHook(
    () => ({
      house: useHouseTargets(h.here),
      plans: useHomePlans(h.here),
      decisions: useRuleDecisions(h.here),
    }),
    { wrapper: h.wrapper },
  );
  await waitFor(() => {
    expect(hook.result.current.house.data).toBeDefined();
    expect(hook.result.current.plans.data).toBeDefined();
    expect(hook.result.current.decisions.data).toBeDefined();
  });
  const input: HouseholdInput = {
    minor: HOME_TARGETS_MINOR,
    house: must(hook.result.current.house.data),
    plans: must(hook.result.current.plans.data),
    decisions: must(hook.result.current.decisions.data),
    rooms: ROOMS,
    rules: new Map([
      ['hr_energymanageraaa', 'Energy manager'],
      ['hr_hallmotionaaaaaa', 'Hall light on movement'],
    ]),
    devices: new Map([['bridge', 'Living room bridge']]),
    localNow: Date.now(),
    o: O,
  };
  return { ...h, hook, input };
}

describe('which Home boxes get the household views', () => {
  it('only a Home box at 2.13 or later; older boxes keep their pages', () => {
    expect(householdSpoken(13)).toBe(true);
    expect(householdSpoken(14)).toBe(true);
    expect(householdSpoken(12)).toBe(false);
    expect(householdSpoken(null)).toBe(false);
  });

  it('reads nothing of the household from an older box', async () => {
    const h = setup('ready', 'member', 12);
    const hook = renderHook(() => ({ house: useHouseTargets(h.here), plans: useHomePlans(h.here) }), {
      wrapper: h.wrapper,
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(hook.result.current.house.fetchStatus).toBe('idle');
    expect(h.calls).toEqual([]);
  });
});

describe('Home', () => {
  it('leads with the car’s out-of-reach goal and its next action, then the house and Home’s own next steps', async () => {
    const { input } = await read('ready');
    const home = householdHomeView(input);
    const first = must(home.attention[0], 'attention');
    expect(first.title).toContain(w.goal.chargeShort);
    expect(first.detail).toContain(w.problem.protection);
    expect(first.action?.to).toEqual({ kind: 'place', place: 'energy' });
    // The charging plan also keeps the power limit; a limit is kept by not acting, so it is never out of reach.
    expect(home.attention.some((n) => n.id === 'goal:power-limit')).toBe(false);
    const living = must(
      home.around.find((r) => r.id === 'room:living-room'),
      'living room',
    );
    expect(living.to).toEqual({ kind: 'room', room: 'living-room' });
    const climate = must(
      home.around.find((r) => r.glyph === 'thermometer'),
      'climate',
    );
    expect(climate.title).toContain('21.1 °C');
    expect(climate.detail).toContain('20–22 °C');
    expect(climate.tone).toBe('sage');
    // The climate plan's next setpoint is Home's; the proposal to go warmer is never a next step.
    expect(home.upNext.some((r) => r.title.includes('21 °C'))).toBe(true);
    expect(home.upNext.some((r) => r.title.includes('23 °C'))).toBe(false);
    expect(home.pause).toBeNull();
  });

  it('says nothing needs attention when every goal is in reach and every reading is fresh', async () => {
    const { input } = await read('calm');
    expect(householdHomeView(input).attention).toEqual([]);
  });

  it('turns an old reading into unknown, never a value or a comfort verdict', async () => {
    const { input } = await read('stale');
    const home = householdHomeView(input);
    const climate = must(home.around.find((r) => r.glyph === 'thermometer'));
    expect(climate.title).not.toContain('21.1');
    expect(climate.detail).toBe(w.comfort.unknown);
    expect(home.attention.some((n) => n.title.includes('Living room thermostat'))).toBe(true);
  });

  it('uses Home’s clock and Dutch words and numbers', async () => {
    const { input } = await read('ready');
    const home = householdHomeView({ ...input, o: NL });
    const climate = must(home.around.find((r) => r.glyph === 'thermometer'));
    expect(climate.title).toContain('21,1 °C');
    expect(home.stamp).toMatch(/22:0\d/);
  });

  it('shows an empty house as empty', async () => {
    const { input } = await read('empty');
    const home = householdHomeView(input);
    expect(home.attention).toEqual([]);
    expect(home.around).toEqual([]);
    expect(home.upNext).toEqual([]);
  });
});

describe('Routines', () => {
  it('lists the household goals before Home’s plans, and offers no save on Home API 2.13', async () => {
    const { input } = await read('ready');
    const routines = householdRoutinesView(input);
    expect(routines.goals.map((g) => g.id)).toEqual([
      'goal:comfort-living',
      'goal:charge-car',
      'goal:power-limit',
    ]);
    expect(routines.goals[0]?.title).toContain('20–22 °C');
    expect(routines.goals[2]?.detail).toContain('5');
    expect(routines.plans.find((p) => p.id === 'plan:charging-01')?.tone).toBe('amber');
    expect(routines.editing.save).toBe(false);
    expect(householdEditing(99).save).toBe(false);
  });

  it('previews a preference outside the goal with the conflict, and never saves it', async () => {
    const { input } = await read('ready');
    const warm = householdPreferencePreview(input, 'living-room', 23);
    expect(warm.conflict).toContain('20–22 °C');
    expect(warm.unsaved).toBe(w.routines.unsaved);
    expect(warm.note).toBe(w.routines.cantSave);
    expect(householdPreferencePreview(input, 'living-room', 21).conflict).toBeNull();
  });
});

describe('Energy', () => {
  it('explains why the charging goal is out of reach in Home’s own terms', async () => {
    const { input } = await read('ready');
    const energy = householdEnergyView(input);
    expect(energy.charging.state).toBe('blocked');
    expect(energy.charging.headline).toContain('80%');
    expect(energy.charging.reasons).toEqual([w.problem.protection]);
    expect(energy.charging.facts.some((f) => f.detail.includes('7 A'))).toBe(true);
    expect(energy.headroom.detail).toContain('5');
  });

  it('keeps a missing price, battery and charging reading unknown', async () => {
    const { input } = await read('stale');
    const energy = householdEnergyView(input);
    expect(energy.charging.facts[0]?.detail).toBe(w.comfort.unknown);
    expect(energy.reserve.title).toBe(w.energy.reserveUnknown);
    expect(energy.cost.headline).toBe(w.energy.costUnknown);
  });

  it('shows the person’s own tariff and the battery only as Home reported them', async () => {
    const { input } = await read('calm');
    const energy = householdEnergyView({
      ...input,
      battery: { percent: 64 },
      tariff: { currency: 'EUR', importPerKwh: 0.31, exportPerKwh: 0.07, gasPerM3: 1.35, low: null },
    });
    expect(energy.reserve.title).toContain('64');
    expect(energy.cost.headline).toContain('0.31');
    expect(householdPrice(null, O).headline).toBe(w.energy.costUnknown);
  });

  describe('comfort at home', () => {
    /** The story's thermostat in other rooms: what each is set to (null: it hasn't said), and in which room. */
    async function withThermostats(rooms: { room: string; setTo: number | null; old?: boolean }[]) {
      const { input } = await read('ready');
      const page = must(input.house?.pages[0]);
      const kept = page.page.targets.filter((t) => t.kind !== 'climate');
      const one = must(page.page.targets.find((t) => t.kind === 'climate'));
      const at = Date.parse(page.page.at);
      const targets = rooms.map(({ room, setTo, old }, i): typeof one => ({
        ...one,
        target: `ht_climate${String.fromCharCode(97 + i)}aaaaaaaa`,
        room,
        device: `thermostat-${i}`,
        channels: { setpoint: `thermostat-${i}.set` },
        state:
          setTo === null
            ? { basis: 'unknown', why: 'missing' }
            : {
                basis: 'measured',
                reading: { kind: 'number', value: setTo, unit: '°C' },
                source: `thermostat-${i}.set`,
                freshness: {
                  state: old ? 'stale' : 'fresh',
                  at: new Date(at - 60_000).toISOString(),
                  validUntil: new Date(at + (old ? -1_000 : 600_000)).toISOString(),
                },
              },
      }));
      return {
        ...input,
        rooms: new Map([...ROOMS, ['study', 'Study'], ['hall', 'Hall'], ['attic', 'Attic']]),
        house: { pages: [{ ...page, page: { ...page.page, targets: [...kept, ...targets] } }] },
      };
    }
    const b = homeBigHomeWords('en').comfort;

    it('gives a row to a set temperature Home knows, and counts the rest in one line', async () => {
      const input = await withThermostats([
        { room: 'study', setTo: 19.5 },
        { room: 'hall', setTo: null },
        { room: 'attic', setTo: null },
      ]);
      const energy = householdEnergyView(input);
      expect(energy.comfort).toHaveLength(1);
      // What it is set to is no measurement of the room.
      expect(energy.comfort[0]?.title).toBe('Study · set to 19.5 °C');
      expect(energy.comfortRest).toBe(b.unsaid(2));
      expect(energy.comfort.map((r) => r.detail)).not.toContain(w.comfort.unknown);
      // Home has the same row, and none for the two that say nothing.
      const around = householdHomeView(input).around.filter((r) => r.glyph === 'thermometer');
      expect(around.map((r) => r.title)).toEqual(['Study · set to 19.5 °C']);
    });

    it('is that line alone when no room has anything to say', async () => {
      const energy = householdEnergyView(await withThermostats([{ room: 'hall', setTo: null }]));
      expect(energy.comfort).toEqual([]);
      expect(energy.comfortRest).toBe(b.unsaid(1));
      // One that said it once, too long ago to go by, did say something.
      const old = householdEnergyView(await withThermostats([{ room: 'hall', setTo: 20, old: true }]));
      expect(old.comfort).toEqual([]);
      expect(old.comfortRest).toBe(b.unsaidLately(1));
    });

    it('keeps a room with a comfort goal, saying its goal and that only the set temperature is unknown', async () => {
      const energy = householdEnergyView(await withThermostats([{ room: 'living-room', setTo: null }]));
      expect(energy.comfort[0]?.title).toBe('Living room');
      expect(energy.comfort[0]?.detail).toContain('20–22 °C');
      expect(energy.comfort[0]?.detail).not.toContain(w.comfort.unknown);
      expect(energy.comfortRest).toBeNull();
    });

    it('still says a measurement is out of date where it was one', async () => {
      const { input } = await read('stale');
      const energy = householdEnergyView(input);
      expect(energy.comfort.map((r) => r.detail)).toEqual([w.comfort.unknown]);
      expect(energy.comfortRest).toBeNull();
    });
  });

  it('says the price is being asked for while Home connects, not that it isn’t set', () => {
    expect(householdPrice(undefined, O, true).detail).toBe(w.energy.costAsking);
    // A tariff Home said it doesn't have stays not set, also while asking again.
    expect(householdPrice(null, O, true).detail).toBe(w.energy.costMissing);
    expect(householdPrice(undefined, O).detail).toBe(w.energy.costMissing);
  });
});

describe('Activity', () => {
  it('keeps the heating decision’s actual comparison, offset and failed alternative', async () => {
    const { input } = await read('ready');
    const activity = householdActivityView(input);
    const heating = must(activity.reasons.find((r) => r.title === 'Energy manager'));
    expect(heating.evidence).toContain('21.1 °C');
    expect(heating.evidence).toContain('21.2 °C');
    expect(heating.evidence).toContain('0.2 °C');
    expect(heating.evidence).toContain('18 °C');
    expect(heating.evidence).toContain(w.activity.neither);
    expect(heating.evidence).toContain(w.activity.sentNothing);
    const hall = must(activity.reasons.find((r) => r.title === 'Hall light on movement'));
    expect(hall.replies).toEqual([expect.stringContaining('Living room bridge')]);
    expect(hall.replies[0]).toContain(w.shared.off);
  });

  it('says a private reason is private and shows none of its replies', async () => {
    const { input } = await read('private');
    const activity = householdActivityView(input);
    for (const r of activity.reasons) {
      expect(r.evidence).toBe(w.activity.private);
      expect(r.replies).toEqual([]);
    }
  });

  it('says a missing reason is missing and a clipped one is partial, never rebuilt', async () => {
    const missing = householdActivityView((await read('missing')).input);
    expect(missing.reasons.find((r) => r.title === 'Energy manager')?.evidence).toBe(w.activity.missing);
    const clipped = householdActivityView((await read('clipped')).input);
    expect(clipped.reasons.find((r) => r.title === 'Energy manager')?.notes).toContain(w.activity.clipped);
    expect(clipped.reasons.find((r) => r.title === 'Hall light on movement')?.notes).toContain(
      w.activity.repliesClipped,
    );
  });

  it('reads the shared example’s evidence the same way', () => {
    const decision = TARGET_CALL_EXAMPLES['rules.decisions'].output.decisions[0];
    const text = householdEvidenceText(decision.evidence as never, decision.replies, decision.at, {
      o: O,
      localNow: NOW,
    });
    expect(text.evidence).toContain('21.2 °C (21 °C + 0.2 °C)');
    const priv = TARGET_FIXTURES.privateDecision;
    expect(
      householdEvidenceText(priv.evidence as never, priv.replies, priv.at, { o: O, localNow: NOW }).evidence,
    ).toBe(w.activity.private);
  });

  it('lists each light’s latest choice with the reply apart from it', async () => {
    const { input } = await read('ready');
    const events = householdActivityView(input).events;
    expect(events.length).toBeGreaterThan(0);
    for (const e of events) expect(e.lines).toHaveLength(2);
    // A change seen at the wall is confirmed at once: no “after 0 seconds”.
    const lines = events.flatMap((e) => e.lines);
    expect(lines).toContain(w.activity.feedback.confirmedNow);
    expect(lines.some((l) => /\b0 seconds/.test(l))).toBe(false);
    expect(householdHomeView(input).lastReply?.detail).not.toMatch(/\b0 seconds/);
  });

  describe('when an answer came', () => {
    // 22:01:30 on Saturday 12 December in Amsterdam.
    const at = (iso: string) => Date.parse(iso);
    /** One light asked to go off at `asked`, answered at `answered`; it reads `now` at Home's time now. */
    async function answered(asked: string, answeredAt: string, now = false, clock?: 'untrusted') {
      const { input } = await read('calm');
      const page = must(input.house?.pages[0]);
      const light = must(page.page.targets.find((t) => t.kind === 'light' && t.channels.power));
      const channel = must(light.channels.power);
      const homeNow = Date.parse(page.page.at);
      const target: typeof light = {
        ...light,
        name: 'Porch light',
        hold: null,
        state: {
          basis: 'measured',
          reading: { kind: 'on', on: now },
          source: channel,
          freshness: {
            state: 'fresh',
            at: new Date(homeNow - 1_000).toISOString(),
            validUntil: new Date(homeNow + 600_000).toISOString(),
          },
        },
        decision: {
          request: 'req-porch-01',
          at: new Date(at(asked)).toISOString(),
          requested: { action: 'power', value: false },
          reason: 'manual',
          result: {
            kind: 'chosen',
            chosen: { action: 'power', value: false },
            channel,
            feedback: {
              status: 'confirmed',
              at: new Date(at(answeredAt)).toISOString(),
              reading: { kind: 'on', on: false },
            },
          },
        },
      };
      const next = {
        ...input,
        house: {
          pages: [{ ...page, page: { ...page.page, targets: [target], ...(clock ? { clock } : {}) } }],
        },
      };
      return {
        line: must(householdActivityView(next).events[0]).lines[1] ?? '',
        reply: householdHomeView(next).lastReply?.detail ?? '',
      };
    }

    it('counts seconds within two minutes, also past midnight', async () => {
      const { line } = await answered('2026-12-12T20:00:00Z', '2026-12-12T20:00:25Z');
      expect(line).toContain('25');
      const night = await answered('2026-12-11T22:59:50Z', '2026-12-11T23:00:15Z');
      expect(night.line).toContain('25');
      expect(night.line).not.toMatch(/\d\d:\d\d/);
    });

    it('says the time a little later the same day', async () => {
      const { line } = await answered('2026-12-12T14:40:00Z', '2026-12-12T14:45:00Z');
      expect(line).toContain('15:45');
      expect(line).not.toMatch(/Dec/);
    });

    it('says what happened, with the day, when the answer came ten minutes or more later or on another day', async () => {
      for (const [asked, came, day] of [
        ['2026-12-12T14:00:00Z', '2026-12-12T14:45:00Z', '12'],
        ['2026-12-10T14:00:00Z', '2026-12-12T14:45:00Z', '12'],
        ['2026-12-10T22:57:00Z', '2026-12-10T23:01:00Z', '11'],
      ] as const) {
        const { line, reply } = await answered(asked, came);
        for (const text of [line, reply]) {
          expect(text).toContain('No answer');
          expect(text).toContain('off since');
          expect(text).toContain('Dec');
          expect(text).toContain(day);
          expect(text).not.toContain('onfirmed');
        }
      }
    });

    it('claims no “since” once the light reads otherwise', async () => {
      const { line } = await answered('2026-12-10T14:00:00Z', '2026-12-12T14:45:00Z', true);
      expect(line).toContain('No answer');
      expect(line).not.toContain('since');
      expect(line).toContain('15:45');
    });

    it('gives no time of day while Home’s clock isn’t set', async () => {
      const { line } = await answered('2026-12-10T14:00:00Z', '2026-12-12T14:45:00Z', false, 'untrusted');
      expect(line).toBe(w.activity.feedback.confirmedNow);
    });
  });
});

describe('Settings', () => {
  it('shows setup, impact and diagnostics only to an account Home lets set up or diagnose', async () => {
    const member = await read('ready', 'member');
    const perms = (h: typeof member) => must(h.input.house?.pages[0]?.page.permissions);
    expect(
      householdSettingsView({ permissions: perms(member), sharing: true, active: true }).setup,
    ).toBeNull();
    const owner = await read('ready', 'owner');
    expect(householdSettingsView({ permissions: perms(owner), sharing: true, active: true }).setup).toEqual({
      devices: true,
      impact: true,
      diagnostics: true,
    });
    // A cached or paused view sets nothing up and withdraws nothing.
    const cached = householdSettingsView({ permissions: perms(owner), sharing: true, active: false });
    expect(cached.setup).toBeNull();
    expect(cached.share.canStop).toBe(false);
  });

  it('withdraws presence sharing on Home and the next read says it is off', async () => {
    const h = setup('ready');
    await h.here.app?.call('presence.share.set', { sharing: true });
    const out = await h.here.app?.call('presence.share.set', { sharing: false });
    expect(out?.sharing).toBe(false);
    const after = await h.here.app?.call('presence', {});
    expect(after?.sharing).toBe(false);
    expect(householdSettingsView({ permissions: null, sharing: false, active: true }).share.canStop).toBe(
      false,
    );
  });

  it('describes a replacement for review only, with only the reader’s favourites', async () => {
    const h = setup('ready', 'owner');
    const impact = await must(h.here.app).call('devices.impact', { device: FAKE_IMPACT_DEVICE });
    const view = householdImpactView(impact, 'Living room bridge', 'en');
    expect(view.title).toContain('Living room bridge');
    expect(view.note).toBe(w.impact.reviewOnly);
    expect(view.rows.find((r) => r.id === 'shared')?.tone).toBe('amber');
    expect(view.rows.find((r) => r.id === 'favourites')?.detail).toContain('1');
  });

  it('keeps each diagnostic input, phase and price source apart', async () => {
    const h = setup('ready', 'owner');
    const hook = renderHook(() => useEnergyDiagnostics(h.here), { wrapper: h.wrapper });
    await waitFor(() => expect(hook.result.current.data).toBeDefined());
    const view = householdDiagnosticsView(must(hook.result.current.data), O);
    const phases = must(view.rows.find((r) => r.id === 'phases'));
    expect(phases.detail).toContain('L1 · 6 A');
    expect(phases.detail).toContain(`L2 · ${w.diagnostics.health.missing}`);
    expect(phases.detail).toContain(`L3 · ${w.diagnostics.health.stale}`);
    expect(phases.detail).toContain(w.diagnostics.total);
    expect(view.rows.find((r) => r.id === 'controller')?.title).toContain(w.diagnostics.mode.schaduw);
    expect(view.rows.find((r) => r.id === 'tariff')?.detail).toContain('0.23');
  });

  it('a member never gets diagnostics or impact from Home', async () => {
    const h = setup('ready', 'member');
    await expect(must(h.here.app).call('energy.diagnostics', {})).rejects.toBeDefined();
    await expect(
      must(h.here.app).call('devices.impact', { device: FAKE_IMPACT_DEVICE }),
    ).rejects.toBeDefined();
  });
});

describe('losing access', () => {
  it('drops the house, plans, decisions and the room memory as soon as Home refuses a read', async () => {
    const h = await read('ready');
    roomPilotMemory(h.fake.connection).update('living-room', (m) => ({ ...m, focus: 'ht_g4nxa73wsyfkcazv' }));
    h.denied.add('plans');
    await act(async () => {
      await h.hook.result.current.plans.refetch();
    });
    const held = (call: 'targets' | 'plans' | 'rules.decisions') =>
      h.qc
        .getQueryCache()
        .findAll({ queryKey: homeAppQueryKey(call) })
        .map((q) => q.state.data)
        .filter((d) => d !== undefined);
    expect(held('targets')).toEqual([]);
    expect(held('plans')).toEqual([]);
    expect(held('rules.decisions')).toEqual([]);
    expect(roomPilotMemory(h.fake.connection).room('living-room').focus).toBeNull();
  });

  it('a denied story reads nothing private', async () => {
    const h = setup('denied');
    const hook = renderHook(() => useHomePlans(h.here), { wrapper: h.wrapper });
    await waitFor(() => expect(hook.result.current.isError).toBe(true));
    expect(hook.result.current.data).toBeUndefined();
  });
});

describe('a shared screen', () => {
  it('shows neutral labels and no names, reasons or people', async () => {
    const h = setup('ready');
    const hook = renderHook(() => useSharedTargets(h.here, 'homebox:room:living-room'), {
      wrapper: h.wrapper,
    });
    await waitFor(() => expect(hook.result.current.data).toBeDefined());
    // The made-up Home's clock is the design's evening; this screen's own clock is set to it too.
    const { page } = must(hook.result.current.data);
    const view = sharedScreenView({ kind: 'wall', page, receivedAt: NOW, localNow: NOW, o: O });
    expect(view.state).toBe('ready');
    expect(view.tiles.map((t) => t.label)).toEqual(['Light 1', 'Light 2', 'Light 3']);
    const text = JSON.stringify(view);
    for (const name of ['Reading lamp', 'Ceiling light', 'Desk lamp', 'Teo', 'Mara', 'Living room'])
      expect(text).not.toContain(name);
    expect(view.stamp).toContain('22:01');
  });

  it('blocks a held light and offers a reviewed choice for a free one', () => {
    const page: SharedTargetsPage = {
      privacy: 'shared',
      expires: new Date(NOW + 600_000).toISOString(),
      targets: [
        {
          target: 'ht_g4nxa73wsyfkcazv',
          revision: 7,
          kind: 'light',
          power: 'on',
          percent: null,
          basis: 'measured',
          result: 'held',
          end: { kind: 'timer', at: '2026-12-12T21:02:00Z' },
          controls: [],
        },
        {
          target: 'ht_ko4oa5ngrwdz7ovf',
          revision: 2,
          kind: 'light',
          power: 'off',
          percent: null,
          basis: 'measured',
          result: 'confirmed',
          end: null,
          controls: ['power'],
        },
        {
          target: 'ht_blindblindaaaaaa',
          revision: 1,
          kind: 'blind',
          power: 'unknown',
          percent: 60,
          basis: 'measured',
          result: 'confirmed',
          end: null,
          controls: ['position'],
        },
      ],
      next: null,
    };
    const view = sharedScreenView({ kind: 'wall', page, receivedAt: NOW, localNow: NOW, o: O });
    expect(view.tiles[0]?.action).toBeNull();
    expect(view.tiles[0]?.hint).toContain('22:02');
    expect(view.tiles[1]?.action?.intent).toEqual({ action: 'power', value: true });
    expect(view.tiles[2]?.label).toBe('Blind 1');
    expect(view.tiles[2]?.value).toContain('60%');
    expect(view.tiles[2]?.action?.intent).toEqual({ action: 'position', value: 0 });
  });

  it('shows nothing once the projection expired, and nothing to a guest or installer on 2.13', () => {
    const page = TARGET_FIXTURES.shared as unknown as SharedTargetsPage;
    const expired = sharedScreenView({
      kind: 'wall',
      page,
      receivedAt: NOW,
      localNow: Date.parse(page.expires) + 1,
      o: O,
    });
    expect(expired.state).toBe('unavailable');
    expect(expired.tiles).toEqual([]);
    for (const kind of ['guest', 'installer'] as const) {
      const v = sharedScreenView({ kind, page, receivedAt: NOW, localNow: NOW, o: O });
      expect(v.state).toBe('unavailable');
      expect(v.tiles).toEqual([]);
    }
  });

  it('reviews a choice before sending it once, and Check again only reads', async () => {
    const h = setup('calm');
    const ref = 'homebox:room:living-room';
    const hook = renderHook(
      () => ({ shared: useSharedTargets(h.here, ref), choice: useSharedChoice(h.here, ref, 'en') }),
      { wrapper: h.wrapper },
    );
    await waitFor(() => expect(hook.result.current.shared.data).toBeDefined());
    const { page } = must(hook.result.current.shared.data);
    const view = sharedScreenView({ kind: 'wall', page, receivedAt: NOW, localNow: NOW, o: O });
    const free = must(
      view.tiles.find((t) => t.action),
      'a free light',
    );
    const tile = { target: free.target, revision: free.revision, intent: must(free.action).intent };
    await act(async () => {
      const [a, b] = await Promise.all([
        hook.result.current.choice.choose(tile),
        hook.result.current.choice.choose(tile),
      ]);
      expect(a).toEqual(b);
    });
    expect(h.calls.filter((c) => c.call === 'targets.review')).toHaveLength(1);
    expect(h.calls.filter((c) => c.call === 'targets.choose')).toHaveLength(1);
    const before = h.calls.filter((c) => c.call === 'targets.choose').length;
    await act(async () => {
      await hook.result.current.choice.check();
    });
    expect(h.calls.filter((c) => c.call === 'targets.choose')).toHaveLength(before);
  });
});

describe('the house read', () => {
  it('refuses pages whose permissions change or repeat a target', async () => {
    const page = TARGET_CALL_EXAMPLES.targets.output;
    const two = [
      { ...page, next: 'c2' },
      { ...page, permissions: { ...page.permissions, configure: true } },
    ];
    let i = 0;
    await expect(readHouseTargets(async () => two[i++])).rejects.toThrow();
    let j = 0;
    await expect(readHouseTargets(async () => [{ ...page, next: 'c2' }, page][j++])).rejects.toThrow();
  });

  it('keeps a plan with a proposal out of Up next, from the shared example too', () => {
    const plans = TARGET_CALL_EXAMPLES.plans.output as unknown as PlansPage;
    const house = { pages: [{ page: TARGET_CALL_EXAMPLES.targets.output as never, receivedAt: NOW }] };
    const home = householdHomeView({
      minor: 13,
      house,
      plans,
      decisions: { decisions: [], next: null } as RuleDecisions,
      rooms: ROOMS,
      localNow: NOW,
      o: O,
    });
    expect(home.upNext.some((r) => r.id.startsWith('proposal'))).toBe(false);
  });
});

describe('a shared view over several pages', () => {
  it('reads every page as one, running out when the first page does, and refuses a repeated target', async () => {
    const h = setup('calm');
    const one = (await must(h.here.app).call('targets.shared', {
      ref: 'homebox:room:living-room',
    })) as SharedTargetsPage;
    expect(one.targets.length).toBeGreaterThan(1);
    const [head, ...rest] = one.targets;
    const later = new Date(Date.parse(one.expires) + 60_000).toISOString();
    const pages: Record<string, SharedTargetsPage> = {
      first: { ...one, targets: [must(head)], next: 'c2' },
      c2: { ...one, expires: later, targets: rest, next: null },
    };
    const asked: (string | undefined)[] = [];
    const all = await readSharedTargets(async (after) => {
      asked.push(after);
      return pages[after ?? 'first'];
    });
    expect(asked).toEqual([undefined, 'c2']);
    expect(all.targets.map((t) => t.target)).toEqual(one.targets.map((t) => t.target));
    expect(all.expires).toBe(one.expires);
    expect(all.next).toBeNull();
    await expect(
      readSharedTargets(async (after) => (after ? { ...one, next: null } : { ...one, next: 'again' })),
    ).rejects.toThrow(/repeated target/);
  });
});

describe('a tap on the wall that didn’t go through', () => {
  const ref = 'homebox:room:living-room';

  async function wall(minor = HOME_TARGETS_MINOR) {
    const h = setup('calm', 'member', minor);
    const hook = renderHook(
      () => ({ shared: useSharedTargets(h.here, ref), choice: useSharedChoice(h.here, ref, 'en') }),
      { wrapper: h.wrapper },
    );
    await waitFor(() => expect(hook.result.current.shared.data).toBeDefined());
    const { page } = must(hook.result.current.shared.data);
    const view = sharedScreenView({ kind: 'wall', page, receivedAt: NOW, localNow: NOW, o: O });
    const free = must(
      view.tiles.find((t) => t.action),
      'a free light',
    );
    const tile = { target: free.target, revision: free.revision, intent: must(free.action).intent };
    const tap = async () => {
      let out: Awaited<ReturnType<typeof hook.result.current.choice.choose>> | undefined;
      await act(async () => {
        out = await hook.result.current.choice.choose(tile);
      });
      return must(out, 'an outcome');
    };
    const count = (call: string) => h.calls.filter((c) => c.call === call).length;
    const chooses = () =>
      h.calls
        .filter((c) => c.call === 'targets.choose')
        .map((c) => c.input as { review: string; request: string });
    return { h, tap, count, chooses };
  }

  it('starts afresh after nothing was sent, and a choice Home took is never sent again at that revision', async () => {
    const { h, tap, count } = await wall();
    h.once.set('targets.review', 'lose_before');
    expect(await tap()).toEqual({ ok: false, notice: w.shared.notSent });
    expect([count('targets.review'), count('targets.choose')]).toEqual([1, 0]);
    // The light still has the same revision: the next tap asks Home again.
    expect(await tap()).toEqual({ ok: true, announce: w.shared.waiting });
    expect([count('targets.review'), count('targets.choose')]).toEqual([2, 1]);
    // Home took it: tapping the same tile again sends nothing more.
    expect(await tap()).toEqual({ ok: true, announce: w.shared.waiting });
    expect([count('targets.review'), count('targets.choose')]).toEqual([2, 1]);
  });

  it('starts afresh after Home refused the choice', async () => {
    const { h, tap, count } = await wall();
    h.once.set('targets.choose', { answer: { status: 'refused', problem: 'waiting' } });
    expect(await tap()).toEqual({ ok: false, notice: w.shared.refused });
    expect(await tap()).toEqual({ ok: true, announce: w.shared.waiting });
    expect([count('targets.review'), count('targets.choose')]).toEqual([2, 2]);
  });

  it('after a lost answer, asks Home again with the same request, whether or not Home had it', async () => {
    for (const how of ['lose_before', 'lose_after'] as const) {
      const { h, tap, count, chooses } = await wall();
      h.once.set('targets.choose', how);
      expect(await tap()).toEqual({ ok: false, notice: w.shared.noReply });
      // Nothing goes again by itself.
      expect(count('targets.choose')).toBe(1);
      expect(await tap()).toEqual({ ok: true, announce: w.shared.waiting });
      // No new review: the same request, which Home answers with its first outcome if it had it.
      expect([count('targets.review'), count('targets.choose')]).toEqual([1, 2]);
      const [first, again] = chooses();
      expect(again).toEqual(first);
    }
  });

  it('reviews afresh when the lost choice’s review ran out before Home took it', async () => {
    const { h, tap, count, chooses } = await wall();
    h.once.set('targets.choose', 'lose_before');
    expect(await tap()).toEqual({ ok: false, notice: w.shared.noReply });
    h.once.set('targets.choose', { answer: { status: 'refused', problem: 'expired' } });
    expect(await tap()).toEqual({ ok: true, announce: w.shared.waiting });
    expect([count('targets.review'), count('targets.choose')]).toEqual([2, 3]);
    const [first, again, fresh] = chooses();
    expect(again).toEqual(first);
    expect(fresh?.request).not.toBe(first?.request);
  });

  it('never confirms replacing someone’s choice from 2.46: such a review sends nothing, the next tap asks afresh', async () => {
    const { h, tap, count, chooses } = await wall(HOME_NATIVE_CONTROL_MINOR);
    // Another resident chose this target between the screen read and the review.
    h.once.set('targets.review', { edit: (review) => ({ ...(review as object), confirm: true }) });
    expect(await tap()).toEqual({ ok: false, notice: w.shared.someoneChose });
    expect([count('targets.review'), count('targets.choose')]).toEqual([1, 0]);
    // Nothing is pending or kept: once nobody's choice is in the way, the same tile goes as before.
    expect(await tap()).toEqual({ ok: true, announce: w.shared.waiting });
    expect([count('targets.review'), count('targets.choose')]).toEqual([2, 1]);
    expect(chooses()[0]).toMatchObject({ confirmed: true });
  });

  it('never replaces a choice in effect, at any minor', async () => {
    const end = { kind: 'timer', at: new Date(NOW + 600_000).toISOString() };
    for (const minor of [HOME_TARGETS_MINOR, HOME_NATIVE_CONTROL_MINOR]) {
      const { h, tap, count } = await wall(minor);
      h.once.set('targets.review', {
        edit: (review) => ({ ...(review as object), current: end, confirm: false }),
      });
      expect(await tap()).toEqual({ ok: false, notice: w.shared.someoneChose });
      expect(count('targets.choose')).toBe(0);
    }
  });

  it('sends nothing for a review of anything but the tap', async () => {
    type Review = { request: { revision: number; choice: Record<string, unknown> } };
    const edits: ((r: Review) => Review)[] = [
      (r) => ({ ...r, request: { ...r.request, revision: r.request.revision + 1 } }),
      (r) => ({
        ...r,
        request: { ...r.request, choice: { kind: 'set', intent: { action: 'power', value: 'x' } } },
      }),
      (r) => ({ ...r, request: { ...r.request, choice: { ...r.request.choice, seconds: 600 } } }),
    ];
    for (const edit of edits) {
      const { h, tap, count } = await wall();
      h.once.set('targets.review', { edit: (review) => edit(review as Review) });
      expect(await tap()).toEqual({ ok: false, notice: w.shared.notSent });
      expect(count('targets.choose')).toBe(0);
    }
  });

  it('asks nothing for a tile the projection no longer offers at that revision or with that change', async () => {
    const h = setup('calm');
    const hook = renderHook(
      () => ({ shared: useSharedTargets(h.here, ref), choice: useSharedChoice(h.here, ref, 'en') }),
      { wrapper: h.wrapper },
    );
    await waitFor(() => expect(hook.result.current.shared.data).toBeDefined());
    const { page } = must(hook.result.current.shared.data);
    const view = sharedScreenView({ kind: 'wall', page, receivedAt: NOW, localNow: NOW, o: O });
    const free = must(view.tiles.find((t) => t.action));
    const intent = must(free.action).intent;
    const stale = [
      { target: free.target, revision: free.revision - 1, intent },
      {
        target: free.target,
        revision: free.revision,
        intent: { ...intent, value: !intent.value } as typeof intent,
      },
    ];
    for (const tile of stale) {
      let out: unknown;
      await act(async () => {
        out = await hook.result.current.choice.choose(tile);
      });
      expect(out).toEqual({ ok: false, notice: w.shared.notSent });
    }
    expect(h.calls.filter((c) => c.call === 'targets.review' || c.call === 'targets.choose')).toEqual([]);
  });

  it('keeps pending intact and says noReply when Check again fails, and clears pending once Home advances revision', async () => {
    const h = setup('calm');
    const hook = renderHook(
      () => ({ shared: useSharedTargets(h.here, ref), choice: useSharedChoice(h.here, ref, 'en') }),
      { wrapper: h.wrapper },
    );
    await waitFor(() => expect(hook.result.current.shared.data).toBeDefined());
    const { page } = must(hook.result.current.shared.data);
    const view = sharedScreenView({ kind: 'wall', page, receivedAt: NOW, localNow: NOW, o: O });
    const free = must(view.tiles.find((t) => t.action));
    await act(async () => {
      await hook.result.current.choice.choose({
        target: free.target,
        revision: free.revision,
        intent: must(free.action).intent,
      });
    });
    expect(hook.result.current.choice.pending.get(free.target)).toBe(free.revision);

    // A failed Check again must not clear pending or falsely claim updated.
    h.once.set('targets.shared', 'lose_before');
    let checked = '';
    await act(async () => {
      checked = await hook.result.current.choice.check();
    });
    expect(checked).toBe(w.shared.noReply);
    expect(hook.result.current.choice.pending.get(free.target)).toBe(free.revision);

    // When Home delivers a confirmed newer revision, pending for the old revision clears in sharedScreenView.
    const nextPage: SharedTargetsPage = {
      ...page,
      targets: page.targets.map((t) =>
        t.target === free.target
          ? { ...t, revision: free.revision + 1, power: 'off', basis: 'measured', result: 'confirmed' }
          : t,
      ),
    };
    const nextView = sharedScreenView({
      kind: 'wall',
      page: nextPage,
      receivedAt: NOW,
      localNow: NOW,
      o: O,
      pending: hook.result.current.choice.pending,
    });
    const updatedTile = must(nextView.tiles.find((t) => t.target === free.target));
    expect(updatedTile.pending).toBe(false);
    expect(updatedTile.hint).toBe(w.shared.measured);
  });
});

describe('stale readings and conflicting confirmations across clients', () => {
  it('flags expired readings and stale dependencies, switches expired snapshots to As of, and keeps stale plans unknown', async () => {
    const { input } = await read('calm');
    const firstPage = must(input.house?.pages[0]);
    const expiredAt = Date.parse(firstPage.page.at) + 30_000;
    const later = Date.parse(firstPage.page.at) + 60_000;
    const modifiedTargets: LogicalTarget[] = firstPage.page.targets.map((t, i) => {
      if (t.kind === 'climate' && t.state.basis !== 'unknown' && t.state.freshness.state === 'fresh') {
        return {
          ...t,
          state: {
            ...t.state,
            freshness: { ...t.state.freshness, validUntil: new Date(expiredAt).toISOString() },
          },
        };
      }
      if (i === 0) {
        return {
          ...t,
          capabilities: [],
          dependencies: [
            {
              source: 'lux.value',
              freshness: {
                state: 'stale',
                at: new Date(NOW - 3_600_000).toISOString(),
                validUntil: new Date(NOW - 1_800_000).toISOString(),
              },
              required: true,
            },
          ],
        };
      }
      return t;
    });
    const house = {
      pages: [{ page: { ...firstPage.page, targets: modifiedTargets }, receivedAt: firstPage.receivedAt }],
    };
    const stalePlans: PlansPage = {
      ...must(input.plans),
      plans: must(input.plans).plans.map((p) =>
        p.specialist === 'charging'
          ? {
              ...p,
              inputs: [
                {
                  source: 'grid.l1',
                  freshness: {
                    state: 'stale',
                    at: new Date(NOW - 3_600_000).toISOString(),
                    validUntil: new Date(NOW - 600_000).toISOString(),
                  },
                },
              ],
            }
          : p,
      ),
    };
    const localLater = firstPage.receivedAt + (later - Date.parse(firstPage.page.at));
    const home = householdHomeView({ ...input, house, plans: stalePlans, localNow: localLater });
    const climate = must(modifiedTargets.find((t) => t.kind === 'climate'));
    expect(home.attention.some((n) => n.id === `stale:${climate.target}`)).toBe(true);
    expect(home.attention.some((n) => n.id === `stale:${modifiedTargets[0]?.target}`)).toBe(true);
    expect(
      householdEnergyView({ ...input, house, plans: stalePlans, localNow: localLater }).charging.state,
    ).toBe('unknown');
    // Past page expiry: Home stamps As of rather than Live.
    const pastExpiry =
      firstPage.receivedAt + (Date.parse(firstPage.page.expires) - Date.parse(firstPage.page.at)) + 5_000;
    const expiredHome = householdHomeView({ ...input, house, localNow: pastExpiry });
    expect(expiredHome.current).toBe(false);
    expect(expiredHome.stamp).not.toContain('Live');
    // Stale battery freshness keeps reserve unknown.
    const staleBattery = householdEnergyView({
      ...input,
      battery: {
        percent: 64,
        freshness: {
          state: 'stale',
          at: new Date(NOW - 3_600_000).toISOString(),
          validUntil: new Date(NOW - 1_800_000).toISOString(),
        },
      },
    });
    expect(staleBattery.reserve.title).toBe(w.energy.reserveUnknown);
  });

  it('marks stale meter live watts, stale homeLoad and stale controller tariff in English and Dutch', () => {
    const diag: EnergyDiagnostics = {
      meters: [
        {
          role: 'grid',
          origin: 'manual',
          selected: { value: 'smart-meter.power', returnValue: null, state: 'available' },
          billing: { value: 'smart-meter.power', returnValue: null, mode: 'power' },
          live: { values: ['smart-meter.power'], state: 'stale', watts: 1350 },
        },
      ],
      billingTariff: null,
      homeAssistant: 'disconnected',
      homeLoad: { source: 'calculated', values: ['smart-meter.power'], state: 'stale' },
      controller: {
        mode: 'actief',
        grid: {
          source: 'victron',
          values: ['victron.grid'],
          watts: 3300,
          state: 'available',
          fallback: false,
        },
        phases: {
          source: 'selected',
          values: [],
          amps: [5, 5, 5],
          singlePhase: false,
          state: 'available',
          fallback: false,
        },
        tariff: { source: 'spot', fallback: false, perKwh: 0.31, externalState: null, state: 'stale' },
      },
    };
    for (const opts of [O, NL]) {
      const dw = homeHouseholdWords(opts.locale).diagnostics;
      const view = householdDiagnosticsView(diag, opts);
      const meter = must(view.rows.find((r) => r.id === 'meter:grid'));
      const load = must(view.rows.find((r) => r.id === 'home-load'));
      const tariff = must(view.rows.find((r) => r.id === 'tariff'));
      expect(meter.tone).toBe('amber');
      expect(meter.detail).toContain(dw.health.stale);
      expect(load.tone).toBe('amber');
      expect(load.detail).toContain(dw.health.stale);
      expect(tariff.tone).toBe('amber');
      expect(tariff.detail).toContain(dw.health.stale);
    }
  });

  it('rejects future-dated confirmations, fails closed on bad shared timestamps, and invalidates on consent/pause', async () => {
    const { input } = await read('calm');
    const firstPage = must(input.house?.pages[0]);
    const lamp = must(firstPage.page.targets.find((t) => t.kind === 'light'));
    const futureAt = new Date(Date.parse(firstPage.page.at) + 60_000).toISOString();
    const withFuture: LogicalTarget = {
      ...lamp,
      decision: {
        request: 'req-future-1',
        at: firstPage.page.at,
        requested: { action: 'power', value: false },
        reason: 'manual',
        result: {
          kind: 'chosen',
          chosen: { action: 'power', value: false },
          channel: must(lamp.channels.power),
          feedback: { status: 'confirmed', at: futureAt, reading: { kind: 'on', on: false } },
        },
      },
    };
    const house = {
      pages: [{ page: { ...firstPage.page, targets: [withFuture] }, receivedAt: firstPage.receivedAt }],
    };
    expect(householdHomeView({ ...input, house }).lastReply?.tone).not.toBe('sage');
    expect(householdActivityView({ ...input, house }).events[0]?.tone).not.toBe('sage');

    const shared = TARGET_FIXTURES.shared as unknown as SharedTargetsPage;
    expect(
      sharedScreenView({
        kind: 'wall',
        page: { ...shared, expires: 'bad-date' },
        receivedAt: NOW,
        localNow: NOW,
        o: O,
      }).state,
    ).toBe('unavailable');
    expect(
      sharedScreenView({ kind: 'wall', page: shared, receivedAt: NOW, localNow: NOW - 1_000, o: O }).state,
    ).toBe('unavailable');

    const qc = makeHomeBoxQueryClient();
    for (const call of ['targets', 'targets.shared', 'plans', 'rules.decisions'] as const)
      qc.setQueryData(homeAppQueryKey(call), { ok: true });
    applyHomeLiveMessage(qc, { kind: 'changed', what: ['presence'] });
    expect(qc.getQueryState(homeAppQueryKey('rules.decisions'))?.isInvalidated).toBe(true);
    expect(qc.getQueryState(homeAppQueryKey('plans'))?.isInvalidated).toBe(true);

    const qc2 = makeHomeBoxQueryClient();
    for (const call of ['targets', 'targets.shared', 'plans'] as const)
      qc2.setQueryData(homeAppQueryKey(call), { ok: true });
    applyHomeLiveMessage(qc2, {
      kind: 'control',
      paused: true,
      since: new Date(NOW).toISOString(),
      by: 'Mara',
    });
    expect(qc2.getQueryState(homeAppQueryKey('targets'))?.isInvalidated).toBe(true);
    expect(qc2.getQueryState(homeAppQueryKey('targets.shared'))?.isInvalidated).toBe(true);
    expect(qc2.getQueryState(homeAppQueryKey('plans'))?.isInvalidated).toBe(true);
  });
});
