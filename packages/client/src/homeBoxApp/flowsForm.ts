/**
 * The forms of a flow and a reusable script (Home API 2.36, `rules.flows`, docs/contracts/home-flows.md) as the apps
 * edit them, without React: typed numbers, guards, waits, run modes, script calls with their inputs, and a script's
 * inputs and the steps they fill. A flow's starts, conditions and plain steps are the automation editor's own forms
 * (`../homeBox/ruleForm.ts`) and are checked by its own `homeRuleInput`, so a start or a step reads and fails the same
 * way in both editors. The whole flow is then read through the contract's schema and expanded with the scripts it calls
 * (`flowExpand`), so a missing input or an out-of-range argument shows beside its step before anything is sent. The
 * Home box checks everything again.
 */
import {
  FLOW_BLOCK_STEPS_MAX,
  FLOW_CHOICES_MAX,
  FLOW_DEPTH_MAX,
  FLOW_GUARDS_MAX,
  FLOW_NUMBER_MAX,
  FLOW_PARALLEL_MAX,
  FLOW_PARAMS_MAX,
  FLOW_RUNS_MAX,
  FLOW_SHAPE_PROBLEMS,
  FLOW_SLOTS_MAX,
  FLOW_TURNS_MAX,
  FLOW_VARS_MAX,
  FLOW_WAIT_MAX_SECONDS,
  type FlowArg,
  FlowBody,
  type FlowIf,
  type FlowNumber,
  type FlowProblemWhy,
  type FlowRunMode,
  type FlowShapeProblem,
  type FlowStep,
  type FlowTerm,
  type FlowVar,
  flowExpand,
  type RuleDo,
  type RuleIf,
  type RulesFlowsInput,
  RulesFlowsInput as RulesFlowsInputSchema,
  type RuleWhen,
  SCRIPT_TARGET_RANGES,
  type ScriptLike,
  type ScriptParam,
  type ScriptValueOf,
  type ValueTest,
} from '@whombat/home-api/v2';
import type { HomeLightOptions } from '../homeBox/lightSteps';
import {
  type HomeDoForm,
  type HomeEditorChoices,
  type HomeFormWhy,
  type HomeIfForm,
  type HomeRuleForm,
  type HomeTestForm,
  type HomeWhenForm,
  homeBlankDo,
  homeBlankIf,
  homeBlankWhen,
  homeRuleFormOf,
  homeRuleInput,
} from '../homeBox/ruleForm';

/* The forms ------------------------------------------------------------------------------------------------------ */

export type HomeFlowOp = 'add' | 'subtract' | 'multiply' | 'min' | 'max';
export const HOME_FLOW_OPS: readonly HomeFlowOp[] = ['add', 'subtract', 'multiply', 'min', 'max'];

/** A number while the person fills it in: a fixed one, a kept number, what a value reads, or one operator on two. */
export type HomeFlowTermForm =
  | { kind: 'fixed'; value: number | null }
  | { kind: 'var'; var: string | null }
  | { kind: 'read'; value: string | null };
export type HomeFlowNumberForm =
  | HomeFlowTermForm
  | { kind: 'op'; op: HomeFlowOp; of: [HomeFlowTermForm, HomeFlowTermForm] };
export type HomeFlowNumberKind = HomeFlowNumberForm['kind'];

/** A guard: one of an automation's own conditions, a kept number against a number, or how a remembered wait ended. */
export type HomeFlowGuardForm =
  | { if: 'rule'; cond: HomeIfForm }
  | { if: 'var'; var: string | null; is: 'above' | 'below' | 'equal'; than: number | null }
  | { if: 'waited'; wait: string | null; came: boolean };
export type HomeFlowGuardKind =
  | 'value'
  | 'time'
  | 'sun'
  | 'mode'
  | 'presence'
  | 'alarm'
  | 'any'
  | 'var'
  | 'waited';

/** What one call gives one input of its script; `none` leaves an optional one as the script has it. */
export type HomeFlowArgForm =
  | { kind: 'none' }
  | { kind: 'number'; value: HomeFlowNumberForm }
  | { kind: 'target'; value: string | null }
  | { kind: 'value'; value: boolean | number | string | null }
  | { kind: 'scene'; scene: string | null };

/** The automation editor's own set, scene and wait. */
export type HomeFlowPlainForm = Extract<HomeDoForm, { do: 'set' | 'scene' | 'wait' }>;

export interface HomeFlowBranchForm {
  if: HomeFlowGuardForm[];
  steps: HomeFlowStepForm[];
}

export type HomeFlowStepForm =
  | HomeFlowPlainForm
  | { do: 'delay'; seconds: HomeFlowNumberForm }
  | {
      do: 'wait_until';
      value: string | null;
      test: HomeTestForm | null;
      timeout: number | null;
      already: boolean;
      onTimeout: 'go_on' | 'stop';
      /** The name its outcome is kept under for a later guard; null when it isn't kept. */
      as: string | null;
    }
  | { do: 'let'; var: string | null; to: HomeFlowNumberForm }
  | { do: 'stop'; error: boolean }
  | { do: 'choose'; branches: HomeFlowBranchForm[]; otherwise: HomeFlowStepForm[] }
  | {
      do: 'repeat';
      times: HomeFlowNumberForm;
      end: 'none' | 'while' | 'until';
      guards: HomeFlowGuardForm[];
      steps: HomeFlowStepForm[];
    }
  | { do: 'parallel'; branches: { steps: HomeFlowStepForm[] }[] }
  | {
      do: 'call';
      script: string | null;
      revision: number | null;
      wait: boolean;
      /** One per input of the script, in its order once it is known; as saved before that. */
      args: { param: string; arg: HomeFlowArgForm }[];
    };
export type HomeFlowStepKind = HomeFlowStepForm['do'];

export interface HomeFlowVarForm {
  /** Its own name, never shown: what the steps name it by. */
  var: string;
  name: string;
  min: number | null;
  max: number | null;
  whole: boolean;
  start: HomeFlowNumberForm;
}

export interface HomeFlowRunsForm {
  mode: FlowRunMode;
  max: number | null;
}

export interface HomeFlowForm {
  name: string;
  when: HomeWhenForm[];
  onlyIf: HomeIfForm[];
  runs: HomeFlowRunsForm;
  vars: HomeFlowVarForm[];
  do: HomeFlowStepForm[];
}

export type HomeScriptTargetRange = (typeof SCRIPT_TARGET_RANGES)[number];
export const HOME_SCRIPT_TARGET_RANGES: readonly HomeScriptTargetRange[] = SCRIPT_TARGET_RANGES;

/** A `value` input's kind; a choice's words as the person types them, split at commas. */
export type HomeScriptValueOfForm =
  | { is: 'number'; min: number | null; max: number | null; step: number | null }
  | { is: 'switch' }
  | { is: 'choice'; options: string };

interface ParamBase {
  param: string;
  name: string;
}
interface FixedBase extends ParamBase {
  required: boolean;
  /** The steps it fills, by their place in the script (`do.0`). */
  at: string[];
}
export type HomeScriptParamForm =
  | (ParamBase & { kind: 'number'; min: number | null; max: number | null; whole: boolean })
  | (FixedBase & { kind: 'target'; ranges: HomeScriptTargetRange[] })
  | (FixedBase & { kind: 'value'; of: HomeScriptValueOfForm })
  | (FixedBase & { kind: 'scene' });
export type HomeScriptParamKind = HomeScriptParamForm['kind'];

export interface HomeScriptForm {
  name: string;
  about: string;
  runs: HomeFlowRunsForm;
  params: HomeScriptParamForm[];
  vars: HomeFlowVarForm[];
  do: HomeFlowStepForm[];
}

/* Kinds and blanks ----------------------------------------------------------------------------------------------- */

const LEAF_KINDS = ['set', 'scene', 'wait', 'wait_until', 'delay', 'let', 'stop'] as const;
const ALL_KINDS = [
  'set',
  'scene',
  'wait',
  'wait_until',
  'delay',
  'let',
  'choose',
  'repeat',
  'parallel',
  'call',
  'stop',
] as const satisfies readonly HomeFlowStepKind[];

/** The steps of a flow's top level; a script's top is one level down already. */
export const HOME_FLOW_TOP = 0;
export const HOME_SCRIPT_TOP = 1;

/**
 * The kinds a step may be at `level` (0 the flow's top): no choice, repeat, side by side or script call on the deepest
 * level, and no number set or stop in a side-by-side branch, as the Home box refuses them there.
 */
export function homeFlowKindsAt(level: number, inParallel: boolean): HomeFlowStepKind[] {
  const kinds: readonly HomeFlowStepKind[] = level >= FLOW_DEPTH_MAX ? LEAF_KINDS : ALL_KINDS;
  return kinds.filter((k) => !inParallel || (k !== 'let' && k !== 'stop'));
}

/** Whether steps inside a step at `level` may themselves hold steps. */
export const homeFlowNests = (level: number) => level + 1 < FLOW_DEPTH_MAX;

export const homeFlowBlankNumber = (value: number | null = null): HomeFlowNumberForm => ({
  kind: 'fixed',
  value,
});

export function homeFlowBlankTerm(kind: HomeFlowTermForm['kind']): HomeFlowTermForm {
  if (kind === 'fixed') return { kind, value: null };
  if (kind === 'var') return { kind, var: null };
  return { kind, value: null };
}

/** A number of a kind, keeping what fits of the one before. */
export function homeFlowNumberOfKind(
  kind: HomeFlowNumberKind,
  before: HomeFlowNumberForm | null,
  vars: readonly string[],
): HomeFlowNumberForm {
  if (kind === 'op') {
    const first: HomeFlowTermForm = before && before.kind !== 'op' ? before : homeFlowBlankTerm('fixed');
    return { kind: 'op', op: 'multiply', of: [first, homeFlowBlankTerm('fixed')] };
  }
  if (kind === 'var') return { kind, var: vars[0] ?? null };
  return homeFlowBlankTerm(kind);
}

export function homeFlowBlankGuard(
  kind: HomeFlowGuardKind,
  names: { vars: readonly string[] },
): HomeFlowGuardForm {
  if (kind === 'var') return { if: 'var', var: names.vars[0] ?? null, is: 'above', than: null };
  if (kind === 'waited') return { if: 'waited', wait: null, came: false };
  return { if: 'rule', cond: homeBlankIf(kind) };
}

export const homeFlowGuardKind = (g: HomeFlowGuardForm): HomeFlowGuardKind =>
  g.if === 'rule' ? g.cond.if : g.if;

const blankPlain = (): HomeFlowStepForm => homeBlankDo('set') as HomeFlowPlainForm;

/** A new step of a kind, with the first kept number where it needs one. */
export function homeFlowBlankStep(
  kind: HomeFlowStepKind,
  names: { vars: readonly string[] },
): HomeFlowStepForm {
  switch (kind) {
    case 'set':
    case 'scene':
    case 'wait':
      return homeBlankDo(kind) as HomeFlowPlainForm;
    case 'delay':
      // A fixed delay is a wait: a delay is worked out when it is reached.
      return {
        do: 'delay',
        seconds: names.vars[0] ? { kind: 'var', var: names.vars[0] } : { kind: 'read', value: null },
      };
    case 'wait_until':
      return {
        do: 'wait_until',
        value: null,
        test: null,
        timeout: 600,
        already: true,
        onTimeout: 'go_on',
        as: null,
      };
    case 'let':
      return { do: 'let', var: names.vars[0] ?? null, to: homeFlowBlankNumber() };
    case 'stop':
      return { do: 'stop', error: false };
    case 'choose':
      return {
        do: 'choose',
        branches: [{ if: [homeFlowBlankGuard('value', names)], steps: [blankPlain()] }],
        otherwise: [],
      };
    case 'repeat':
      return { do: 'repeat', times: homeFlowBlankNumber(2), end: 'none', guards: [], steps: [blankPlain()] };
    case 'parallel':
      return { do: 'parallel', branches: [{ steps: [blankPlain()] }, { steps: [blankPlain()] }] };
    case 'call':
      return { do: 'call', script: null, revision: null, wait: true, args: [] };
  }
}

/** A new flow: at 07:00, one step to fill in, restarting on a new start as an automation does. */
export function homeFlowNewForm(): HomeFlowForm {
  return {
    name: '',
    when: [homeBlankWhen('time')],
    onlyIf: [],
    runs: { mode: 'restart', max: 1 },
    vars: [],
    do: [blankPlain()],
  };
}

export function homeScriptNewForm(): HomeScriptForm {
  return { name: '', about: '', runs: { mode: 'restart', max: 1 }, params: [], vars: [], do: [blankPlain()] };
}

/** Every name a flow or script declares: its numbers, its inputs and its remembered waits. */
export function homeFlowNamesOf(form: {
  vars: readonly HomeFlowVarForm[];
  params?: readonly HomeScriptParamForm[];
  do: readonly HomeFlowStepForm[];
}): Set<string> {
  const names = new Set<string>([...form.vars.map((v) => v.var), ...(form.params ?? []).map((p) => p.param)]);
  for (const step of homeFlowWalkForm(form.do)) if (step.do === 'wait_until' && step.as) names.add(step.as);
  return names;
}

/** A new name, never shown, that no other number, input or wait has: `number_1`, `input_2`, `wait_1`. */
export function homeFlowNewName(prefix: 'number' | 'input' | 'wait', taken: ReadonlySet<string>): string {
  for (let n = 1; ; n++) {
    const name = `${prefix}_${n}`;
    if (!taken.has(name)) return name;
  }
}

export function homeFlowNewVar(form: Parameters<typeof homeFlowNamesOf>[0]): HomeFlowVarForm {
  return {
    var: homeFlowNewName('number', homeFlowNamesOf(form)),
    name: '',
    min: 0,
    max: 100,
    whole: true,
    start: homeFlowBlankNumber(0),
  };
}

export function homeScriptNewParam(form: HomeScriptForm, kind: HomeScriptParamKind): HomeScriptParamForm {
  const param = homeFlowNewName('input', homeFlowNamesOf(form));
  const at = homeScriptPlaces(form, kind)
    .slice(0, 1)
    .map((p) => p.at);
  switch (kind) {
    case 'number':
      return { kind, param, name: '', min: 1, max: 60, whole: true };
    case 'target':
      return { kind, param, name: '', required: true, at, ranges: ['on'] };
    case 'value':
      return { kind, param, name: '', required: false, at, of: { is: 'switch' } };
    case 'scene':
      return { kind, param, name: '', required: true, at };
  }
}

/** Every step of a block and the blocks inside it, depth first. */
export function* homeFlowWalkForm(steps: readonly HomeFlowStepForm[]): Generator<HomeFlowStepForm> {
  for (const step of steps) {
    yield step;
    for (const block of homeFlowChildBlocks(step)) yield* homeFlowWalkForm(block.steps);
  }
}

/** The blocks straight inside a step, with their place under it (`branches.0.steps`, `otherwise`, `steps`). */
export function homeFlowChildBlocks(step: HomeFlowStepForm): { key: string; steps: HomeFlowStepForm[] }[] {
  switch (step.do) {
    case 'choose':
      return [
        ...step.branches.map((b, j) => ({ key: `branches.${j}.steps`, steps: b.steps })),
        { key: 'otherwise', steps: step.otherwise },
      ];
    case 'repeat':
      return [{ key: 'steps', steps: step.steps }];
    case 'parallel':
      return step.branches.map((b, j) => ({ key: `branches.${j}.steps`, steps: b.steps }));
    default:
      return [];
  }
}

/**
 * The steps an input of a kind may fill, by place (`do.0`, `do.2.steps.1`): a `set` for a device or a value, a `scene`
 * for a scene. Never a number: a number input is read as a kept number.
 */
export function homeScriptPlaces(
  form: Pick<HomeScriptForm, 'do'>,
  kind: HomeScriptParamKind,
): { at: string; step: HomeFlowPlainForm }[] {
  if (kind === 'number') return [];
  const want = kind === 'scene' ? 'scene' : 'set';
  const out: { at: string; step: HomeFlowPlainForm }[] = [];
  const visit = (steps: readonly HomeFlowStepForm[], at: string) =>
    steps.forEach((step, i) => {
      const here = `${at}.${i}`;
      if (step.do === want) out.push({ at: here, step: step as HomeFlowPlainForm });
      for (const block of homeFlowChildBlocks(step)) visit(block.steps, `${here}.${block.key}`);
    });
  visit(form.do, 'do');
  return out;
}

/* From the contract ---------------------------------------------------------------------------------------------- */

/** The automation editor's forms of a start, a condition or a plain step, read by its own converter. */
function ruleForms(parts: { when?: RuleWhen[]; onlyIf?: RuleIf[]; do?: RuleDo[] }): HomeRuleForm {
  const form = homeRuleFormOf({
    name: 'Flow',
    body: {
      kind: 'steps',
      when: parts.when ?? [],
      onlyIf: parts.onlyIf ?? [],
      do: parts.do ?? [],
      until: null,
    },
    takesOver: [],
  });
  if (!form) throw new Error('a rule of steps has a form');
  return form;
}

function termForm(t: FlowTerm): HomeFlowTermForm {
  if (typeof t === 'number') return { kind: 'fixed', value: t };
  if ('var' in t) return { kind: 'var', var: t.var };
  return { kind: 'read', value: t.read };
}

export function homeFlowNumberForm(n: FlowNumber): HomeFlowNumberForm {
  if (typeof n === 'object' && 'op' in n)
    return { kind: 'op', op: n.op, of: [termForm(n.of[0]), termForm(n.of[1])] };
  return termForm(n);
}

function testForm(test: ValueTest): HomeTestForm {
  return test.is === 'state' ? { is: 'state', states: [...test.states] } : { ...test };
}

function guardForm(g: FlowIf): HomeFlowGuardForm {
  if (g.if === 'var') return { if: 'var', var: g.var, is: g.test.is, than: g.test.than };
  if (g.if === 'waited') return { if: 'waited', wait: g.wait, came: g.came };
  return { if: 'rule', cond: ruleForms({ onlyIf: [g] }).onlyIf[0] as HomeIfForm };
}

function argForm(a: FlowArg): HomeFlowArgForm {
  switch (a.kind) {
    case 'number':
      return { kind: 'number', value: homeFlowNumberForm(a.value) };
    case 'target':
      return { kind: 'target', value: `${a.device}.${a.control}` };
    case 'value':
      return { kind: 'value', value: a.value };
    case 'scene':
      return { kind: 'scene', scene: a.scene };
  }
}

function stepForm(s: FlowStep): HomeFlowStepForm {
  switch (s.do) {
    case 'set':
    case 'scene':
    case 'wait':
      return ruleForms({ do: [s as RuleDo] }).do[0] as HomeFlowPlainForm;
    case 'delay':
      return { do: 'delay', seconds: homeFlowNumberForm(s.seconds) };
    case 'wait_until':
      return {
        do: 'wait_until',
        value: s.value,
        test: testForm(s.test),
        timeout: s.timeout,
        already: s.already,
        onTimeout: s.onTimeout,
        as: s.as ?? null,
      };
    case 'let':
      return { do: 'let', var: s.var, to: homeFlowNumberForm(s.to) };
    case 'stop':
      return { do: 'stop', error: s.error };
    case 'choose':
      return {
        do: 'choose',
        branches: s.branches.map((b) => ({ if: b.if.map(guardForm), steps: b.steps.map(stepForm) })),
        otherwise: s.otherwise.map(stepForm),
      };
    case 'repeat':
      return {
        do: 'repeat',
        times: homeFlowNumberForm(s.times),
        end: s.while ? 'while' : s.until ? 'until' : 'none',
        guards: (s.while ?? s.until ?? []).map(guardForm),
        steps: s.steps.map(stepForm),
      };
    case 'parallel':
      return { do: 'parallel', branches: s.branches.map((b) => ({ steps: b.steps.map(stepForm) })) };
    case 'call':
      return {
        do: 'call',
        script: s.script,
        revision: s.revision,
        wait: s.wait,
        args: s.args.map((a) => ({ param: a.param, arg: argForm(a) })),
      };
  }
}

function varForm(v: FlowVar): HomeFlowVarForm {
  return {
    var: v.var,
    name: v.name,
    min: v.min,
    max: v.max,
    whole: v.whole,
    start: homeFlowNumberForm(v.start),
  };
}

/** A saved flow's form, exactly as it is: every branch, number and call kept. */
export function homeFlowFormOf(name: string, body: FlowBody): HomeFlowForm {
  const parts = ruleForms({ when: body.when, onlyIf: body.onlyIf });
  return {
    name,
    when: parts.when,
    onlyIf: parts.onlyIf,
    runs: { mode: body.runs.mode, max: body.runs.max },
    vars: body.vars.map(varForm),
    do: body.do.map(stepForm),
  };
}

function valueOfForm(of: ScriptValueOf): HomeScriptValueOfForm {
  if (of.is === 'number') return { is: 'number', min: of.min, max: of.max, step: of.step };
  if (of.is === 'switch') return { is: 'switch' };
  return { is: 'choice', options: of.options.join(', ') };
}

function paramForm(p: ScriptParam): HomeScriptParamForm {
  switch (p.kind) {
    case 'number':
      return { kind: 'number', param: p.param, name: p.name, min: p.min, max: p.max, whole: p.whole };
    case 'target':
      return { ...p, at: [...p.at], ranges: [...p.ranges] };
    case 'value':
      return {
        kind: 'value',
        param: p.param,
        name: p.name,
        required: p.required,
        at: [...p.at],
        of: valueOfForm(p.of),
      };
    case 'scene':
      return { ...p, at: [...p.at] };
  }
}

/** A saved script's form, exactly as it is. */
export function homeScriptFormOf(script: {
  name: string;
  about: string;
  runs: { mode: FlowRunMode; max: number };
  params: readonly ScriptParam[];
  vars: readonly FlowVar[];
  do: readonly FlowStep[];
}): HomeScriptForm {
  return {
    name: script.name,
    about: script.about,
    runs: { ...script.runs },
    params: script.params.map(paramForm),
    vars: script.vars.map(varForm),
    do: script.do.map(stepForm),
  };
}

/** A call's inputs in its script's order: what the call gives each, and nothing for an optional one left out. */
export function homeFlowCallArgs(
  call: Extract<HomeFlowStepForm, { do: 'call' }>,
  script: Pick<ScriptLike, 'params'>,
): { param: ScriptParam; arg: HomeFlowArgForm }[] {
  return script.params.map((param) => ({
    param,
    arg: call.args.find((a) => a.param === param.param)?.arg ?? homeFlowBlankArg(param),
  }));
}

/** What a new call gives an input: a number to fill in, a device, value or scene to pick, or nothing when optional. */
export function homeFlowBlankArg(param: ScriptParam): HomeFlowArgForm {
  if (param.kind === 'number') return { kind: 'number', value: homeFlowBlankNumber() };
  if (!param.required) return { kind: 'none' };
  if (param.kind === 'target') return { kind: 'target', value: null };
  if (param.kind === 'scene') return { kind: 'scene', scene: null };
  return { kind: 'value', value: null };
}

/** A call of `script` at its revision now, with the inputs it already gave and blanks for the rest. */
export function homeFlowCallOf(
  call: Extract<HomeFlowStepForm, { do: 'call' }>,
  script: Pick<ScriptLike, 'script' | 'revision' | 'params'>,
): Extract<HomeFlowStepForm, { do: 'call' }> {
  const same = call.script === script.script;
  return {
    ...call,
    script: script.script,
    revision: script.revision,
    args: script.params.map((param) => {
      const kept = same ? call.args.find((a) => a.param === param.param)?.arg : undefined;
      return { param: param.param, arg: kept && kept.kind === param.kind ? kept : homeFlowBlankArg(param) };
    }),
  };
}

/* To the contract ------------------------------------------------------------------------------------------------ */

/** Why a part of the form can't be checked yet; the editors put the words beside it (`flows.ts`). */
export type HomeFlowFormWhy =
  | 'name'
  | 'about'
  | 'pick_script'
  | 'pick_scene'
  | 'number'
  | 'bounds'
  | 'start'
  | 'pick_var'
  | 'pick_wait'
  | 'pick_value'
  | 'pick_test'
  | 'timeout'
  | 'times'
  | 'max'
  | 'guards'
  | 'empty_block'
  | 'branches'
  | 'sides'
  | 'places'
  | 'ranges'
  | 'options'
  | 'step'
  | 'too_many';

/**
 * What keeps a form from being checked, at its place in the form (`do.2.branches.0.if.1`, `vars.0`, `runs`):
 * an automation part's own problem (`rule`), the flow form's (`form`), the contract's shape check (`shape`) or a call
 * that doesn't fit its script (`call`, as the Home box's draft names it).
 */
export type HomeFlowProblem =
  | { at: string; source: 'rule'; why: HomeFormWhy }
  | { at: string; source: 'form'; why: HomeFlowFormWhy }
  | { at: string; source: 'shape'; why: FlowShapeProblem | 'invalid' }
  | { at: string | null; source: 'call'; why: FlowProblemWhy; script: string | null; param: string | null };

export interface HomeFlowFormContext {
  choices?: HomeEditorChoices | null;
  minor?: number | null;
  lights?: HomeLightOptions;
  /**
   * The scripts a call may name: a script as the Home box keeps it, null for one it doesn't keep, undefined while it is
   * still being read (then the Home box's own check decides). Absent: calls aren't checked here.
   */
  scripts?: (id: string) => ScriptLike | null | undefined;
}

type Problems = HomeFlowProblem[];

const finite = (n: number | null | undefined): n is number => typeof n === 'number' && Number.isFinite(n);
const fits = (n: number) => Math.abs(n) <= FLOW_NUMBER_MAX;

function ruleOptions(ctx: HomeFlowFormContext) {
  return {
    ...(ctx.choices ? { choices: ctx.choices } : {}),
    ...(ctx.minor !== undefined ? { minor: ctx.minor } : {}),
    ...(ctx.lights ? { lights: ctx.lights } : {}),
  };
}

/** Runs the automation editor's check on one part, its problems put at the flow's place for it. */
function rulePart<T>(
  form: Omit<HomeRuleForm, 'name' | 'until' | 'takesOver'>,
  from: string,
  to: string,
  pick: (body: { when: RuleWhen[]; onlyIf: RuleIf[]; do: RuleDo[] }) => T,
  problems: Problems,
  ctx: HomeFlowFormContext,
): T | null {
  const out = homeRuleInput({ name: 'Flow', until: null, takesOver: [], ...form }, ruleOptions(ctx));
  if (out.ok) {
    const body = out.input.body as { when: RuleWhen[]; onlyIf: RuleIf[]; do: RuleDo[] };
    return pick(body);
  }
  for (const p of out.problems)
    if (p.at === from || p.at.startsWith(`${from}.`))
      problems.push({ at: `${to}${p.at.slice(from.length)}`, source: 'rule', why: p.why });
  return null;
}

const START: HomeWhenForm = { on: 'start' };
const ONE_WAIT: HomeDoForm = { do: 'wait', seconds: 1 };

function termInput(t: HomeFlowTermForm, at: string, problems: Problems): FlowTerm | null {
  if (t.kind === 'fixed') {
    if (!finite(t.value) || !fits(t.value)) {
      problems.push({ at, source: 'form', why: 'number' });
      return null;
    }
    return t.value;
  }
  if (t.kind === 'var') {
    if (!t.var) {
      problems.push({ at, source: 'form', why: 'pick_var' });
      return null;
    }
    return { var: t.var };
  }
  if (!t.value) {
    problems.push({ at, source: 'form', why: 'pick_value' });
    return null;
  }
  return { read: t.value };
}

function numberInput(n: HomeFlowNumberForm, at: string, problems: Problems): FlowNumber | null {
  if (n.kind !== 'op') return termInput(n, at, problems);
  const a = termInput(n.of[0], `${at}.of.0`, problems);
  const b = termInput(n.of[1], `${at}.of.1`, problems);
  return a === null || b === null ? null : { op: n.op, of: [a, b] };
}

function guardInput(
  g: HomeFlowGuardForm,
  at: string,
  problems: Problems,
  ctx: HomeFlowFormContext,
): FlowIf | null {
  if (g.if === 'var') {
    if (!g.var) problems.push({ at, source: 'form', why: 'pick_var' });
    if (!finite(g.than) || !fits(g.than)) problems.push({ at, source: 'form', why: 'number' });
    return g.var && finite(g.than) && fits(g.than)
      ? { if: 'var', var: g.var, test: { is: g.is, than: g.than } }
      : null;
  }
  if (g.if === 'waited') {
    if (!g.wait) {
      problems.push({ at, source: 'form', why: 'pick_wait' });
      return null;
    }
    return { if: 'waited', wait: g.wait, came: g.came };
  }
  return rulePart(
    { when: [START], onlyIf: [g.cond], do: [ONE_WAIT] },
    'onlyIf.0',
    at,
    (b) => b.onlyIf[0] ?? null,
    problems,
    ctx,
  );
}

function guardsInput(
  guards: readonly HomeFlowGuardForm[],
  at: string,
  owner: string,
  problems: Problems,
  ctx: HomeFlowFormContext,
): FlowIf[] {
  if (guards.length === 0) problems.push({ at: owner, source: 'form', why: 'guards' });
  if (guards.length > FLOW_GUARDS_MAX) problems.push({ at: owner, source: 'form', why: 'too_many' });
  return guards.flatMap((g, i) => {
    const one = guardInput(g, `${at}.${i}`, problems, ctx);
    return one ? [one] : [];
  });
}

function blockInput(
  steps: readonly HomeFlowStepForm[],
  at: string,
  min: 0 | 1,
  problems: Problems,
  ctx: HomeFlowFormContext,
): FlowStep[] {
  if (steps.length < min) problems.push({ at, source: 'form', why: 'empty_block' });
  if (steps.length > FLOW_BLOCK_STEPS_MAX) problems.push({ at, source: 'form', why: 'too_many' });
  return steps.flatMap((s, i) => {
    const one = stepInput(s, `${at}.${i}`, problems, ctx);
    return one ? [one] : [];
  });
}

function splitValue(id: string): { device: string; control: string } {
  const dot = id.lastIndexOf('.');
  return { device: id.slice(0, dot), control: id.slice(dot + 1) };
}

function argInput(a: HomeFlowArgForm, param: string, at: string, problems: Problems): FlowArg | null {
  switch (a.kind) {
    case 'none':
      return null;
    case 'number': {
      const value = numberInput(a.value, at, problems);
      return value === null ? null : { kind: 'number', param, value };
    }
    case 'target':
      if (!a.value) {
        problems.push({ at, source: 'form', why: 'pick_value' });
        return null;
      }
      return { kind: 'target', param, ...splitValue(a.value) };
    case 'value':
      if (a.value === null || (typeof a.value === 'number' && !finite(a.value))) {
        problems.push({ at, source: 'form', why: 'pick_value' });
        return null;
      }
      return { kind: 'value', param, value: a.value };
    case 'scene':
      if (!a.scene) {
        problems.push({ at, source: 'form', why: 'pick_scene' });
        return null;
      }
      return { kind: 'scene', param, scene: a.scene };
  }
}

function stepInput(
  s: HomeFlowStepForm,
  at: string,
  problems: Problems,
  ctx: HomeFlowFormContext,
): FlowStep | null {
  const before = problems.length;
  const ok = () => problems.length === before;
  switch (s.do) {
    case 'set':
    case 'scene':
    case 'wait':
      return rulePart(
        { when: [START], onlyIf: [], do: [s] },
        'do.0',
        at,
        (b) => (b.do[0] as FlowStep | undefined) ?? null,
        problems,
        ctx,
      );
    case 'delay': {
      // A fixed number of seconds is a wait, which is what the Home box keeps for it.
      if (s.seconds.kind === 'fixed') {
        const n = s.seconds.value;
        if (!finite(n) || !Number.isInteger(n) || n < 1 || n > FLOW_WAIT_MAX_SECONDS) {
          problems.push({ at, source: 'form', why: 'timeout' });
          return null;
        }
        return { do: 'wait', seconds: n };
      }
      const seconds = numberInput(s.seconds, `${at}.seconds`, problems);
      return seconds === null ? null : { do: 'delay', seconds };
    }
    case 'wait_until': {
      if (!s.value) problems.push({ at, source: 'form', why: 'pick_value' });
      else if (!s.test || (s.test.is === 'state' && s.test.states.length !== 1))
        problems.push({ at, source: 'form', why: 'pick_test' });
      else if ((s.test.is === 'above' || s.test.is === 'below') && !finite(s.test.than))
        problems.push({ at, source: 'form', why: 'number' });
      if (
        !finite(s.timeout) ||
        !Number.isInteger(s.timeout) ||
        s.timeout < 1 ||
        s.timeout > FLOW_WAIT_MAX_SECONDS
      )
        problems.push({ at, source: 'form', why: 'timeout' });
      if (!ok() || !s.value || !s.test || s.timeout === null) return null;
      return {
        do: 'wait_until',
        value: s.value,
        test: s.test as ValueTest,
        timeout: s.timeout,
        already: s.already,
        onTimeout: s.onTimeout,
        ...(s.as ? { as: s.as } : {}),
      };
    }
    case 'let': {
      if (!s.var) problems.push({ at, source: 'form', why: 'pick_var' });
      const to = numberInput(s.to, `${at}.to`, problems);
      return s.var && to !== null ? { do: 'let', var: s.var, to } : null;
    }
    case 'stop':
      return { do: 'stop', error: s.error };
    case 'choose': {
      if (s.branches.length === 0) problems.push({ at, source: 'form', why: 'branches' });
      if (s.branches.length > FLOW_CHOICES_MAX) problems.push({ at, source: 'form', why: 'too_many' });
      const branches = s.branches.map((b, j) => ({
        if: guardsInput(b.if, `${at}.branches.${j}.if`, `${at}.branches.${j}`, problems, ctx),
        steps: blockInput(b.steps, `${at}.branches.${j}.steps`, 1, problems, ctx),
      }));
      const otherwise = blockInput(s.otherwise, `${at}.otherwise`, 0, problems, ctx);
      return ok() ? ({ do: 'choose', branches, otherwise } as FlowStep) : null;
    }
    case 'repeat': {
      let times: FlowNumber | null;
      if (s.times.kind === 'fixed') {
        const n = s.times.value;
        times = finite(n) && Number.isInteger(n) && n >= 1 && n <= FLOW_TURNS_MAX ? n : null;
        if (times === null) problems.push({ at: `${at}.times`, source: 'form', why: 'times' });
      } else times = numberInput(s.times, `${at}.times`, problems);
      const guards = s.end === 'none' ? [] : guardsInput(s.guards, `${at}.guards`, at, problems, ctx);
      const steps = blockInput(s.steps, `${at}.steps`, 1, problems, ctx);
      if (!ok() || times === null) return null;
      return {
        do: 'repeat',
        times,
        ...(s.end === 'while' ? { while: guards } : s.end === 'until' ? { until: guards } : {}),
        steps,
      } as FlowStep;
    }
    case 'parallel': {
      if (s.branches.length < 2 || s.branches.length > FLOW_PARALLEL_MAX)
        problems.push({ at, source: 'form', why: 'sides' });
      const branches = s.branches.map((b, j) => ({
        steps: blockInput(b.steps, `${at}.branches.${j}.steps`, 1, problems, ctx),
      }));
      return ok() ? ({ do: 'parallel', branches } as FlowStep) : null;
    }
    case 'call': {
      if (!s.script || s.revision === null) {
        problems.push({ at, source: 'form', why: 'pick_script' });
        return null;
      }
      if (s.args.length > FLOW_PARAMS_MAX) problems.push({ at, source: 'form', why: 'too_many' });
      const args = s.args.flatMap((a, i) => {
        const one = argInput(a.arg, a.param, `${at}.args.${i}`, problems);
        return one ? [one] : [];
      });
      return ok() ? { do: 'call', script: s.script, revision: s.revision, wait: s.wait, args } : null;
    }
  }
}

function runsInput(runs: HomeFlowRunsForm, problems: Problems): { mode: FlowRunMode; max: number } | null {
  if (runs.mode === 'restart' || runs.mode === 'single') return { mode: runs.mode, max: 1 };
  if (!finite(runs.max) || !Number.isInteger(runs.max) || runs.max < 1 || runs.max > FLOW_RUNS_MAX) {
    problems.push({ at: 'runs', source: 'form', why: 'max' });
    return null;
  }
  return { mode: runs.mode, max: runs.max };
}

function varsInput(vars: readonly HomeFlowVarForm[], problems: Problems): FlowVar[] {
  if (vars.length > FLOW_VARS_MAX) problems.push({ at: 'vars', source: 'form', why: 'too_many' });
  return vars.flatMap((v, i) => {
    const at = `vars.${i}`;
    const before = problems.length;
    const name = v.name.trim();
    if (!name || name.length > 80) problems.push({ at, source: 'form', why: 'name' });
    if (!finite(v.min) || !finite(v.max) || !fits(v.min) || !fits(v.max))
      problems.push({ at, source: 'form', why: 'number' });
    else if (v.min >= v.max) problems.push({ at, source: 'form', why: 'bounds' });
    const start = numberInput(v.start, `${at}.start`, problems);
    if (
      typeof start === 'number' &&
      finite(v.min) &&
      finite(v.max) &&
      (start < v.min || start > v.max || (v.whole && !Number.isInteger(start)))
    )
      problems.push({ at: `${at}.start`, source: 'form', why: 'start' });
    if (problems.length !== before || start === null || v.min === null || v.max === null) return [];
    return [{ var: v.var, name, min: v.min, max: v.max, whole: v.whole, start }];
  });
}

/** Where the contract refused a part, as the form's place: a repeat's `while` or `until` is its `guards`. */
function formPath(path: readonly PropertyKey[]): string {
  return path
    .map(String)
    .join('.')
    .replace(/\.(while|until)(?=\.|$)/g, '.guards');
}

function shapeProblems(
  issues: readonly { path: readonly PropertyKey[]; message: string }[],
  problems: Problems,
) {
  const known = new Set<string>(FLOW_SHAPE_PROBLEMS);
  const seen = new Set<string>();
  for (const issue of issues) {
    const why = known.has(issue.message) ? (issue.message as FlowShapeProblem) : 'invalid';
    const at = formPath(issue.path);
    const key = `${at}|${why}`;
    if (seen.has(key)) continue;
    seen.add(key);
    problems.push({ at, source: 'shape', why });
  }
}

/** Whether every script a flow calls is known here, so its calls can be checked as the Home box will. */
function scriptsKnown(
  steps: readonly FlowStep[],
  scripts: NonNullable<HomeFlowFormContext['scripts']>,
): boolean {
  const ids = new Set<string>();
  const visit = (block: readonly FlowStep[], depth: number) => {
    for (const s of block) {
      if (s.do === 'call') {
        ids.add(s.script);
        const known = scripts(s.script);
        if (known && depth < 4) visit(known.do, depth + 1);
      }
      if (s.do === 'choose') {
        for (const b of s.branches) visit(b.steps, depth);
        visit(s.otherwise, depth);
      }
      if (s.do === 'repeat') visit(s.steps, depth);
      if (s.do === 'parallel') for (const b of s.branches) visit(b.steps, depth);
    }
  };
  visit(steps, 0);
  return [...ids].every((id) => scripts(id) !== undefined);
}

export type HomeFlowResult =
  | { ok: true; name: string; body: FlowBody }
  | { ok: false; problems: HomeFlowProblem[] };

/**
 * A flow's form as `rules.flows` drafts it, or what keeps it from being drafted: each part's own problem at its place,
 * then the contract's check of the whole, then (with `scripts`) every call against the script it names, as the Home box
 * expands it. Nothing is left out or guessed: a part that doesn't fit is a problem, never dropped.
 */
export function homeFlowInput(form: HomeFlowForm, ctx: HomeFlowFormContext = {}): HomeFlowResult {
  const problems: Problems = [];
  const name = form.name.trim();
  if (!name || name.length > 80) problems.push({ at: 'name', source: 'form', why: 'name' });
  if (form.when.some((w) => w.on === 'alert_answer'))
    problems.push({ at: 'when', source: 'form', why: 'too_many' });
  const top = rulePart(
    { when: form.when, onlyIf: form.onlyIf, do: [ONE_WAIT] },
    'when',
    'when',
    (b) => b,
    problems,
    ctx,
  );
  // The conditions' own problems, at their own places (the same check named them `onlyIf.n`).
  if (!top)
    for (const p of homeRuleInput(
      { name: 'Flow', when: [START], onlyIf: form.onlyIf, do: [ONE_WAIT], until: null, takesOver: [] },
      ruleOptions(ctx),
    ).ok
      ? []
      : (
          homeRuleInput(
            { name: 'Flow', when: [START], onlyIf: form.onlyIf, do: [ONE_WAIT], until: null, takesOver: [] },
            ruleOptions(ctx),
          ) as { problems: { at: string; why: HomeFormWhy }[] }
        ).problems)
      if (p.at.startsWith('onlyIf')) problems.push({ at: p.at, source: 'rule', why: p.why });
  const runs = runsInput(form.runs, problems);
  const vars = varsInput(form.vars, problems);
  const steps = blockInput(form.do, 'do', 1, problems, ctx);
  if (problems.length || !top || !runs) return { ok: false, problems };
  const parsed = FlowBody.safeParse({ when: top.when, onlyIf: top.onlyIf, runs, vars, do: steps });
  if (!parsed.success) {
    shapeProblems(parsed.error.issues, problems);
    return { ok: false, problems };
  }
  if (ctx.scripts && scriptsKnown(parsed.data.do, ctx.scripts)) {
    const lookup = ctx.scripts;
    const expanded = flowExpand(parsed.data, (id) => lookup(id) ?? null);
    for (const p of expanded.problems)
      problems.push({ at: p.at, source: 'call', why: p.why, script: p.script, param: p.param });
    if (problems.length) return { ok: false, problems };
  }
  return { ok: true, name, body: parsed.data };
}

type ScriptSave = Extract<RulesFlowsInput, { action: 'script.save' }>;
export type HomeScriptFields = Omit<ScriptSave, 'action' | 'request' | 'script' | 'revision'>;

const WORD = /^[a-z][a-z0-9_]{0,39}$/;

function valueOfInput(of: HomeScriptValueOfForm, at: string, problems: Problems): ScriptValueOf | null {
  if (of.is === 'switch') return { is: 'switch' };
  if (of.is === 'choice') {
    const options = of.options
      .split(',')
      .map((o) => o.trim())
      .filter(Boolean);
    if (
      options.length < 2 ||
      options.length > 16 ||
      new Set(options).size !== options.length ||
      !options.every((o) => WORD.test(o))
    ) {
      problems.push({ at, source: 'form', why: 'options' });
      return null;
    }
    return { is: 'choice', options };
  }
  if (!finite(of.min) || !finite(of.max) || !finite(of.step) || of.step <= 0) {
    problems.push({ at, source: 'form', why: 'number' });
    return null;
  }
  if (of.min >= of.max) {
    problems.push({ at, source: 'form', why: 'bounds' });
    return null;
  }
  if (of.step > of.max - of.min) {
    problems.push({ at, source: 'form', why: 'step' });
    return null;
  }
  return { is: 'number', min: of.min, max: of.max, step: of.step };
}

function paramInput(p: HomeScriptParamForm, at: string, problems: Problems): ScriptParam | null {
  const before = problems.length;
  const name = p.name.trim();
  if (!name || name.length > 80) problems.push({ at, source: 'form', why: 'name' });
  if (p.kind === 'number') {
    if (!finite(p.min) || !finite(p.max) || !fits(p.min) || !fits(p.max))
      problems.push({ at, source: 'form', why: 'number' });
    else if (p.min >= p.max) problems.push({ at, source: 'form', why: 'bounds' });
    if (problems.length !== before || p.min === null || p.max === null) return null;
    return { kind: 'number', param: p.param, name, min: p.min, max: p.max, whole: p.whole };
  }
  if (p.at.length === 0 || p.at.length > FLOW_SLOTS_MAX) problems.push({ at, source: 'form', why: 'places' });
  const fixed = { param: p.param, name, required: p.required, at: [...new Set(p.at)] };
  if (p.kind === 'target') {
    if (p.ranges.length === 0) problems.push({ at, source: 'form', why: 'ranges' });
    return problems.length === before ? { kind: 'target', ...fixed, ranges: [...new Set(p.ranges)] } : null;
  }
  if (p.kind === 'scene') return problems.length === before ? { kind: 'scene', ...fixed } : null;
  const of = valueOfInput(p.of, at, problems);
  return problems.length === before && of ? { kind: 'value', ...fixed, of } : null;
}

export type HomeScriptResult =
  | { ok: true; fields: HomeScriptFields }
  | { ok: false; problems: HomeFlowProblem[] };

/**
 * A script's form as `script.save` takes it, or what keeps it from being saved: each part at its place, then the
 * contract's own check of its names and of the steps each input fills.
 */
export function homeScriptInput(form: HomeScriptForm, ctx: HomeFlowFormContext = {}): HomeScriptResult {
  const problems: Problems = [];
  const name = form.name.trim();
  if (!name || name.length > 80) problems.push({ at: 'name', source: 'form', why: 'name' });
  const about = form.about.trim();
  // A script's line about it is one line of at most 280 characters.
  if (!about || about.length > 280 || /\p{Cc}/u.test(about))
    problems.push({ at: 'about', source: 'form', why: 'about' });
  const runs = runsInput(form.runs, problems);
  if (form.params.length > FLOW_PARAMS_MAX) problems.push({ at: 'params', source: 'form', why: 'too_many' });
  const params = form.params.flatMap((p, i) => {
    const one = paramInput(p, `params.${i}`, problems);
    return one ? [one] : [];
  });
  const vars = varsInput(form.vars, problems);
  const steps = blockInput(form.do, 'do', 1, problems, ctx);
  if (problems.length || !runs) return { ok: false, problems };
  const fields: HomeScriptFields = { name, about, runs, params, vars, do: steps } as HomeScriptFields;
  const parsed = RulesFlowsInputSchema.safeParse({
    action: 'script.save',
    ...fields,
    request: 'script-check',
  });
  if (!parsed.success) {
    shapeProblems(
      parsed.error.issues.map((i) => ({
        // A place an input fills is the input's problem.
        path: i.path[0] === 'params' ? i.path.slice(0, 2) : i.path,
        message: i.message,
      })),
      problems,
    );
    return { ok: false, problems };
  }
  const { action: _a, request: _r, ...checked } = parsed.data as ScriptSave;
  return { ok: true, fields: checked as HomeScriptFields };
}

/**
 * The problems at one place of a form and in its own fields, never those of the steps inside it: `do.1` has
 * `do.1.seconds`'s and `do.1.branches.0`'s, never `do.1.branches.0.steps.2`'s, which that step shows itself.
 */
export function homeFlowProblemsAt(problems: readonly HomeFlowProblem[], at: string): HomeFlowProblem[] {
  return problems.filter((p) => {
    if (p.at === null) return false;
    if (p.at === at) return true;
    if (!p.at.startsWith(`${at}.`)) return false;
    const rest = p.at.slice(at.length + 1);
    return !/(^|\.)(steps|otherwise)\.\d/.test(rest) && !/^(branches\.\d+\.)?(steps|otherwise)$/.test(rest);
  });
}

/** Removes a step's place from a list of places, and moves later places of the same block up by one. */
export function homeScriptPlacesAfterRemove(places: readonly string[], removed: string): string[] {
  const block = removed.slice(0, removed.lastIndexOf('.'));
  const index = Number(removed.slice(removed.lastIndexOf('.') + 1));
  return places.flatMap((p) => {
    if (p === removed || p.startsWith(`${removed}.`)) return [];
    if (!p.startsWith(`${block}.`)) return [p];
    const rest = p.slice(block.length + 1);
    const n = Number(rest.split('.')[0]);
    if (!Number.isInteger(n) || n < index) return [p];
    return [`${block}.${n - 1}${rest.slice(String(n).length)}`];
  });
}
