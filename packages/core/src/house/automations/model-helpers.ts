/**
 * Whombat House automation helper schemas, helper operations, and initial-state builder.
 * Split out of `model.ts` to keep model definitions compact; re-exported from `model.ts`.
 */
import { z } from 'zod';

/** Maximum duration for a watering valve run or helper timer (24 hours). */
export const MAX_DURATION_SECONDS = 86_400;

export const HouseHelperId = z
  .string()
  .regex(/^hhp_[A-Za-z0-9_-]{1,64}$/, { message: 'Expected an hhp_ id' })
  .describe('hhp_ id');
export type HouseHelperId = z.infer<typeof HouseHelperId>;

/** Day of week: 0 = Sunday … 6 = Saturday. */
export const HouseWeekday = z.number().int().min(0).max(6);
export type HouseWeekday = z.infer<typeof HouseWeekday>;

/** Local wall-clock time `HH:MM` (00:00 through 23:59). */
export const HouseClockTime = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, { message: 'Expected HH:MM in 24-hour time' });
export type HouseClockTime = z.infer<typeof HouseClockTime>;

// ---------------------------------------------------------------------------------------------------------------
// Helpers (Mode switch, Number, Timer, Select, Text, Datetime, Schedule)
// ---------------------------------------------------------------------------------------------------------------

export const HOUSE_SELECT_MAX_OPTIONS = 64;
export const HOUSE_TEXT_HELPER_MAX_LEN = 255;
export const HOUSE_SCHEDULE_MAX_BLOCKS = 112;

export const HouseDatetimeHelperMode = z.enum(['time', 'date', 'datetime']);
export type HouseDatetimeHelperMode = z.infer<typeof HouseDatetimeHelperMode>;

const HELPER_TIME_RE = /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/;
const HELPER_DATE_RE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const HELPER_DATETIME_RE =
  /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])[ T]([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/;
const SCHEDULE_END_TIME_RE = /^(([01]\d|2[0-3]):[0-5]\d|24:00)$/;

/** Converts `HH:MM` (including `24:00`) to minutes since midnight. */
export function parseScheduleClockMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':');
  return Number(h) * 60 + Number(m);
}

/** Validates whether `value` matches the calendar/clock format of a `datetime` helper's `mode`. */
export function isValidHelperDatetimeValue(mode: HouseDatetimeHelperMode, value: string): boolean {
  const v = value.trim();
  if (mode === 'time') return HELPER_TIME_RE.test(v);
  if (mode === 'date') {
    if (!HELPER_DATE_RE.test(v)) return false;
    const [y, m, d] = v.split('-').map(Number);
    const dt = new Date(Date.UTC(y ?? 0, (m ?? 1) - 1, d ?? 1));
    return dt.getUTCFullYear() === y && dt.getUTCMonth() + 1 === m && dt.getUTCDate() === d;
  }
  if (!HELPER_DATETIME_RE.test(v)) return false;
  const datePart = v.slice(0, 10);
  return isValidHelperDatetimeValue('date', datePart);
}

export const HouseModeHelperDefinition = z
  .object({
    kind: z.literal('mode'),
    id: HouseHelperId,
    name: z.string().trim().min(1).max(120),
    initial: z.boolean().default(false),
  })
  .strict();
export type HouseModeHelperDefinition = z.infer<typeof HouseModeHelperDefinition>;

export const HouseNumberHelperDefinition = z
  .object({
    kind: z.literal('number'),
    id: HouseHelperId,
    name: z.string().trim().min(1).max(120),
    min: z.number().refine(Number.isFinite),
    max: z.number().refine(Number.isFinite),
    step: z.number().positive().refine(Number.isFinite).optional(),
    unit: z.string().max(32).optional(),
    initial: z.number().refine(Number.isFinite),
  })
  .strict()
  .refine((v) => v.min <= v.max, { message: 'Helper min must not exceed max' })
  .refine((v) => v.initial >= v.min && v.initial <= v.max, {
    message: 'Helper initial value must lie within [min, max]',
  });
export type HouseNumberHelperDefinition = z.infer<typeof HouseNumberHelperDefinition>;

export const HouseTimerHelperDefinition = z
  .object({
    kind: z.literal('timer'),
    id: HouseHelperId,
    name: z.string().trim().min(1).max(120),
    defaultDurationSeconds: z.number().int().min(1).max(MAX_DURATION_SECONDS),
  })
  .strict();
export type HouseTimerHelperDefinition = z.infer<typeof HouseTimerHelperDefinition>;

export const HouseSelectHelperDefinition = z
  .object({
    kind: z.literal('select'),
    id: HouseHelperId,
    name: z.string().trim().min(1).max(120),
    options: z.array(z.string().trim().min(1).max(120)).min(2).max(HOUSE_SELECT_MAX_OPTIONS),
    initial: z.string().trim().min(1).max(120),
  })
  .strict()
  .refine((v) => new Set(v.options.map((o) => o.toLowerCase())).size === v.options.length, {
    message: 'Select helper options must be unique',
  })
  .refine((v) => v.options.includes(v.initial), {
    message: 'Select helper initial option must be one of its options',
  });
export type HouseSelectHelperDefinition = z.infer<typeof HouseSelectHelperDefinition>;

export const HouseTextHelperDefinition = z
  .object({
    kind: z.literal('text'),
    id: HouseHelperId,
    name: z.string().trim().min(1).max(120),
    minLength: z.number().int().min(0).max(HOUSE_TEXT_HELPER_MAX_LEN).default(0),
    maxLength: z.number().int().min(1).max(HOUSE_TEXT_HELPER_MAX_LEN).default(HOUSE_TEXT_HELPER_MAX_LEN),
    initial: z.string().max(HOUSE_TEXT_HELPER_MAX_LEN).default(''),
  })
  .strict()
  .refine((v) => v.minLength <= v.maxLength, { message: 'Text helper minLength must not exceed maxLength' })
  .refine((v) => v.initial.length >= v.minLength && v.initial.length <= v.maxLength, {
    message: 'Text helper initial value length must lie within [minLength, maxLength]',
  });
export type HouseTextHelperDefinition = z.infer<typeof HouseTextHelperDefinition>;

export const HouseDatetimeHelperDefinition = z
  .object({
    kind: z.literal('datetime'),
    id: HouseHelperId,
    name: z.string().trim().min(1).max(120),
    mode: HouseDatetimeHelperMode,
    initial: z.string().trim().min(1).max(32).nullable().default(null),
  })
  .strict()
  .refine((v) => v.initial === null || isValidHelperDatetimeValue(v.mode, v.initial), {
    message: 'Datetime helper initial value must match its mode',
  });
export type HouseDatetimeHelperDefinition = z.infer<typeof HouseDatetimeHelperDefinition>;

export const HouseScheduleHelperBlock = z
  .object({
    day: HouseWeekday,
    from: HouseClockTime,
    to: z.string().regex(SCHEDULE_END_TIME_RE, { message: 'Expected HH:MM (or 24:00) in 24-hour time' }),
  })
  .strict()
  .refine((b) => parseScheduleClockMinutes(b.from) < parseScheduleClockMinutes(b.to), {
    message: 'Schedule block start time must be earlier than end time',
  });
export type HouseScheduleHelperBlock = z.infer<typeof HouseScheduleHelperBlock>;

export const HouseScheduleHelperDefinition = z
  .object({
    kind: z.literal('schedule'),
    id: HouseHelperId,
    name: z.string().trim().min(1).max(120),
    blocks: z.array(HouseScheduleHelperBlock).max(HOUSE_SCHEDULE_MAX_BLOCKS),
  })
  .strict();
export type HouseScheduleHelperDefinition = z.infer<typeof HouseScheduleHelperDefinition>;

export const HouseHelperDefinition = z.discriminatedUnion('kind', [
  HouseModeHelperDefinition,
  HouseNumberHelperDefinition,
  HouseTimerHelperDefinition,
  HouseSelectHelperDefinition,
  HouseTextHelperDefinition,
  HouseDatetimeHelperDefinition,
  HouseScheduleHelperDefinition,
]);
export type HouseHelperDefinition = z.infer<typeof HouseHelperDefinition>;

export const HouseHelperTimerStatus = z.enum(['idle', 'running', 'paused']);
export type HouseHelperTimerStatus = z.infer<typeof HouseHelperTimerStatus>;

export const HouseHelperState = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('mode'),
      on: z.boolean(),
      changedAt: z.number().int().nonnegative(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('number'),
      value: z.number().refine(Number.isFinite),
      changedAt: z.number().int().nonnegative(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('timer'),
      status: HouseHelperTimerStatus,
      durationSeconds: z.number().int().min(1).max(MAX_DURATION_SECONDS),
      endsAt: z.number().int().nonnegative().nullable(),
      remainingMs: z.number().int().nonnegative().nullable(),
      changedAt: z.number().int().nonnegative(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('select'),
      option: z.string().trim().min(1).max(120),
      changedAt: z.number().int().nonnegative(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('text'),
      value: z.string().max(HOUSE_TEXT_HELPER_MAX_LEN),
      changedAt: z.number().int().nonnegative(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('datetime'),
      value: z.string().trim().min(1).max(32).nullable(),
      changedAt: z.number().int().nonnegative(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('schedule'),
      on: z.boolean(),
      changedAt: z.number().int().nonnegative(),
    })
    .strict(),
]);
export type HouseHelperState = z.infer<typeof HouseHelperState>;

/** Creates the initial runtime state for a helper definition at `nowMs`. */
export function initialHelperState(def: HouseHelperDefinition, nowMs: number): HouseHelperState {
  switch (def.kind) {
    case 'mode':
      return { kind: 'mode', on: def.initial, changedAt: nowMs };
    case 'number':
      return { kind: 'number', value: def.initial, changedAt: nowMs };
    case 'timer':
      return {
        kind: 'timer',
        status: 'idle',
        durationSeconds: def.defaultDurationSeconds,
        endsAt: null,
        remainingMs: null,
        changedAt: nowMs,
      };
    case 'select':
      return { kind: 'select', option: def.initial, changedAt: nowMs };
    case 'text':
      return { kind: 'text', value: def.initial, changedAt: nowMs };
    case 'datetime':
      return { kind: 'datetime', value: def.initial, changedAt: nowMs };
    case 'schedule':
      return { kind: 'schedule', on: false, changedAt: nowMs };
  }
}

export const HouseHelperOperation = z.discriminatedUnion('op', [
  z.object({ op: z.literal('mode_on') }).strict(),
  z.object({ op: z.literal('mode_off') }).strict(),
  z.object({ op: z.literal('mode_toggle') }).strict(),
  z.object({ op: z.literal('number_set'), value: z.number().refine(Number.isFinite) }).strict(),
  z
    .object({
      op: z.literal('number_increment'),
      by: z.number().positive().refine(Number.isFinite).optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal('number_decrement'),
      by: z.number().positive().refine(Number.isFinite).optional(),
    })
    .strict(),
  z.object({ op: z.literal('number_reset') }).strict(),
  z
    .object({
      op: z.literal('timer_start'),
      durationSeconds: z.number().int().min(1).max(MAX_DURATION_SECONDS).optional(),
    })
    .strict(),
  z.object({ op: z.literal('timer_pause') }).strict(),
  z.object({ op: z.literal('timer_resume') }).strict(),
  z.object({ op: z.literal('timer_cancel') }).strict(),
  z.object({ op: z.literal('timer_finish') }).strict(),
  z.object({ op: z.literal('select_option'), option: z.string().trim().min(1).max(120) }).strict(),
  z.object({ op: z.literal('select_next'), cycle: z.boolean().optional() }).strict(),
  z.object({ op: z.literal('select_previous'), cycle: z.boolean().optional() }).strict(),
  z.object({ op: z.literal('select_first') }).strict(),
  z.object({ op: z.literal('select_last') }).strict(),
  z.object({ op: z.literal('text_set'), value: z.string().max(HOUSE_TEXT_HELPER_MAX_LEN) }).strict(),
  z.object({ op: z.literal('datetime_set'), value: z.string().trim().min(1).max(32) }).strict(),
]);
export type HouseHelperOperation = z.infer<typeof HouseHelperOperation>;
