/**
 * Home API 2.32: lighting routines (`rules.lighting`), for owners and admins, who make and switch rules.
 *
 * A lighting routine is an ordinary rule the Home box reads as one: an occupancy light (movement turns lights on; they
 * go off once the room stayed quiet for a while, and new movement restarts the quiet) or a wall-button scene, with its
 * guards (low light, season, time, sun, a state) and its manual override. The same reading serves a routine made in the
 * workshop, brought in from Home Assistant or copied to another room, so the three compare and repair alike. Nothing
 * here runs a routine or sends anything: the rule engine does, with the semantics it already has.
 *
 * - `options`: what each light value takes now, as its driver reported it: a fade (in which steps, up to how long), a
 *   floor, its own lowest and highest level. A light whose driver hasn't said yet takes no fade until it does.
 * - `routine`: one rule read as a lighting routine and checked against the home now: each value it reads or sets is
 *   there, of its kind, recent and measured, its scenes are whole and its lights take its options. A problem the
 *   household fixes by choosing other equipment lists the values in the routine's room that would pass now
 *   (`candidates`); one only new behaviour fixes names the work package that owns it (`route`). A rule that isn't a
 *   lighting routine answers why, by fixed codes and the part they are in (`not_lighting`), never by guessing.
 * - `compare`: what differs between two routines, field by field, after renaming the first one's values (a room copy's
 *   mapping), so the same routine made here and brought in compares equal.
 * - `repair`: a draft that changes the rule to read or set other values, one value for one. Each replacement must be a
 *   value the Home box would offer for that place now, checked again at the repair, and never one the routine already
 *   uses, so a repair never makes a rule reach more than it did. The draft is reviewed (`rules.operations`) and saved
 *   (`rules.save` with `reviewed`) like any change: an accepted action always comes with the review the person named.
 *   The answer reads the repaired routine, checks it again and says what differs from the one now.
 * - `imports`: what Bring in did with each of Home Assistant's occupancy lights: made one rule (`joined`), left it with
 *   Home Assistant routed to the work package that owns what Home can't keep exactly (`routed`), or left it for another
 *   reason (`stays`); by fixed codes and the migration ledger's own references.
 *
 * Owners and admins ask it in their own session, by any route, as they save and switch rules; never a linked
 * Whombat's screen or assistant. Answers carry value ids, names, scene ids and the ledger's references: never Home
 * Assistant's ids, a reading of presence, a value a step would set or free text.
 */
import { z } from 'zod';
import { Cursor } from '../calls.js';
import {
  Count,
  DeviceId,
  deviceOfValue,
  Name,
  RoomId,
  RuleId,
  SceneId,
  StateWord,
  Timestamp,
  ValueId,
} from '../common.js';
import type { HomeCallSpec } from './calls.js';
import {
  HOME_LIGHTING_MINOR,
  LIGHT_OPTION_WORDS,
  LIGHT_TRANSITION_MAX_MS,
  LightMinLevel,
  LightTransitionMs,
  RuleMonths,
} from './light-steps.js';
import { LedgerOriginalRef } from './migration-ledger.js';
import { OperationDigest } from './operation-reviews.js';
import { RuleDraft } from './rules.js';
import { ReviewedHold, TemplatePart } from './rules-workshop.js';
import { fitsHomePage } from './targets.js';

/** The most values a routine starts on, and the most writes one part of it makes in one go. */
export const LIGHTING_INPUTS_MAX = 8;
export const LIGHTING_STEPS_MAX = 16;
export const LIGHTING_GUARDS_MAX = 16;
/** The most problems one reading lists (the rest are counted), and the candidates one problem offers. */
export const LIGHTING_PROBLEMS_MAX = 64;
export const LIGHTING_CANDIDATES_MAX = 16;
export const LIGHTING_GAPS_MAX = 16;
/** The most values one repair replaces, and one comparison renames. */
export const LIGHTING_REPLACE_MAX = 16;
export const LIGHTING_MAPPING_MAX = 64;
export const LIGHT_OPTIONS_PAGE_MAX = 64;
export const LIGHTING_IMPORTS_PAGE_MAX = 50;
/** The longest quiet a routine waits for: a day. */
export const LIGHTING_QUIET_MAX_SECONDS = 86_400;

/** A reading of a routine as the Home box hashes it: 32 lowercase hex digits. A repair names the one it saw. */
export const LightingDigest = OperationDigest;

/**
 * The work package that owns a semantic a routine needs and the rule engine lacks: helper state and pending timers
 * (`R2`), run modes (`R3`), control flow, waits with timeouts and paced bursts (`R4`), reviewed operations and whole
 * scenes (`R5`), groups (`B2`), wired (`D1`) and wireless (`D2`) controls.
 */
export const LIGHTING_ROUTES = ['R2', 'R3', 'R4', 'R5', 'B2', 'D1', 'D2'] as const;
export const LightingRoute = z.enum(LIGHTING_ROUTES);
export type LightingRoute = z.infer<typeof LightingRoute>;

/**
 * Why a rule isn't a lighting routine, or why Bring in didn't make one, by fixed codes:
 * - the rule: it can't be read (`unreadable`); it starts on something other than movement or one button's presses
 *   (`start_kind`, `not_one_button`); movement must last a while first (`held_movement`); nothing turns the lights off
 *   (`no_off`); steps follow the quiet watch (`steps_after_quiet`); the lights go off on something other than quiet
 *   (`off_not_quiet`); each input has its own quiet (`quiet_per_input`) or the quiet is watched on other inputs
 *   (`quiet_other_inputs`); a wait, choice, parallel or repeat inside (`flow_step`); a sequence, script or stop inside
 *   (`script_step`); it also keeps helper state (`helper_state`); a step that isn't a light's or a scene
 *   (`not_lighting_step`); no light goes on, off, or other lights go off than went on (`no_light_on`, `no_light_off`,
 *   `other_lights_off`); a button that also waits (`button_waits`) or sets nothing (`no_button_step`); or more writes
 *   in one go than a routine sends at once, each scene counted by its steps, which needs admission or reviewed pacing
 *   first (`burst`);
 * - Bring in only: a run mode other than restart (`run_mode`), a condition step before the lights (`condition_step`),
 *   a wait with a timeout (`wait_timeout`), a quiet longer than a day (`quiet_too_long`), a quiet watch that needs
 *   conditions of its own (`quiet_conditions`), movement or quiet that isn't one Home value each (`not_one_value`),
 *   several automations sharing one id (`shared_id`), or a start or stop that didn't come in whole (`partial`).
 */
export const LIGHTING_GAP_CODES = [
  'unreadable',
  'start_kind',
  'not_one_button',
  'held_movement',
  'no_off',
  'steps_after_quiet',
  'off_not_quiet',
  'quiet_per_input',
  'quiet_other_inputs',
  'flow_step',
  'script_step',
  'helper_state',
  'not_lighting_step',
  'no_light_on',
  'no_light_off',
  'other_lights_off',
  'button_waits',
  'no_button_step',
  'burst',
  'run_mode',
  'condition_step',
  'wait_timeout',
  'quiet_too_long',
  'quiet_conditions',
  'not_one_value',
  'shared_id',
  'partial',
] as const;
export const LightingGapCode = z.enum(LIGHTING_GAP_CODES);
export type LightingGapCode = z.infer<typeof LightingGapCode>;

/** Where a gap is: a part of the rule's body and its place there (null: the part as a whole), or the rule itself. */
export const LightingGap = z
  .strictObject({
    code: LightingGapCode,
    route: LightingRoute,
    part: z.union([TemplatePart, z.literal('rule')]),
    index: z
      .int()
      .min(0)
      .max(LIGHTING_STEPS_MAX - 1)
      .nullable(),
  })
  .refine((g) => g.part !== 'rule' || g.index === null, 'the rule itself has no place');
export type LightingGap = z.infer<typeof LightingGap>;

/* What each light takes ------------------------------------------------------------------------------------------- */

/** A light option's word, as a review names it. */
export const LightOptionWord = z.enum([LIGHT_OPTION_WORDS.transitionMs, LIGHT_OPTION_WORDS.minLevel]);
export type LightOptionWord = z.infer<typeof LightOptionWord>;

const LampLevel = z.number().min(0).max(100);

/**
 * One light value and the options it takes now: what it sets (`switch`, `level`, `colour_temperature`, `colour`);
 * whether it fades (`yes`, `no`, or `unknown` while its driver hasn't said), in whole steps of `stepMs` up to
 * `maxTransitionMs` (null: up to an hour); for a level, its own lowest non-zero and highest level as the driver reported
 * them (null: not reported) and whether a routine may keep a floor on it (`floor`).
 */
export const LightOptionsRow = z
  .strictObject({
    value: ValueId,
    device: DeviceId,
    name: Name,
    room: RoomId.nullable(),
    sets: z.enum(['switch', 'level', 'colour_temperature', 'colour']),
    transition: z.enum(['yes', 'no', 'unknown']),
    stepMs: z.int().min(1).max(60_000).nullable(),
    maxTransitionMs: z.int().min(1).max(LIGHT_TRANSITION_MAX_MS).nullable(),
    minLevel: LampLevel.nullable(),
    maxLevel: LampLevel.nullable(),
    floor: z.boolean(),
  })
  .refine((r) => deviceOfValue(r.value) === r.device, 'the device’s own value')
  .refine((r) => (r.transition === 'yes') === (r.stepMs !== null), 'steps for a light that fades')
  .refine(
    (r) => r.maxTransitionMs === null || (r.stepMs !== null && r.maxTransitionMs % r.stepMs === 0),
    'a longest fade in whole steps',
  )
  .refine(
    (r) => r.sets === 'level' || (r.minLevel === null && r.maxLevel === null && !r.floor),
    'levels and a floor for a level',
  )
  .refine((r) => r.minLevel === null || r.maxLevel === null || r.minLevel <= r.maxLevel, 'lowest ≤ highest');
export type LightOptionsRow = z.infer<typeof LightOptionsRow>;

/* A routine as the Home box reads it ------------------------------------------------------------------------------ */

const unique = <T>(all: readonly T[]) => new Set(all).size === all.length;
const sortedUnique = (all: readonly string[]) => all.every((v, i) => i === 0 || (all[i - 1] as string) < v);
const Values = z.array(ValueId).min(1).max(LIGHTING_INPUTS_MAX).refine(sortedUnique, 'each once, in order');

/**
 * A guard as a lighting reviewer reads it: a light level below or above a number (`level`), a season (the months of a
 * `time` condition), a time of day or week (`clock`), the sun (`sun`), a value's state (`state`), or any other
 * condition the engine evaluates, kept exactly (`other`). The rule's body says each in full.
 */
export const LightingGuard = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('level'),
    value: ValueId,
    test: z.enum(['below', 'at_most', 'above', 'at_least']),
    than: z.number(),
  }),
  z.strictObject({ kind: z.literal('season'), months: RuleMonths }),
  z.strictObject({ kind: z.literal('clock') }),
  z.strictObject({ kind: z.literal('sun') }),
  z.strictObject({ kind: z.literal('state'), value: ValueId }),
  z.strictObject({ kind: z.literal('other') }),
]);
export type LightingGuard = z.infer<typeof LightingGuard>;

/** One write of a routine: a value with the fade and floor it is sent with (null: none), or a scene, in its order. */
export const LightingWrite = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('set'),
    value: ValueId,
    transitionMs: LightTransitionMs.nullable(),
    minLevel: LightMinLevel.nullable(),
  }),
  z.strictObject({ kind: z.literal('scene'), scene: SceneId }),
]);
export type LightingWrite = z.infer<typeof LightingWrite>;
const Writes = z.array(LightingWrite).min(1).max(LIGHTING_STEPS_MAX);

/** The places a routine reads or sets a value: movement or occupancy, a light level, a light, a button, a scene. */
export const LIGHTING_SLOTS = ['occupancy', 'level', 'light', 'button', 'scene'] as const;
/**
 * Why a place doesn't work now: the value, device, helper or scene is gone; it reads something else than the place needs
 * (`not_readable`: a level not in lux, a button that reads on or off); it hasn't reported within its window (`stale`:
 * movement within 25 hours, a light level within 2); a light Home can't measure after setting it (`no_feedback`); one
 * quiet per sensor ends the light while another still sees someone (`split_quiet`, B2); an occupancy group of presence
 * sensors, which a derived helper never reads (`presence_group`, R2); a scene a rule would run only in part
 * (`partial_scene`, R5); a light that doesn't take the fade or floor the routine sends it now (`option`, with which).
 */
export const LIGHTING_PROBLEM_WHY = [
  'gone',
  'not_readable',
  'stale',
  'no_feedback',
  'split_quiet',
  'presence_group',
  'partial_scene',
  'option',
] as const;
const FIXED_ROUTE: Readonly<Record<string, LightingRoute>> = {
  split_quiet: 'B2',
  presence_group: 'R2',
  partial_scene: 'R5',
};

/** A value the Home box offers for a broken place: in the routine's room, passing that place's check now. */
export const LightingCandidate = z.strictObject({ value: ValueId, name: Name });

export const LightingProblem = z
  .strictObject({
    slot: z.enum(LIGHTING_SLOTS),
    /** The value at that place; null for a scene's problem and for quiet split over several sensors. */
    value: ValueId.nullable(),
    scene: SceneId.nullable(),
    why: z.enum(LIGHTING_PROBLEM_WHY),
    /** The work package that owns the fix; null when choosing other equipment fixes it. */
    route: LightingRoute.nullable(),
    option: LightOptionWord.nullable(),
    candidates: z.array(LightingCandidate).max(LIGHTING_CANDIDATES_MAX),
    candidatesMore: Count,
  })
  .refine((p) => (p.slot === 'scene') === (p.scene !== null), 'a scene’s problem names its scene')
  .refine(
    (p) => (p.value === null) === (p.slot === 'scene' || p.why === 'split_quiet'),
    'a value, except for a scene or a split quiet',
  )
  .refine((p) => p.route === (FIXED_ROUTE[p.why] ?? p.route), 'its own work package')
  .refine((p) => p.why !== 'partial_scene' || p.slot === 'scene', 'a partial scene is a scene’s')
  .refine((p) => (p.why === 'option') === (p.option !== null), 'an option for an option’s problem')
  .refine((p) => p.option === null || p.slot === 'light', 'a light’s option')
  .refine(
    (p) =>
      (p.candidates.length === 0 && p.candidatesMore === 0) ||
      (p.route === null && p.value !== null && p.slot !== 'scene'),
    'candidates only where other equipment fixes it',
  )
  .refine(
    (p) => unique(p.candidates.map((c) => c.value)) && p.candidates.every((c) => c.value !== p.value),
    'each candidate once, never the value itself',
  );
export type LightingProblem = z.infer<typeof LightingProblem>;

const routineBase = {
  rule: RuleId,
  name: Name,
  /** Whether the rule is switched on; for a repair, whether it will be once saved. */
  on: z.boolean(),
  /** The room it acts in, where candidates come from; null for the whole home. */
  room: RoomId.nullable(),
  guards: z.array(LightingGuard).max(LIGHTING_GUARDS_MAX),
  /** Its manual override: a person's change to a value it set stands this long. */
  hold: ReviewedHold.nullable(),
  problems: z.array(LightingProblem).max(LIGHTING_PROBLEMS_MAX),
  problemsMore: Count,
  /** What a repair names (`seen`): the routine read and the home checked, as hashed now. */
  digest: LightingDigest,
};

/**
 * A rule read as a lighting routine. An occupancy light starts on `occupancy` (each a sensor's movement or an
 * occupancy group, read present or on), sets `onSteps`, and once every value of `quietOn` read quiet for
 * `quietSeconds`, sets `offSteps`. A button applies `steps` on one of its `presses`.
 */
export const LightingRoutine = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('occupancy'),
    ...routineBase,
    occupancy: Values,
    quietOn: Values,
    quietSeconds: z.int().min(0).max(LIGHTING_QUIET_MAX_SECONDS),
    onSteps: Writes,
    offSteps: Writes,
  }),
  z.strictObject({
    kind: z.literal('button'),
    ...routineBase,
    button: ValueId,
    presses: z.array(StateWord).min(1).max(8).refine(sortedUnique, 'each once, in order'),
    steps: Writes,
  }),
]);
export type LightingRoutine = z.infer<typeof LightingRoutine>;

/** The fields two routines may differ in, as `compare` and `repair` name them. */
export const LIGHTING_FIELDS = [
  'kind',
  'occupancy',
  'quietOn',
  'quietSeconds',
  'onSteps',
  'offSteps',
  'button',
  'presses',
  'steps',
  'guards',
  'hold',
] as const;
export const LightingField = z.enum(LIGHTING_FIELDS);
const Differences = z.array(LightingField).max(LIGHTING_FIELDS.length).refine(unique, 'each once');

/* Bring in's occupancy lights ------------------------------------------------------------------------------------- */

const BRING_IN_ROUTES = ['R3', 'R4'] as const;

/** What Bring in did with one occupancy light of Home Assistant, by the ledger's reference (null: it holds none). */
export const LightingImport = z
  .strictObject({
    original: LedgerOriginalRef.nullable(),
    outcome: z.enum(['joined', 'routed', 'stays']),
    rule: RuleId.nullable(),
    route: z.enum(BRING_IN_ROUTES).nullable(),
    code: LightingGapCode.nullable(),
  })
  .refine(
    (i) =>
      i.outcome === 'joined'
        ? i.rule !== null && i.route === null && i.code === null
        : i.rule === null && i.code !== null && (i.outcome === 'routed') === (i.route !== null),
    'a rule when joined, a reason otherwise and a work package when routed',
  );
export type LightingImport = z.infer<typeof LightingImport>;

/** A page of the occupancy lights the last Bring in read, with how many of each outcome. */
export const LightingImports = z
  .strictObject({
    at: Timestamp,
    total: Count,
    joined: Count,
    routed: Count,
    stays: Count,
    items: z.array(LightingImport).max(LIGHTING_IMPORTS_PAGE_MAX),
    next: Cursor.nullable(),
  })
  .refine((l) => l.joined + l.routed + l.stays === l.total, 'every light once')
  .refine((l) => l.items.length <= l.total && (l.next === null || l.items.length > 0), 'a page of them')
  .refine(fitsHomePage);
export type LightingImports = z.infer<typeof LightingImports>;

/* The call ------------------------------------------------------------------------------------------------------- */

/** One value put for another: a repair's replacement, or a comparison's renaming of the first routine's values. */
export const LightingReplace = z
  .strictObject({ from: ValueId, to: ValueId })
  .refine((r) => r.from !== r.to, 'another value');
export type LightingReplace = z.infer<typeof LightingReplace>;

const eachFromOnce = (all: readonly LightingReplace[]) => unique(all.map((r) => r.from));
/** One for one and no chains: each value replaced once, by a value used once, that isn't replaced itself. */
const oneForOne = (all: readonly LightingReplace[]) =>
  eachFromOnce(all) && unique(all.map((r) => r.to)) && all.every((r) => !all.some((o) => o.from === r.to));

export const RulesLightingInput = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('options'),
    /** Only this device's lights. */
    device: DeviceId.optional(),
    after: Cursor.optional(),
    limit: z.int().min(1).max(LIGHT_OPTIONS_PAGE_MAX).optional(),
  }),
  z.strictObject({ action: z.literal('routine'), rule: RuleId }),
  z
    .strictObject({
      action: z.literal('compare'),
      a: RuleId,
      b: RuleId,
      /** Renames `a`'s values first, as a room copy maps them. */
      mapping: z
        .array(LightingReplace)
        .max(LIGHTING_MAPPING_MAX)
        .refine(eachFromOnce, 'each value once')
        .optional(),
    })
    .refine((c) => c.a !== c.b, 'two rules'),
  z.strictObject({
    action: z.literal('repair'),
    rule: RuleId,
    seen: LightingDigest,
    replace: z.array(LightingReplace).min(1).max(LIGHTING_REPLACE_MAX).refine(oneForOne, 'one for one'),
  }),
  z.strictObject({ action: z.literal('imports'), after: Cursor.optional() }),
]);
export type RulesLightingInput = z.infer<typeof RulesLightingInput>;

/**
 * Why the call didn't answer, changing nothing: the rule is gone or not this Home box's, or a page's cursor is unknown
 * (`not_found`); the rule isn't a lighting routine (`not_lighting`, see `routine`); what the repair saw changed since
 * (`changed`, with the digest now); the rule's body can't say it in full, so a draft would drop part of it
 * (`not_editable`); a value to replace that the routine doesn't use (`not_in_routine`), one it already uses (`in_use`)
 * or one the Home box wouldn't offer for that place now (`not_candidate`), each with the value.
 */
export const LightingRefused = z
  .strictObject({
    status: z.literal('refused'),
    why: z.enum([
      'not_found',
      'not_lighting',
      'changed',
      'not_editable',
      'not_in_routine',
      'in_use',
      'not_candidate',
    ]),
    rule: RuleId.nullable(),
    value: ValueId.nullable(),
    digest: LightingDigest.nullable(),
  })
  .refine((r) => (r.why === 'changed') === (r.digest !== null), 'a digest for a change')
  .refine(
    (r) =>
      (r.why === 'not_in_routine' || r.why === 'in_use' || r.why === 'not_candidate') === (r.value !== null),
    'the value a replacement refused',
  );

export const RulesLightingOutput = z.discriminatedUnion('status', [
  z
    .strictObject({
      status: z.literal('options'),
      lights: z.array(LightOptionsRow).max(LIGHT_OPTIONS_PAGE_MAX),
      next: Cursor.nullable(),
    })
    .refine((o) => unique(o.lights.map((l) => l.value)), 'each value once')
    .refine(fitsHomePage),
  z.strictObject({ status: z.literal('routine'), routine: LightingRoutine }).refine(fitsHomePage),
  z.strictObject({
    status: z.literal('not_lighting'),
    rule: RuleId,
    gaps: z.array(LightingGap).min(1).max(LIGHTING_GAPS_MAX),
    gapsMore: Count,
  }),
  z
    .strictObject({
      status: z.literal('compare'),
      a: RuleId,
      b: RuleId,
      same: z.boolean(),
      differences: Differences,
    })
    .refine((c) => c.same === (c.differences.length === 0), 'the same exactly without differences'),
  z
    .strictObject({
      status: z.literal('repair'),
      rule: RuleId,
      /** A change to the rule: review it (`rules.operations`) and save it naming that review (`rules.save`). */
      draft: RuleDraft,
      replaced: z.array(LightingReplace).min(1).max(LIGHTING_REPLACE_MAX).refine(oneForOne, 'one for one'),
      /** The routine as the draft would make it, checked against the home now. */
      routine: LightingRoutine,
      /** What differs from the routine now; the replaced values are compared as renamed. */
      differences: Differences,
    })
    .refine((r) => r.draft.rule === r.rule && r.routine.rule === r.rule, 'a change to this rule')
    .refine((r) => r.routine.on === (r.draft.willBe === 'on'), 'on as the draft will be')
    .refine(fitsHomePage),
  z.strictObject({ status: z.literal('imports'), imports: LightingImports.nullable() }),
  LightingRefused,
]);
export type RulesLightingOutput = z.infer<typeof RulesLightingOutput>;

/**
 * The call, for `HOME_CALLS`: owners and admins, by any route of their own session, as they save and switch rules. A
 * repair makes a draft, nothing more; no screen or assistant asks it.
 */
export const LIGHTING_CALL_SPECS = {
  'rules.lighting': {
    input: RulesLightingInput,
    output: RulesLightingOutput,
    answeredBy: 'home_box' as HomeCallSpec['answeredBy'],
    need: 'admin' as HomeCallSpec['need'],
    whombatOwner: false,
    screens: false,
    agents: false,
    changes: 'home_records' as HomeCallSpec['changes'],
    since: HOME_LIGHTING_MINOR,
  },
} as const satisfies Record<string, HomeCallSpec>;
