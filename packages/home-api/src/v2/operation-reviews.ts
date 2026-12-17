/**
 * Home API 2.28: operation reviews (`rules.operations`). Before a person switches a rule on or saves a scene, they see
 * what it would send, in order; and what Bring in found that Home has no exact operation for.
 *
 * - **Ordered effects.** A review lists every effect of a rule, a scene or a draft of either, in the order they run:
 *   each device write with its operation, each scene the rule runs expanded in place to all of its steps (those a run
 *   leaves out too), each wait, and each branch that does nothing as a quiet effect, so filling it later is another
 *   review. Choices, parallel branches, scripts waited for or started, repeats and untils keep their place (`when`).
 *   Nothing is dropped: a step Home can't send as written stays in the list with its problem. A list Home had to cut
 *   short says so (`complete: false`) and is never accepted.
 * - **Acceptance.** `digest` is what a save or switch compares. A person who saw a review names its digest
 *   (`reviewed`) when they switch the rule on or save; when what it does changed since (its steps, the equipment or the
 *   operation catalogue), nothing changes and the answer says so. A save or switch that stores an operation grant
 *   answers it (`accepted`): the review it accepted and the grant, one digest per operation.
 * - **Typed refusals.** When an effect can't run as written, the save or switch answers the error older apps know
 *   (`invalid_input` with the effect's place, `not_controllable` for a destination another route writes, `expired` for
 *   a changed review) with `operation` beside it: the problem, the place, the operation, the option and its range.
 * - **Partial scenes.** A scene Bring in made only in part, or one a run would not send whole, is never part of a rule
 *   that may be switched on. A review names it with its steps and those left out; Bring in's preview and commit count
 *   them.
 * - **Import gaps.** Bring in's preview and commit count the calls Home has no exact operation for. The list is a page
 *   of this call: each call by the ledger's own reference, the step's place, its family, domain, service and option,
 *   never Home Assistant's ids, files, templates or values.
 *
 * Owners and admins, who save and switch rules, read reviews and gaps in their own session by any route, as they save
 * and switch. A linked Whombat's screen or assistant never asks. No answer carries a value an operation would set, a
 * message, an address or Home Assistant's own ids.
 */
import { z } from 'zod';
import { ImportOperationCounts } from '../calls.js';
import { Count, DeviceId, RuleId, SceneId, StateWord, Timestamp, ValueId } from '../common.js';
import type { HomeApiVersion } from '../version.js';
import type { HomeError } from './errors.js';
import { LedgerOriginalRef, LedgerPartRef } from './migration-ledger.js';
import { RuleDetail, RuleDraftId, RuleRow, RuleSaveInput, RuleSwitchInput, SceneRow } from './rules.js';
import { fitsHomePage } from './targets.js';

/** The minor of major 2 that brought operation reviews. */
export const HOME_OPERATION_REVIEWS_MINOR = 28;

/** The most effects one review lists: 64 steps, each a scene's header and up to 64 of its steps. */
export const OPERATION_EFFECTS_MAX = 64 * 65;
/** The deepest nesting one review follows; past it the review is incomplete. */
export const OPERATION_DEPTH_MAX = 8;
/** Effects on one page, at most and when the asker names no limit. */
export const OPERATION_PAGE_MAX = 64;
export const OPERATION_PAGE_DEFAULT = 32;
/** The partial scenes one review names; it counts the rest. */
export const OPERATION_PARTIAL_SCENES_MAX = 64;
/** The most operations one grant holds. */
export const OPERATION_GRANT_MAX = 64;
/** A reviewed group switch names every other rule that will switch with the one asked for. */
export const OPERATION_PEERS_MAX = 255;
/** The longest place of an effect among a rule's saved steps. */
export const OPERATION_PATH_MAX = 256;
/** The longest wait an effect says, in seconds: a week. */
export const OPERATION_WAIT_MAX = 604_800;
/** The most steps a scene's effect names by place (one more than a run sends stands for the rest). */
export const OPERATION_SCENE_STEP_MAX = 63;
/** The most gaps Bring in keeps, and gaps on one page. */
export const IMPORT_GAPS_MAX = 2_000;
export const IMPORT_GAPS_PAGE_MAX = 100;
export const IMPORT_GAPS_PAGE_DEFAULT = 50;

/* Words ---------------------------------------------------------------------------------------------------------- */

/** What a person reviewed, as the Home box hashes it: 32 lowercase hex digits. */
export const OperationDigest = z.string().regex(/^[0-9a-f]{32}$/);
export type OperationDigest = z.infer<typeof OperationDigest>;
/** The operation catalogue's version. */
export const OperationCatalogue = z.int().min(1).max(1_000_000);
/**
 * An operation of the Home box's catalogue (`brightness`, `setpoint`) or of an operation family. A word a saved step
 * names that the catalogue doesn't have is never repeated: the effect says null and `unknown_operation`.
 */
export const OperationWord = z.string().regex(/^[a-z][a-z0-9_]{0,63}$/);
export type OperationWord = z.infer<typeof OperationWord>;
/** An option of an operation, by name (`percent`, `kelvin`). Its value never crosses. */
export const OperationOption = z.string().regex(/^[a-z][a-z0-9_]{0,63}$/);
/** The unit of an operation's range, as the catalogue writes it (`%`, `°C`, `K`, `W`, `A`, `°`). */
export const OperationUnit = z.string().regex(/^[^\p{Cc}\p{Z}]{1,8}$/u);

/**
 * Where an effect is among the saved steps: `actions[2].branches[0].actions[1]`, a scene's step as `….scene[3]`, a
 * scene's own steps from `scene`. Only these words and numbers: no text of a step.
 */
export const OPERATION_PATH_RE =
  /^(?:actions|scene)(?:\[\d{1,4}\])?(?:\.(?:actions|branches|otherwise|scene)(?:\[\d{1,4}\])?)*$/;
export const OperationPath = z.string().max(OPERATION_PATH_MAX).regex(OPERATION_PATH_RE);
const SCENE_STEP_PATH_RE = /(?:^|\.)scene\[\d{1,4}\]$/;

/**
 * What an effect depends on, outermost first: a branch of a choice (`branch`, with its index) or its otherwise, a
 * parallel branch, a script the rule waits for or only starts, a repeat or an until, each at its step's place.
 */
export const OPERATION_GUARDS = [
  'branch',
  'otherwise',
  'parallel',
  'waited_script',
  'started_script',
  'repeat',
  'until',
] as const;
export const OperationGuard = z
  .strictObject({
    at: OperationPath,
    guard: z.enum(OPERATION_GUARDS),
    index: z.int().min(0).max(63).nullable(),
  })
  .refine(
    (g) => (g.index !== null) === (g.guard === 'branch' || g.guard === 'parallel'),
    'an index for a branch only',
  );
export type OperationGuard = z.infer<typeof OperationGuard>;

/** The allowed values of an option, as the catalogue has them: a number range, a choice, or a word the device reports. */
export const OperationRange = z.discriminatedUnion('kind', [
  z
    .strictObject({
      kind: z.literal('number'),
      min: z.number(),
      max: z.number(),
      /** A value must be a whole multiple of this, counted from 0. */
      step: z.number().positive().optional(),
      unit: OperationUnit,
    })
    .refine((r) => r.min < r.max, 'min below max')
    .refine((r) => r.step === undefined || r.step <= r.max - r.min, 'a step fits the range'),
  z.strictObject({ kind: z.literal('choice'), values: z.array(StateWord).min(1).max(32) }),
  z.strictObject({ kind: z.literal('word') }),
]);
export type OperationRange = z.infer<typeof OperationRange>;

/**
 * Why a step can't run as written, at preview, acceptance and every send (the Home box's own checks, the same at each):
 * Home has no such operation (`unknown_operation`); an option is missing, one the operation doesn't have would be
 * dropped, of the wrong type or out of range; Home has no such device; the operation doesn't apply to it
 * (`wrong_target`); a scene Bring in made may never send it (`not_for_scenes`); the destination isn't Home's to write
 * now (`unapproved_destination`: another writer, a changed or unavailable binding, a connector set to Off or Ask me);
 * the approval it relies on is out of date (`stale_grant`); a scene has more steps than one run sends
 * (`too_many_steps`); a scene a rule may not run whole (`partial_scene`). From 2.32: the light or its driver doesn't
 * take an option the step asks for (`unsupported_option`: a fade to a light that reported none or hasn't said yet, a
 * floor to a maker that carries none), or two options can't go together (`conflicting_options`); each with its
 * option (a light's are `transition_ms` and `min_level`). Below 2.32 both are heard as `unknown_option`.
 */
export const OPERATION_STEP_PROBLEMS = [
  'unknown_operation',
  'missing_option',
  'unknown_option',
  'wrong_type',
  'out_of_range',
  'unknown_device',
  'wrong_target',
  'not_for_scenes',
  'unapproved_destination',
  'stale_grant',
  'too_many_steps',
  'partial_scene',
  'unsupported_option',
  'conflicting_options',
] as const;
/** The problems 2.32 brought, which an asker below it hears as `unknown_option`. */
export const OPERATION_PROBLEMS_2_32 = ['unsupported_option', 'conflicting_options'] as const;
/**
 * A refusal's problem: a step's, a list Home had to cut short (`incomplete`), or a review that changed since the one
 * the asker named (`review_changed`).
 */
export const OPERATION_PROBLEMS = [...OPERATION_STEP_PROBLEMS, 'incomplete', 'review_changed'] as const;
export const OperationProblem = z.enum(OPERATION_PROBLEMS);
export type OperationProblem = z.infer<typeof OperationProblem>;

const OPTION_PROBLEMS: ReadonlySet<string> = new Set([
  'missing_option',
  'unknown_option',
  'wrong_type',
  'out_of_range',
  ...OPERATION_PROBLEMS_2_32,
]);
/**
 * The only problems a save or switch may let pass: an approval it gives anew (`stale_grant`), and a channel of a native
 * KNX or Shelly device the owner hasn't set up yet, which the gate refuses at every send until they do.
 */
const MAY_PASS: ReadonlySet<string> = new Set(['stale_grant', 'unapproved_destination']);

const optionFits = (p: { problem: string; option: string | null; range: OperationRange | null }): boolean =>
  (p.option === null || OPTION_PROBLEMS.has(p.problem)) && (p.range === null || p.problem === 'out_of_range');

/** A step's problem as a review shows it. `blocks`: a save or switch refuses it. */
export const OperationIssue = z
  .strictObject({
    problem: z.enum(OPERATION_STEP_PROBLEMS),
    option: OperationOption.nullable(),
    range: OperationRange.nullable(),
    blocks: z.boolean(),
  })
  .refine(optionFits, 'an option only for an option, a range only out of range')
  .refine(
    (i) => i.blocks || MAY_PASS.has(i.problem),
    'only an approval or a channel still to set up may pass',
  );
export type OperationIssue = z.infer<typeof OperationIssue>;

/** What an operation is, as the catalogue has it: the permission it needs, whether it may be sent again, what confirms it. */
export const OperationTerms = z.strictObject({
  privilege: z.enum(['everyday', 'climate', 'energy', 'protected', 'account', 'private_media']),
  /** `same_value` sets an absolute value, so sending it again converges; `never` may move further. */
  retry: z.enum(['same_value', 'never']),
  feedback: z.enum(['reading', 'movement', 'none', 'delivery', 'acceptance']),
  unit: OperationUnit.nullable(),
});
export type OperationTerms = z.infer<typeof OperationTerms>;

/* Effects -------------------------------------------------------------------------------------------------------- */

const effectBase = {
  /** Its place in the whole list, from 0. */
  order: z
    .int()
    .min(0)
    .max(OPERATION_EFFECTS_MAX - 1),
  path: OperationPath,
  when: z.array(OperationGuard).max(OPERATION_DEPTH_MAX),
  issue: OperationIssue.nullable(),
};

/**
 * One effect, in the order a run takes it:
 * - `write`: a device step, the rule's own or a scene's (`inScene`, with the step's place in that scene): its
 *   operation and terms, the device and the value the command gate would write now. Never what it would set.
 * - `scene`: a scene the rule runs, before its steps; a problem here is the whole scene's.
 * - `quiet`: a branch, otherwise, repeat or sequence that does nothing.
 * - `wait`: a delay (`time`) or a wait for something to hold (`condition`), with its longest time in seconds.
 * - `other`: a step that isn't an equipment operation (a flag, helper, mode, message or program), by its kind; its own
 *   checks apply.
 */
export const OperationEffect = z.discriminatedUnion('kind', [
  z
    .strictObject({
      ...effectBase,
      kind: z.literal('write'),
      operation: OperationWord.nullable(),
      terms: OperationTerms.nullable(),
      device: DeviceId.nullable(),
      value: ValueId.nullable(),
      inScene: z
        .strictObject({ scene: SceneId, step: z.int().min(0).max(OPERATION_SCENE_STEP_MAX) })
        .nullable(),
    })
    .refine((e) => (e.operation === null) === (e.terms === null), 'terms with a known operation')
    .refine(
      (e) => (e.operation === null) === (e.issue?.problem === 'unknown_operation'),
      'an operation Home has none of is said as null, with its problem',
    )
    .refine((e) => e.device !== null || e.issue !== null, 'a step without a device has a problem')
    .refine(
      (e) => (e.inScene !== null) === SCENE_STEP_PATH_RE.test(e.path),
      'a scene’s step sits in its scene',
    ),
  z
    .strictObject({ ...effectBase, kind: z.literal('scene'), scene: SceneId.nullable() })
    .refine(
      (e) => e.issue === null || e.issue.problem === 'partial_scene' || e.issue.problem === 'too_many_steps',
      'a scene’s own problem is the whole scene’s',
    )
    .refine((e) => e.scene !== null || e.issue?.problem === 'partial_scene', 'a scene Home has none of'),
  z
    .strictObject({ ...effectBase, kind: z.literal('quiet') })
    .refine((e) => e.issue === null, 'nothing to refuse'),
  z
    .strictObject({
      ...effectBase,
      kind: z.literal('wait'),
      for: z.enum(['time', 'condition']),
      seconds: z.number().min(0).max(OPERATION_WAIT_MAX),
    })
    .refine((e) => e.issue === null, 'nothing to refuse'),
  z
    .strictObject({ ...effectBase, kind: z.literal('other'), action: OperationWord.nullable() })
    .refine(
      (e) => e.action !== null || e.issue?.problem === 'unknown_operation',
      'a step that can’t be read has its problem',
    ),
]);
export type OperationEffect = z.infer<typeof OperationEffect>;

/**
 * A scene a rule may not run whole: Bring in made only part of it (`bring_in`), saved steps can't be read
 * (`unreadable`), it sets nothing (`empty`), Home has no such scene (`gone`), some of its steps can't run as written
 * (`steps`), or it has more steps than one run sends (`too_many_steps`). `steps` is how many it saved, `leftOut` how
 * many of those a rule's run would leave out or refuse.
 */
export const OPERATION_PARTIAL_WHY = [
  'bring_in',
  'unreadable',
  'empty',
  'gone',
  'steps',
  'too_many_steps',
] as const;
export const OperationPartialScene = z
  .strictObject({
    scene: SceneId.nullable(),
    why: z.enum(OPERATION_PARTIAL_WHY),
    steps: Count,
    leftOut: Count,
  })
  .refine((s) => s.leftOut <= s.steps, 'at most every step')
  .refine((s) => s.scene !== null || s.why === 'gone', 'a scene Home knows by its id')
  .refine((s) => !(s.why === 'empty' || s.why === 'gone') || s.steps === 0, 'nothing saved')
  // A rule's run sends nothing of a scene Bring in made only in part.
  .refine((s) => s.why !== 'bring_in' || s.leftOut === s.steps, 'a rule’s run sends none of it')
  .refine(
    (s) => !(s.why === 'steps' || s.why === 'too_many_steps' || s.why === 'unreadable') || s.leftOut > 0,
    'some steps left out',
  );
export type OperationPartialScene = z.infer<typeof OperationPartialScene>;

/* Grants --------------------------------------------------------------------------------------------------------- */

const grantOperations = z
  .array(z.strictObject({ operation: OperationWord, digest: OperationDigest }))
  .max(OPERATION_GRANT_MAX)
  .refine(
    (ops) => ops.every((o, i) => i === 0 || (ops[i - 1] as { operation: string }).operation < o.operation),
    'each once, in order',
  );
const grantFields = {
  /** The catalogue version it was given under. The digests decide. */
  catalogue: OperationCatalogue,
  /** The Home box's digest of `operations` (`operationGrantCanonical`). */
  digest: OperationDigest,
  /** Each operation it covers, with its catalogue entry's digest when it was given. */
  operations: grantOperations,
};

/**
 * An operation grant: what a rule or scene may send, each operation on the catalogue's terms when it was given. A
 * change to an operation's terms stops just that operation until a person approves the rule or scene again.
 */
export const OperationGrant = z.strictObject(grantFields);
export type OperationGrant = z.infer<typeof OperationGrant>;

/**
 * The grant a rule or scene holds now: given by a save or switch after a review (`reviewed`), pinned by the first
 * sends of a rule from before reviews (`pinned`), or one the Home box can't read (`unreadable`), which refuses every
 * send until a person approves again. `changed`: the operations whose terms changed since, which it refuses to send.
 */
export const HeldOperationGrant = z
  .discriminatedUnion('state', [
    z.strictObject({
      state: z.literal('reviewed'),
      ...grantFields,
      changed: z.array(OperationWord).max(OPERATION_GRANT_MAX),
    }),
    z.strictObject({
      state: z.literal('pinned'),
      ...grantFields,
      changed: z.array(OperationWord).max(OPERATION_GRANT_MAX),
    }),
    z.strictObject({ state: z.literal('unreadable') }),
  ])
  .refine(
    (g) => g.state === 'unreadable' || g.changed.every((c) => g.operations.some((o) => o.operation === c)),
    'only operations it holds changed',
  );
export type HeldOperationGrant = z.infer<typeof HeldOperationGrant>;

/**
 * What the Home box hashes for a grant's `digest` (SHA-256, the first 32 hex digits): its operations in order with
 * each entry's digest. The catalogue's version is left out, so a new catalogue that left these entries as they were
 * keeps the grant's digest.
 */
export function operationGrantCanonical(
  operations: readonly { operation: string; digest: string }[],
): string {
  const pairs = operations
    .map((o) => [o.operation, o.digest] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return JSON.stringify(pairs);
}

/* Reviews -------------------------------------------------------------------------------------------------------- */

/** What a review is of: a saved rule, a saved scene, or a draft of either waiting for `rules.save` or `scenes.save`. */
export const OperationReviewOf = z.discriminatedUnion('of', [
  z.strictObject({ of: z.literal('rule'), rule: RuleId }),
  z.strictObject({ of: z.literal('scene'), scene: SceneId }),
  z.strictObject({ of: z.literal('draft'), draft: RuleDraftId }),
]);
export type OperationReviewOf = z.infer<typeof OperationReviewOf>;

/** The next page of one review: its digest and the order to go on from. */
export const OperationPage = z.strictObject({
  digest: OperationDigest,
  from: z
    .int()
    .min(1)
    .max(OPERATION_EFFECTS_MAX - 1),
});
export type OperationPage = z.infer<typeof OperationPage>;

const EffectCount = z.int().min(0).max(OPERATION_EFFECTS_MAX);
export const OperationCounts = z
  .strictObject({
    effects: EffectCount,
    writes: EffectCount,
    scenes: EffectCount,
    quiet: EffectCount,
    waits: EffectCount,
    other: EffectCount,
    /** Effects with a problem, and those a save or switch refuses. */
    issues: EffectCount,
    blocking: EffectCount,
  })
  .refine((c) => c.writes + c.scenes + c.quiet + c.waits + c.other === c.effects, 'every effect once')
  .refine((c) => c.blocking <= c.issues && c.issues <= c.effects, 'blocking ⊆ issues ⊆ effects');
export type OperationCounts = z.infer<typeof OperationCounts>;

/**
 * One page of a review. `digest` is the acceptance's own digest of the whole list (every effect's place, branch,
 * operation terms, destination as the hardware sees it, and problem) under catalogue `catalogue`: the one a save or
 * switch compares with `reviewed`. `accepts` says whether a save or switch would accept it now, and `grant` what it
 * would grant; `held` is the grant the rule or scene holds now (null: none yet, or a draft).
 */
export const OperationReview = z
  .strictObject({
    of: OperationReviewOf,
    /** Review each of these saved rules before switching the group on. */
    together: z.array(RuleId).min(1).max(OPERATION_PEERS_MAX).optional(),
    at: Timestamp,
    catalogue: OperationCatalogue,
    digest: OperationDigest,
    complete: z.boolean(),
    accepts: z.boolean(),
    counts: OperationCounts,
    partialScenes: z.array(OperationPartialScene).max(OPERATION_PARTIAL_SCENES_MAX),
    partialScenesMore: Count,
    held: HeldOperationGrant.nullable(),
    grant: OperationGrant.nullable(),
    /** The order of this page's first effect. */
    from: z.int().min(0).max(OPERATION_EFFECTS_MAX),
    effects: z.array(OperationEffect).max(OPERATION_PAGE_MAX),
    next: OperationPage.nullable(),
  })
  .refine(
    (r) =>
      !r.accepts ||
      (r.complete && r.counts.blocking === 0 && r.partialScenes.length === 0 && r.partialScenesMore === 0),
    'only a whole list without a blocking problem or partial scene is accepted',
  )
  .refine(
    (r) =>
      !r.together ||
      (r.of.of === 'rule' &&
        !r.together.includes(r.of.rule) &&
        new Set(r.together).size === r.together.length),
    'other rules of this group, each once',
  )
  .refine((r) => r.accepts === (r.grant !== null), 'a grant exactly when it accepts')
  .refine((r) => r.grant === null || r.grant.catalogue === r.catalogue, 'granted under this catalogue')
  .refine((r) => r.of.of !== 'draft' || r.held === null, 'a draft holds no grant')
  .refine((r) => r.effects.every((e, i) => e.order === r.from + i), 'in order, from `from`')
  .refine(
    (r) =>
      r.from + r.effects.length <= r.counts.effects &&
      (r.effects.length > 0 || r.counts.effects === 0 || r.from === r.counts.effects),
    'within the list',
  )
  .refine(
    (r) =>
      r.next === null
        ? r.from + r.effects.length === r.counts.effects
        : r.effects.length > 0 && r.next.digest === r.digest && r.next.from === r.from + r.effects.length,
    'the next page goes on from this one',
  )
  .refine(
    (r) =>
      r.effects.filter((e) => e.issue?.blocks).length <= r.counts.blocking &&
      r.effects.filter((e) => e.issue !== null).length <= r.counts.issues,
    'counted',
  )
  .refine(fitsHomePage);
export type OperationReview = z.infer<typeof OperationReview>;

/* Bring in's gaps ------------------------------------------------------------------------------------------------ */

/** Why Bring in found no exact Home operation for a call (the Bring in catalogue's codes). */
export const IMPORT_GAP_CODES = [
  'unknown_service',
  'templated_service',
  'unknown_option',
  'not_exact_option',
  'missing_option',
  'wrong_type',
  'out_of_range',
  'not_exact_target',
  'not_exact_step',
] as const;
export const ImportGapCode = z.enum(IMPORT_GAP_CODES);
/** The kind of service a call is, as Bring in sorts them. */
export const IMPORT_GAP_FAMILIES = [
  'device',
  'scene',
  'knx',
  'message',
  'helper',
  'script',
  'media',
  'camera',
  'access',
  'equipment',
  'other',
] as const;
export const ImportGapFamily = z.enum(IMPORT_GAP_FAMILIES);
/**
 * The families whose services are Home Assistant's own words (`turn_on`, `set_temperature`). In the others a service
 * may be named after the household's own definition (a message's recipient, a shell command, a script), so only its
 * domain crosses.
 */
export const IMPORT_GAP_NAMED_FAMILIES = [
  'device',
  'scene',
  'knx',
  'media',
  'camera',
  'access',
  'equipment',
] as const satisfies readonly (typeof IMPORT_GAP_FAMILIES)[number][];
const NAMED_FAMILIES: ReadonlySet<string> = new Set(IMPORT_GAP_NAMED_FAMILIES);
const GAP_OPTION_CODES: ReadonlySet<string> = new Set(IMPORT_GAP_CODES.slice(2));

/** A domain or service word of Home Assistant (`light`, `turn_on`). */
const HaWord = z.string().regex(/^[a-z][a-z0-9_]{0,63}$/);
/**
 * Where a call is in an automation's or script's steps: `actions[2].then[0]`, `sequence[1].choose[0].sequence[3]`.
 * Only Home Assistant's step words and numbers: no text of a step.
 */
export const IMPORT_STEP_PATH_RE =
  /^(?:actions|action|sequence)(?:\[\d{1,5}\])+(?:\.(?:then|else|default|sequence|choose|repeat|parallel)(?:\[\d{1,5}\])*)*$/;
export const ImportStepPath = z.string().max(255).regex(IMPORT_STEP_PATH_RE);

/**
 * One call Bring in found Home has no exact operation for, kept with the commit that brought the home in. An
 * automation's is known by its ledger row (`original`), a script's by the ledger's part (`part`); null when the ledger
 * holds none. A templated service says no domain; a service named after the household's own definition only its domain.
 */
export const ImportOperationGap = z
  .strictObject({
    source: z.enum(['automation', 'script']),
    original: LedgerOriginalRef.nullable(),
    part: LedgerPartRef.nullable(),
    at: ImportStepPath,
    family: ImportGapFamily,
    domain: HaWord.nullable(),
    service: HaWord.nullable(),
    code: ImportGapCode,
    option: OperationOption.nullable(),
  })
  .refine((g) => (g.source === 'automation' ? g.part === null : g.original === null), 'its own kind of row')
  .refine(
    (g) => (g.domain === null) === (g.code === 'templated_service'),
    'a domain unless a template names it',
  )
  .refine(
    (g) => g.service === null || (g.domain !== null && NAMED_FAMILIES.has(g.family)),
    'a service only where Home Assistant names it',
  )
  .refine((g) => g.option === null || GAP_OPTION_CODES.has(g.code), 'an option only where one is the reason');
export type ImportOperationGap = z.infer<typeof ImportOperationGap>;

/** The next page of Bring in's gaps: the record it reads and where to go on. */
export const ImportGapsPage = z.strictObject({
  at: Timestamp,
  from: z
    .int()
    .min(1)
    .max(IMPORT_GAPS_MAX - 1),
});

/**
 * A page of the gaps the last Bring in kept: when (`at`), with which version of its service catalogue, how many in
 * all, by reason and by family, and the calls it couldn't look at (`skipped`, past its bounds).
 */
export const ImportOperationGaps = z
  .strictObject({
    catalogue: z.int().min(0).max(1_000_000),
    at: Timestamp,
    total: z.int().min(0).max(IMPORT_GAPS_MAX),
    skipped: Count,
    codes: z.array(z.strictObject({ code: ImportGapCode, count: Count.min(1) })).max(IMPORT_GAP_CODES.length),
    families: z
      .array(z.strictObject({ family: ImportGapFamily, count: Count.min(1) }))
      .max(IMPORT_GAP_FAMILIES.length),
    from: z.int().min(0).max(IMPORT_GAPS_MAX),
    gaps: z.array(ImportOperationGap).max(IMPORT_GAPS_PAGE_MAX),
    next: ImportGapsPage.nullable(),
  })
  .refine((g) => g.codes.reduce((n, c) => n + c.count, 0) === g.total, 'every gap by reason')
  .refine((g) => g.families.reduce((n, f) => n + f.count, 0) === g.total, 'every gap by family')
  .refine((g) => new Set(g.codes.map((c) => c.code)).size === g.codes.length, 'each reason once')
  .refine((g) => new Set(g.families.map((f) => f.family)).size === g.families.length, 'each family once')
  .refine(
    (g) =>
      g.next === null
        ? g.from + g.gaps.length === g.total
        : g.gaps.length > 0 &&
          g.next.at === g.at &&
          g.next.from === g.from + g.gaps.length &&
          g.next.from < g.total,
    'the next page goes on from this one',
  )
  .refine(fitsHomePage);
export type ImportOperationGaps = z.infer<typeof ImportOperationGaps>;

/** What Bring in counts of operations, in its preview and its commit (`ImportOperationCounts`). */
export { ImportOperationCounts };

/** Bring in's commit: what it added, and from 2.28 the operations it counted. */
export const ImportCommitted = z.object({
  added: Count,
  rooms: Count,
  operations: ImportOperationCounts.optional(),
});
export type ImportCommitted = z.infer<typeof ImportCommitted>;

/* The call ------------------------------------------------------------------------------------------------------- */

export const RulesOperationsInput = z.discriminatedUnion('view', [
  z.strictObject({
    view: z.literal('review'),
    of: OperationReviewOf,
    /** Absent for the first page. */
    page: OperationPage.optional(),
    limit: z.int().min(1).max(OPERATION_PAGE_MAX).optional(),
  }),
  z.strictObject({
    view: z.literal('gaps'),
    page: ImportGapsPage.optional(),
    limit: z.int().min(1).max(IMPORT_GAPS_PAGE_MAX).optional(),
  }),
]);
export type RulesOperationsInput = z.infer<typeof RulesOperationsInput>;

/**
 * Why the call didn't answer: the rule, scene or draft is gone or not this Home box's, a draft ran out (`not_found`);
 * the review or Bring in's record changed since the page named (`changed`, with the review's digest now, so the app
 * starts again). Nothing changes either way.
 */
export const OperationsRefused = z
  .strictObject({
    status: z.literal('refused'),
    why: z.enum(['not_found', 'changed']),
    digest: OperationDigest.nullable(),
  })
  .refine((r) => r.why === 'changed' || r.digest === null, 'a digest only for a changed review');

export const RulesOperationsOutput = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('review'), review: OperationReview }),
  /** Null when no Bring in kept a list. */
  z.strictObject({ status: z.literal('gaps'), gaps: ImportOperationGaps.nullable() }),
  OperationsRefused,
]);
export type RulesOperationsOutput = z.infer<typeof RulesOperationsOutput>;

/* Saves and switches --------------------------------------------------------------------------------------------- */

/**
 * `rules.save` and `scenes.save` from 2.28: the draft and, when the person saw a review of it, its digest. A save that
 * switches a rule on or keeps it on, or a scene, is refused when what it does changed since (`review_changed`).
 */
export const RuleSaveReviewedInput = RuleSaveInput.extend({ reviewed: OperationDigest.optional() });
export type RuleSaveReviewedInput = z.infer<typeof RuleSaveReviewedInput>;
/** `rules.switch` from 2.28: switching on names the review the person saw, when they saw one. */
export const RuleSwitchReviewedInput = RuleSwitchInput.extend({
  reviewed: OperationDigest.optional(),
  together: z
    .array(z.strictObject({ rule: RuleId, reviewed: OperationDigest }))
    .min(1)
    .max(OPERATION_PEERS_MAX)
    .optional(),
}).refine(
  (r) =>
    !r.together ||
    (r.on &&
      r.reviewed !== undefined &&
      !r.together.some((p) => p.rule === r.rule) &&
      new Set(r.together.map((p) => p.rule)).size === r.together.length),
  'a review for every other rule switched on, each once',
);
export type RuleSwitchReviewedInput = z.infer<typeof RuleSwitchReviewedInput>;

/**
 * The grant a save or switch stored: the review it accepted (`review`), whether the asker named it (`named`; false when
 * the Home box checked the effects now without one) and the grant. For a rule in a group, the rule asked for; each of
 * the others passed its own acceptance and holds its own grant.
 */
export const OperationAcceptance = z.strictObject({
  review: OperationDigest,
  named: z.boolean(),
  grant: OperationGrant,
});
export type OperationAcceptance = z.infer<typeof OperationAcceptance>;

/** `rules.save`'s answer: the rule, and from 2.28 the grant when the save kept it on. */
export const RuleSaveOutput = RuleDetail.extend({ accepted: OperationAcceptance.optional() });
/** `rules.switch`'s answer: the rule, and from 2.28 the grant when it was switched on. */
export const RuleSwitchOutput = RuleRow.extend({ accepted: OperationAcceptance.optional() });
/** `scenes.save`'s answer: the scene, and from 2.28 the grant its save stored. */
export const SceneSaveOutput = SceneRow.extend({ accepted: OperationAcceptance.optional() });

/* Refusals ------------------------------------------------------------------------------------------------------- */

/**
 * Why a save or switch refused, beside the error older apps know: the problem, the effect's place (null for the whole
 * list: `incomplete`, `review_changed`), the operation, the option and its range, the scene it comes from, and the
 * review's digest now. Never the value it would have set.
 */
export const OperationRefusal = z
  .strictObject({
    problem: OperationProblem,
    at: OperationPath.nullable(),
    operation: OperationWord.nullable(),
    option: OperationOption.nullable(),
    range: OperationRange.nullable(),
    scene: SceneId.nullable(),
    review: OperationDigest,
  })
  .refine(
    (r) => (r.at === null) === (r.problem === 'incomplete' || r.problem === 'review_changed'),
    'a place for a step’s problem',
  )
  .refine(optionFits, 'an option only for an option, a range only out of range')
  .refine(
    (r) => r.problem !== 'unknown_operation' || r.operation === null,
    'an unknown operation is never repeated',
  );
export type OperationRefusal = z.infer<typeof OperationRefusal>;

/**
 * A refusal as the save or switch answers it: a changed review or approval as `expired`, a destination another route
 * writes as `not_controllable` (when it has a value), anything else as `invalid_input` at the effect's place; each
 * with `operation`. Below 2.28 `errorForMinor` leaves `operation` out, which is what those apps always heard.
 */
export function operationError(
  refusal: OperationRefusal,
  value: ValueId | null,
): Extract<HomeError, { code: 'invalid_input' | 'not_controllable' | 'expired' }> {
  if (refusal.problem === 'review_changed' || refusal.problem === 'stale_grant')
    return { code: 'expired', operation: refusal };
  if (refusal.problem === 'unapproved_destination' && value !== null)
    return { code: 'not_controllable', value, why: 'read_only', operation: refusal };
  return { code: 'invalid_input', paths: [(refusal.at ?? 'actions').slice(0, 120)], operation: refusal };
}

/** Whether an app may name a review (`reviewed`) to this Home box: one below 2.28 refuses the field. */
export function homeBoxTakesReviews(homeBox: HomeApiVersion): boolean {
  return homeBox.major === 2 && homeBox.minor >= HOME_OPERATION_REVIEWS_MINOR;
}
