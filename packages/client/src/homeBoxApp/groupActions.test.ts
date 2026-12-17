/**
 * A group's actions in words (Home API 2.29), from the contract's example home: who sees them (never below 2.29, an
 * admin, a member or a Whombat's route; read-only while offline), which actions a group offers and with which value,
 * a preview member by member that is offered to run only when it adds up for the command asked, a run read back with
 * each member's outcome, steps handed to the editor only for the Home box and owner that made them, and an automation
 * compared with the group. Presence never shows. The React side and the screens are tested beside them.
 */
import {
  GroupActionRequest,
  type GroupActionsOutput,
  type GroupExpansion,
  groupActionMemberRequest,
  type RuleDetail,
} from '@whombat/home-api/v2';
import {
  GROUP_ACTION_EXAMPLES as EX,
  GROUP_ACTION_REQUESTS,
  GROUP_REFS,
} from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import {
  HOME_GROUP_STEPS_KEPT_MS,
  type HomeGroupDriftRule,
  homeGroupActionChoices,
  homeGroupActionDraft,
  homeGroupActionExpandInput,
  homeGroupActionPreviewInput,
  homeGroupActionPreviewView,
  homeGroupActionRanHolds,
  homeGroupActionRanView,
  homeGroupActionRequest,
  homeGroupActionSetOf,
  homeGroupActionSetText,
  homeGroupActionsAccess,
  homeGroupActionsWords,
  homeGroupDriftCandidates,
  homeGroupDriftInput,
  homeGroupDriftView,
  homeGroupExpansionView,
  homeGroupRuleSetSteps,
  homeGroupStepsFor,
  homeGroupStepsForm,
  homeGroupStepsHandoff,
} from './groupActions';

const V29 = { major: 2, minor: 29 } as const;
const owner = { role: 'owner', route: 'home_network', connected: true } as const;
const o = { locale: 'en', timeZone: 'Europe/Amsterdam' } as const;
const W = homeGroupActionsWords('en');
const living = { group: GROUP_REFS.livingLights, version: 1 } as const;
const dim = EX.dim.output as unknown as Extract<GroupActionsOutput, { status: 'preview' }>;
const on = EX.preview.output as unknown as Extract<GroupActionsOutput, { status: 'preview' }>;
const ran = EX.run.output as unknown as Extract<GroupActionsOutput, { status: 'ran' }>;
const rooms = new Map([['living-room', 'Living room']]);

describe('who sees a group’s actions', () => {
  it('shows them to the owner on their own routes from 2.29, sending only while connected', () => {
    expect(homeGroupActionsAccess({ major: 2, minor: 28 }, owner)).toEqual({ view: 'older' });
    expect(homeGroupActionsAccess(null, owner)).toEqual({ view: 'older' });
    expect(homeGroupActionsAccess(V29, { ...owner, role: 'admin' })).toEqual({ view: 'unavailable' });
    expect(homeGroupActionsAccess(V29, { ...owner, role: null })).toEqual({ view: 'unavailable' });
    expect(homeGroupActionsAccess(V29, { ...owner, route: 'whombat' })).toEqual({ view: 'unavailable' });
    expect(homeGroupActionsAccess(V29, { ...owner, route: 'own_link' })).toEqual({
      view: 'shown',
      run: true,
    });
    expect(homeGroupActionsAccess(V29, { ...owner, connected: false })).toEqual({
      view: 'shown',
      run: false,
    });
  });
});

describe('what the owner may send', () => {
  const group = { review: 'reviewed', writes: { allowed: 3, pending: 0 } } as const;
  const effects = [
    { action: 'power', reaches: 3, pending: 0, rules: 0, scenes: 0 },
    { action: 'brightness', reaches: 2, pending: 0, rules: 0, scenes: 0 },
    { action: 'setpoint', reaches: 0, pending: 1, rules: 0, scenes: 0 },
  ] as const;

  it('offers the actions that reach a reviewed member, never through a group Home writes nothing through', () => {
    const choices = homeGroupActionChoices({ group, effects }, o);
    expect(choices.map((c) => [c.action, c.input])).toEqual([
      ['power', 'power'],
      ['brightness', 'percent'],
    ]);
    expect(choices[1]?.range).toMatchObject({ min: 0, max: 100, unit: '%' });
    for (const review of ['gone', 'unreadable'] as const)
      expect(homeGroupActionChoices({ group: { ...group, review }, effects }, o)).toEqual([]);
    expect(
      homeGroupActionChoices({ group: { ...group, writes: { allowed: 0, pending: 3 } }, effects }, o),
    ).toEqual([]);
  });

  it('makes the exact command, reading a comma as a decimal mark, and says why a value can’t go', () => {
    expect(homeGroupActionSetOf({ action: 'power', on: false, amount: '' })).toEqual({
      ok: true,
      set: { action: 'power', value: false },
    });
    expect(homeGroupActionSetOf({ action: 'stop', on: true, amount: 'x' })).toEqual({
      ok: true,
      set: { action: 'stop', value: 'stop' },
    });
    expect(homeGroupActionSetOf({ action: 'setpoint', on: true, amount: '21,5' })).toEqual({
      ok: true,
      set: { action: 'setpoint', value: 21.5 },
    });
    for (const amount of ['140', '-1', '', '4o', '1e2']) {
      const made = homeGroupActionSetOf({ action: 'brightness', on: true, amount }, o);
      expect(made.ok, amount).toBe(false);
    }
    // A field keeps its number when the owner switches between two percentages, and starts afresh otherwise.
    const at40 = { action: 'brightness', on: true, amount: '40' } as const;
    expect(homeGroupActionDraft('position', at40).amount).toBe('40');
    expect(homeGroupActionDraft('setpoint', at40).amount).toBe('20');
    expect(homeGroupActionSetText({ action: 'brightness', value: 40 }, o)).toBe('Brightness 40 %');
    expect(homeGroupActionSetText({ action: 'setpoint', value: 21.5 }, { locale: 'nl' })).toBe(
      'Temperatuur 21,5 °C',
    );
  });

  it('asks only what the contract takes', () => {
    expect(homeGroupActionPreviewInput(52, living, { action: 'power', value: true })).toEqual(
      EX.preview.input,
    );
    expect(
      homeGroupActionExpandInput(
        52,
        { group: GROUP_REFS.gardenLights, version: 2 },
        { action: 'power', value: true },
        15,
      ),
    ).toEqual(EX.expand.input);
    expect(() =>
      homeGroupActionPreviewInput(
        52,
        { group: 'group.living_room', version: 1 },
        { action: 'power', value: true },
      ),
    ).toThrow();
    expect(homeGroupDriftInput(GROUP_REFS.livingLights, [])).toBeNull();
    // Each run's request id leaves room for each member's own.
    for (let i = 0; i < 20; i++) {
      const request = homeGroupActionRequest();
      expect(GroupActionRequest.safeParse(request).success).toBe(true);
      expect(groupActionMemberRequest(request, 31)).toMatch(/^[A-Za-z0-9_-]{8,56}-m31$/);
    }
  });
});

describe('a preview', () => {
  it('lists each member with what it is sent and reads now, and each one left out with why', () => {
    const v = homeGroupActionPreviewView(
      dim,
      'Living room lights',
      { ...living, set: dim.set },
      { ...o, rooms },
    );
    expect(v.title).toBe('Living room lights · Brightness 40 %');
    expect(v.writes.map((w) => [w.member, w.sends, w.now])).toEqual([
      ['living-ceiling.on', 'Sends 40 %', 'Now 100 %'],
      ['living-reading-lamp.on', 'Sends 40 %', 'Now 80 %'],
    ]);
    expect(v.writes[0]?.where).toBe('Living room · Light');
    expect(v.skipped.map((s) => [s.member, s.why, s.whyText])).toEqual([
      ['living-floor-lamp.on', 'no_action', W.why.no_action],
    ]);
    expect(v.holdsUp).toBe(true);
    expect(v.run).toBe('Send to 2 members');
  });

  it('is never offered to run when it isn’t the command asked or doesn’t add up', () => {
    const asked = { ...living, set: on.set };
    expect(homeGroupActionPreviewView(on, 'x', asked, o).holdsUp).toBe(true);
    // Another group, another version or another value than the owner chose.
    expect(homeGroupActionPreviewView(on, 'x', { ...asked, group: GROUP_REFS.studyPower }, o).holdsUp).toBe(
      false,
    );
    expect(homeGroupActionPreviewView(on, 'x', { ...asked, version: 2 }, o).holdsUp).toBe(false);
    expect(
      homeGroupActionPreviewView(on, 'x', { ...asked, set: { action: 'power', value: false } }, o).holdsUp,
    ).toBe(false);
    // A write that sends something else than asked, or one member written twice.
    const sendsOff = { ...on, writes: on.writes.map((w, i) => (i === 0 ? { ...w, to: false } : w)) };
    expect(homeGroupActionPreviewView(sendsOff, 'x', asked, o).holdsUp).toBe(false);
    const twice = { ...on, writes: [...on.writes, on.writes[0]] } as typeof on;
    expect(homeGroupActionPreviewView(twice, 'x', asked, o).holdsUp).toBe(false);
  });

  it('never shows whether someone is present', () => {
    const present = {
      ...on,
      writes: on.writes.map((w, i) => (i === 0 ? { ...w, now: { kind: 'presence', present: true } } : w)),
    } as unknown as typeof on;
    const v = homeGroupActionPreviewView(present, 'x', { ...living, set: on.set }, o);
    expect(v.writes[0]?.now).toBe(W.preview.nowUnknown);
    // The contract refuses such a preview too, so it is never run.
    expect(v.holdsUp).toBe(false);
  });
});

describe('a run', () => {
  const names = new Map(on.writes.map((w) => [w.member, w.name]));

  it('says how each member went, by name, and whether anything hasn’t reported back', () => {
    const v = homeGroupActionRanView(ran, 'Living room lights', names, o);
    expect(v.counts).toBe('2 confirmed · 1 not confirmed');
    expect(v.outcomes.map((m) => [m.name, m.result, m.tone])).toEqual([
      ['Living ceiling', 'confirmed', 'ok'],
      ['Floor lamp', 'confirmed', 'ok'],
      ['Reading lamp', 'not_confirmed', 'warn'],
    ]);
    expect(v.outcomes[0]?.reading).toBe('Now On');
    expect(v.unsettled).toBe(true);
    expect(v.again).toBeNull();
    const later = homeGroupActionRanView(EX.result.output as never, 'Living room lights', names, o);
    expect(later.again).toBe(W.ran.again);
    expect(later.outcomes.find((m) => m.member === 'living-floor-lamp.on')?.result).toBe('overridden');
    expect(later.unsettled).toBe(false);
    const failed = homeGroupActionRanView(EX.failed.output as never, 'Living room lights', names, o);
    expect(failed.outcomes[1]?.failure).toBe(W.failure.unreachable);
    expect(failed.skipped).toBe(W.ran.skipped(1, { count: '1' }));
  });

  it('holds only as the answer to this run, with each member’s own request id', () => {
    const asked = { request: GROUP_ACTION_REQUESTS.livingOn, group: GROUP_REFS.livingLights, set: on.set };
    expect(homeGroupActionRanHolds(ran, asked)).toBe(true);
    expect(homeGroupActionRanHolds(ran, { ...asked, request: 'rq_another_run_01' })).toBe(false);
    expect(homeGroupActionRanHolds(ran, { ...asked, set: { action: 'power', value: false } })).toBe(false);
    const shuffled = { ...ran, outcomes: [...ran.outcomes].reverse() };
    expect(homeGroupActionRanHolds(shuffled, asked)).toBe(false);
  });
});

describe('steps for an automation', () => {
  const garden = EX.expand.output as unknown as GroupExpansion;
  const asked = { group: GROUP_REFS.gardenLights, version: 2, set: garden.set };
  const at = { box: 'box-a', person: 'hp_mara', name: 'Garden lights', slots: 15, now: 1_000_000 };

  it('become ordinary set steps in a new automation, one per member, only when they hold up', () => {
    const v = homeGroupExpansionView(garden, { ...asked, slots: 15 }, o);
    expect(v.steps.map((s) => [s.name, s.sets])).toEqual([
      ['Garden path', 'Sets On'],
      ['Garden wall', 'Sets On'],
    ]);
    expect(v.holdsUp).toBe(true);
    const h = homeGroupStepsHandoff(garden, at, asked);
    expect(h?.steps).toEqual(garden.steps);
    expect(homeGroupStepsForm(h as never).do).toEqual([
      { do: 'set', device: 'garden-path', control: 'on', value: true },
      { do: 'set', device: 'garden-wall', control: 'on', value: true },
    ]);
    // More steps than the automation has room for, or steps that aren't the writes listed, are never handed over.
    expect(homeGroupStepsHandoff(garden, { ...at, slots: 1 }, asked)).toBeNull();
    const extra = {
      ...garden,
      steps: [...garden.steps, { do: 'set', device: 'hall-lamp', control: 'on', value: true }],
    };
    expect(homeGroupStepsHandoff(extra as GroupExpansion, at, asked)).toBeNull();
  });

  it('are taken only by the same Home box and owner, while they are recent', () => {
    const h = homeGroupStepsHandoff(garden, at, asked);
    expect(homeGroupStepsFor(h, { box: 'box-a', person: 'hp_mara', now: at.now + 1000 })).toBe(true);
    expect(homeGroupStepsFor(h, { box: 'box-b', person: 'hp_mara', now: at.now + 1000 })).toBe(false);
    expect(homeGroupStepsFor(h, { box: 'box-a', person: 'hp_ada', now: at.now + 1000 })).toBe(false);
    expect(
      homeGroupStepsFor(h, { box: 'box-a', person: 'hp_mara', now: at.now + HOME_GROUP_STEPS_KEPT_MS }),
    ).toBe(false);
  });
});

describe('an automation compared with the group', () => {
  it('offers automations that set the group’s members, and takes their set steps', () => {
    const rules: HomeGroupDriftRule[] = [
      { rule: 'hr_a', name: 'Evening', kind: 'steps', sets: ['living-ceiling.on'] },
      { rule: 'hr_b', name: 'Program', kind: 'program', sets: ['living-ceiling.on'] },
      { rule: 'hr_c', name: 'Hall', kind: 'steps', sets: ['hall-lamp.on'] },
    ];
    expect(homeGroupDriftCandidates(rules, new Set(['living-ceiling', 'living-floor-lamp']))).toEqual([
      { rule: 'hr_a', name: 'Evening' },
    ]);
    const body = {
      kind: 'steps',
      when: [{ on: 'start' }],
      onlyIf: [],
      do: [
        { do: 'set', device: 'living-ceiling', control: 'on', value: true },
        { do: 'wait', seconds: 5 },
        { do: 'set', device: 'hall-lamp', control: 'on', value: true },
      ],
    } as unknown as RuleDetail['body'];
    expect(homeGroupRuleSetSteps({ body })).toEqual([
      { do: 'set', device: 'living-ceiling', control: 'on', value: true },
      { do: 'set', device: 'hall-lamp', control: 'on', value: true },
    ]);
    expect(homeGroupDriftInput(GROUP_REFS.livingLights, homeGroupRuleSetSteps({ body }))?.steps).toHaveLength(
      2,
    );
  });

  it('says step by step where it stands and how many members the steps miss', () => {
    const names = new Map([
      ['living-ceiling.on', 'Living ceiling'],
      ['hall-lamp.on', 'Hall lamp'],
    ]);
    const v = homeGroupDriftView(EX.drift.output as never, names, o);
    expect(v.matches).toBe(false);
    expect(v.line).toBe(W.drift.differs);
    expect(v.steps.map((s) => [s.name, s.state])).toEqual([
      ['Living ceiling', 'member'],
      ['living-floor-lamp.on', 'member'],
      ['Hall lamp', 'not_member'],
    ]);
    expect(v.uncovered).toBe(W.drift.uncovered(1, { count: '1' }));
    const all = { ...EX.drift.output, steps: EX.drift.output.steps.slice(0, 2), uncovered: 0 };
    expect(homeGroupDriftView(all as never, names, o)).toMatchObject({ matches: true, follow: null });
  });
});

describe('in Dutch', () => {
  it('says the same', () => {
    const nl = homeGroupActionsWords('nl');
    const v = homeGroupActionPreviewView(
      dim,
      'Woonkamerlampen',
      { ...living, set: dim.set },
      { locale: 'nl', rooms },
    );
    expect(v.title).toBe('Woonkamerlampen · Helderheid 40 %');
    expect(v.skipped[0]?.whyText).toBe(nl.why.no_action);
    expect(v.run).toBe('Naar 2 leden sturen');
  });
});
