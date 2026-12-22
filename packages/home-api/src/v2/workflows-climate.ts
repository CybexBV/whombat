/**
 * Home API 2.33, climate: the items of a climate setup, as the Home box's climate workflows take them, and the rows its
 * status answers. Bounds are the Home box's own hard limits; its checks may only narrow them, and what crosses items
 * (a circuit's source, a valve used twice, one writer per output) the box answers as issues of the preview
 * (`workflows-setup.ts`), never by guessing.
 *
 * Equipment is described by role: a `valve` Home opens to a percentage, a `source` (boiler, heat pump or chiller) and a
 * `circulator` switched on and off, a ventilation `fan` set to a level. Each names the value Home writes and the value
 * that measures what it really did; a source starts only on a measured open path, and stops are measured.
 */
import { z } from 'zod';
import { DeviceId, deviceOfValue, StateWord, Timestamp, Unit, ValueId } from '../common.js';
import { HomeRole } from './people.js';
import { ClimateItemId, unique } from './workflows.js';
import {
  CLIMATE_READY_LIMITS,
  ClimateChangeover,
  ClimateEnergyOffset,
  ClimateGroup,
  ClimateSchedule,
  ClimateSupplyWater,
  ClimateTarget,
  LocalTime,
  TimeZoneName,
} from './workflows-climate-parts.js';

export { LocalTime, TimeZoneName } from './workflows-climate-parts.js';

/** The Home box's hard bounds of a climate setup. */
export const CLIMATE_SETUP_LIMITS = {
  zones: 12,
  equipment: 48,
  circuits: 4,
  valvesPerZone: 4,
  temperaturesPerZone: 3,
  interlocks: 16,
  interlockTargets: 16,
  interlockStates: 8,
  ventilationHumidity: 8,
  ventilationStages: 5,
  comfortC: { min: 10, max: 28 },
  hysteresisC: { min: 0.2, max: 3 },
  frostC: { min: 3, max: 12 },
  overheatC: { min: 24, max: 35 },
  dewMarginC: { min: 1, max: 6 },
  maxSpreadC: { min: 0.5, max: 6 },
  sensorMaxAgeS: { min: 60, max: 3_600 },
  feedbackTimeoutS: { min: 10, max: 900 },
  minRunS: { min: 0, max: 3_600 },
  minOffS: { min: 60, max: 3_600 },
  maxStartsPerHour: { min: 1, max: 12 },
  runOnS: { min: 0, max: 900 },
  overrideHoldS: { min: 300, max: 86_400 },
  exerciseEveryDays: { min: 1, max: 31 },
  exerciseDurationS: { min: 60, max: 900 },
  stageDwellS: { min: 60, max: 3_600 },
  humidityPct: { min: 20, max: 95 },
  outdoorFrostC: { min: -15, max: 5 },
  alertExpiresS: { min: 60, max: 86_400 },
  commandsPerTick: { min: 1, max: 12 },
  /** The longest override a person sets on one piece of equipment. */
  overrideMaxS: 86_400,
} as const;

const L = CLIMATE_SETUP_LIMITS;
const RL = CLIMATE_READY_LIMITS;
/** From 2.57, a name for the apps to say instead of the id. */
const ClimateName = z.string().trim().min(1).max(60).optional();
const range = (r: { readonly min: number; readonly max: number }) => z.number().min(r.min).max(r.max);
const whole = (r: { readonly min: number; readonly max: number }) => z.int().min(r.min).max(r.max);
const Ids = (max: number, min = 1) => z.array(ClimateItemId).min(min).max(max).refine(unique, 'each once');
const Values = (max: number, min = 1) => z.array(ValueId).min(min).max(max).refine(unique, 'each once');

/* Equipment ------------------------------------------------------------------------------------------------------- */

/** From 2.57 also `selector`: what Home switches to change a circuit over. */
export const CLIMATE_ROLES = ['valve', 'source', 'circulator', 'fan', 'selector'] as const;
export const ClimateRole = z.enum(CLIMATE_ROLES);
export type ClimateRole = z.infer<typeof ClimateRole>;

const equipmentBase = {
  id: ClimateItemId,
  name: ClimateName,
  deviceId: DeviceId,
  /** The value Home writes: a write target of the device. */
  valueId: ValueId,
  /** The value that measures the result: the same only when its profile reads it back independently. */
  feedbackValueId: ValueId,
  feedbackTimeoutS: range(L.feedbackTimeoutS),
};

export const ClimateEquipment = z
  .discriminatedUnion('role', [
    z
      .strictObject({
        ...equipmentBase,
        role: z.literal('valve'),
        openPercent: z.int().min(10).max(100),
        /** Measured at or above this it is open (a flow path); at or below `closedMaxPercent` closed. */
        openMinPercent: z.int().min(5).max(100),
        closedMaxPercent: z.int().min(0).max(5),
        /**
         * From 2.57, a valve head Home only switches on and off (a relay with a thermal head). Its feedback is then the
         * relay's own contact, never the valve: it counts as open once that has been on for `travelS`, and as closed
         * once off for as long.
         */
        drive: z.strictObject({ by: z.literal('switch'), travelS: whole(RL.travelS) }).optional(),
      })
      .refine((v) => v.openMinPercent <= v.openPercent, 'counts as open at most where it opens'),
    z.strictObject({
      ...equipmentBase,
      role: z.literal('source'),
      minRunS: whole(L.minRunS),
      minOffS: whole(L.minOffS),
      maxStartsPerHour: whole(L.maxStartsPerHour),
      /**
       * From 2.57, what protects the source by itself with Home off, as the installer says: its high limit, no flow,
       * condensation, frost. The box asks a check of each before real use.
       */
      protects: z
        .array(z.enum(['high_limit', 'no_flow', 'condensation', 'frost']))
        .max(4)
        .refine(unique, 'each once')
        .optional(),
    }),
    /** From 2.57. A KNX heat/cool object (`heat_cool`), or a switch whose on means `coolingWhenOn`. */
    z.strictObject({
      ...equipmentBase,
      role: z.literal('selector'),
      write: z.discriminatedUnion('as', [
        z.strictObject({ as: z.literal('heat_cool') }),
        z.strictObject({ as: z.literal('switch'), coolingWhenOn: z.boolean() }),
      ]),
    }),
    z.strictObject({ ...equipmentBase, role: z.literal('circulator'), runOnS: whole(L.runOnS) }),
    z.strictObject({ ...equipmentBase, role: z.literal('fan'), tolerancePercent: z.int().min(0).max(10) }),
  ])
  .refine((e) => deviceOfValue(e.valueId) === e.deviceId, 'a value of its device');
export type ClimateEquipment = z.infer<typeof ClimateEquipment>;

/* Circuits and zones ---------------------------------------------------------------------------------------------- */

/**
 * A circuit heats, cools, or from 2.57 changes over between the two. At any moment it does one: a zone that wants the
 * other waits instead of receiving the wrong water.
 */
export const ClimateCircuit = z
  .strictObject({
    id: ClimateItemId,
    name: ClimateName,
    mode: z.enum(['heating', 'cooling', 'changeover']),
    source: ClimateItemId,
    circulator: ClimateItemId.nullable(),
    maxValvesMoving: z.int().min(1).max(4),
    changeover: ClimateChangeover.optional(),
    supply: ClimateSupplyWater.optional(),
    /** Valves that must be measured open before the source starts, and below which it stops first. Left out: one. */
    minOpenValves: whole(RL.minOpenValves).optional(),
  })
  .refine((c) => (c.mode === 'changeover') === (c.changeover !== undefined), 'how it changes over');
export type ClimateCircuit = z.infer<typeof ClimateCircuit>;

const ZoneHeating = z
  .strictObject({
    circuit: ClimateItemId,
    valves: Ids(L.valvesPerZone),
    comfortC: range(L.comfortC),
    hysteresisC: range(L.hysteresisC),
    /** The coldest fresh reading at or below this heats, whatever comfort asks. */
    frostC: range(L.frostC),
    /** The warmest fresh reading at or above this stops heating, protectively. */
    overheatC: range(L.overheatC),
    /** From 2.57, the floor's own limit: at or above it on the zone's `surface` heating stops, protectively. */
    maxSurfaceC: range(RL.maxSurfaceC).optional(),
  })
  .refine((h) => h.frostC + 1 <= h.comfortC - h.hysteresisC / 2, 'frost at least 1 °C below comfort')
  .refine((h) => h.overheatC >= h.comfortC + h.hysteresisC / 2 + 1, 'overheat at least 1 °C above comfort');

const ZoneCooling = z.strictObject({
  circuit: ClimateItemId,
  valves: Ids(L.valvesPerZone),
  comfortC: range(L.comfortC),
  hysteresisC: range(L.hysteresisC),
  /** The surface stays this far above the dew point; one degree more to resume. */
  dewMarginC: range(L.dewMarginC),
});

export const ClimateZone = z
  .strictObject({
    id: ClimateItemId,
    name: ClimateName,
    temperatures: Values(L.temperaturesPerZone),
    humidity: ValueId.nullable(),
    /** The surface that can condense: a floor, a ceiling panel or the supply pipe. */
    surface: ValueId.nullable(),
    maxSpreadC: range(L.maxSpreadC),
    heating: ZoneHeating.nullable(),
    cooling: ZoneCooling.nullable(),
    target: ClimateTarget.optional(),
  })
  .refine((zone) => zone.heating !== null || zone.cooling !== null, 'heats or cools')
  .refine(
    (zone) => zone.cooling === null || (zone.humidity !== null && zone.surface !== null),
    'cooling needs humidity and a surface for dew point protection',
  )
  .refine(
    (zone) => zone.heating?.maxSurfaceC === undefined || zone.surface !== null,
    'a floor limit needs its surface',
  )
  .refine(
    ({ heating: h, cooling: c }) =>
      h === null || c === null || h.comfortC + h.hysteresisC / 2 + 1 <= c.comfortC - c.hysteresisC / 2,
    'a dead band of at least 1 °C between heating and cooling',
  );
export type ClimateZone = z.infer<typeof ClimateZone>;

/* Ventilation, interlocks, exercise, alerts, settings ------------------------------------------------------------- */

/** A ventilation stage: its level, and the humidity that steps up to it and back down (unused for stage 0). */
const Stage = z.strictObject({
  levelPercent: z.int().min(0).max(100),
  upPct: range(L.humidityPct),
  downPct: range(L.humidityPct),
});

export const ClimateVentilation = z
  .strictObject({
    fan: ClimateItemId,
    humidity: Values(L.ventilationHumidity),
    stages: z.array(Stage).min(2).max(L.ventilationStages),
    /** The stage held when humidity is unknown or contradictory. */
    baseStage: z
      .int()
      .min(0)
      .max(L.ventilationStages - 1),
    stageDwellS: whole(L.stageDwellS),
    /** A local outdoor sensor, preferred over the weather feed. */
    outdoor: ValueId.nullable(),
    frostOutdoorC: range(L.outdoorFrostC),
    frostMaxStage: z
      .int()
      .min(0)
      .max(L.ventilationStages - 1),
  })
  .refine(
    (v) =>
      v.stages.every(
        (s, i) =>
          i === 0 ||
          (s.levelPercent > (v.stages[i - 1]?.levelPercent ?? 0) &&
            (i === 1 || s.upPct > (v.stages[i - 1]?.upPct ?? 0))),
      ),
    'stages rise',
  )
  .refine((v) => v.stages.every((s, i) => i === 0 || s.downPct < s.upPct), 'down below up, above stage 0')
  .refine((v) => v.baseStage < v.stages.length && v.frostMaxStage < v.stages.length, 'stages it has')
  .refine((v) => v.frostMaxStage >= v.baseStage, 'the frost cap not below the base stage');
export type ClimateVentilation = z.infer<typeof ClimateVentilation>;

/** When an interlock is active. A missing, stale or wrong-kind reading counts as active too. */
export const ClimateInterlockWhen = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('open'), open: z.boolean() }),
  z.strictObject({ kind: z.literal('on'), on: z.boolean() }),
  z.strictObject({
    kind: z.literal('state'),
    states: z.array(StateWord).min(1).max(L.interlockStates).refine(unique, 'each once'),
  }),
  z.strictObject({ kind: z.literal('above'), value: z.number().min(-1e6).max(1e6), unit: Unit }),
  z.strictObject({ kind: z.literal('below'), value: z.number().min(-1e6).max(1e6), unit: Unit }),
]);

/**
 * An interlock acts only on the equipment it names: `block` sends it nothing at all, leaving it to its own protection;
 * `stop` drives it to its safe stop (closed, off, level 0) and then sends nothing else.
 */
export const ClimateInterlock = z.strictObject({
  id: ClimateItemId,
  valueId: ValueId,
  when: ClimateInterlockWhen,
  /** Also expire a reading older than this; null keeps the device's own. */
  maxAgeS: z.int().min(60).max(86_400).nullable(),
  appliesTo: Ids(L.interlockTargets),
  effect: z.enum(['block', 'stop']),
});
export type ClimateInterlock = z.infer<typeof ClimateInterlock>;

export const ClimateExercise = z.strictObject({
  everyDays: whole(L.exerciseEveryDays),
  at: LocalTime,
  timeZone: TimeZoneName,
  durationS: whole(L.exerciseDurationS),
});
export type ClimateExercise = z.infer<typeof ClimateExercise>;

export const ClimateAlerts = z.strictObject({
  audience: z.union([
    z.strictObject({ everyone: z.literal(true) }),
    z.strictObject({ roles: z.array(HomeRole).min(1).max(3).refine(unique, 'each once') }),
  ]),
  minRole: HomeRole,
  expiresInS: whole(L.alertExpiresS),
});
export type ClimateAlerts = z.infer<typeof ClimateAlerts>;

export const ClimateSettings = z.strictObject({
  /** Read the weather feed for frost anticipation and the ventilation frost cap, when one is granted to climate. */
  useWeather: z.boolean(),
  sensorMaxAgeS: whole(L.sensorMaxAgeS),
  overrideHoldS: whole(L.overrideHoldS),
  commandsPerTick: whole(L.commandsPerTick),
  /** From 2.57, a local outdoor sensor for frost and the changeover, whether or not the home has ventilation. */
  outdoor: ValueId.optional(),
  /** From 2.57, how far the energy manager may move set temperatures. Left out: not at all. */
  energyOffset: ClimateEnergyOffset.optional(),
});
export type ClimateSettings = z.infer<typeof ClimateSettings>;

/* Items of a draft ------------------------------------------------------------------------------------------------ */

/** The sections of a climate setup: lists of items with ids, and single items. */
export const CLIMATE_LIST_SECTIONS = [
  'equipment',
  'circuit',
  'zone',
  'interlock',
  'group',
  'schedule',
] as const;
export const CLIMATE_SINGLE_SECTIONS = ['ventilation', 'exercise', 'alerts', 'settings'] as const;

/** One item put into a climate draft: it replaces the item of the same section and id, or adds it. */
export const ClimateSetupItem = z.discriminatedUnion('section', [
  z.strictObject({ section: z.literal('equipment'), item: ClimateEquipment }),
  z.strictObject({ section: z.literal('circuit'), item: ClimateCircuit }),
  z.strictObject({ section: z.literal('zone'), item: ClimateZone }),
  z.strictObject({ section: z.literal('interlock'), item: ClimateInterlock }),
  z.strictObject({ section: z.literal('group'), item: ClimateGroup }),
  z.strictObject({ section: z.literal('schedule'), item: ClimateSchedule }),
  z.strictObject({ section: z.literal('ventilation'), item: ClimateVentilation }),
  z.strictObject({ section: z.literal('exercise'), item: ClimateExercise }),
  z.strictObject({ section: z.literal('alerts'), item: ClimateAlerts }),
  z.strictObject({ section: z.literal('settings'), item: ClimateSettings }),
]);
export type ClimateSetupItem = z.infer<typeof ClimateSetupItem>;

/** What a climate draft may take out: an item of a list by its id, or ventilation, the exercise or alerts. */
export const ClimateSetupRemove = z.discriminatedUnion('section', [
  z.strictObject({ section: z.enum(CLIMATE_LIST_SECTIONS), id: ClimateItemId }),
  z.strictObject({ section: z.enum(['ventilation', 'exercise', 'alerts']) }),
]);
export type ClimateSetupRemove = z.infer<typeof ClimateSetupRemove>;

/** How many items each list section holds at most. */
export const CLIMATE_SECTION_MAX = {
  equipment: L.equipment,
  circuit: L.circuits,
  zone: L.zones,
  interlock: L.interlocks,
  group: RL.groups,
  schedule: RL.schedules,
} as const satisfies Record<(typeof CLIMATE_LIST_SECTIONS)[number], number>;

/* Status rows ----------------------------------------------------------------------------------------------------- */

/** How a zone's readings stand: all usable, some, contradicting each other (beyond `maxSpreadC`), or none. */
export const ClimateSensors = z.enum(['ok', 'partial', 'contradictory', 'unknown']);

/** One zone at the last step: whether it heats or cools now and which protections act. No reading history. */
export const ClimateZoneRow = z.strictObject({
  zone: ClimateItemId,
  sensors: ClimateSensors,
  heat: z.boolean(),
  cool: z.boolean(),
  frost: z.boolean(),
  overheat: z.boolean(),
  /** Cooling held back by the dew point. */
  dewBlocked: z.boolean(),
});
export type ClimateZoneRow = z.infer<typeof ClimateZoneRow>;

/**
 * One piece of equipment: what Home last stood by (`target`), whether its feedback shows it (`confirmed`), is still
 * awaited (`pending`), never came (`lost`), or Home asks nothing of it (`idle`); a person's override or a change by
 * hand that holds it, and until when; and the interlock acting on it, if any.
 */
export const ClimateEquipmentRow = z
  .strictObject({
    equipment: ClimateItemId,
    role: ClimateRole,
    status: z.enum(['idle', 'pending', 'confirmed', 'lost']),
    /** A selector's target is whether it is told to cool. */
    target: z.union([z.boolean(), z.number().min(0).max(100)]).nullable(),
    protective: z.boolean(),
    override: z.strictObject({ by: z.enum(['person', 'hand']), until: Timestamp }).nullable(),
    interlock: z.enum(['none', 'block', 'stop']),
  })
  .refine((e) => e.status === 'idle' || e.target !== null, 'a command it stands by')
  .refine(
    (e) => e.target === null || (typeof e.target === 'number') === (e.role === 'valve' || e.role === 'fan'),
    'a level for valves and fans, on or off for the rest',
  );
export type ClimateEquipmentRow = z.infer<typeof ClimateEquipmentRow>;

/** Why climate sent, or would have sent, a command: as the Home box's planner says it. */
export const CLIMATE_REASONS = [
  'comfort_heat',
  'comfort_cool',
  'no_demand',
  'frost',
  'condensation',
  'overheat',
  'dead_head',
  'interlock_stop',
  'stop_retry',
  'sequence',
  'run_on',
  'exercise_open',
  'exercise_close',
  'ventilation_stage',
  'ventilation_frost',
  // From 2.57: reasons are words an app may not know, so an older one says them as they come.
  'changeover',
  'mode_unknown',
  'floor_limit',
  'pipe_condensation',
] as const;
export const ClimateReason = z.enum(CLIMATE_REASONS);
export type ClimateReason = z.infer<typeof ClimateReason>;
