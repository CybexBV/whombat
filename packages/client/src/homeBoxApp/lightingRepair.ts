/**
 * Lighting routines in the apps (Home API 2.32, `rules.lighting`, `docs/contracts/home-lighting.md`): who may ask, a
 * routine in plain words with what doesn't work now and what that means, the equipment the Home box offers instead, the
 * replacements a repair asks for, a check that the repair's draft changes nothing but the chosen equipment, two
 * routines compared, and what Bring in did with Home Assistant's lights on movement. Pure and shared by the web and the
 * phone; `lightingRepairReact.ts` reads and saves.
 *
 * Owners and admins ask, in their own session; a member's app never does. A repair is a draft: it is reviewed
 * (`rules.operations`) and saved (`rules.save` naming that review) like any change, and keeps the rule's switch.
 * Nothing here sends anything to a device, and nothing shows a Home Assistant id.
 */

import { formatLocaleOf } from '@whombat/core/i18n';
import {
  type HomeApiVersion,
  type HomeError,
  type HomeRole,
  LIGHTING_REPLACE_MAX,
  type LightingGap,
  type LightingGuard,
  type LightingImport,
  type LightingImports,
  type LightingProblem,
  type LightingReplace,
  type LightingRoute,
  type LightingRoutine,
  type LightingWrite,
  lightingOffered,
  type RulesLightingOutput,
} from '@whombat/home-api/v2';
import { formatHomeNumber } from '../homeBox/format';
import { formatHomeCount, homeList } from '../homeBox/views';
import { formatHomePercent, type HomeViewOptions } from '../homeBox/when';
import { clientTree } from '../i18n/catalog';
import { HOME_LIGHTING_REPAIR_WORDS } from '../i18n/messages/homeLightingRepair';
import { homeMoveInWhen } from './homeMove';
import { type HomeOperationNames, homeOperationRefusalText, homeOperationTime } from './operationReview';
import { fillWords } from './words';

// The contract's shapes the screens draw, so an app needs no dependency of its own on the contract.
export type {
  LightingGap,
  LightingImport,
  LightingImports,
  LightingProblem,
  LightingReplace,
  LightingRoute,
  LightingRoutine,
  RulesLightingOutput,
} from '@whombat/home-api/v2';
export { HOME_LIGHTING_MINOR } from '@whombat/home-api/v2';

/** The words of lighting routines, in the page's language. */
export function homeLightingWords(locale?: string | null) {
  return clientTree(locale, HOME_LIGHTING_REPAIR_WORDS);
}
export type HomeLightingWords = ReturnType<typeof homeLightingWords>;

type Vars = Record<string, string | number>;
const fill = (text: string, vars: Vars) =>
  fillWords(text, Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, String(v)])));
const words = (o: HomeViewOptions) => homeLightingWords(o.locale);
const count = (n: number, o: HomeViewOptions) => formatHomeCount(n, o.locale);

export type HomeLightingRepairOutput = Extract<RulesLightingOutput, { status: 'repair' }>;
export type HomeLightingNotLighting = Extract<RulesLightingOutput, { status: 'not_lighting' }>;
export type HomeLightingRefused = Extract<RulesLightingOutput, { status: 'refused' }>;

/* Who asks, and when ---------------------------------------------------------------------------------------------- */

/** Whether a Home box reads lighting routines: Home API 2 from the minor that brought them. */
export function homeLightingSpoken(api: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined): boolean {
  return !!api && api.major === 2 && lightingOffered(api.minor);
}

/** Whether this role reads and repairs lighting routines: owners and admins, who save and switch rules. */
export function homeLightingMay(role: HomeRole | null | undefined): boolean {
  return role === 'owner' || role === 'admin';
}

/**
 * Whether an automation's page offers its lighting check: an owner or admin, a Home box at 2.32 or later, an
 * automation made of steps (a program of the Home box's own is never a routine).
 */
export function homeLightingShown(at: {
  role: HomeRole | null | undefined;
  minor: number;
  kind?: 'steps' | 'program';
}): boolean {
  return (
    homeLightingMay(at.role) && homeLightingSpoken({ major: 2, minor: at.minor }) && at.kind !== 'program'
  );
}

/** Why a call didn't answer, as the screens say it. */
export type HomeLightingFailure = 'offline' | 'notAllowed' | 'session' | 'gone' | 'unsupported' | 'failed';

/** A refusal of the Home box itself (not an answer of the call) as one of the screens' failures. */
export function homeLightingFailure(error: HomeError | null | undefined): HomeLightingFailure {
  switch (error?.code) {
    case 'unreachable':
      return 'offline';
    case 'not_allowed':
    case 'only_owner':
    case 'removed':
      return 'notAllowed';
    case 'not_found':
      return 'gone';
    case 'unknown_call':
    case 'unsupported_version':
      return 'unsupported';
    default:
      return 'failed';
  }
}

/** Something to tell the person beside the routine: why a check or save didn't go through, or how a save went. */
export type HomeLightingNotice =
  | {
      code:
        | 'changed'
        | 'not_editable'
        | 'mismatch'
        | 'expired'
        | 'saveFailed'
        | 'saveUnsure'
        | 'switchChanged';
    }
  | { code: 'not_in_routine' | 'in_use' | 'not_candidate'; value: string | null; name: string | null }
  /** A save the Home box refused with why beside it (the review changed, an approval is out of date, a step). */
  | { code: 'refusal'; error: HomeError };

/** A failure in words: offline, no longer allowed, another session, gone, an older Home box, or anything else. */
export function homeLightingFailureText(failure: HomeLightingFailure, o: HomeViewOptions = {}): string {
  return words(o).error[failure];
}

/* Names ----------------------------------------------------------------------------------------------------------- */

/** Names the lines use: each value, scene and rule by its own name; null for one the app doesn't know. */
export interface HomeLightingNames {
  value(id: string): string | null;
  scene(id: string): string | null;
  rule(id: string): string | null;
}

export const NO_LIGHTING_NAMES: HomeLightingNames = {
  value: () => null,
  scene: () => null,
  rule: () => null,
};

/**
 * The names from what the pages read anyway: a value as its device and its own name (“Landing lamp · Brightness”),
 * scenes and rules by name.
 */
export function homeLightingNames(
  values: {
    value(id: string): { name: string; device: string | null } | null;
    device(id: string): string | null;
  },
  scenes: readonly { scene: string; name: string }[] = [],
  rules: readonly { rule: string; name: string }[] = [],
): HomeLightingNames {
  const sceneNames = new Map(scenes.map((s) => [s.scene, s.name] as const));
  const ruleNames = new Map(rules.map((r) => [r.rule, r.name] as const));
  return {
    value(id) {
      const v = values.value(id);
      const device = v?.device ?? values.device(id.slice(0, id.indexOf('.')));
      if (v && device && device !== v.name) return `${device} · ${v.name}`;
      return v?.name ?? device ?? null;
    },
    scene: (id) => sceneNames.get(id) ?? null,
    rule: (id) => ruleNames.get(id) ?? null,
  };
}

/** A value's name, or one of the candidates' names the Home box gave for it. */
function valueName(id: string, names: HomeLightingNames, o: HomeViewOptions, given?: string): string {
  return names.value(id) ?? given ?? words(o).unknown.value;
}

/* A routine in words ---------------------------------------------------------------------------------------------- */

/** “1.5 s”, “4 s”, “2 minutes”: a fade. */
export function homeLightingFade(ms: number, o: HomeViewOptions = {}): string {
  if (ms >= 60_000) return homeOperationTime(ms / 1000, o);
  const decimals = ms % 1000 === 0 ? 0 : ms % 100 === 0 ? 1 : ms % 10 === 0 ? 2 : 3;
  return `${formatHomeNumber(ms / 1000, decimals, o.locale)} s`;
}

function monthName(month: number, o: HomeViewOptions): string {
  return new Intl.DateTimeFormat(formatLocaleOf(o.locale), { month: 'long', timeZone: 'UTC' }).format(
    Date.UTC(2026, month - 1, 1),
  );
}

/** “October to February”, “March and May to June”: months as runs, a run over the new year kept whole. */
export function homeLightingMonths(months: readonly number[], o: HomeViewOptions = {}): string {
  const w = words(o).guard;
  const set = new Set(months.filter((m) => Number.isInteger(m) && m >= 1 && m <= 12));
  if (set.size === 12) return w.allYear;
  const next = (m: number) => (m % 12) + 1;
  const prev = (m: number) => ((m + 10) % 12) + 1;
  const runs: string[] = [];
  // Start with the first month whose month before isn't in the season, so a run over the new year stays one.
  const starts = [...set].sort((a, b) => a - b).filter((m) => !set.has(prev(m)));
  for (const start of starts) {
    let end = start;
    while (set.has(next(end)) && next(end) !== start) end = next(end);
    runs.push(
      start === end
        ? monthName(start, o)
        : fill(w.monthRange, { from: monthName(start, o), to: monthName(end, o) }),
    );
  }
  return homeList(runs, o.locale);
}

function guardLine(g: LightingGuard, names: HomeLightingNames, o: HomeViewOptions): string {
  const w = words(o).guard;
  switch (g.kind) {
    case 'level':
      return fill(w[g.test], {
        value: valueName(g.value, names, o),
        than: formatHomeNumber(g.than, Number.isInteger(g.than) ? 0 : 1, o.locale),
      });
    case 'season':
      return fill(w.season, { months: homeLightingMonths(g.months, o) });
    case 'state':
      return fill(w.state, { value: valueName(g.value, names, o) });
    default:
      return w[g.kind];
  }
}

function writeLine(step: LightingWrite, names: HomeLightingNames, o: HomeViewOptions): string {
  const w = words(o).write;
  if (step.kind === 'scene')
    return fill(w.scene, { scene: names.scene(step.scene) ?? words(o).unknown.scene });
  const parts = [valueName(step.value, names, o)];
  if (step.transitionMs !== null)
    parts.push(
      step.transitionMs === 0 ? w.noFade : fill(w.fade, { time: homeLightingFade(step.transitionMs, o) }),
    );
  if (step.minLevel !== null)
    parts.push(fill(w.floor, { level: formatHomePercent(step.minLevel, o.locale) }));
  return parts.join(', ');
}

/** One line of what a routine is: its label and what it says there. */
export interface HomeLightingFact {
  key: string;
  label: string;
  lines: readonly string[];
}

function facts(r: LightingRoutine, names: HomeLightingNames, o: HomeViewOptions): HomeLightingFact[] {
  const w = words(o).facts;
  const out: HomeLightingFact[] = [];
  const values = (ids: readonly string[]) => ids.map((v) => valueName(v, names, o));
  if (r.kind === 'occupancy') {
    out.push({ key: 'starts', label: w.starts, lines: values(r.occupancy) });
    out.push({ key: 'on', label: w.on, lines: r.onSteps.map((s) => writeLine(s, names, o)) });
    out.push({
      key: 'quiet',
      label:
        r.quietSeconds === 0 ? w.quietNow : fill(w.quiet, { time: homeOperationTime(r.quietSeconds, o) }),
      lines: values(r.quietOn),
    });
    out.push({ key: 'off', label: w.off, lines: r.offSteps.map((s) => writeLine(s, names, o)) });
  } else {
    out.push({
      key: 'button',
      label: w.button,
      lines: [
        valueName(r.button, names, o),
        w.presses(r.presses.length, {
          presses: homeList(
            r.presses.map((p) => p.replace(/_/g, ' ')),
            o.locale,
          ),
        }),
      ],
    });
    out.push({ key: 'does', label: w.does, lines: r.steps.map((s) => writeLine(s, names, o)) });
  }
  if (r.guards.length)
    out.push({ key: 'only', label: w.only, lines: r.guards.map((g) => guardLine(g, names, o)) });
  out.push({
    key: 'hold',
    label: w.hold,
    lines: [
      r.hold === null
        ? w.noHold
        : fill(r.hold.scope === 'rule' ? w.holdRule : w.holdDevice, {
            time: homeOperationTime(r.hold.seconds, o),
          }),
    ],
  });
  return out;
}

/** The values a routine reads or sets, each once: what a replacement must not already be. */
export function homeLightingValues(r: LightingRoutine): Set<string> {
  const out = new Set<string>();
  const writes = (steps: readonly LightingWrite[]) => {
    for (const s of steps) if (s.kind === 'set') out.add(s.value);
  };
  if (r.kind === 'occupancy') {
    for (const v of [...r.occupancy, ...r.quietOn]) out.add(v);
    writes(r.onSteps);
    writes(r.offSteps);
  } else {
    out.add(r.button);
    writes(r.steps);
  }
  for (const g of r.guards) if (g.kind === 'level' || g.kind === 'state') out.add(g.value);
  return out;
}

export interface HomeLightingChoice {
  value: string;
  name: string;
}

/**
 * A value the person may replace: the places it doesn't work now and the values that would pass at every one of them,
 * never one the routine already uses. Empty `choices` when nothing in the room passes them all.
 */
export interface HomeLightingReplaceable {
  value: string;
  name: string;
  choices: readonly HomeLightingChoice[];
  /** How many more the Home box would offer than it listed, for any of its places. */
  more: number;
}

/** The values a repair may replace now, in the order the problems name them. */
export function homeLightingReplaceable(
  r: LightingRoutine,
  names: HomeLightingNames = NO_LIGHTING_NAMES,
  o: HomeViewOptions = {},
): HomeLightingReplaceable[] {
  const used = homeLightingValues(r);
  const by = new Map<string, LightingProblem[]>();
  for (const p of r.problems) {
    if (p.route !== null || p.value === null || p.slot === 'scene') continue;
    by.set(p.value, [...(by.get(p.value) ?? []), p]);
  }
  const out: HomeLightingReplaceable[] = [];
  for (const [value, problems] of by) {
    // A replacement must pass every place the value is used in, so only the candidates each place offers.
    const [first, ...rest] = problems as [LightingProblem, ...LightingProblem[]];
    const choices = first.candidates.filter(
      (c) => !used.has(c.value) && rest.every((p) => p.candidates.some((d) => d.value === c.value)),
    );
    out.push({
      value,
      name: valueName(value, names, o),
      choices,
      more: Math.max(...problems.map((p) => p.candidatesMore)),
    });
  }
  return out;
}

export interface HomeLightingProblemView {
  key: string;
  slot: LightingProblem['slot'];
  why: LightingProblem['why'];
  /** What place it is (“Movement”) and what is there (“Landing motion · Presence”). */
  place: string;
  title: string;
  /** What's wrong, and what that means for the routine. */
  reason: string;
  effect: string;
  /** The work package that owns the fix, and its words; null when other equipment fixes it. */
  route: LightingRoute | null;
  later: string | null;
  /** The value a choice replaces, shown on the first problem it has; null when nothing can be chosen here. */
  replace: HomeLightingReplaceable | null;
  /** The value's other problems point at the choice on its first. */
  shared: boolean;
  /** Nothing would pass now: what to do instead. */
  none: string | null;
}

function reasonText(p: LightingProblem, o: HomeViewOptions): string {
  const w = words(o).why;
  switch (p.why) {
    case 'not_readable':
    case 'stale':
      return w[p.why][p.slot];
    case 'option':
      return fill(w.option, { option: p.option ? words(o).option[p.option] : words(o).option.transition_ms });
    default:
      return w[p.why];
  }
}

function effectText(p: LightingProblem, o: HomeViewOptions): string {
  const w = words(o).effect;
  if (p.why === 'option') return w.option;
  if (p.why === 'split_quiet') return w.split;
  return w[p.slot];
}

/** Each problem in plain words, with what it means and what the person can do. */
export function homeLightingProblems(
  r: LightingRoutine,
  names: HomeLightingNames = NO_LIGHTING_NAMES,
  o: HomeViewOptions = {},
): HomeLightingProblemView[] {
  const w = words(o);
  const replaceable = new Map(homeLightingReplaceable(r, names, o).map((x) => [x.value, x] as const));
  const shown = new Set<string>();
  return r.problems.map((p, i) => {
    const title =
      p.slot === 'scene'
        ? ((p.scene ? names.scene(p.scene) : null) ?? w.unknown.scene)
        : p.value
          ? valueName(p.value, names, o)
          : homeList(
              (r.kind === 'occupancy' ? r.quietOn : []).map((v) => valueName(v, names, o)),
              o.locale,
            ) || w.slot[p.slot];
    const fixable = p.route === null && p.value !== null ? (replaceable.get(p.value) ?? null) : null;
    const first = fixable !== null && !shown.has(fixable.value);
    if (fixable) shown.add(fixable.value);
    const none =
      p.route === null && fixable && fixable.choices.length === 0
        ? [w.fix.none, ...(fixable.more ? [w.fix.noneMore(fixable.more)] : [])].join(' ')
        : null;
    return {
      key: `${i}:${p.slot}:${p.value ?? p.scene ?? ''}:${p.why}`,
      slot: p.slot,
      why: p.why,
      place: w.slot[p.slot],
      title,
      reason: reasonText(p, o),
      effect: effectText(p, o),
      route: p.route,
      later: p.route ? `${fill(w.fix.later, { what: w.route[p.route] })} ${w.fix.laterKeep}` : null,
      replace: first && fixable?.choices.length ? fixable : null,
      shared: fixable !== null && !first,
      none: first ? none : null,
    };
  });
}

export interface HomeLightingRoutineView {
  kind: string;
  on: boolean;
  facts: readonly HomeLightingFact[];
  problems: readonly HomeLightingProblemView[];
  /** “2 things need a look”, or null when nothing does. */
  count: string | null;
  more: string | null;
  ok: string | null;
  tone: 'ok' | 'warn';
}

/** A routine as the card shows it: what it is, and each thing that doesn't work now. */
export function homeLightingRoutineView(
  r: LightingRoutine,
  names: HomeLightingNames = NO_LIGHTING_NAMES,
  o: HomeViewOptions = {},
): HomeLightingRoutineView {
  const w = words(o);
  const total = r.problems.length + r.problemsMore;
  return {
    kind: w.kind[r.kind],
    on: r.on,
    facts: facts(r, names, o),
    problems: homeLightingProblems(r, names, o),
    count: total ? w.card.problems(total) : null,
    more: r.problemsMore ? w.card.more(r.problemsMore) : null,
    ok: total ? null : w.card.ok,
    tone: total ? 'warn' : 'ok',
  };
}

/* Why a rule isn't a routine -------------------------------------------------------------------------------------- */

/** Where a gap is: “Steps, item 2”, or the part as a whole. */
export function homeLightingPlace(gap: Pick<LightingGap, 'part' | 'index'>, o: HomeViewOptions = {}): string {
  const w = words(o).part;
  const part = w[gap.part];
  return gap.index === null ? part : fill(w.at, { part, n: gap.index + 1 });
}

export interface HomeLightingGapsView {
  title: string;
  lead: string;
  rows: readonly { key: string; text: string; place: string; needs: string; route: LightingRoute }[];
  more: string | null;
}

/** Why the Home box doesn't read a rule as a routine, each reason with its place and what it needs. */
export function homeLightingGapsView(
  out: HomeLightingNotLighting,
  o: HomeViewOptions = {},
): HomeLightingGapsView {
  const w = words(o);
  return {
    title: w.not.title,
    lead: w.not.lead,
    rows: out.gaps.map((g, i) => ({
      key: `${i}:${g.code}:${g.part}:${g.index ?? ''}`,
      text: w.gap[g.code],
      place: homeLightingPlace(g, o),
      needs: fill(w.not.needs, { what: w.route[g.route] }),
      route: g.route,
    })),
    more: out.gapsMore ? w.not.more(out.gapsMore) : null,
  };
}

/** The fields two routines differ in, in words: “what turns it on and the manual override”. */
export function homeLightingFields(fields: readonly string[], o: HomeViewOptions = {}): string {
  const w = words(o).field as Record<string, string>;
  return homeList(
    fields.map((f) => w[f] ?? f),
    o.locale,
  );
}

/* A repair -------------------------------------------------------------------------------------------------------- */

/**
 * What a repair asks for, from the person's picks (value → replacement): each pick of a value the routine may replace,
 * by one of its choices, each replacement once. Null when nothing is picked or a pick isn't one the Home box offered
 * now, so a repair never asks for more than was offered.
 */
export function homeLightingReplace(
  r: LightingRoutine,
  picks: ReadonlyMap<string, string>,
): LightingReplace[] | null {
  const offered = new Map(homeLightingReplaceable(r).map((x) => [x.value, x] as const));
  const replace: LightingReplace[] = [];
  const to = new Set<string>();
  for (const [from, pick] of picks) {
    const x = offered.get(from);
    if (!x?.choices.some((c) => c.value === pick) || to.has(pick)) return null;
    to.add(pick);
    replace.push({ from, to: pick });
  }
  if (!replace.length || replace.length > LIGHTING_REPLACE_MAX) return null;
  return replace.sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0));
}

/** The picks that still hold after the routine was read again: each value still replaceable by the same choice. */
export function homeLightingKeepPicks(
  r: LightingRoutine,
  picks: ReadonlyMap<string, string>,
): Map<string, string> {
  const offered = new Map(homeLightingReplaceable(r).map((x) => [x.value, x] as const));
  const out = new Map<string, string>();
  for (const [from, to] of picks)
    if (offered.get(from)?.choices.some((c) => c.value === to)) out.set(from, to);
  return out;
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * A rule's body with each replaced value put in its place: a value named whole (`landing-motion.presence`) and a
 * device's control (`device` and `control` of a step). Nothing else changes.
 */
export function homeLightingRenamed(body: unknown, replaced: readonly LightingReplace[]): unknown {
  const map = new Map(replaced.map((r) => [r.from, r.to] as const));
  const walk = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(walk);
    if (!isObject(node)) return node;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(node))
      out[k] =
        k === 'value' && (node.on === 'value' || node.if === 'value') && typeof v === 'string'
          ? (map.get(v) ?? v)
          : walk(v);
    if (node.do === 'set' && typeof node.device === 'string' && typeof node.control === 'string') {
      const to = map.get(`${node.device}.${node.control}`);
      if (to) {
        const dot = to.indexOf('.');
        out.device = to.slice(0, dot);
        out.control = to.slice(dot + 1);
      }
    }
    return out;
  };
  return walk(body);
}

/** Whether two answers say the same, whatever the order of their keys. */
export function homeLightingSame(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((v, i) => homeLightingSame(v, b[i]));
  }
  if (!isObject(a) || !isObject(b)) return false;
  const ka = Object.keys(a).filter((k) => a[k] !== undefined);
  const kb = Object.keys(b).filter((k) => b[k] !== undefined);
  return ka.length === kb.length && ka.every((k) => Object.hasOwn(b, k) && homeLightingSame(a[k], b[k]));
}

/** Why a repair's draft isn't used: it would change more than the person chose, or not this rule. */
export type HomeLightingDraftProblem = 'rule' | 'replaced' | 'switch' | 'name' | 'takes_over' | 'body';

/**
 * Whether a repair's draft changes the rule exactly as asked: this rule, the replacements asked for and no other, the
 * same name, the same Home Assistant counterparts, its switch kept, and a body that is the rule's own with only the
 * replaced values put in. Null when it does; otherwise what differs, and the draft isn't reviewed or saved.
 */
export function homeLightingDraftProblem(
  answer: HomeLightingRepairOutput,
  asked: { rule: string; replace: readonly LightingReplace[] },
  rule: { rule: string; name: string; on: boolean; body: unknown; takesOver: readonly { entity: string }[] },
): HomeLightingDraftProblem | null {
  const { draft } = answer;
  if (answer.rule !== asked.rule || draft.rule !== asked.rule || rule.rule !== asked.rule) return 'rule';
  const key = (r: LightingReplace) => `${r.from}>${r.to}`;
  const want = new Set(asked.replace.map(key));
  if (answer.replaced.length !== want.size || !answer.replaced.every((r) => want.has(key(r))))
    return 'replaced';
  if (draft.willBe !== (rule.on ? 'on' : 'off') || answer.routine.on !== rule.on) return 'switch';
  if (draft.name !== rule.name) return 'name';
  const ids = (all: readonly { entity: string }[]) => all.map((t) => t.entity).sort();
  if (!homeLightingSame(ids(draft.takesOver), ids(rule.takesOver))) return 'takes_over';
  if (!homeLightingSame(draft.body, homeLightingRenamed(rule.body, answer.replaced))) return 'body';
  return null;
}

export interface HomeLightingRepairView {
  /** Each replacement: “Landing motion → Landing motion by the window”. */
  replaced: readonly { key: string; from: string; to: string; text: string }[];
  same: string;
  /** What Home says also differs, beyond the renamed values; null when nothing does. */
  differs: string | null;
  after: string;
  afterTone: 'ok' | 'warn';
  switch: string;
  expires: string;
}

/** A checked repair as its review shows it. */
export function homeLightingRepairView(
  answer: HomeLightingRepairOutput,
  choices: ReadonlyMap<string, string>,
  names: HomeLightingNames = NO_LIGHTING_NAMES,
  o: HomeViewOptions = {},
): HomeLightingRepairView {
  const w = words(o).repair;
  const left = answer.routine.problems.length + answer.routine.problemsMore;
  const time = new Intl.DateTimeFormat(formatLocaleOf(o.locale), {
    hour: '2-digit',
    minute: '2-digit',
    ...(o.timeZone ? { timeZone: o.timeZone } : {}),
  }).format(new Date(answer.draft.until));
  return {
    replaced: answer.replaced.map((r) => {
      const from = valueName(r.from, names, o);
      const to = valueName(r.to, names, o, choices.get(r.to));
      return { key: `${r.from}>${r.to}`, from, to, text: fill(w.to, { from, to }) };
    }),
    same: w.same,
    differs: answer.differences.length
      ? fill(w.differs, { fields: homeLightingFields(answer.differences, o) })
      : null,
    after: left ? w.stillProblems(left) : w.clean,
    afterTone: left ? 'warn' : 'ok',
    switch: answer.draft.willBe === 'on' ? w.staysOn : w.staysOff,
    expires: fill(w.expires, { time }),
  };
}

/** A refusal of a repair, in plain words, naming the value it refused. */
export function homeLightingRefusalText(
  refused: Pick<HomeLightingRefused, 'why' | 'value'>,
  names: HomeLightingNames = NO_LIGHTING_NAMES,
  o: HomeViewOptions = {},
  given?: string,
): string {
  const w = words(o).error;
  switch (refused.why) {
    case 'not_in_routine':
    case 'in_use':
    case 'not_candidate':
      return fill(w[refused.why], {
        name: refused.value ? valueName(refused.value, names, o, given) : words(o).unknown.value,
      });
    case 'changed':
      return w.changed;
    case 'not_editable':
      return w.not_editable;
    case 'not_found':
      return w.gone;
    default:
      return w.failed;
  }
}

/* Bring in -------------------------------------------------------------------------------------------------------- */

/** Adds a page of Bring in's lights to those read; null when it doesn't go on from them (Bring in ran again). */
export function homeLightingImportsMerge(
  had: LightingImports | null,
  page: LightingImports,
): LightingImports | null {
  if (!had) return page;
  if (page.at !== had.at || page.total !== had.total) return null;
  return { ...page, items: [...had.items, ...page.items] };
}

export interface HomeLightingImportRowView {
  key: string;
  original: string | null;
  outcome: LightingImport['outcome'];
  label: string;
  line: string;
  rule: string | null;
}

export interface HomeLightingImportsView {
  total: string;
  counts: readonly { key: LightingImport['outcome']; text: string; n: number }[];
  kept: string;
  rows: readonly HomeLightingImportRowView[];
  more: boolean;
}

/** Bring in's lights on movement as the card shows them: counts by outcome, then each light. No Home Assistant id. */
export function homeLightingImportsView(
  imports: LightingImports,
  o: HomeViewOptions = {},
): HomeLightingImportsView {
  const w = words(o);
  const i = w.imports;
  return {
    total: i.total(imports.total),
    counts: (['joined', 'routed', 'stays'] as const)
      .filter((k) => imports[k] > 0)
      .map((k) => ({ key: k, text: i[k](imports[k]), n: imports[k] })),
    kept: fill(i.kept, { when: homeMoveInWhen(imports.at, o) }),
    rows: imports.items.map((item, n) => ({
      key: `${n}:${item.original ?? ''}:${item.rule ?? ''}`,
      original: item.original,
      outcome: item.outcome,
      label: i.outcome[item.outcome],
      line:
        item.outcome === 'joined'
          ? i.joinedLine
          : [
              item.code ? w.gap[item.code] : null,
              item.route ? fill(i.routedLine, { what: w.route[item.route] }) : null,
            ]
              .filter(Boolean)
              .join(' '),
      rule: item.rule,
    })),
    more: imports.next !== null,
  };
}

/** A light Bring in read whose ledger name isn't known: “Light on movement 2”. */
export function homeLightingUnnamed(n: number, o: HomeViewOptions = {}): string {
  return fill(words(o).imports.unnamed, { n: count(n, o) });
}

/* What to tell the person ----------------------------------------------------------------------------------------- */

/**
 * A notice in words: why a check or a save didn't go through, naming the value a repair refused and, for a save the
 * Home box refused, the step and why (`homeOperationRefusalText`).
 */
export function homeLightingNoticeText(
  notice: HomeLightingNotice,
  names: HomeLightingNames = NO_LIGHTING_NAMES,
  o: HomeViewOptions & { operationNames?: HomeOperationNames } = {},
): string {
  const w = words(o).error;
  switch (notice.code) {
    case 'not_in_routine':
    case 'in_use':
    case 'not_candidate':
      return homeLightingRefusalText(
        { why: notice.code, value: notice.value },
        names,
        o,
        notice.name ?? undefined,
      );
    case 'refusal':
      return (
        homeOperationRefusalText(notice.error, {
          ...(o.operationNames ? { names: o.operationNames } : {}),
          purpose: 'save',
          locale: o.locale ?? null,
        }) ?? w.saveFailed
      );
    default:
      return w[notice.code];
  }
}

/** What a saved repair says: the switch it kept. */
export function homeLightingSavedText(saved: 'on' | 'off', o: HomeViewOptions = {}): string {
  return saved === 'on' ? words(o).repair.savedOn : words(o).repair.savedOff;
}
