import { describe, expect, it } from 'vitest';
import { HOME_MESSAGE_MAX_BYTES, homeJsonBytes } from '../src/sizes.js';
import {
  BATH_DRY_RUN,
  BATH_FLOW,
  CALL_EXAMPLES,
  EVENING_FLOW,
  FAN_SCRIPT,
  FLOW_CALL_EXAMPLES,
  FLOW_EXAMPLES,
  FLOW_REFS,
  FLOWS_REFUSED,
  WATER_SCRIPT,
} from '../src/v2/examples.js';
import {
  askerRefusal,
  errorForMinor,
  FLOW_BLOCK_STEPS_MAX,
  FLOW_CALL_SPECS,
  FLOW_DRY_RUN_STEPS_MAX,
  FLOW_MAX_BYTES,
  FLOW_PAGE_MAX,
  FLOW_PROBLEMS_MAX,
  FLOW_SCENES_MAX,
  FLOW_USED_BY_MAX,
  FLOW_WRITES_MAX,
  type FlowArg,
  FlowBody,
  FlowScript,
  type FlowStep,
  flowAdmission,
  flowAsSteps,
  flowDraftAnswer,
  flowExpand,
  flowRuleEditError,
  flowRulesCallError,
  flowSaveCheck,
  flowShapeIssues,
  flowStepAt,
  flowStepsView,
  flowsView,
  flowUndoCheck,
  HOME_API,
  HOME_CALL_NAMES,
  HOME_CALLS,
  HOME_FLOWS_MINOR,
  type HomeAsker,
  HomeError,
  RuleBody,
  RulesFlowsInput,
  RulesFlowsOutput,
  readCall,
  type ScriptLike,
  StepsBody,
  scriptCopy,
  scriptRemoveCheck,
  scriptSaveCheck,
  scriptShapeIssues,
} from '../src/v2/index.js';

const CALL = 'rules.flows';
const BEFORE = HOME_FLOWS_MINOR - 1;
const person = (role: 'owner' | 'admin' | 'member'): HomeAsker => ({ who: 'person', role });
const json = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const body = (over: Record<string, unknown>) => ({ ...json(BATH_FLOW), ...over });
const flowOk = (value: unknown) => FlowBody.safeParse(value).success;
/** The messages a refused body gives: the static problems by name. */
const why = (value: unknown) => {
  const read = FlowBody.safeParse(value);
  return read.success ? [] : read.error.issues.map((i) => i.message);
};
const WAIT = { do: 'wait', seconds: 5 } as const;
const SET = (device: string, value: unknown = true) => ({ do: 'set', device, control: 'on', value });
const SCRIPTS = new Map<string, ScriptLike>([
  [FLOW_REFS.fan, FlowScript.parse(json(FAN_SCRIPT))],
  [FLOW_REFS.water, FlowScript.parse(json(WATER_SCRIPT))],
]);
const lookup = (id: string) => SCRIPTS.get(id) ?? null;
const script = (id: string, over: Partial<ScriptLike>): ScriptLike => ({
  script: id,
  name: 'A script',
  revision: 1,
  runs: { mode: 'parallel', max: 4 },
  params: [],
  vars: [],
  do: [WAIT],
  ...over,
});
const callOf = (id: string, revision = 1, args: FlowArg[] = []): FlowStep => ({
  do: 'call',
  script: id,
  revision,
  wait: true,
  args,
});
const plain = (steps: unknown[]) => FlowBody.parse(body({ vars: [], do: steps }));

describe('Home API 2.36: flows and reusable scripts', () => {
  it('is minor 36 with one new call, unknown below it', () => {
    expect(HOME_FLOWS_MINOR).toBe(36);
    expect(HOME_API.minor).toBeGreaterThanOrEqual(HOME_FLOWS_MINOR);
    expect(HOME_CALL_NAMES.filter((n) => HOME_CALLS[n].since === HOME_FLOWS_MINOR)).toEqual([CALL]);
    const { input } = FLOW_CALL_EXAMPLES[CALL];
    expect(readCall('home_box', CALL, input, BEFORE, HOME_API.minor)).toEqual({
      ok: false,
      error: { code: 'unknown_call', call: CALL },
    });
    expect(readCall('home_box', CALL, input, HOME_FLOWS_MINOR, HOME_FLOWS_MINOR).ok).toBe(true);
    expect(readCall('whombat', CALL, input, HOME_FLOWS_MINOR, HOME_FLOWS_MINOR).ok).toBe(false);
    expect(CALL_EXAMPLES[CALL]).toBe(FLOW_CALL_EXAMPLES[CALL]);
    expect(HOME_CALLS[CALL]).toBe(FLOW_CALL_SPECS[CALL]);
  });

  it('lets owners and admins ask, never a member, a screen or an assistant', () => {
    for (const role of ['owner', 'admin'] as const) expect(askerRefusal(CALL, person(role))).toBeNull();
    const refused = { code: 'not_allowed', need: 'admin' };
    expect(askerRefusal(CALL, person('member'))).toEqual(refused);
    expect(askerRefusal(CALL, { who: 'screen', jobs: ['screens'] })).toEqual(refused);
    expect(askerRefusal(CALL, { who: 'agent', role: 'owner', jobs: ['agents', 'screens'] })).toEqual(refused);
    expect(HOME_CALLS[CALL]).toMatchObject({
      changes: 'rules',
      screens: false,
      agents: false,
      need: 'admin',
    });
    expect(flowsView(BEFORE, 'owner', true)).toEqual({ view: 'older' });
    expect(flowsView(Number.NaN, 'owner', true)).toEqual({ view: 'older' });
    expect(flowsView(HOME_FLOWS_MINOR, 'member', true)).toEqual({ view: 'none' });
    expect(flowsView(HOME_FLOWS_MINOR, 'admin', false)).toEqual({ view: 'shown', change: false });
    expect(flowsView(HOME_FLOWS_MINOR, 'owner', true)).toEqual({ view: 'shown', change: true });
  });

  it('reads every example both ways and refuses every refused input', () => {
    for (const [name, { input, output }] of Object.entries({ ...FLOW_EXAMPLES, ...FLOW_CALL_EXAMPLES })) {
      expect(RulesFlowsInput.safeParse(input).success, name).toBe(true);
      const read = RulesFlowsOutput.safeParse(json(output));
      expect(read.error, name).toBeUndefined();
      expect(read.data, name).toEqual(json(output));
    }
    for (const { call, input, why } of FLOWS_REFUSED) {
      const read = readCall('home_box', call, input, HOME_API.minor, HOME_API.minor);
      expect(read.ok ? null : read.error.code, why).toBe('invalid_input');
    }
  });

  it('uses the same two script patterns in unrelated flows, every write a fixed target', () => {
    for (const s of [FAN_SCRIPT, WATER_SCRIPT]) {
      expect(FlowScript.safeParse(json(s)).success).toBe(true);
      expect(scriptShapeIssues(FlowScript.parse(json(s)))).toEqual([]);
      expect(s.params.map((p) => p.kind)).toEqual(['target', 'number']);
    }
    const bath = flowExpand(FlowBody.parse(json(BATH_FLOW)), lookup);
    expect(bath.problems).toEqual([]);
    expect(bath.writes).toEqual([{ device: 'bath-fan', control: 'on' }]);
    expect(bath.scripts).toEqual(FLOW_CALL_EXAMPLES[CALL].output.flow.scripts);
    expect(bath.size).toEqual(FLOW_CALL_EXAMPLES[CALL].output.flow.size);
    const evening = flowExpand(FlowBody.parse(json(EVENING_FLOW)), lookup);
    const draft = FLOW_EXAMPLES.draft.output;
    expect(evening.problems).toEqual([]);
    expect(evening.writes).toEqual(draft.writes);
    expect(evening.size).toEqual(draft.size);
    expect(evening.scripts).toEqual(draft.scripts);
    const held = { draft: FLOW_REFS.draft, expires: draft.expires };
    expect(flowDraftAnswer(evening, held)).toEqual(draft);
    expect(
      flowDraftAnswer(flowExpand(FlowBody.parse(json(FLOW_EXAMPLES.draftProblems.input.body)), lookup), held),
    ).toEqual(FLOW_EXAMPLES.draftProblems.output);
    // A copy has this call's valve written in, never the script's own.
    const copy = scriptCopy(FlowScript.parse(json(WATER_SCRIPT)), [
      { kind: 'target', param: 'valve', device: 'garden-valve-pots', control: 'open' },
    ]);
    expect(copy.filter((s) => s.do === 'set').map((s) => s.do === 'set' && s.device)).toEqual([
      'garden-valve-pots',
      'garden-valve-pots',
    ]);
    expect(WATER_SCRIPT.do[0].device).toBe('garden-valve-front');
    const problems = FLOW_EXAMPLES.draftProblems;
    const checked = flowExpand(FlowBody.parse(json(problems.input.body)), lookup);
    expect(checked.problems).toEqual(problems.output.problems);
    expect(checked.size).toEqual(problems.output.size);
    expect(checked.scripts).toEqual(problems.output.scripts);
  });

  it('compares the four run modes when a second start comes during a delay', () => {
    const during = { going: 1, waiting: 0 };
    expect(flowAdmission({ mode: 'restart', max: 1 }, during)).toBe('restart');
    expect(flowAdmission({ mode: 'single', max: 1 }, during)).toBe('turned_away');
    expect(flowAdmission({ mode: 'queued', max: 4 }, during)).toBe('wait_turn');
    expect(flowAdmission({ mode: 'parallel', max: 2 }, during)).toBe('start');
    expect(flowAdmission({ mode: 'queued', max: 4 }, { going: 1, waiting: 3 })).toBe('turned_away');
    expect(flowAdmission({ mode: 'parallel', max: 2 }, { going: 2, waiting: 0 })).toBe('turned_away');
    for (const mode of ['restart', 'single', 'queued', 'parallel'] as const)
      expect(flowAdmission({ mode, max: 1 }, { going: 0, waiting: 0 })).toBe('start');
    const runs = (mode: string, max: number) => flowOk(body({ runs: { mode, max } }));
    expect(runs('restart', 2)).toBe(false);
    expect(runs('single', 2)).toBe(false);
    expect(runs('queued', 10)).toBe(true);
    expect(runs('queued', 11)).toBe(false);
    expect(runs('parallel', 0)).toBe(false);
    expect(runs('forever', 1)).toBe(false);
  });

  it('keeps every block, level and loop within the engine’s limits', () => {
    const nest = (levels: number): unknown =>
      levels === 0
        ? WAIT
        : {
            do: 'choose',
            branches: [{ if: [{ if: 'sun', is: 'up' }], steps: [nest(levels - 1)] }],
            otherwise: [],
          };
    expect(flowOk(body({ do: [nest(3)] }))).toBe(true);
    expect(flowOk(body({ do: [nest(4)] }))).toBe(false);
    expect(flowOk(body({ do: Array(FLOW_BLOCK_STEPS_MAX).fill(WAIT) }))).toBe(true);
    expect(flowOk(body({ do: Array(FLOW_BLOCK_STEPS_MAX + 1).fill(WAIT) }))).toBe(false);
    expect(flowOk(body({ do: [] }))).toBe(false);
    const branch = { if: [{ if: 'sun', is: 'up' }], steps: [WAIT] };
    expect(flowOk(body({ do: [{ do: 'choose', branches: Array(8).fill(branch), otherwise: [] }] }))).toBe(
      true,
    );
    expect(flowOk(body({ do: [{ do: 'choose', branches: Array(9).fill(branch), otherwise: [] }] }))).toBe(
      false,
    );
    expect(
      flowOk(body({ do: [{ do: 'choose', branches: [{ if: [], steps: [WAIT] }], otherwise: [] }] })),
    ).toBe(false);
    const par = (n: number) => ({ do: 'parallel', branches: Array(n).fill({ steps: [WAIT] }) });
    expect(flowOk(body({ do: [par(1)] }))).toBe(false);
    expect(flowOk(body({ do: [par(8)] }))).toBe(true);
    expect(flowOk(body({ do: [par(9)] }))).toBe(false);
    const rep = (over: Record<string, unknown>) =>
      flowOk(body({ do: [{ do: 'repeat', times: 3, steps: [WAIT], ...over }] }));
    expect(rep({})).toBe(true);
    expect(rep({ times: { var: 'minutes' } })).toBe(true);
    expect(rep({ times: 0 })).toBe(false);
    expect(rep({ times: 17 })).toBe(false);
    expect(rep({ times: 2.5 })).toBe(false);
    expect(rep({ while: [{ if: 'sun', is: 'up' }], until: [{ if: 'sun', is: 'down' }] })).toBe(false);
    expect(rep({ until: Array(9).fill({ if: 'sun', is: 'down' }) })).toBe(false);
    const wait = (over: Record<string, unknown>) => flowOk(body({ do: [{ ...BATH_FLOW.do[2], ...over }] }));
    expect(wait({})).toBe(true);
    expect(wait({ timeout: 3601 })).toBe(false);
    expect(wait({ timeout: 0 })).toBe(false);
    expect(wait({ test: { is: 'state', states: ['open', 'closed'] } })).toBe(false);
    expect(wait({ onTimeout: 'retry' })).toBe(false);
    expect(flowOk(body({ do: [{ do: 'wait', seconds: 3601 }] }))).toBe(false);
    // Too many steps once each variable is counted, though each block holds 16.
    const full = { do: 'repeat', times: 2, steps: Array(16).fill(WAIT) };
    expect(why(body({ do: [full, full, full, full] }))).toContain('too_many_steps');
    expect(why(body({ when: [{ on: 'alert_answer' }] })).length).toBeGreaterThan(0);
  });

  it('takes typed names only, never an expression, a template or a service', () => {
    const delay = (seconds: unknown) => flowOk(body({ do: [{ do: 'delay', seconds }] }));
    expect(delay({ var: 'minutes' })).toBe(true);
    expect(delay({ op: 'multiply', of: [{ var: 'minutes' }, 60] })).toBe(true);
    expect(delay({ op: 'min', of: [{ read: 'bath-humidity.humidity' }, 600] })).toBe(true);
    expect(delay(600)).toBe(false);
    expect(delay({ op: 'divide', of: [1, 2] })).toBe(false);
    expect(delay({ op: 'add', of: [{ op: 'add', of: [1, 2] }, 3] })).toBe(false);
    expect(delay('{{ states("sensor.x") }}')).toBe(false);
    expect(delay({ var: 'Minutes' })).toBe(false);
    expect(delay({ read: 'sensor.bath_humidity' })).toBe(false);
    expect(flowOk(body({ do: [{ do: 'service', service: 'light.turn_on' }] }))).toBe(false);
    expect(flowOk(body({ do: [{ ...SET('bath-fan'), extra: 1 }] }))).toBe(false);
    for (const step of [
      { do: 'notify', to: { everyone: true }, title: 'Hi', says: 'Hi', urgent: false },
      { do: 'mode', to: 'away' },
    ])
      expect(flowOk(body({ do: [step] }))).toBe(false);
    expect(why(body({ do: [SET('helper', 1)] }))).toEqual(['helper_step']);
    const v = (over: Record<string, unknown>) => flowOk(body({ vars: [{ ...BATH_FLOW.vars[0], ...over }] }));
    expect(v({ start: 31 })).toBe(false);
    expect(v({ start: 7.5 })).toBe(false);
    expect(v({ min: 30, max: 5 })).toBe(false);
    expect(v({ start: { read: 'bath-humidity.humidity' } })).toBe(true);
  });

  it('scopes names as the engine does', () => {
    const named = { ...BATH_FLOW.do[2] };
    const waited = (came: boolean) => ({
      do: 'choose',
      branches: [{ if: [{ if: 'waited', wait: 'dried', came }], steps: [WAIT] }],
      otherwise: [],
    });
    expect(why(body({ do: [named, waited(true)] }))).toEqual([]);
    expect(why(body({ do: [waited(true), named] }))).toEqual(['not_a_wait']);
    // A wait inside one branch is out of scope after its choice and in the other branch.
    const inBranch = {
      do: 'choose',
      branches: [{ if: [{ if: 'sun', is: 'up' }], steps: [named] }],
      otherwise: [waited(false)],
    };
    expect(why(body({ do: [inBranch, waited(false)] }))).toEqual(['not_a_wait', 'not_a_wait']);
    // A wait is in scope in the blocks inside its own.
    const inner = {
      do: 'repeat',
      times: 2,
      until: [{ if: 'waited', wait: 'dried', came: true }],
      steps: [WAIT],
    };
    expect(why(body({ do: [named, inner] }))).toEqual([]);
    expect(why(body({ do: [named, named] }))).toEqual(['name_twice']);
    expect(why(body({ do: [named, { do: 'let', var: 'dried', to: 1 }] }))).toEqual(['not_a_var']);
    expect(why(body({ do: [named, { do: 'delay', seconds: { var: 'dried' } }] }))).toEqual(['not_a_var']);
    expect(why(body({ do: [{ do: 'let', var: 'nobody', to: 1 }] }))).toEqual(['name_unknown']);
    expect(
      why(
        body({
          do: [
            {
              do: 'choose',
              branches: [
                { if: [{ if: 'var', var: 'dried', test: { is: 'above', than: 1 } }], steps: [WAIT] },
              ],
              otherwise: [],
            },
          ],
        }),
      ),
    ).toEqual(['name_unknown']);
    const par = (step: unknown) => ({ do: 'parallel', branches: [{ steps: [step] }, { steps: [WAIT] }] });
    expect(why(body({ do: [par({ do: 'let', var: 'minutes', to: 6 })] }))).toEqual(['let_in_parallel']);
    expect(why(body({ do: [par({ do: 'stop', error: false })] }))).toEqual(['stop_in_parallel']);
    // A start reads only earlier variables.
    const later = [
      { var: 'a', name: 'A', min: 0, max: 9, whole: true, start: { var: 'b' } },
      { var: 'b', name: 'B', min: 0, max: 9, whole: true, start: 1 },
    ];
    expect(why(body({ vars: later, do: [WAIT] }))).toEqual(['not_a_var']);
    expect(why(body({ vars: [...later].reverse(), do: [WAIT] }))).toEqual([]);
    const many = Array.from({ length: 8 }, (_, i) => ({
      var: `v${i}`,
      name: 'V',
      min: 0,
      max: 1,
      whole: true,
      start: 0,
    }));
    const waits = Array.from({ length: 9 }, (_, i) => ({ ...named, as: `w${i}` }));
    expect(why(body({ vars: many, do: waits }))).toEqual(['too_many_names']);
    expect(flowShapeIssues(FlowBody.parse(json(BATH_FLOW)))).toEqual([]);
  });

  it('checks each fixed parameter’s places in the script', () => {
    const fan = FlowScript.parse(json(FAN_SCRIPT));
    const target = fan.params[0] as Extract<ScriptLike['params'][number], { kind: 'target' }>;
    const withAt = (at: string[]) =>
      ({ ...fan, params: [{ ...target, at }, fan.params[1] as ScriptLike['params'][number]] }) as ScriptLike;
    expect(scriptShapeIssues(withAt(['do.5'])).map((i) => i.why)).toEqual(['slot_gone']);
    expect(scriptShapeIssues(withAt(['do.1'])).map((i) => i.why)).toEqual(['slot_field']);
    const twice = { ...fan, params: [...fan.params, { ...target, param: 'other' }] } as ScriptLike;
    expect(scriptShapeIssues(twice).map((i) => i.why)).toEqual(['slot_twice', 'slot_twice']);
    const value = (of: unknown) =>
      scriptShapeIssues({
        ...fan,
        params: [
          ...fan.params,
          { kind: 'value', param: 'level', name: 'Level', required: false, at: ['do.0'], of },
        ],
      } as ScriptLike).map((i) => i.why);
    expect(value({ is: 'switch' })).toEqual([]);
    expect(value({ is: 'number', min: 0, max: 100, step: 5 })).toEqual(['slot_value']);
    expect(value({ is: 'choice', options: ['low', 'high'] })).toEqual(['slot_value']);
    expect(flowStepAt(fan.do, 'do.2')).toEqual(fan.do[2]);
    expect(flowStepAt(fan.do, 'do.2.steps.0')).toBeNull();
    expect(flowStepAt(fan.do, 'do.x')).toBeNull();
    expect(
      scriptShapeIssues({
        ...fan,
        params: [{ kind: 'number', param: 'seconds', name: 'S', min: 0, max: 1, whole: true }],
      } as ScriptLike).map((i) => i.why),
    ).toContain('name_twice');
    const scriptSave = FLOW_EXAMPLES.scriptSave.input;
    expect(RulesFlowsInput.safeParse({ ...scriptSave, revision: undefined }).success).toBe(false);
    expect(RulesFlowsInput.safeParse({ ...scriptSave, script: undefined, revision: undefined }).success).toBe(
      true,
    );
  });

  it('checks calls against the scripts the Home box keeps', () => {
    const fanArgs = FLOW_CALL_EXAMPLES[CALL].output.flow.body.do[1].args;
    const problems = (steps: unknown[], find = lookup) =>
      flowExpand(FlowBody.parse(body({ do: steps })), find).problems.map((p) => [p.at, p.why, p.param]);
    const fan = (args: unknown[]) => ({ do: 'call', script: FLOW_REFS.fan, revision: 3, wait: true, args });
    expect(problems([fan(json(fanArgs))])).toEqual([]);
    expect(problems([callOf('hp_gonegonegonegone')])).toEqual([['do.0', 'script_gone', null]]);
    expect(problems([fan([fanArgs[0]])])).toEqual([['do.0', 'param_missing', 'minutes']]);
    expect(problems([fan([fanArgs[1]])])).toEqual([['do.0', 'param_missing', 'fan']]);
    expect(problems([fan([...fanArgs, { kind: 'number', param: 'speed', value: 1 }])])).toEqual([
      ['do.0', 'param_unknown', 'speed'],
    ]);
    expect(problems([fan([{ kind: 'number', param: 'fan', value: 1 }, fanArgs[1]])])).toEqual([
      ['do.0', 'param_kind', 'fan'],
    ]);
    expect(problems([fan([fanArgs[0], { kind: 'number', param: 'minutes', value: 2.5 }])])).toEqual([
      ['do.0', 'param_range', 'minutes'],
    ]);
    // A script calling itself through another, scripts four deep, and a script whose own choice goes a level too deep.
    const a = 'hp_aaaaaaaaaaaaaaaa';
    const b = 'hp_bbbbbbbbbbbbbbbb';
    const loop = new Map([
      [a, script(a, { do: [callOf(b)] })],
      [b, script(b, { do: [callOf(a)] })],
    ]);
    expect(problems([callOf(a)], (id) => loop.get(id) ?? null)).toContainEqual([
      'do.0',
      'calls_itself',
      null,
    ]);
    const ids = ['hp_cccccccccccccccc', 'hp_dddddddddddddddd', 'hp_eeeeeeeeeeeeeeee', 'hp_ffffffffffffffff'];
    const chain = new Map(
      ids.map((id, i) => [
        id,
        script(id, { do: [ids.slice(i + 1, i + 2).map((next) => callOf(next))[0] ?? WAIT] }),
      ]),
    );
    expect(problems([callOf('hp_cccccccccccccccc')], (id) => chain.get(id) ?? null)).toContainEqual([
      'do.0',
      'too_deep',
      null,
    ]);
    const branchy = new Map([[a, script(a, { do: [{ do: 'repeat', times: 2, steps: [WAIT] }] })]]);
    const twoDown = { do: 'repeat', times: 2, steps: [{ do: 'repeat', times: 2, steps: [callOf(a)] }] };
    expect(problems([twoDown], (id) => branchy.get(id) ?? null)).toEqual([
      ['do.0.steps.0.steps.0', 'too_deep', null],
    ]);
    // Calls and steps counted with every copy.
    const big = new Map([[a, script(a, { do: Array(16).fill(WAIT) })]]);
    expect(problems(Array(4).fill(callOf(a)), (id) => big.get(id) ?? null)).toContainEqual([
      null,
      'too_many_steps',
      null,
    ]);
    const tiny = new Map([[a, script(a, {})]]);
    const calls = { do: 'repeat', times: 2, steps: Array(9).fill(callOf(a)) };
    expect(problems([calls, calls], (id) => tiny.get(id) ?? null)).toContainEqual([
      null,
      'too_many_calls',
      null,
    ]);
    // A flow a rule of steps says is one.
    expect(
      problems(
        [SET('hall-lamp'), WAIT, SET('hall-lamp', false)].map((s) => s),
        () => null,
      ),
    ).toEqual([]);
    const asSteps = { ...body({}), vars: [], do: [SET('hall-lamp'), WAIT] };
    expect(flowExpand(FlowBody.parse(asSteps), () => null).problems.map((p) => p.why)).toEqual([
      'plain_rule',
    ]);
    expect(flowAsSteps(plain([SET('hall-lamp')]))).toMatchObject({ kind: 'steps', until: null });
    expect(flowAsSteps(plain([{ do: 'delay', seconds: { read: 'bath-humidity.humidity' } }]))).toBeNull();
  });

  it('lets older apps read a flow safely and never overwrite it', () => {
    const view = flowStepsView(FlowBody.parse(json(EVENING_FLOW)));
    expect(StepsBody.safeParse(view).success).toBe(true);
    expect(RuleBody.safeParse(view).success).toBe(true);
    expect(view.do).toEqual([{ do: 'wait', seconds: 1 }]);
    const mixed = flowStepsView(
      plain([SET('hall-lamp'), { do: 'delay', seconds: { var: 'x' } }, WAIT].slice(0, 1)),
    );
    expect(mixed.do).toEqual([SET('hall-lamp')]);
    const edit = flowRuleEditError(FLOW_REFS.bath);
    expect(HomeError.safeParse(edit).success).toBe(true);
    expect(errorForMinor(edit, 13, HOME_API).code).toBe('unsupported_version');
    expect(errorForMinor(edit, HOME_API.minor, HOME_API)).toEqual(edit);
    expect(flowRulesCallError('rules.save', {})).toEqual({ code: 'invalid_input', paths: ['draft'] });
    expect(flowRulesCallError('rules.switch', { on: true })).toEqual({
      code: 'invalid_input',
      paths: ['reviewed'],
    });
    expect(flowRulesCallError('rules.switch', { on: true, reviewed: FLOW_REFS.reviewed })).toBeNull();
    expect(flowRulesCallError('rules.switch', { on: false })).toBeNull();
  });

  it('saves only a reviewed draft, switched off, in the Home box’s order', () => {
    const draft = { mine: true, rule: null, problems: 0 };
    const review = { digest: FLOW_REFS.reviewed, accepted: true };
    const save = (over: Partial<Parameters<typeof flowSaveCheck>[1]>) =>
      flowSaveCheck({ reviewed: FLOW_REFS.reviewed }, { request: null, draft, review, ...over });
    expect(save({})).toEqual({ do: 'save' });
    expect(save({ request: { same: true }, draft: null })).toEqual({ do: 'again' });
    expect(save({ request: { same: false } })).toEqual({ do: 'refuse', why: 'request_reused' });
    expect(save({ draft: null })).toEqual({ do: 'refuse', why: 'not_found' });
    expect(save({ draft: { ...draft, mine: false } })).toEqual({ do: 'refuse', why: 'not_found' });
    const rule = { flow: true, revision: 4, seen: 4, on: false };
    expect(save({ draft: { ...draft, rule: { ...rule, flow: false } } })).toEqual({
      do: 'refuse',
      why: 'not_flow',
    });
    expect(save({ draft: { ...draft, rule: { ...rule, revision: 5 } } })).toEqual({
      do: 'refuse',
      why: 'stale',
    });
    expect(save({ draft: { ...draft, problems: 1 } })).toEqual({ do: 'refuse', why: 'problems' });
    expect(save({ review: { ...review, digest: FLOW_REFS.now } })).toEqual({
      do: 'refuse',
      why: 'review_changed',
    });
    expect(save({ review: { ...review, accepted: false } })).toEqual({ do: 'refuse', why: 'not_accepted' });
    expect(save({ draft: { ...draft, rule: { ...rule, on: true } } })).toEqual({
      do: 'refuse',
      why: 'rule_on',
    });
    expect(save({ draft: { ...draft, rule } })).toEqual({ do: 'save' });
    expect(
      RulesFlowsOutput.safeParse({
        ...FLOW_EXAMPLES.save.output,
        saved: { kind: 'flow', rule: FLOW_REFS.bath, revision: 1, on: true },
      }).success,
    ).toBe(false);
  });

  it('keeps one table of runs per script and never removes one a flow calls', () => {
    const current = { revision: 2, runs: { mode: 'queued', max: 4 } } as const;
    const box = { request: null, current, edit: true, count: 2, callers: [FLOW_REFS.evening] };
    expect(scriptSaveCheck({ revision: 2, runs: { mode: 'queued', max: 4 } }, box)).toEqual({ do: 'save' });
    expect(scriptSaveCheck({ revision: 2, runs: { mode: 'parallel', max: 4 } }, box)).toEqual({
      do: 'refuse',
      why: 'in_use',
    });
    expect(scriptSaveCheck({ revision: 2, runs: { mode: 'queued', max: 2 } }, box)).toEqual({
      do: 'refuse',
      why: 'in_use',
    });
    expect(
      scriptSaveCheck({ revision: 2, runs: { mode: 'parallel', max: 4 } }, { ...box, callers: [] }),
    ).toEqual({ do: 'save' });
    expect(scriptSaveCheck({ revision: 1, runs: current.runs }, box)).toEqual({ do: 'refuse', why: 'stale' });
    expect(scriptSaveCheck({ revision: 2, runs: current.runs }, { ...box, current: null })).toEqual({
      do: 'refuse',
      why: 'not_found',
    });
    expect(scriptSaveCheck({ runs: current.runs }, { ...box, edit: false, count: 64 })).toEqual({
      do: 'refuse',
      why: 'full',
    });
    expect(scriptSaveCheck({ runs: current.runs }, { ...box, edit: false, request: { same: true } })).toEqual(
      { do: 'again' },
    );
    const remove = { request: null, current: { revision: 3 }, callers: [FLOW_REFS.bath] };
    expect(scriptRemoveCheck({ revision: 3 }, remove)).toEqual({ do: 'refuse', why: 'in_use' });
    expect(scriptRemoveCheck({ revision: 2 }, remove)).toEqual({ do: 'refuse', why: 'stale' });
    expect(scriptRemoveCheck({ revision: 3 }, { ...remove, callers: [] })).toEqual({ do: 'remove' });
    expect(scriptRemoveCheck({ revision: 3 }, { ...remove, request: { same: false } })).toEqual({
      do: 'refuse',
      why: 'request_reused',
    });
  });

  it('undoes only the person’s own save, bound to its revision', () => {
    type Box = Parameters<typeof flowUndoCheck>[1];
    const ticket = { undo: FLOW_REFS.undo, person: 'p1', revision: 1, until: 2_000 };
    const box: Box = { now: 1_000, person: 'p1', ticket, revision: 1, on: false, newCallers: [] };
    const undo = (
      over: Partial<Box>,
      input: { undo: string; revision: number } = { undo: FLOW_REFS.undo, revision: 1 },
    ) => flowUndoCheck(input, { ...box, ...over });
    expect(undo({})).toEqual({ do: 'undo' });
    expect(undo({ ticket: null })).toEqual({ do: 'refuse', why: 'unknown_undo' });
    expect(undo({ person: 'p2' })).toEqual({ do: 'refuse', why: 'unknown_undo' });
    expect(undo({ now: 2_000 })).toEqual({ do: 'refuse', why: 'unknown_undo' });
    expect(undo({ now: Number.NaN })).toEqual({ do: 'refuse', why: 'unknown_undo' });
    expect(undo({}, { undo: 'fu_Another0undo0ticket0xx', revision: 1 })).toEqual({
      do: 'refuse',
      why: 'unknown_undo',
    });
    expect(undo({ revision: 2 })).toEqual({ do: 'refuse', why: 'changed_since' });
    expect(undo({}, { undo: FLOW_REFS.undo, revision: 2 })).toEqual({ do: 'refuse', why: 'stale' });
    expect(undo({ on: true })).toEqual({ do: 'refuse', why: 'rule_on' });
    expect(undo({ newCallers: [FLOW_REFS.bath] })).toEqual({ do: 'refuse', why: 'in_use' });
  });

  it('fits every answer at its limits in one Home message', () => {
    const at = `do.15${'.branches.7.steps.15'.repeat(3)}`;
    const id = (p: string, n: number) =>
      `${p}_${n
        .toString(36)
        .padStart(16, 'a')
        .replace(/[^a-z2-7]/g, 'b')}`;
    const long = (n: number) => `${'d'.repeat(60)}${n.toString().padStart(3, '0')}`;
    const problems = Array.from({ length: FLOW_PROBLEMS_MAX }, (_, i) => ({
      at: `${at.slice(0, 120)}`,
      why: 'param_range',
      script: id('hp', i),
      param: `p${'x'.repeat(30)}`,
    }));
    const uses = Array.from({ length: 16 }, (_, i) => ({
      script: id('hp', i),
      name: 'N'.repeat(80),
      revision: 1,
      current: 2,
    }));
    const draft = {
      status: 'draft',
      draft: null,
      expires: null,
      problems,
      size: { steps: 9999, depth: 99, calls: 9999, scriptDepth: 99 },
      writes: Array.from({ length: FLOW_WRITES_MAX }, (_, i) => ({
        device: long(i),
        control: 'c'.repeat(40),
      })),
      scenes: Array.from({ length: FLOW_SCENES_MAX }, (_, i) => id('hs', i)),
      scripts: uses,
    };
    expect(RulesFlowsOutput.safeParse(draft).error).toBeUndefined();
    const step = {
      at: `do.15${'.script.15'.repeat(3)}`,
      do: 'set',
      would: 'later',
      branch: null,
      turns: null,
      seconds: null,
      change: {
        target: { device: long(1), control: 'c'.repeat(40) },
        to: 's'.repeat(40),
        now: 's'.repeat(40),
        refused: 'unapproved_destination',
      },
      scene: null,
      admission: null,
    };
    const dry = {
      status: 'dry_run',
      dryRun: { ...json(BATH_DRY_RUN), steps: Array(FLOW_DRY_RUN_STEPS_MAX).fill(step), stepsMore: 99_999 },
    };
    expect(RulesFlowsOutput.safeParse(dry).error).toBeUndefined();
    const row = {
      rule: FLOW_REFS.bath,
      name: 'N'.repeat(80),
      on: true,
      revision: 1e9,
      runs: { mode: 'queued', max: 10 },
      calls: Array(16).fill(FLOW_REFS.fan),
      behind: true,
    };
    expect(
      RulesFlowsOutput.safeParse({
        status: 'flows',
        flows: Array(FLOW_PAGE_MAX).fill(row),
        next: 'c'.repeat(64),
      }).error,
    ).toBeUndefined();
    // The biggest body a flow may have still answers in full with its scripts.
    const filler = Array.from({ length: 16 }, (_, i) => ({
      ...SET(long(i), 's'.repeat(40)),
      control: 'c'.repeat(40),
    }));
    const fat = body({
      do: [
        {
          do: 'choose',
          branches: Array(8).fill({ if: [{ if: 'sun', is: 'up' }], steps: filler }),
          otherwise: filler,
        },
      ],
    });
    expect(homeJsonBytes(fat)).toBeGreaterThan(FLOW_MAX_BYTES);
    expect(why(fat)).toContain('too_big');
    const flow = { ...FLOW_CALL_EXAMPLES[CALL].output.flow, name: 'N'.repeat(80), scripts: uses };
    const steps = filler.slice(0, 15);
    const biggest = {
      ...json(BATH_FLOW),
      do: [
        { do: 'choose', branches: Array(3).fill({ if: [{ if: 'sun', is: 'up' }], steps }), otherwise: steps },
      ],
    };
    expect(homeJsonBytes(biggest)).toBeLessThanOrEqual(FLOW_MAX_BYTES);
    const answer = { status: 'flow', flow: { ...flow, body: biggest } };
    expect(RulesFlowsOutput.safeParse(answer).error).toBeUndefined();
    // Any body up to the limit: the rest of the answer and the biggest body still leave room in a message.
    expect(homeJsonBytes(answer) - homeJsonBytes(biggest) + FLOW_MAX_BYTES).toBeLessThanOrEqual(
      HOME_MESSAGE_MAX_BYTES - 256,
    );
    const callers = Array(FLOW_USED_BY_MAX).fill({
      rule: FLOW_REFS.bath,
      name: 'N'.repeat(80),
      on: true,
      behind: true,
    });
    const scriptPage = { ...FLOW_EXAMPLES.script.output, usedBy: callers, usedByMore: 99_999 };
    expect(RulesFlowsOutput.safeParse(scriptPage).error).toBeUndefined();
  });
});
