/**
 * Home API 2.24: the migration ledger (`migration.ledger`), one call with an `action` in and a `status` out, for the
 * owner and admins of a home moving from Home Assistant.
 *
 * - **One row per original.** Every automation of the home's frozen inventory has a row, matched across Bring in
 *   again by its unique id before its name and known by an opaque reference the Home box made (`lo_…`), never Home
 *   Assistant's entity or configuration id. Disabled, seasonal, unsupported and unresolved originals keep their row, so
 *   the count a score is made of never shrinks. A row says how complete its source is, its enabled state, how far it got
 *   (identified, drafted, accepted, verified, independent), which controller holds it, why it isn't further (each reason
 *   with the part of the source it sits in), what it does grouped by kind of effect and how Home would do each, the
 *   Home values proposed for it, and the next steps that are safe to take.
 * - **Essential tasks.** The household's essential tasks (switches, dashboards, scenes, routines, protections, access
 *   and alerts) with the originals each depends on and its last result. Bring in finds what the inventory shows; the
 *   owner adds what it can't (a wall switch, an alert, a dashboard, a protection) and chooses which are essential.
 * - **Groups.** Originals that write the same things, share helpers or call each other move together; a group's page
 *   counts its rows by stage.
 * - **A versioned summary.** The ledger's `revision` changes with anything in it; a page names the revision it was
 *   read at. The `baseline` is the frozen inventory a score is counted against; when it changes, the score of the one
 *   before stays alongside (`earlier`), so a change can't hide an earlier failure. Before a baseline (a new home, or a
 *   move not yet frozen) there is no score.
 *
 * Only the owner changes anything here, and only three things: which tasks are essential (`essential.set`), an
 * essential task Bring in couldn't find (`task.add`, always essential and untested), and that a changed source becomes
 * the baseline's (`changes.accept`), which starts that original's proof again. Each names the revision the owner saw
 * and a request id; a ledger changed since is refused (`stale`) and the owner reads it again. Nothing here switches a
 * rule, controls a device, hands control over, raises an original's stage or records a task's result: proof comes only
 * from the Home box's own records and independent observation. An effect Home sends through Home Assistant
 * (compatibility) never counts as independent.
 *
 * The rows carry names to show, Home's own ids and fixed codes, never Home Assistant's ids, YAML, templates, service
 * names, message texts, recipients, topics, addresses or script arguments. Reads come in the person's own session by
 * any route; the owner's choices only on the home network or the box's own Link, never through a Whombat's relay. A
 * linked Whombat's screen or assistant never asks it. Refusals are answers of the call (`refused`), so no new error
 * reaches an older app, and the call is unknown below 2.24, where an app keeps showing `migration.status`. Changes
 * reach owners and admins as `changed` with `migration` (2.4's).
 */
import { z } from 'zod';
import { Count, Name, RuleId, Timestamp, ValueId } from '../common.js';
import { RequestId } from '../control.js';
import { MoveInCursor } from './move-in.js';
import type { HomeRole } from './people.js';
import { fitsHomePage } from './targets.js';
import type { HomeRoute } from './tunnel.js';

/** The minor of major 2 that brings the migration ledger. */
export const HOME_MIGRATION_LEDGER_MINOR = 24;

/* References ----------------------------------------------------------------------------------------------------- */

/**
 * The Home box's own references, random, made once and kept: an original, an essential task, a group of originals that
 * move together, and a part of the source an original reaches (a script, a scene, a helper…). They name nothing of
 * Home Assistant's, and another Home box knows none of them.
 */
export const LedgerOriginalRef = z.string().regex(/^lo_[a-z2-7]{16}$/);
export type LedgerOriginalRef = z.infer<typeof LedgerOriginalRef>;
export const LedgerTaskRef = z.string().regex(/^lt_[a-z2-7]{16}$/);
export type LedgerTaskRef = z.infer<typeof LedgerTaskRef>;
export const LedgerGroupRef = z.string().regex(/^lg_[a-z2-7]{16}$/);
export type LedgerGroupRef = z.infer<typeof LedgerGroupRef>;
export const LedgerPartRef = z.string().regex(/^lp_[a-z2-7]{16}$/);
export type LedgerPartRef = z.infer<typeof LedgerPartRef>;

/** The ledger's revision, a baseline's version and a source's version: each only goes up. */
export const LedgerRevision = z.int().min(1).max(1_000_000_000);
export type LedgerRevision = z.infer<typeof LedgerRevision>;

/** A Home Assistant release, as it reports itself (`2026.12.1`, `2027.1.0b2`). */
export const HaRelease = z.string().regex(/^20\d{2}\.\d{1,2}(?:\.\d{1,3})?(?:(?:b|rc)\d{1,3})?$/);

/* An original ---------------------------------------------------------------------------------------------------- */

/**
 * How far an original got. `identified`: in the inventory, no complete proposal yet. `drafted`: Home has a complete
 * proposal, saved off. `accepted`: a person accepted it. `verified`: every pinned trial of its current source was
 * observed independently and matched. `independent`: verified, and running on Home alone as configured, with its
 * original off in Home Assistant and nothing it does going through Home Assistant. Only `independent` counts toward
 * the score.
 */
export const LEDGER_STAGES = ['identified', 'drafted', 'accepted', 'verified', 'independent'] as const;
export const LedgerStage = z.enum(LEDGER_STAGES);
export type LedgerStage = z.infer<typeof LedgerStage>;

/**
 * How complete Home's copy of the source is: whole; the registry names it but its definition is missing; two
 * definitions claim one identity; part of it couldn't be read (a depth, size or blueprint limit); or Home Assistant's
 * connection and folder are both out of reach now. A source that isn't whole stays in the count and blocks its row.
 */
export const LEDGER_COMPLETENESS = [
  'complete',
  'missing_definition',
  'conflicting_id',
  'incomplete',
  'unreadable',
] as const;
export const LedgerCompleteness = z.enum(LEDGER_COMPLETENESS);

/** Where the original was made: Home Assistant's editor, its YAML, a package, or a blueprint. */
export const LedgerOrigin = z.enum(['ui', 'yaml', 'package', 'blueprint', 'unknown']);

export const LedgerSource = z.strictObject({
  completeness: LedgerCompleteness,
  origin: LedgerOrigin,
  /** Goes up when the definition or anything it reaches changes. */
  version: LedgerRevision,
  /** The version the baseline froze; null for an original that appeared after it, or while there is no baseline. */
  baseline: LedgerRevision.nullable(),
  /** When Home last read it. */
  read: Timestamp,
});
export type LedgerSource = z.infer<typeof LedgerSource>;

/**
 * Its enabled state: what Home Assistant's configuration says (`initial_state`; null when it says nothing), whether its
 * registry entry is disabled (null without one), whether it was on when Home last read Home Assistant (null without a
 * live read), and the state the baseline froze, which a replacement must keep (null while there is no baseline).
 */
export const LedgerEnabled = z.strictObject({
  configured: z.boolean().nullable(),
  registryDisabled: z.boolean().nullable(),
  live: z.enum(['on', 'off', 'unavailable']).nullable(),
  frozen: z.boolean().nullable(),
});
export type LedgerEnabled = z.infer<typeof LedgerEnabled>;

/**
 * Which controller holds the original now, switched on or off: Home Assistant (the original), Home (its rules, with
 * the original off in Home Assistant), or neither (nobody can run it: its definition is missing).
 */
export const LedgerController = z.enum(['home_assistant', 'home', 'neither']);

/**
 * Why a row isn't further, for the apps' plain words:
 *
 * - The source: `missing_definition`, `conflicting_id`, `incomplete_source`, `source_changed` (it changed since the
 *   baseline; its proof starts again once the owner accepts the change), `cycle` (scripts or computed readings that
 *   call each other).
 * - What Home can't express yet: `trigger`, `condition`, `action`, `flow` (branches, waits, loops, run modes),
 *   `script` (a called script missing or not translated), `script_inputs`, `scene` (a scene missing or not whole),
 *   `template` (an expression), `helper` (a Home Assistant helper), `dynamic_target` (a target worked out while it runs).
 * - Its equipment: `unbound` (nothing in Home stands for a target or an input), `inferred_binding` (only a guess, which
 *   never allows a write), `stale_binding`, `read_only` (no control Home may write), `unsupported_device`.
 * - Outside the home: `messages` (people to reach), `presence`, `outside_service`, `energy_manager`, `mqtt`,
 *   `calendar`, `webhook`.
 * - Moving together: `group` (other originals that write the same things or share its helpers move with it),
 *   `two_writers` (Home and Home Assistant both run it), `omitted_target` (a proposal leaves a target out).
 * - Proof: `not_verified` (no independent observation of every pinned trial), `trial_failed`, `observation_gap`,
 *   `compatibility` (something it does goes through Home Assistant on Home's behalf), `home_assistant_runs` (the
 *   original still runs there), `unexplained`.
 */
export const LEDGER_REASONS = [
  'missing_definition',
  'conflicting_id',
  'incomplete_source',
  'source_changed',
  'cycle',
  'trigger',
  'condition',
  'action',
  'flow',
  'script',
  'script_inputs',
  'scene',
  'template',
  'helper',
  'dynamic_target',
  'unbound',
  'inferred_binding',
  'stale_binding',
  'read_only',
  'unsupported_device',
  'messages',
  'presence',
  'outside_service',
  'energy_manager',
  'mqtt',
  'calendar',
  'webhook',
  'group',
  'two_writers',
  'omitted_target',
  'not_verified',
  'trial_failed',
  'observation_gap',
  'compatibility',
  'home_assistant_runs',
  'unexplained',
] as const;
export const LedgerReasonCode = z.enum(LEDGER_REASONS);
export type LedgerReasonCode = z.infer<typeof LedgerReasonCode>;

/** The most reasons one row gives; the rest are counted (`reasonsMore`). */
export const LEDGER_ROW_REASONS_MAX = 8;

/**
 * One reason, with where it sits: the original itself (`at` null) or a part it reaches (`original`'s `parts` names
 * them), and how many references there it covers (targets, inputs, steps).
 */
export const LedgerReason = z.strictObject({
  reason: LedgerReasonCode,
  at: LedgerPartRef.nullable(),
  count: z.int().min(1).max(1_000_000),
});
export type LedgerReason = z.infer<typeof LedgerReason>;

/**
 * What an original does, grouped by kind: switch something (`power`), set a level, a colour, a cover, a climate, apply
 * a scene, set a helper, message people, change the home's mode, play media, a lock, gate or alarm (`security`), call
 * an outside service, or something Home can't tell yet (`unknown`).
 */
export const LEDGER_EFFECTS = [
  'power',
  'level',
  'colour',
  'cover',
  'climate',
  'scene',
  'helper',
  'message',
  'mode',
  'media',
  'security',
  'service',
  'unknown',
] as const;
export const LedgerEffectKind = z.enum(LEDGER_EFFECTS);
export type LedgerEffectKind = z.infer<typeof LedgerEffectKind>;

/**
 * How Home would do it now: by itself (`home`), through Home Assistant on Home's behalf (`compatibility`), only by Home
 * Assistant's original (`home_assistant`), or not at all yet (`none`).
 */
export const LedgerVia = z.enum(['home', 'compatibility', 'home_assistant', 'none']);
export type LedgerVia = z.infer<typeof LedgerVia>;

/** The most effect groups one row has: one per kind and way. */
export const LEDGER_ROW_EFFECTS_MAX = 16;

/**
 * One group of what an original does: the kind, how Home would do it, who else writes those targets (nobody, only
 * originals of its group, or others too), how many targets Home matched exactly, only guessed or couldn't match, and
 * for messages how many recipients are people on the Home box and how many aren't (never who).
 */
export const LedgerEffectGroup = z
  .strictObject({
    effect: LedgerEffectKind,
    via: LedgerVia,
    writers: z.enum(['alone', 'group', 'shared']),
    targets: z.strictObject({ exact: Count, inferred: Count, unresolved: Count }),
    recipients: z.strictObject({ people: Count, others: Count }).nullable(),
  })
  .refine((e) => (e.effect === 'message') === (e.recipients !== null), 'recipients only for messages');
export type LedgerEffectGroup = z.infer<typeof LedgerEffectGroup>;

/**
 * Steps that are safe to take next. Each opens a call that already exists, with its own checks, or is done outside the
 * app; none switches a rule, controls a device, hands control over or raises a stage.
 *
 * - `bring_in_again`: recover a missing or conflicting definition and Bring in again (`import.preview`).
 * - `review_guess`: check Bring in's guesses (`import.review`). `bind_channel`: match an input or a target to a Home
 *   value (`compare.mapping`). `add_device`: add a device Home found (`discovery`).
 * - `review_suggestion`: decide the AI move's suggestion (`move.ai.proposals`). `build_routine`: build it on the Home
 *   box with templates and helpers (`rules.workshop`). `check_rule`: compare Home's rule with what happened
 *   (`rules.check`).
 * - The owner's, here: `review_change` (`changes.accept`) and `choose_essential` (`essential.set`).
 * - `record_trial`: observe its pinned trials independently, with the box's evidence tools, outside the app.
 * - `keep_in_home_assistant`: nothing to do now; it stays with Home Assistant.
 */
export const LEDGER_NEXT = {
  bring_in_again: { call: 'import.preview', need: 'admin' },
  review_guess: { call: 'import.review', need: 'admin' },
  bind_channel: { call: 'compare.mapping', need: 'admin' },
  add_device: { call: 'discovery', need: 'admin' },
  review_suggestion: { call: 'move.ai.proposals', need: 'admin' },
  build_routine: { call: 'rules.workshop', need: 'admin' },
  check_rule: { call: 'rules.check', need: 'admin' },
  review_change: { call: 'migration.ledger', need: 'owner' },
  choose_essential: { call: 'migration.ledger', need: 'owner' },
  record_trial: { call: null, need: null },
  keep_in_home_assistant: { call: null, need: null },
} as const satisfies Record<string, { call: string | null; need: Exclude<HomeRole, 'member'> | null }>;
export const LEDGER_NEXT_ACTIONS = Object.keys(LEDGER_NEXT) as (keyof typeof LEDGER_NEXT)[];
export const LedgerNextAction = z.enum(
  LEDGER_NEXT_ACTIONS as [keyof typeof LEDGER_NEXT, ...(keyof typeof LEDGER_NEXT)[]],
);
export type LedgerNextAction = z.infer<typeof LedgerNextAction>;
export const LEDGER_ROW_NEXT_MAX = 3;

/** Which next steps this person may start in the app: their role allows it and it isn't done outside the app. */
export function ledgerNextFor(
  next: readonly LedgerNextAction[],
  role: HomeRole,
): { action: LedgerNextAction; call: string }[] {
  return next.flatMap((action) => {
    const { call, need } = LEDGER_NEXT[action];
    if (call === null || need === null) return [];
    return role === 'owner' || (role === 'admin' && need === 'admin') ? [{ action, call }] : [];
  });
}

/** The pinned trials of its current source: how many matched, differed or weren't observed (yet or in time). */
export const LedgerTrials = z
  .strictObject({ pinned: Count, matched: Count, differed: Count, unobserved: Count })
  .refine((t) => t.matched + t.differed + t.unobserved === t.pinned, 'every pinned trial once');
export type LedgerTrials = z.infer<typeof LedgerTrials>;

const STAGE_RANK: Record<LedgerStage, number> = {
  identified: 0,
  drafted: 1,
  accepted: 2,
  verified: 3,
  independent: 4,
};

/**
 * Whether a row's stage stands on what the row itself says. Verified needs every pinned trial of the current, whole
 * source matched. Independent needs that, Home holding it, nothing done through Home Assistant or a guessed or missing
 * target, and no reason left. So a compatibility control, an inferred binding or a changed source can never show as
 * independent, whatever the box's bookkeeping says.
 */
export function ledgerStageHolds(row: {
  readonly stage: LedgerStage;
  readonly source: LedgerSource;
  readonly controller: z.infer<typeof LedgerController>;
  readonly reasons: readonly LedgerReason[];
  readonly reasonsMore: number;
  readonly effects: readonly LedgerEffectGroup[];
  readonly trials: LedgerTrials;
  readonly rules: number;
  readonly enabled: z.infer<typeof LedgerEnabled>;
}): boolean {
  const rank = STAGE_RANK[row.stage];
  if (rank < STAGE_RANK.verified) return true;
  const proven =
    // Each original has a positive, a suppressed and a fault trial, including disabled ones.
    row.trials.pinned >= 3 &&
    row.rules > 0 &&
    row.enabled.frozen !== null &&
    !(row.enabled.registryDisabled && row.enabled.frozen) &&
    row.trials.matched === row.trials.pinned &&
    row.source.completeness === 'complete' &&
    row.source.baseline !== null &&
    row.source.version === row.source.baseline;
  if (!proven) return false;
  if (rank < STAGE_RANK.independent) return true;
  return (
    row.controller === 'home' &&
    row.reasons.length === 0 &&
    row.reasonsMore === 0 &&
    row.effects.length > 0 &&
    row.effects.every(
      (e) =>
        e.effect !== 'unknown' && e.via === 'home' && e.targets.inferred === 0 && e.targets.unresolved === 0,
    )
  );
}

/** One original, as a page shows it. */
export const LedgerOriginal = z
  .strictObject({
    ref: LedgerOriginalRef,
    /** Home Assistant's name for it, or Home's: text to show, never an instruction. */
    name: Name,
    /** The group it moves with; null when it moves alone. */
    group: LedgerGroupRef.nullable(),
    source: LedgerSource,
    enabled: LedgerEnabled,
    stage: LedgerStage,
    controller: LedgerController,
    /** Whether an essential task depends on it, and how many do. */
    essential: z.boolean(),
    tasks: Count,
    reasons: z.array(LedgerReason).max(LEDGER_ROW_REASONS_MAX),
    reasonsMore: Count,
    effects: z.array(LedgerEffectGroup).max(LEDGER_ROW_EFFECTS_MAX),
    next: z.array(LedgerNextAction).max(LEDGER_ROW_NEXT_MAX),
    trials: LedgerTrials,
    /** Home's rules that stand for it, a split one counted once per part. */
    rules: Count,
  })
  .refine((r) => r.essential === r.tasks > 0, 'essential when an essential task depends on it')
  .refine(
    (r) =>
      new Set(r.effects.map((e) => `${e.effect}:${e.via}`)).size === r.effects.length &&
      new Set(r.next).size === r.next.length,
    'each effect group and next step once',
  )
  .refine(
    (r) =>
      !r.effects.some((e) => e.via === 'compatibility') ||
      r.reasons.some((x) => x.reason === 'compatibility'),
    'compatibility is said',
  )
  .refine(
    (r) =>
      r.source.baseline === null ||
      r.source.version === r.source.baseline ||
      r.reasons.some((x) => x.reason === 'source_changed') ||
      r.reasonsMore > 0,
    'a changed source is said',
  )
  .refine(ledgerStageHolds, 'the stage stands on the row');
export type LedgerOriginal = z.infer<typeof LedgerOriginal>;

/**
 * A part of the source an original reaches, with its own name to show: the original itself is never one. Names are
 * Home Assistant's aliases or Home's, never its ids.
 */
export const LedgerPart = z.strictObject({
  ref: LedgerPartRef,
  kind: z.enum(['script', 'scene', 'helper', 'template', 'group', 'blueprint', 'package']),
  name: Name.nullable(),
  /** Changed since the baseline: added, edited, or gone from the source. */
  changed: z.enum(['added', 'edited', 'removed']).nullable(),
});
export type LedgerPart = z.infer<typeof LedgerPart>;

/**
 * A Home value proposed for one of its effect groups or inputs: Home's own value id, whether Home matched it exactly
 * or only guessed (a guess never allows a write), whether its reading is fresh, and whether Home may write it.
 */
export const LedgerBinding = z.strictObject({
  effect: LedgerEffectKind.nullable(),
  value: ValueId,
  match: z.enum(['exact', 'inferred']),
  fresh: z.boolean(),
  writable: z.boolean(),
});
export type LedgerBinding = z.infer<typeof LedgerBinding>;

export const LEDGER_DETAIL_PARTS_MAX = 32;
export const LEDGER_DETAIL_BINDINGS_MAX = 48;
export const LEDGER_DETAIL_RULES_MAX = 16;
export const LEDGER_DETAIL_TASKS_MAX = 16;

/* Tasks and groups ----------------------------------------------------------------------------------------------- */

/** What a task is: a switch, a dashboard, a scene, a routine, a protection, access, an alert, or something else. */
export const LEDGER_TASK_KINDS = [
  'switch',
  'dashboard',
  'scene',
  'routine',
  'protection',
  'access',
  'alert',
  'other',
] as const;
export const LedgerTaskKind = z.enum(LEDGER_TASK_KINDS);

/**
 * A task's last result on the current baseline: not tested, passed, failed, or its proof went stale because something
 * it depends on changed.
 */
export const LedgerTaskResult = z.enum(['untested', 'passed', 'failed', 'stale']);

export const LEDGER_TASK_ORIGINALS_MAX = 16;

/** Where a task came from: Bring in found it in the inventory, or the owner added it (`task.add`). */
export const LedgerTaskFrom = z.enum(['import', 'owner']);

export const LedgerTask = z
  .strictObject({
    ref: LedgerTaskRef,
    name: Name,
    kind: LedgerTaskKind,
    from: LedgerTaskFrom,
    /** The owner's choice. */
    essential: z.boolean(),
    /** The originals it depends on; the rest are counted. */
    originals: z.array(LedgerOriginalRef).max(LEDGER_TASK_ORIGINALS_MAX),
    originalsMore: Count,
    result: LedgerTaskResult,
    /** When its result was recorded; null while untested. */
    at: Timestamp.nullable(),
    /** When the owner last chose, and their name then; null when nobody chose yet. */
    chosen: z.strictObject({ by: Name, at: Timestamp }).nullable(),
  })
  .refine((t) => t.from === 'import' || t.chosen !== null, 'the owner chose a task they added');
export type LedgerTask = z.infer<typeof LedgerTask>;

/**
 * Whether a task is as `task.add` makes it: the owner's, essential, untested and with no result time. Adding a task
 * never records that it passed.
 */
export function ledgerTaskAddedHolds(task: LedgerTask): boolean {
  return (
    task.from === 'owner' &&
    task.essential &&
    task.result === 'untested' &&
    task.at === null &&
    task.chosen !== null
  );
}

export const LedgerStageCounts = z.strictObject({
  identified: Count,
  drafted: Count,
  accepted: Count,
  verified: Count,
  independent: Count,
});
export type LedgerStageCounts = z.infer<typeof LedgerStageCounts>;
const stagesTotal = (s: LedgerStageCounts) =>
  s.identified + s.drafted + s.accepted + s.verified + s.independent;

/**
 * Originals that move together: Home's name for the group, its originals by stage, those essential, and the targets
 * more than one of them writes.
 */
export const LedgerGroup = z
  .strictObject({
    ref: LedgerGroupRef,
    name: Name,
    originals: Count,
    stages: LedgerStageCounts,
    essential: Count,
    sharedTargets: Count,
    controller: z.enum(['home_assistant', 'home', 'mixed']),
  })
  .refine((g) => stagesTotal(g.stages) === g.originals && g.essential <= g.originals, 'counts add up');
export type LedgerGroup = z.infer<typeof LedgerGroup>;

/* The summary ---------------------------------------------------------------------------------------------------- */

/** Every original of a baseline by stage, and those disabled, changed, not whole, using compatibility or essential. */
export const LedgerCounts = z
  .strictObject({
    total: Count,
    stages: LedgerStageCounts,
    disabled: Count,
    changed: Count,
    incomplete: Count,
    compatibility: Count,
    essential: Count,
  })
  .refine(
    (c) =>
      stagesTotal(c.stages) === c.total &&
      Math.max(c.changed, c.incomplete) <= c.total - c.stages.independent - c.stages.verified &&
      c.compatibility <= c.total - c.stages.independent &&
      [c.disabled, c.changed, c.incomplete, c.compatibility, c.essential].every((n) => n <= c.total),
    'counts add up',
  );
export type LedgerCounts = z.infer<typeof LedgerCounts>;

/** The essential tasks of a baseline by result. */
export const LedgerEssentials = z
  .strictObject({ total: Count, passed: Count, failed: Count, untested: Count, stale: Count })
  .refine((e) => e.passed + e.failed + e.untested + e.stale === e.total, 'counts add up');
export type LedgerEssentials = z.infer<typeof LedgerEssentials>;

/** The share of originals a home needs independent: 95 %, rounded up. */
export function ledgerIndependentNeeded(total: number): number {
  return Math.ceil((total * 95) / 100);
}

/**
 * Whether a baseline meets the target: at least 95 % of its originals independent and every essential task passed,
 * with at least one essential task chosen. A single failed, untested or stale essential task blocks it.
 */
export function ledgerTargetMet(originals: LedgerCounts, essentials: LedgerEssentials): boolean {
  return (
    originals.total > 0 &&
    originals.stages.independent >= ledgerIndependentNeeded(originals.total) &&
    essentials.total > 0 &&
    essentials.passed === essentials.total
  );
}

const Baseline = z.strictObject({ version: LedgerRevision, frozen: Timestamp });

/** A baseline's score: what it counts and whether it meets the target (`ledgerTargetMet`). */
export const LedgerScore = z
  .strictObject({
    baseline: Baseline,
    originals: LedgerCounts,
    essentials: LedgerEssentials,
    needed: Count,
    met: z.boolean(),
  })
  .refine(
    (s) =>
      s.needed === ledgerIndependentNeeded(s.originals.total) &&
      s.met === ledgerTargetMet(s.originals, s.essentials),
    'the score is worked out, not claimed',
  );
export type LedgerScore = z.infer<typeof LedgerScore>;

export const LedgerSummary = z
  .strictObject({
    revision: LedgerRevision,
    /** When the Home box worked this out. */
    checked: Timestamp,
    /** The Home Assistant release the inventory was read from, and when; null before Bring in. */
    homeAssistant: z.strictObject({ release: HaRelease.nullable(), read: Timestamp }).nullable(),
    /** The current baseline's score; null while no inventory is frozen, so there is no percentage yet. */
    score: LedgerScore.nullable(),
    /** The score of the baseline before it, kept when the baseline changed; null when there was none. */
    earlier: LedgerScore.nullable(),
    /** What the ledger holds now, frozen or not: every original, and the tasks the owner chose as essential. */
    originals: LedgerCounts,
    essentials: LedgerEssentials,
    groups: Count,
    /** Originals changed since the baseline and waiting for the owner. */
    changes: Count,
  })
  .refine(
    (s) => s.earlier === null || (s.score !== null && s.earlier.baseline.version < s.score.baseline.version),
    'an earlier score comes before the current one',
  )
  .refine((s) => s.changes <= s.originals.total, 'counts add up');
export type LedgerSummary = z.infer<typeof LedgerSummary>;

/* The call ------------------------------------------------------------------------------------------------------- */

/** The most rows one page holds; fewer when more wouldn't fit one message. */
export const MIGRATION_LEDGER_PAGE_MAX = 40;
/** The fewest rows a page holds while more are left, whatever their names. */
export const MIGRATION_LEDGER_PAGE_MIN = 12;
/** The most choices one owner's change carries. */
export const MIGRATION_LEDGER_CHOICES_MAX = 32;
/** The most tasks the owner adds to one ledger; one more is refused (`full`) and adds nothing. */
export const LEDGER_OWNER_TASKS_MAX = 100;

const unique = <T>(all: readonly T[]) => new Set(all).size === all.length;

const Limit = z.int().min(1).max(MIGRATION_LEDGER_PAGE_MAX).default(MIGRATION_LEDGER_PAGE_MAX);

export const MigrationLedgerInput = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('summary') }),
  /** Essential first, then from the least advanced stage, then by name. Filters narrow it, never widen it. */
  z.strictObject({
    action: z.literal('originals'),
    stage: LedgerStage.optional(),
    group: LedgerGroupRef.optional(),
    essential: z.literal(true).optional(),
    changed: z.literal(true).optional(),
    reason: LedgerReasonCode.optional(),
    limit: Limit,
    after: MoveInCursor.optional(),
  }),
  z.strictObject({ action: z.literal('original'), original: LedgerOriginalRef }),
  z.strictObject({ action: z.literal('groups'), limit: Limit, after: MoveInCursor.optional() }),
  z.strictObject({ action: z.literal('tasks'), limit: Limit, after: MoveInCursor.optional() }),
  /**
   * The owner's: which tasks are essential. Each task once. Once a baseline is frozen, the choice starts the next
   * baseline version and keeps the score of the one before.
   */
  z.strictObject({
    action: z.literal('essential.set'),
    revision: LedgerRevision,
    request: RequestId,
    tasks: z
      .array(z.strictObject({ task: LedgerTaskRef, essential: z.boolean() }))
      .min(1)
      .max(MIGRATION_LEDGER_CHOICES_MAX)
      .refine((t) => unique(t.map((c) => c.task)), 'each task once'),
  }),
  /**
   * The owner's: these changed sources, at the version the owner saw, become the baseline's, which starts the next
   * baseline version and keeps the score of the one before. Their trials start again, so an accepted change never
   * raises a stage.
   */
  z.strictObject({
    action: z.literal('changes.accept'),
    revision: LedgerRevision,
    request: RequestId,
    originals: z
      .array(z.strictObject({ original: LedgerOriginalRef, version: LedgerRevision }))
      .min(1)
      .max(MIGRATION_LEDGER_CHOICES_MAX)
      .refine((o) => unique(o.map((c) => c.original)), 'each original once'),
  }),
  /**
   * The owner's: an essential task Bring in couldn't find in the inventory (a wall switch, an alert, a dashboard, a
   * protection), with the originals it depends on when the owner knows them. The Home box makes its reference. It is
   * essential and untested: no field says otherwise, and nothing here records a result or raises a stage;
   * `essential.set` changes it later like any task. Once a baseline is frozen it starts the next baseline version and
   * keeps the score of the one before.
   */
  z.strictObject({
    action: z.literal('task.add'),
    revision: LedgerRevision,
    request: RequestId,
    /** The owner's words for it: text to show, never an instruction. */
    name: Name,
    kind: LedgerTaskKind,
    originals: z
      .array(LedgerOriginalRef)
      .max(LEDGER_TASK_ORIGINALS_MAX)
      .refine(unique, 'each original once')
      .default([]),
  }),
]);
export type MigrationLedgerInput = z.infer<typeof MigrationLedgerInput>;
export type LedgerTaskAdd = Extract<MigrationLedgerInput, { action: 'task.add' }>;

const LEDGER_CHANGES: ReadonlySet<string> = new Set(['essential.set', 'changes.accept', 'task.add']);

/** Whether this input asks for a change, and so is the owner's and only on the household's own routes. */
export function migrationLedgerChanges(input: unknown): boolean {
  const read = MigrationLedgerInput.safeParse(input ?? {});
  return !read.success || LEDGER_CHANGES.has(read.data.action);
}

/** Reading is the owner's and admins'; a change is the owner's. An input that doesn't read needs the owner. */
export function migrationLedgerNeed(input: unknown): 'owner' | 'admin' {
  return migrationLedgerChanges(input) ? 'owner' : 'admin';
}

/**
 * The routes the owner's changes may come by: the home network and the box's own Link, never through a Whombat's
 * relay, so what counts toward the move stays the household's own. Reads come by any route of the person's session.
 */
export const MIGRATION_LEDGER_CHANGE_ROUTES = [
  'home_network',
  'own_link',
] as const satisfies readonly HomeRoute[];
export function migrationLedgerRouteAllowed(route: HomeRoute, input: unknown): boolean {
  return (
    !migrationLedgerChanges(input) || (MIGRATION_LEDGER_CHANGE_ROUTES as readonly HomeRoute[]).includes(route)
  );
}

/**
 * Why the ledger didn't answer or change: the ledger changed since the revision a change named, or since a page's
 * cursor was made (`stale`); a reference this Home box doesn't know, as one from another home (`unknown_ref`); a source
 * that changed again since the version named (`version_changed`); a source that hasn't changed (`not_changed`); a
 * change on a route it may not come by (`route`); a request id that already made a different change
 * (`request_reused`); the owner added as many tasks as a ledger holds (`full`, `LEDGER_OWNER_TASKS_MAX`). Nothing was
 * changed; `revision` is the ledger's now, and the app reads again before the owner chooses again.
 */
export const LEDGER_REFUSALS = [
  'stale',
  'unknown_ref',
  'version_changed',
  'not_changed',
  'route',
  'request_reused',
  'full',
] as const;
export const LedgerRefusal = z.enum(LEDGER_REFUSALS);
export type LedgerRefusal = z.infer<typeof LedgerRefusal>;

const sameSet = <T>(a: readonly T[], b: readonly T[]) => {
  const all = new Set(a);
  return all.size === new Set(b).size && b.every((x) => all.has(x));
};

/**
 * What the Home box does with the owner's `task.add`, checked in this order, so a lost answer is safe to ask again:
 *
 * 1. A request id that already made a change: the same task at the same revision is answered as the first time
 *    (`again`), though that first change moved the ledger on; anything else is `request_reused`.
 * 2. A ledger changed since the revision named: `stale`.
 * 3. An original the ledger doesn't hold, as one from another home: `unknown_ref`.
 * 4. The owner added `LEDGER_OWNER_TASKS_MAX` tasks already: `full`.
 *
 * Only `add` changes anything. A refusal records nothing, so its request id stays free.
 */
export function ledgerTaskAddCheck(
  input: LedgerTaskAdd,
  ledger: {
    readonly revision: number;
    /** The change this request id made before; null when it made none. */
    readonly earlier: MigrationLedgerInput | null;
    readonly holds: (original: LedgerOriginalRef) => boolean;
    /** The tasks the owner added to this ledger so far, essential now or not. */
    readonly added: number;
  },
):
  | { readonly do: 'add' }
  | { readonly do: 'again' }
  | { readonly do: 'refuse'; readonly why: LedgerRefusal } {
  const { earlier } = ledger;
  if (earlier !== null) {
    const same =
      earlier.action === 'task.add' &&
      earlier.revision === input.revision &&
      earlier.name === input.name &&
      earlier.kind === input.kind &&
      sameSet(earlier.originals, input.originals);
    return same ? { do: 'again' } : { do: 'refuse', why: 'request_reused' };
  }
  if (input.revision !== ledger.revision) return { do: 'refuse', why: 'stale' };
  if (!input.originals.every((o) => ledger.holds(o))) return { do: 'refuse', why: 'unknown_ref' };
  if (ledger.added >= LEDGER_OWNER_TASKS_MAX) return { do: 'refuse', why: 'full' };
  return { do: 'add' };
}

export const MigrationLedgerOutput = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('summary'), summary: LedgerSummary }),
  z
    .strictObject({
      status: z.literal('originals'),
      revision: LedgerRevision,
      rows: z.array(LedgerOriginal).max(MIGRATION_LEDGER_PAGE_MAX),
      next: MoveInCursor.nullable(),
    })
    .refine((p) => unique(p.rows.map((r) => r.ref)), 'each original once')
    .refine(fitsHomePage),
  z
    .strictObject({
      status: z.literal('original'),
      revision: LedgerRevision,
      original: LedgerOriginal,
      parts: z.array(LedgerPart).max(LEDGER_DETAIL_PARTS_MAX),
      partsMore: Count,
      bindings: z.array(LedgerBinding).max(LEDGER_DETAIL_BINDINGS_MAX),
      bindingsMore: Count,
      rules: z.array(RuleId).max(LEDGER_DETAIL_RULES_MAX),
      tasks: z.array(LedgerTaskRef).max(LEDGER_DETAIL_TASKS_MAX),
    })
    .refine(
      (d) =>
        d.original.reasons.every(
          (r) => r.at === null || d.parts.some((p) => p.ref === r.at) || d.partsMore > 0,
        ),
      'every reason’s part is named',
    )
    .refine(
      (d) => d.bindings.every((b) => b.match === 'exact' || !b.writable),
      'a guess never allows a write',
    )
    .refine(
      (d) => d.original.stage !== 'independent' || d.bindings.every((b) => b.match === 'exact'),
      'independent originals have no guessed bindings',
    )
    .refine((d) => d.tasks.length <= d.original.tasks, 'its essential tasks')
    .refine(fitsHomePage),
  z
    .strictObject({
      status: z.literal('groups'),
      revision: LedgerRevision,
      groups: z.array(LedgerGroup).max(MIGRATION_LEDGER_PAGE_MAX),
      next: MoveInCursor.nullable(),
    })
    .refine(fitsHomePage),
  z
    .strictObject({
      status: z.literal('tasks'),
      revision: LedgerRevision,
      tasks: z.array(LedgerTask).max(MIGRATION_LEDGER_PAGE_MAX),
      next: MoveInCursor.nullable(),
    })
    .refine(fitsHomePage),
  /**
   * The owner's change was made (or, `again`, already was by this request), and the ledger now. After `task.add`,
   * `task` is the task it added, as it added it.
   */
  z
    .strictObject({
      status: z.literal('saved'),
      request: RequestId,
      again: z.boolean(),
      task: LedgerTask.optional(),
      summary: LedgerSummary,
    })
    .refine(
      (s) => s.task === undefined || ledgerTaskAddedHolds(s.task),
      'an added task is essential and untested',
    ),
  z.strictObject({ status: z.literal('refused'), why: LedgerRefusal, revision: LedgerRevision }),
]);
export type MigrationLedgerOutput = z.infer<typeof MigrationLedgerOutput>;

/* For the apps --------------------------------------------------------------------------------------------------- */

/** How long a summary counts as current for offering the owner's choices. */
export const MIGRATION_LEDGER_FRESH_SECONDS = 120;

/**
 * What an app shows from a summary it holds. Below 2.24 the ledger doesn't exist (`older`: show `migration.status`
 * as before). An answer that doesn't read, comes from the future or reaches a member shows nothing (`unavailable`).
 * Otherwise the ledger, read only while the app is offline or the summary is older than
 * `MIGRATION_LEDGER_FRESH_SECONDS`; the owner's choices only for the owner, on a route they may come by, connected and
 * current. A choice is never sent again by itself: after `stale` the app reads the ledger and the owner chooses again.
 */
export function migrationLedgerView(
  minor: number,
  data: unknown,
  now: number,
  asker: { readonly role: HomeRole; readonly route: HomeRoute; readonly connected: boolean },
):
  | { readonly view: 'older' }
  | { readonly view: 'unavailable' }
  | {
      readonly view: 'ledger';
      readonly summary: LedgerSummary;
      readonly current: boolean;
      readonly choose: boolean;
    } {
  if (!Number.isSafeInteger(minor) || minor < HOME_MIGRATION_LEDGER_MINOR) return { view: 'older' };
  const read = MigrationLedgerOutput.safeParse(data);
  if (!read.success || !Number.isFinite(now) || asker.role === 'member') return { view: 'unavailable' };
  const summary = read.data.status === 'summary' || read.data.status === 'saved' ? read.data.summary : null;
  if (summary === null) return { view: 'unavailable' };
  const checked = Date.parse(summary.checked);
  if (checked > now) return { view: 'unavailable' };
  const current = asker.connected && now - checked <= MIGRATION_LEDGER_FRESH_SECONDS * 1000;
  const choose =
    current &&
    asker.role === 'owner' &&
    (MIGRATION_LEDGER_CHANGE_ROUTES as readonly HomeRoute[]).includes(asker.route);
  return { view: 'ledger', summary, current, choose };
}
