import {
  RuleBody,
  type RuleDetail,
  RuleDetail as RuleDetailSchema,
  RuleDraft,
  SceneDeleteOutput,
  SceneDraft,
  SceneRow,
} from '@whombat/home-api/v2';
import {
  CELLAR_BODY,
  FILM_NIGHT_SCENE,
  FILM_NIGHT_STEPS,
  FREEZER_BODY,
  MORNING_RADIO_SCENE,
  CALL_EXAMPLES as RULE_CALL_EXAMPLES,
} from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import { homeAppApi, homeAppError } from '../homeBoxApp/api';
import { createFakeHomeApp } from '../homeBoxApp/fake';
import { homeSceneMediaFormOf } from './mediaScene';
import {
  type HomeEditorChoices,
  type HomeRuleForm,
  homeBlankDo,
  homeBlankIf,
  homeBlankIncident,
  homeBlankWhen,
  homeDraftRefusal,
  homeEditorChoices,
  homeEditorRooms,
  homeFormProblemText,
  homeIncidentAlertsSpoken,
  homeIncidentWithChange,
  homeNewAlertAnswerId,
  homeNewIncidentKey,
  homeNewRuleForm,
  homeRuleAlerts,
  homeRuleEditorWords,
  homeRuleFormOf,
  homeRuleInput,
  homeRuleKinds,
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
  const people = (await api.call('people', {})).people;
  return { api, people, choices: homeEditorChoices(devices, rooms, scenes, people) };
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

  it('keeps a colour step made elsewhere, checked against its range', () => {
    const lamp = {
      id: 'lamp',
      name: 'Lamp',
      room: null,
      roomName: null,
      main: null,
      more: [],
      values: [
        {
          id: 'lamp.colour',
          name: 'Colour',
          reading: { kind: 'colour', hue: 30, saturation: 60 },
          writable: true,
          range: { kind: 'colour' },
        },
      ],
    } as unknown as Parameters<typeof homeEditorChoices>[0][number];
    const choices = homeEditorChoices([lamp]);
    // The editor still offers no colour picker.
    expect(homeEditorRooms(choices, 'set')).toEqual([]);
    const save = (value: { hue: number; saturation: number }) =>
      homeRuleInput(
        { ...homeNewRuleForm(), name: 'Warm', do: [{ do: 'set', device: 'lamp', control: 'colour', value }] },
        { choices },
      );
    expect(save({ hue: 30, saturation: 60 }).ok).toBe(true);
    const out = save({ hue: 400, saturation: 60 });
    expect(!out.ok && out.problems).toEqual([{ at: 'do.0', why: 'out_of_range' }]);
    const scene = homeSceneInput(
      {
        name: 'Evening',
        room: null,
        sets: [{ device: 'lamp', control: 'colour', value: { hue: 30, saturation: 60 } }],
      },
      { choices },
    );
    expect(scene.ok).toBe(true);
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

  // From 2.39 a scene may hold player steps: an edit keeps them exactly, whatever else it changes.
  it('keeps a scene’s player steps when it is renamed', () => {
    const form = homeSceneFormOf(FILM_NIGHT_SCENE as never, null);
    expect(form.media?.length).toBe(FILM_NIGHT_STEPS.length);
    const input = homeSceneInput({ ...form, name: 'Cinema' }, { minor: 39 });
    if (!input.ok) throw new Error('form refused');
    expect(input.input.name).toBe('Cinema');
    expect(input.input.media).toEqual(FILM_NIGHT_STEPS);
    expect(input.input.sets).toEqual(FILM_NIGHT_SCENE.sets);
  });

  it('takes a scene of player steps only, and still asks for something to do', () => {
    const radio = homeSceneFormOf(MORNING_RADIO_SCENE as never, null);
    const input = homeSceneInput(radio, { minor: 39 });
    expect(input.ok && input.input.sets).toEqual([]);
    expect(input.ok && input.input.media?.length).toBe(2);
    const empty = homeSceneInput({ ...radio, media: [] }, { minor: 39 });
    expect(!empty.ok && empty.problems.map((p) => p.why)).toEqual(['need_do']);
    // A scene without steps sends no `media` at all.
    const lamp = homeSceneInput(
      { name: 'Lamp', room: null, sets: FILM_NIGHT_SCENE.sets as never },
      { minor: 39 },
    );
    expect(lamp.ok && 'media' in lamp.input).toBe(false);
  });

  it('refuses player steps for a Home box below 2.39, and a step pinned to another room', () => {
    const form = {
      ...homeSceneFormOf(null, 'attic'),
      name: 'Film',
      media: homeSceneMediaFormOf(FILM_NIGHT_STEPS as never),
    };
    const older = homeSceneInput(form, { minor: 38 });
    expect(!older.ok && older.problems).toEqual([{ at: 'media', why: 'newer_home', media: 'newer_home' }]);
    const den = homeSceneInput({ ...form, room: 'den' }, { minor: 39 });
    expect(!den.ok && den.problems[0]).toMatchObject({ at: 'media.0', media: 'wrong_room' });
    expect(!den.ok && homeFormProblemText(den.problems[0] as never, w)).toBeTruthy();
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

describe('home modes, presence and messages (2.8)', () => {
  it('offers them only where the Home box speaks 2.8', () => {
    const older = homeRuleKinds(7);
    expect([...older.when, ...older.if, ...older.do]).not.toContain('mode');
    expect(older.do).not.toContain('notify');
    const now = homeRuleKinds(8);
    expect(now.when).toEqual(expect.arrayContaining(['mode', 'presence']));
    expect(now.ifOne).toEqual(expect.arrayContaining(['mode', 'presence']));
    expect(now.do).toEqual(expect.arrayContaining(['mode', 'notify']));
  });

  it('reads and gives back every new part', async () => {
    const { people } = await world();
    const mara = people[0]?.person ?? '';
    const body = RuleBody.parse({
      kind: 'steps',
      when: [
        { on: 'presence', who: 'everyone', change: 'leaves' },
        { on: 'mode', to: 'night' },
      ],
      onlyIf: [
        { if: 'mode', is: ['home'], guests: false },
        {
          if: 'any',
          of: [
            { if: 'presence', who: mara, is: 'away' },
            { if: 'sun', is: 'down' },
          ],
        },
      ],
      do: [
        { do: 'mode', to: 'away' },
        { do: 'notify', to: { people: [mara] }, title: 'Away', says: 'Everyone left.', urgent: false },
        { do: 'notify', to: { everyone: true }, title: 'Hi', says: 'Hello.', urgent: true },
      ],
      until: null,
    });
    const form = homeRuleFormOf({ name: 'Away', body, takesOver: [] });
    if (!form) throw new Error('read as a program');
    const out = homeRuleInput(form);
    expect(out.ok && out.input.body).toEqual(body);
  });

  it('says what a message still needs, and who isn’t on the Home box', async () => {
    const { choices } = await world();
    const form: HomeRuleForm = {
      ...homeNewRuleForm(),
      name: 'Tell',
      when: [{ on: 'presence', who: 'hp_nobodyhereatall', change: 'arrives' }],
      do: [{ ...homeBlankDo('notify'), everyone: false } as HomeRuleForm['do'][number]],
    };
    const out = homeRuleInput(form, { choices });
    expect(!out.ok && out.problems.map((p) => `${p.at}:${p.why}`).sort()).toEqual(
      ['when.0:pick_person', 'do.0:pick_people', 'do.0:title', 'do.0:message'].sort(),
    );
  });

  it('drafts a message to a person, naming them, and refuses one who isn’t there', async () => {
    const { api, people, choices } = await world();
    const person = people[0];
    if (!person) throw new Error('nobody');
    const form: HomeRuleForm = {
      ...homeNewRuleForm(),
      name: 'Last one out',
      when: [{ on: 'presence', who: 'everyone', change: 'leaves' }],
      do: [
        { do: 'mode', to: 'away' },
        {
          do: 'notify',
          everyone: false,
          people: [person.person],
          title: 'Away',
          says: 'Everyone left.',
          urgent: false,
        },
      ],
    };
    const input = homeRuleInput(form, { choices });
    if (!input.ok) throw new Error('form refused');
    const draft = RuleDraft.parse(await api.call('rules.draft', input.input));
    expect(draft.says).toContain(person.name);
    const gone = structuredClone(input.input);
    if (gone.body.kind === 'steps' && gone.body.do[1]?.do === 'notify')
      // An id of the right shape that nobody on the made-up home has.
      gone.body.do[1].to = {
        people: [`${person.person.slice(0, -1)}${person.person.endsWith('q') ? 'r' : 'q'}`],
      };
    const error = await api.call('rules.draft', gone).catch((e: unknown) => homeAppError(e));
    expect(error).toMatchObject({ code: 'not_found', what: 'person' });
    expect(homeDraftRefusal(error as never, choices, w)).toBe(w.refused.person);
  });
});

describe('incident alerts and answers to them (2.30)', () => {
  // Invented: a greenhouse near frost, its own answers and a start on one of them; and the same shape in another
  // domain with other keys, roles, people and timing.
  const greenhouse = RuleBody.parse({
    kind: 'steps',
    when: [{ on: 'value', value: 'greenhouse-probe.temperature', test: { is: 'below', than: 2 }, for: 900 }],
    onlyIf: [],
    do: [
      {
        do: 'notify',
        to: { everyone: true },
        title: 'Greenhouse near frost',
        says: 'It reads below 2 °C.',
        urgent: true,
        incident: {
          key: 'greenhouse_frost',
          change: 'open',
          quiet: 'break_through',
          roles: ['admin', 'member'],
          minRole: 'member',
          actions: [
            { id: 'heater_on', label: 'Turn the heater on' },
            { id: 'leave_it', label: 'Leave it tonight', minRole: 'admin' },
          ],
          expiresInS: 5400,
        },
      },
    ],
    until: {
      when: { on: 'alert_answer', incident: 'greenhouse_frost', action: 'heater_on' },
      do: [
        { do: 'set', device: 'greenhouse-heater', control: 'on', value: true },
        {
          do: 'notify',
          to: { everyone: true },
          title: 'Greenhouse heater on',
          says: 'Someone turned it on.',
          urgent: false,
          incident: {
            key: 'greenhouse_frost',
            change: 'resolved',
            quiet: 'respect',
            minRole: 'member',
            actions: [],
            expiresInS: 600,
          },
        },
      ],
    },
  });
  const cupboard = RuleBody.parse({
    kind: 'steps',
    when: [
      { on: 'value', value: 'rack-sensor.temperature', test: { is: 'above', than: 35 } },
      { on: 'alert_answer', incident: 'rack.heat', action: 'acknowledge' },
    ],
    onlyIf: [{ if: 'time', from: '08:00', to: '18:00' }],
    do: [
      { do: 'set', device: 'rack-fan', control: 'on', value: true },
      {
        do: 'notify',
        to: { people: ['hp_cupboardkeeperaa'] },
        title: 'Cupboard warm',
        says: 'Above 35 °C.',
        urgent: false,
        incident: {
          key: 'rack.heat',
          change: 'update',
          quiet: 'respect',
          minRole: 'admin',
          actions: [],
          expiresInS: 60,
        },
      },
    ],
    until: null,
  });
  const formOf = (body: RuleBody) => {
    const form = homeRuleFormOf({ name: 'Alert', body, takesOver: [] });
    if (!form) throw new Error('read as a program');
    return form;
  };
  const problemsOf = (form: HomeRuleForm) => {
    const out = homeRuleInput(form);
    return out.ok ? [] : out.problems.map((p) => `${p.at}:${p.why}`);
  };

  it('offers alerts and answer starts only where the Home box speaks 2.30', () => {
    expect(homeRuleKinds(29).when).not.toContain('alert_answer');
    expect(homeRuleKinds(29).do).toContain('notify');
    expect(homeRuleKinds(30).when).toContain('alert_answer');
    expect(homeIncidentAlertsSpoken(29)).toBe(false);
    expect(homeIncidentAlertsSpoken(30)).toBe(true);
    expect(homeIncidentAlertsSpoken(null)).toBe(false);
  });

  it('reads every part of an alert and gives it back unchanged, leaving out only what was left out', () => {
    for (const body of [greenhouse, cupboard, RuleBody.parse(FREEZER_BODY), RuleBody.parse(CELLAR_BODY)]) {
      const out = homeRuleInput(formOf(body));
      expect(out.ok && out.input.body).toEqual(body);
    }
    // No role narrowing and no answer's least role stand in where the rule had none.
    const back = homeRuleInput(formOf(cupboard));
    const step = back.ok && back.input.body.kind === 'steps' ? back.input.body.do[1] : null;
    expect(step?.do === 'notify' && step.incident && 'roles' in step.incident).toBe(false);
  });

  it('keeps a plain message’s form as it was before alerts', () => {
    const form = homeRuleFormOf({
      name: 'Plain',
      body: RuleBody.parse({
        kind: 'steps',
        when: [{ on: 'start' }],
        onlyIf: [],
        do: [{ do: 'notify', to: { everyone: true }, title: 'Up', says: 'The box started.', urgent: false }],
        until: null,
      }),
      takesOver: [],
    });
    expect(form?.do[0] && 'incident' in form.do[0]).toBe(false);
    const out = form ? homeRuleInput(form) : null;
    const step = out?.ok && out.input.body.kind === 'steps' ? out.input.body.do[0] : null;
    expect(step && 'incident' in step).toBe(false);
  });

  it('builds an alert and a start on its answer from scratch, without the assistant', () => {
    const notify = {
      ...homeBlankDo('notify'),
      title: 'Freezer warm',
      says: 'Above −15 °C.',
      urgent: true,
    } as Extract<HomeRuleForm['do'][number], { do: 'notify' }>;
    let form: HomeRuleForm = { ...homeNewRuleForm(), name: 'Freezer', do: [notify] };
    const incident = homeBlankIncident(form, notify.title);
    expect(incident).toMatchObject({ key: 'freezer_warm', change: 'open', quiet: 'respect', actions: [] });
    form = { ...form, do: [{ ...notify, incident }] };
    const answer = { id: homeNewAlertAnswerId(form), label: 'Door is shut', minRole: 'admin' as const };
    form = {
      ...form,
      do: [{ ...notify, incident: { ...incident, quiet: 'break_through', actions: [answer] } }],
    };
    // A new start on an answer takes the first alert there is, acknowledged.
    const start = homeBlankWhen('alert_answer', form);
    expect(start).toEqual({ on: 'alert_answer', incident: 'freezer_warm', action: 'acknowledge' });
    form = {
      ...form,
      when: [...form.when, { on: 'alert_answer', incident: 'freezer_warm', action: answer.id }],
    };
    const out = homeRuleInput(form);
    if (!out.ok) throw new Error(out.problems.map((p) => `${p.at}:${p.why}`).join());
    expect(RuleBody.parse(out.input.body)).toEqual(out.input.body);
    expect(out.input.body.kind === 'steps' && out.input.body.do[0]).toMatchObject({
      incident: { key: 'freezer_warm', quiet: 'break_through', actions: [answer], expiresInS: 3600 },
    });
    // Without a form there is no alert to take, so the person picks one.
    expect(homeBlankWhen('alert_answer')).toEqual({ on: 'alert_answer', incident: null, action: null });
  });

  it('makes keys and answer ids that are once in the rule and fit the contract', () => {
    const form = formOf(greenhouse);
    expect(homeNewIncidentKey(form, 'Greenhouse frost')).toBe('greenhouse_frost_2');
    expect(homeNewIncidentKey(form, 'Kühlhaus ±0 °C!')).toBe('kuhlhaus_0_c');
    expect(homeNewIncidentKey(form, '❄️')).toBe('alert');
    expect(homeNewIncidentKey(form, 'x'.repeat(200))).toMatch(/^[a-z0-9][a-z0-9_.:-]{0,63}$/);
    const taken = { ...form, do: [...form.do] };
    expect(homeNewAlertAnswerId(taken)).toBe('answer_1');
    const one = homeRuleFormOf({
      name: 'x',
      body: RuleBody.parse({
        ...greenhouse,
        do: [
          {
            ...(greenhouse.kind === 'steps' ? greenhouse.do[0] : {}),
            incident: {
              key: 'a',
              change: 'open',
              quiet: 'respect',
              minRole: 'member',
              actions: [{ id: 'answer_1', label: 'One' }],
              expiresInS: 60,
            },
          },
        ],
        until: null,
      }),
      takesOver: [],
    });
    expect(one && homeNewAlertAnswerId(one)).toBe('answer_2');
  });

  it('lists each alert once, by its first message, with the answers its open and updated messages offer', () => {
    const alerts = homeRuleAlerts(formOf(greenhouse));
    expect(alerts).toEqual([
      {
        key: 'greenhouse_frost',
        title: 'Greenhouse near frost',
        answerable: true,
        answers: [
          { id: 'acknowledge', label: null },
          { id: 'heater_on', label: 'Turn the heater on' },
          { id: 'leave_it', label: 'Leave it tonight' },
        ],
      },
    ]);
    // An alert that is only ever resolved offers no answer, so no start can wait for one.
    const form = formOf(greenhouse);
    const resolvedOnly = { ...form, do: form.until?.do ?? [], until: null };
    expect(homeRuleAlerts(resolvedOnly)).toMatchObject([{ answerable: false, answers: [] }]);
  });

  it('says what keeps an alert from being kept, at its field', () => {
    const form = formOf(greenhouse);
    const step = form.do[0] as Extract<HomeRuleForm['do'][number], { do: 'notify' }>;
    const incident = step.incident;
    if (!incident) throw new Error('no alert');
    const withStep = (patch: Partial<typeof step>) => ({ ...form, do: [{ ...step, ...patch }] });
    const withAlert = (patch: Partial<typeof incident>) => withStep({ incident: { ...incident, ...patch } });
    // Only an urgent message breaks through quiet hours.
    expect(problemsOf(withStep({ urgent: false }))).toEqual(['do.0.incident.quiet:break_through']);
    // Roles narrow only a message to everyone.
    expect(problemsOf(withStep({ everyone: false, people: ['hp_cupboardkeeperaa'] }))).toEqual([
      'do.0.incident.roles:roles_named',
    ]);
    expect(problemsOf(withAlert({ roles: [] }))).toEqual(['do.0.incident.roles:pick_roles']);
    expect(problemsOf(withAlert({ change: 'resolved' }))).toContain('do.0.incident.actions:answers_resolved');
    expect(problemsOf(withAlert({ actions: [{ id: 'heater_on', label: '  ', minRole: null }] }))).toEqual([
      'do.0.incident.actions.0:answer_label',
    ]);
    expect(
      problemsOf(withAlert({ actions: [{ id: 'heater_on', label: 'x'.repeat(33), minRole: null }] })),
    ).toEqual(['do.0.incident.actions.0:answer_label']);
    expect(
      problemsOf(
        withAlert({
          actions: [
            { id: 'heater_on', label: 'On', minRole: null },
            { id: 'heater_on', label: 'Again', minRole: null },
          ],
        }),
      ),
    ).toEqual(['do.0.incident.actions.1:twice']);
    expect(
      problemsOf(withAlert({ actions: [{ id: 'acknowledge', label: 'Seen', minRole: null }] })),
    ).toContain('do.0.incident.actions.0:twice');
    const four = ['a', 'b', 'c', 'd'].map((id) => ({ id, label: id, minRole: null }));
    expect(problemsOf(withAlert({ actions: four }))).toContain('do.0.incident.actions:too_many');
    for (const expiresInS of [59, 86_401, 90.5, null])
      expect(problemsOf(withAlert({ expiresInS }))).toEqual(['do.0.incident.expiresInS:expiry']);
    expect(problemsOf(withAlert({ key: 'Not a key' }))).toEqual(['do.0.incident.key:pick_alert']);
    for (const p of ['break_through', 'roles_named', 'pick_roles', 'answer_label', 'expiry'] as const)
      expect(homeFormProblemText({ at: 'do.0', why: p }, w)).toBeTruthy();
  });

  it('starts only on an answer one of the rule’s own alerts offers', () => {
    const form = formOf(greenhouse);
    const until = form.until;
    if (!until) throw new Error('no undo');
    const withUntil = (incident: string | null, action: string | null) => ({
      ...form,
      until: { ...until, when: { on: 'alert_answer' as const, incident, action } },
    });
    expect(problemsOf(withUntil('greenhouse_frost', 'acknowledge'))).toEqual([]);
    expect(problemsOf(withUntil(null, null))).toEqual(['until.when:pick_alert']);
    expect(problemsOf(withUntil('greenhouse_frost', null))).toEqual(['until.when:pick_answer']);
    // Another rule's alert, or an answer nobody is offered, can never start it.
    expect(problemsOf(withUntil('cellar_leak', 'close_valve'))).toEqual(['until.when:pick_answer']);
    expect(problemsOf(withUntil('greenhouse_frost', 'close_valve'))).toEqual(['until.when:pick_answer']);
    // Once the alert's answers are gone (it only resolves now), its answer can't start anything.
    const step = form.do[0] as Extract<HomeRuleForm['do'][number], { do: 'notify' }>;
    if (!step.incident) throw new Error('no alert');
    const resolvedOnly = {
      ...withUntil('greenhouse_frost', 'heater_on'),
      do: [{ ...step, incident: homeIncidentWithChange(step.incident, 'resolved') }],
    };
    expect(homeIncidentWithChange(step.incident, 'resolved').actions).toEqual([]);
    expect(problemsOf(resolvedOnly)).toEqual(['until.when:pick_answer']);
    // A start among others is told at its own place.
    const second = {
      ...form,
      when: [...form.when, { on: 'alert_answer' as const, incident: 'x', action: 'y' }],
    };
    expect(problemsOf(second)).toEqual(['when.1:pick_answer']);
  });
});
