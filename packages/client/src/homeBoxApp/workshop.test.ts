import {
  instantiateTemplate,
  type RuleBody,
  type TemplateParam,
  templateSlotProblems,
} from '@whombat/home-api/v2';
import {
  CELLAR_BODY,
  FREEZER_BODY,
  LANDING_BODY,
  MOTION_TEMPLATE,
  NIGHT_LANDING_BODY,
  OCCUPANCY_TEMPLATE_HOLD,
  WORKSHOP_EXAMPLES,
} from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import { homeEditorChoices } from '../homeBox/ruleForm';
import {
  type HomeStepsBody,
  type HomeWorkshopDraft,
  type HomeWorkshopTemplate,
  homeWorkshopAnswerBlank,
  homeWorkshopArgs,
  homeWorkshopDeliveriesView,
  homeWorkshopDoText,
  homeWorkshopDraftsOf,
  homeWorkshopDryRunView,
  homeWorkshopHoldDraftOf,
  homeWorkshopHoldOf,
  homeWorkshopHoldView,
  homeWorkshopIfText,
  homeWorkshopNewDraft,
  homeWorkshopParams,
  homeWorkshopProblemText,
  homeWorkshopReviewedHoldText,
  homeWorkshopShown,
  homeWorkshopSkipView,
  homeWorkshopSlots,
  homeWorkshopTargets,
  homeWorkshopTemplateBody,
  homeWorkshopTemplateHoldText,
  homeWorkshopTemplateProblems,
  homeWorkshopWhenText,
} from './workshop';
import { homeWorkshopWords } from './workshopWords';

const body = JSON.parse(JSON.stringify(LANDING_BODY)) as HomeStepsBody;
const template = JSON.parse(JSON.stringify(MOTION_TEMPLATE)) as HomeWorkshopTemplate & {
  body: HomeStepsBody;
};

const choices = homeEditorChoices(
  [
    {
      id: 'landing-light',
      name: 'Landing light',
      room: 'landing',
      roomName: 'Landing',
      main: {
        id: 'landing-light.on',
        name: 'Light',
        reading: { kind: 'on', on: false },
        range: { kind: 'on' },
        writable: true,
      },
      more: [],
    },
    {
      id: 'landing-motion',
      name: 'Landing motion',
      room: 'landing',
      roomName: 'Landing',
      main: {
        id: 'landing-motion.present',
        name: 'Presence',
        reading: { kind: 'presence', present: false },
        writable: false,
      },
      more: [],
    },
    {
      id: 'hall-blind',
      name: 'Hall blind',
      room: 'hall',
      roomName: 'Hall',
      main: {
        id: 'hall-blind.position',
        name: 'Position',
        reading: { kind: 'number', value: 20, unit: '%' },
        range: { kind: 'number', min: 0, max: 100, step: 5, unit: '%' },
        writable: true,
      },
      more: [],
    },
  ] as never,
  [
    { id: 'landing', name: 'Landing' },
    { id: 'hall', name: 'Hall' },
  ],
);

describe('who sees the workshop', () => {
  it('is for owners and admins in their own session on 2.21, never through a Whombat', () => {
    const at = { may: true, minor: 21, open: true, route: 'home_network' };
    expect(homeWorkshopShown(at)).toBe(true);
    expect(homeWorkshopShown({ ...at, route: 'own_link' })).toBe(true);
    expect(homeWorkshopShown({ ...at, route: 'whombat' })).toBe(false);
    expect(homeWorkshopShown({ ...at, minor: 20 })).toBe(false);
    expect(homeWorkshopShown({ ...at, may: false })).toBe(false);
    expect(homeWorkshopShown({ ...at, open: false })).toBe(false);
  });
});

describe('making a template from an automation', () => {
  it('offers each typed field of each step, condition and start, and nothing inside text', () => {
    const slots = homeWorkshopSlots(body, { choices });
    expect(slots.map((s) => `${s.key}:${s.kind}`)).toEqual([
      'when.0.source:source',
      'when.0.for:duration',
      'do.0.target:target',
      'do.0.value:switch',
      'until_when.0.source:source',
      'until_when.0.for:duration',
      'until_do.0.target:target',
      'until_do.0.value:switch',
    ]);
    expect(slots.find((s) => s.key === 'do.0.target')?.current).toContain('Landing light');
  });

  it('turns explicit choices into parameters the Home box takes, and the same body comes back', () => {
    const slots = homeWorkshopSlots(body, { choices });
    const at = (key: string) => slots.find((s) => s.key === key) ?? (null as never);
    const light = homeWorkshopNewDraft(body, at('do.0.target'), 'a', { choices });
    const motion = homeWorkshopNewDraft(body, at('when.0.source'), 'b', { choices });
    const quiet = homeWorkshopNewDraft(body, at('until_when.0.for'), 'c', { choices });
    expect(light.ranges).toEqual(['on']);
    expect(motion.reads).toEqual(['presence']);
    expect([quiet.min, quiet.max]).toEqual([60, 3600]);
    const drafts: HomeWorkshopDraft[] = [
      { ...light, slots: ['do.0.target', 'until_do.0.target'] },
      { ...motion, slots: ['when.0.source', 'until_when.0.source'] },
      { ...quiet, name: 'Off after quiet for', required: false },
    ];
    const made = homeWorkshopParams(body, drafts);
    if (!made.ok) throw new Error(JSON.stringify(made.problems));
    expect(made.params.map((p) => [p.kind, p.param, p.at.length])).toEqual([
      ['target', 'landing-light', 2],
      ['source', 'landing-motion', 2],
      ['duration', 'off-after-quiet-for', 1],
    ]);
    expect(templateSlotProblems(body, made.params)).toEqual([]);
    const back = instantiateTemplate({ body, params: made.params }, [
      { param: 'landing-light', value: { kind: 'target', device: 'hall-blind', control: 'on' } },
      { param: 'landing-motion', value: { kind: 'source', value: 'hall-motion.present' } },
    ]);
    expect(back.ok && back.body.do[0]).toMatchObject({ device: 'hall-blind', control: 'on', value: true });
    expect(back.ok && back.body.until?.when).toMatchObject({ value: 'hall-motion.present', for: 120 });
  });

  it('says what keeps a template from saving', () => {
    const slots = homeWorkshopSlots(body, { choices });
    const draft = homeWorkshopNewDraft(body, slots[1] ?? (null as never), 'a', { choices });
    expect(homeWorkshopParams(body, [])).toMatchObject({ ok: false, problems: [{ problem: 'empty' }] });
    expect(homeWorkshopParams(body, [{ ...draft, min: 600, max: 60 }])).toMatchObject({
      ok: false,
      problems: [{ problem: 'duration', draft: 'a' }],
    });
    expect(
      homeWorkshopParams(body, [
        { ...draft, name: 'Quiet' },
        { ...draft, id: 'b', name: 'quiet', slots: ['until_when.0.for'] },
      ]),
    ).toMatchObject({ ok: false, problems: [{ problem: 'sameName', draft: 'b' }] });
    expect(homeWorkshopTemplateProblems(' ', 'x'.repeat(281))).toEqual(['name', 'about']);
    expect(homeWorkshopTemplateProblems('Landing', 'Follows movement')).toEqual([]);
  });

  it('reads a household template back into its choices', () => {
    const drafts = homeWorkshopDraftsOf(template, { choices });
    expect(drafts.map((d) => [d.param, d.kind, d.slots])).toEqual([
      ['movement', 'source', ['when.0.source', 'until_when.0.source']],
      ['light', 'target', ['do.0.target', 'until_do.0.target']],
      ['quiet', 'duration', ['until_when.0.for']],
    ]);
    const again = homeWorkshopParams(template.body, drafts);
    expect(again.ok && again.params).toEqual(template.params);
  });
});

describe('a template of an automation with alerts (2.30)', () => {
  const steps = (b: unknown) => JSON.parse(JSON.stringify(b)) as HomeStepsBody;

  it('leaves out starts on its answers, with a note, and refuses a rule only an answer starts', () => {
    const cellar = steps(CELLAR_BODY);
    const made = homeWorkshopTemplateBody(cellar);
    expect(made?.leftOut).toBe(true);
    expect(made?.body.until).toBeNull();
    expect(made?.body.do).toEqual(cellar.do);
    const freezer = steps(FREEZER_BODY);
    expect(homeWorkshopTemplateBody(freezer)).toEqual({ body: freezer, leftOut: false });
    expect(homeWorkshopTemplateBody(body)).toEqual({ body, leftOut: false });
    const onlyAnswers = { ...cellar, when: [cellar.until?.when] } as HomeStepsBody;
    expect(homeWorkshopTemplateBody(onlyAnswers)).toBeNull();
    const both = { ...cellar, when: [...cellar.when, ...(cellar.until ? [cellar.until.when] : [])] };
    expect(homeWorkshopTemplateBody(both)?.body.when).toEqual(cellar.when);
  });

  it('never offers the people of an alert narrowed to roles, and says each step and start in plain words', () => {
    const freezer = steps(FREEZER_BODY);
    const keys = homeWorkshopSlots(freezer, { choices }).map((s) => s.key);
    expect(keys).toContain('do.0.title');
    expect(keys).not.toContain('do.0.recipients');
    expect(keys).not.toContain('until_do.0.recipients');
    const cellar = steps(CELLAR_BODY);
    const slots = homeWorkshopSlots(cellar, { choices });
    expect(slots.map((s) => s.key)).toContain('do.0.recipients');
    expect(slots.find((s) => s.key === 'do.0.title')?.element).toContain('Water in the cellar');
    const answer = cellar.until?.when;
    if (!answer) throw new Error('no undo');
    const named = homeWorkshopWhenText(answer, { body: cellar as RuleBody });
    expect(named).toContain('Close the valve');
    expect(named).toContain('Water in the cellar');
    const seen = homeWorkshopWhenText({ ...answer, action: 'acknowledge' } as never, {
      body: cellar as RuleBody,
    });
    expect(seen).toContain('Water in the cellar');
    expect(seen).not.toBe(named);
    expect(homeWorkshopWhenText(answer)).toBe(homeWorkshopWords('en').describe.anAnswer);
    expect(homeWorkshopWhenText(answer, { body: cellar as RuleBody, locale: 'nl' })).toContain(
      'Close the valve',
    );
  });
});

describe('using a template', () => {
  it('leaves the home’s things for the person to pick and keeps optional choices as the template has them', () => {
    const [movement, light, quiet] = template.params as [TemplateParam, TemplateParam, TemplateParam];
    expect(homeWorkshopAnswerBlank(movement, template.body)).toEqual({ kind: 'source', value: null });
    expect(homeWorkshopAnswerBlank(light, template.body)).toEqual({ kind: 'target', value: null });
    expect(homeWorkshopAnswerBlank(quiet, template.body)).toBeNull();
    expect(
      homeWorkshopArgs(template, { movement: { kind: 'source', value: null }, light: null }),
    ).toMatchObject({
      missing: ['Movement sensor', 'Light'],
    });
    const done = homeWorkshopArgs(template, {
      movement: { kind: 'source', value: 'landing-motion.present' },
      light: { kind: 'target', value: 'landing-light.on' },
      quiet: { kind: 'duration', seconds: 120 },
    });
    expect(done).toMatchObject({ missing: [], problems: [] });
    expect(instantiateTemplate(template, done.args)).toEqual({ ok: true, body: LANDING_BODY });
    expect(
      homeWorkshopArgs(template, {
        movement: { kind: 'source', value: 'landing-motion.present' },
        light: { kind: 'target', value: 'landing-light.on' },
        quiet: { kind: 'duration', seconds: 7200 },
      }).problems,
    ).toEqual([{ param: 'quiet', why: 'out_of_range' }]);
  });

  it('offers only values of the kinds a choice allows', () => {
    const light = template.params[1] as Extract<TemplateParam, { kind: 'target' }>;
    const values = homeWorkshopTargets(light, choices).flatMap((r) =>
      r.devices.flatMap((d) => d.values.map((v) => v.id)),
    );
    expect(values).toEqual(['landing-light.on']);
  });
});

describe('checks before and after a run', () => {
  const o = { locale: 'en', now: new Date('2026-12-16T14:40:00+01:00'), timeZone: 'Europe/Amsterdam' };

  it('says what a dry run found, and that it sent nothing', () => {
    const dry = WORKSHOP_EXAMPLES.instantiate.output.dryRun;
    const view = homeWorkshopDryRunView(dry as never, LANDING_BODY as unknown as RuleBody, o);
    expect(view.acts).toBe(false);
    expect(view.conditions).toEqual([
      expect.objectContaining({ state: 'fails', reading: expect.stringContaining('12°') }),
    ]);
    expect(view.changes).toEqual([
      expect.objectContaining({ name: 'Landing light', expect: 'change', warn: false }),
    ]);
    expect(view.triggers[0]?.permitted).toBe(true);
    expect(view.sent).toBeTruthy();
    expect(view.messages).toEqual([]);
  });

  it('does not describe a schedule with no known next time as a change trigger', () => {
    const dry = {
      ...WORKSHOP_EXAMPLES.instantiate.output.dryRun,
      triggers: [{ when: { on: 'time', at: '06:45', days: ['mon'] }, next: null, permitted: true }],
    };
    const view = homeWorkshopDryRunView(dry as never, null, o);
    expect(view.triggers[0]?.text).toContain('06:45');
    expect(view.triggers[0]?.when).toBe('can’t tell now');
  });

  it('names each person a message reached, and why it didn’t reach the others', () => {
    const view = homeWorkshopDeliveriesView(WORKSHOP_EXAMPLES.deliveries.output as never, o);
    expect(view.messages[0]?.recipients.map((r) => [r.name, r.ok])).toEqual([
      ['Mara Okafor', true],
      ['Teo Lindqvist', false],
      ['Ines Rahman', false],
    ]);
    expect(view.messages[0]?.recipients[0]?.text).toContain('2');
  });

  it('says why each run was skipped', () => {
    const [notMet, missed] = WORKSHOP_EXAMPLES.skipped.output.skips;
    const first = homeWorkshopSkipView(notMet as never, null, o);
    expect(first.text).toContain('1');
    expect(first.text).toContain('10°');
    expect(homeWorkshopSkipView(missed as never, null, o).text).toContain('03:05');
    const rehearsed = { ...(missed as object), skip: { why: 'alarm_rehearsal' } };
    expect(homeWorkshopSkipView(rehearsed as never, null, o).text).toContain('only rehearsing');
  });

  it('speaks Dutch', () => {
    const view = homeWorkshopDryRunView(WORKSHOP_EXAMPLES.dry_run.output.dryRun as never, null, {
      ...o,
      locale: 'nl',
    });
    expect(view.headline).not.toBe(
      homeWorkshopDryRunView(WORKSHOP_EXAMPLES.dry_run.output.dryRun as never, null, o).headline,
    );
  });
});

describe('seasons, fades and manual overrides in the workshop (2.32)', () => {
  it('says a season, a whole day, a fade and a lowest level in a part’s line', () => {
    const body = NIGHT_LANDING_BODY as unknown as HomeStepsBody;
    const c = { locale: 'en' };
    expect(homeWorkshopIfText(body.onlyIf[1] as never, c)).toBe('From October to February');
    expect(homeWorkshopIfText({ if: 'time', from: '17:00', to: '23:00', months: [6, 7] }, c)).toBe(
      'Between 17:00 and 23:00 in June and July',
    );
    expect(homeWorkshopIfText({ if: 'time', from: '00:00', to: '24:00', days: ['sat', 'sun'] }, c)).toMatch(
      /^All day, /,
    );
    expect(homeWorkshopDoText(body.do[0] as never, c)).toContain('fading over 1.5 s, never below 10 %');
    expect(homeWorkshopIfText(body.onlyIf[1] as never, { locale: 'nl' })).toBe(
      'Van oktober tot en met februari',
    );
  });

  it('lets a whole day’s days be a choice, never its 00:00 to 24:00', () => {
    const slots = homeWorkshopSlots(NIGHT_LANDING_BODY as unknown as HomeStepsBody, { locale: 'en' });
    expect(
      slots.filter((s) => s.slot.part === 'onlyIf' && s.slot.index === 1).map((s) => s.slot.field),
    ).toEqual(['days']);
  });

  it('shows an override’s length, bounds and what the save keeps', () => {
    const hold = { ...OCCUPANCY_TEMPLATE_HOLD };
    const c = { locale: 'en' };
    expect(homeWorkshopHoldView(hold, undefined, c)).toMatchObject({
      unit: 'minutes',
      value: 15,
      min: 0,
      max: 120,
    });
    expect(homeWorkshopHoldView(hold, 90, c)).toMatchObject({ value: 1.5, problem: null });
    expect(homeWorkshopHoldView(hold, null, c)).toMatchObject({ value: null });
    expect(homeWorkshopHoldView(hold, null, c).problem).toMatch(/\w/);
    expect(homeWorkshopHoldView({ ...hold, seconds: 45, min: 30 }, undefined, c).unit).toBe('seconds');
    expect(homeWorkshopTemplateHoldText(hold, c)).toContain('15 min');
    expect(homeWorkshopReviewedHoldText(undefined, hold.name, c)).toBeNull();
    expect(homeWorkshopReviewedHoldText(null, hold.name, c)).toContain(hold.name);
    expect(
      homeWorkshopReviewedHoldText({ seconds: 1800, scope: 'rule' }, hold.name, { locale: 'nl' }),
    ).toContain('30 min');
    // Changing a template keeps its override exactly, in seconds where it isn't whole minutes.
    expect(homeWorkshopHoldOf(homeWorkshopHoldDraftOf(hold))).toEqual(hold);
    const odd = { ...hold, seconds: 45, min: 30, max: 90 };
    expect(homeWorkshopHoldOf(homeWorkshopHoldDraftOf(odd))).toEqual(odd);
    expect(homeWorkshopHoldOf({ ...homeWorkshopHoldDraftOf(hold), min: 30 })).toBeNull();
    expect(homeWorkshopHoldOf({ ...homeWorkshopHoldDraftOf(hold), name: ' ' })).toBeNull();
    expect(homeWorkshopHoldOf({ ...homeWorkshopHoldDraftOf(hold), max: 1441 })).toBeNull();
    // Its refusal names no choice: the override is no parameter.
    expect(homeWorkshopProblemText({ param: null, why: 'out_of_range' }, [], c)).not.toContain('“”');
  });
});
