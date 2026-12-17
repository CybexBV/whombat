/**
 * Home API 2.29: counters, numbers without a unit and what Bring in did with imported helpers (`rules.helpers`), one call
 * for the owner and admins with an `action` in and a `status` out, on the home network or the box's own Link, as the
 * routine workshop (2.21).
 *
 * - **More kinds of helper.** Besides the workshop's own (2.21's `HelperSpec`), a counter: a whole number from `min` to
 *   `max` that people and rules step up or down by `step`, reset to `initial`, or set, and that keeps its count across a
 *   restart only when `restore` says so; and a number without a unit (`unit: null`), such as a count of guests or a
 *   level that is no measurement. Each is a value `helper.<word>` as any helper, kept and run by the Home box itself.
 * - **Older calls stay as they were.** 2.21's `rules.workshop` never carries a counter or a number without a unit, to
 *   any app: its pages leave them out (`workshopHelperRow`), saving a helper with such a word there is a `conflict`, and
 *   setting or removing one there `not_found`. Their readings never reach an older call either: where it may say
 *   nothing it says nothing, and an entry that must carry a reading is left out. The Home box keeps these helpers apart
 *   from 2.21's, so a Home box that goes back to an older version keeps its own helpers and ignores these.
 * - **What Bring in did with each imported helper** (`imported`): installed, updated, unchanged, kept with the rules
 *   that use it, an owner's edit kept, kept as a switched-on rule reads it, a word the home already uses, or refused,
 *   with whether the imported rules may use it, why by a fixed code, and what still keeps its rules from taking over.
 *   Never Home Assistant's ids, a text helper's texts, a time zone or the words Bring in wrote down.
 *
 * Everything is answered from the Home box's own store: no internet, AI, Whombat or Home Assistant is needed, and a
 * linked Whombat's assistant or screen never asks it. Helpers of every kind count together towards the workshop's
 * `WORKSHOP_HELPERS_MAX`. Saves answer 2.21's undo ticket (`rules.workshop`'s `undo`). Refusals are 2.21's
 * (`WorkshopRefused`). Below 2.29 the call is unknown.
 */
import { z } from 'zod';
import { Cursor } from '../calls.js';
import { Count, Name, Reading, RuleId, Timestamp, Unit } from '../common.js';
import { ControlValue, controlValueFits, RequestId, type ValueRange, ValueWord } from '../control.js';
import {
  HelperRow,
  HelperSetTo,
  HelperSpec,
  helperReadingKind,
  helperWritableRange,
  RULES_WORKSHOP_ROUTES,
  WORKSHOP_RULE_REFS_MAX,
  WorkshopRefused,
  WorkshopRevision,
  WorkshopSaved,
  workshopRouteAllowed,
} from './rules-workshop.js';
import { fitsHomePage } from './targets.js';
import type { HomeRoute } from './tunnel.js';

/** The minor of major 2 that brings counters, numbers without a unit and imported helpers' outcomes. */
export const HOME_RULES_HELPERS_MINOR = 29;

/** The routes the call may come by: the workshop's. */
export const RULES_HELPERS_ROUTES = RULES_WORKSHOP_ROUTES;
export function rulesHelpersRouteAllowed(route: HomeRoute): boolean {
  return workshopRouteAllowed(route);
}

/** The most a counter counts up or down to, either way. */
export const COUNTER_LIMIT = 1_000_000;
/** The most rows one page of imported helpers holds. */
export const IMPORTED_HELPERS_PAGE_MAX = 50;

const unique = <T>(all: readonly T[]) => new Set(all).size === all.length;
const Whole = z.int().min(-COUNTER_LIMIT).max(COUNTER_LIMIT);

/* Kinds ---------------------------------------------------------------------------------------------------------- */

/** A number's bounds, with its unit or none (`null`): a count of guests, a level that is no measurement. */
export const HelperNumberBounds = z
  .strictObject({ min: z.number(), max: z.number(), step: z.number().positive(), unit: Unit.nullable() })
  .refine((r) => r.min < r.max && r.step <= r.max - r.min, 'min below max, a step fits');

/**
 * A counter: a whole number from `min` to `max`, stepped up or down by `step` and stopping at either end, starting at
 * `initial`. With `restore` it keeps its count across a restart and starts at `initial` only the first time; without,
 * it starts at `initial` at every start.
 */
export const CounterSpec = z
  .strictObject({
    kind: z.literal('counter'),
    min: Whole,
    max: Whole,
    step: z.int().min(1).max(COUNTER_LIMIT),
    initial: Whole,
    restore: z.boolean(),
  })
  .refine((c) => c.min < c.max, 'min below max')
  .refine((c) => c.step <= c.max - c.min, 'a step fits')
  .refine((c) => c.initial >= c.min && c.initial <= c.max, 'initial in range');
export type CounterSpec = z.infer<typeof CounterSpec>;

const [toggle, , choice, text, timer, schedule, derived] = HelperSpec.options;

/** Every helper the Home box keeps from 2.29: the workshop's, a number that may have no unit, and a counter. */
export const RulesHelperSpec = z.discriminatedUnion('kind', [
  toggle,
  z
    .strictObject({ kind: z.literal('number'), range: HelperNumberBounds, initial: z.number().nullable() })
    .refine(
      (h) => h.initial === null || (h.initial >= h.range.min && h.initial <= h.range.max),
      'initial in range',
    ),
  choice,
  text,
  timer,
  schedule,
  derived,
  CounterSpec,
]);
export type RulesHelperSpec = z.infer<typeof RulesHelperSpec>;
export type RulesHelperKind = RulesHelperSpec['kind'];

/** Whether 2.21's workshop carries a helper of this spec: not a counter, nor a number without a unit. */
export function workshopKeepsSpec(spec: RulesHelperSpec): spec is HelperSpec {
  if (spec.kind === 'counter') return false;
  if (spec.kind === 'number') return spec.range.unit !== null;
  return true;
}

/**
 * What a helper reads now: 2.21's readings, a counter's whole number (`count`), or a number without a unit
 * (`amount`).
 */
export const RulesHelperReading = z.discriminatedUnion('kind', [
  ...Reading.options,
  z.strictObject({ kind: z.literal('count'), value: Whole }),
  z.strictObject({ kind: z.literal('amount'), value: z.number() }),
]);
export type RulesHelperReading = z.infer<typeof RulesHelperReading>;

/** What a rule reads of a helper, as a reading's kind. */
export function rulesHelperReadingKind(
  spec: RulesHelperSpec,
): 'on' | 'number' | 'state' | 'open' | 'count' | 'amount' {
  if (spec.kind === 'counter') return 'count';
  if (spec.kind === 'number' && spec.range.unit === null) return 'amount';
  return helperReadingKind(spec as HelperSpec);
}

/** What a rule's `set` step or a person may set a helper to: 2.21's ranges, a count, or an amount without a unit. */
export type RulesHelperRange =
  | ValueRange
  | { readonly kind: 'count'; readonly min: number; readonly max: number }
  | { readonly kind: 'amount'; readonly min: number; readonly max: number; readonly step: number };

/** As 2.21's `helperWritableRange`, for every kind: a counter is set to a whole number between its ends. */
export function rulesHelperWritableRange(spec: RulesHelperSpec): RulesHelperRange | null {
  if (spec.kind === 'counter') return { kind: 'count', min: spec.min, max: spec.max };
  if (spec.kind === 'number' && spec.range.unit === null)
    return { kind: 'amount', min: spec.range.min, max: spec.range.max, step: spec.range.step };
  return helperWritableRange(spec as HelperSpec);
}

/** A counter after a person or a rule stepped, reset or set it; null when the value set doesn't fit. */
export function counterAfter(spec: CounterSpec, now: number, change: CounterChange): number | null {
  switch (change.do) {
    case 'increment':
      return Math.min(spec.max, now + spec.step);
    case 'decrement':
      return Math.max(spec.min, now - spec.step);
    case 'reset':
      return spec.initial;
    case 'set':
      return Number.isSafeInteger(change.value) && change.value >= spec.min && change.value <= spec.max
        ? change.value
        : null;
  }
}

/* Rows ----------------------------------------------------------------------------------------------------------- */

/** The Home box's own reference for one helper a Bring in found: random, made once and kept. */
export const ImportedHelperRef = z.string().regex(/^ih_[a-z2-7]{16}$/);
export type ImportedHelperRef = z.infer<typeof ImportedHelperRef>;

/** A helper as this call lists it: 2.21's row, of any kind, and which helper of a Bring in it is (null: the home's). */
export const RulesHelperRow = z
  .strictObject({
    ...HelperRow.shape,
    spec: RulesHelperSpec,
    reading: RulesHelperReading.nullable(),
    imported: ImportedHelperRef.nullable(),
  })
  .refine((h) => h.value === `helper.${h.helper}`, 'its own value')
  .refine((h) => h.spec.kind === 'text' || h.text === null, 'text only for a text')
  .refine((h) => h.spec.kind === 'timer' || h.endsAt === null, 'endsAt only for a timer')
  .refine(
    (h) => h.reading === null || h.reading.kind === rulesHelperReadingKind(h.spec),
    'a reading of its kind',
  );
export type RulesHelperRow = z.infer<typeof RulesHelperRow>;

/**
 * The row 2.21's `rules.workshop` may carry for a helper: the same row while its spec and reading are 2.21's, null for
 * a counter or a number without a unit, which an older app never meets.
 */
export function workshopHelperRow(row: RulesHelperRow): HelperRow | null {
  if (!workshopKeepsSpec(row.spec)) return null;
  const { imported: _imported, ...rest } = row;
  const read = HelperRow.safeParse(rest);
  return read.success ? read.data : null;
}

/** A counter's change by hand: one step up or down, back to `initial`, or to a whole number. */
export const CounterChange = z.discriminatedUnion('do', [
  z.strictObject({ do: z.enum(['increment', 'decrement', 'reset']) }),
  z.strictObject({ do: z.literal('set'), value: Whole }),
]);
export type CounterChange = z.infer<typeof CounterChange>;

/** What a person sets a helper to by hand: 2.21's, or a counter's change. */
export const RulesHelperSetTo = z.discriminatedUnion('kind', [
  ...HelperSetTo.options,
  z.strictObject({ kind: z.literal('counter'), change: CounterChange }),
]);
export type RulesHelperSetTo = z.infer<typeof RulesHelperSetTo>;

/* What Bring in did with each helper ----------------------------------------------------------------------------- */

/**
 * What Bring in did with a helper it found: made it (`installed`), changed it to the source's (`updated`), found it as
 * it is (`unchanged`), kept it with the rules that use it rather than as a helper of its own (`with_rules`), kept the
 * edit an owner made since (`kept_owner_edit`), kept it as it is because a switched-on rule uses it (`kept_live`), left
 * it to a helper of the home's own with that word (`word_taken`), or couldn't make it (`refused`).
 */
export const IMPORTED_HELPER_OUTCOMES = [
  'installed',
  'updated',
  'unchanged',
  'with_rules',
  'kept_owner_edit',
  'kept_live',
  'word_taken',
  'refused',
] as const;
export const ImportedHelperOutcome = z.enum(IMPORTED_HELPER_OUTCOMES);
export type ImportedHelperOutcome = z.infer<typeof ImportedHelperOutcome>;

/**
 * Why Bring in couldn't make a helper, by a fixed code: defined twice in the source; a definition Home can't keep; a
 * timer not from a second to a day in whole seconds; a schedule whose times or time zone the read didn't show; a
 * schedule's blocks Home can't keep; a home that keeps no time zone, or another than the schedule's; a text helper that
 * hides what it holds, starts with a text, is written a text that may be private, gets more texts than Home keeps, has a
 * pattern Home can't check, or is written a text it refuses; a counter whose restore the read didn't show, outside a
 * million either way, or whose start or step doesn't fit; or the Home box refused to save it (`not_saved`).
 */
export const IMPORTED_HELPER_REFUSALS = [
  'defined_twice',
  'invalid',
  'timer_length',
  'schedule_times_unknown',
  'schedule_zone_unknown',
  'schedule_blocks',
  'home_zone_unknown',
  'zone_differs',
  'text_hidden',
  'text_initial',
  'text_private',
  'text_too_many',
  'text_pattern',
  'text_refused',
  'counter_restore_unknown',
  'counter_range',
  'counter_fit',
  'not_saved',
] as const;
export const ImportedHelperRefusal = z.enum(IMPORTED_HELPER_REFUSALS);
export type ImportedHelperRefusal = z.infer<typeof ImportedHelperRefusal>;

/**
 * What keeps the imported rules that read or set a helper from taking over from Home Assistant, by a fixed code: Bring
 * in must run again; the helper was removed; it no longer has what the rules need; the home's time zone changed; a rule
 * that reads or sets it changed or is missing; they don't all move together; nothing on Home sets it; one of them was
 * off when the home was brought in; or what Bring in recorded can't be read.
 */
export const IMPORTED_HELPER_BLOCKS = [
  'bring_in_again',
  'removed',
  'needs_changed',
  'zone_changed',
  'rules_changed',
  'move_together',
  'no_writer',
  'off_at_bring_in',
  'unreadable',
] as const;
export const ImportedHelperBlock = z.enum(IMPORTED_HELPER_BLOCKS);
export type ImportedHelperBlock = z.infer<typeof ImportedHelperBlock>;

const USABLE: readonly ImportedHelperOutcome[] = ['installed', 'updated', 'unchanged', 'with_rules'];
const KEPT: readonly ImportedHelperOutcome[] = ['kept_owner_edit', 'kept_live'];

/**
 * One helper a Bring in found. `usable`: the imported rules may read and set it (a kept helper that isn't usable is a
 * conflict: the owner's edit or the running definition lacks what the rules need). `rules`: the imported rules that read
 * or set it; `behind`: the drafts that stayed behind because they can't use it. `word` is Home's helper word, when it
 * has one; `revision` the helper's revision now, null when none is kept. Never a Home Assistant id, a text, a time zone
 * or Bring in's own words.
 */
export const ImportedHelperRow = z
  .strictObject({
    ref: ImportedHelperRef,
    /** Text to show, never an instruction. */
    name: Name,
    kind: z.enum(['toggle', 'number', 'choice', 'text', 'timer', 'schedule', 'counter']),
    word: ValueWord.nullable(),
    outcome: ImportedHelperOutcome,
    usable: z.boolean(),
    refused: ImportedHelperRefusal.nullable(),
    takeover: ImportedHelperBlock.nullable(),
    rules: z.array(RuleId).max(WORKSHOP_RULE_REFS_MAX),
    rulesMore: Count,
    behind: Count,
    revision: WorkshopRevision.nullable(),
    at: Timestamp,
  })
  .refine((h) => (h.refused !== null) === (h.outcome === 'refused'), 'a refusal says why')
  .refine(
    (h) => (USABLE.includes(h.outcome) ? h.usable : KEPT.includes(h.outcome) || !h.usable),
    'made helpers are usable, refused ones not',
  )
  .refine((h) => !h.usable || h.behind === 0, 'nothing stays behind a usable helper')
  .refine(
    (h) => h.outcome === 'with_rules' || h.outcome === 'refused' || h.word !== null,
    'a helper has its word',
  )
  .refine((h) => h.outcome !== 'with_rules' || h.word === null, 'one kept with its rules has none')
  .refine(
    (h) =>
      !(h.outcome === 'installed' || h.outcome === 'updated' || h.outcome === 'unchanged') ||
      h.revision !== null,
    'a made helper has its revision',
  )
  .refine((h) => unique(h.rules), 'each rule once');
export type ImportedHelperRow = z.infer<typeof ImportedHelperRow>;

/** Whether an imported helper needs a person: a conflict, a word taken, a refusal, or a takeover it blocks. */
export function importedHelperNeedsAttention(row: Pick<ImportedHelperRow, 'usable' | 'takeover'>): boolean {
  return !row.usable || row.takeover !== null;
}

/** The counts over every helper the last Bring in found, and whether the Home box can read its record of them. */
export const ImportedHelpersSummary = z
  .strictObject({
    at: Timestamp.nullable(),
    record: z.enum(['ok', 'unreadable']),
    outcomes: z.strictObject(
      Object.fromEntries(IMPORTED_HELPER_OUTCOMES.map((o) => [o, Count])) as Record<
        ImportedHelperOutcome,
        typeof Count
      >,
    ),
    attention: Count,
  })
  .refine(
    (s) => s.record === 'ok' || Object.values(s.outcomes).every((n) => n === 0),
    'an unreadable record counts nothing',
  )
  .refine((s) => s.attention <= Object.values(s.outcomes).reduce((a, b) => a + b, 0), 'counts add up');
export type ImportedHelpersSummary = z.infer<typeof ImportedHelpersSummary>;

/* The call ------------------------------------------------------------------------------------------------------- */

export const RulesHelpersInput = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('helpers'), after: Cursor.optional() }),
  z.strictObject({
    action: z.literal('helper.save'),
    helper: ValueWord,
    /** Null for a new one. */
    revision: WorkshopRevision.nullable(),
    name: Name,
    spec: RulesHelperSpec,
  }),
  z.strictObject({ action: z.literal('helper.remove'), helper: ValueWord, revision: WorkshopRevision }),
  z.strictObject({
    action: z.literal('helper.set'),
    helper: ValueWord,
    request: RequestId,
    to: RulesHelperSetTo,
  }),
  /** What the last Bring in did with each helper it found: those that need a person first, then by name. */
  z.strictObject({
    action: z.literal('imported'),
    attention: z.literal(true).optional(),
    after: Cursor.optional(),
  }),
]);
export type RulesHelpersInput = z.infer<typeof RulesHelpersInput>;

const Undo = { undo: RequestId, undoUntil: Timestamp };

export const RulesHelpersOutput = z.discriminatedUnion('status', [
  z
    .strictObject({
      status: z.literal('helpers'),
      helpers: z.array(RulesHelperRow).max(50),
      next: Cursor.nullable(),
    })
    .refine((p) => unique(p.helpers.map((h) => h.helper)), 'each helper once')
    .refine(fitsHomePage),
  z.strictObject({
    status: z.literal('helper'),
    helper: RulesHelperRow,
    request: RequestId,
    again: z.boolean(),
  }),
  z.strictObject({ status: z.literal('saved'), saved: WorkshopSaved, ...Undo }),
  z
    .strictObject({
      status: z.literal('imported'),
      summary: ImportedHelpersSummary,
      rows: z.array(ImportedHelperRow).max(IMPORTED_HELPERS_PAGE_MAX),
      next: Cursor.nullable(),
    })
    .refine((p) => unique(p.rows.map((r) => r.ref)), 'each helper once')
    .refine(
      (p) => p.summary.record === 'ok' || (p.rows.length === 0 && p.next === null),
      'nothing read, nothing listed',
    )
    .refine(fitsHomePage),
  WorkshopRefused,
]);
export type RulesHelpersOutput = z.infer<typeof RulesHelpersOutput>;

/** Whether an app offers counters, numbers without a unit and imported outcomes on one Home box, at the agreed minor. */
export function rulesHelpersAvailable(minor: number): boolean {
  return Number.isSafeInteger(minor) && minor >= HOME_RULES_HELPERS_MINOR;
}

/** Whether a value fits what a helper may be set to: a counter's only a whole number between its ends. */
export function rulesHelperValueFits(spec: RulesHelperSpec, value: unknown): boolean {
  const range = rulesHelperWritableRange(spec);
  if (range === null) return false;
  if (range.kind === 'count')
    return Number.isSafeInteger(value) && (value as number) >= range.min && (value as number) <= range.max;
  if (range.kind === 'amount') {
    if (typeof value !== 'number') return false;
    // The same steps and slack as control's, for a number that has no unit to show.
    return controlValueFits(
      { kind: 'number', min: range.min, max: range.max, step: range.step, unit: '%' },
      value,
    );
  }
  const read = ControlValue.safeParse(value);
  return read.success && controlValueFits(range, read.data);
}
