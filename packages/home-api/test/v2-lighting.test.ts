import { describe, expect, it } from 'vitest';
import {
  CALL_EXAMPLES,
  LIGHT_OPTIONS,
  LIGHTING_CALL_EXAMPLES,
  LIGHTING_EXAMPLES,
  LIGHTING_REFS,
  LIGHTING_REFUSED,
  MOTION_TEMPLATE,
  NIGHT_LANDING_BODY,
  NIGHT_LANDING_BODY_BEFORE_2_32,
  NIGHT_LANDING_REPAIRED,
  NIGHT_LANDING_ROUTINE,
  NIGHT_LANDING_SEASON,
  OCCUPANCY_TEMPLATE_HOLD,
  OPERATION_REVIEW_EXAMPLES,
  WORKSHOP_EXAMPLES,
} from '../src/v2/examples.js';
import {
  answerForMinor,
  askerRefusal,
  errorForMinor,
  HOME_API,
  HOME_CALL_NAMES,
  HOME_CALLS,
  HOME_CAMERAS_MINOR,
  HOME_LIGHTING_MINOR,
  type HomeAsker,
  type HomeError,
  type HomeLiveMessage,
  instantiateTemplate,
  LIGHTING_FIELDS,
  LightingGap,
  LightingImport,
  LightingImports,
  LightingProblem,
  LightOptionsRow,
  lightingOffered,
  liveForMinor,
  OperationRefusal,
  RuleDetail,
  RuleDo,
  RuleIf,
  RulesLightingInput,
  RulesLightingOutput,
  RulesOperationsOutput,
  RulesWorkshopOutput,
  readCall,
  ruleBodyMinMinor,
  ruleEditableForMinor,
  ruleEditRefusal,
  setOptionProblems,
  type TemplateArg,
  templateHoldEditRefusal,
  timeIfProblems,
  type WorkshopTemplate,
} from '../src/v2/index.js';

const CALL = 'rules.lighting';
const person = (role: 'owner' | 'admin' | 'member'): HomeAsker => ({ who: 'person', role });
const BEFORE = HOME_LIGHTING_MINOR - 1;
const SEASON = { if: 'time', from: '00:00', to: '24:00', months: NIGHT_LANDING_SEASON } as const;
const SET = { do: 'set', device: 'landing-lamp', control: 'brightness', value: 60 } as const;
const DRAFT = { name: 'Landing at night', body: NIGHT_LANDING_BODY, takesOver: [] } as const;
const ok = (schema: { safeParse(v: unknown): { success: boolean } }, value: unknown) =>
  schema.safeParse(value).success;
const json = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

describe('Home API 2.32: lighting routines', () => {
  it('is minor 32, and below it rules.lighting is unknown', () => {
    expect(HOME_LIGHTING_MINOR).toBe(32);
    expect(HOME_LIGHTING_MINOR).toBe(HOME_CAMERAS_MINOR + 1);
    expect(HOME_API.major).toBe(2);
    expect(HOME_API.minor).toBeGreaterThanOrEqual(HOME_LIGHTING_MINOR);
    expect(HOME_CALL_NAMES.filter((n) => HOME_CALLS[n].since === HOME_LIGHTING_MINOR)).toEqual([CALL]);
    const { input } = LIGHTING_CALL_EXAMPLES[CALL];
    expect(readCall('home_box', CALL, input, BEFORE, HOME_API.minor)).toEqual({
      ok: false,
      error: { code: 'unknown_call', call: CALL },
    });
    expect(readCall('home_box', CALL, input, HOME_API.minor, BEFORE).ok).toBe(false);
    expect(readCall('home_box', CALL, input, 32, 32).ok).toBe(true);
    expect(readCall('whombat', CALL, input, 32, 32).ok).toBe(false);
    expect(CALL_EXAMPLES[CALL]).toBe(LIGHTING_CALL_EXAMPLES[CALL]);
    // An app offers none of it to an older Home box, whose strict schema would refuse it.
    expect(lightingOffered(BEFORE)).toBe(false);
    expect(lightingOffered(HOME_LIGHTING_MINOR)).toBe(true);
    expect(lightingOffered(Number.NaN)).toBe(false);
  });

  it('lets owners and admins ask, never a member, a screen or an assistant', () => {
    for (const role of ['owner', 'admin'] as const) expect(askerRefusal(CALL, person(role))).toBeNull();
    const refused = { code: 'not_allowed', need: 'admin' };
    expect(askerRefusal(CALL, person('member'))).toEqual(refused);
    expect(askerRefusal(CALL, { who: 'screen', jobs: ['screens'] })).toEqual(refused);
    expect(askerRefusal(CALL, { who: 'agent', role: 'owner', jobs: ['agents', 'screens'] })).toEqual(refused);
    expect(HOME_CALLS[CALL].changes).toBe('home_records');
  });

  it('reads every example both ways', () => {
    for (const [name, { input, output }] of Object.entries({
      ...LIGHTING_EXAMPLES,
      routine: LIGHTING_CALL_EXAMPLES[CALL],
    })) {
      expect(readCall('home_box', CALL, input, 32, 32).ok, name).toBe(true);
      const read = RulesLightingOutput.parse(json(output));
      expect(json(RulesLightingOutput.parse(json(read))), name).toEqual(json(output));
    }
  });

  it('refuses each input it can’t take before anything reads it', () => {
    for (const { call, input, why } of LIGHTING_REFUSED) {
      const read = readCall('home_box', call, input, HOME_API.minor, HOME_API.minor);
      expect(read.ok, why).toBe(false);
      if (!read.ok) expect(read.error.code, why).toBe('invalid_input');
    }
    // What each refusal changed is the only reason: the same inputs without it are taken.
    const takes = (call: 'rules.draft' | 'rules.workshop' | 'rules.lighting', input: unknown) =>
      readCall('home_box', call, input, HOME_API.minor, HOME_API.minor).ok;
    expect(takes('rules.draft', DRAFT)).toBe(true);
    expect(
      takes('rules.draft', {
        ...DRAFT,
        body: { ...NIGHT_LANDING_BODY, do: [{ ...SET, value: 0, minLevel: 10 }] },
      }),
    ).toBe(true);
    expect(
      takes('rules.draft', {
        ...DRAFT,
        body: { ...NIGHT_LANDING_BODY, do: [{ ...SET, value: 10, minLevel: 10 }] },
      }),
    ).toBe(true);
    expect(
      takes('rules.draft', {
        ...DRAFT,
        body: { ...NIGHT_LANDING_BODY, do: [{ ...SET, transitionMs: 3_600_000 }] },
      }),
    ).toBe(true);
    expect(
      takes('rules.workshop', {
        action: 'instantiate',
        template: 'hk_occupancylowlite',
        revision: 1,
        name: 'Landing',
        args: [],
        hold: 600,
      }),
    ).toBe(true);
    expect(takes('rules.lighting', LIGHTING_EXAMPLES.repair.input)).toBe(true);
    expect(takes('rules.lighting', { action: 'options', limit: 64 })).toBe(true);
  });
});

describe('seasons and whole days in the engine’s own time condition', () => {
  it('takes months on any window, and a whole day only from midnight with days or months', () => {
    expect(ok(RuleIf, SEASON)).toBe(true);
    expect(ok(RuleIf, { if: 'time', from: '17:00', to: '23:00', months: [11, 12] })).toBe(true);
    expect(ok(RuleIf, { if: 'time', from: '22:00', to: '06:00', months: [12] })).toBe(true);
    expect(ok(RuleIf, { if: 'time', from: '00:00', to: '24:00', days: ['sat', 'sun'] })).toBe(true);
    expect(ok(RuleIf, { if: 'any', of: [SEASON, { if: 'time', from: '17:00', to: '23:00' }] })).toBe(true);
    expect(ok(RuleIf, { if: 'time', from: '00:00', to: '24:00' })).toBe(false);
    expect(ok(RuleIf, { if: 'time', from: '24:00', to: '06:00', months: [1] })).toBe(false);
    expect(ok(RuleIf, { if: 'time', from: '00:00', to: '24:00', months: [] })).toBe(false);
    expect(ok(RuleIf, { if: 'time', from: '00:00', to: '24:00', months: [3, 3] })).toBe(false);
    expect(ok(RuleIf, { if: 'time', from: '00:00', to: '24:00', months: [0] })).toBe(false);
    expect(ok(RuleIf, { if: 'time', from: '00:00', to: '24:00', months: [1.5] })).toBe(false);
    expect(timeIfProblems({ from: '06:00', to: '24:00', months: [1] })).toEqual(['from']);
    expect(timeIfProblems({ from: '00:00', to: '24:00' })).toEqual(['to']);
    expect(timeIfProblems({ from: '00:00', to: '23:59' })).toEqual([]);
  });

  it('fits a fade and a floor to a light’s value, and nothing else', () => {
    expect(ok(RuleDo, { ...SET, transitionMs: 0 })).toBe(true);
    expect(
      ok(RuleDo, { do: 'set', device: 'landing-lamp', control: 'on', value: false, transitionMs: 800 }),
    ).toBe(true);
    const colour = {
      do: 'set',
      device: 'attic-strip',
      control: 'colour',
      value: { hue: 30, saturation: 80 },
    };
    expect(ok(RuleDo, { ...colour, transitionMs: 800 })).toBe(true);
    expect(ok(RuleDo, { ...colour, minLevel: 10 })).toBe(false);
    expect(ok(RuleDo, { ...SET, transitionMs: -1 })).toBe(false);
    expect(ok(RuleDo, { ...SET, minLevel: 101 })).toBe(false);
    expect(ok(RuleDo, { do: 'run', scene: 'hs_eveningaaaaaaaaa', transitionMs: 500 })).toBe(false);
    expect(setOptionProblems({ value: 0, minLevel: 10 })).toEqual([]);
    expect(setOptionProblems({ value: 9, minLevel: 10 })).toEqual(['minLevel']);
    expect(setOptionProblems({ value: true, minLevel: 1 })).toEqual(['minLevel']);
    expect(setOptionProblems({ value: 'reading', transitionMs: 100 })).toEqual(['transitionMs']);
    expect(setOptionProblems({ value: 'reading', transitionMs: 100, minLevel: 5 })).toEqual([
      'transitionMs',
      'minLevel',
    ]);
  });
});

describe('older apps read seasons and light options without them, and can’t change them', () => {
  const row = CALL_EXAMPLES.rule.output;
  const lastRun = { ...row.lastRun, outcome: 'not_met', notMet: { onlyIf: SEASON, reading: null } } as const;
  const detail = RuleDetail.parse(
    json({
      ...row,
      kind: 'steps',
      body: NIGHT_LANDING_BODY,
      settings: [],
      runs: [lastRun],
      lastRun,
      editable: true,
    }),
  );

  it('needs 2.32 to edit such a rule', () => {
    const homeBox = { major: 2, minor: HOME_LIGHTING_MINOR };
    expect(ruleBodyMinMinor(detail.body)).toBe(HOME_LIGHTING_MINOR);
    expect(ruleEditRefusal(detail.body, BEFORE, homeBox)).toEqual({
      code: 'unsupported_version',
      homeBox,
      whoMustUpdate: 'whombat',
    });
    expect(ruleEditRefusal(detail.body, HOME_LIGHTING_MINOR, homeBox)).toBeNull();
    expect(ruleEditableForMinor(detail.body, BEFORE)).toBe(false);
    const body = (value: unknown) => RuleDetail.shape.body.parse(json(value));
    const older = NIGHT_LANDING_BODY_BEFORE_2_32;
    expect(ruleBodyMinMinor(body(older))).toBeLessThan(HOME_LIGHTING_MINOR);
    const onlyInAny = {
      ...older,
      onlyIf: [{ if: 'any', of: [SEASON, { if: 'time', from: '17:00', to: '23:00' }] }],
    };
    expect(ruleBodyMinMinor(body(onlyInAny))).toBe(HOME_LIGHTING_MINOR);
    const fadeOut = { ...older, until: { ...older.until, do: [{ ...SET, value: 0, transitionMs: 4000 }] } };
    expect(ruleBodyMinMinor(body(fadeOut))).toBe(HOME_LIGHTING_MINOR);
  });

  it('reads the rule to 2.31 without months, fades and floor, read only, with no reason that is a season', () => {
    const heard = answerForMinor('rule', detail, BEFORE);
    expect(heard.body).toEqual(json(NIGHT_LANDING_BODY_BEFORE_2_32));
    expect(heard.editable).toBe(false);
    expect(heard.lastRun?.notMet).toBeNull();
    expect(heard.runs[0]?.notMet).toBeNull();
    expect(RuleDetail.safeParse(json(heard)).success).toBe(true);
    expect(JSON.stringify(heard)).not.toMatch(/months|transitionMs|minLevel|24:00/);
    expect(answerForMinor('rule', detail, HOME_LIGHTING_MINOR)).toBe(detail);
    // A rule with nothing of 2.32 is the same answer, untouched.
    const plain = RuleDetail.parse(
      json({ ...detail, body: NIGHT_LANDING_BODY_BEFORE_2_32, runs: [], lastRun: null }),
    );
    expect(answerForMinor('rule', plain, BEFORE)).toEqual(plain);
    expect(answerForMinor('rule', plain, BEFORE).editable).toBe(true);
  });

  it('leaves out a run’s season in a live message, and keeps any other reason', () => {
    const ran = { kind: 'rule_ran', rule: LIGHTING_REFS.landing, run: lastRun } as unknown as HomeLiveMessage;
    const heard = liveForMinor(ran, BEFORE) as Extract<HomeLiveMessage, { kind: 'rule_ran' }>;
    expect(heard.run.notMet).toBeNull();
    expect(liveForMinor(ran, HOME_LIGHTING_MINOR)).toBe(ran);
    const lux = { if: 'value', value: 'landing-lux.illuminance', test: { is: 'below', than: 30 } };
    const other = {
      ...ran,
      run: { ...lastRun, notMet: { onlyIf: lux, reading: null } },
    } as unknown as HomeLiveMessage;
    expect(liveForMinor(other, BEFORE)).toEqual(other);
  });

  it('hears a light option’s review problem as unknown_option, with the same option', () => {
    // The draft's brightness step, refused for its fade instead of its range.
    const review = json(OPERATION_REVIEW_EXAMPLES.draft.output) as unknown as {
      review: { effects: { issue: unknown }[] };
    };
    const issue = { problem: 'unsupported_option', option: 'transition_ms', range: null, blocks: true };
    review.review.effects[2] = { ...review.review.effects[2], issue };
    const output = RulesOperationsOutput.parse(review);
    const heard = answerForMinor('rules.operations', output, BEFORE) as unknown as typeof review;
    expect(heard.review.effects[2]?.issue).toEqual({ ...issue, problem: 'unknown_option' });
    expect(heard.review.effects[0]).toEqual(review.review.effects[0]);
    expect(answerForMinor('rules.operations', output, HOME_LIGHTING_MINOR)).toBe(output);

    const refusal = OperationRefusal.parse({
      problem: 'conflicting_options',
      at: 'actions[0]',
      operation: 'brightness',
      option: 'min_level',
      range: null,
      scene: null,
      review: LIGHTING_REFS.seen,
    });
    const error: HomeError = { code: 'invalid_input', paths: ['actions[0]'], operation: refusal };
    expect(errorForMinor(error, BEFORE, HOME_API)).toEqual({
      ...error,
      operation: { ...refusal, problem: 'unknown_option' },
    });
    expect(errorForMinor(error, HOME_LIGHTING_MINOR, HOME_API)).toBe(error);
  });

  it('refuses a season, a fade, a floor or a hold from an older app at its place', () => {
    const at = (call: 'rules.draft' | 'rules.workshop', input: unknown) =>
      readCall('home_box', call, input, BEFORE, 32);
    const refusedAt = (path: string) => ({ ok: false, error: { code: 'invalid_input', paths: [path] } });
    const older = NIGHT_LANDING_BODY_BEFORE_2_32;
    expect(at('rules.draft', DRAFT)).toEqual(refusedAt('body.onlyIf.1.months'));
    expect(
      at('rules.draft', {
        ...DRAFT,
        body: { ...older, onlyIf: [{ if: 'time', from: '00:00', to: '24:00', days: ['sat'] }] },
      }),
    ).toEqual(refusedAt('body.onlyIf.0.to'));
    expect(at('rules.draft', { ...DRAFT, body: { ...older, do: [{ ...SET, minLevel: 5 }] } })).toEqual(
      refusedAt('body.do.0.minLevel'),
    );
    expect(
      at('rules.draft', {
        ...DRAFT,
        body: { ...older, until: { ...older.until, do: [{ ...SET, value: 0, transitionMs: 900 }] } },
      }),
    ).toEqual(refusedAt('body.until.do.0.transitionMs'));
    expect(at('rules.workshop', { ...WORKSHOP_EXAMPLES.instantiate.input, hold: 600 })).toEqual(
      refusedAt('hold'),
    );
    const save = WORKSHOP_EXAMPLES['template.save'].input;
    expect(at('rules.workshop', { ...save, hold: OCCUPANCY_TEMPLATE_HOLD })).toEqual(refusedAt('hold'));
    // What 2.31 could always say is still taken.
    expect(at('rules.draft', { ...DRAFT, body: older }).ok).toBe(true);
    expect(at('rules.workshop', WORKSHOP_EXAMPLES.instantiate.input).ok).toBe(true);
    expect(readCall('home_box', 'rules.draft', DRAFT, 32, 32).ok).toBe(true);
  });
});

describe('a template’s manual override is a reviewed input', () => {
  const args = WORKSHOP_EXAMPLES.instantiate.input.args as readonly TemplateArg[];
  const plain = MOTION_TEMPLATE as unknown as WorkshopTemplate;
  const held = { ...plain, hold: OCCUPANCY_TEMPLATE_HOLD } as WorkshopTemplate;

  it('keeps the template’s own length, the person’s within bounds, or none at 0', () => {
    expect(instantiateTemplate(held, args)).toMatchObject({
      ok: true,
      hold: { seconds: 900, scope: 'device' },
    });
    expect(instantiateTemplate(held, args, 7200)).toMatchObject({
      ok: true,
      hold: { seconds: 7200, scope: 'device' },
    });
    expect(instantiateTemplate(held, args, 0)).toMatchObject({ ok: true, hold: null });
    expect(instantiateTemplate(held, args, 7201)).toEqual({
      ok: false,
      problems: [{ param: null, why: 'out_of_range' }],
    });
    expect(instantiateTemplate(plain, args, 600)).toEqual({
      ok: false,
      problems: [{ param: null, why: 'unknown_param' }],
    });
    // A template without one makes what it always made.
    expect(instantiateTemplate(plain, args)).not.toHaveProperty('hold');
  });

  it('keeps the default within its bounds, and an older app hears neither template nor review with it', () => {
    expect(ok(RulesWorkshopOutput, { status: 'template', template: held })).toBe(true);
    const outOfBounds = { ...held, hold: { ...OCCUPANCY_TEMPLATE_HOLD, seconds: 7201 } };
    expect(ok(RulesWorkshopOutput, { status: 'template', template: outOfBounds })).toBe(false);
    const template = RulesWorkshopOutput.parse({ status: 'template', template: held });
    expect(answerForMinor('rules.workshop', template, BEFORE)).toEqual({
      status: 'template',
      template: plain,
    });
    const instance = RulesWorkshopOutput.parse({
      ...WORKSHOP_EXAMPLES.instantiate.output,
      hold: { seconds: 900, scope: 'device' },
    });
    expect(answerForMinor('rules.workshop', instance, BEFORE)).toEqual(
      RulesWorkshopOutput.parse(WORKSHOP_EXAMPLES.instantiate.output),
    );
    expect(answerForMinor('rules.workshop', instance, HOME_LIGHTING_MINOR)).toBe(instance);
    // Nor can it save over a template with one, which would drop it.
    const homeBox = { major: 2, minor: HOME_LIGHTING_MINOR };
    expect(templateHoldEditRefusal(held, BEFORE, homeBox)).toEqual({
      code: 'unsupported_version',
      homeBox,
      whoMustUpdate: 'whombat',
    });
    expect(templateHoldEditRefusal(held, HOME_LIGHTING_MINOR, homeBox)).toBeNull();
    expect(templateHoldEditRefusal(plain, BEFORE, homeBox)).toBeNull();
    expect(
      ok(RulesWorkshopOutput, {
        ...WORKSHOP_EXAMPLES.instantiate.output,
        hold: { seconds: 0, scope: 'device' },
      }),
    ).toBe(false);
  });
});

describe('routines, problems and repairs say only what holds', () => {
  const problem = LightingProblem.parse(NIGHT_LANDING_ROUTINE.problems[0]);

  it('offers candidates only where other equipment fixes it, never the value itself', () => {
    expect(ok(LightingProblem, problem)).toBe(true);
    expect(ok(LightingProblem, { ...problem, route: 'R2' })).toBe(false);
    expect(ok(LightingProblem, { ...problem, candidates: [{ value: problem.value, name: 'Itself' }] })).toBe(
      false,
    );
    expect(
      ok(LightingProblem, { ...problem, candidates: [...problem.candidates, ...problem.candidates] }),
    ).toBe(false);
    const split = { ...problem, value: null, why: 'split_quiet', route: 'B2', candidates: [] };
    expect(ok(LightingProblem, split)).toBe(true);
    expect(ok(LightingProblem, { ...split, route: 'R4' })).toBe(false);
    const option = {
      ...problem,
      slot: 'light',
      value: 'attic-spots.brightness',
      why: 'option',
      option: 'transition_ms',
      candidates: [],
    };
    expect(ok(LightingProblem, option)).toBe(true);
    expect(ok(LightingProblem, { ...option, option: null })).toBe(false);
    expect(ok(LightingProblem, { ...option, slot: 'occupancy' })).toBe(false);
    expect(ok(LightingProblem, { ...problem, option: 'min_level' })).toBe(false);
    const scene = {
      ...problem,
      slot: 'scene',
      value: null,
      scene: 'hs_atticsceneaaaaaa',
      why: 'partial_scene',
      route: 'R5',
      candidates: [],
    };
    expect(ok(LightingProblem, scene)).toBe(true);
    expect(ok(LightingProblem, { ...scene, scene: null })).toBe(false);
  });

  it('says what each light takes as its driver reported it', () => {
    for (const row of LIGHT_OPTIONS) expect(ok(LightOptionsRow, row), row.value).toBe(true);
    const [level, onOff] = LIGHT_OPTIONS;
    expect(ok(LightOptionsRow, { ...level, device: 'attic-spots' })).toBe(false);
    expect(ok(LightOptionsRow, { ...level, stepMs: null })).toBe(false);
    expect(ok(LightOptionsRow, { ...level, maxTransitionMs: 250 })).toBe(false);
    expect(ok(LightOptionsRow, { ...level, maxTransitionMs: 60_000 })).toBe(true);
    expect(ok(LightOptionsRow, { ...level, minLevel: 80, maxLevel: 40 })).toBe(false);
    expect(ok(LightOptionsRow, { ...onOff, floor: true })).toBe(false);
    expect(ok(LightOptionsRow, { ...onOff, transition: 'unknown' })).toBe(false);
  });

  it('names why a rule isn’t a routine and why Bring in left one, never guessing', () => {
    expect(ok(LightingGap, { code: 'burst', route: 'R4', part: 'do', index: null })).toBe(true);
    expect(ok(LightingGap, { code: 'helper_state', route: 'R2', part: 'rule', index: null })).toBe(true);
    expect(ok(LightingGap, { code: 'helper_state', route: 'R2', part: 'rule', index: 0 })).toBe(false);
    expect(ok(LightingGap, { code: 'guessed', route: 'R4', part: 'do', index: 0 })).toBe(false);
    const [joined, routed, stays] = LIGHTING_EXAMPLES.imports.output.imports.items;
    for (const item of [joined, routed, stays]) expect(ok(LightingImport, item)).toBe(true);
    expect(ok(LightingImport, { ...joined, code: 'run_mode' })).toBe(false);
    expect(ok(LightingImport, { ...routed, route: null })).toBe(false);
    expect(ok(LightingImport, { ...routed, route: 'R5' })).toBe(false);
    expect(ok(LightingImport, { ...stays, route: 'R4' })).toBe(false);
    expect(ok(LightingImport, { ...stays, code: null })).toBe(false);
    const imports = LIGHTING_EXAMPLES.imports.output.imports;
    expect(ok(LightingImports, { ...imports, stays: 2 })).toBe(false);
  });

  it('repairs one value for one into a draft of the same rule, and refuses with the value', () => {
    const repair = LIGHTING_EXAMPLES.repair.input;
    const replace = (r: readonly { from: string; to: string }[]) =>
      ok(RulesLightingInput, { ...repair, replace: r });
    const [a] = repair.replace;
    expect(replace([{ from: a.from, to: a.from }])).toBe(false);
    expect(replace([a, { from: a.from, to: 'landing-motion-3.presence' }])).toBe(false);
    expect(replace([a, { from: 'landing-lux.illuminance', to: a.to }])).toBe(false);
    expect(replace([a, { from: 'landing-lux.illuminance', to: 'landing-lux-2.illuminance' }])).toBe(true);
    expect(ok(RulesLightingInput, { ...repair, seen: 'not-a-digest' })).toBe(false);
    const mapping = [a, { from: a.to, to: a.from }];
    expect(ok(RulesLightingInput, { ...LIGHTING_EXAMPLES.compare.input, mapping })).toBe(true);
    expect(ok(RulesLightingInput, { ...LIGHTING_EXAMPLES.compare.input, mapping: [a, a] })).toBe(false);

    const repaired = LIGHTING_EXAMPLES.repair.output;
    expect(ok(RulesLightingOutput, repaired)).toBe(true);
    expect(ok(RulesLightingOutput, { ...repaired, routine: { ...NIGHT_LANDING_REPAIRED, on: false } })).toBe(
      false,
    );
    expect(
      ok(RulesLightingOutput, { ...repaired, draft: { ...repaired.draft, rule: LIGHTING_REFS.attic } }),
    ).toBe(false);
    expect(ok(RulesLightingOutput, { ...repaired, differences: ['hold', 'hold'] })).toBe(false);
    const compared = LIGHTING_EXAMPLES.compare.output;
    expect(ok(RulesLightingOutput, { ...compared, same: true })).toBe(false);
    expect(ok(RulesLightingOutput, { ...compared, differences: ['colour'] })).toBe(false);
    expect(LIGHTING_FIELDS).toContain('hold');

    const changed = LIGHTING_EXAMPLES.changed.output;
    expect(ok(RulesLightingOutput, { ...changed, digest: null })).toBe(false);
    const notCandidate = LIGHTING_EXAMPLES.notCandidate.output;
    for (const why of ['in_use', 'not_in_routine', 'not_candidate'])
      expect(ok(RulesLightingOutput, { ...notCandidate, why, value: null }), why).toBe(false);
    expect(ok(RulesLightingOutput, { ...notCandidate, why: 'not_editable', value: null })).toBe(true);
  });

  it('carries no Home Assistant id, presence reading or value a step would set', () => {
    const text = JSON.stringify(LIGHTING_EXAMPLES) + JSON.stringify(LIGHTING_CALL_EXAMPLES);
    for (const word of ['automation.', 'binary_sensor.', 'light.', 'entity_id', '"reading"'])
      expect(text, word).not.toContain(word);
  });
});
