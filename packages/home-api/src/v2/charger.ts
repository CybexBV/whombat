/**
 * Home API 2.52. A car charger as one picture, whoever made it: what the car and the charger do now, where the power
 * comes from, what a charge costs, how Home charges the car and what past charges took.
 *
 * Reading never steers. `charger.set` keeps a person's choice for the home's energy manager, which alone sends to the
 * charger, within the home's phase limits and after the same checks as before. Where no energy manager drives this
 * charger, `control.modes` is empty and `control.blocked` says why: an app then shows no choice at all.
 *
 * All power and energy comes from the home's own readings. What was not measured is null, never zero or a guess.
 */
import { z } from 'zod';
import { DeviceId, KilowattHours, Name, StateWord, Timestamp, Watts } from '../common.js';
import { type HomeCallSpec, read } from './call-spec.js';
import { fitsHomePage } from './targets.js';

export const HOME_CHARGER_MINOR = 52;

/**
 * What the charger does, from its own state word. `waiting`: a car is connected and the charger or Home holds it back
 * for now. `full`: the car took all it wanted. `problem`: the charger reports a fault. `unknown`: no usable reading.
 */
export const CAR_CHARGER_PHASES = [
  'no_car',
  'connected',
  'waiting',
  'charging',
  'full',
  'problem',
  'unknown',
] as const;
export const CarChargerPhase = z.enum(CAR_CHARGER_PHASES);
export type CarChargerPhase = z.infer<typeof CarChargerPhase>;

/**
 * How Home charges the car. `off`: not. `sun`: only on power the home would otherwise send back. `cheapest`: on spare
 * sun, and for the rest in the cheapest hours before the car must be ready. `now`: at once, until the car is full or
 * unplugged; the choice before it then applies again.
 */
export const CHARGER_MODES = ['off', 'sun', 'cheapest', 'now'] as const;
export const ChargerMode = z.enum(CHARGER_MODES);
export type ChargerMode = z.infer<typeof ChargerMode>;

/**
 * Why Home offers no choice. `no_manager`: this home has no energy manager. `manager_off`: it has one that is not
 * switched on. `not_linked`: it runs, and an owner has not put this charger under it. `own_program`: the charger
 * follows a program of its own. `paused`: control is paused for the whole home.
 */
export const CHARGER_BLOCKS = ['no_manager', 'manager_off', 'not_linked', 'own_program', 'paused'] as const;
export const ChargerBlock = z.enum(CHARGER_BLOCKS);
export type ChargerBlock = z.infer<typeof ChargerBlock>;

/**
 * What keeps the current choice from showing at the charger yet. `starting`: the energy manager still checks the home
 * after a start. `confirming`: told to start or stop, not reported back. `held`: someone set the charger by hand.
 * `battery`: the home battery is below its reserve. `phases`: the connection has no room. `readings`: a reading the
 * energy manager needs is missing.
 */
export const CHARGER_WAITS = ['starting', 'confirming', 'held', 'battery', 'phases', 'readings'] as const;
export const ChargerWait = z.enum(CHARGER_WAITS);
export type ChargerWait = z.infer<typeof ChargerWait>;

const ClockTime = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
const Money = z.number().min(-100_000).max(100_000);
const Amps = z.number().min(0).max(1_000);

export const CHARGER_GOAL_KWH_MIN = 1;
export const CHARGER_GOAL_KWH_MAX = 200;
/** What to put in the car and when, in the home's local time. Nothing on the Home box reads a car's own battery. */
export const ChargerGoal = z.strictObject({
  kWh: z.number().min(CHARGER_GOAL_KWH_MIN).max(CHARGER_GOAL_KWH_MAX),
  readyBy: ClockTime,
});
export type ChargerGoal = z.infer<typeof ChargerGoal>;

/** Energy into the car by where it came from. The three make up the measured energy, apart from rounding. */
export const ChargerFrom = z.object({ sun: KilowattHours, battery: KilowattHours, grid: KilowattHours });
export type ChargerFrom = z.infer<typeof ChargerFrom>;

/**
 * One charge: from the first power into the car until it was unplugged or took no more. `from` is null without
 * a grid reading for it. `cost` is the grid's part at the home's own prices, null without a price for it. Both allow
 * a short gap in the readings. A home that measures neither sun nor battery counts all of it as grid power.
 */
export const ChargerCharge = z.object({
  started: Timestamp,
  /** Null while the car still charges, or may go on charging. */
  ended: Timestamp.nullable(),
  kWh: KilowattHours,
  from: ChargerFrom.nullable(),
  cost: Money.nullable(),
});
export type ChargerCharge = z.infer<typeof ChargerCharge>;

export const CHARGER_STEPS_MAX = 96;
const steps = z.array(Watts.nullable()).max(CHARGER_STEPS_MAX);
/** Average power into the car per step, from the start of the charge until now. A gap in the readings is null. */
export const ChargerSteps = z
  .object({
    start: Timestamp,
    seconds: z.literal([600, 1800, 3600]),
    watts: steps,
    from: z.object({ sun: steps, battery: steps, grid: steps }).nullable(),
  })
  .refine(
    ({ watts, from }) =>
      from === null || [from.sun, from.battery, from.grid].every((s) => s.length === watts.length),
    'every source has the same steps',
  );
export type ChargerSteps = z.infer<typeof ChargerSteps>;

/** A run of quarters to charge in, [start, end). */
export const ChargerHours = z.object({ start: Timestamp, end: Timestamp });
export type ChargerHours = z.infer<typeof ChargerHours>;

/**
 * The cheapest hours for a goal, as the energy manager picks them. With `basis: 'market'` the home has no contract
 * price: the hours still stand, since a supplier adds the same to each, and both costs are null.
 */
export const ChargerPlan = z.object({
  goal: ChargerGoal,
  /** Already in the car this charge, taken off the goal. */
  done: KilowattHours,
  /** The next moment it is `goal.readyBy`. */
  readyBy: Timestamp,
  basis: z.enum(['contract', 'market']),
  /** The power the plan counts on. */
  watts: Watts,
  hours: z.array(ChargerHours).max(48),
  /**
   * False when the goal isn't in the car by `readyBy`, or too few hours have a price yet: `hours` then starts as late
   * as the goal allows, or now. Together with `watts` and `done` they say how far it gets.
   */
  fits: z.boolean(),
  cost: Money.nullable(),
  /** The same energy from this moment on, to compare. */
  nowCost: Money.nullable(),
});
export type ChargerPlan = z.infer<typeof ChargerPlan>;

const AmpsSetting = z
  .object({ amps: Amps, min: Amps, max: Amps })
  .refine((a) => a.min <= a.max, 'the range runs up');

export const ChargerControl = z
  .object({
    /**
     * What this home can choose now, in `CHARGER_MODES` order. `now` only while a car is there, `sun` and `cheapest`
     * only with what they need. Empty when `blocked` says why not.
     */
    modes: z.array(ChargerMode).max(CHARGER_MODES.length),
    /** The choice in force, whoever made it. Null only when blocked. */
    mode: ChargerMode.nullable(),
    blocked: ChargerBlock.nullable(),
    wait: ChargerWait.nullable(),
    /** The standing goal of `cheapest`, kept while another mode is chosen. Null until someone set one. */
    goal: ChargerGoal.nullable(),
    /** The current for `now` and `cheapest`, and what may be chosen. `sun` follows the sun. */
    current: AmpsSetting.nullable(),
  })
  .refine((c) => (c.blocked === null) === c.modes.length > 0, 'either modes or why not')
  .refine((c) => (c.blocked === null) === (c.mode !== null), 'a mode only where there is a choice');
export type ChargerControl = z.infer<typeof ChargerControl>;

export const HomeCharger = z.object({
  device: DeviceId,
  name: Name,
  room: Name.nullable(),
  /** When the charger last reported. Its readings are from then, also while `reachable` is false. */
  asOf: Timestamp,
  /** The charger's own word, and since when. */
  state: StateWord,
  since: Timestamp.nullable(),
  phase: CarChargerPhase,
  /** False when its last reading is too old to call this now. */
  reachable: z.boolean(),
  /** The charger's own program, when it follows one: spare sun or its timetable. */
  program: z.enum(['sun', 'schedule']).nullable(),
  /** Into the car now. */
  watts: Watts.nullable(),
  /** Where that comes from now. The three add up to `watts`. */
  sources: z.object({ sun: Watts, battery: Watts, grid: Watts }).nullable(),
  /** The most the charger may give now, as it reports it. */
  limitAmps: Amps.nullable(),
  /** Which readings and prices this home has, so an app leaves out what can never fill. */
  has: z.object({
    sun: z.boolean(),
    battery: z.boolean(),
    grid: z.boolean(),
    prices: z.enum(['contract', 'market', 'fixed']).nullable(),
  }),
  control: ChargerControl,
  /** The charge of the car that is connected now. Null without a car, or before it took anything. */
  charge: ChargerCharge.extend({ steps: ChargerSteps }).nullable(),
  /** The last charge that ended. */
  last: ChargerCharge.nullable(),
  /** The plan in force: only while the mode is `cheapest` and there are prices. */
  plan: ChargerPlan.nullable(),
});
export type HomeCharger = z.infer<typeof HomeCharger>;

export const CHARGERS_MAX = 8;
export const ChargerInput = z.strictObject({ device: DeviceId.optional() });
export type ChargerInput = z.infer<typeof ChargerInput>;
/** `chargers` names every charger of the home, first the one an answer without `device` is about. */
export const ChargerOutput = z
  .object({
    charger: HomeCharger.nullable(),
    chargers: z.array(z.object({ device: DeviceId, name: Name })).max(CHARGERS_MAX),
  })
  .refine(({ charger, chargers }) => charger !== null || chargers.length === 0, 'no charger, none named')
  .refine(fitsHomePage);
export type ChargerOutput = z.infer<typeof ChargerOutput>;

/** Tries a goal without keeping it, for any charger, steered or not. Null without prices to compare. */
export const ChargerPlanInput = z.strictObject({
  device: DeviceId.optional(),
  goal: ChargerGoal,
  /** Another current than the one in force. */
  amps: Amps.optional(),
});
export type ChargerPlanInput = z.infer<typeof ChargerPlanInput>;
export const ChargerPlanOutput = z.object({ plan: ChargerPlan.nullable() });
export type ChargerPlanOutput = z.infer<typeof ChargerPlanOutput>;

const Month = z.string().regex(/^\d{4}-(?:0[1-9]|1[0-2])$/);
export const CHARGER_CHARGES_MAX = 60;
export const ChargerHistoryInput = z.strictObject({
  device: DeviceId.optional(),
  /** A month in the home's own time zone, this month when absent. */
  month: Month.optional(),
});
export type ChargerHistoryInput = z.infer<typeof ChargerHistoryInput>;

const Used = z.object({ kWh: KilowattHours, from: ChargerFrom.nullable(), cost: Money.nullable() });
export const ChargerHistoryOutput = z
  .object({
    device: DeviceId,
    month: Month,
    /** The first month with a reading of this charger. */
    first: Month.nullable(),
    /** One per day of the month, in order. Null: nothing measured that day, or a day still to come. */
    days: z.array(Used.nullable()).min(28).max(31),
    total: Used,
    /** The charges that started in the month, newest first. */
    charges: z.array(ChargerCharge).max(CHARGER_CHARGES_MAX),
    /** Single charges are known from this moment on. Days go back further. */
    chargesFrom: Timestamp,
  })
  .refine(fitsHomePage);
export type ChargerHistoryOutput = z.infer<typeof ChargerHistoryOutput>;

/**
 * Keeps what is given and leaves the rest as it was, all of it at once or nothing. Choosing `cheapest` needs a goal,
 * given here or set before (`invalid_input` at `goal`). Answers `paused` while control is paused and
 * `not_controllable` where the charger offers no choice, or not this one.
 */
export const ChargerSetInput = z
  .strictObject({
    device: DeviceId,
    mode: ChargerMode.optional(),
    goal: ChargerGoal.optional(),
    amps: z.number().int().min(1).max(1_000).optional(),
  })
  .refine(
    (v) => v.mode !== undefined || v.goal !== undefined || v.amps !== undefined,
    'choose at least one thing',
  );
export type ChargerSetInput = z.infer<typeof ChargerSetInput>;

/** Everyone in the household reads the charger and chooses how it charges. Screens and assistants do not. */
export const CHARGER_CALL_SPECS = {
  charger: { ...read(ChargerInput, ChargerOutput), since: HOME_CHARGER_MINOR },
  'charger.plan': { ...read(ChargerPlanInput, ChargerPlanOutput), since: HOME_CHARGER_MINOR },
  'charger.history': { ...read(ChargerHistoryInput, ChargerHistoryOutput), since: HOME_CHARGER_MINOR },
  /** The energy manager still decides what is sent, and when. The answer is the charger right after the choice. */
  'charger.set': {
    ...read(ChargerSetInput, ChargerOutput),
    changes: 'devices',
    since: HOME_CHARGER_MINOR,
  },
} as const satisfies Record<string, HomeCallSpec>;
