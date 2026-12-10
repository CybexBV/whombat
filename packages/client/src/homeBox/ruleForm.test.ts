import {
  type RuleDetail,
  RuleBody,
  RuleDetail as RuleDetailSchema,
  RuleDraft,
  SceneDeleteOutput,
  SceneDraft,
  SceneRow,
} from '@whombat/home-api/v2';
import { CALL_EXAMPLES as RULE_CALL_EXAMPLES } from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import { homeAppApi, homeAppError } from '../homeBoxApp/api';
import { createFakeHomeApp } from '../homeBoxApp/fake';
import {
  type HomeEditorChoices,
  type HomeRuleForm,
  homeBlankDo,
  homeBlankIf,
  homeDraftRefusal,
  homeEditorChoices,
  homeEditorRooms,
  homeNewRuleForm,
  homeRuleEditorWords,
  homeRuleFormOf,
  homeRuleInput,
  homeSceneFormOf,
  homeSceneInput,
  homeSceneSetsNow,
  homeTestChoices,
  homeTestKey,
  homeTestOfKey,
} from './ruleEditor';

const NOW = new Date('2026-12-12T14:32:00+01:00');
const now = () => NOW;
const w = homeRuleEditorWords('en');

async function world(as: 'owner' | 'admin' | 'member' = 'owner') {
  const app = createFakeHomeApp({ as, now });
  const api = homeAppApi(() => app.session, now);
  const devices = (await api.call('devices', { limit: 200 })).rows;
  const rooms = (await api.call('overview', {})).floors.flatMap((f) => f.rooms);
  const scenes = (await api.call('scenes', { limit: 100 })).scenes;
  return { api, choices: homeEditorChoices(devices, rooms, scenes) };
}

/** The first writable number value of the made-up home: the kitchen ceiling's brightness. */
function dimmer(choices: HomeEditorChoices) {
  const v = choices.value('kitchen-ceiling.level');
  if (v?.range?.kind !== 'number') throw new Error('no dimmer');
  return { ...v, range: v.range };
}

describe('the form and the rule the Home box keeps', () => {
  it('reads every part of a rule and gives it back unchanged', () => {
    for (const body of [
      RuleBody.parse(RULE_CALL_EXAMPLES['rules.draft'].input.body),
      RuleBody.parse(RULE_CALL_EXAMPLES['rules.save'].output.body),
    ]) {
      const form = homeRuleFormOf({ name: 'Hall', body, takesOver: [{ entity: 'automation.hall' }] });
      if (!form) throw new Error('steps read as a program');
      const out = homeRuleInput(form);
      expect(out.ok && out.input.body).toEqual(body);
      expect(out.ok && out.input.takesOver).toEqual(['automation.hall']);
    }
  });

  it('leaves a program to the Home box', () => {
    const body = RuleBody.parse(RULE_CALL_EXAMPLES.rule.output.body);
    expect(homeRuleFormOf({ name: 'Energy', body, takesOver: [] })).toBeNull();
  });

  it('says every day by leaving the days out', () => {
    const form: HomeRuleForm = {
      ...homeNewRuleForm(),
      name: 'Morning',
      when: [{ on: 'time', at: '07:00', days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] }],
      do: [{ do: 'wait', seconds: 60 }],
    };
    const out = homeRuleInput(form);
    expect(out.ok && out.input.body.kind === 'steps' && out.input.body.when[0]).toEqual({
      on: 'time',
      at: '07:00',
    });
  });

  it('marks each half-filled part where it is', () => {
    const form: HomeRuleForm = {
      ...homeNewRuleForm(),
      when: [{ on: 'every', minutes: 0 }],
      onlyIf: [{ if: 'any', of: [{ if: 'sun', is: 'up' }] }],
      do: [homeBlankDo('set'), homeBlankDo('scene')],
      until: { when: { on: 'value', value: null, test: null, forSeconds: null }, do: [] },
    };
    const out = homeRuleInput(form);
    expect(out.ok).toBe(false);
    if (out.ok) return;
    expect(out.problems.map((p) => `${p.at}:${p.why}`).sort()).toEqual(
      [
        'name:name',
        'when.0:minutes',
        'onlyIf.0:any_two',
        'do.0:pick_device',
        'do.1:pick_scene',
        'until.when:pick_value',
        'until.do:need_do',
      ].sort(),
    );
  });

  it('checks a value against its own range and whether it may be set', async () => {
    const { choices } = await world();
    const v = dimmer(choices);
    const set = (value: number) =>
      homeRuleInput(
        { ...homeNewRuleForm(), name: 'Dim', do: [{ do: 'set', device: v.device, control: v.word, value }] },
        { choices },
      );
    expect(set(v.range.max).ok).toBe(true);
    const out = set(v.range.max + v.range.step);
    expect(!out.ok && out.problems).toEqual([{ at: 'do.0', why: 'out_of_range' }]);
    const readOnly = choices.rooms
      .flatMap((r) => r.devices)
      .flatMap((d) => d.values)
      .find((x) => !x.writable);
    if (!readOnly) throw new Error('no read-only value');
    const ro = homeRuleInput(
      {
        ...homeNewRuleForm(),
        name: 'Nope',
        do: [{ do: 'set', device: readOnly.device, control: readOnly.word, value: true }],
      },
      { choices },
    );
    expect(!ro.ok && ro.problems[0]?.why).toBe('read_only');
  });

  it('offers only the tests a value can take, and maps each back', async () => {
    const { choices } = await world();
    const v = dimmer(choices);
    expect(homeTestChoices(v, w).map((c) => c.key)).toEqual(['above', 'below']);
    const onOff = choices.value('kitchen-ceiling.on');
    if (!onOff) throw new Error('no switch');
    for (const c of homeTestChoices(onOff, w)) expect(homeTestKey(homeTestOfKey(c.key, onOff))).toBe(c.key);
    // Reading rooms: every room keeps only values a test can read; setting rooms only writable ones.
    expect(
      homeEditorRooms(choices, 'set').every((r) => r.devices.every((d) => d.values.every((x) => x.writable))),
    ).toBe(true);
  });

  it('gives a blank condition of every kind', () => {
    for (const kind of ['value', 'time', 'sun', 'any'] as const) expect(homeBlankIf(kind).if).toBe(kind);
  });
});

describe('scenes', () => {
  it('fills from how the room is now, each value once', async () => {
    const { choices } = await world();
    const sets = homeSceneSetsNow(choices, 'kitchen');
    expect(sets.length).toBeGreaterThan(0);
    expect(sets.every((s) => s.device?.startsWith('kitchen'))).toBe(true);
    const form = { ...homeSceneFormOf(null, 'kitchen'), name: 'Now', sets };
    expect(homeSceneInput(form, { choices }).ok).toBe(true);
    const twice = homeSceneInput(
      { ...form, sets: [...sets, sets[0] ?? homeBlankDo('set')] as never },
      { choices },
    );
    expect(!twice.ok && twice.problems.at(-1)?.why).toBe('twice');
  });
});

describe('the made-up Home box drafts, saves and deletes as the contract says', () => {
  it('saves a new automation off, and a change keeps its rule', async () => {
    const { api, choices } = await world();
    const v = dimmer(choices);
    const form: HomeRuleForm = {
      ...homeNewRuleForm(),
      name: 'Evening light',
      when: [{ on: 'sun', event: 'sunset', offset: 15, days: [] }],
      do: [{ do: 'set', device: v.device, control: v.word, value: v.range.min }],
    };
    const input = homeRuleInput(form, { choices });
    if (!input.ok) throw new Error('form refused');
    const draft = RuleDraft.parse(await api.call('rules.draft', input.input));
    expect(draft.willBe).toBe('off');
    expect(draft.sets).toEqual([v.id]);
    const saved: RuleDetail = RuleDetailSchema.parse(await api.call('rules.save', { draft: draft.draft }));
    expect(saved.on).toBe(false);
    expect(saved.body).toEqual(input.input.body);
    // A draft is saved once.
    const again = await api.call('rules.save', { draft: draft.draft }).catch((e: unknown) => homeAppError(e));
    expect(again).toMatchObject({ code: 'not_found', what: 'draft' });
    const changed = homeRuleInput({ ...form, name: 'Evening lights' }, { rule: saved.rule, choices });
    if (!changed.ok) throw new Error('form refused');
    const second = RuleDraft.parse(await api.call('rules.draft', changed.input));
    expect(second.rule).toBe(saved.rule);
  });

  it('refuses a value out of its range in words that name it', async () => {
    const { api, choices } = await world();
    const v = dimmer(choices);
    const error = await api
      .call('rules.draft', {
        name: 'Too bright',
        body: {
          kind: 'steps',
          when: [{ on: 'start' }],
          onlyIf: [],
          do: [{ do: 'set', device: v.device, control: v.word, value: v.range.max + 1000 }],
          until: null,
        },
        takesOver: [],
      })
      .catch((e: unknown) => homeAppError(e));
    expect(error).toMatchObject({ code: 'out_of_range', value: v.id });
    expect(homeDraftRefusal(error as never, choices, w)).toContain(v.deviceName);
  });

  it('lets only owners and admins draft', async () => {
    const { api } = await world('member');
    const error = await api
      .call('scenes.draft', {
        name: 'X',
        room: null,
        sets: [{ device: 'kitchen-ceiling', control: 'on', value: true }],
      })
      .catch((e: unknown) => homeAppError(e));
    expect(error).toMatchObject({ code: 'not_allowed' });
  });

  it('saves a scene and deletes it, telling the automations that applied it', async () => {
    const { api, choices } = await world();
    const input = homeSceneInput(
      { name: 'Late', room: 'kitchen', sets: homeSceneSetsNow(choices, 'kitchen').slice(0, 2) },
      { choices },
    );
    if (!input.ok) throw new Error('form refused');
    const draft = SceneDraft.parse(await api.call('scenes.draft', input.input));
    const scene = SceneRow.parse(await api.call('scenes.save', { draft: draft.draft }));
    expect(scene.room).toBe('kitchen');
    const dinner = (await api.call('scenes', { room: 'kitchen' })).scenes.find((s) => s.name === 'Dinner');
    if (!dinner) throw new Error('no Dinner');
    const out = SceneDeleteOutput.parse(await api.call('scenes.delete', { scene: dinner.scene }));
    for (const rule of out.usedBy)
      expect((await api.call('rule', { rule })).problem).toEqual({
        problem: 'scene_gone',
        scene: dinner.scene,
      });
  });
});
