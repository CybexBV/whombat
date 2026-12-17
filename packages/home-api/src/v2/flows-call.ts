/**
 * Home API 2.36: `rules.flows` (HOM-297), the one call for flows and the scripts they reuse, owners' and admins' only,
 * by any route of their own session; no linked Whombat's screen or assistant asks it, and below 2.36 it is unknown.
 *
 * A flow is a rule. It is drafted here and reviewed as any draft is (`rules.operations` with `{of: 'draft'}`: every
 * effect of every branch, loop, parallel branch and call, in order), and saved here only naming that review, always
 * switched off, with an undo bound to the revision the save made. It is switched on by `rules.switch` with the review
 * it names (`flowSwitchError`). `rules`, `rule` and an older app read it as a rule its body can't say in full
 * (`flowStepsView`, `editable: false`), so `rules.draft` refuses to edit it (`rule_not_editable`) and no app overwrites
 * the branches it can't see. `rules.save` saves no flow's draft.
 *
 * A dry run is the Home box's own: what the flow would do if it started now, by today's readings and run table,
 * steps after a wait shown `later`. It sends nothing.
 */
import { z } from 'zod';
import { Cursor } from '../calls.js';
import { Name, RuleId, SceneId, Timestamp } from '../common.js';
import { ControlValue, RequestId } from '../control.js';
import type { HomeCallSpec } from './calls.js';
import type { HomeError } from './errors.js';
import {
  FLOW_SCRIPTS_MAX,
  FlowBody,
  type FlowExpansion,
  FlowPlace,
  FlowProblem,
  FlowRevision,
  type FlowRunMode,
  FlowRuns,
  FlowScript,
  FlowScriptUse,
  FlowSize,
  HOME_FLOWS_MINOR,
  ScriptFields,
  ScriptId,
  scriptShapeRefine,
} from './flows.js';
import { OperationDigest, OperationProblem, OperationRefusal } from './operation-reviews.js';
import type { HomeRole } from './people.js';
import { RuleDraftId } from './rules.js';
import { TargetArg } from './rules-workshop.js';
import { fitsHomePage } from './targets.js';

/** How long a save's undo holds, in minutes. */
export const FLOW_UNDO_MINUTES = 30;
/** Rows in one page of flows, and of scripts. */
export const FLOW_PAGE_MAX = 50;
export const SCRIPT_PAGE_MAX = 32;
/** Rules named as a script's callers before `usedByMore` counts the rest. */
export const FLOW_USED_BY_MAX = 32;
/** Steps in one dry run before `stepsMore` counts the rest; outputs and scenes a draft lists. */
export const FLOW_DRY_RUN_STEPS_MAX = 64;
export const FLOW_WRITES_MAX = 64;
export const FLOW_SCENES_MAX = 32;
/** Problems a draft or a refusal lists, first ones first. */
export const FLOW_PROBLEMS_MAX = 64;

/** An undo of one save, the Home box's own word: for the person who saved, until `undoUntil`. */
export const FlowUndo = z.string().regex(/^fu_[A-Za-z0-9_-]{22}$/);
export type FlowUndo = z.infer<typeof FlowUndo>;

/** What a dry run is of: a saved flow, or a draft. */
export const FlowOf = z.discriminatedUnion('of', [
  z.strictObject({ of: z.literal('rule'), rule: RuleId }),
  z.strictObject({ of: z.literal('draft'), draft: RuleDraftId }),
]);
export type FlowOf = z.infer<typeof FlowOf>;

const Changed = z.strictObject({ by: Name, at: Timestamp }).nullable();
const Problems = z.array(FlowProblem).max(FLOW_PROBLEMS_MAX);

/* Input ---------------------------------------------------------------------------------------------------------- */

/** An edit names what it changes and the revision the person saw; something new names neither. */
const bothOrNeither = (v: { revision?: number | undefined }, id: unknown) =>
  (id === undefined) === (v.revision === undefined);

export const RulesFlowsInput = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('flows'), after: Cursor.optional() }),
  z.strictObject({ action: z.literal('flow'), rule: RuleId }),
  /** A draft of a new flow or of a flow's edit, checked with the scripts it calls; review it as any draft. */
  z
    .strictObject({
      action: z.literal('draft'),
      rule: RuleId.optional(),
      revision: FlowRevision.optional(),
      name: Name,
      body: FlowBody,
    })
    .refine((d) => bothOrNeither(d, d.rule), { message: 'a rule with its revision', path: ['revision'] }),
  z.strictObject({ action: z.literal('dry_run'), of: FlowOf }),
  /** Save a draft, naming the review the person saw: switched off, with an undo. */
  z.strictObject({
    action: z.literal('save'),
    draft: RuleDraftId,
    reviewed: OperationDigest,
    request: RequestId,
  }),
  z.strictObject({ action: z.literal('scripts'), after: Cursor.optional() }),
  z.strictObject({ action: z.literal('script'), script: ScriptId }),
  z
    .strictObject({
      action: z.literal('script.save'),
      script: ScriptId.optional(),
      revision: FlowRevision.optional(),
      ...ScriptFields,
      request: RequestId,
    })
    .superRefine(scriptShapeRefine)
    .refine((s) => bothOrNeither(s, s.script), { message: 'a script with its revision', path: ['revision'] }),
  z.strictObject({
    action: z.literal('script.remove'),
    script: ScriptId,
    revision: FlowRevision,
    request: RequestId,
  }),
  /** Put back what a save replaced (or remove what it made), switched off; `revision` is the one the save answered. */
  z.strictObject({ action: z.literal('undo'), undo: FlowUndo, revision: FlowRevision }),
]);
export type RulesFlowsInput = z.infer<typeof RulesFlowsInput>;
export type RulesFlowsAction = RulesFlowsInput['action'];

/* Output --------------------------------------------------------------------------------------------------------- */

/** A flow in a list: what calls it makes and whether any names a script the household has changed since (`behind`). */
export const FlowRow = z.strictObject({
  rule: RuleId,
  name: Name,
  on: z.boolean(),
  revision: FlowRevision,
  runs: FlowRuns,
  calls: z.array(ScriptId).max(16),
  behind: z.boolean(),
});
export type FlowRow = z.infer<typeof FlowRow>;

/** A flow in full: its body as it was saved, the scripts it calls at the revisions it names, and its size. */
export const FlowDetail = z.strictObject({
  rule: RuleId,
  name: Name,
  on: z.boolean(),
  revision: FlowRevision,
  body: FlowBody,
  scripts: z.array(FlowScriptUse).max(16),
  size: FlowSize,
  changed: Changed,
});
export type FlowDetail = z.infer<typeof FlowDetail>;

export const ScriptRow = z.strictObject({
  script: ScriptId,
  name: Name,
  revision: FlowRevision,
  runs: FlowRuns,
  params: z.int().min(0).max(8),
  /** Saved flows that call it. */
  usedBy: z.int().min(0).max(100_000),
});
export type ScriptRow = z.infer<typeof ScriptRow>;

/** A rule that calls a script, as a script's page lists it; `behind`: it names an earlier revision. */
const ScriptCaller = z.strictObject({ rule: RuleId, name: Name, on: z.boolean(), behind: z.boolean() });

/** What the dry run says the flow does on its start now. */
export const FLOW_DRY_RUN_WOULD = ['act', 'restart', 'wait_turn', 'turned_away', 'not_met'] as const;
export const FLOW_STEP_KINDS = [
  'set',
  'scene',
  'wait',
  'delay',
  'wait_until',
  'let',
  'stop',
  'choose',
  'repeat',
  'parallel',
  'call',
] as const;

/**
 * One step of a dry run, in the order the run reaches it: it runs now, is skipped (a branch not taken), comes after a
 * wait (`later`: worked out when it is reached), or ends the run. A set says what it would set and what the value
 * reads now; a scene how many values it would change; a call whether the script's run table takes it.
 */
export const FlowDryRunStep = z
  .strictObject({
    at: FlowPlace,
    do: z.enum(FLOW_STEP_KINDS),
    would: z.enum(['run', 'skip', 'later', 'stops']),
    /** A choice's branch taken; `otherwise` when none held; null after a wait. */
    branch: z.union([z.int().min(0).max(7), z.literal('otherwise')]).nullable(),
    turns: z.int().min(0).max(16).nullable(),
    seconds: z.int().min(0).max(3600).nullable(),
    change: z
      .strictObject({
        target: TargetArg,
        to: ControlValue,
        /** What it reads now; null when it can't be read. */
        now: ControlValue.nullable(),
        /** What would refuse it now; the run stops there. */
        refused: OperationProblem.nullable(),
      })
      .nullable(),
    scene: z.strictObject({ scene: SceneId, changes: z.int().min(0).max(64) }).nullable(),
    admission: z.enum(['start', 'restart', 'wait_turn', 'turned_away']).nullable(),
  })
  .refine((s) => (s.change !== null) === (s.do === 'set'), 'a change for a set')
  .refine((s) => s.scene === null || s.do === 'scene', 'a scene for a scene')
  .refine((s) => s.admission === null || s.do === 'call', 'admission for a call')
  .refine((s) => s.branch === null || s.do === 'choose', 'a branch for a choice')
  .refine((s) => s.turns === null || s.do === 'repeat', 'turns for a repeat');
export type FlowDryRunStep = z.infer<typeof FlowDryRunStep>;

export const FlowDryRun = z
  .strictObject({
    of: FlowOf,
    at: Timestamp,
    /** A dry run sends nothing, ever. */
    sent: z.literal(0),
    would: z.enum(FLOW_DRY_RUN_WOULD),
    /** Each `onlyIf` now; null for someone's presence the asker may not see. */
    conditions: z
      .array(z.strictObject({ at: z.string().regex(/^onlyIf\.\d$/), holds: z.boolean().nullable() }))
      .max(8),
    steps: z.array(FlowDryRunStep).max(FLOW_DRY_RUN_STEPS_MAX),
    stepsMore: z.int().min(0).max(100_000),
  })
  .refine(
    (d) => d.would !== 'not_met' || d.conditions.some((c) => c.holds === false),
    'a condition that fails',
  );
export type FlowDryRun = z.infer<typeof FlowDryRun>;

export const FLOW_REFUSALS = [
  'not_found',
  'not_flow',
  'stale',
  'problems',
  'review_changed',
  'not_accepted',
  'rule_on',
  'in_use',
  'full',
  'request_reused',
  'unknown_undo',
  'changed_since',
] as const;
export type FlowRefusal = (typeof FLOW_REFUSALS)[number];

export const RulesFlowsOutput = z.discriminatedUnion('status', [
  z
    .strictObject({
      status: z.literal('flows'),
      flows: z.array(FlowRow).max(FLOW_PAGE_MAX),
      next: Cursor.nullable(),
    })
    .refine(fitsHomePage),
  z.strictObject({ status: z.literal('flow'), flow: FlowDetail }).refine(fitsHomePage),
  /**
   * A draft, or why there is none. With no problem it is held until `expires` for `rules.operations` and `save`; it
   * lists every value any path may set and every scene, each call's copy included.
   */
  z
    .strictObject({
      status: z.literal('draft'),
      draft: RuleDraftId.nullable(),
      expires: Timestamp.nullable(),
      problems: Problems,
      size: FlowSize,
      writes: z.array(TargetArg).max(FLOW_WRITES_MAX),
      scenes: z.array(SceneId).max(FLOW_SCENES_MAX),
      scripts: z.array(FlowScriptUse).max(16),
    })
    .refine((d) => (d.draft === null) === d.problems.length > 0, 'a draft only without problems')
    .refine((d) => (d.draft === null) === (d.expires === null), 'a draft runs out')
    .refine(fitsHomePage),
  z.strictObject({ status: z.literal('dry_run'), dryRun: FlowDryRun }).refine(fitsHomePage),
  /** Saved switched off (`again`: the same request already did); undo it until `undoUntil`. */
  z.strictObject({
    status: z.literal('saved'),
    saved: z.discriminatedUnion('kind', [
      z.strictObject({ kind: z.literal('flow'), rule: RuleId, revision: FlowRevision, on: z.literal(false) }),
      z.strictObject({ kind: z.literal('script'), script: ScriptId, revision: FlowRevision }),
      z.strictObject({ kind: z.literal('script_removed'), script: ScriptId }),
    ]),
    again: z.boolean(),
    undo: FlowUndo,
    undoUntil: Timestamp,
  }),
  /** What a save made is gone (`revision` null), or what it replaced is back as a new revision, switched off. */
  z.strictObject({
    status: z.literal('undone'),
    undone: z.discriminatedUnion('kind', [
      z.strictObject({ kind: z.literal('flow'), rule: RuleId, revision: FlowRevision.nullable() }),
      z.strictObject({ kind: z.literal('script'), script: ScriptId, revision: FlowRevision.nullable() }),
    ]),
  }),
  z
    .strictObject({
      status: z.literal('scripts'),
      scripts: z.array(ScriptRow).max(SCRIPT_PAGE_MAX),
      next: Cursor.nullable(),
    })
    .refine(fitsHomePage),
  z
    .strictObject({
      status: z.literal('script'),
      script: FlowScript,
      usedBy: z.array(ScriptCaller).max(FLOW_USED_BY_MAX),
      usedByMore: z.int().min(0).max(100_000),
    })
    .refine(fitsHomePage),
  /**
   * Nothing changed, and why: gone (`not_found`), a rule that isn't a flow (`not_flow`), changed since the revision
   * named (`stale`, with the one now), a draft the home no longer allows (`problems`), a review that changed or that
   * has a problem (`review_changed`, `not_accepted`, with the review's refusal), a flow that is on (`rule_on`), a
   * script that saved flows call (`in_use`, with them), 64 scripts kept (`full`), a request id used for something else
   * (`request_reused`), an undo the Home box doesn't hold for this person now (`unknown_undo`), or a revision changed
   * since the save it undoes (`changed_since`).
   */
  z
    .strictObject({
      status: z.literal('refused'),
      why: z.enum(FLOW_REFUSALS),
      revision: FlowRevision.nullable(),
      problems: Problems,
      usedBy: z.array(RuleId).max(FLOW_USED_BY_MAX),
      operation: OperationRefusal.nullable(),
    })
    .refine((r) => (r.why === 'problems') === r.problems.length > 0, 'problems for problems')
    .refine((r) => r.usedBy.length === 0 || r.why === 'in_use', 'callers for in_use')
    .refine(
      (r) => (r.operation !== null) === (r.why === 'review_changed' || r.why === 'not_accepted'),
      'the review’s refusal for a review',
    ),
]);
export type RulesFlowsOutput = z.infer<typeof RulesFlowsOutput>;

/**
 * The `draft` answer for a draft's checks (`flowExpand` and the Home box's own on the home): the draft only without a
 * problem, each list cut to its bound, first ones first, so the answer always fits.
 */
export function flowDraftAnswer(
  checked: FlowExpansion,
  held: { readonly draft: RuleDraftId; readonly expires: string },
): Extract<RulesFlowsOutput, { status: 'draft' }> {
  const ok = checked.problems.length === 0;
  return {
    status: 'draft',
    draft: ok ? held.draft : null,
    expires: ok ? held.expires : null,
    problems: checked.problems.slice(0, FLOW_PROBLEMS_MAX),
    size: checked.size,
    writes: checked.writes.slice(0, FLOW_WRITES_MAX),
    scenes: checked.scenes.slice(0, FLOW_SCENES_MAX),
    scripts: checked.scripts.slice(0, 16),
  };
}

/* Checks the Home box makes, in order (pure) --------------------------------------------------------------------- */

type Refuse<W extends FlowRefusal> = { readonly do: 'refuse'; readonly why: W };

/** The same request id again: the answer it had (`again`) for the same thing, `request_reused` for another. */
function requestCheck(
  held: { readonly same: boolean } | null,
): { readonly do: 'again' } | Refuse<'request_reused'> | null {
  if (held === null) return null;
  return held.same ? { do: 'again' } : { do: 'refuse', why: 'request_reused' };
}

/**
 * What the Home box does with `save`, in this order: the same request again; the draft gone or not this person's
 * (`not_found`); a draft over a rule that isn't a flow (`not_flow`) or whose revision changed since the draft
 * (`stale`); the home or a script changed so the draft has problems now (`problems`); a review whose digest isn't the
 * one named (`review_changed`) or that has a problem (`not_accepted`); an edit of a flow that is on (`rule_on`); else it
 * saves, switched off.
 */
export function flowSaveCheck(
  input: { readonly reviewed: string },
  box: {
    readonly request: { readonly same: boolean } | null;
    readonly draft: {
      readonly mine: boolean;
      readonly rule: {
        readonly flow: boolean;
        readonly revision: number;
        readonly seen: number;
        readonly on: boolean;
      } | null;
      readonly problems: number;
    } | null;
    readonly review: { readonly digest: string; readonly accepted: boolean };
  },
):
  | { readonly do: 'save' }
  | { readonly do: 'again' }
  | Refuse<Exclude<FlowRefusal, 'in_use' | 'full' | 'unknown_undo' | 'changed_since'>> {
  const again = requestCheck(box.request);
  if (again) return again;
  const d = box.draft;
  if (d === null || !d.mine) return { do: 'refuse', why: 'not_found' };
  if (d.rule && !d.rule.flow) return { do: 'refuse', why: 'not_flow' };
  if (d.rule && d.rule.revision !== d.rule.seen) return { do: 'refuse', why: 'stale' };
  if (d.problems > 0) return { do: 'refuse', why: 'problems' };
  if (box.review.digest !== input.reviewed) return { do: 'refuse', why: 'review_changed' };
  if (!box.review.accepted) return { do: 'refuse', why: 'not_accepted' };
  if (d.rule?.on) return { do: 'refuse', why: 'rule_on' };
  return { do: 'save' };
}

/**
 * What the Home box does with `script.save`: the same request again; an edit of a script it doesn't keep
 * (`not_found`) or of another revision than now (`stale`); a new one past 64 (`full`); a change of how it takes runs
 * while saved flows call it (`in_use`: one table of runs, so every caller agrees on it). Saved flows keep the copy
 * they were reviewed with; they show `behind` until edited.
 */
export function scriptSaveCheck(
  input: { readonly revision?: number | undefined; readonly runs: FlowRuns },
  box: {
    readonly request: { readonly same: boolean } | null;
    readonly current: { readonly revision: number; readonly runs: FlowRuns } | null;
    readonly edit: boolean;
    readonly count: number;
    readonly callers: readonly string[];
  },
):
  | { readonly do: 'save' }
  | { readonly do: 'again' }
  | Refuse<'request_reused' | 'not_found' | 'stale' | 'full' | 'in_use'> {
  const again = requestCheck(box.request);
  if (again) return again;
  if (box.edit) {
    if (box.current === null) return { do: 'refuse', why: 'not_found' };
    if (input.revision !== box.current.revision) return { do: 'refuse', why: 'stale' };
    const same = box.current.runs.mode === input.runs.mode && box.current.runs.max === input.runs.max;
    if (!same && box.callers.length > 0) return { do: 'refuse', why: 'in_use' };
    return { do: 'save' };
  }
  return box.count >= FLOW_SCRIPTS_MAX ? { do: 'refuse', why: 'full' } : { do: 'save' };
}

/** What the Home box does with `script.remove`: the same request again; gone, `stale`, or called by saved flows. */
export function scriptRemoveCheck(
  input: { readonly revision: number },
  box: {
    readonly request: { readonly same: boolean } | null;
    readonly current: { readonly revision: number } | null;
    readonly callers: readonly string[];
  },
):
  | { readonly do: 'remove' }
  | { readonly do: 'again' }
  | Refuse<'request_reused' | 'not_found' | 'stale' | 'in_use'> {
  const again = requestCheck(box.request);
  if (again) return again;
  if (box.current === null) return { do: 'refuse', why: 'not_found' };
  if (input.revision !== box.current.revision) return { do: 'refuse', why: 'stale' };
  return box.callers.length > 0 ? { do: 'refuse', why: 'in_use' } : { do: 'remove' };
}

/**
 * What the Home box does with `undo`: a ticket it doesn't hold, another person's, used or past its time
 * (`unknown_undo`); a revision changed since the save (`changed_since`) or other than the one the save answered
 * (`stale`); a flow switched on since (`rule_on`); a script a flow saved since calls (`in_use`); else it puts back what
 * the save replaced, switched off, and sends nothing.
 */
export function flowUndoCheck(
  input: { readonly undo: string; readonly revision: number },
  box: {
    readonly now: number;
    readonly person: string;
    readonly ticket: {
      readonly undo: string;
      readonly person: string;
      readonly revision: number;
      readonly until: number;
    } | null;
    /** The flow's or script's revision now; null when it is gone. */
    readonly revision: number | null;
    readonly on: boolean;
    /** Flows saved since the save that call the script it would put back or remove. */
    readonly newCallers: readonly string[];
  },
): { readonly do: 'undo' } | Refuse<'unknown_undo' | 'changed_since' | 'stale' | 'rule_on' | 'in_use'> {
  const t = box.ticket;
  if (t === null || t.undo !== input.undo || t.person !== box.person)
    return { do: 'refuse', why: 'unknown_undo' };
  if (!Number.isFinite(box.now) || box.now >= t.until) return { do: 'refuse', why: 'unknown_undo' };
  if (box.revision !== t.revision) return { do: 'refuse', why: 'changed_since' };
  if (input.revision !== t.revision) return { do: 'refuse', why: 'stale' };
  if (box.on) return { do: 'refuse', why: 'rule_on' };
  if (box.newCallers.length > 0) return { do: 'refuse', why: 'in_use' };
  return { do: 'undo' };
}

/**
 * What a new start does while a flow or script has `going` runs and `waiting` queued, as the engine admits it:
 * `restart` stops the run going; `single` turns it away; `queued` waits its turn while fewer than `max` go and wait;
 * `parallel` starts while fewer than `max` go. A start past `max` is turned away, never kept.
 */
export function flowAdmission(
  runs: { readonly mode: FlowRunMode; readonly max: number },
  table: { readonly going: number; readonly waiting: number },
): 'start' | 'restart' | 'wait_turn' | 'turned_away' {
  if (table.going === 0 && table.waiting === 0) return 'start';
  switch (runs.mode) {
    case 'restart':
      return 'restart';
    case 'single':
      return 'turned_away';
    case 'queued':
      return table.going + table.waiting < runs.max ? 'wait_turn' : 'turned_away';
    case 'parallel':
      return table.going < runs.max ? 'start' : 'turned_away';
  }
}

/* Older calls on a flow ------------------------------------------------------------------------------------------ */

/** `rules.draft` on a flow: the 2.14 answer for a rule its body can't say, so no app overwrites what it can't see. */
export function flowRuleEditError(rule: RuleId): Extract<HomeError, { code: 'rule_not_editable' }> {
  return { code: 'rule_not_editable', rule };
}

/**
 * `rules.save` of a flow's draft, or `rules.switch` switching a flow on without the review the person saw: refused at
 * the field, so a flow never goes on, or in, unreviewed. Null when the call may go on.
 */
export function flowRulesCallError(
  call: 'rules.save' | 'rules.switch',
  input: { readonly on?: boolean; readonly reviewed?: string | undefined },
): Extract<HomeError, { code: 'invalid_input' }> | null {
  if (call === 'rules.save') return { code: 'invalid_input', paths: ['draft'] };
  return input.on && input.reviewed === undefined ? { code: 'invalid_input', paths: ['reviewed'] } : null;
}

/* For the apps --------------------------------------------------------------------------------------------------- */

/**
 * What an app offers on a Home box at the minor agreed with it, for the asker's role: below 2.36 nothing; a member
 * nothing (flows are owners' and admins' work); else reading, drafting, dry runs and reviews, and changes only while
 * connected. Nothing for a linked Whombat's screen or assistant.
 */
export function flowsView(
  minor: number,
  role: HomeRole,
  connected: boolean,
): { readonly view: 'older' | 'none' } | { readonly view: 'shown'; readonly change: boolean } {
  if (!Number.isSafeInteger(minor) || minor < HOME_FLOWS_MINOR) return { view: 'older' };
  if (role === 'member') return { view: 'none' };
  return { view: 'shown', change: connected };
}

/** The call, for `HOME_CALLS`. */
export const FLOW_CALL_SPECS = {
  'rules.flows': {
    input: RulesFlowsInput,
    output: RulesFlowsOutput,
    answeredBy: 'home_box' as HomeCallSpec['answeredBy'],
    need: 'admin' as HomeCallSpec['need'],
    whombatOwner: false,
    screens: false,
    agents: false,
    changes: 'rules' as HomeCallSpec['changes'],
    since: HOME_FLOWS_MINOR,
  },
} as const satisfies Record<'rules.flows', HomeCallSpec>;
