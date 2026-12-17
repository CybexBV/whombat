/**
 * Home API 2.36: flows (HOM-300), routines a person makes on the Home box without Home Assistant that choose between
 * guarded branches, repeat, run branches in parallel, wait for a value with a timeout and call reusable scripts. Nothing
 * here is a second engine: each part is one the rule engine already runs for what Bring in keeps of Home Assistant's
 * scripts and control flow (R3, R4), and the Home box compiles a flow into exactly those parts.
 *
 * - **Rules and steps as they are.** A flow starts on `RuleWhen`s (never an alert's answer), holds only while its
 *   `RuleIf`s hold, and its plain steps are `RuleDo`'s `set`, `scene` and `wait`, as a rule of steps writes them. What a
 *   rule of steps can say stays one: a flow is only for what it can't (`plain_rule`).
 * - **Flow steps.** A choice of guarded branches with an otherwise; a repeat a fixed or worked-out number of times, at
 *   most 16, with a `while` or an `until`; parallel branches that all end before the next step; a wait for a value with
 *   a timeout that goes on or stops, whose outcome a later guard may test (`as`); a delay worked out when it is
 *   reached; a number put into a variable; a stop, which may fail the run; and a call of a reusable script, waited for
 *   or only started. The engine runs no message, mode, flag or helper step inside these, so a flow has none.
 * - **Run modes.** A flow and a script each run `restart` (a new start stops the run going), `single` (a start while
 *   one runs is turned away), `queued` (in turn, `max` going and waiting) or `parallel` (`max` at once). A script keeps
 *   its mode across every routine that calls it: one table of runs.
 * - **Typed names, never expressions.** A variable holds a number within its bounds, whole or not; a number is a fixed
 *   number, a variable, a reading of a value, or one of five fixed operators on two of those. A guard is a `RuleIf`, a
 *   variable above, below or equal to a number, or how a named wait ended. No template, code, service or free text.
 * - **Scripts with typed parameters.** A number worked out at the call in the caller's scope and held for that run, or a
 *   target, a value or a scene written into that call's copy of the script's steps at places the script names, as a
 *   template's slots do. So every write a flow can make is a fixed target, and `flowExpand` lists them all.
 * - **Bounded as the engine is.** Three levels of choices, repeats, parallels and calls (the schema itself has no
 *   fourth), 16 steps in a block, 64 in all with each call's copy, 16 calls, scripts three deep, 16 names in a scope
 *   and `FLOW_MAX_BYTES` of JSON for a flow or a script.
 *
 * Everything here is pure, so the apps check a flow the way the Home box does before it looks at the home itself.
 */
import { z } from 'zod';
import { DeviceId, Name, SceneId, StateWord, Timestamp, ValueId } from '../common.js';
import { ValueWord } from '../control.js';
import { homeJsonBytes } from '../sizes.js';
import { RuleDo, RuleIf, RuleWhen, type StepsBody, ValueTest } from './rules.js';
import { HELPER_DEVICE, type TargetArg as TargetArgSchema, WorkshopRevision } from './rules-workshop.js';

/** The minor of major 2 that brought flows. */
export const HOME_FLOWS_MINOR = 36;

/** Steps in one block: the top, a branch, an otherwise, a repeat or a script (`RULE_STEPS_MAX`). */
export const FLOW_BLOCK_STEPS_MAX = 16;
/** Steps in all, each variable's start and every call's copy of its script counted (the engine's action nodes). */
export const FLOW_NODES_MAX = 64;
/** Levels of choices, repeats, parallels and calls, one inside another (the engine's control depth). */
export const FLOW_DEPTH_MAX = 3;
/** Branches of a choice, branches of a parallel step, and guards of one branch, `onlyIf`, `while` or `until`. */
export const FLOW_CHOICES_MAX = 8;
export const FLOW_PARALLEL_MAX = 8;
export const FLOW_GUARDS_MAX = 8;
/** Turns of one repeat, counted or worked out (the engine's loop bound). */
export const FLOW_TURNS_MAX = 16;
/** Runs of one flow or script going and waiting (`queued`) or going (`parallel`). */
export const FLOW_RUNS_MAX = 10;
/** Names in one scope (variables, parameters and named waits: the engine's run slots), and of each kind. */
export const FLOW_NAMES_MAX = 16;
export const FLOW_VARS_MAX = 8;
export const FLOW_PARAMS_MAX = 8;
/** Places one fixed parameter fills. */
export const FLOW_SLOTS_MAX = 8;
/** Calls in one flow, nested ones and each copy counted, and scripts calling scripts. */
export const FLOW_CALLS_MAX = 16;
export const FLOW_SCRIPT_DEPTH_MAX = 3;
/** The longest wait, delay or timeout, in seconds. */
export const FLOW_WAIT_MAX_SECONDS = 3600;
/** The largest number a flow names. */
export const FLOW_NUMBER_MAX = 1_000_000;
/**
 * The most bytes a flow's body or a script takes as UTF-8 JSON (`homeJsonBytes`). With it every answer that carries one
 * body and its checks stays inside one Home message (`HOME_MESSAGE_MAX_BYTES`).
 */
export const FLOW_MAX_BYTES = 16_384;
/** The most scripts a Home box keeps. */
export const FLOW_SCRIPTS_MAX = 64;

export const ScriptId = z.string().regex(/^hp_[a-z2-7]{16}$/);
export type ScriptId = z.infer<typeof ScriptId>;
/** A flow's or a script's revision: every save makes a new one, and a change names the one it saw. */
export const FlowRevision = WorkshopRevision;
/** A variable's, a parameter's or a named wait's name. */
export const FlowName = z.string().regex(/^[a-z][a-z0-9_]{0,31}$/);
export type FlowName = z.infer<typeof FlowName>;

const unique = <T>(all: readonly T[]): boolean => new Set(all).size === all.length;
const FlowLiteral = z.number().min(-FLOW_NUMBER_MAX).max(FLOW_NUMBER_MAX);
const AboutText = z
  .string()
  .trim()
  .min(1)
  .max(280)
  .regex(/^[^\p{Cc}]*$/u, 'one line');

/* Numbers and variables ------------------------------------------------------------------------------------------ */

/** A fixed number, a variable or parameter in scope, or what a value reads now (a number, or the run stops there). */
export const FlowTerm = z.union([
  FlowLiteral,
  z.strictObject({ var: FlowName }),
  z.strictObject({ read: ValueId }),
]);
export type FlowTerm = z.infer<typeof FlowTerm>;
/** The only operators: no division, no text, no nesting. */
export const FLOW_OPS = ['add', 'subtract', 'multiply', 'min', 'max'] as const;
/** A number a flow works out when the step is reached: a term, or one operator on two terms. */
export const FlowNumber = z.union([
  FlowTerm,
  z.strictObject({ op: z.enum(FLOW_OPS), of: z.tuple([FlowTerm, FlowTerm]) }),
]);
export type FlowNumber = z.infer<typeof FlowNumber>;

/**
 * A variable: a number every run (of the flow, or of the script at each call) starts with `start`, kept within `min` and
 * `max` (and whole, when `whole`) every time it is set, so it never holds what it says it can't.
 */
export const FlowVar = z
  .strictObject({
    var: FlowName,
    name: Name,
    min: FlowLiteral,
    max: FlowLiteral,
    whole: z.boolean(),
    start: FlowNumber,
  })
  .refine((v) => v.min < v.max, 'min below max')
  .refine(
    (v) =>
      typeof v.start !== 'number' ||
      (v.start >= v.min && v.start <= v.max && (!v.whole || Number.isInteger(v.start))),
    { message: 'a fixed start fits', path: ['start'] },
  );
export type FlowVar = z.infer<typeof FlowVar>;

/* Run modes ------------------------------------------------------------------------------------------------------ */

export const FLOW_RUN_MODES = ['restart', 'single', 'queued', 'parallel'] as const;
export const FlowRunMode = z.enum(FLOW_RUN_MODES);
export type FlowRunMode = z.infer<typeof FlowRunMode>;
/** How a flow or a script takes another start while it runs. `restart` and `single` keep one run. */
export const FlowRuns = z
  .strictObject({ mode: FlowRunMode, max: z.int().min(1).max(FLOW_RUNS_MAX) })
  .refine(
    (r) => r.max === 1 || r.mode === 'queued' || r.mode === 'parallel',
    'one run for restart and single',
  );
export type FlowRuns = z.infer<typeof FlowRuns>;

/* Guards --------------------------------------------------------------------------------------------------------- */

/** A guard: a rule's own condition, a variable or parameter against a number, or how a named wait ended. */
export const FlowIf = z.discriminatedUnion('if', [
  ...RuleIf.options,
  z.strictObject({
    if: z.literal('var'),
    var: FlowName,
    test: z.strictObject({ is: z.enum(['above', 'below', 'equal']), than: FlowLiteral }),
  }),
  /** `came`: the value passed before the timeout (or already did); false: the wait timed out and went on. */
  z.strictObject({ if: z.literal('waited'), wait: FlowName, came: z.boolean() }),
]);
export type FlowIf = z.infer<typeof FlowIf>;
const FlowGuards = z.array(FlowIf).min(1).max(FLOW_GUARDS_MAX);

/* Steps ---------------------------------------------------------------------------------------------------------- */

/** `RuleDo`'s own `set`, `scene` and `wait`, exactly as a rule of steps writes them. */
const [SetDo, SceneDo, WaitDo] = RuleDo.options;
export const FLOW_RULE_STEPS = [SetDo, SceneDo, WaitDo].map((o) => o.shape.do.value);

/** A delay worked out when the step is reached: whole seconds from 1 to 3600, or the run ends there. */
const DelayStep = z
  .strictObject({ do: z.literal('delay'), seconds: FlowNumber })
  .refine((s) => typeof s.seconds !== 'number', { message: 'a fixed delay is a wait', path: ['seconds'] });

/**
 * Wait until `value` passes `test`, at most `timeout` seconds; `already`: a reading that passes now ends it at once.
 * On a timeout the run goes on or stops; `as` names how it ended for later guards in the same block (`waited`).
 */
const WaitUntilStep = z
  .strictObject({
    do: z.literal('wait_until'),
    value: ValueId,
    test: ValueTest,
    timeout: z.int().min(1).max(FLOW_WAIT_MAX_SECONDS),
    already: z.boolean(),
    onTimeout: z.enum(['go_on', 'stop']),
    as: FlowName.optional(),
  })
  .refine((s) => s.test.is !== 'state' || s.test.states.length === 1, {
    message: 'a wait waits for one state',
    path: ['test'],
  });

/** Put a number into a variable: held within its bounds. Never inside a parallel branch. */
const LetStep = z.strictObject({ do: z.literal('let'), var: FlowName, to: FlowNumber });

/** End the run (in a script: the script; its caller goes on); `error` fails it instead. Never in a parallel branch. */
const StopStep = z.strictObject({ do: z.literal('stop'), error: z.boolean() });

/** A fixed value for a `value` parameter: on or off, a number or a state word. */
const FixedValue = z.union([z.boolean(), FlowLiteral, StateWord]);

/** One argument of a call, of its parameter's kind. */
export const FlowArg = z.discriminatedUnion('kind', [
  /** Worked out at the call, in the caller's scope, and held for that run (a queued call too). */
  z.strictObject({ kind: z.literal('number'), param: FlowName, value: FlowNumber }),
  /** Written into this call's copy of the script's steps when the flow is saved. */
  z.strictObject({ kind: z.literal('target'), param: FlowName, device: DeviceId, control: ValueWord }),
  z.strictObject({ kind: z.literal('value'), param: FlowName, value: FixedValue }),
  z.strictObject({ kind: z.literal('scene'), param: FlowName, scene: SceneId }),
]);
export type FlowArg = z.infer<typeof FlowArg>;

/** Call a script at the revision the person saw: `wait` for it to end, or start it and go on. */
const CallStep = z
  .strictObject({
    do: z.literal('call'),
    script: ScriptId,
    revision: FlowRevision,
    wait: z.boolean(),
    args: z.array(FlowArg).max(FLOW_PARAMS_MAX),
  })
  .refine((c) => unique(c.args.map((a) => a.param)), { message: 'each parameter once', path: ['args'] });

/** A step no other step is inside of: the only kind on the deepest level. */
export const FlowLeafStep = z.discriminatedUnion('do', [
  SetDo,
  SceneDo,
  WaitDo,
  DelayStep,
  WaitUntilStep,
  LetStep,
  StopStep,
]);
export type FlowLeafStep = z.infer<typeof FlowLeafStep>;
export type FlowCall = z.infer<typeof CallStep>;

/** Guarded branches: the first whose guards all hold runs; none holding runs `otherwise` (which may be empty). */
export interface FlowChoose {
  do: 'choose';
  branches: { if: FlowIf[]; steps: FlowStep[] }[];
  otherwise: FlowStep[];
}
/** `times` turns (at most 16), ending early when `while` stops holding before a turn or `until` holds after one. */
export interface FlowRepeat {
  do: 'repeat';
  times: FlowNumber;
  while?: FlowIf[] | undefined;
  until?: FlowIf[] | undefined;
  steps: FlowStep[];
}
/** Branches run at once; the next step waits until each has ended. */
export interface FlowParallel {
  do: 'parallel';
  branches: { steps: FlowStep[] }[];
}
export type FlowStep = FlowLeafStep | FlowChoose | FlowRepeat | FlowParallel | FlowCall;

const blocks = new Map<string, z.ZodType<FlowStep[]>>();

/**
 * The steps of a block at `level` (0 is the top). A choice, repeat, parallel step or call takes its steps one level
 * down, and the deepest level holds no such step: so the schema itself refuses a fourth level.
 */
function blockAt(level: number, min: 0 | 1): z.ZodType<FlowStep[]> {
  const key = `${level}.${min}`;
  const known = blocks.get(key);
  if (known) return known;
  let block: z.ZodType<FlowStep[]>;
  if (level >= FLOW_DEPTH_MAX) block = z.array(FlowLeafStep).min(min).max(FLOW_BLOCK_STEPS_MAX);
  else {
    const inner = blockAt(level + 1, 1);
    const Choose = z.strictObject({
      do: z.literal('choose'),
      branches: z
        .array(z.strictObject({ if: FlowGuards, steps: inner }))
        .min(1)
        .max(FLOW_CHOICES_MAX),
      otherwise: blockAt(level + 1, 0),
    });
    const Repeat = z
      .strictObject({
        do: z.literal('repeat'),
        times: FlowNumber,
        while: FlowGuards.optional(),
        until: FlowGuards.optional(),
        steps: inner,
      })
      .refine((r) => r.while === undefined || r.until === undefined, 'while or until, not both')
      .refine(
        (r) =>
          typeof r.times !== 'number' ||
          (Number.isInteger(r.times) && r.times >= 1 && r.times <= FLOW_TURNS_MAX),
        { message: 'whole turns, 1 to 16', path: ['times'] },
      );
    const Parallel = z.strictObject({
      do: z.literal('parallel'),
      branches: z
        .array(z.strictObject({ steps: inner }))
        .min(2)
        .max(FLOW_PARALLEL_MAX),
    });
    block = z
      .array(
        z.discriminatedUnion('do', [
          SetDo,
          SceneDo,
          WaitDo,
          DelayStep,
          WaitUntilStep,
          LetStep,
          StopStep,
          Choose,
          Repeat,
          Parallel,
          CallStep,
        ]),
      )
      .min(min)
      .max(FLOW_BLOCK_STEPS_MAX);
  }
  blocks.set(key, block);
  return block;
}

/** A flow's own steps, from the top. */
export const FlowSteps = blockAt(0, 1);
/** A script's steps: a call is a level already, so they start one down. */
export const ScriptSteps = blockAt(1, 1);

/**
 * Where a step is in a flow's or a script's steps: `do.2`, `do.2.branches.0.steps.1`, `do.2.otherwise.0`,
 * `do.2.steps.0`. Only these words and numbers.
 */
export const FLOW_STEP_PATH_RE = /^do\.\d{1,2}(?:\.(?:branches\.\d\.steps|otherwise|steps)\.\d{1,2}){0,3}$/;
export const FlowStepPath = z.string().regex(FLOW_STEP_PATH_RE);
/** A step of a flow with each call's copy of its script inside it (`do.3.script.0`): what a dry run names. */
export const FLOW_PLACE_RE =
  /^do\.\d{1,2}(?:\.(?:branches\.\d\.steps|otherwise|steps|script)\.\d{1,2}){0,3}$/;
export const FlowPlace = z.string().regex(FLOW_PLACE_RE);
/** Where a problem is: a step, a guard, an argument, a variable, a parameter (`do.1.args.0`, `onlyIf.2`, `vars.0`). */
export const FlowAt = z
  .string()
  .max(128)
  .regex(/^[a-zA-Z]+(?:\.(?:[a-zA-Z]+|\d{1,3}))*$/);

/* Bodies and scripts --------------------------------------------------------------------------------------------- */

/** Why a flow's or a script's shape doesn't hold, as a field's message. The apps check the same (`flowShapeIssues`). */
export const FLOW_SHAPE_PROBLEMS = [
  'name_twice',
  'name_unknown',
  'not_a_var',
  'not_a_wait',
  'too_many_names',
  'let_in_parallel',
  'stop_in_parallel',
  'helper_step',
  'too_many_steps',
  'too_big',
  'slot_gone',
  'slot_field',
  'slot_twice',
  'slot_value',
] as const;
export type FlowShapeProblem = (typeof FLOW_SHAPE_PROBLEMS)[number];
export interface FlowShapeIssue {
  readonly path: (string | number)[];
  readonly why: FlowShapeProblem;
}

/** A flow: when it starts, what must hold, how it takes another start, its variables and its steps. */
export const FlowBody = z
  .strictObject({
    when: z
      .array(RuleWhen.refine((w) => w.on !== 'alert_answer', 'a flow starts on no alert answer'))
      .min(1)
      .max(8),
    onlyIf: z.array(RuleIf).max(FLOW_GUARDS_MAX),
    runs: FlowRuns,
    vars: z.array(FlowVar).max(FLOW_VARS_MAX),
    do: FlowSteps,
  })
  .superRefine((body, ctx) => {
    for (const issue of flowShapeIssues(body))
      ctx.addIssue({ code: 'custom', message: issue.why, path: issue.path });
  });
export type FlowBody = z.infer<typeof FlowBody>;

/** The kinds of value a `value` parameter fills: a number on a step, on or off, or one of a few state words. */
export const ScriptValueOf = z.discriminatedUnion('is', [
  z
    .strictObject({
      is: z.literal('number'),
      min: FlowLiteral,
      max: FlowLiteral,
      step: z.number().positive(),
    })
    .refine((v) => v.min < v.max && v.step <= v.max - v.min, 'min below max, a step fits'),
  z.strictObject({ is: z.literal('switch') }),
  z.strictObject({
    is: z.literal('choice'),
    options: z.array(StateWord).min(2).max(16).refine(unique, 'each once'),
  }),
]);
export type ScriptValueOf = z.infer<typeof ScriptValueOf>;

/** What a target parameter may name: a writable value of one of these kinds. */
export const SCRIPT_TARGET_RANGES = ['on', 'open', 'number', 'state', 'colour'] as const;

const ParamBase = { param: FlowName, name: Name };
const Fixed = {
  /** Without an argument the script's own value at those places stays; a required one must have one. */
  required: z.boolean(),
  at: z.array(FlowStepPath).min(1).max(FLOW_SLOTS_MAX).refine(unique, 'each place once'),
};

/**
 * A script's parameter. `number`: worked out at each call in the caller's scope, held within its bounds for that run,
 * read in the script as a variable. The others are fixed for each call and written into that call's copy of the steps
 * at `at`: `target` the device and value of `set` steps, `value` what they set, `scene` the scene of `scene` steps.
 */
export const ScriptParam = z.discriminatedUnion('kind', [
  z
    .strictObject({
      kind: z.literal('number'),
      ...ParamBase,
      min: FlowLiteral,
      max: FlowLiteral,
      whole: z.boolean(),
    })
    .refine((p) => p.min < p.max, 'min below max'),
  z.strictObject({
    kind: z.literal('target'),
    ...ParamBase,
    ...Fixed,
    ranges: z
      .array(z.enum(SCRIPT_TARGET_RANGES))
      .min(1)
      .max(SCRIPT_TARGET_RANGES.length)
      .refine(unique, 'each once'),
  }),
  z.strictObject({ kind: z.literal('value'), ...ParamBase, ...Fixed, of: ScriptValueOf }),
  z.strictObject({ kind: z.literal('scene'), ...ParamBase, ...Fixed }),
]);
export type ScriptParam = z.infer<typeof ScriptParam>;

/** What a script is, as `script.save` takes it and `script` answers it. */
export const ScriptFields = {
  name: Name,
  about: AboutText,
  runs: FlowRuns,
  params: z.array(ScriptParam).max(FLOW_PARAMS_MAX),
  vars: z.array(FlowVar).max(FLOW_VARS_MAX),
  do: ScriptSteps,
};
export interface ScriptShape {
  readonly runs: FlowRuns;
  readonly params: readonly ScriptParam[];
  readonly vars: readonly FlowVar[];
  readonly do: readonly FlowStep[];
}
export const scriptShapeRefine = (script: ScriptShape, ctx: z.RefinementCtx): void => {
  for (const issue of scriptShapeIssues(script))
    ctx.addIssue({ code: 'custom', message: issue.why, path: issue.path });
};

/** A script the household keeps, with the revision a call names. */
export const FlowScript = z
  .strictObject({
    script: ScriptId,
    ...ScriptFields,
    revision: FlowRevision,
    changed: z.strictObject({ by: Name, at: Timestamp }).nullable(),
  })
  .superRefine(scriptShapeRefine);
export type FlowScript = z.infer<typeof FlowScript>;

/* Shape checks (pure) -------------------------------------------------------------------------------------------- */

type Path = (string | number)[];

interface Names {
  /** What a number or a `var` guard may read: variables and number parameters. */
  readonly readable: ReadonlySet<string>;
  /** What `let` may set: variables. */
  readonly vars: ReadonlySet<string>;
  /** Every name declared, of any kind. */
  readonly all: ReadonlySet<string>;
}

/** Each step of a block with its path, depth first, children after their step. */
function* walkSteps(steps: readonly FlowStep[], path: Path): Generator<{ step: FlowStep; path: Path }> {
  for (const [i, step] of steps.entries()) {
    const at = [...path, i];
    yield { step, path: at };
    for (const child of childBlocks(step, at)) yield* walkSteps(child.steps, child.path);
  }
}

/** The blocks directly inside a step, with their paths. */
function childBlocks(step: FlowStep, at: Path): { steps: readonly FlowStep[]; path: Path }[] {
  switch (step.do) {
    case 'choose':
      return [
        ...step.branches.map((b, j) => ({ steps: b.steps, path: [...at, 'branches', j, 'steps'] })),
        { steps: step.otherwise, path: [...at, 'otherwise'] },
      ];
    case 'repeat':
      return [{ steps: step.steps, path: [...at, 'steps'] }];
    case 'parallel':
      return step.branches.map((b, j) => ({ steps: b.steps, path: [...at, 'branches', j, 'steps'] }));
    default:
      return [];
  }
}

/** Every step in a block and the blocks inside it, a call counting as one. */
export function flowStepCount(steps: readonly FlowStep[]): number {
  let n = 0;
  for (const _ of walkSteps(steps, [])) n++;
  return n;
}

function declare(
  vars: readonly { var: string }[],
  params: readonly { param: string }[],
  steps: readonly FlowStep[],
  issues: FlowShapeIssue[],
): Set<string> {
  const all = new Set<string>();
  const add = (name: string, path: Path) => {
    if (all.has(name)) issues.push({ path, why: 'name_twice' });
    all.add(name);
  };
  for (const [i, p] of params.entries()) add(p.param, ['params', i, 'param']);
  for (const [i, v] of vars.entries()) add(v.var, ['vars', i, 'var']);
  for (const { step, path } of walkSteps(steps, ['do']))
    if (step.do === 'wait_until' && step.as !== undefined) add(step.as, [...path, 'as']);
  if (all.size > FLOW_NAMES_MAX) issues.push({ path: [], why: 'too_many_names' });
  return all;
}

function checkNumber(n: FlowNumber, path: Path, names: Names, issues: FlowShapeIssue[]): void {
  if (typeof n === 'number') return;
  if ('op' in n) {
    for (const [i, t] of n.of.entries()) checkNumber(t, [...path, 'of', i], names, issues);
    return;
  }
  if ('var' in n && !names.readable.has(n.var))
    issues.push({ path: [...path, 'var'], why: names.all.has(n.var) ? 'not_a_var' : 'name_unknown' });
}

function checkGuards(
  guards: readonly FlowIf[],
  path: Path,
  names: Names,
  waits: ReadonlySet<string>,
  issues: FlowShapeIssue[],
): void {
  guards.forEach((g, i) => {
    if (g.if === 'var' && !names.readable.has(g.var))
      issues.push({ path: [...path, i, 'var'], why: names.all.has(g.var) ? 'not_a_var' : 'name_unknown' });
    if (g.if === 'waited' && !waits.has(g.wait))
      issues.push({ path: [...path, i, 'wait'], why: names.all.has(g.wait) ? 'not_a_wait' : 'name_unknown' });
  });
}

/**
 * Names used where they are in scope, as the engine scopes its run slots: a variable or parameter everywhere; a named
 * wait for the rest of its block and the blocks inside it, never before it, after its block or beside it in another
 * branch. No `let` or `stop` in a parallel branch (which run it would end, or which branch set it, is unclear), and no
 * helper set: the engine sets a helper only in a rule of steps.
 */
function checkBlock(
  steps: readonly FlowStep[],
  path: Path,
  names: Names,
  outer: ReadonlySet<string>,
  inParallel: boolean,
  issues: FlowShapeIssue[],
): void {
  const waits = new Set(outer);
  steps.forEach((step, i) => {
    const at = [...path, i];
    switch (step.do) {
      case 'set':
        if (step.device === HELPER_DEVICE) issues.push({ path: at, why: 'helper_step' });
        return;
      case 'delay':
        checkNumber(step.seconds, [...at, 'seconds'], names, issues);
        return;
      case 'wait_until':
        if (step.as !== undefined) waits.add(step.as);
        return;
      case 'let':
        if (!names.vars.has(step.var))
          issues.push({ path: [...at, 'var'], why: names.all.has(step.var) ? 'not_a_var' : 'name_unknown' });
        if (inParallel) issues.push({ path: at, why: 'let_in_parallel' });
        checkNumber(step.to, [...at, 'to'], names, issues);
        return;
      case 'stop':
        if (inParallel) issues.push({ path: at, why: 'stop_in_parallel' });
        return;
      case 'choose':
        step.branches.forEach((b, j) => {
          checkGuards(b.if, [...at, 'branches', j, 'if'], names, waits, issues);
          checkBlock(b.steps, [...at, 'branches', j, 'steps'], names, waits, inParallel, issues);
        });
        checkBlock(step.otherwise, [...at, 'otherwise'], names, waits, inParallel, issues);
        return;
      case 'repeat':
        checkNumber(step.times, [...at, 'times'], names, issues);
        if (step.while) checkGuards(step.while, [...at, 'while'], names, waits, issues);
        if (step.until) checkGuards(step.until, [...at, 'until'], names, waits, issues);
        checkBlock(step.steps, [...at, 'steps'], names, waits, inParallel, issues);
        return;
      case 'parallel':
        step.branches.forEach((b, j) => {
          checkBlock(b.steps, [...at, 'branches', j, 'steps'], names, waits, true, issues);
        });
        return;
      case 'call':
        step.args.forEach((a, j) => {
          if (a.kind === 'number') checkNumber(a.value, [...at, 'args', j, 'value'], names, issues);
        });
        return;
      default:
        return;
    }
  });
}

function scopeIssues(
  vars: readonly FlowVar[],
  params: readonly ScriptParam[],
  steps: readonly FlowStep[],
  issues: FlowShapeIssue[],
): void {
  const all = declare(vars, params, steps, issues);
  const varNames = new Set(vars.map((v) => v.var));
  const readable = new Set([...varNames, ...params.filter((p) => p.kind === 'number').map((p) => p.param)]);
  const names: Names = { readable, vars: varNames, all };
  // A variable starts from what is read when the run (or the call) begins: earlier variables and parameters only.
  const before = new Set(params.filter((p) => p.kind === 'number').map((p) => p.param));
  vars.forEach((v, i) => {
    checkNumber(v.start, ['vars', i, 'start'], { readable: before, vars: varNames, all }, issues);
    before.add(v.var);
  });
  checkBlock(steps, ['do'], names, new Set(), false, issues);
  if (flowStepCount(steps) + vars.length > FLOW_NODES_MAX)
    issues.push({ path: ['do'], why: 'too_many_steps' });
}

/** What keeps a flow's body from being one, by path. Empty when it is. Pure: the apps check the same. */
export function flowShapeIssues(body: {
  readonly vars: readonly FlowVar[];
  readonly do: readonly FlowStep[];
}): FlowShapeIssue[] {
  const issues: FlowShapeIssue[] = [];
  scopeIssues(body.vars, [], body.do, issues);
  if (homeJsonBytes(body) > FLOW_MAX_BYTES) issues.push({ path: [], why: 'too_big' });
  return issues;
}

/** The step at `path` in `steps` (`FlowStepPath`), or null. */
export function flowStepAt(steps: readonly FlowStep[], path: string): FlowStep | null {
  if (!FLOW_STEP_PATH_RE.test(path)) return null;
  const parts = path.split('.').slice(1);
  let block: readonly FlowStep[] = steps;
  let step: FlowStep | undefined = block[Number(parts.shift())];
  while (step && parts.length) {
    const word = parts.shift();
    if (word === 'branches' && (step.do === 'choose' || step.do === 'parallel')) {
      block = step.branches[Number(parts.shift())]?.steps ?? [];
      parts.shift();
    } else if (word === 'otherwise' && step.do === 'choose') block = step.otherwise;
    else if (word === 'steps' && step.do === 'repeat') block = step.steps;
    else return null;
    step = block[Number(parts.shift())];
  }
  return step ?? null;
}

/** Whether a step's own value is of the kind a `value` parameter fills. */
function valueFits(of: ScriptValueOf, value: unknown): boolean {
  if (of.is === 'number') return typeof value === 'number' && numberOnStep(of, value);
  if (of.is === 'switch') return typeof value === 'boolean';
  return typeof value === 'string' && of.options.includes(value);
}

function numberOnStep(of: { min: number; max: number; step: number }, value: number): boolean {
  const steps = (value - of.min) / of.step;
  return value >= of.min && value <= of.max && Math.abs(steps - Math.round(steps)) < 1e-9;
}

/**
 * What keeps a script from being one, by path: its names and scope (as a flow's), and each fixed parameter's places: a
 * place that isn't a step (`slot_gone`), a step its kind doesn't fill (`slot_field`: a target or value fills a `set`, a
 * scene a `scene`), a field filled twice (`slot_twice`), or a step whose own value isn't of the parameter's kind
 * (`slot_value`), so a call without that argument still sets something the parameter allows.
 */
export function scriptShapeIssues(script: ScriptShape): FlowShapeIssue[] {
  const issues: FlowShapeIssue[] = [];
  scopeIssues(script.vars, script.params, script.do, issues);
  const filled = new Set<string>();
  for (const [p, param] of script.params.entries()) {
    if (param.kind === 'number') continue;
    const field = param.kind === 'target' ? 'target' : param.kind === 'value' ? 'value' : 'scene';
    for (const [s, place] of param.at.entries()) {
      const path = ['params', p, 'at', s];
      const step = flowStepAt(script.do, place);
      const why: FlowShapeProblem | null = !step
        ? 'slot_gone'
        : step.do !== (param.kind === 'scene' ? 'scene' : 'set')
          ? 'slot_field'
          : filled.has(`${place}.${field}`)
            ? 'slot_twice'
            : param.kind === 'value' && step.do === 'set' && !valueFits(param.of, step.value)
              ? 'slot_value'
              : null;
      filled.add(`${place}.${field}`);
      if (why) issues.push({ path, why });
    }
  }
  if (homeJsonBytes(script) > FLOW_MAX_BYTES) issues.push({ path: [], why: 'too_big' });
  return issues;
}

type TargetArg = z.infer<typeof TargetArgSchema>;

/* A flow with its scripts (pure) --------------------------------------------------------------------------------- */

/**
 * Why a flow can't be saved as drafted, with the scripts it calls and then (the Home box's own checks) the home now:
 * - its calls: a script the Home box doesn't keep (`script_gone`) or keeps at a later revision than the call names
 *   (`script_changed`), one that calls itself through others (`calls_itself`), an argument for no parameter
 *   (`param_unknown`), of another kind (`param_kind`), outside its bounds (`param_range`), or a number or required
 *   parameter without one (`param_missing`);
 * - its size with every call's copy: more than three levels or scripts three deep (`too_deep`), more than 64 steps
 *   (`too_many_steps`) or 16 calls (`too_many_calls`);
 * - a flow a rule of steps says (`plain_rule`): draft it with `rules.draft`;
 * - the home: a device, value or scene it names is gone (`not_found`), a value it sets can't be set
 *   (`not_controllable`), a value it reads or waits for isn't of the kind it reads (`not_readable`), a light doesn't
 *   take an option (`unsupported_option`), its loops may visit more steps than a run does (`budget`, 256), or it sends
 *   more in one go than routines may without reviewed pacing (`burst`).
 * Each blocks the save. None is ever fixed by the Home box itself.
 */
export const FLOW_PROBLEMS = [
  'script_gone',
  'script_changed',
  'calls_itself',
  'param_unknown',
  'param_kind',
  'param_range',
  'param_missing',
  'too_deep',
  'too_many_steps',
  'too_many_calls',
  'plain_rule',
  'not_found',
  'not_controllable',
  'not_readable',
  'unsupported_option',
  'budget',
  'burst',
] as const;
export const FlowProblemWhy = z.enum(FLOW_PROBLEMS);
export type FlowProblemWhy = z.infer<typeof FlowProblemWhy>;
export const FlowProblem = z
  .strictObject({
    /** Null: the flow as a whole. */
    at: FlowAt.nullable(),
    why: FlowProblemWhy,
    script: ScriptId.nullable(),
    param: FlowName.nullable(),
  })
  .refine((p) => p.param === null || p.why.startsWith('param_'), 'a parameter only for its problem');
export type FlowProblem = z.infer<typeof FlowProblem>;

/** How big a flow is with every call's copy, against the engine's limits. */
export const FlowSize = z.strictObject({
  steps: z.int().min(0).max(10_000),
  depth: z.int().min(0).max(100),
  calls: z.int().min(0).max(10_000),
  scriptDepth: z.int().min(0).max(100),
});
export type FlowSize = z.infer<typeof FlowSize>;

/** A script a flow calls: the revision its calls name and the one the Home box keeps now (behind when lower). */
export const FlowScriptUse = z.strictObject({
  script: ScriptId,
  name: Name,
  revision: FlowRevision,
  current: FlowRevision.nullable(),
});
export type FlowScriptUse = z.infer<typeof FlowScriptUse>;

/** What the expansion reads of a script: anything with these fields. */
export type ScriptLike = ScriptShape & {
  readonly script: string;
  readonly name: string;
  readonly revision: number;
};

export interface FlowExpansion {
  readonly problems: FlowProblem[];
  readonly size: FlowSize;
  /** Every value any path may set, each once, in the order they first come; with each call's arguments. */
  readonly writes: TargetArg[];
  readonly scenes: string[];
  readonly scripts: FlowScriptUse[];
}

const dotted = (path: Path) => path.join('.');

function argProblem(param: ScriptParam, arg: FlowArg): FlowProblemWhy | null {
  if (param.kind !== arg.kind) return 'param_kind';
  if (param.kind === 'number' && arg.kind === 'number' && typeof arg.value === 'number') {
    const fits =
      arg.value >= param.min && arg.value <= param.max && (!param.whole || Number.isInteger(arg.value));
    return fits ? null : 'param_range';
  }
  if (param.kind === 'value' && arg.kind === 'value') {
    const kind = param.of.is === 'number' ? 'number' : param.of.is === 'switch' ? 'boolean' : 'string';
    if (typeof arg.value !== kind) return 'param_kind';
    return valueFits(param.of, arg.value) ? null : 'param_range';
  }
  return null;
}

/** A script's steps with this call's fixed arguments written in, at the places its parameters name. */
export function scriptCopy(script: ScriptShape, args: readonly FlowArg[]): FlowStep[] {
  // A JSON copy: the steps are plain data, and the phone's engine may lack `structuredClone`.
  const steps = JSON.parse(JSON.stringify(script.do)) as FlowStep[];
  for (const param of script.params) {
    if (param.kind === 'number') continue;
    const arg = args.find((a) => a.param === param.param);
    if (!arg || arg.kind !== param.kind) continue;
    for (const place of param.at) {
      const step = flowStepAt(steps, place) as Record<string, unknown> | null;
      if (!step) continue;
      if (arg.kind === 'target') {
        step.device = arg.device;
        step.control = arg.control;
      } else if (arg.kind === 'value') step.value = arg.value;
      else if (arg.kind === 'scene') step.scene = arg.scene;
    }
  }
  return steps;
}

/**
 * A flow with the scripts it calls, as the Home box saves it: each call's copy in place, checked against the scripts
 * the Home box keeps (`scripts`, by id) and the engine's limits. Problems name the call's place; one inside a copy names
 * the call and the script. `writes` and `scenes` are the complete set of outputs, every branch and every copy.
 */
export function flowExpand(
  body: { readonly runs: FlowRuns; readonly vars: readonly FlowVar[]; readonly do: readonly FlowStep[] },
  scripts: (id: string) => ScriptLike | null,
): FlowExpansion {
  const problems: FlowProblem[] = [];
  const writes: TargetArg[] = [];
  const scenes: string[] = [];
  const uses = new Map<string, FlowScriptUse>();
  const seenWrite = new Set<string>();
  const size = { steps: body.vars.length, depth: 0, calls: 0, scriptDepth: 0 };
  const add = (p: Omit<FlowProblem, 'script' | 'param'> & Partial<FlowProblem>) => {
    if (!problems.some((q) => q.at === p.at && q.why === p.why && q.param === (p.param ?? null)))
      problems.push({ script: null, param: null, ...p });
  };

  const visit = (
    steps: readonly FlowStep[],
    path: Path,
    level: number,
    stack: readonly string[],
    at: string,
  ) => {
    for (const [i, step] of steps.entries()) {
      const here = [...path, i];
      size.steps++;
      if (step.do === 'set') {
        const key = `${step.device}.${step.control}`;
        if (!seenWrite.has(key)) writes.push({ device: step.device, control: step.control });
        seenWrite.add(key);
      }
      if (step.do === 'scene' && !scenes.includes(step.scene)) scenes.push(step.scene);
      const inner = level + 1;
      // A step inside a copy is named by the call it came from, in the flow's own steps.
      const callAt = stack.length ? at : dotted(here);
      if (step.do === 'choose' || step.do === 'repeat' || step.do === 'parallel' || step.do === 'call') {
        size.depth = Math.max(size.depth, inner);
        if (inner > FLOW_DEPTH_MAX) add({ at: callAt, why: 'too_deep', script: stack.at(-1) ?? null });
      }
      if (step.do !== 'call') {
        for (const child of childBlocks(step, here)) visit(child.steps, child.path, inner, stack, callAt);
        continue;
      }
      size.calls++;
      const script = scripts(step.script);
      if (!script) {
        add({ at: callAt, why: 'script_gone', script: step.script });
        continue;
      }
      const use = uses.get(step.script);
      if (!use || use.revision > step.revision)
        uses.set(step.script, {
          script: step.script,
          name: script.name,
          revision: step.revision,
          current: script.revision,
        });
      if (script.revision !== step.revision) add({ at: callAt, why: 'script_changed', script: step.script });
      if (stack.includes(step.script)) {
        add({ at: callAt, why: 'calls_itself', script: step.script });
        continue;
      }
      size.scriptDepth = Math.max(size.scriptDepth, stack.length + 1);
      if (stack.length >= FLOW_SCRIPT_DEPTH_MAX) {
        add({ at: callAt, why: 'too_deep', script: step.script });
        continue;
      }
      for (const arg of step.args) {
        const param = script.params.find((p) => p.param === arg.param);
        const why = param ? argProblem(param, arg) : 'param_unknown';
        if (why) add({ at: callAt, why, script: step.script, param: arg.param });
      }
      for (const param of script.params)
        if ((param.kind === 'number' || param.required) && !step.args.some((a) => a.param === param.param))
          add({ at: callAt, why: 'param_missing', script: step.script, param: param.param });
      size.steps += script.vars.length;
      visit(scriptCopy(script, step.args), [...here, 'script'], inner, [...stack, step.script], callAt);
    }
  };
  visit(body.do, ['do'], 0, [], 'do');
  if (size.steps > FLOW_NODES_MAX) add({ at: null, why: 'too_many_steps' });
  if (size.calls > FLOW_CALLS_MAX) add({ at: null, why: 'too_many_calls' });
  if (flowAsSteps(body) !== null) add({ at: null, why: 'plain_rule' });
  return { problems, size, writes, scenes, scripts: [...uses.values()] };
}

/* Rules of steps ------------------------------------------------------------------------------------------------- */

const PLAIN = new Set<string>(['set', 'scene', 'wait']);

/**
 * The rule of steps that says this flow in full, or null: one that restarts on a new start (as a rule of steps does),
 * keeps no variables and only sets, applies scenes and waits, one after another.
 */
export function flowAsSteps(body: {
  readonly runs: FlowRuns;
  readonly vars: readonly FlowVar[];
  readonly do: readonly FlowStep[];
  readonly when?: readonly unknown[];
  readonly onlyIf?: readonly unknown[];
}): z.infer<typeof StepsBody> | null {
  if (body.runs.mode !== 'restart' || body.vars.length > 0) return null;
  if (!body.do.every((s) => PLAIN.has(s.do))) return null;
  return {
    kind: 'steps',
    when: (body.when ?? []) as z.infer<typeof StepsBody>['when'],
    onlyIf: (body.onlyIf ?? []) as z.infer<typeof StepsBody>['onlyIf'],
    do: body.do as z.infer<typeof StepsBody>['do'],
    until: null,
  };
}

/**
 * A flow as `rule`, `rules` and an app below 2.36 read it (`RuleDetail.body`): its starts and conditions, its plain
 * steps at the top in order, nothing of its branches, loops, parallels, waits or calls, and the Home box's own
 * one-second wait where it has none, as for any rule its body can't say. Such a rule is `editable: false`: an edit by
 * `rules.draft` is refused (`flowRuleEditError`), so no app ever saves this over the flow.
 */
export function flowStepsView(body: FlowBody): z.infer<typeof StepsBody> {
  const plain = body.do.filter((s) => PLAIN.has(s.do)).slice(0, FLOW_BLOCK_STEPS_MAX);
  return {
    kind: 'steps',
    when: body.when,
    onlyIf: body.onlyIf,
    do: (plain.length ? plain : [{ do: 'wait', seconds: 1 }]) as z.infer<typeof StepsBody>['do'],
    until: null,
  };
}
