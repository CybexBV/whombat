// @vitest-environment jsdom
/**
 * Whombat Home on each screen against the made-up household: what Home, Routines, Energy, Activity, Settings and a
 * shared screen show for each story, and what reading, losing access and a shared choice send. The words come from the
 * catalog, so these check facts (names, values, times, which actions are offered, what was sent), not sentences.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import {
  HOME_TARGETS_MINOR,
  type PlansPage,
  type RuleDecisions,
  type SharedTargetsPage,
} from '@whombat/home-api/v2';
import { TARGET_CALL_EXAMPLES, TARGET_FIXTURES } from '@whombat/home-api/v2/examples';
import { createElement, type ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import { homeAppApi } from './api';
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
   * What happens to a call's next use: the network loses it before Home gets it, loses Home's answer, or Home answers
   * this instead.
   */
  const once = new Map<string, 'lose_before' | 'lose_after' | { answer: unknown }>();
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

  async function wall() {
    const h = setup('calm');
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

  it('keeps pending state and reports an error when Check again fails on the wall', async () => {
    const h = setup('calm');
    const hook = renderHook(
      () => ({ shared: useSharedTargets(h.here, ref), choice: useSharedChoice(h.here, ref, 'en') }),
      { wrapper: h.wrapper },
    );
    await waitFor(() => expect(hook.result.current.shared.data).toBeDefined());
    const { page } = must(hook.result.current.shared.data);
    const free = must(
      sharedScreenView({ kind: 'wall', page, receivedAt: NOW, localNow: NOW, o: O }).tiles.find(
        (t) => t.action,
      ),
      'free tile',
    );
    await act(async () => {
      const out = await hook.result.current.choice.choose({
        target: free.target,
        revision: free.revision,
        intent: must(free.action).intent,
      });
      expect(out).toEqual({ ok: true, announce: w.shared.waiting });
    });
    expect(hook.result.current.choice.pending.get(free.target)).toBe(free.revision);
    h.once.set('targets.shared', 'lose_before');
    let announced = '';
    await act(async () => {
      announced = await hook.result.current.choice.check();
    });
    expect(announced).toBe(w.state.error);
    expect(hook.result.current.choice.pending.get(free.target)).toBe(free.revision);
  });
});

describe('stale readings and cross-client confirmation consistency', () => {
  it('flags time-aged, future-dated and stale-dependency readings, and swaps Home stamp to As of on expiry', async () => {
    const { input } = await read('calm');
    const page = must(input.house?.pages[0]).page;
    const baseAt = Date.parse(page.at);
    const aged = page.targets.map((t, i) =>
      i === 0 && t.state.basis !== 'unknown'
        ? {
            ...t,
            state: {
              ...t.state,
              freshness: {
                state: 'fresh' as const,
                at: new Date(baseAt - 10_000).toISOString(),
                validUntil: new Date(baseAt + 5_000).toISOString(),
              },
            },
          }
        : i === 1
          ? {
              ...t,
              dependencies: [
                {
                  source: 'bridge.health',
                  freshness: {
                    state: 'fresh' as const,
                    at: new Date(baseAt - 10_000).toISOString(),
                    validUntil: new Date(baseAt + 5_000).toISOString(),
                  },
                  required: true,
                },
              ],
            }
          : t,
    );
    const house = { pages: [{ page: { ...page, targets: aged }, receivedAt: NOW }] };
    // At +10s both target[0]'s own reading and target[1]'s required dependency have aged past validUntil.
    const agedHome = householdHomeView({ ...input, house, localNow: NOW + 10_000 });
    expect(agedHome.attention.some((n) => n.id === `stale:${aged[0]?.target}`)).toBe(true);
    expect(agedHome.attention.some((n) => n.id === `stale:${aged[1]?.target}`)).toBe(true);
    // Past page expiry, stamp switches away from Live to As of.
    const pastExpiry = NOW + (Date.parse(page.expires) - baseAt) + 5_000;
    const expiredHome = householdHomeView({ ...input, house, localNow: pastExpiry });
    expect(expiredHome.stamp).not.toContain('Live');
  });

  it('rejects future-dated confirmations and stale energy plan inputs, and marks stale diagnostics in words', async () => {
    const { input } = await read('calm');
    const page = must(input.house?.pages[0]).page;
    const baseAt = Date.parse(page.at);
    const lamp = must(page.targets.find((t) => t.kind === 'light'));
    const channel = must(lamp.channels.power);
    const futureConfirmed = {
      ...lamp,
      decision: {
        request: 'req-future-01',
        at: new Date(baseAt - 5_000).toISOString(),
        requested: { action: 'power' as const, value: false },
        reason: 'manual' as const,
        result: {
          kind: 'chosen' as const,
          chosen: { action: 'power' as const, value: false },
          channel,
          feedback: {
            status: 'confirmed' as const,
            at: new Date(baseAt + 60_000).toISOString(),
            reading: { kind: 'on' as const, on: false },
          },
        },
      },
    };
    const house = { pages: [{ page: { ...page, targets: [futureConfirmed] }, receivedAt: NOW }] };
    expect(householdHomeView({ ...input, house, localNow: NOW }).lastReply?.tone).not.toBe('sage');
    expect(householdActivityView({ ...input, house, localNow: NOW }).events[0]?.tone).not.toBe('sage');

    // Stale plan input downgrades charging status from ok to unknown.
    const plans = must(input.plans);
    const stalePlans: PlansPage = {
      ...plans,
      plans: plans.plans.map((p) =>
        p.specialist === 'charging'
          ? {
              ...p,
              inputs: [
                {
                  source: 'smart-meter.power',
                  freshness: {
                    state: 'stale' as const,
                    at: new Date(baseAt - 900_000).toISOString(),
                    validUntil: new Date(baseAt - 600_000).toISOString(),
                  },
                },
              ],
            }
          : p,
      ),
    };
    expect(householdEnergyView({ ...input, plans: stalePlans }).charging.state).toBe('unknown');

    // Diagnostics mark stale live meter readings, homeLoad and non-fallback tariff with stale text + amber tone.
    const diag = TARGET_CALL_EXAMPLES['energy.diagnostics'].output;
    const staleDiag = householdDiagnosticsView(
      {
        ...diag,
        meters: [
          {
            ...must(diag.meters[0]),
            live: { values: ['smart-meter.power'], state: 'stale', watts: 1350 },
          },
        ],
        homeLoad: { ...diag.homeLoad, state: 'stale' },
        controller: {
          ...must(diag.controller),
          tariff: { source: 'spot', fallback: false, perKwh: 0.28, externalState: null, state: 'stale' },
        },
      } as never,
      O,
    );
    const meter = must(staleDiag.rows.find((r) => r.id === 'meter:grid'));
    expect(meter.tone).toBe('amber');
    expect(meter.detail).not.toContain('Live reading');
    expect(meter.detail).toContain(w.diagnostics.health.stale);
    expect(must(staleDiag.rows.find((r) => r.id === 'home-load')).detail).toContain(
      w.diagnostics.health.stale,
    );
    const tariff = must(staleDiag.rows.find((r) => r.id === 'tariff'));
    expect(tariff.tone).toBe('amber');
    expect(tariff.detail).toContain(w.diagnostics.health.stale);
  });

  it('reconciles wall pending revisions, clears expired holds and syncs cache on live events', () => {
    const page: SharedTargetsPage = {
      privacy: 'shared',
      expires: new Date(NOW + 600_000).toISOString(),
      targets: [
        {
          target: 'ht_g4nxa73wsyfkcazv',
          revision: 8,
          kind: 'light',
          power: 'off',
          percent: null,
          basis: 'measured',
          result: 'confirmed',
          end: { kind: 'timer', at: new Date(NOW - 1_000).toISOString() },
          controls: ['power'],
        },
      ],
      next: null,
    };
    const pendingOldRev = new Map([['ht_g4nxa73wsyfkcazv', 7]]);
    const view = sharedScreenView({
      kind: 'wall',
      page,
      receivedAt: NOW,
      localNow: NOW,
      o: O,
      pending: pendingOldRev,
    });
    expect(view.tiles[0]?.pending).toBe(false);
    expect(view.tiles[0]?.action).not.toBeNull();
    // Invalid expiry fails closed.
    expect(
      sharedScreenView({
        kind: 'wall',
        page: { ...page, expires: 'invalid' },
        receivedAt: NOW,
        localNow: NOW,
        o: O,
      }).state,
    ).toBe('unavailable');

    // Live updates invalidate plans/decisions on `you` and targets/shared on `light_results`.
    const qc = makeHomeBoxQueryClient();
    for (const call of ['targets', 'targets.shared', 'plans', 'rules.decisions', 'lights.results'] as const)
      qc.setQueryData(homeAppQueryKey(call), { ok: true });
    applyHomeLiveMessage(qc, { kind: 'changed', what: ['you'] });
    expect(qc.getQueryState(homeAppQueryKey('plans'))?.isInvalidated).toBe(true);
    expect(qc.getQueryState(homeAppQueryKey('rules.decisions'))?.isInvalidated).toBe(true);

    const qc2 = makeHomeBoxQueryClient();
    for (const call of ['targets', 'targets.shared', 'lights.results'] as const)
      qc2.setQueryData(homeAppQueryKey(call), { ok: true });
    applyHomeLiveMessage(qc2, { kind: 'changed', what: ['light_results'] });
    expect(qc2.getQueryState(homeAppQueryKey('targets'))?.isInvalidated).toBe(true);
    expect(qc2.getQueryState(homeAppQueryKey('targets.shared'))?.isInvalidated).toBe(true);
  });
});
