/**
 * Whombat House automation model: triggers, conditions, steps, helpers, named sequences,
 * presence, house spot, and memoised structural validation.
 *
 * A house automation is a row of Whombat's one Automations list (which owns `id`, `name`,
 * `enabled`, and the outer schema version). `HouseAutomationProgram` is the house part of
 * that definition, carrying its own monotonic `revision` so newer edits stop older runs.
 */
import { z } from 'zod';
import { isTimeZone, parseCron } from '../../automations/schedule.js';
import { AutomationId, DstPolicy } from '../../domain/automation-common.js';
import {
  HouseActionCommand,
  HouseCapabilityGate,
  HouseCapabilityKind,
  HouseCapabilityMeta,
  HouseClimateLimits,
  HouseDeviceClass,
  HouseDevicePlacement,
  HouseEngineKind,
  HouseTempUnit,
} from '../../domain/house.js';
import { HouseCapabilityId, HouseDeviceId, HouseRoomId, HouseSceneId, PrincipalId } from '../../ids.js';

// ---------------------------------------------------------------------------------------------------------------
// Limits & Defaults
// ---------------------------------------------------------------------------------------------------------------

/** Maximum total duration sirens may sound per alarm firing (5 minutes). */
export const SIREN_MAX_RUN_SECONDS = 300;
/** Default maximum runs per sliding hour for a house automation (no default cooldown). */
export const DEFAULT_MAX_RUNS_PER_HOUR = 60;
/** Hard ceiling on runs per hour. */
export const MAX_RUNS_PER_HOUR = 3600;
/** Default burst cap: maximum runs per 10-second sliding window. */
export const DEFAULT_MAX_RUNS_PER_BURST = 10;
/** Sliding burst window duration in milliseconds (10 seconds). */
export const BURST_WINDOW_MS = 10_000;
/** Maximum duration of a single `wait` step (24 hours). */
export const MAX_WAIT_SECONDS = 86_400;
/** Maximum hold duration on a trigger or condition (7 days). */
export const MAX_HOLD_SECONDS = 7 * 86_400;
/** Maximum duration for a watering valve run or helper timer (24 hours). */
export const MAX_DURATION_SECONDS = 86_400;
/** Maximum sunrise/sunset offset in minutes (±6 hours). */
export const MAX_SUN_OFFSET_MINUTES = 360;
/** Maximum nesting depth of logical (`all`/`any`/`not`) conditions. */
export const MAX_CONDITION_DEPTH = 4;
/** Maximum call depth of named sequences calling other named sequences. */
export const MAX_SEQUENCE_DEPTH = 5;
/** Maximum total expanded steps across nested sequences at save time, and default per-run step budget. */
export const MAX_EXPANDED_STEPS = 500;
export const MAX_AUTOMATION_TRIGGERS = 16;
export const MAX_AUTOMATION_CONDITIONS = 32;
export const MAX_AUTOMATION_ACTIONS = 50;
export const MAX_SCENE_ACTIONS = 50;
/** Maximum options of one `choose` step. */
export const MAX_CHOOSE_OPTIONS = 10;
/** Maximum rounds of one `repeat` step: the highest `count`, and where a `while` or `until` loop stops. */
export const MAX_REPEAT_ROUNDS = 100;
/**
 * Maximum nesting of `if`, `choose` and `repeat` steps inside each other. Together with named sequences a step
 * sits at most `MAX_SEQUENCE_DEPTH` levels deep (checked when sequences are known, and again while running).
 */
export const MAX_BLOCK_DEPTH = 5;
/** Grace window for normal timer jitter; schedules overdue by more than this are treated as missed. */
export const MISSED_SCHEDULE_GRACE_MS = 60_000;
/** Maximum age (ms) of an interrupted action that may be replayed on startup (60 seconds). */
export const MAX_RECOVERY_REPLAY_AGE_MS = 60_000;
/** Maximum age (ms) of a capability event accepted by event triggers (2 minutes). */
export const EVENT_FRESHNESS_MS = 2 * 60_000;

// ---------------------------------------------------------------------------------------------------------------
// Identifiers & Shared Value Types
// ---------------------------------------------------------------------------------------------------------------

export const HouseHelperId = z
  .string()
  .regex(/^hhp_[A-Za-z0-9_-]{1,64}$/, { message: 'Expected an hhp_ id' })
  .describe('hhp_ id');
export type HouseHelperId = z.infer<typeof HouseHelperId>;

export const HouseSequenceId = z
  .string()
  .regex(/^hsq_[A-Za-z0-9_-]{1,64}$/, { message: 'Expected an hsq_ id' })
  .describe('hsq_ id');
export type HouseSequenceId = z.infer<typeof HouseSequenceId>;

export const HouseDeadlineId = z
  .string()
  .regex(/^hdl_[A-Za-z0-9_-]{1,64}$/, { message: 'Expected an hdl_ id' })
  .describe('hdl_ id');
export type HouseDeadlineId = z.infer<typeof HouseDeadlineId>;

/** Optional step identifier within a house automation program or named sequence. */
export const HouseStepId = z
  .string()
  .regex(/^[a-z][a-z0-9_]{0,31}$/, { message: 'Step ids are lowercase letters, digits and _' });
export type HouseStepId = z.infer<typeof HouseStepId>;

/** Optional trigger identifier matching Home Assistant's trigger `id` (used by `trigger` conditions). */
export const HouseTriggerId = z.string().trim().min(1).max(64);
export type HouseTriggerId = z.infer<typeof HouseTriggerId>;

/** Day of week: 0 = Sunday … 6 = Saturday. */
export const HouseWeekday = z.number().int().min(0).max(6);
export type HouseWeekday = z.infer<typeof HouseWeekday>;

/** Calendar month: 1 = January … 12 = December. */
export const HouseMonth = z.number().int().min(1).max(12);
export type HouseMonth = z.infer<typeof HouseMonth>;

/** Local wall-clock time `HH:MM` (00:00 through 23:59). */
export const HouseClockTime = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, { message: 'Expected HH:MM in 24-hour time' });
export type HouseClockTime = z.infer<typeof HouseClockTime>;

/** Each sharing household member is Home, Away, or Unknown. */
export const HousePresenceState = z.enum(['home', 'away', 'unknown']);
export type HousePresenceState = z.infer<typeof HousePresenceState>;

/** The house's geographic spot and time zone, used to compute sunrise, sunset, and local schedules. */
export const HouseAutomationSpot = z
  .object({
    lat: z.number().min(-90).max(90),
    lon: z.number().min(-180).max(180),
    timeZone: z
      .string()
      .min(1)
      .max(64)
      .refine((tz) => isTimeZone(tz), { message: 'Unknown IANA time zone' }),
  })
  .strict();
export type HouseAutomationSpot = z.infer<typeof HouseAutomationSpot>;

/** Current state of the house's alarm mode for gating siren actions. */
export const HouseAlarmStatus = z
  .object({
    armed: z.boolean(),
    firing: z.boolean(),
    /** Epoch ms when the current firing began (null when not firing). */
    firingStartedAt: z.number().int().nonnegative().nullable().optional(),
  })
  .strict();
export type HouseAlarmStatus = z.infer<typeof HouseAlarmStatus>;

/** Discrete state attribute on `HouseCapabilityState`. */
export const HouseStateAttribute = z.enum([
  'on',
  'contactOpen',
  'coverState',
  'lockState',
  'alarmState',
  'hvacMode',
  'hvacAction',
  'mediaState',
  'direction',
  'available',
  'lastEventKind',
  'value',
]);
export type HouseStateAttribute = z.infer<typeof HouseStateAttribute>;

/** Numeric attribute on `HouseCapabilityState`. */
export const HouseNumericAttribute = z.enum([
  'brightness',
  'colorTempK',
  'position',
  'tilt',
  'temperature',
  'targetTemp',
  'powerW',
  'energyKwh',
  'value',
]);
export type HouseNumericAttribute = z.infer<typeof HouseNumericAttribute>;

/** State token compared case-insensitively (`on`, `off`, `open`, `closed`, `locked`, `triggered`…). */
export const HouseStateToken = z.string().trim().min(1).max(64);
export type HouseStateToken = z.infer<typeof HouseStateToken>;

export const HouseSunEvent = z.enum(['sunrise', 'sunset']);
export type HouseSunEvent = z.infer<typeof HouseSunEvent>;

export const HouseNoticeSeverity = z.enum(['info', 'warning', 'alert']);
export type HouseNoticeSeverity = z.infer<typeof HouseNoticeSeverity>;

/** What happens when an automation or named sequence starts again while already running. */
export const HouseAutomationMode = z.enum(['restart', 'ignore']);
export type HouseAutomationMode = z.infer<typeof HouseAutomationMode>;

/** What happens when a step fails or is refused during a run. */
export const HouseStepErrorPolicy = z.enum(['continue', 'stop']);
export type HouseStepErrorPolicy = z.infer<typeof HouseStepErrorPolicy>;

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

// ---------------------------------------------------------------------------------------------------------------
// Triggers
// ---------------------------------------------------------------------------------------------------------------

export const HouseStateTrigger = z
  .object({
    kind: z.literal('state'),
    id: HouseTriggerId.optional(),
    deviceId: HouseDeviceId,
    capabilityId: HouseCapabilityId,
    attribute: HouseStateAttribute.optional(),
    to: HouseStateToken,
    from: HouseStateToken.optional(),
    forSeconds: z.number().int().min(1).max(MAX_HOLD_SECONDS).optional(),
  })
  .strict();
export type HouseStateTrigger = z.infer<typeof HouseStateTrigger>;

export const HouseNumericTrigger = z
  .object({
    kind: z.literal('numeric'),
    id: HouseTriggerId.optional(),
    deviceId: HouseDeviceId,
    capabilityId: HouseCapabilityId,
    attribute: HouseNumericAttribute.optional(),
    above: z.number().refine(Number.isFinite).optional(),
    below: z.number().refine(Number.isFinite).optional(),
    forSeconds: z.number().int().min(1).max(MAX_HOLD_SECONDS).optional(),
  })
  .strict()
  .refine((v) => v.above !== undefined || v.below !== undefined, {
    message: 'Numeric trigger needs above, below, or both',
  })
  .refine((v) => v.above === undefined || v.below === undefined || v.above < v.below, {
    message: 'Numeric trigger above must be less than below when both are set',
  });
export type HouseNumericTrigger = z.infer<typeof HouseNumericTrigger>;

export const HouseSunTrigger = z
  .object({
    kind: z.literal('sun'),
    id: HouseTriggerId.optional(),
    event: HouseSunEvent,
    offsetMinutes: z.number().int().min(-MAX_SUN_OFFSET_MINUTES).max(MAX_SUN_OFFSET_MINUTES).default(0),
    days: z.array(HouseWeekday).min(1).max(7).optional(),
  })
  .strict();
export type HouseSunTrigger = z.infer<typeof HouseSunTrigger>;

export const HouseCronSchedule = z
  .object({
    kind: z.literal('cron'),
    expr: z
      .string()
      .trim()
      .min(9)
      .max(120)
      .refine(
        (expr) => {
          try {
            parseCron(expr);
            return true;
          } catch {
            return false;
          }
        },
        { message: 'Invalid five-field cron expression' },
      ),
  })
  .strict();

export const HouseIntervalSchedule = z
  .object({
    kind: z.literal('interval'),
    everyMinutes: z
      .number()
      .int()
      .min(1)
      .max(7 * 24 * 60),
    /** Optional saved anchor (epoch ms) so interval schedules survive restarts and re-syncs without drifting. */
    anchor: z.number().int().nonnegative().optional(),
  })
  .strict();

export const HouseScheduleSpec = z.discriminatedUnion('kind', [HouseCronSchedule, HouseIntervalSchedule]);
export type HouseScheduleSpec = z.infer<typeof HouseScheduleSpec>;

export const HouseScheduleTrigger = z
  .object({
    kind: z.literal('schedule'),
    id: HouseTriggerId.optional(),
    schedule: HouseScheduleSpec,
    timeZone: z
      .string()
      .min(1)
      .max(64)
      .refine((tz) => isTimeZone(tz), { message: 'Unknown IANA time zone' })
      .optional(),
    dst: DstPolicy.default({ skipped: 'shift', repeated: 'once' }),
  })
  .strict();
export type HouseScheduleTrigger = z.infer<typeof HouseScheduleTrigger>;

export const HouseEventTrigger = z
  .object({
    kind: z.literal('event'),
    id: HouseTriggerId.optional(),
    deviceId: HouseDeviceId,
    capabilityId: HouseCapabilityId,
    eventKind: z.string().trim().min(1).max(64).optional(),
  })
  .strict();
export type HouseEventTrigger = z.infer<typeof HouseEventTrigger>;

export const HousePresenceTriggerEvent = z.enum(['arrives', 'leaves', 'everyone_away', 'first_home']);
export type HousePresenceTriggerEvent = z.infer<typeof HousePresenceTriggerEvent>;

export const HousePresenceTrigger = z
  .object({
    kind: z.literal('presence'),
    id: HouseTriggerId.optional(),
    event: HousePresenceTriggerEvent,
    personId: PrincipalId.optional(),
    forSeconds: z.number().int().min(1).max(MAX_HOLD_SECONDS).optional(),
  })
  .strict()
  .refine((v) => v.personId === undefined || v.event === 'arrives' || v.event === 'leaves', {
    message: 'personId is only valid for arrives or leaves triggers',
  });
export type HousePresenceTrigger = z.infer<typeof HousePresenceTrigger>;

export const HouseHelperTrigger = z.discriminatedUnion('change', [
  z
    .object({
      kind: z.literal('helper'),
      id: HouseTriggerId.optional(),
      helperId: HouseHelperId,
      change: z.literal('mode'),
      to: z.boolean(),
      forSeconds: z.number().int().min(1).max(MAX_HOLD_SECONDS).optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('helper'),
      id: HouseTriggerId.optional(),
      helperId: HouseHelperId,
      change: z.literal('numeric'),
      equals: z.number().refine(Number.isFinite).optional(),
      above: z.number().refine(Number.isFinite).optional(),
      below: z.number().refine(Number.isFinite).optional(),
      forSeconds: z.number().int().min(1).max(MAX_HOLD_SECONDS).optional(),
    })
    .strict()
    .refine((v) => v.equals !== undefined || v.above !== undefined || v.below !== undefined, {
      message: 'Helper numeric trigger needs equals, above, below, or a range',
    })
    .refine((v) => v.above === undefined || v.below === undefined || v.above < v.below, {
      message: 'Helper numeric trigger above must be less than below when both are set',
    }),
  z
    .object({
      kind: z.literal('helper'),
      id: HouseTriggerId.optional(),
      helperId: HouseHelperId,
      change: z.literal('timer'),
      event: z.enum(['started', 'finished', 'cancelled', 'paused', 'resumed']),
    })
    .strict(),
  z
    .object({
      kind: z.literal('helper'),
      id: HouseTriggerId.optional(),
      helperId: HouseHelperId,
      change: z.literal('select'),
      to: z.string().trim().min(1).max(120),
      from: z.string().trim().min(1).max(120).optional(),
      forSeconds: z.number().int().min(1).max(MAX_HOLD_SECONDS).optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('helper'),
      id: HouseTriggerId.optional(),
      helperId: HouseHelperId,
      change: z.literal('text'),
      to: z.string().max(HOUSE_TEXT_HELPER_MAX_LEN),
      from: z.string().max(HOUSE_TEXT_HELPER_MAX_LEN).optional(),
      forSeconds: z.number().int().min(1).max(MAX_HOLD_SECONDS).optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('helper'),
      id: HouseTriggerId.optional(),
      helperId: HouseHelperId,
      change: z.literal('datetime'),
      to: z.string().trim().min(1).max(32),
      from: z.string().trim().min(1).max(32).optional(),
      forSeconds: z.number().int().min(1).max(MAX_HOLD_SECONDS).optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('helper'),
      id: HouseTriggerId.optional(),
      helperId: HouseHelperId,
      change: z.literal('datetime_at'),
      days: z.array(HouseWeekday).min(1).max(7).optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('helper'),
      id: HouseTriggerId.optional(),
      helperId: HouseHelperId,
      change: z.literal('schedule'),
      to: z.boolean(),
      forSeconds: z.number().int().min(1).max(MAX_HOLD_SECONDS).optional(),
    })
    .strict(),
]);
export type HouseHelperTrigger = z.infer<typeof HouseHelperTrigger>;

export const HouseAutomationTrigger = z.union([
  HouseStateTrigger,
  HouseNumericTrigger,
  HouseSunTrigger,
  HouseScheduleTrigger,
  HouseEventTrigger,
  HousePresenceTrigger,
  HouseHelperTrigger,
]);
export type HouseAutomationTrigger = z.infer<typeof HouseAutomationTrigger>;

// ---------------------------------------------------------------------------------------------------------------
// Conditions
// ---------------------------------------------------------------------------------------------------------------

export const HouseStateCondition = z
  .object({
    kind: z.literal('state'),
    deviceId: HouseDeviceId,
    capabilityId: HouseCapabilityId,
    attribute: HouseStateAttribute.optional(),
    is: z.union([HouseStateToken, z.array(HouseStateToken).min(1).max(16)]).optional(),
    isNot: z.union([HouseStateToken, z.array(HouseStateToken).min(1).max(16)]).optional(),
    forSeconds: z.number().int().min(1).max(MAX_HOLD_SECONDS).optional(),
  })
  .strict()
  .refine((v) => v.is !== undefined || v.isNot !== undefined, {
    message: 'State condition requires is or isNot',
  });
export type HouseStateCondition = z.infer<typeof HouseStateCondition>;

export const HouseNumericCondition = z
  .object({
    kind: z.literal('numeric'),
    deviceId: HouseDeviceId,
    capabilityId: HouseCapabilityId,
    attribute: HouseNumericAttribute.optional(),
    above: z.number().refine(Number.isFinite).optional(),
    below: z.number().refine(Number.isFinite).optional(),
  })
  .strict()
  .refine((v) => v.above !== undefined || v.below !== undefined, {
    message: 'Numeric condition requires above, below, or both',
  })
  .refine((v) => v.above === undefined || v.below === undefined || v.above < v.below, {
    message: 'Numeric condition above must be less than below when both are set',
  });
export type HouseNumericCondition = z.infer<typeof HouseNumericCondition>;

export const HousePresenceCondition = z
  .object({
    kind: z.literal('presence'),
    match: z.enum(['person_home', 'person_away', 'anyone_home', 'everyone_away']),
    personId: PrincipalId.optional(),
  })
  .strict()
  .refine(
    (v) =>
      v.match === 'person_home' || v.match === 'person_away'
        ? v.personId !== undefined
        : v.personId === undefined,
    { message: 'personId is required for person_home/person_away and disallowed for household checks' },
  );
export type HousePresenceCondition = z.infer<typeof HousePresenceCondition>;

export const HouseTimeCondition = z
  .object({
    kind: z.literal('time'),
    after: HouseClockTime.optional(),
    before: HouseClockTime.optional(),
    /** Optional `datetime` helper supplying the `after` wall-clock bound (mutually exclusive with literal `after`). */
    afterHelperId: HouseHelperId.optional(),
    /** Optional `datetime` helper supplying the `before` wall-clock bound (mutually exclusive with literal `before`). */
    beforeHelperId: HouseHelperId.optional(),
    days: z.array(HouseWeekday).min(1).max(7).optional(),
    months: z.array(HouseMonth).min(1).max(12).optional(),
    timeZone: z
      .string()
      .min(1)
      .max(64)
      .refine((tz) => isTimeZone(tz), { message: 'Unknown IANA time zone' })
      .optional(),
  })
  .strict()
  .refine((v) => !(v.after !== undefined && v.afterHelperId !== undefined), {
    message: 'Time condition cannot set both after and afterHelperId',
  })
  .refine((v) => !(v.before !== undefined && v.beforeHelperId !== undefined), {
    message: 'Time condition cannot set both before and beforeHelperId',
  })
  .refine(
    (v) =>
      v.after !== undefined ||
      v.before !== undefined ||
      v.afterHelperId !== undefined ||
      v.beforeHelperId !== undefined ||
      v.days !== undefined ||
      v.months !== undefined,
    {
      message: 'Time condition requires after, before, days, or months',
    },
  );
export type HouseTimeCondition = z.infer<typeof HouseTimeCondition>;

export const HouseSunCondition = z.union([
  z
    .object({
      kind: z.literal('sun'),
      is: z.enum(['day', 'night']),
      sunriseOffsetMinutes: z
        .number()
        .int()
        .min(-MAX_SUN_OFFSET_MINUTES)
        .max(MAX_SUN_OFFSET_MINUTES)
        .default(0),
      sunsetOffsetMinutes: z
        .number()
        .int()
        .min(-MAX_SUN_OFFSET_MINUTES)
        .max(MAX_SUN_OFFSET_MINUTES)
        .default(0),
    })
    .strict(),
  z
    .object({
      kind: z.literal('sun'),
      after: HouseSunEvent.optional(),
      afterOffsetMinutes: z
        .number()
        .int()
        .min(-MAX_SUN_OFFSET_MINUTES)
        .max(MAX_SUN_OFFSET_MINUTES)
        .default(0),
      before: HouseSunEvent.optional(),
      beforeOffsetMinutes: z
        .number()
        .int()
        .min(-MAX_SUN_OFFSET_MINUTES)
        .max(MAX_SUN_OFFSET_MINUTES)
        .default(0),
    })
    .strict()
    .refine((v) => v.after !== undefined || v.before !== undefined, {
      message: 'Sun condition requires is, after, or before',
    }),
]);
export type HouseSunCondition = z.infer<typeof HouseSunCondition>;

export const HouseHelperCondition = z.discriminatedUnion('check', [
  z
    .object({
      kind: z.literal('helper'),
      helperId: HouseHelperId,
      check: z.literal('mode'),
      is: z.boolean(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('helper'),
      helperId: HouseHelperId,
      check: z.literal('number'),
      equals: z.number().refine(Number.isFinite).optional(),
      above: z.number().refine(Number.isFinite).optional(),
      below: z.number().refine(Number.isFinite).optional(),
    })
    .strict()
    .refine((v) => v.equals !== undefined || v.above !== undefined || v.below !== undefined, {
      message: 'Helper number condition requires equals, above, or below',
    }),
  z
    .object({
      kind: z.literal('helper'),
      helperId: HouseHelperId,
      check: z.literal('timer'),
      status: HouseHelperTimerStatus,
    })
    .strict(),
  z
    .object({
      kind: z.literal('helper'),
      helperId: HouseHelperId,
      check: z.literal('select'),
      is: z
        .union([z.string().trim().min(1).max(120), z.array(z.string().trim().min(1).max(120)).min(1).max(16)])
        .optional(),
      isNot: z
        .union([z.string().trim().min(1).max(120), z.array(z.string().trim().min(1).max(120)).min(1).max(16)])
        .optional(),
    })
    .strict()
    .refine((v) => v.is !== undefined || v.isNot !== undefined, {
      message: 'Helper select condition requires is or isNot',
    }),
  z
    .object({
      kind: z.literal('helper'),
      helperId: HouseHelperId,
      check: z.literal('text'),
      is: z
        .union([
          z.string().max(HOUSE_TEXT_HELPER_MAX_LEN),
          z.array(z.string().max(HOUSE_TEXT_HELPER_MAX_LEN)).min(1).max(16),
        ])
        .optional(),
      isNot: z
        .union([
          z.string().max(HOUSE_TEXT_HELPER_MAX_LEN),
          z.array(z.string().max(HOUSE_TEXT_HELPER_MAX_LEN)).min(1).max(16),
        ])
        .optional(),
    })
    .strict()
    .refine((v) => v.is !== undefined || v.isNot !== undefined, {
      message: 'Helper text condition requires is or isNot',
    }),
  z
    .object({
      kind: z.literal('helper'),
      helperId: HouseHelperId,
      check: z.literal('datetime'),
      is: z.string().trim().min(1).max(32).optional(),
      isNot: z.string().trim().min(1).max(32).optional(),
      relation: z.enum(['after', 'before']).optional(),
    })
    .strict()
    .refine((v) => v.is !== undefined || v.isNot !== undefined || v.relation !== undefined, {
      message: 'Helper datetime condition requires is, isNot, or relation',
    }),
  z
    .object({
      kind: z.literal('helper'),
      helperId: HouseHelperId,
      check: z.literal('schedule'),
      is: z.boolean(),
    })
    .strict(),
]);
export type HouseHelperCondition = z.infer<typeof HouseHelperCondition>;

/**
 * Holds when the run's latest `wait_for` step ended because its time ran out (and not when nothing came of a wait
 * yet). Only steps can use it; among an automation's own conditions it never holds.
 */
export const HouseWaitTimedOutCondition = z.object({ kind: z.literal('wait_timed_out') }).strict();
export type HouseWaitTimedOutCondition = z.infer<typeof HouseWaitTimedOutCondition>;

/** Holds when the run was started by a trigger whose `id` is in `ids`. */
export const HouseTriggerCondition = z
  .object({
    kind: z.literal('trigger'),
    ids: z.array(HouseTriggerId).min(1).max(MAX_AUTOMATION_TRIGGERS),
  })
  .strict();
export type HouseTriggerCondition = z.infer<typeof HouseTriggerCondition>;

export type HouseAutomationCondition =
  | HouseStateCondition
  | HouseNumericCondition
  | HousePresenceCondition
  | HouseTimeCondition
  | HouseSunCondition
  | HouseHelperCondition
  | HouseWaitTimedOutCondition
  | HouseTriggerCondition
  | { kind: 'all'; conditions: HouseAutomationCondition[] }
  | { kind: 'any'; conditions: HouseAutomationCondition[] }
  | { kind: 'not'; condition: HouseAutomationCondition };

export const HouseAutomationCondition: z.ZodType<HouseAutomationCondition> = z.lazy(() =>
  z.union([
    HouseStateCondition,
    HouseNumericCondition,
    HousePresenceCondition,
    HouseTimeCondition,
    HouseSunCondition,
    HouseHelperCondition,
    HouseWaitTimedOutCondition,
    HouseTriggerCondition,
    z
      .object({
        kind: z.literal('all'),
        conditions: z.array(HouseAutomationCondition).min(1).max(MAX_AUTOMATION_CONDITIONS),
      })
      .strict(),
    z
      .object({
        kind: z.literal('any'),
        conditions: z.array(HouseAutomationCondition).min(1).max(MAX_AUTOMATION_CONDITIONS),
      })
      .strict(),
    z
      .object({
        kind: z.literal('not'),
        condition: HouseAutomationCondition,
      })
      .strict(),
  ]),
);

// ---------------------------------------------------------------------------------------------------------------
// Actions & Steps (including foreign server steps for mixed automations)
// ---------------------------------------------------------------------------------------------------------------

export const HouseCapabilityAction = z
  .object({
    kind: z.literal('capability'),
    id: HouseStepId.optional(),
    deviceId: HouseDeviceId,
    capabilityId: HouseCapabilityId,
    command: HouseActionCommand,
    durationSeconds: z.number().int().min(1).max(MAX_DURATION_SECONDS).optional(),
    onError: HouseStepErrorPolicy.default('continue'),
    /**
     * An unavailable target is skipped instead of counting as a failure, the way Home Assistant skips an
     * unavailable entity in a service call (automations brought over from it keep that behaviour).
     */
    skipUnavailable: z.boolean().optional(),
  })
  .strict();
export type HouseCapabilityAction = z.infer<typeof HouseCapabilityAction>;

export const HouseRunSceneAction = z
  .object({
    kind: z.literal('scene'),
    id: HouseStepId.optional(),
    sceneId: HouseSceneId,
    onError: HouseStepErrorPolicy.default('continue'),
    /** Targets that are unavailable are skipped instead of counting as a failure (see the capability step). */
    skipUnavailable: z.boolean().optional(),
  })
  .strict();
export type HouseRunSceneAction = z.infer<typeof HouseRunSceneAction>;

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

export const HouseHelperAction = z
  .object({
    kind: z.literal('helper'),
    id: HouseStepId.optional(),
    helperId: HouseHelperId,
    operation: HouseHelperOperation,
    onError: HouseStepErrorPolicy.default('continue'),
  })
  .strict();
export type HouseHelperAction = z.infer<typeof HouseHelperAction>;

export const HouseWaitAction = z
  .object({
    kind: z.literal('wait'),
    id: HouseStepId.optional(),
    seconds: z.number().int().min(1).max(MAX_WAIT_SECONDS),
  })
  .strict();
export type HouseWaitAction = z.infer<typeof HouseWaitAction>;

/** Capability state attribute that a live reading in an alert message may read. */
export const HouseNotifyReadingAttribute = z.enum([
  'value',
  'on',
  'brightness',
  'colorTempK',
  'white',
  'position',
  'tilt',
  'coverState',
  'temperature',
  'targetTemp',
  'hvacMode',
  'hvacAction',
  'lockState',
  'alarmState',
  'contactOpen',
  'powerW',
  'energyKwh',
  'direction',
  'mediaState',
  'mediaSource',
  'mediaTitle',
  'mediaArtist',
  'volume',
  'muted',
  'unit',
  'available',
]);
export type HouseNotifyReadingAttribute = z.infer<typeof HouseNotifyReadingAttribute>;

export const MAX_NOTIFY_PARTS = 17;

/** One piece of a dynamic alert message: plain text or a live device/helper reading formatted when the step runs. */
export const HouseNotifyMessagePart = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('text'), text: z.string().min(1).max(500) }).strict(),
  z
    .object({
      kind: z.literal('reading'),
      deviceId: HouseDeviceId,
      capabilityId: HouseCapabilityId,
      attribute: HouseNotifyReadingAttribute.optional(),
      label: z.string().trim().min(1).max(120).optional(),
      round: z.number().int().min(0).max(6).optional(),
      asInt: z.boolean().optional(),
    })
    .strict()
    .refine((v) => !(v.round !== undefined && v.asInt === true), {
      message: 'Choose either round or asInt, not both',
    }),
  z
    .object({
      kind: z.literal('reading_helper'),
      helperId: HouseHelperId,
      label: z.string().trim().min(1).max(120).optional(),
      round: z.number().int().min(0).max(6).optional(),
      asInt: z.boolean().optional(),
    })
    .strict()
    .refine((v) => !(v.round !== undefined && v.asInt === true), {
      message: 'Choose either round or asInt, not both',
    }),
  z
    .object({
      kind: z.literal('trigger_device'),
      field: z.enum(['name', 'room', 'name_and_room']).default('name'),
    })
    .strict(),
]);
export type HouseNotifyMessagePart = z.infer<typeof HouseNotifyMessagePart>;

export const HouseNotifyAction = z
  .object({
    kind: z.literal('notify'),
    id: HouseStepId.optional(),
    title: z.string().trim().min(1).max(120).optional(),
    message: z.string().trim().min(1).max(500),
    /** Optional structured text and live reading parts rendered when the step runs; `message` stays a plain preview. */
    parts: z.array(HouseNotifyMessagePart).min(1).max(MAX_NOTIFY_PARTS).optional(),
    roomId: HouseRoomId.nullable().optional(),
    severity: HouseNoticeSeverity.default('alert'),
  })
  .strict();
export type HouseNotifyAction = z.infer<typeof HouseNotifyAction>;

export const HouseSequenceAction = z
  .object({
    kind: z.literal('sequence'),
    id: HouseStepId.optional(),
    sequenceId: HouseSequenceId,
    onError: HouseStepErrorPolicy.default('continue'),
  })
  .strict();
export type HouseSequenceAction = z.infer<typeof HouseSequenceAction>;

/**
 * A server-side step (for example `post_message` in a mixed server automation) executed through
 * `host.runForeignStep`. Placement always assigns programs containing foreign steps to `server`.
 */
export const HouseForeignStep = z
  .object({
    kind: z.literal('foreign'),
    id: HouseStepId.optional(),
    stepKind: z.string().trim().min(1).max(64),
    payload: z.record(z.string(), z.unknown()).default({}),
    onError: HouseStepErrorPolicy.default('continue'),
  })
  .strict();
export type HouseForeignStep = z.infer<typeof HouseForeignStep>;

/**
 * Goes on only while its checks hold; otherwise the run ends quietly there (inside a named sequence, only that
 * sequence ends and the steps that called it go on), as Home Assistant's condition in a sequence does.
 */
export const HouseConditionStep = z
  .object({
    kind: z.literal('condition'),
    id: HouseStepId.optional(),
    conditions: z.array(HouseAutomationCondition).min(1).max(MAX_AUTOMATION_CONDITIONS),
  })
  .strict();
export type HouseConditionStep = z.infer<typeof HouseConditionStep>;

/** What a `wait_for` step can wait for: a change to a device, a person or a helper (no clock times). */
export const HouseWaitForTrigger = z.union([
  HouseStateTrigger,
  HouseNumericTrigger,
  HouseEventTrigger,
  HousePresenceTrigger,
  HouseHelperTrigger,
]);
export type HouseWaitForTrigger = z.infer<typeof HouseWaitForTrigger>;

/** A device check a `wait_for` waits to hold; it holds as soon as the device says so (no `forSeconds`). */
export const HouseWaitForCondition = z.union([HouseStateCondition, HouseNumericCondition]);
export type HouseWaitForCondition = z.infer<typeof HouseWaitForCondition>;

/**
 * Waits until one of `triggers` fires, or until `condition` holds (going on at once when it already does), for at
 * most `timeoutSeconds`. When the time runs out the run goes on (`continueOnTimeout`, the default) or ends quietly
 * the way a failed `condition` step does; either way a later `wait_timed_out` check can tell. `onTimeout: 'end_run'`
 * ends the whole run instead, also from inside a named sequence: a wait that was meant never to end (Home
 * Assistant's wait without a timeout) never lets the steps that called it go on.
 */
export const HouseWaitForStep = z
  .object({
    kind: z.literal('wait_for'),
    id: HouseStepId.optional(),
    triggers: z.array(HouseWaitForTrigger).min(1).max(MAX_AUTOMATION_TRIGGERS).optional(),
    condition: HouseWaitForCondition.optional(),
    timeoutSeconds: z.number().int().min(1).max(MAX_WAIT_SECONDS),
    continueOnTimeout: z.boolean().default(true),
    onTimeout: z.literal('end_run').optional(),
  })
  .strict()
  .refine((v) => (v.triggers === undefined) !== (v.condition === undefined), {
    message: 'wait_for needs either triggers or a condition',
  })
  .refine((v) => v.onTimeout !== 'end_run' || v.continueOnTimeout === false, {
    message: 'A wait_for that ends the run when its time runs out doesn’t go on',
  })
  .refine((v) => v.condition?.kind !== 'state' || v.condition.forSeconds === undefined, {
    message: 'A wait_for condition holds at once; it takes no forSeconds',
  });
export type HouseWaitForStep = z.infer<typeof HouseWaitForStep>;

/** An `if` step: runs `then` when every check holds, else `else` (when given). */
export interface HouseIfStepOf<S> {
  kind: 'if';
  id?: HouseStepId;
  conditions: HouseAutomationCondition[];
  then: S[];
  else?: S[];
}

/** A `choose` step: runs the steps of the first option whose checks all hold, else `default` (when given). */
export interface HouseChooseStepOf<S> {
  kind: 'choose';
  id?: HouseStepId;
  options: Array<{ conditions: HouseAutomationCondition[]; steps: S[] }>;
  default?: S[];
}

/**
 * A `repeat` step: runs `steps` `count` times, while `while` holds (checked before each round), or until `until`
 * holds (checked after each round). A loop stops the run after `MAX_REPEAT_ROUNDS` rounds; every round's steps count
 * toward the run's step budget.
 */
export interface HouseRepeatStepOf<S> {
  kind: 'repeat';
  id?: HouseStepId;
  count?: number;
  while?: HouseAutomationCondition[];
  until?: HouseAutomationCondition[];
  steps: S[];
}

/** A step without steps inside it, as a named sequence may hold it. */
export type HouseLeafAction =
  | HouseCapabilityAction
  | HouseRunSceneAction
  | HouseHelperAction
  | HouseWaitAction
  | HouseNotifyAction
  | HouseSequenceAction
  | HouseConditionStep
  | HouseWaitForStep;

/** A step of a named sequence: a house action, a check, a wait, or a branch or loop of these. */
export type HouseAutomationAction =
  | HouseLeafAction
  | HouseIfStepOf<HouseAutomationAction>
  | HouseChooseStepOf<HouseAutomationAction>
  | HouseRepeatStepOf<HouseAutomationAction>;

/** A step of a `HouseAutomationProgram`: any sequence step, a foreign step run by the server host, or a branch of these. */
export type HouseAutomationStep =
  | HouseLeafAction
  | HouseForeignStep
  | HouseIfStepOf<HouseAutomationStep>
  | HouseChooseStepOf<HouseAutomationStep>
  | HouseRepeatStepOf<HouseAutomationStep>;

export type HouseIfStep = HouseIfStepOf<HouseAutomationStep>;
export type HouseChooseStep = HouseChooseStepOf<HouseAutomationStep>;
export type HouseRepeatStep = HouseRepeatStepOf<HouseAutomationStep>;
/** The steps that hold other steps. */
export type HouseBlockStep = HouseIfStep | HouseChooseStep | HouseRepeatStep;

const STEP_LEAVES = [
  HouseCapabilityAction,
  HouseRunSceneAction,
  HouseHelperAction,
  HouseWaitAction,
  HouseNotifyAction,
  HouseSequenceAction,
  HouseConditionStep,
  HouseWaitForStep,
] as const;

/**
 * The branch and loop steps whose nested steps are `inner`. Nesting is built level by level up to
 * `MAX_BLOCK_DEPTH`, so a program nested deeper fails to parse instead of recursing without end.
 */
function blockSchemas(inner: z.ZodType) {
  const steps = z.array(inner).min(1).max(MAX_AUTOMATION_ACTIONS);
  const checks = z.array(HouseAutomationCondition).min(1).max(MAX_AUTOMATION_CONDITIONS);
  return [
    z
      .object({
        kind: z.literal('if'),
        id: HouseStepId.optional(),
        conditions: checks,
        // biome-ignore lint/suspicious/noThenProperty: an if's paths are `then` and `else`, as in Home Assistant; it holds steps, never a function
        then: steps,
        else: steps.optional(),
      })
      .strict(),
    z
      .object({
        kind: z.literal('choose'),
        id: HouseStepId.optional(),
        options: z
          .array(z.object({ conditions: checks, steps }).strict())
          .min(1)
          .max(MAX_CHOOSE_OPTIONS),
        default: steps.optional(),
      })
      .strict(),
    z
      .object({
        kind: z.literal('repeat'),
        id: HouseStepId.optional(),
        count: z.number().int().min(1).max(MAX_REPEAT_ROUNDS).optional(),
        while: checks.optional(),
        until: checks.optional(),
        steps,
      })
      .strict()
      .refine(
        (v) =>
          [v.count !== undefined, v.while !== undefined, v.until !== undefined].filter(Boolean).length === 1,
        { message: 'repeat needs exactly one of count, while or until' },
      ),
  ] as const;
}

type StepOptions = Parameters<typeof z.discriminatedUnion>[1];

function stepSchemaAtLevel(level: number, withForeign: boolean): z.ZodType {
  const leaves = withForeign ? [...STEP_LEAVES, HouseForeignStep] : [...STEP_LEAVES];
  const options =
    level >= MAX_BLOCK_DEPTH
      ? leaves
      : [...leaves, ...blockSchemas(stepSchemaAtLevel(level + 1, withForeign))];
  return z.discriminatedUnion('kind', options as unknown as StepOptions);
}

/** A step of a named sequence (no foreign steps), branches and loops included. */
export const HouseAutomationAction = stepSchemaAtLevel(0, false) as z.ZodType<HouseAutomationAction>;

/** A step in a `HouseAutomationProgram`: any house action or a foreign step run by the server host. */
export const HouseAutomationStep = stepSchemaAtLevel(0, true) as z.ZodType<HouseAutomationStep>;

/** True for the steps that hold other steps (`if`, `choose`, `repeat`). */
export function isHouseBlockStep(step: HouseAutomationStep): step is HouseBlockStep {
  return step.kind === 'if' || step.kind === 'choose' || step.kind === 'repeat';
}

/** One list of steps nested in a step, with where it sits (`then`, `options[1].steps`…). */
export interface HouseNestedStepList<S extends HouseAutomationStep = HouseAutomationStep> {
  key: string;
  steps: readonly S[];
}

/** The step lists nested inside a step: an `if`'s two paths, each `choose` option and its default, a `repeat`'s steps. */
export function nestedStepLists<S extends HouseAutomationStep>(step: S): HouseNestedStepList<S>[] {
  const s = step as HouseAutomationStep;
  switch (s.kind) {
    case 'if':
      return [
        { key: 'then', steps: s.then as S[] },
        ...(s.else ? [{ key: 'else', steps: s.else as S[] }] : []),
      ];
    case 'choose':
      return [
        ...s.options.map((o, i) => ({ key: `options[${i}].steps`, steps: o.steps as S[] })),
        ...(s.default ? [{ key: 'default', steps: s.default as S[] }] : []),
      ];
    case 'repeat':
      return [{ key: 'steps', steps: s.steps as S[] }];
    default:
      return [];
  }
}

/** The checks a step makes itself (not those of the steps inside it), with where each sits. */
export function stepOwnConditions(
  step: HouseAutomationStep,
): Array<{ key: string; condition: HouseAutomationCondition }> {
  const list = (key: string, conditions: readonly HouseAutomationCondition[] | undefined) =>
    (conditions ?? []).map((condition, i) => ({ key: `${key}[${i}]`, condition }));
  switch (step.kind) {
    case 'if':
    case 'condition':
      return list('conditions', step.conditions);
    case 'choose':
      return step.options.flatMap((o, i) => list(`options[${i}].conditions`, o.conditions));
    case 'repeat':
      return [...list('while', step.while), ...list('until', step.until)];
    case 'wait_for':
      return step.condition ? [{ key: 'condition', condition: step.condition }] : [];
    default:
      return [];
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Whombat Scene Reference, Named Sequences & House Automation Program / Entry
// ---------------------------------------------------------------------------------------------------------------

export const HouseSceneTargetAction = z
  .object({
    deviceId: HouseDeviceId,
    capabilityId: HouseCapabilityId,
    command: HouseActionCommand,
    durationSeconds: z.number().int().min(1).max(MAX_DURATION_SECONDS).optional(),
  })
  .strict();
export type HouseSceneTargetAction = z.infer<typeof HouseSceneTargetAction>;

export const HouseSceneDefinition = z
  .object({
    id: HouseSceneId,
    name: z.string().trim().min(1).max(120),
    actions: z.array(HouseSceneTargetAction).max(MAX_SCENE_ACTIONS),
  })
  .strict();
export type HouseSceneDefinition = z.infer<typeof HouseSceneDefinition>;

/** A named sequence of house actions (replaces Home Assistant scripts). */
export const HouseSequenceDefinition = z
  .object({
    id: HouseSequenceId,
    name: z.string().trim().min(1).max(120),
    revision: z.number().int().min(1),
    mode: HouseAutomationMode.default('ignore'),
    maxRunsPerHour: z.number().int().min(1).max(MAX_RUNS_PER_HOUR).default(DEFAULT_MAX_RUNS_PER_HOUR),
    steps: z.array(HouseAutomationAction).min(1).max(MAX_AUTOMATION_ACTIONS),
  })
  .strict();
export type HouseSequenceDefinition = z.infer<typeof HouseSequenceDefinition>;

/**
 * The house part of an automation in Whombat's one Automations list.
 * The list row owns `id`, `name`, `enabled`, and the outer definition version; `revision` rises on
 * every edit, toggle, or move so the engine stops older runs at their next step.
 */
export const HouseAutomationProgram = z
  .object({
    revision: z.number().int().min(1),
    triggers: z.array(HouseAutomationTrigger).min(1).max(MAX_AUTOMATION_TRIGGERS),
    conditions: z.array(HouseAutomationCondition).max(MAX_AUTOMATION_CONDITIONS).default([]),
    steps: z.array(HouseAutomationStep).min(1).max(MAX_AUTOMATION_ACTIONS),
    mode: HouseAutomationMode.default('restart'),
    maxRunsPerHour: z.number().int().min(1).max(MAX_RUNS_PER_HOUR).default(DEFAULT_MAX_RUNS_PER_HOUR),
  })
  .strict();
export type HouseAutomationProgram = z.infer<typeof HouseAutomationProgram>;

/** Runtime registration pairing a list row's `id` and `enabled` flag with its `HouseAutomationProgram`. */
export const HouseAutomationEntry = z
  .object({
    id: AutomationId,
    enabled: z.boolean().default(true),
    program: HouseAutomationProgram,
  })
  .strict();
export type HouseAutomationEntry = z.infer<typeof HouseAutomationEntry>;

// ---------------------------------------------------------------------------------------------------------------
// Capability Metadata Descriptor
// ---------------------------------------------------------------------------------------------------------------

export const HouseAutomationCapabilityInfo = z
  .object({
    deviceId: HouseDeviceId,
    capabilityId: HouseCapabilityId,
    deviceName: z.string().min(1).max(120),
    capabilityName: z.string().min(1).max(120),
    roomName: z.string().max(80).nullable().optional(),
    entityId: z.string().max(256).nullable().optional(),
    engine: HouseEngineKind,
    placement: HouseDevicePlacement,
    deviceClass: HouseDeviceClass,
    ownerSetClass: z.boolean(),
    available: z.boolean(),
    readOnly: z.boolean(),
    kind: HouseCapabilityKind,
    seenWith: HouseCapabilityGate,
    actedWith: HouseCapabilityGate,
    meta: HouseCapabilityMeta,
    isWateringValve: z.boolean().optional(),
    wateringMaxRunSeconds: z.number().int().min(1).max(MAX_DURATION_SECONDS).nullable().optional(),
    deviceEnforcesTimeLimit: z.boolean().optional(),
    isSiren: z.boolean().optional(),
    deviceClimateLimits: HouseClimateLimits.nullable().optional(),
    sourceTempUnit: HouseTempUnit.optional(),
  })
  .strict();
export type HouseAutomationCapabilityInfo = z.infer<typeof HouseAutomationCapabilityInfo>;

// ---------------------------------------------------------------------------------------------------------------
// Memoised Structural Validation Helpers
// ---------------------------------------------------------------------------------------------------------------

export type HouseValidationProblemCode =
  | 'condition_depth_exceeded'
  | 'duplicate_step_id'
  | 'sequence_cycle'
  | 'sequence_depth_exceeded'
  | 'expanded_steps_exceeded'
  | 'wait_check_before_steps';

export interface HouseValidationProblem {
  code: HouseValidationProblemCode;
  path: string;
}

/** Measures nesting depth of a condition tree (leaf conditions have depth 1). */
export function conditionDepth(cond: HouseAutomationCondition): number {
  if (cond.kind === 'not') return 1 + conditionDepth(cond.condition);
  if (cond.kind === 'all' || cond.kind === 'any') {
    let max = 0;
    for (const c of cond.conditions) {
      const d = conditionDepth(c);
      if (d > max) max = d;
    }
    return 1 + max;
  }
  return 1;
}

/** True when a check, or one inside it, reads how the run's latest wait ended. */
function readsWait(cond: HouseAutomationCondition): boolean {
  if (cond.kind === 'wait_timed_out') return true;
  if (cond.kind === 'not') return readsWait(cond.condition);
  if (cond.kind === 'all' || cond.kind === 'any') return cond.conditions.some(readsWait);
  return false;
}

/** Calls `visit` for every step of a list and of the lists nested in it, depth first, with its path. */
function walkSteps(
  steps: readonly HouseAutomationStep[],
  prefix: string,
  visit: (step: HouseAutomationStep, path: string) => void,
): void {
  steps.forEach((step, i) => {
    const path = `${prefix}[${i}]`;
    visit(step, path);
    for (const nested of nestedStepLists(step)) walkSteps(nested.steps, `${path}.${nested.key}`, visit);
  });
}

/** Step ids are unique across the whole step tree, and the checks inside steps nest no deeper than top-level ones. */
function checkStepTree(steps: readonly HouseAutomationStep[], prefix: string): HouseValidationProblem[] {
  const seen = new Set<string>();
  const problems: HouseValidationProblem[] = [];
  walkSteps(steps, prefix, (step, path) => {
    if (step.id) {
      if (seen.has(step.id)) problems.push({ code: 'duplicate_step_id', path: `${path}.id` });
      else seen.add(step.id);
    }
    for (const { key, condition } of stepOwnConditions(step)) {
      if (conditionDepth(condition) > MAX_CONDITION_DEPTH) {
        problems.push({ code: 'condition_depth_exceeded', path: `${path}.${key}` });
      }
    }
  });
  return problems;
}

interface SeqMeasure {
  expandedSteps: number;
  /** How deep steps sit below this list, counting both branches and named-sequence calls. */
  maxSubDepth: number;
  hasCycle: boolean;
}

/** How many steps a step stands for: one, plus its nested lists (a counted `repeat` as often as it repeats). */
function addSteps(total: number, more: number): number {
  return Math.min(MAX_EXPANDED_STEPS + 1, total + more);
}

/**
 * Measures a step list's expanded step count, nesting depth and cycles in O(V + E), memoising each named sequence
 * once and capping counts at `MAX_EXPANDED_STEPS + 1` to avoid exponential blowup. `report` hears the first cycle
 * and the first step nested too deep, by path.
 */
function measureSteps(
  steps: readonly HouseAutomationStep[],
  getSequence: (id: HouseSequenceId) => HouseSequenceDefinition | undefined,
  visiting: Set<HouseSequenceId>,
  memo: Map<HouseSequenceId, SeqMeasure>,
  depthAbove: number,
  prefix: string,
  report?: (code: 'sequence_cycle' | 'sequence_depth_exceeded', path: string) => void,
): SeqMeasure {
  let total = 0;
  let maxSubDepth = 0;
  let hasCycle = false;

  steps.forEach((step, i) => {
    const path = `${prefix}[${i}]`;
    if (step.kind === 'sequence') {
      if (visiting.has(step.sequenceId)) {
        hasCycle = true;
        report?.('sequence_cycle', `${path}.sequenceId`);
        return;
      }
      const sub = measureSequence(step.sequenceId, getSequence, visiting, memo);
      if (sub.hasCycle) {
        hasCycle = true;
        report?.('sequence_cycle', `${path}.sequenceId`);
      }
      if (depthAbove + 1 + sub.maxSubDepth > MAX_SEQUENCE_DEPTH) {
        report?.('sequence_depth_exceeded', `${path}.sequenceId`);
      }
      if (sub.maxSubDepth + 1 > maxSubDepth) maxSubDepth = sub.maxSubDepth + 1;
      total = addSteps(total, sub.expandedSteps);
      return;
    }
    const nested = nestedStepLists(step);
    if (nested.length === 0) {
      total = addSteps(total, 1);
      return;
    }
    if (depthAbove + 1 > MAX_SEQUENCE_DEPTH) report?.('sequence_depth_exceeded', path);
    let inner = 0;
    for (const list of nested) {
      const sub = measureSteps(
        list.steps,
        getSequence,
        visiting,
        memo,
        depthAbove + 1,
        `${path}.${list.key}`,
        report,
      );
      if (sub.hasCycle) hasCycle = true;
      if (sub.maxSubDepth + 1 > maxSubDepth) maxSubDepth = sub.maxSubDepth + 1;
      inner = addSteps(inner, sub.expandedSteps);
    }
    const rounds = step.kind === 'repeat' && step.count !== undefined ? step.count : 1;
    total = addSteps(total, addSteps(1, Math.min(MAX_EXPANDED_STEPS + 1, inner * rounds)));
  });

  return { expandedSteps: total, maxSubDepth, hasCycle };
}

function measureSequence(
  seqId: HouseSequenceId,
  getSequence: (id: HouseSequenceId) => HouseSequenceDefinition | undefined,
  visiting: Set<HouseSequenceId>,
  memo: Map<HouseSequenceId, SeqMeasure>,
): SeqMeasure {
  const cached = memo.get(seqId);
  if (cached) return cached;
  if (visiting.has(seqId)) return { expandedSteps: 0, maxSubDepth: 0, hasCycle: true };
  const seq = getSequence(seqId);
  if (!seq) return { expandedSteps: 0, maxSubDepth: 0, hasCycle: false };

  visiting.add(seqId);
  const res = measureSteps(seq.steps, getSequence, visiting, memo, 0, 'steps');
  visiting.delete(seqId);
  // Only memoise acyclic nodes; cycle detection depends on the active call stack.
  if (!res.hasCycle) memo.set(seqId, res);
  return res;
}

function validateStepListGraph(
  steps: readonly HouseAutomationStep[],
  getSequence: (id: HouseSequenceId) => HouseSequenceDefinition | undefined,
  rootSeqId: HouseSequenceId | null,
  prefix: string,
): HouseValidationProblem[] {
  const problems: HouseValidationProblem[] = [];
  const reported = new Set<string>();
  const m = measureSteps(
    steps,
    getSequence,
    new Set<HouseSequenceId>(rootSeqId ? [rootSeqId] : []),
    new Map(),
    rootSeqId ? 1 : 0,
    prefix,
    (code, path) => {
      if (reported.has(code)) return;
      reported.add(code);
      problems.push({ code, path });
    },
  );
  if (m.expandedSteps > MAX_EXPANDED_STEPS) {
    problems.push({ code: 'expanded_steps_exceeded', path: prefix });
  }
  return problems;
}

/** Checks structural constraints of a `HouseAutomationProgram` (depth, unique step ids, cycles, expanded step cap). */
export function validateHouseAutomationStructure(
  program: HouseAutomationProgram,
  getSequence?: (id: HouseSequenceId) => HouseSequenceDefinition | undefined,
): HouseValidationProblem[] {
  const problems: HouseValidationProblem[] = [];
  program.conditions.forEach((c, i) => {
    if (conditionDepth(c) > MAX_CONDITION_DEPTH) {
      problems.push({ code: 'condition_depth_exceeded', path: `conditions[${i}]` });
    }
    // Nothing has waited before the steps start, so such a check could only ever say one thing.
    if (readsWait(c)) problems.push({ code: 'wait_check_before_steps', path: `conditions[${i}]` });
  });
  problems.push(...checkStepTree(program.steps, 'steps'));
  if (getSequence) {
    problems.push(...validateStepListGraph(program.steps, getSequence, null, 'steps'));
  }
  return problems;
}

/** Checks structural constraints of a named sequence (unique step ids, cycles, depth, expanded step cap). */
export function validateHouseSequenceStructure(
  sequence: HouseSequenceDefinition,
  getSequence?: (id: HouseSequenceId) => HouseSequenceDefinition | undefined,
): HouseValidationProblem[] {
  const problems = checkStepTree(sequence.steps, 'steps');
  if (getSequence) {
    problems.push(...validateStepListGraph(sequence.steps, getSequence, sequence.id, 'steps'));
  }
  return problems;
}
