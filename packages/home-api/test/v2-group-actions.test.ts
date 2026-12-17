import { describe, expect, it } from 'vitest';
import {
  CALL_EXAMPLES,
  GROUP_ACTION_EXAMPLES,
  GROUP_ACTION_REQUESTS,
  GROUP_ACTION_TOKENS,
  GROUP_ACTIONS_REFUSED,
  GROUP_REFS,
} from '../src/v2/examples.js';
import {
  answerForMinor,
  askerRefusal,
  GROUP_ACTION_CONFIRM_SECONDS,
  GROUP_ACTION_SKIPS_MAX,
  GROUP_ACTION_WRITES_MAX,
  GROUP_ACTIONS_REFUSALS,
  GROUP_ACTIONS_ROUTES,
  GroupAction,
  type GroupActionBox,
  type GroupActionMemberFacts,
  type GroupActionPreviewInput,
  GroupActionSet,
  GroupActionsInput,
  GroupActionsOutput,
  type GroupDriftMember,
  groupActionBound,
  groupActionCheck,
  groupActionMemberRequest,
  groupActionOutcomeOf,
  groupActionRunCheck,
  groupActionRunInput,
  groupActionsRouteAllowed,
  groupActionsView,
  groupExpansionSteps,
  groupStepsDrift,
  HOME_API,
  HOME_CALL_NAMES,
  HOME_CALLS,
  HOME_GROUP_ACTIONS_MINOR,
  HOME_GROUPS_MINOR,
  HOME_MESSAGE_MAX_BYTES,
  HOME_RULES_HELPERS_MINOR,
  homeAnswerOutput,
  homeJsonBytes,
  planGroupAction,
  RequestId,
  RuleDo,
  readCall,
} from '../src/v2/index.js';

const CALL = 'groups.actions';
const before = HOME_GROUP_ACTIONS_MINOR - 1;
const person = (role: 'owner' | 'admin' | 'member') => ({ who: 'person', role }) as const;
const inputs = Object.values(GROUP_ACTION_EXAMPLES).map((e) => e.input);
const read = (data: unknown) => GroupActionsOutput.safeParse(data);
const NOW = Date.parse('2026-12-17T19:30:10+01:00');
const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';
const ref = (prefix: string, i: number) => `${prefix}_${'a'.repeat(14)}${BASE32[i >> 5]}${BASE32[i & 31]}`;

const onOff = { kind: 'on' } as const;
const percent = { kind: 'number', min: 0, max: 100, step: 1, unit: '%' } as const;

/** A member as the Home box knows it: a light whose own value writes on and off, reviewed for the group. */
function lamp(device: string, extra: Partial<GroupActionMemberFacts> = {}): GroupActionMemberFacts {
  return {
    member: `${device}.on`,
    name: device,
    room: 'living-room',
    kind: 'light',
    change: 'kept',
    write: 'allowed',
    problem: null,
    inverted: false,
    channel: { value: `${device}.on`, range: onOff, may: 'writes', changed: false },
    now: { kind: 'on', on: false },
    ...extra,
  };
}

/** The living room's lights as the Home box holds them for each action of the examples. */
const LIVING: Record<'power' | 'brightness', GroupActionMemberFacts[]> = {
  power: [
    lamp('living-ceiling', { name: 'Living ceiling' }),
    lamp('living-floor-lamp', { name: 'Floor lamp' }),
    lamp('living-reading-lamp', { name: 'Reading lamp', now: null }),
  ],
  brightness: [
    lamp('living-ceiling', {
      name: 'Living ceiling',
      channel: { value: 'living-ceiling.brightness', range: percent, may: 'writes', changed: false },
      now: { kind: 'number', value: 100, unit: '%' },
    }),
    lamp('living-floor-lamp', { name: 'Floor lamp', channel: null }),
    lamp('living-reading-lamp', {
      name: 'Reading lamp',
      channel: { value: 'living-reading-lamp.brightness', range: percent, may: 'writes', changed: false },
      now: { kind: 'number', value: 80, unit: '%' },
    }),
  ],
};

const box = (over: Partial<GroupActionBox> = {}): GroupActionBox => ({
  revision: 52,
  paused: false,
  group: { group: GROUP_REFS.livingLights, version: 1, review: 'reviewed' },
  members: LIVING.power,
  ...over,
});
const preview = GROUP_ACTION_EXAMPLES.preview.input as GroupActionPreviewInput;

describe('Home API 2.29: group actions', () => {
  it('is 2.29, after groups, and brings exactly this call and rules.helpers', () => {
    expect(HOME_GROUP_ACTIONS_MINOR).toBe(29);
    expect(HOME_GROUP_ACTIONS_MINOR).toBeGreaterThan(HOME_GROUPS_MINOR);
    expect(HOME_RULES_HELPERS_MINOR).toBe(HOME_GROUP_ACTIONS_MINOR);
    expect(HOME_API.major).toBe(2);
    expect(HOME_API.minor).toBeGreaterThanOrEqual(HOME_GROUP_ACTIONS_MINOR);
    expect(HOME_CALL_NAMES.filter((n) => HOME_CALLS[n].since === HOME_GROUP_ACTIONS_MINOR).sort()).toEqual([
      CALL,
      'rules.helpers',
    ]);
    expect(CALL_EXAMPLES[CALL]).toBe(GROUP_ACTION_EXAMPLES.preview);
  });

  it('is unknown to an older app or an older Home box, and to a Whombat', () => {
    for (const input of inputs) {
      expect(readCall('home_box', CALL, input, before, HOME_GROUP_ACTIONS_MINOR)).toEqual({
        ok: false,
        error: { code: 'unknown_call', call: CALL },
      });
      expect(readCall('home_box', CALL, input, HOME_GROUP_ACTIONS_MINOR, before).ok).toBe(false);
      expect(readCall('whombat', CALL, input, HOME_GROUP_ACTIONS_MINOR, HOME_GROUP_ACTIONS_MINOR).ok).toBe(
        false,
      );
      expect(readCall('home_box', CALL, input, HOME_GROUP_ACTIONS_MINOR, HOME_GROUP_ACTIONS_MINOR).ok).toBe(
        true,
      );
    }
  });

  it('changes no older call’s answer: an app at 2.28 hears exactly what it did', () => {
    for (const name of HOME_CALL_NAMES) {
      if (HOME_CALLS[name].since >= HOME_GROUP_ACTIONS_MINOR) continue;
      const output = homeAnswerOutput(name, CALL_EXAMPLES[name].output);
      expect(answerForMinor(name, output, HOME_GROUP_ACTIONS_MINOR), name).toEqual(
        answerForMinor(name, output, before),
      );
    }
  });

  it('is the owner’s alone, reads too, and never a shared screen’s or an assistant’s', () => {
    const spec = HOME_CALLS[CALL];
    expect(spec).toMatchObject({ answeredBy: 'home_box', need: 'owner', screens: false, agents: false });
    expect(spec.changes).toBe('devices');
    expect('needFor' in spec).toBe(false);
    for (const input of inputs) {
      expect(askerRefusal(CALL, person('owner'), input)).toBeNull();
      for (const role of ['admin', 'member'] as const)
        expect(askerRefusal(CALL, person(role), input)).toEqual({ code: 'not_allowed', need: 'owner' });
      expect(askerRefusal(CALL, { who: 'screen', jobs: ['screens'] }, input)).toEqual({
        code: 'not_allowed',
        need: 'owner',
      });
      expect(askerRefusal(CALL, { who: 'agent', role: 'owner', jobs: ['agents'] }, input)).toEqual({
        code: 'not_allowed',
        need: 'owner',
      });
    }
  });

  it('comes only by the home network or the box’s own Link, and an app offers it only where it may', () => {
    expect([...GROUP_ACTIONS_ROUTES]).toEqual(['home_network', 'own_link']);
    expect(groupActionsRouteAllowed('home_network')).toBe(true);
    expect(groupActionsRouteAllowed('own_link')).toBe(true);
    expect(groupActionsRouteAllowed('whombat')).toBe(false);
    const owner = { role: 'owner', route: 'home_network', connected: true } as const;
    expect(groupActionsView(before, owner)).toEqual({ view: 'older' });
    expect(groupActionsView(Number.NaN, owner)).toEqual({ view: 'older' });
    expect(groupActionsView(29, owner)).toEqual({ view: 'shown', run: true });
    expect(groupActionsView(29, { ...owner, connected: false })).toEqual({ view: 'shown', run: false });
    expect(groupActionsView(29, { ...owner, route: 'own_link' })).toEqual({ view: 'shown', run: true });
    expect(groupActionsView(29, { ...owner, route: 'whombat' })).toEqual({ view: 'unavailable' });
    expect(groupActionsView(29, { ...owner, role: 'admin' })).toEqual({ view: 'unavailable' });
  });

  it('has an example of every action and answer, and each goes there and back within one message', () => {
    const actions = GroupActionsInput.options.map((o) => o.shape.action.value);
    const statuses = new Set<string>();
    const seen = new Set<string>();
    for (const [name, { input, output }] of Object.entries(GROUP_ACTION_EXAMPLES)) {
      const i = GroupActionsInput.safeParse(input);
      expect(i.success, `${name} input`).toBe(true);
      const o = read(output);
      expect(o.success, `${name} output ${o.error?.message}`).toBe(true);
      expect(read(JSON.parse(JSON.stringify(output))).data).toEqual(o.data);
      seen.add(input.action);
      statuses.add(output.status);
      expect(homeJsonBytes({ ok: true, api: HOME_API, output })).toBeLessThan(HOME_MESSAGE_MAX_BYTES);
    }
    expect([...seen].sort()).toEqual([...actions].sort());
    expect([...statuses].sort()).toEqual(['drift', 'expansion', 'preview', 'ran', 'refused']);
  });

  it('refuses inputs that name Home Assistant, carry a stray field or a value of another kind', () => {
    for (const { input, why } of GROUP_ACTIONS_REFUSED)
      expect(GroupActionsInput.safeParse(input).success, why).toBe(false);
    expect(readCall('home_box', CALL, GROUP_ACTIONS_REFUSED[0].input, 29, 29)).toMatchObject({
      ok: false,
      error: { code: 'invalid_input' },
    });
    const json = JSON.stringify(GROUP_ACTION_EXAMPLES);
    for (const word of ['light.', 'switch.', 'group.', 'turn_on', 'service', 'entity'])
      expect(json.includes(word), word).toBe(false);
  });

  it('takes exactly the actions of 2.13’s targets, each with a value of its own kind', () => {
    const sample = {
      power: true,
      brightness: 40,
      position: 0,
      speed: 100,
      stop: 'stop',
      setpoint: 21,
      current: 16,
    };
    expect(Object.keys(sample).sort()).toEqual([...GroupAction.options].sort());
    for (const action of GroupAction.options) {
      expect(GroupActionSet.safeParse({ action, value: sample[action] }).success, action).toBe(true);
      for (const other of GroupAction.options)
        if (typeof sample[other] !== typeof sample[action])
          expect(
            GroupActionSet.safeParse({ action, value: sample[other] }).success,
            `${action} ${other}`,
          ).toBe(false);
    }
    expect(GroupActionSet.safeParse({ action: 'stop', value: 'stop' }).success).toBe(true);
    expect(GroupActionSet.safeParse({ action: 'stop', value: true }).success).toBe(false);
    expect(GroupActionSet.safeParse({ action: 'setpoint', value: 21.5 }).success).toBe(true);
    expect(GroupActionSet.safeParse({ action: 'setpoint', value: 400 }).success).toBe(false);
    expect(GroupActionSet.safeParse({ action: 'current', value: -6 }).success).toBe(false);
    expect(GroupActionSet.safeParse({ action: 'position', value: Number.NaN }).success).toBe(false);
  });
});

describe('what a command writes, member by member', () => {
  it('works out the examples’ previews from the members as the Home box holds them', () => {
    const on = planGroupAction({ action: 'power', value: true }, LIVING.power);
    expect(on.writes).toEqual(GROUP_ACTION_EXAMPLES.preview.output.writes);
    expect(on.skipped).toEqual([]);
    const dim = planGroupAction({ action: 'brightness', value: 40 }, LIVING.brightness);
    expect(dim.writes).toEqual(GROUP_ACTION_EXAMPLES.dim.output.writes);
    expect(dim.skipped).toEqual(GROUP_ACTION_EXAMPLES.dim.output.skipped);
  });

  it('never writes a member nobody reviewed for the group: a new lock stays as it is', () => {
    const study: GroupActionMemberFacts[] = [
      lamp('study-lock', { name: 'Study lock', kind: 'unknown', change: 'added', write: 'pending' }),
      lamp('study-fan', {
        name: 'Study fan',
        kind: 'ventilation',
        change: 'moved',
        room: 'guest-room',
        now: { kind: 'on', on: true },
      }),
      lamp('study-desk-lamp', {
        name: 'Study desk lamp',
        kind: 'plug',
        room: 'study',
        now: { kind: 'on', on: true },
      }),
    ];
    const plan = planGroupAction({ action: 'power', value: false }, study);
    expect(plan.writes).toEqual(GROUP_ACTION_EXAMPLES.study.output.writes);
    expect(plan.skipped).toEqual([{ member: 'study-lock.on', name: 'Study lock', why: 'pending' }]);
  });

  it('names every member it leaves out, with why, and guesses nothing', () => {
    const range10 = { kind: 'number', min: 10, max: 100, step: 1, unit: '%' } as const;
    const members: GroupActionMemberFacts[] = [
      lamp('a', { member: null, write: 'none', problem: 'no_value', channel: null }),
      lamp('b', { change: 'removed', write: 'none' }),
      lamp('c', { write: 'pending' }),
      lamp('d', { write: 'reads', problem: 'inferred' }),
      lamp('e', { write: 'reads', problem: 'tie' }),
      lamp('f', { channel: null }),
      lamp('g', { channel: { value: 'g.brightness', range: percent, may: 'writes', changed: true } }),
      lamp('h', { channel: { value: 'h.brightness', range: percent, may: 'reads', changed: false } }),
      lamp('i', {
        inverted: true,
        channel: { value: 'i.brightness', range: percent, may: 'writes', changed: false },
      }),
      lamp('j', { channel: { value: 'j.brightness', range: range10, may: 'writes', changed: false } }),
      lamp('k', { channel: { value: 'k.brightness', range: percent, may: 'writes', changed: false } }),
    ];
    const plan = planGroupAction({ action: 'brightness', value: 5 }, members);
    expect(plan.writes.map((w) => [w.member, w.value, w.to])).toEqual([['k.on', 'k.brightness', 5]]);
    expect(plan.skipped.map((s) => [s.member, s.why])).toEqual([
      [null, 'no_value'],
      ['b.on', 'left'],
      ['c.on', 'pending'],
      ['d.on', 'reads'],
      ['e.on', 'tie'],
      ['f.on', 'no_action'],
      ['g.on', 'target_changed'],
      ['h.on', 'not_writable'],
      ['i.on', 'inverted'],
      ['j.on', 'out_of_range'],
    ]);
  });

  it('flips on and off through an inverting alias, and writes one value once, never two ways', () => {
    const inverted = planGroupAction({ action: 'power', value: true }, [
      lamp('porch', { inverted: true }),
      lamp('hall'),
    ]);
    expect(inverted.writes.map((w) => [w.value, w.to, w.inverted])).toEqual([
      ['porch.on', false, true],
      ['hall.on', true, false],
    ]);
    const shared = { value: 'hall.on', range: onOff, may: 'writes', changed: false } as const;
    const twice = planGroupAction({ action: 'power', value: true }, [
      lamp('hall'),
      lamp('hall-alias', { member: 'hall-alias.on', channel: shared }),
    ]);
    expect(twice.writes.map((w) => w.member)).toEqual(['hall.on']);
    expect(twice.skipped).toEqual([{ member: 'hall-alias.on', name: 'hall-alias', why: 'twice' }]);
    const opposite = planGroupAction({ action: 'power', value: true }, [
      lamp('hall'),
      lamp('hall-alias', { member: 'hall-alias.on', channel: shared, inverted: true }),
      lamp('porch'),
    ]);
    expect(opposite.writes.map((w) => w.member)).toEqual(['porch.on']);
    expect(opposite.skipped.map((s) => [s.member, s.why])).toEqual([
      ['hall.on', 'contradicts'],
      ['hall-alias.on', 'contradicts'],
    ]);
  });

  it('never shows whether someone is present', () => {
    const plan = planGroupAction({ action: 'power', value: true }, [
      lamp('hall', { now: { kind: 'presence', present: true } }),
    ]);
    expect(plan.writes[0]?.now).toBeNull();
  });

  it('refuses a preview that sends anything but the value asked, or lists a member twice', () => {
    const p = GROUP_ACTION_EXAMPLES.preview.output;
    const [w0, w1, w2] = p.writes;
    expect(read(p).success).toBe(true);
    expect(read({ ...p, writes: [{ ...w0, to: false }, w1, w2] }).success).toBe(false);
    expect(read({ ...p, writes: [{ ...w0, to: false, inverted: true }, w1, w2] }).success).toBe(true);
    expect(
      read({ ...p, set: { action: 'brightness', value: 1 }, writes: [{ ...w0, to: 1, inverted: true }] })
        .success,
    ).toBe(false);
    expect(read({ ...p, writes: [w0, w0] }).success).toBe(false);
    expect(
      read({ ...p, writes: [w0], skipped: [{ member: w0.member, name: 'x', why: 'twice' }] }).success,
    ).toBe(false);
    expect(read({ ...p, writes: [] }).success).toBe(false);
    expect(read({ ...p, writes: [{ ...w0, device: 'hall-lamp' }] }).success).toBe(false);
    expect(read({ ...p, writes: [{ ...w0, now: { kind: 'presence', present: true } }] }).success).toBe(false);
    expect(read({ ...p, writes: [{ ...w0, entity: 'light.living_ceiling' }] }).success).toBe(false);
    expect(read({ ...p, skipped: [{ member: null, name: 'x', why: 'pending' }] }).success).toBe(false);
  });

  it('lists every write of a command, up to the bound, and the members it leaves out within theirs', () => {
    const p = GROUP_ACTION_EXAMPLES.preview.output;
    const writes = Array.from({ length: GROUP_ACTION_WRITES_MAX + 1 }, (_, i) => ({
      ...p.writes[0],
      member: `lamp-${i}.on`,
      value: `lamp-${i}.on`,
      device: `lamp-${i}`,
    }));
    expect(read({ ...p, writes: writes.slice(0, GROUP_ACTION_WRITES_MAX) }).success).toBe(true);
    expect(read({ ...p, writes }).success).toBe(false);
    const skipped = Array.from({ length: GROUP_ACTION_SKIPS_MAX + 1 }, (_, i) => ({
      member: `spot-${i}.on`,
      name: 'Spot',
      why: 'pending' as const,
    }));
    expect(read({ ...p, skipped: skipped.slice(0, GROUP_ACTION_SKIPS_MAX), skippedMore: 1 }).success).toBe(
      true,
    );
    expect(read({ ...p, skipped }).success).toBe(false);
  });
});

describe('the Home box’s checks', () => {
  it('previews in order: revision, group, version, a group that writes nothing, pause, then the plan', () => {
    expect(groupActionCheck(preview, box())).toEqual({
      do: 'answer',
      plan: planGroupAction(preview.set, LIVING.power),
    });
    expect(groupActionCheck({ ...preview, revision: 51 }, box({ group: null }))).toEqual({
      do: 'refuse',
      why: 'stale',
    });
    expect(groupActionCheck(preview, box({ group: null }))).toEqual({ do: 'refuse', why: 'unknown_ref' });
    expect(groupActionCheck({ ...preview, group: GROUP_REFS.gardenLights }, box())).toEqual({
      do: 'refuse',
      why: 'unknown_ref',
    });
    expect(groupActionCheck({ ...preview, version: 2 }, box({ paused: true }))).toEqual({
      do: 'refuse',
      why: 'stale',
    });
    for (const review of ['gone', 'unreadable'] as const)
      expect(
        groupActionCheck(preview, box({ group: { group: GROUP_REFS.livingLights, version: 1, review } })),
      ).toEqual({ do: 'refuse', why: 'not_written' });
    expect(groupActionCheck(preview, box({ paused: true }))).toEqual({ do: 'refuse', why: 'paused' });
    expect(
      groupActionCheck(
        preview,
        box({ members: LIVING.power.map((m) => ({ ...m, write: 'pending' as const })) }),
      ),
    ).toEqual({ do: 'refuse', why: 'nothing' });
    const many = Array.from({ length: GROUP_ACTION_WRITES_MAX + 1 }, (_, i) => lamp(`lamp-${i}`));
    expect(groupActionCheck(preview, box({ members: many }))).toEqual({ do: 'refuse', why: 'too_many' });
    expect(groupActionCheck(preview, box({ members: many.slice(0, GROUP_ACTION_WRITES_MAX) })).do).toBe(
      'answer',
    );
  });

  it('expands only into the room a rule has, and sends nothing, so a pause doesn’t stop it', () => {
    const expand = {
      ...GROUP_ACTION_EXAMPLES.expand.input,
      group: GROUP_REFS.livingLights,
      version: 1,
    } as const;
    expect(groupActionCheck({ ...expand, slots: 3 }, box({ paused: true })).do).toBe('answer');
    expect(groupActionCheck({ ...expand, slots: 2 }, box())).toEqual({ do: 'refuse', why: 'no_room' });
  });

  it('runs once, only what the preview listed, and only while nothing changed', () => {
    const plan = planGroupAction(preview.set, LIVING.power);
    const bound = groupActionBound(preview.group, preview.version, preview.set, plan.writes);
    const pending = {
      confirm: GROUP_ACTION_TOKENS.livingOn,
      person: 'mara',
      revision: 52,
      expires: NOW + GROUP_ACTION_CONFIRM_SECONDS * 1000,
      bound,
    };
    const run = GROUP_ACTION_EXAMPLES.run.input;
    const state = { now: NOW, revision: 52, person: 'mara', pending, earlier: null, bound, paused: false };
    expect(groupActionRunCheck(run, state)).toEqual({ do: 'send' });
    expect(
      groupActionRunCheck(run, { ...state, earlier: GROUP_ACTION_TOKENS.livingOn, revision: 53 }),
    ).toEqual({
      do: 'again',
    });
    expect(groupActionRunCheck(run, { ...state, earlier: GROUP_ACTION_TOKENS.livingDim })).toEqual({
      do: 'refuse',
      why: 'request_reused',
    });
    expect(groupActionRunCheck(run, { ...state, person: 'olu' })).toEqual({
      do: 'refuse',
      why: 'unknown_confirm',
    });
    expect(groupActionRunCheck(run, { ...state, pending: null })).toEqual({
      do: 'refuse',
      why: 'unknown_confirm',
    });
    expect(groupActionRunCheck(run, { ...state, now: pending.expires })).toEqual({
      do: 'refuse',
      why: 'expired',
    });
    expect(groupActionRunCheck(run, { ...state, revision: 53 })).toEqual({ do: 'refuse', why: 'stale' });
    expect(groupActionRunCheck(run, { ...state, paused: true })).toEqual({ do: 'refuse', why: 'paused' });
    // A member Bring in added and an owner approved meanwhile: the group's version and writes moved on.
    const approved = [...LIVING.power, lamp('living-shelf', { change: 'added' })];
    const now = groupActionBound(
      preview.group,
      2,
      preview.set,
      planGroupAction(preview.set, approved).writes,
    );
    expect(groupActionRunCheck(run, { ...state, bound: now })).toEqual({ do: 'refuse', why: 'stale' });
    // A member that left narrows what a run would send: that is a change too.
    const left = groupActionBound(preview.group, 1, preview.set, plan.writes.slice(1));
    expect(groupActionRunCheck(run, { ...state, bound: left })).toEqual({ do: 'refuse', why: 'stale' });
    // Another action or value is another command.
    const dim = groupActionBound(preview.group, 1, { action: 'power', value: false }, plan.writes);
    expect(groupActionRunCheck(run, { ...state, bound: dim })).toEqual({ do: 'refuse', why: 'stale' });
  });

  it('has a refusal for each check and nothing more', () => {
    expect([...GROUP_ACTIONS_REFUSALS].sort()).toEqual(
      [
        'expired',
        'no_room',
        'not_written',
        'nothing',
        'paused',
        'request_reused',
        'route',
        'stale',
        'too_many',
        'unknown_confirm',
        'unknown_ref',
        'unknown_request',
      ].sort(),
    );
  });
});

describe('how a run went', () => {
  it('gives each member a request id of its own, within control’s', () => {
    const longest = 'r'.repeat(56);
    const ids = Array.from({ length: GROUP_ACTION_WRITES_MAX }, (_, i) =>
      groupActionMemberRequest(longest, i),
    );
    expect(new Set(ids).size).toBe(GROUP_ACTION_WRITES_MAX);
    for (const id of ids) expect(RequestId.safeParse(id).success).toBe(true);
    expect(() => groupActionMemberRequest(longest, GROUP_ACTION_WRITES_MAX)).toThrow(RangeError);
    expect(() => groupActionMemberRequest(longest, -1)).toThrow(RangeError);
    expect(groupActionMemberRequest('abcdefgh', 1)).not.toBe(groupActionMemberRequest('abcdefgh-m1', 0));
  });

  it('says how each member went, in the preview’s order, and never makes up a first answer', () => {
    const r = GROUP_ACTION_EXAMPLES.run.output;
    const [o0, o1, o2] = r.outcomes;
    expect(read(r).success).toBe(true);
    expect(read({ ...r, outcomes: [o1, o0, o2] }).success).toBe(false);
    expect(read({ ...r, outcomes: [{ ...o0, result: 'failed', failure: null }, o1, o2] }).success).toBe(
      false,
    );
    expect(read({ ...r, outcomes: [{ ...o0, failure: 'busy' }, o1, o2] }).success).toBe(false);
    expect(read({ ...r, outcomes: [{ ...o0, result: 'overridden' }, o1, o2] }).success).toBe(false);
    expect(read({ ...r, again: true, outcomes: [{ ...o0, result: 'overridden' }, o1, o2] }).success).toBe(
      true,
    );
    expect(read({ ...r, checked: '2026-12-17T19:30:00+01:00' }).success).toBe(false);
    expect(read({ ...r, outcomes: [] }).success).toBe(false);
    expect(read({ ...r, outcomes: [o0, { ...o1, value: o0.value }, o2] }).success).toBe(false);
    expect(read(GROUP_ACTION_EXAMPLES.result.output).success).toBe(true);
    expect(GROUP_ACTION_EXAMPLES.result.output.again).toBe(true);
  });

  it('turns the error a member’s control answered into a fixed code', () => {
    const at = '2026-12-17T19:30:00+01:00';
    expect(
      groupActionOutcomeOf({
        code: 'not_confirmed',
        request: 'rq_living_on_0001-m2',
        value: 'a.on',
        sentAt: at,
      }),
    ).toEqual({ result: 'not_confirmed', failure: null });
    expect(groupActionOutcomeOf({ code: 'unreachable', since: at })).toEqual({
      result: 'failed',
      failure: 'unreachable',
    });
    expect(groupActionOutcomeOf({ code: 'paused', since: at, by: null })).toEqual({
      result: 'failed',
      failure: 'paused',
    });
    expect(groupActionOutcomeOf({ code: 'not_controllable', value: 'a.on', why: 'read_only' })).toEqual({
      result: 'failed',
      failure: 'not_controllable',
    });
    expect(groupActionOutcomeOf({ code: 'busy', until: at })).toEqual({ result: 'failed', failure: 'busy' });
    expect(groupActionOutcomeOf({ code: 'not_allowed', need: 'owner' })).toEqual({
      result: 'failed',
      failure: 'not_allowed',
    });
    expect(groupActionOutcomeOf({ code: 'conflict' } as never)).toEqual({
      result: 'failed',
      failure: 'other',
    });
  });

  it('sends a held preview only to its own box, for the group and value shown, while it holds', () => {
    const held = {
      box: 'nhzrp4zb',
      group: GROUP_REFS.livingLights,
      set: { action: 'power', value: true },
      confirm: GROUP_ACTION_TOKENS.livingOn,
      expires: '2026-12-17T19:32:00+01:00',
    } as const;
    const to = { box: 'nhzrp4zb', group: GROUP_REFS.livingLights, set: held.set } as const;
    const request = GROUP_ACTION_REQUESTS.livingOn;
    expect(groupActionRunInput(held, to, NOW, request)).toEqual({
      action: 'run',
      confirm: GROUP_ACTION_TOKENS.livingOn,
      request,
    });
    expect(groupActionRunInput(null, to, NOW, request)).toBeNull();
    expect(groupActionRunInput(held, { ...to, box: 'other4zb' }, NOW, request)).toBeNull();
    expect(groupActionRunInput(held, { ...to, group: GROUP_REFS.gardenLights }, NOW, request)).toBeNull();
    expect(
      groupActionRunInput(held, { ...to, set: { action: 'power', value: false } }, NOW, request),
    ).toBeNull();
    expect(
      groupActionRunInput(held, { ...to, set: { action: 'brightness', value: 1 } }, NOW, request),
    ).toBeNull();
    expect(groupActionRunInput(held, to, Date.parse(held.expires), request)).toBeNull();
    expect(groupActionRunInput(held, to, Number.NaN, request)).toBeNull();
    expect(groupActionRunInput(held, to, NOW, 'r'.repeat(57))).toBeNull();
    expect(groupActionRunInput({ ...held, confirm: 'not-a-token' }, to, NOW, request)).toBeNull();
  });
});

describe('a group as ordinary steps', () => {
  it('makes one ordinary set step per member it writes, each a rule’s own', () => {
    const e = GROUP_ACTION_EXAMPLES.expand.output;
    expect(groupExpansionSteps(e.writes)).toEqual(e.steps);
    for (const step of e.steps) expect(RuleDo.safeParse(step).success).toBe(true);
    expect(read({ ...e, steps: [...e.steps].reverse() }).success).toBe(false);
    expect(read({ ...e, steps: e.steps.slice(1) }).success).toBe(false);
    expect(read({ ...e, steps: [e.steps[0], { ...e.steps[1], value: false }] }).success).toBe(false);
  });

  it('never broadens: steps made before a member joined don’t reach it, and drift says so', () => {
    const steps = groupExpansionSteps(planGroupAction(preview.set, LIVING.power).writes);
    const later: GroupDriftMember[] = [
      {
        member: 'living-ceiling.on',
        change: 'kept',
        write: 'allowed',
        values: ['living-ceiling.on', 'living-ceiling.brightness'],
      },
      { member: 'living-floor-lamp.on', change: 'removed', write: 'none', values: ['living-floor-lamp.on'] },
      {
        member: 'living-reading-lamp.on',
        change: 'kept',
        write: 'pending',
        values: ['living-reading-lamp.on'],
      },
      { member: 'living-shelf.on', change: 'added', write: 'allowed', values: ['living-shelf.on'] },
      { member: null, change: 'kept', write: 'none', values: [] },
    ];
    expect(groupStepsDrift(steps, later)).toEqual({
      steps: [
        { value: 'living-ceiling.on', state: 'member' },
        { value: 'living-floor-lamp.on', state: 'left' },
        { value: 'living-reading-lamp.on', state: 'not_allowed' },
      ],
      uncovered: 1,
    });
    // The steps themselves are unchanged: the new shelf is written only by expanding again.
    expect(steps.map((s) => s.device)).toEqual([
      'living-ceiling',
      'living-floor-lamp',
      'living-reading-lamp',
    ]);
  });

  it('works out the drift example', () => {
    const members: GroupDriftMember[] = [
      { member: 'living-ceiling.on', change: 'kept', write: 'allowed', values: ['living-ceiling.on'] },
      { member: 'living-floor-lamp.on', change: 'kept', write: 'allowed', values: ['living-floor-lamp.on'] },
      {
        member: 'living-reading-lamp.on',
        change: 'kept',
        write: 'allowed',
        values: ['living-reading-lamp.on'],
      },
    ];
    const { input, output } = GROUP_ACTION_EXAMPLES.drift;
    expect(groupStepsDrift(input.steps, members)).toEqual({
      steps: output.steps,
      uncovered: output.uncovered,
    });
  });

  it('has room for a rule’s steps and no more', () => {
    const step = { do: 'set', device: 'garden-path', control: 'on', value: true } as const;
    const drift = (n: number) =>
      GroupActionsInput.safeParse({ action: 'drift', group: ref('hg', 1), steps: Array(n).fill(step) });
    expect(drift(16).success).toBe(true);
    expect(drift(17).success).toBe(false);
    const e = GROUP_ACTION_EXAMPLES.expand.output;
    const writes = (n: number) =>
      Array.from({ length: n }, (_, i) => ({
        ...e.writes[0],
        member: `lamp-${i}.on`,
        value: `lamp-${i}.on`,
        device: `lamp-${i}`,
      }));
    const expansion = (n: number) => ({ ...e, writes: writes(n), steps: groupExpansionSteps(writes(n)) });
    expect(read(expansion(16)).success).toBe(true);
    expect(read(expansion(17)).success).toBe(false);
  });
});
