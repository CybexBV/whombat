/**
 * Home API 2.32: the parts of a rule that say seasonal lighting exactly.
 *
 * - **Seasons.** A rule's `time` condition may hold only in some months (`months`, January = 1, in the home's own
 *   time), and may cover the whole day (`from: '00:00'`, `to: '24:00'`). “From November to February” is one condition:
 *   `{ if: 'time', from: '00:00', to: '24:00', months: [1, 2, 11, 12] }`; “after 17:00 in winter” keeps its window. A
 *   whole day needs months or days, or it would always hold. This is the rule engine's own time condition, so a season
 *   Bring in kept from Home Assistant reads and edits the same as one a person made.
 * - **Light options.** A `set` step to a light value may fade (`transitionMs`, whole milliseconds up to an hour) and,
 *   setting a level, keep a floor (`minLevel`, whole percent) that the level never goes below except 0 %, which still
 *   turns the light off. The Home box sends exactly that or refuses the step before anything is sent: it never rounds
 *   a duration, drops an option or picks another light. Which lights take which options, and in what steps, is
 *   `rules.lighting`'s `options` (`lighting.ts`); the step's operation review names an option it refuses
 *   (`transition_ms`, `min_level`).
 *
 * An app below 2.32 reads such a rule without them (`lighting-for-minor.ts`), can't edit it (`ruleEditRefusal`) and
 * can't send them.
 */
import { z } from 'zod';

/** The minor of major 2 that brings seasons, whole days, light options, template holds and `rules.lighting`. */
export const HOME_LIGHTING_MINOR = 32;

/**
 * Whether an app may offer seasons, whole days, light options, template holds and `rules.lighting` to a Home box at
 * `minor`: an older box's strict schema refuses them, so an app doesn't offer what it would refuse.
 */
export function lightingOffered(minor: number): boolean {
  return Number.isSafeInteger(minor) && minor >= HOME_LIGHTING_MINOR;
}

/** The longest fade a step may ask for: an hour, as the drivers take it. */
export const LIGHT_TRANSITION_MAX_MS = 3_600_000;
/** The end of a whole day in a `time` condition: only after `00:00`. */
export const CLOCK_DAY_END = '24:00';
export const CLOCK_DAY_START = '00:00';

/** The words a review names a light's options by. */
export const LIGHT_OPTION_WORDS = { transitionMs: 'transition_ms', minLevel: 'min_level' } as const;

export const RuleMonth = z.int().min(1).max(12);
/** Some months, each once and in order, so one season has one form. */
export const RuleMonths = z
  .array(RuleMonth)
  .min(1)
  .max(12)
  .refine((all) => all.every((m, i) => i === 0 || (all[i - 1] as number) < m), 'each month once, in order');
export type RuleMonths = z.infer<typeof RuleMonths>;

/** A fade in whole milliseconds; 0 is at once. */
export const LightTransitionMs = z.int().min(0).max(LIGHT_TRANSITION_MAX_MS);
/** A floor in whole percent. */
export const LightMinLevel = z.int().min(0).max(100);

type TimeIf = {
  readonly from: string;
  readonly to: string;
  readonly days?: readonly unknown[];
  readonly months?: readonly number[];
};

/** Why a `time` condition's whole day doesn't fit: it starts at midnight and is narrowed by days or months. */
export function timeIfProblems(cond: TimeIf): ('from' | 'to')[] {
  if (cond.to !== CLOCK_DAY_END) return [];
  if (cond.from !== CLOCK_DAY_START) return ['from'];
  return cond.days === undefined && cond.months === undefined ? ['to'] : [];
}

type SetStep = { readonly value: unknown; readonly transitionMs?: number; readonly minLevel?: number };

const isColour = (v: unknown) => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Why a `set` step's options don't fit its value: a fade goes with on or off, a level, a colour temperature or a colour,
 * never a state's word; a floor goes only with a level, which is 0 or at least the floor.
 */
export function setOptionProblems(step: SetStep): ('transitionMs' | 'minLevel')[] {
  const out: ('transitionMs' | 'minLevel')[] = [];
  const v = step.value;
  if (step.transitionMs !== undefined && !(typeof v === 'boolean' || typeof v === 'number' || isColour(v)))
    out.push('transitionMs');
  if (step.minLevel !== undefined && (typeof v !== 'number' || (v !== 0 && v < step.minLevel)))
    out.push('minLevel');
  return out;
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Whether a condition is a 2.32 `time` condition: one with months or a whole day. */
export function isTimeIf232(cond: unknown): boolean {
  return isObject(cond) && cond.if === 'time' && (cond.months !== undefined || cond.to === CLOCK_DAY_END);
}

/** Whether a condition (including inside `any`) uses 2.32. */
export function ruleIfUses232(cond: unknown): boolean {
  if (isTimeIf232(cond)) return true;
  return isObject(cond) && cond.if === 'any' && Array.isArray(cond.of) && cond.of.some(isTimeIf232);
}

/** Whether a step is a 2.32 `set` with a light's options. */
export function ruleDoUses232(step: unknown): boolean {
  return (
    isObject(step) && step.do === 'set' && (step.transitionMs !== undefined || step.minLevel !== undefined)
  );
}
