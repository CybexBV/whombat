/**
 * Home API 2.56 (HOM-327). The energy manager works for any home: which equipment does what (`energy.setup`), the
 * home's limits, what Home may do by itself, and what it does now and why (`energy.now`).
 *
 * A role is filled by a device's values and commands, never by its brand. The Home box suggests, the owner decides.
 * Home does nothing with a role until its readings were checked, and nothing with a function until all it needs is
 * there: `missing` says what. No limit has a default: a limit nobody gave is null, and what needs it stays off.
 *
 * Reading never steers. `energy.setup.save` keeps the owner's setup and sends nothing. Only `energy.setup.test` lets a
 * device do something at once: for the owner, on the home network, one device at a time.
 */
import { z } from 'zod';
import {
  ActionPermission,
  Count,
  DeviceId,
  deviceOfValue,
  KilowattHours,
  Name,
  Percent,
  RuleId,
  StateWord,
  Timestamp,
  Unit,
  ValueId,
  Watts,
} from '../common.js';
import { type HomeCallSpec, read } from './call-spec.js';
import type { HomeRole } from './people.js';
import { fitsHomePage } from './targets.js';
import type { HomeRoute } from './tunnel.js';

export const HOME_ENERGY_SETUP_MINOR = 56;

/** Testing makes a device do something, so someone has to be there to see it. */
export const ENERGY_TEST_ROUTES = ['home_network'] as const satisfies readonly HomeRoute[];
export function energyTestRouteAllowed(route: HomeRoute): boolean {
  return (ENERGY_TEST_ROUTES as readonly HomeRoute[]).includes(route);
}

/* Roles and equipment -------------------------------------------------------------------------------------------- */

/**
 * What equipment can be to the energy manager. One device may have several (an ESS is often meter, battery and solar at
 * once) and a role may have several devices, except `grid_meter`: a home has one connection.
 */
export const ENERGY_UNIT_ROLES = [
  'grid_meter',
  'solar',
  'battery',
  'car_charger',
  'hot_water',
  'heat_pump',
  'air',
] as const;
export const EnergyUnitRole = z.enum(ENERGY_UNIT_ROLES);
export type EnergyUnitRole = z.infer<typeof EnergyUnitRole>;

/**
 * What Home reads from a unit. Signs are the role's own, whatever the device says: `grid_power` and `phase_*` are
 * positive when the home takes power, `battery_power` when the battery charges, everything else is never negative.
 * `phase_*` is a current in A, or a power in W that Home divides by 230 V.
 */
export const ENERGY_NEEDS = [
  'grid_power',
  'phase_1',
  'phase_2',
  'phase_3',
  'home_power',
  'solar_power',
  'battery_level',
  'battery_power',
  'charger_state',
  'charger_power',
  'charger_limit',
  'charger_energy',
  'charger_program',
  'water_top',
  'water_bottom',
  'water_power',
  'water_program',
  'unit_power',
  'indoor',
  'outdoor',
  'alarm',
] as const;
export const EnergyNeed = z.enum(ENERGY_NEEDS);
export type EnergyNeed = z.infer<typeof EnergyNeed>;

/** What Home sets on a unit. */
export const ENERGY_COMMANDS = [
  'charge_switch',
  'charge_current',
  'grid_target',
  'discharge_limit',
  'feed_in_limit',
  'production_limit',
  'water_switch',
  'cooling_offset',
  'heating_offset',
  'air_target',
  'air_level',
] as const;
export const EnergyCommand = z.enum(ENERGY_COMMANDS);
export type EnergyCommand = z.infer<typeof EnergyCommand>;

/** Given by the Home box; the same equipment keeps its id. */
export const EnergyUnitId = z.string().regex(/^eu_[a-z0-9]{12}$/);
export type EnergyUnitId = z.infer<typeof EnergyUnitId>;

/**
 * Whether a reading means what Home thinks. `right`: the home's own history or the owner says so. `other_way`: its
 * history says it counts the other way round. `unclear`: nothing proves it yet, `todo` says what would. `silent`: no
 * reading, or one that is too old.
 */
export const ENERGY_CHECKS = ['right', 'other_way', 'unclear', 'silent'] as const;
export const EnergyCheck = z.enum(ENERGY_CHECKS);
export type EnergyCheck = z.infer<typeof EnergyCheck>;

/** What the owner can do so that Home can tell. */
export const ENERGY_CHECK_TODOS = [
  'use_power',
  'wait_for_sun',
  'let_battery_charge',
  'charge_car',
  'wait',
] as const;
export const EnergyCheckTodo = z.enum(ENERGY_CHECK_TODOS);
export type EnergyCheckTodo = z.infer<typeof EnergyCheckTodo>;

export const EnergyValueOption = z.object({
  value: ValueId,
  deviceName: Name,
  valueName: Name,
  unit: Unit.nullable(),
});
export type EnergyValueOption = z.infer<typeof EnergyValueOption>;

export const ENERGY_OPTIONS_MAX = 24;
export const EnergyUnitReading = z
  .object({
    need: EnergyNeed,
    /** Without it Home can't use the unit at all. The rest adds functions. */
    required: z.boolean(),
    value: ValueId.nullable(),
    valueName: Name.nullable(),
    /** The reading in the role's own sign. Null when silent. A state comes as `word`. */
    now: z.number().nullable(),
    word: StateWord.nullable(),
    unit: Unit.nullable(),
    asOf: Timestamp.nullable(),
    /** The device counts the other way round and Home turns it over. */
    flipped: z.boolean(),
    check: EnergyCheck,
    todo: EnergyCheckTodo.nullable(),
    /** What could fill it. Empty in the list of all units. */
    options: z.array(EnergyValueOption).max(ENERGY_OPTIONS_MAX),
  })
  .refine((r) => r.value !== null || (r.now === null && r.word === null), 'a reading comes from a value');
export type EnergyUnitReading = z.infer<typeof EnergyUnitReading>;

/**
 * Whether the device does what it is told. `ignored`: it answered but did nothing, several times over; Home stops
 * asking except to stop or lower a load, until it passes a test again.
 */
export const ENERGY_PROOFS = ['untested', 'works', 'failed', 'ignored'] as const;
export const EnergyProof = z.enum(ENERGY_PROOFS);
export type EnergyProof = z.infer<typeof EnergyProof>;

export const EnergyUnitCommand = z.object({
  command: EnergyCommand,
  required: z.boolean(),
  /** Null when this unit can't. */
  value: ValueId.nullable(),
  /** For a number: what the device itself takes. */
  range: z.object({ min: z.number(), max: z.number(), step: z.number().positive(), unit: Unit }).nullable(),
  /** An add-on's action works only while it is `allowed` (`connectors.permission.set`). Built-in equipment is. */
  permission: ActionPermission.nullable(),
  proof: EnergyProof,
});
export type EnergyUnitCommand = z.infer<typeof EnergyUnitCommand>;

const Amps = z.number().min(0).max(1_000);
const WholeAmps = z.number().int().min(6).max(80);
const Phases = z.union([z.literal(1), z.literal(3)]);
const Line = z.union([z.literal(1), z.literal(2), z.literal(3)]);
const PowerW = Watts.min(100).max(100_000);

/** What only the owner knows about a unit. Null: not said yet. */
export const EnergyUnitSettings = z.discriminatedUnion('role', [
  z.strictObject({ role: z.literal('grid_meter') }),
  /** The most it can make. Needed to limit it to what the home uses. */
  z.strictObject({ role: z.literal('solar'), ratedW: PowerW.nullable() }),
  z.strictObject({
    role: z.literal('battery'),
    capacityKwh: KilowattHours.min(0.5).max(1_000).nullable(),
    /** The most Home may charge it with from the grid. */
    chargeW: PowerW.nullable(),
  }),
  z.strictObject({
    role: z.literal('car_charger'),
    /** How the charger is wired. The fuse guard counts all of these. */
    phases: Phases.nullable(),
    /** The phase a one-phase charger hangs on; null when wired on three, or in a one-phase home. */
    line: Line.nullable(),
    /** How many of them the car itself uses. Only for how much power it takes. */
    carPhases: Phases.nullable(),
    minA: WholeAmps.nullable(),
    maxA: WholeAmps.nullable(),
    /** Who goes first when there isn't enough for all, 1 first. */
    order: z.number().int().min(1).max(8),
  }),
  z.strictObject({
    role: z.literal('hot_water'),
    heaterW: PowerW.nullable(),
    /** `sensor`: Home reads the temperature. `own`: the boiler's own thermostat decides and Home only lets it. */
    thermostat: z.enum(['sensor', 'own']).nullable(),
    /** With a sensor: warm until here. */
    targetC: z.number().min(45).max(65).nullable(),
    /** With its own thermostat: hours a day it must be allowed to heat, and by when. */
    hoursPerDay: z.number().min(1).max(24).nullable(),
    readyBy: z
      .string()
      .regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/)
      .nullable(),
  }),
  z.strictObject({
    role: z.literal('heat_pump'),
    /** How far Home may shift it, in K. */
    shiftK: z.number().min(0.5).max(5).nullable(),
  }),
  z.strictObject({
    role: z.literal('air'),
    /** Don't cool the home below this. */
    coolToC: z.number().min(16).max(26).nullable(),
    /** The unit's own normal temperature, for one with a target. */
    normalC: z.number().min(15).max(28).nullable(),
  }),
]);
export type EnergyUnitSettings = z.infer<typeof EnergyUnitSettings>;

/* What is missing ------------------------------------------------------------------------------------------------- */

/**
 * Why something can't be used yet, most useful first. `equipment` names a role nothing fills, `reading` and `check` a
 * need of a unit, `setting` a question of a unit nobody answered, `limit` a limit of the home. `permission`: an add-on
 * action isn't allowed. `test`: it never proved to listen. `rehearsal`: Home doesn't steer this kind of equipment yet
 * and only shows what it would do. `prices`: nothing says which hours are cheap. `history`: Home hasn't watched the
 * home for a day yet. `damp`: nothing reads whether a cooled floor stays dry.
 */
export const ENERGY_MISSING = [
  'equipment',
  'reading',
  'check',
  'setting',
  'limit',
  'permission',
  'test',
  'rehearsal',
  'prices',
  'history',
  'damp',
] as const;
export const EnergyMissing = z.object({
  what: z.enum(ENERGY_MISSING),
  unit: EnergyUnitId.optional(),
  role: EnergyUnitRole.optional(),
  need: EnergyNeed.optional(),
  /** A key of the unit's settings, or of `EnergyLimits`. */
  setting: z.string().max(40).optional(),
});
export type EnergyMissing = z.infer<typeof EnergyMissing>;

/**
 * `suggested`: Home would use it like this. `possible`: it could, but another fits better or something is missing.
 * `used`: in the setup. `left_out`: the owner said no.
 */
export const ENERGY_UNIT_STATES = ['suggested', 'possible', 'used', 'left_out'] as const;
/**
 * What is wrong with a unit in use. `changed`: its address, version or values changed since the owner checked it, so
 * Home stopped using it. `own_program`: it follows a program of its own. `fault`: it reports one. `other_writer`:
 * something else on the Home box steers it.
 */
export const ENERGY_UNIT_PROBLEMS = [
  'gone',
  'changed',
  'own_program',
  'fault',
  'other_writer',
  'ignores',
] as const;

export const ENERGY_UNITS_MAX = 24;
export const EnergyUnit = z
  .object({
    id: EnergyUnitId,
    role: EnergyUnitRole,
    device: DeviceId,
    name: Name,
    room: Name.nullable(),
    state: z.enum(ENERGY_UNIT_STATES),
    readings: z.array(EnergyUnitReading).max(12),
    commands: z.array(EnergyUnitCommand).max(6),
    settings: EnergyUnitSettings,
    /** Answers Home could read or work out itself, to fill the form with. Never used before the owner saves them. */
    suggested: z.record(z.string().max(40), z.union([z.number(), z.string().max(40)])),
    /** `live`: Home may steer it. `rehearsal`: it only shows what it would do. `reads`: there is nothing to steer. */
    steers: z.enum(['live', 'rehearsal', 'reads']),
    missing: z.array(EnergyMissing).max(12),
    problem: z.enum(ENERGY_UNIT_PROBLEMS).nullable(),
  })
  .refine((u) => u.settings.role === u.role, 'settings of its own role');
export type EnergyUnit = z.infer<typeof EnergyUnit>;

/* Limits ---------------------------------------------------------------------------------------------------------- */

export const ENERGY_FUSE_MIN_A = 10;
export const ENERGY_FUSE_MAX_A = 125;
/**
 * Every limit is the owner's word. Null: not said, and whatever could pass it stays off. Home aims at 90 % of the fuse,
 * lets go of loads at 95 % and takes them back under 87.5 %.
 */
export const EnergyLimits = z
  .strictObject({
    /** Phases of the connection. */
    phases: Phases.nullable(),
    /** The main fuse, per phase. */
    fuseA: z.number().int().min(ENERGY_FUSE_MIN_A).max(ENERGY_FUSE_MAX_A).nullable(),
    /** The most the contract lets the home take at once. `none`: only the fuse counts. */
    contract: z
      .discriminatedUnion('kind', [
        z.strictObject({ kind: z.literal('none') }),
        z.strictObject({ kind: z.literal('watts'), watts: Watts.min(1_000).max(100_000) }),
      ])
      .nullable(),
    /** Kept free on every phase for what may start by itself, such as a heat pump. */
    keepFreeA: Amps.max(80),
    /** Home doesn't use the home battery below this. */
    batteryReserve: Percent.min(5).max(80).nullable(),
  })
  .refine((l) => l.fuseA === null || l.keepFreeA < l.fuseA * 0.9, {
    path: ['keepFreeA'],
    message: 'leaves nothing to use',
  });
export type EnergyLimits = z.infer<typeof EnergyLimits>;

/* What Home may do ------------------------------------------------------------------------------------------------ */

/**
 * `car_sun` and `car_cheap` put Sun and Cheapest on a charger's card; the household chooses there. `battery_cheap`
 * charges from the grid in cheap hours. `battery_peak` saves what is in the battery for the expensive hours; it never
 * sells to the grid. `negative_price` stops sending power back while that costs money. `fuse_guard` is not a choice: it
 * is on whenever Home may add a load. `legionella` heats the water through once a week. `precool` cools ahead.
 */
export const ENERGY_FUNCTIONS = [
  'fuse_guard',
  'car_sun',
  'car_cheap',
  'water_sun',
  'water_cheap',
  'legionella',
  'battery_cheap',
  'battery_peak',
  'negative_price',
  'precool',
] as const;
export const EnergyFunction = z.enum(ENERGY_FUNCTIONS);
export type EnergyFunction = z.infer<typeof EnergyFunction>;
/** What someone may switch. */
export const ENERGY_CHOICES = ENERGY_FUNCTIONS.filter((f) => f !== 'fuse_guard') as Exclude<
  EnergyFunction,
  'fuse_guard'
>[];
export const EnergyChoice = EnergyFunction.exclude(['fuse_guard']);
export type EnergyChoice = z.infer<typeof EnergyChoice>;

export const EnergyFunctionRow = z
  .object({
    function: EnergyFunction,
    /** The owner's choice. It stays when something it needs goes away. */
    on: z.boolean(),
    /** All it needs is there for at least one of `units`, live or in rehearsal. It works while `on` and `ready`. */
    ready: z.boolean(),
    units: z.array(EnergyUnitId).max(ENERGY_UNITS_MAX),
    missing: z.array(EnergyMissing).max(12),
  })
  // Cooling ahead may go through the rooms Home itself cools (climate workflows), which aren't units here.
  .refine((f) => !f.ready || f.units.length > 0 || f.function === 'precool', 'ready with something');
export type EnergyFunctionRow = z.infer<typeof EnergyFunctionRow>;

/**
 * `off`. `rehearsal`: on, and nothing it may use is steered live, so it only shows what it would do. `starting`: it
 * checks the home first. `paused`: control is paused for the whole home. `attention`: on, and something stops it.
 */
export const ENERGY_STATES = ['off', 'rehearsal', 'starting', 'on', 'paused', 'attention'] as const;
export const EnergyState = z.enum(ENERGY_STATES);
export type EnergyState = z.infer<typeof EnergyState>;

export const EnergySetup = z
  .object({
    /** Goes up with every save. 0: nobody saved one yet, and everything is a suggestion. */
    revision: Count,
    /**
     * `moved`: Home made it from the setup this box had before 2.56. It decides as it did until the owner saves equipment or
     * limits, which makes it theirs. Switching a function doesn't.
     */
    origin: z.enum(['none', 'moved', 'owner']),
    savedAt: Timestamp.nullable(),
    savedBy: Name.nullable(),
    on: z.boolean(),
    state: EnergyState,
    /** Set in a home that took its energy manager over with a rule: `rules.switch` turns it on and off, not `on`. */
    rule: RuleId.nullable(),
    units: z.array(EnergyUnit).max(ENERGY_UNITS_MAX),
    /** Roles this home has nothing for. */
    without: z.array(EnergyUnitRole).max(ENERGY_UNIT_ROLES.length),
    limits: EnergyLimits,
    functions: z.array(EnergyFunctionRow).length(ENERGY_FUNCTIONS.length),
  })
  .refine((s) => new Set(s.units.map((u) => u.id)).size === s.units.length, 'every unit once')
  .refine((s) => s.functions.every((f, i) => f.function === ENERGY_FUNCTIONS[i]), 'every function, in order')
  .refine(fitsHomePage);
export type EnergySetup = z.infer<typeof EnergySetup>;

/* The calls that set it up ---------------------------------------------------------------------------------------- */

/** With `unit` the answer has that one unit in `units`, and its readings carry their `options`. */
export const EnergySetupInput = z.strictObject({ unit: EnergyUnitId.optional() });
export type EnergySetupInput = z.infer<typeof EnergySetupInput>;

const UnitChange = z
  .strictObject({
    id: EnergyUnitId,
    use: z.boolean().optional(),
    /** Another value for a need, or none. It must be one of the unit's `options`. */
    values: z.partialRecord(EnergyNeed, ValueId.nullable()).optional(),
    settings: EnergyUnitSettings.optional(),
  })
  .refine(
    (u) => u.use !== undefined || u.values !== undefined || u.settings !== undefined,
    'change something',
  );

/**
 * Keeps what is given and leaves the rest, all of it at once or nothing. A save at another `revision` than the box has
 * is `expired`: read again. A setting the box refuses is `invalid_input` at its path (`units.0.settings.maxA`). A new or
 * changed value has to be checked again before Home uses it. It never sends anything; turning it off puts back what
 * Home holds. `busy` while it still waits for a device.
 *
 * `stopped`: the owner switched these devices off themselves. `energy.now` says `does_not_stop` of them, and Home goes on
 * trying until it sees them off or hears this. A device that itself still says it is on is refused: `stopped.0`.
 */
export const EnergySetupSaveInput = z
  .strictObject({
    revision: Count,
    units: z.array(UnitChange).min(1).max(ENERGY_UNITS_MAX).optional(),
    limits: EnergyLimits.optional(),
    functions: z.partialRecord(EnergyChoice, z.boolean()).optional(),
    on: z.boolean().optional(),
    stopped: z.array(DeviceId).min(1).max(12).optional(),
  })
  .refine(({ revision: _, ...v }) => Object.values(v).some((x) => x !== undefined), 'change something')
  .refine((v) => new Set(v.units?.map((u) => u.id)).size === (v.units?.length ?? 0), {
    path: ['units'],
    message: 'every unit once',
  });
export type EnergySetupSaveInput = z.infer<typeof EnergySetupSaveInput>;

/** An admin may switch what Home does. Equipment, limits, legionella, on or off and what stopped are the owner's. */
export function energySetupSaveNeed(input: unknown): HomeRole {
  const parsed = EnergySetupSaveInput.safeParse(input);
  if (!parsed.success) return 'owner';
  const { units, limits, on, functions, stopped } = parsed.data;
  const owners = units || limits || stopped || on !== undefined || functions?.legionella !== undefined;
  return owners ? 'owner' : 'admin';
}

/**
 * Looks at one unit's readings now and in the home's history; an app asks every few seconds while the page is open.
 * With `says` the owner settles an `unclear` reading: it is right, or it counts the other way round. What the history
 * contradicts stays `other_way` whatever is said.
 */
export const EnergySetupCheckInput = z.strictObject({
  unit: EnergyUnitId,
  says: z.strictObject({ revision: Count, need: EnergyNeed, is: z.enum(['right', 'other_way']) }).optional(),
});
export type EnergySetupCheckInput = z.infer<typeof EnergySetupCheckInput>;
export const energySetupCheckNeed = (input: unknown): HomeRole =>
  EnergySetupCheckInput.safeParse(input).data?.says ? 'owner' : 'admin';

/** The home's power as the setup reads it now. `off` is what doesn't add up; null when a part is missing. */
export const EnergyBalance = z.object({
  grid: Watts.nullable(),
  solar: Watts.nullable(),
  battery: Watts.nullable(),
  home: Watts.nullable(),
  off: Watts.nullable(),
});
export type EnergyBalance = z.infer<typeof EnergyBalance>;
export const EnergySetupCheckOutput = z.object({
  revision: Count,
  asOf: Timestamp,
  readings: z.array(EnergyUnitReading).max(12),
  balance: EnergyBalance,
});
export type EnergySetupCheckOutput = z.infer<typeof EnergySetupCheckOutput>;

/**
 * Lets one device show that it listens. `start` begins, without it the call only looks. A charger starts at its lowest
 * current and stops, a water heater goes on and off, a limit is set to what it is already. Home puts everything back.
 * A refusal is an answer: `why`. Control paused is the usual error `paused`.
 */
export const EnergySetupTestInput = z.strictObject({ unit: EnergyUnitId, start: z.literal(true).optional() });
export type EnergySetupTestInput = z.infer<typeof EnergySetupTestInput>;
export const ENERGY_TEST_WHY = [
  'not_at_home',
  'no_car',
  'no_room',
  'held',
  'reading',
  'rehearsal',
  'permission',
  'no_answer',
  'no_effect',
  'not_put_back',
  'stopped',
] as const;
export const EnergySetupTestOutput = z
  .object({
    unit: EnergyUnitId,
    state: z.enum(['never', 'running', 'works', 'failed', 'refused']),
    step: z.enum(['asking', 'watching', 'putting_back']).nullable(),
    why: z.enum(ENERGY_TEST_WHY).nullable(),
    /** When it began or, once over, ended. */
    at: Timestamp.nullable(),
  })
  .refine((t) => (t.state === 'running') === (t.step !== null), 'a step only while it runs')
  .refine(
    (t) => ['failed', 'refused'].includes(t.state) === (t.why !== null),
    'why only when it did not work',
  );
export type EnergySetupTestOutput = z.infer<typeof EnergySetupTestOutput>;

/* What Home does now ---------------------------------------------------------------------------------------------- */

/** Why Home does something, waits or leaves it. The apps have a sentence for each; an unknown one says nothing. */
export const ENERGY_WHYS = [
  'spare_sun',
  'cheap_hours',
  'chosen_now',
  'needed_in_time',
  'before_peak',
  'export_costs',
  'import_pays',
  'weekly_heat',
  'warm_outside',
  'little_sun',
  'waits_for_hours',
  'no_prices',
  'no_room',
  'low_battery',
  'warm_enough',
  'other_first',
  'no_car',
  'car_full',
  'short_pause',
  'confirming',
  'held',
  'reading',
  'damp',
  'ignores',
  'too_often',
] as const;
export const EnergyWhy = z.enum(ENERGY_WHYS);
export type EnergyWhy = z.infer<typeof EnergyWhy>;

export const EnergyDoing = z.object({
  function: EnergyFunction,
  unit: EnergyUnitId.nullable(),
  device: DeviceId.nullable(),
  name: Name.nullable(),
  /** `active`: it does it now. `waiting`: it will, or may. `held_back`: it would, and `why` stops it. */
  state: z.enum(['active', 'waiting', 'held_back']),
  why: EnergyWhy,
  watts: Watts.nullable(),
  amps: Amps.nullable(),
  /** From when, and until when, as far as Home knows. */
  from: Timestamp.nullable(),
  until: Timestamp.nullable(),
  /** Home only shows this and sends nothing. */
  rehearsal: z.boolean(),
});
export type EnergyDoing = z.infer<typeof EnergyDoing>;

export const EnergyPhase = z.object({ line: Line, amps: z.number().min(-1_000).max(1_000).nullable() });
export const ENERGY_PROBLEMS = [
  'over_fuse',
  'over_contract',
  'no_phase_reading',
  /** Home asked it to stop, or has to, and didn't see it off since. `unit` is null once it left the setup. */
  'does_not_stop',
  'ignores',
  'changed',
  'gone',
  'legionella_late',
] as const;

export const EnergyNow = z
  .object({
    asOf: Timestamp,
    state: EnergyState,
    flow: z.object({
      grid: Watts.nullable(),
      solar: Watts.nullable(),
      battery: Watts.nullable(),
      home: Watts.nullable(),
      /** What the home would send back without the loads Home added. */
      spare: Watts.nullable(),
    }),
    /** Null in a home without a battery. */
    batteryLevel: Percent.nullable(),
    /** Null while the fuse isn't known. */
    fuse: z
      .object({
        fuseA: Amps,
        phases: z.array(EnergyPhase).min(1).max(3),
        state: z.enum(['fine', 'near', 'over', 'unknown']),
      })
      .nullable(),
    doing: z.array(EnergyDoing).max(24),
    problems: z
      .array(
        z.object({
          problem: z.enum(ENERGY_PROBLEMS),
          unit: EnergyUnitId.nullable(),
          device: DeviceId.nullable(),
          name: Name.nullable(),
          since: Timestamp,
        }),
      )
      .max(12),
    /** The last things Home did, newest first. Gone after a restart of the box. */
    recent: z
      .array(
        z.object({
          at: Timestamp,
          function: EnergyFunction,
          name: Name.nullable(),
          did: z.enum(['started', 'stopped', 'changed']),
          why: EnergyWhy,
        }),
      )
      .max(20),
  })
  .refine(fitsHomePage);
export type EnergyNow = z.infer<typeof EnergyNow>;

const admin = { need: 'admin' as const, since: HOME_ENERGY_SETUP_MINOR };
/** Everyone in the household reads what Home does, and so may the assistant. Setting it up is for people. */
export const ENERGY_SETUP_CALL_SPECS = {
  'energy.now': {
    ...read(z.strictObject({}), EnergyNow),
    agents: true,
    since: HOME_ENERGY_SETUP_MINOR,
  },
  'energy.setup': { ...read(EnergySetupInput, EnergySetup), ...admin },
  'energy.setup.save': {
    ...read(EnergySetupSaveInput, EnergySetup),
    ...admin,
    needFor: energySetupSaveNeed,
    changes: 'rules',
  },
  'energy.setup.check': {
    ...read(EnergySetupCheckInput, EnergySetupCheckOutput),
    ...admin,
    needFor: energySetupCheckNeed,
    changes: 'home_records',
  },
  'energy.setup.test': {
    ...read(EnergySetupTestInput, EnergySetupTestOutput),
    ...admin,
    need: 'owner',
    changes: 'devices',
  },
} as const satisfies Record<string, HomeCallSpec>;

/** Whether this value may fill a need of the unit: from the unit's own device, or one of its options. */
export const energyValueFits = (unit: EnergyUnit, need: EnergyNeed, value: ValueId): boolean =>
  deviceOfValue(value) === unit.device ||
  !!unit.readings.find((r) => r.need === need)?.options.some((o) => o.value === value);
