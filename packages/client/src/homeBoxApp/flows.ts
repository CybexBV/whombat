/**
 * Flows and reusable scripts (Home API 2.36, `rules.flows`, docs/contracts/home-flows.md) as the apps show them, without
 * React: who is offered them, each step, number and guard in a few words, what changed between a saved flow and its
 * edit, the Home box's try-out, and its problems and refusals in plain words. The forms are `flowsForm.ts`.
 */
import {
  type FlowBody,
  type FlowDryRun,
  type FlowIf,
  type FlowNumber,
  type FlowProblem,
  type FlowRow,
  type FlowRunMode,
  type FlowStep,
  type FlowVar,
  flowExpand,
  flowStepAt,
  flowsView,
  HOME_FLOWS_MINOR,
  type HomeRole,
  type OperationRefusal,
  type RuleDo,
  type RulesFlowsOutput,
  type ScriptLike,
  type ScriptParam,
  type ScriptRow,
  scriptCopy,
} from '@whombat/home-api/v2';
import { formatHomeReading, formatHomeStateWord } from '../homeBox/format';
import { homeFormProblemText, homeRuleEditorWords } from '../homeBox/ruleEditor';
import { NO_RULE_NAMES } from '../homeBox/rules';
import { formatHomeCount, homeList } from '../homeBox/views';
import { clientTree } from '../i18n/catalog';
import { HOME_FLOWS_WORDS } from '../i18n/messages/homeFlows';
import type { HomeFlowForm, HomeFlowProblem, HomeFlowStepForm, HomeScriptForm } from './flowsForm';
import { homeOperationPlace, homeOperationProblemText, homeOperationWords } from './operationReview';
import { fillWords } from './words';
import {
  type HomeWorkshopContext,
  homeWorkshopDoText,
  homeWorkshopDuration,
  homeWorkshopIfText,
  homeWorkshopNumber,
  homeWorkshopWhenText,
} from './workshop';

export type {
  FlowBody,
  FlowDetail,
  FlowDryRun,
  FlowProblem,
  FlowRow,
  FlowScript,
  FlowScriptUse,
  FlowStep,
  RulesFlowsInput,
  RulesFlowsOutput,
  ScriptParam,
  ScriptRow,
} from '@whombat/home-api/v2';
export { HOME_FLOWS_MINOR };

/** The words of flows and scripts, in the page's language. */
export function homeFlowsWords(locale?: string | null) {
  return clientTree(locale, HOME_FLOWS_WORDS);
}
export type HomeFlowsWords = ReturnType<typeof homeFlowsWords>;

export type HomeFlowRefused = Extract<RulesFlowsOutput, { status: 'refused' }>;
export type HomeFlowDraftAnswer = Extract<RulesFlowsOutput, { status: 'draft' }>;
export type HomeFlowSaved = Extract<RulesFlowsOutput, { status: 'saved' }>;

type Vars = Record<string, string | number>;
const fill = (text: string, vars: Vars) =>
  fillWords(text, Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, String(v)])));

/* Who sees them -------------------------------------------------------------------------------------------------- */

export type HomeFlowsShown = { view: 'older' | 'none' } | { view: 'shown'; change: boolean };

/**
 * What the app offers: nothing below 2.36 or for a member, and for an owner or admin reading and trying always but
 * making and changing only while their session is connected. The Home box decides again on every call.
 */
export function homeFlowsShown(at: {
  minor: number | null | undefined;
  role: HomeRole | null | undefined;
  connected: boolean;
}): HomeFlowsShown {
  if (at.minor === null || at.minor === undefined || !at.role) return { view: 'none' };
  return flowsView(at.minor, at.role, at.connected);
}

/* Context -------------------------------------------------------------------------------------------------------- */

/** What the words of a flow read besides the page's language and the home's names: the scripts it may call. */
export interface HomeFlowsContext extends HomeWorkshopContext {
  /** A script by id: as the Home box keeps it, null when it doesn't, undefined while it is read. */
  scripts?: (id: string) => ScriptLike | null | undefined;
  /** A script's name from a list the app read, when its steps aren't read. */
  scriptName?: (id: string) => string | null;
  /** A rule's name, for a script's callers. */
  rule?: (id: string) => string | null;
}

const words = (c: HomeFlowsContext) => homeFlowsWords(c.locale);

/** The names a flow's or script's numbers, inputs and remembered waits are shown by. */
export interface HomeFlowScope {
  name(id: string): string | null;
  wait(id: string): string | null;
}

function valueName(id: string, c: HomeFlowsContext): string {
  const picked = c.choices?.value(id);
  if (picked)
    return picked.deviceName === picked.name ? picked.name : `${picked.deviceName} · ${picked.name}`;
  const named = (c.names ?? NO_RULE_NAMES).value(id);
  if (named)
    return named.device && named.device !== named.name ? `${named.device} · ${named.name}` : named.name;
  return words(c).describe.aValue;
}

function sceneName(scene: string, c: HomeFlowsContext): string {
  return c.choices?.scenes.find((s) => s.scene === scene)?.name ?? words(c).describe.aScene;
}

/** A script's name: from its steps when read, else from the list. */
export function homeFlowScriptName(id: string | null, c: HomeFlowsContext): string {
  if (!id) return words(c).describe.aScript;
  return c.scripts?.(id)?.name ?? c.scriptName?.(id) ?? words(c).describe.aScript;
}

function waitLabel(value: string, c: HomeFlowsContext) {
  return fill(words(c).guard.waitAt, { value: valueName(value, c) });
}

/** The scope of a saved flow or script: its numbers' and inputs' own names, and each remembered wait by its value. */
export function homeFlowScope(
  def: {
    vars: readonly Pick<FlowVar, 'var' | 'name'>[];
    params?: readonly ScriptParam[];
    do: readonly FlowStep[];
  },
  c: HomeFlowsContext = {},
): HomeFlowScope {
  const names = new Map<string, string>();
  for (const v of def.vars) names.set(v.var, v.name);
  for (const p of def.params ?? []) names.set(p.param, p.name);
  const waits = new Map<string, string>();
  const visit = (steps: readonly FlowStep[]) => {
    for (const s of steps) {
      if (s.do === 'wait_until' && s.as) waits.set(s.as, waitLabel(s.value, c));
      if (s.do === 'choose') {
        for (const b of s.branches) visit(b.steps);
        visit(s.otherwise);
      }
      if (s.do === 'repeat') visit(s.steps);
      if (s.do === 'parallel') for (const b of s.branches) visit(b.steps);
    }
  };
  visit(def.do);
  return { name: (id) => names.get(id) ?? null, wait: (id) => waits.get(id) ?? null };
}

/** The scope of a form while it is edited: unnamed numbers and inputs by a word, never by their hidden names. */
export function homeFlowFormScope(
  form: Pick<HomeFlowForm, 'vars' | 'do'> & { params?: HomeScriptForm['params'] },
  c: HomeFlowsContext = {},
): HomeFlowScope {
  const w = words(c);
  const names = new Map<string, string>();
  for (const v of form.vars) names.set(v.var, v.name.trim() || w.describe.aNumber);
  for (const p of form.params ?? []) names.set(p.param, p.name.trim() || w.param.kinds[p.kind]);
  const waits = new Map<string, string>();
  const visit = (steps: readonly HomeFlowStepForm[]) => {
    for (const s of steps) {
      if (s.do === 'wait_until' && s.as) waits.set(s.as, s.value ? waitLabel(s.value, c) : w.describe.aWait);
      if (s.do === 'choose') {
        for (const b of s.branches) visit(b.steps);
        visit(s.otherwise);
      }
      if (s.do === 'repeat') visit(s.steps);
      if (s.do === 'parallel') for (const b of s.branches) visit(b.steps);
    }
  };
  visit(form.do);
  return { name: (id) => names.get(id) ?? null, wait: (id) => waits.get(id) ?? null };
}

const NO_SCOPE: HomeFlowScope = { name: () => null, wait: () => null };

/* A few words each ----------------------------------------------------------------------------------------------- */

/** How a flow or script takes another start, in a few words: “Takes turns, up to 4”. */
export function homeFlowRunsText(runs: { mode: FlowRunMode; max: number }, c: HomeFlowsContext = {}): string {
  return fill(words(c).runs.short[runs.mode], { max: formatHomeCount(runs.max, c.locale) });
}

/** A number as people read it: “Fan minutes times 60”, “what Bathroom · Humidity reads”. */
export function homeFlowNumberText(
  n: FlowNumber,
  scope: HomeFlowScope = NO_SCOPE,
  c: HomeFlowsContext = {},
): string {
  const w = words(c).describe;
  if (typeof n === 'number') return homeWorkshopNumber(n, null, c.locale);
  if ('op' in n)
    return fill(w.op[n.op], {
      a: homeFlowNumberText(n.of[0], scope, c),
      b: homeFlowNumberText(n.of[1], scope, c),
    });
  if ('var' in n) return scope.name(n.var) ?? w.aNumber;
  return fill(w.read, { value: valueName(n.read, c) });
}

/** A guard in a few words: one of an automation's conditions, “Fan minutes above 10”, “The wait for … timed out”. */
export function homeFlowGuardText(
  g: FlowIf,
  scope: HomeFlowScope = NO_SCOPE,
  c: HomeFlowsContext = {},
): string {
  const w = words(c).describe;
  if (g.if === 'var') {
    const key = g.test.is === 'above' ? 'varAbove' : g.test.is === 'below' ? 'varBelow' : 'varEqual';
    return fill(w[key], {
      var: scope.name(g.var) ?? w.aNumber,
      than: homeWorkshopNumber(g.test.than, null, c.locale),
    });
  }
  if (g.if === 'waited') return fill(g.came ? w.came : w.timedOut, { wait: scope.wait(g.wait) ?? w.aWait });
  return homeWorkshopIfText(g, c);
}

const guardsText = (guards: readonly FlowIf[], scope: HomeFlowScope, c: HomeFlowsContext) =>
  guards.map((g) => homeFlowGuardText(g, scope, c)).join(words(c).describe.and);

function fixedValueText(value: boolean | number | string, c: HomeFlowsContext): string {
  if (typeof value === 'boolean') return formatHomeReading({ kind: 'on', on: value }, c.locale);
  if (typeof value === 'number') return homeWorkshopNumber(value, null, c.locale);
  return formatHomeStateWord(value, c.locale);
}

/** A step in a few words: “Run Run a fan and wait for it: Fan Bathroom fan, Minutes Fan minutes”. */
export function homeFlowStepText(
  step: FlowStep,
  scope: HomeFlowScope = NO_SCOPE,
  c: HomeFlowsContext = {},
): string {
  const w = words(c).describe;
  switch (step.do) {
    case 'set':
    case 'scene':
    case 'wait':
      return homeWorkshopDoText(step as RuleDo, c);
    case 'delay':
      return fill(w.delay, {
        time: fill(w.delaySeconds, { number: homeFlowNumberText(step.seconds, scope, c) }),
      });
    case 'wait_until': {
      const text = fill(w.waitUntil, {
        test: homeWorkshopIfText({ if: 'value', value: step.value, test: step.test }, c),
        time: homeWorkshopDuration(step.timeout, c.locale),
      });
      const parts = [text];
      if (step.onTimeout === 'stop') parts.push(w.thenStop);
      if (step.as) parts.push(w.remembered);
      return parts.join(', ');
    }
    case 'let':
      return fill(w.let, {
        var: scope.name(step.var) ?? w.aNumber,
        number: homeFlowNumberText(step.to, scope, c),
      });
    case 'stop':
      return step.error ? w.stopError : w.stop;
    case 'choose':
      return step.otherwise.length ? w.chooseOtherwise(step.branches.length) : w.choose(step.branches.length);
    case 'repeat': {
      const times = homeFlowNumberText(step.times, scope, c);
      if (step.while) return fill(w.repeatWhile, { times, guards: guardsText(step.while, scope, c) });
      if (step.until) return fill(w.repeatUntil, { times, guards: guardsText(step.until, scope, c) });
      return fill(w.repeat, { times });
    }
    case 'parallel':
      return w.parallel(step.branches.length);
    case 'call': {
      const script = c.scripts?.(step.script) ?? null;
      const what = fill(step.wait ? w.callWait : w.callStart, { script: homeFlowScriptName(step.script, c) });
      if (!step.args.length) return what;
      const args = step.args.map((a) => {
        const name = script?.params.find((p) => p.param === a.param)?.name ?? a.param;
        const value =
          a.kind === 'number'
            ? homeFlowNumberText(a.value, scope, c)
            : a.kind === 'target'
              ? valueName(`${a.device}.${a.control}`, c)
              : a.kind === 'scene'
                ? sceneName(a.scene, c)
                : fixedValueText(a.value, c);
        return fill(w.arg, { name, value });
      });
      return fill(w.callArgs, { what, args: homeList(args, c.locale) });
    }
  }
}

/** A number a flow keeps, in a few words: “Fan minutes, whole numbers 5 to 30, starts at 10”. */
export function homeFlowVarText(v: FlowVar, scope: HomeFlowScope, c: HomeFlowsContext = {}): string {
  const w = words(c).describe;
  const kept = fill(v.whole ? w.keptWhole : w.kept, {
    name: v.name,
    min: homeWorkshopNumber(v.min, null, c.locale),
    max: homeWorkshopNumber(v.max, null, c.locale),
  });
  return `${kept}, ${fill(w.startsAt, { number: homeFlowNumberText(v.start, scope, c) })}`;
}

/** A script's input, in a few words: “Fan: a device · step 1, step 3”. */
export function homeScriptParamText(p: ScriptParam, c: HomeFlowsContext = {}): string {
  const w = words(c);
  const kind = w.param.kinds[p.kind];
  if (p.kind === 'number') {
    const kept = fill(p.whole ? w.describe.keptWhole : w.describe.kept, {
      name: p.name,
      min: homeWorkshopNumber(p.min, null, c.locale),
      max: homeWorkshopNumber(p.max, null, c.locale),
    });
    return `${kept} · ${kind}`;
  }
  const places = homeList(
    p.at.map((at) => homeFlowPlaceText(at, c)),
    c.locale,
  );
  const optional = p.required ? '' : ` (${w.common.optional})`;
  return `${p.name}: ${kind}${optional} · ${places}`;
}

/* Places ---------------------------------------------------------------------------------------------------------- */

/**
 * Where something is in a flow, in words: `do.2.branches.0.steps.1` is “step 3, choice 1, step 2”; with the steps, a
 * side-by-side branch is a branch, not a choice; `onlyIf.1` is “condition 2”, `vars.0` “number 1”.
 */
export function homeFlowPlaceText(
  at: string | null,
  c: HomeFlowsContext = {},
  steps?: readonly (FlowStep | HomeFlowStepForm)[],
): string {
  const p = words(c).place;
  if (!at) return p.whole;
  const parts: string[] = [];
  const seg = at.split('.');
  let block: readonly (FlowStep | HomeFlowStepForm)[] | undefined = steps;
  let step: FlowStep | HomeFlowStepForm | undefined;
  for (let i = 0; i < seg.length; i++) {
    const word = seg[i] as string;
    const next = seg[i + 1];
    const n = next !== undefined && /^\d+$/.test(next) ? Number(next) : null;
    const one = (key: keyof typeof p) => {
      if (n === null) return;
      parts.push(fill(p[key], { n: n + 1 }));
      i++;
    };
    switch (word) {
      case 'do':
      case 'steps':
        if (n !== null) step = block?.[n];
        one('step');
        block = step && 'do' in step ? childOf(step, 'steps') : undefined;
        break;
      case 'script':
        one('script');
        block = undefined;
        break;
      case 'branches':
        one(step?.do === 'parallel' ? 'side' : 'branch');
        block = n !== null && step ? branchSteps(step, n) : undefined;
        if (seg[i + 1] === 'steps' && seg[i + 2] !== undefined) {
          i++;
          const k = Number(seg[i + 1]);
          step = block?.[k];
          parts.push(fill(p.step, { n: k + 1 }));
          i++;
          block = step ? childOf(step, 'steps') : undefined;
        }
        break;
      case 'otherwise':
        parts.push(p.otherwise);
        block = step && step.do === 'choose' ? step.otherwise : undefined;
        if (seg[i + 1] !== undefined && /^\d+$/.test(seg[i + 1] as string)) {
          const k = Number(seg[i + 1]);
          step = block?.[k];
          parts.push(fill(p.step, { n: k + 1 }));
          i++;
          block = step ? childOf(step, 'steps') : undefined;
        }
        break;
      case 'onlyIf':
        one('condition');
        break;
      case 'when':
        one('start');
        break;
      case 'vars':
        one('var');
        break;
      case 'params':
        one('param');
        break;
      case 'args':
        one('arg');
        break;
      case 'if':
      case 'guards':
      case 'while':
      case 'until':
        one('guard');
        break;
      default:
        break;
    }
  }
  return parts.join(p.join) || p.whole;
}

function childOf(
  step: FlowStep | HomeFlowStepForm,
  _: 'steps',
): readonly (FlowStep | HomeFlowStepForm)[] | undefined {
  return step.do === 'repeat' ? step.steps : undefined;
}

function branchSteps(step: FlowStep | HomeFlowStepForm, n: number) {
  if (step.do === 'choose' || step.do === 'parallel') return step.branches[n]?.steps;
  return undefined;
}

/* Problems and refusals ------------------------------------------------------------------------------------------ */

/**
 * A problem in plain words: a part's own (as the automation editor says it), the form's, the shape's, or a call's with
 * its script and input by name.
 */
export function homeFlowProblemText(problem: HomeFlowProblem, c: HomeFlowsContext = {}): string {
  const w = words(c);
  switch (problem.source) {
    case 'rule':
      return homeFormProblemText({ at: problem.at, why: problem.why }, homeRuleEditorWords(c.locale));
    case 'form':
      return w.form[problem.why];
    case 'shape':
      return w.shape[problem.why];
    case 'call':
      return homeFlowBoxProblemText(problem, c);
  }
}

/** A problem the Home box's draft named, in plain words, with its script and input by name. */
export function homeFlowBoxProblemText(
  problem: Pick<FlowProblem, 'why' | 'script' | 'param'>,
  c: HomeFlowsContext = {},
): string {
  const w = words(c);
  const script = problem.script ? homeFlowScriptName(problem.script, c) : w.problems.aScript;
  const known = problem.script ? (c.scripts?.(problem.script) ?? null) : null;
  const param = problem.param
    ? (known?.params.find((p) => p.param === problem.param)?.name ?? problem.param)
    : '';
  return fill(w.problems[problem.why], { script, param });
}

/** The Home box's problems as the form holds them, so each shows beside its part. */
export function homeFlowBoxProblems(problems: readonly FlowProblem[]): HomeFlowProblem[] {
  return problems.map((p) => ({ at: p.at, source: 'call', why: p.why, script: p.script, param: p.param }));
}

/** An operation refusal beside a refused save, in plain words: the problem, at its place. */
function operationRefusalText(op: OperationRefusal, c: HomeFlowsContext): string {
  const o = { locale: c.locale ?? null };
  const r = homeOperationWords(c.locale).refusal;
  if (op.problem === 'review_changed') return r.review_changed;
  if (op.problem === 'stale_grant') return r.stale_grant;
  if (op.problem === 'incomplete') return r.incomplete;
  const problem = homeOperationProblemText(
    op.problem,
    { option: op.option, range: op.range, blocks: true },
    o,
  );
  return op.at ? fill(r.at, { place: homeOperationPlace(op.at, o), problem }) : problem;
}

/** Why the Home box changed nothing, in plain words: the flows that use a script by name, the review's own problem. */
export function homeFlowRefusalText(refused: HomeFlowRefused, c: HomeFlowsContext = {}): string {
  const w = words(c).refused;
  if (refused.why === 'in_use') {
    const names = refused.usedBy.map((id) => c.rule?.(id) ?? null).filter((n): n is string => !!n);
    return fill(w.in_use, {
      names: names.length ? homeList(names, c.locale) : formatHomeCount(refused.usedBy.length, c.locale),
    });
  }
  const base = w[refused.why];
  if (refused.operation && refused.why === 'not_accepted')
    return `${base} ${operationRefusalText(refused.operation, c)}`;
  return base;
}

/* What changed --------------------------------------------------------------------------------------------------- */

/** Something a flow or script says, as one line: its part, how deep it sits, its words. */
export interface HomeFlowLine {
  part: 'name' | 'about' | 'when' | 'onlyIf' | 'runs' | 'vars' | 'params' | 'do';
  depth: number;
  text: string;
}

export interface HomeFlowDefinition {
  name: string;
  about?: string;
  when?: FlowBody['when'];
  onlyIf?: FlowBody['onlyIf'];
  runs: { mode: FlowRunMode; max: number };
  vars: readonly FlowVar[];
  params?: readonly ScriptParam[];
  do: readonly FlowStep[];
}

/** Every line of a flow or script, in order: its starts, conditions, how it runs, its numbers and each step inside. */
export function homeFlowLines(def: HomeFlowDefinition, c: HomeFlowsContext = {}): HomeFlowLine[] {
  const w = words(c);
  const scope = homeFlowScope(def, c);
  const lines: HomeFlowLine[] = [{ part: 'name', depth: 0, text: def.name }];
  if (def.about !== undefined) lines.push({ part: 'about', depth: 0, text: def.about });
  for (const when of def.when ?? [])
    lines.push({ part: 'when', depth: 0, text: homeWorkshopWhenText(when, c) });
  for (const cond of def.onlyIf ?? [])
    lines.push({ part: 'onlyIf', depth: 0, text: homeWorkshopIfText(cond, c) });
  lines.push({ part: 'runs', depth: 0, text: homeFlowRunsText(def.runs, c) });
  for (const p of def.params ?? []) lines.push({ part: 'params', depth: 0, text: homeScriptParamText(p, c) });
  for (const v of def.vars) lines.push({ part: 'vars', depth: 0, text: homeFlowVarText(v, scope, c) });
  const visit = (steps: readonly FlowStep[], depth: number) => {
    for (const step of steps) {
      lines.push({ part: 'do', depth, text: homeFlowStepText(step, scope, c) });
      if (step.do === 'choose') {
        step.branches.forEach((b, j) => {
          lines.push({
            part: 'do',
            depth: depth + 1,
            text: `${fill(w.step.branch, { n: j + 1 })}: ${guardsText(b.if, scope, c)}`,
          });
          visit(b.steps, depth + 2);
        });
        if (step.otherwise.length) {
          lines.push({ part: 'do', depth: depth + 1, text: w.step.otherwise });
          visit(step.otherwise, depth + 2);
        }
      }
      if (step.do === 'repeat') visit(step.steps, depth + 1);
      if (step.do === 'parallel')
        step.branches.forEach((b, j) => {
          lines.push({ part: 'do', depth: depth + 1, text: fill(w.step.side, { n: j + 1 }) });
          visit(b.steps, depth + 2);
        });
    }
  };
  visit(def.do, 0);
  return lines;
}

export interface HomeFlowCompareRow {
  key: string;
  kind: 'same' | 'added' | 'removed' | 'changed';
  part: HomeFlowLine['part'];
  depth: number;
  text: string;
  /** What a changed line said before. */
  before: string | null;
}

export interface HomeFlowCompare {
  rows: HomeFlowCompareRow[];
  added: number;
  removed: number;
  changed: number;
  /** Whether anything differs. */
  any: boolean;
}

const lineKey = (l: HomeFlowLine) => `${l.part}|${l.depth}|${l.text}`;

/**
 * What an edit changes, line by line, in the order the flow says it: the longest run of lines both keep, and what was
 * taken out or put in around it; a line taken out right where one of the same part and depth is put in reads as
 * changed. A new flow has every line added.
 */
export function homeFlowCompare(
  before: readonly HomeFlowLine[] | null,
  after: readonly HomeFlowLine[],
): HomeFlowCompare {
  const a = before ?? [];
  const b = after;
  const n = a.length;
  const m = b.length;
  // The longest common run of lines, as a table from the end.
  const table: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--) {
      const row = table[i] as number[];
      row[j] =
        lineKey(a[i] as HomeFlowLine) === lineKey(b[j] as HomeFlowLine)
          ? ((table[i + 1] as number[])[j + 1] as number) + 1
          : Math.max((table[i + 1] as number[])[j] as number, row[j + 1] as number);
    }
  const raw: { kind: 'same' | 'added' | 'removed'; line: HomeFlowLine }[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    const x = a[i] as HomeFlowLine;
    const y = b[j] as HomeFlowLine;
    if (lineKey(x) === lineKey(y)) {
      raw.push({ kind: 'same', line: y });
      i++;
      j++;
    } else if (((table[i + 1] as number[])[j] as number) >= ((table[i] as number[])[j + 1] as number)) {
      raw.push({ kind: 'removed', line: x });
      i++;
    } else {
      raw.push({ kind: 'added', line: y });
      j++;
    }
  }
  while (i < n) raw.push({ kind: 'removed', line: a[i++] as HomeFlowLine });
  while (j < m) raw.push({ kind: 'added', line: b[j++] as HomeFlowLine });

  const rows: HomeFlowCompareRow[] = [];
  let k = 0;
  while (k < raw.length) {
    const here = raw[k] as (typeof raw)[number];
    if (here.kind !== 'removed') {
      rows.push({ key: `r${k}`, kind: here.kind, ...here.line, before: null });
      k++;
      continue;
    }
    // A run taken out, then a run put in: pair them where part and depth agree.
    const out: HomeFlowLine[] = [];
    while (k < raw.length && raw[k]?.kind === 'removed') out.push((raw[k++] as (typeof raw)[number]).line);
    const put: HomeFlowLine[] = [];
    while (k < raw.length && raw[k]?.kind === 'added') put.push((raw[k++] as (typeof raw)[number]).line);
    const pairs = Math.min(out.length, put.length);
    let p = 0;
    for (; p < pairs; p++) {
      const o = out[p] as HomeFlowLine;
      const q = put[p] as HomeFlowLine;
      if (o.part !== q.part || o.depth !== q.depth) break;
      rows.push({ key: `c${k}.${p}`, kind: 'changed', ...q, before: o.text });
    }
    for (const [x, o] of out.slice(p).entries())
      rows.push({ key: `o${k}.${x}`, kind: 'removed', ...o, before: null });
    for (const [x, q] of put.slice(p).entries())
      rows.push({ key: `p${k}.${x}`, kind: 'added', ...q, before: null });
  }
  const count = (kind: HomeFlowCompareRow['kind']) => rows.filter((r) => r.kind === kind).length;
  const added = count('added');
  const removed = count('removed');
  const changed = count('changed');
  return { rows, added, removed, changed, any: added + removed + changed > 0 };
}

/** What a flow may set and apply, from the Home box's draft or worked out from a saved flow and its scripts. */
export interface HomeFlowOutputs {
  writes: readonly { device: string; control: string }[];
  scenes: readonly string[];
}

/**
 * What a saved flow may set and apply, each call's copy included, when every script it calls is read at the revision
 * it names; null otherwise, as a copy of another revision could set something else.
 */
export function homeFlowOutputsOf(body: FlowBody, c: HomeFlowsContext): HomeFlowOutputs | null {
  if (!c.scripts) return null;
  const lookup = c.scripts;
  let unknown = false;
  const expanded = flowExpand(body, (id) => {
    const s = lookup(id);
    if (s === undefined) unknown = true;
    return s ?? null;
  });
  if (unknown || expanded.problems.some((p) => p.why === 'script_changed' || p.why === 'script_gone'))
    return null;
  return { writes: expanded.writes, scenes: expanded.scenes };
}

export interface HomeFlowOutputsView {
  /** Every value it may set and every scene it may apply, by name. */
  sets: string[];
  scenes: string[];
  /** Against the saved flow, when it is known: what it may set now that it didn't, and what it no longer sets. */
  added: string[];
  gone: string[];
}

/** What a flow may set, by name, and what an edit adds or takes away. */
export function homeFlowOutputsView(
  after: HomeFlowOutputs,
  before: HomeFlowOutputs | null,
  c: HomeFlowsContext = {},
): HomeFlowOutputsView {
  const key = (t: { device: string; control: string }) => `${t.device}.${t.control}`;
  const name = (t: { device: string; control: string }) => valueName(key(t), c);
  const had = new Set((before?.writes ?? []).map(key));
  const has = new Set(after.writes.map(key));
  const hadScenes = new Set(before?.scenes ?? []);
  const hasScenes = new Set(after.scenes);
  return {
    sets: after.writes.map(name),
    scenes: after.scenes.map((s) => sceneName(s, c)),
    added: before
      ? [
          ...after.writes.filter((t) => !had.has(key(t))).map(name),
          ...after.scenes.filter((s) => !hadScenes.has(s)).map((s) => sceneName(s, c)),
        ]
      : [],
    gone: before
      ? [
          ...before.writes.filter((t) => !has.has(key(t))).map(name),
          ...before.scenes.filter((s) => !hasScenes.has(s)).map((s) => sceneName(s, c)),
        ]
      : [],
  };
}

/* The try-out ---------------------------------------------------------------------------------------------------- */

export interface HomeFlowDryRunRow {
  key: string;
  depth: number;
  state: FlowDryRun['steps'][number]['would'];
  /** “now”, “skipped”, “after a wait”, “ends here”. */
  stateText: string;
  /** Where it is, in words. */
  place: string;
  /** What the step does, in a few words; its kind's word when the step can't be found. */
  text: string;
  /** What the Home box worked out for it: the branch, the turns, the time, the change, the scene, the admission. */
  detail: string | null;
  /** What would refuse it now. */
  refused: string | null;
  /** The script it is a step of. */
  inScript: string | null;
}

export interface HomeFlowDryRunView {
  would: string;
  tone: 'ok' | 'warn';
  sent: string;
  conditions: { key: string; text: string; holds: string; tone: 'ok' | 'bad' | 'unknown' }[];
  rows: HomeFlowDryRunRow[];
  more: string | null;
}

/** The step at a dry run's place, with each call's copy of its script (`do.1.script.0`), and the script it is in. */
function stepAtPlace(
  steps: readonly FlowStep[],
  place: string,
  c: HomeFlowsContext,
): { step: FlowStep | null; script: ScriptLike | null } {
  const cut = place.indexOf('.script.');
  if (cut < 0) return { step: flowStepAt(steps, place), script: null };
  const call = flowStepAt(steps, place.slice(0, cut));
  if (call?.do !== 'call') return { step: null, script: null };
  const script = c.scripts?.(call.script) ?? null;
  if (!script) return { step: null, script: null };
  const inner = stepAtPlace(scriptCopy(script, call.args), `do.${place.slice(cut + '.script.'.length)}`, c);
  return { step: inner.step, script: inner.script ?? script };
}

function controlValueText(value: unknown, c: HomeFlowsContext): string {
  if (value === null || value === undefined) return words(c).dry.unreadable;
  if (typeof value === 'object' && 'hue' in (value as object))
    return formatHomeReading({ kind: 'colour', ...(value as { hue: number; saturation: number }) }, c.locale);
  if (typeof value === 'boolean' || typeof value === 'number' || typeof value === 'string')
    return fixedValueText(value, c);
  return words(c).describe.aValue;
}

/**
 * The Home box's try-out in plain words: whether it would act, each condition now, then each step in the order the run
 * reaches it with what it would do; what would refuse a step, and how many more steps there are. It sent nothing.
 */
export function homeFlowDryRunView(
  dry: FlowDryRun,
  def: { vars: readonly FlowVar[]; params?: readonly ScriptParam[]; do: readonly FlowStep[] } | null,
  c: HomeFlowsContext = {},
): HomeFlowDryRunView {
  const w = words(c);
  const d = w.dry;
  const steps = def?.do ?? [];
  const scope = def ? homeFlowScope(def, c) : NO_SCOPE;
  const rows = dry.steps.map((s, i): HomeFlowDryRunRow => {
    const found = def ? stepAtPlace(steps, s.at, c) : { step: null, script: null };
    const innerScope = found.script ? homeFlowScope(found.script, c) : scope;
    const detail: string[] = [];
    if (s.branch !== null)
      detail.push(s.branch === 'otherwise' ? d.otherwise : fill(d.branch, { n: s.branch + 1 }));
    if (s.turns !== null) detail.push(d.turns(s.turns));
    if (s.seconds !== null && s.do !== 'set') detail.push(homeWorkshopDuration(s.seconds, c.locale));
    if (s.change)
      detail.push(
        `${valueName(`${s.change.target.device}.${s.change.target.control}`, c)}: ${fill(d.change, {
          now: controlValueText(s.change.now, c),
          to: controlValueText(s.change.to, c),
        })}`,
      );
    if (s.scene) detail.push(`${sceneName(s.scene.scene, c)}: ${d.sceneChanges(s.scene.changes)}`);
    if (s.admission) detail.push(d.admission[s.admission]);
    const refused = s.change?.refused
      ? fill(d.refused, {
          why: homeOperationProblemText(
            s.change.refused,
            { option: null, range: null, blocks: true },
            {
              locale: c.locale ?? null,
            },
          ),
        })
      : null;
    return {
      key: `${s.at}#${i}`,
      depth: s.at.split('.').filter((x) => x === 'steps' || x === 'otherwise' || x === 'script').length,
      state: s.would,
      stateText: d.state[s.would],
      place: homeFlowPlaceText(s.at, c, steps),
      text: found.step ? homeFlowStepText(found.step, innerScope, c) : w.kinds[s.do],
      detail: detail.length ? detail.join(' · ') : null,
      refused,
      inScript: found.script ? fill(d.inScript, { script: found.script.name }) : null,
    };
  });
  return {
    would: d.would[dry.would],
    tone: dry.would === 'act' || dry.would === 'restart' ? 'ok' : 'warn',
    sent: d.sent,
    conditions: dry.conditions.map((cond) => ({
      key: cond.at,
      text: homeFlowPlaceText(cond.at, c),
      holds: cond.holds === null ? d.unknown : cond.holds ? d.holds : d.fails,
      tone: cond.holds === null ? 'unknown' : cond.holds ? 'ok' : 'bad',
    })),
    rows,
    more: dry.stepsMore ? d.more(dry.stepsMore) : null,
  };
}

/* Rows of the cards ---------------------------------------------------------------------------------------------- */

export interface HomeFlowRowView {
  key: string;
  name: string;
  on: boolean;
  onText: string;
  runs: string;
  calls: string;
  behind: string | null;
}

export function homeFlowRowView(row: FlowRow, c: HomeFlowsContext = {}): HomeFlowRowView {
  const w = words(c).card;
  const names = [...new Set(row.calls)].map((id) => homeFlowScriptName(id, c));
  return {
    key: row.rule,
    name: row.name,
    on: row.on,
    onText: row.on ? w.on : w.off,
    runs: homeFlowRunsText(row.runs, c),
    calls: names.length ? fill(w.calls, { names: homeList(names, c.locale) }) : w.callsNone,
    behind: row.behind ? w.behind : null,
  };
}

export interface HomeScriptRowView {
  key: string;
  name: string;
  runs: string;
  inputs: string;
  used: string;
  usedBy: number;
}

export function homeScriptRowView(row: ScriptRow, c: HomeFlowsContext = {}): HomeScriptRowView {
  const w = words(c).scripts;
  return {
    key: row.script,
    name: row.name,
    runs: homeFlowRunsText(row.runs, c),
    inputs: row.params ? w.inputs(row.params) : w.noInputs,
    used: row.usedBy ? w.usedBy(row.usedBy) : w.unused,
    usedBy: row.usedBy,
  };
}
