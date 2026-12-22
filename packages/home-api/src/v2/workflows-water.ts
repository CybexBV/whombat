/**
 * Home API 2.33, water: the items of a water setup, as the Home box's water workflows take them, and the rows of its
 * queue, runs, faults and history. Bounds are the Home box's own hard limits.
 *
 * Supplies have an optional meter and pump; zones a valve output and measured feedback (the valve's position, or from
 * 2.43 a flow switch: `workflows-water-flow.ts`); programs run zones from a queue, one zone per supply at a time. A run counts as running only once its feedback, the meter or the pump's power
 * confirms it, and a stop counts only when measured. A missed program slot is recorded, never replayed. The system's
 * mode is not an item: a save leaves it `off`, switching on puts it in rehearsal on simulated equipment, and nothing
 * here can make it act on real valves or pumps.
 */
import { z } from 'zod';
import { DeviceId, deviceOfValue, Name, StateWord, Timestamp, Unit, ValueId } from '../common.js';
import { PersonId } from './people.js';
import { Weekday } from './rules.js';
import { unique, WaterItemId } from './workflows.js';
import { LocalTime, TimeZoneName } from './workflows-climate.js';
import {
  WaterDeviceLimit,
  WaterMainFeedback,
  WaterRainAmount,
  WaterSeason,
} from './workflows-water-parts.js';

/** The Home box's hard bounds of a water setup. */
export const WATER_SETUP_LIMITS = {
  zones: 24,
  supplies: 4,
  programs: 8,
  programSteps: 24,
  interlocks: 16,
  interlockStates: 16,
  /** One zone's run, from the open command to the stop: no setup, program or person may exceed it. */
  zoneRunS: { min: 30, max: 7_200 },
  /** A zone's watering in one local day, all sources together. */
  zoneDailyS: { min: 30, max: 14_400 },
  pumpRunS: { min: 60, max: 7_200 },
  pumpRestS: { min: 0, max: 3_600 },
  manualHoldS: { min: 0, max: 86_400 },
  feedbackTimeoutS: { min: 5, max: 300 },
  stopConfirmS: { min: 10, max: 900 },
  readingMaxAgeS: { min: 5, max: 7_200 },
  meterWindowS: { min: 10, max: 900 },
  queueTtlMinutes: { min: 5, max: 720 },
  catchUpMinutes: { min: 1, max: 180 },
  activeZones: 4,
  /** Zone runs waiting at once, and holds at once and how long one lasts. */
  queue: 32,
  holds: 32,
  holdMaxS: 7 * 86_400,
} as const;

const L = WATER_SETUP_LIMITS;
const whole = (r: { readonly min: number; readonly max: number }) => z.int().min(r.min).max(r.max);
const Age = whole(L.readingMaxAgeS);
/** A name the owner gives: at most 60 characters, as the Home box keeps it. */
const WaterName = Name.max(60);

/* Equipment ------------------------------------------------------------------------------------------------------- */

/** A valve or pump output: the value a command writes, `switch` (on is open or running) or `valve` (100 % or 0 %). */
export const WaterOutput = z
  .strictObject({ deviceId: DeviceId, valueId: ValueId, operation: z.enum(['switch', 'valve']) })
  .refine((o) => deviceOfValue(o.valueId) === o.deviceId, 'a value of its device');
export type WaterOutput = z.infer<typeof WaterOutput>;

/** A cumulative water meter (`m³`): it measures flow while watering and proves a stop. */
export const WaterMeter = z.strictObject({
  valueId: ValueId,
  maxAgeS: Age,
  /** Litres that must pass within the feedback timeout, and within each window while running. */
  confirmLitres: z.number().min(0.5).max(500),
  windowS: whole(L.meterWindowS),
  /** More than this is a burst pipe or an open hose: stop and latch the supply. */
  maxLitresPerMinute: z.number().min(1).max(1_000),
  /** At most this many litres over `stopWindowS` for a stop to count as measured. */
  leakLitres: z.number().min(0).max(50),
  stopWindowS: whole(L.meterWindowS),
});

/** A pump's measured power (`W`), separate from its relay. */
const PumpPower = z
  .strictObject({
    valueId: ValueId,
    runningMinW: z.number().min(1).max(20_000),
    stoppedMaxW: z.number().min(0).max(20_000),
    maxAgeS: Age,
  })
  .refine((p) => p.stoppedMaxW < p.runningMinW, 'stopped below running');

export const WaterPump = z.strictObject({
  output: WaterOutput,
  power: PumpPower.nullable(),
  /** The pump timeout: the longest continuous run, whoever started it. */
  maxRunS: whole(L.pumpRunS),
  minRestS: whole(L.pumpRestS),
  /** From 2.58, how the pump stops by itself without Home. */
  deviceLimit: WaterDeviceLimit.optional(),
});

/** A supply: mains water (no pump) or a pump, with or without a meter. */
export const WaterSupply = z.strictObject({
  id: WaterItemId,
  name: WaterName,
  meter: WaterMeter.nullable(),
  pump: WaterPump.nullable(),
  /**
   * From 2.58, a main valve behind every zone of this supply: it opens after the zone's valve and before the pump, and
   * closes when a zone's valve won't. Its feedback is a value of its own.
   */
  mainValve: z
    .strictObject({
      output: WaterOutput,
      feedback: WaterMainFeedback,
      deviceLimit: WaterDeviceLimit.optional(),
    })
    .optional(),
});
export type WaterSupply = z.infer<typeof WaterSupply>;

/**
 * A zone's own measured feedback: another value than its output. It measures the valve's position unless it says
 * `measures: 'flow'` (Home API 2.43): a flow switch, which on a supply with a pump shows water only once the pump runs.
 * Left out, it is the valve's position, so a setup that never names it reads, saves and digests as before.
 */
export const WaterZoneFeedback = z.strictObject({
  valueId: ValueId,
  reading: z.enum(['on', 'open']),
  maxAgeS: Age,
  measures: z.literal('flow').optional(),
});
export type WaterZoneFeedback = z.infer<typeof WaterZoneFeedback>;

export const WaterZone = z
  .strictObject({
    id: WaterItemId,
    name: WaterName,
    supplyId: WaterItemId,
    output: WaterOutput,
    feedback: WaterZoneFeedback.nullable(),
    maxRunS: whole(L.zoneRunS),
    maxDailyS: whole(L.zoneDailyS),
    /** How long a person's own change of the valve holds automatic watering off. */
    manualHoldS: whole(L.manualHoldS),
    /** From 2.58, how the valve closes by itself without Home. */
    deviceLimit: WaterDeviceLimit.optional(),
  })
  .refine(
    (zone) => zone.feedback === null || zone.feedback.valueId !== zone.output.valueId,
    'feedback of its own',
  );
export type WaterZone = z.infer<typeof WaterZone>;

/* Programs, guards, interlocks, alerts, settings ------------------------------------------------------------------ */

export const WaterProgram = z.strictObject({
  id: WaterItemId,
  name: WaterName,
  enabled: z.boolean(),
  days: z.array(Weekday).min(1).max(7).refine(unique, 'each day once'),
  startAt: LocalTime,
  /** Past this many minutes after the start a program that has not started is missed, never replayed. */
  catchUpMinutes: whole(L.catchUpMinutes),
  skipWhenRain: z.boolean(),
  /** From 2.58, its own part of the year, inside the system's. */
  season: WaterSeason.optional(),
  steps: z
    .array(z.strictObject({ zoneId: WaterItemId, seconds: whole(L.zoneRunS) }))
    .min(1)
    .max(L.programSteps),
});
export type WaterProgram = z.infer<typeof WaterProgram>;

export const WaterFrost = z.strictObject({
  /** No watering at or below this outdoor temperature. */
  minOutdoorC: z.number().min(0).max(15),
  localValueId: ValueId.nullable(),
  localMaxAgeS: Age,
  /** A local sensor and the weather feed further apart than this contradict each other: no watering. */
  maxDisagreementC: z.number().min(1).max(15),
  /** Also refuse when the forecast reaches the limit within this many hours (0: the reading now only). */
  forecastHours: z.int().min(0).max(24),
});

export const WaterRain = z.strictObject({
  sensor: z
    .strictObject({ valueId: ValueId, reading: z.enum(['on', 'open', 'mm/h']), maxAgeS: Age })
    .nullable(),
  useWeather: z.boolean(),
  whenUnknown: z.enum(['water', 'skip']),
  /** From 2.58, skip by the amount of rain, not only while it rains. */
  amount: WaterRainAmount.optional(),
});

/** When an interlock is active. A missing, stale or wrong-kind reading counts as active too. */
export const WaterInterlockWhen = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('on'), on: z.boolean() }),
  z.strictObject({ kind: z.literal('open'), open: z.boolean() }),
  z.strictObject({ kind: z.literal('above'), value: z.number().min(-1e6).max(1e6), unit: Unit }),
  z.strictObject({ kind: z.literal('below'), value: z.number().min(-1e6).max(1e6), unit: Unit }),
  z.strictObject({
    kind: z.literal('state'),
    states: z.array(StateWord).min(1).max(L.interlockStates).refine(unique, 'each once'),
  }),
]);

/** A leak sensor, a low tank or a wet-soil switch: only the zones and supplies it names are blocked or stopped. */
export const WaterInterlock = z
  .strictObject({
    id: WaterItemId,
    name: WaterName,
    valueId: ValueId,
    when: WaterInterlockWhen,
    maxAgeS: Age,
    scope: z.strictObject({
      zones: z.array(WaterItemId).max(L.zones).refine(unique, 'each once'),
      supplies: z.array(WaterItemId).max(L.supplies).refine(unique, 'each once'),
    }),
    effect: z.enum(['block_start', 'stop']),
  })
  .refine((i) => i.scope.zones.length + i.scope.supplies.length > 0, 'names what it blocks');
export type WaterInterlock = z.infer<typeof WaterInterlock>;

export const WaterAlerts = z.strictObject({
  minRole: z.enum(['admin', 'owner']),
  breakThroughQuiet: z.boolean(),
  /** In rehearsal, alerts are recorded only, or sent marked as a rehearsal. */
  rehearsal: z.enum(['record', 'send']),
});

/** The system: its id and name, time zone and timings. Its mode is never set here. */
export const WaterSettings = z.strictObject({
  id: WaterItemId,
  name: WaterName,
  timeZone: TimeZoneName,
  feedbackTimeoutS: whole(L.feedbackTimeoutS),
  stopConfirmS: whole(L.stopConfirmS),
  maxActiveZones: z.int().min(1).max(L.activeZones),
  queueTtlMinutes: whole(L.queueTtlMinutes),
});

/* Items of a draft ------------------------------------------------------------------------------------------------ */

export const WATER_LIST_SECTIONS = ['supply', 'zone', 'program', 'interlock'] as const;
export const WATER_SINGLE_SECTIONS = ['frost', 'rain', 'alerts', 'settings', 'season'] as const;

export const WaterSetupItem = z.discriminatedUnion('section', [
  z.strictObject({ section: z.literal('supply'), item: WaterSupply }),
  z.strictObject({ section: z.literal('zone'), item: WaterZone }),
  z.strictObject({ section: z.literal('program'), item: WaterProgram }),
  z.strictObject({ section: z.literal('interlock'), item: WaterInterlock }),
  z.strictObject({ section: z.literal('frost'), item: WaterFrost }),
  z.strictObject({ section: z.literal('rain'), item: WaterRain }),
  z.strictObject({ section: z.literal('alerts'), item: WaterAlerts }),
  z.strictObject({ section: z.literal('settings'), item: WaterSettings }),
  z.strictObject({ section: z.literal('season'), item: WaterSeason }),
]);
export type WaterSetupItem = z.infer<typeof WaterSetupItem>;

/** Items of a list come out, and from 2.58 the season; the guards, alerts and settings are replaced, never removed. */
export const WaterSetupRemove = z.union([
  z.strictObject({ section: z.enum(WATER_LIST_SECTIONS), id: WaterItemId }),
  z.strictObject({ section: z.literal('season') }),
]);
export type WaterSetupRemove = z.infer<typeof WaterSetupRemove>;

export const WATER_SECTION_MAX = {
  supply: L.supplies,
  zone: L.zones,
  program: L.programs,
  interlock: L.interlocks,
} as const satisfies Record<(typeof WATER_LIST_SECTIONS)[number], number>;

/* Status rows ----------------------------------------------------------------------------------------------------- */

/** The Home box's id of a queued or running zone run. */
export const WaterRunId = z.string().regex(/^[a-z0-9]{1,13}-[a-f0-9]{8}$/);
export type WaterRunId = z.infer<typeof WaterRunId>;

/** What a water fault is about: a zone, a supply or the whole system. */
export const WaterScope = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('zone'), id: WaterItemId }),
  z.strictObject({ kind: z.literal('supply'), id: WaterItemId }),
  z.strictObject({ kind: z.literal('system') }),
]);
export type WaterScope = z.infer<typeof WaterScope>;

export const WATER_FAULT_KINDS = [
  'feedback_lost',
  'stop_unconfirmed',
  'pump_timeout',
  'excess_flow',
  'interrupted',
  'inputs_unusable',
  'start_uncertain',
  'state_unreadable',
  'system_unreadable',
] as const;
export const WaterFaultKind = z.enum(WATER_FAULT_KINDS);
export type WaterFaultKind = z.infer<typeof WaterFaultKind>;

/** A fault's id: its kind and scope, one per kind and scope. */
export const WaterFaultId = z
  .string()
  .regex(/^[a-z_]{1,24}\.(?:system|(?:zone|supply):[a-z][a-z0-9-]{0,23})$/);
export type WaterFaultId = z.infer<typeof WaterFaultId>;

/** One zone run waiting its turn: dropped when its time to wait (`queueTtlMinutes`) is over, never kept. */
export const WaterQueueRow = z.strictObject({
  entry: WaterRunId,
  zone: WaterItemId,
  supply: WaterItemId,
  seconds: whole(L.zoneRunS),
  source: z.enum(['program', 'manual']),
  program: WaterItemId.nullable(),
  /** Who asked for a manual run; null for a program's. */
  by: PersonId.nullable(),
  queued: Timestamp,
});
export type WaterQueueRow = z.infer<typeof WaterQueueRow>;

export const WATER_STOP_REASONS = [
  'completed',
  'hard_limit',
  'daily_limit',
  'pump_timeout',
  'feedback_lost',
  'excess_flow',
  'manual_override',
  'owner_hold',
  'owner_stop',
  'interlock',
  'frost',
  'inputs_unusable',
  'cross_zone_interference',
  'power_return',
  'mode_off',
  'config_changed',
  'fault',
  'start_refused',
  'start_uncertain',
] as const;
export const WaterStopReason = z.enum(WATER_STOP_REASONS);

/** A run under way: a rehearsal, or from 2.58 a real one on a box that went live (`workflows.live`). */
export const WaterRunRow = z.strictObject({
  run: WaterRunId,
  zone: WaterItemId,
  phase: z.enum(['opening', 'pump_starting', 'running', 'stopping']),
  stopReason: WaterStopReason.nullable(),
  simulated: z.boolean(),
});
export type WaterRunRow = z.infer<typeof WaterRunRow>;

/** A fault: latched ones wait for a person to look at the equipment and clear them. The box's text never comes. */
export const WaterFaultRow = z
  .strictObject({
    fault: WaterFaultId,
    kind: WaterFaultKind,
    scope: WaterScope,
    latched: z.boolean(),
    opened: Timestamp,
  })
  .refine(
    (f) => f.fault === `${f.kind}.${f.scope.kind === 'system' ? 'system' : `${f.scope.kind}:${f.scope.id}`}`,
    'its own kind and scope',
  );
export type WaterFaultRow = z.infer<typeof WaterFaultRow>;

/** How a run, a program slot or a request ended, and why (a word the apps' catalogs say). */
export const WaterHistoryRow = z.strictObject({
  at: Timestamp,
  run: WaterRunId.nullable(),
  zone: WaterItemId.nullable(),
  program: WaterItemId.nullable(),
  source: z.enum(['program', 'manual', 'system']),
  outcome: z.enum(['completed', 'stopped', 'stop_unconfirmed', 'refused', 'skipped', 'missed']),
  reason: StateWord,
  ranS: z.int().min(0).max(L.zoneRunS.max),
  simulated: z.boolean(),
});
export type WaterHistoryRow = z.infer<typeof WaterHistoryRow>;
