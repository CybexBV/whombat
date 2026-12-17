import { RulesLightingInput, type RulesWorkshopInput, StepsBody } from '@whombat/home-api/v2';
import {
  LIGHTING_EXAMPLES,
  LIGHTING_REFS,
  MOTION_TEMPLATE,
  NIGHT_LANDING_BODY,
  NIGHT_LANDING_BODY_BEFORE_2_32,
  NIGHT_LANDING_REPAIRED_BODY,
  OCCUPANCY_TEMPLATE_HOLD,
} from '@whombat/home-api/v2/examples';
import { expect, it } from 'vitest';
import { createFakeHomeApp } from './fake';

const rule = LIGHTING_REFS.landing;
const routine = { action: 'routine', rule } as const;
const draftInput = { name: 'Landing', takesOver: [], body: StepsBody.parse(NIGHT_LANDING_BODY) };

it('shows a real, repairable rule, makes only a draft and saves the exact review', async () => {
  const { session: s } = createFakeHomeApp({ as: 'admin', route: 'own_link', migration: 'not_started' });
  expect((await s.call('rules', {})).rules.find((r) => r.rule === rule)).toMatchObject({
    editable: true,
    on: true,
  });
  expect(await s.call('rules.lighting', { action: 'imports' })).toEqual({ status: 'imports', imports: null });
  const options = await s.call('rules.lighting', { action: 'options', device: 'landing-lamp', limit: 1 });
  if (options.status !== 'options' || !options.next) throw Error('missing light');
  expect(options.lights).toMatchObject([{ sets: 'level', stepMs: 100, floor: true }]);
  expect(
    await s.call('rules.lighting', { action: 'options', device: 'landing-lamp', after: options.next }),
  ).toMatchObject({ lights: [{ sets: 'switch' }], next: null });
  const before = await s.call('rules.lighting', routine);
  if (before.status !== 'routine') throw Error('missing routine');
  expect(before.routine.problems).toMatchObject([
    { why: 'stale', candidates: [{ value: 'landing-motion-2.presence' }] },
  ]);
  const input = RulesLightingInput.parse({ ...LIGHTING_EXAMPLES.repair.input, seen: before.routine.digest });
  expect(
    await s.call(
      'rules.lighting',
      RulesLightingInput.parse({ ...LIGHTING_EXAMPLES.notCandidate.input, seen: before.routine.digest }),
    ),
  ).toMatchObject({ why: 'not_candidate' });
  const result = await s.call('rules.lighting', input);
  if (result.status !== 'repair') throw Error(result.status);
  expect(result.draft.body).toEqual(NIGHT_LANDING_REPAIRED_BODY);
  expect(result.routine.problems).toEqual([]);
  expect(await s.call('rules.lighting', routine)).toEqual(before);
  const { draft } = result.draft;
  const reviewed = await s.call('rules.operations', { view: 'review', of: { of: 'draft', draft } });
  if (reviewed.status !== 'review') throw Error(reviewed.status);
  expect(reviewed.review).toMatchObject({
    accepts: true,
    effects: [{ operation: 'brightness' }, { operation: 'brightness', when: [{ guard: 'until' }] }],
  });
  await expect(s.call('rules.save', { draft })).rejects.toMatchObject({
    error: { code: 'invalid_input', paths: ['reviewed'] },
  });
  await expect(s.call('rules.save', { draft, reviewed: '0'.repeat(32) })).rejects.toMatchObject({
    code: 'expired',
  });
  expect(await s.call('rules.save', { draft, reviewed: reviewed.review.digest })).toMatchObject({
    rule,
    on: true,
    accepted: { named: true },
  });
  expect(await s.call('rules.lighting', routine)).toEqual({ status: 'routine', routine: result.routine });
  expect(await s.call('rules.lighting', input)).toMatchObject({ why: 'changed' });
});

it('refuses members and older callers, including an edit over a downgraded body', async () => {
  const old = createFakeHomeApp({ minor: 31 }).session;
  await expect(
    createFakeHomeApp({ as: 'member' }).session.call('rules.lighting', routine),
  ).rejects.toMatchObject({ code: 'not_allowed' });
  await expect(old.call('rules.lighting', routine)).rejects.toMatchObject({ code: 'unknown_call' });
  const detail = await old.call('rule', { rule });
  expect(detail.editable).toBe(false);
  expect(detail.body).toEqual(NIGHT_LANDING_BODY_BEFORE_2_32);
  await expect(old.call('rules.draft', { ...draftInput, rule, body: detail.body })).rejects.toMatchObject({
    code: 'unsupported_version',
  });
  await expect(old.call('rules.draft', draftInput)).rejects.toMatchObject({ code: 'invalid_input' });
  expect(
    await old.call('rules.workshop', { action: 'template', template: MOTION_TEMPLATE.template }),
  ).toEqual({ status: 'template', template: MOTION_TEMPLATE });
});

it('reviews the precision of a fade and refuses to save an unsupported step even switched off', async () => {
  const s = createFakeHomeApp().session;
  const body = StepsBody.parse(NIGHT_LANDING_BODY);
  const step = body.until?.do[0];
  if (step?.do !== 'set') throw Error('off step');
  step.transitionMs = 125;
  const { draft } = await s.call('rules.draft', { ...draftInput, body });
  const result = await s.call('rules.operations', { view: 'review', of: { of: 'draft', draft } });
  if (result.status !== 'review') throw Error('review');
  expect(result.review.accepts).toBe(false);
  expect(result.review.effects[1]?.issue).toMatchObject({
    problem: 'unsupported_option',
    option: 'transition_ms',
  });
  await expect(s.call('rules.save', { draft, reviewed: result.review.digest })).rejects.toMatchObject({
    error: { code: 'invalid_input', operation: { problem: 'unsupported_option', option: 'transition_ms' } },
  });
});

it('keeps the selected hold through workshop save, seasonal edit, and comparison', async () => {
  const s = createFakeHomeApp({ route: 'home_network' }).session;
  const template = MOTION_TEMPLATE.template;
  expect(await s.call('rules.workshop', { action: 'template', template })).toMatchObject({
    template: { hold: OCCUPANCY_TEMPLATE_HOLD },
  });
  const request = {
    action: 'instantiate',
    template,
    revision: 1,
    name: 'Kitchen',
    args: [
      { param: 'movement', value: { kind: 'source', value: 'kitchen-presence.present' } },
      { param: 'light', value: { kind: 'target', device: 'kitchen-island', control: 'on' } },
    ],
  } satisfies RulesWorkshopInput;
  expect(await s.call('rules.workshop', { ...request, hold: 7201 })).toMatchObject({
    review: null,
    problems: [{ param: null, why: 'out_of_range' }],
  });
  const instance = await s.call('rules.workshop', { ...request, hold: 180 });
  if (instance.status !== 'instance' || !instance.review || !instance.body) throw Error('instance');
  expect(instance.hold).toEqual({ seconds: 180, scope: 'device' });
  const saved = await s.call('rules.workshop', { action: 'instance.save', review: instance.review });
  if (saved.status !== 'saved' || saved.saved.what !== 'rule') throw Error('save');
  const id = saved.saved.rule;
  const body = StepsBody.parse(instance.body);
  body.onlyIf.push({ if: 'time', from: '00:00', to: '24:00', months: [3, 4, 5] });
  const { draft } = await s.call('rules.draft', { rule: id, name: 'Kitchen', body, takesOver: [] });
  const result = await s.call('rules.operations', { view: 'review', of: { of: 'draft', draft } });
  if (result.status !== 'review') throw Error('review');
  expect(await s.call('rules.save', { draft, reviewed: result.review.digest })).toMatchObject({
    on: false,
    body,
  });
  expect(await s.call('rules.lighting', { action: 'routine', rule: id })).toMatchObject({
    routine: {
      room: 'kitchen',
      problems: [],
      hold: instance.hold,
      guards: [{ kind: 'sun' }, { kind: 'season', months: [3, 4, 5] }],
    },
  });
  expect(await s.call('rules.lighting', { action: 'compare', a: rule, b: id })).toMatchObject({
    same: false,
    differences: expect.arrayContaining(['hold', 'guards', 'offSteps']),
  });
});

it('does not bypass fade precision through a household template', async () => {
  const s = createFakeHomeApp({ route: 'home_network' }).session;
  const body = StepsBody.parse(NIGHT_LANDING_BODY);
  const step = body.do[0];
  if (step?.do !== 'set') throw Error('on step');
  step.transitionMs = 125;
  const saved = await s.call('rules.workshop', {
    action: 'template.save',
    name: 'Winter',
    about: 'Evening',
    body,
    params: [],
  });
  if (saved.status !== 'saved' || saved.saved.what !== 'template') throw Error(saved.status);
  const input = {
    action: 'instantiate' as const,
    template: saved.saved.template,
    revision: 1,
    name: 'Evening',
    args: [],
  };
  expect(await s.call('rules.workshop', input)).toMatchObject({
    status: 'instance',
    review: null,
    problems: [{ param: null, why: 'not_controllable' }],
  });
  expect(await s.call('rules.workshop', { ...input, hold: 30 })).toMatchObject({
    review: null,
    problems: [{ param: null, why: 'unknown_param' }],
  });
});
