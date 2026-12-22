/**
 * Home API 2.57, climate: what a hydronic home needs besides fixed heating and cooling circuits. One floor that heats in
 * winter and cools in summer (`changeover`), a supply valve in front of a group of loops, on/off valve heads, set
 * temperatures from the room's thermostat or a schedule, and a limit on the floor itself. The items they belong to are in
 * `workflows-climate.ts`; the rows, controls and older apps in `workflows-climate-ready.ts`.
 *
 * - **Home never guesses the water.** A circuit that changes over always has a reading that says whether it heats or
 *   cools now. Without a usable one nothing opens and what is open closes.
 * - **One order, always.** The source stops, the pump runs on, every valve closes and is measured closed, the water
 *   settles, the mode changes and is measured, and only then a room is served again.
 * - Every word here is optional in an item and left out when unused, so a setup without them keeps its digest.
 */
import { z } from 'zod';
import { StateWord, ValueId } from '../common.js';
import { Weekday } from './rules.js';
import { ClimateItemId, unique } from './workflows.js';

/** A wall-clock time in the home, `HH:MM`. */
export const LocalTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
/** An IANA time zone's name; the Home box checks it knows it (`bad_time_zone`). */
export const TimeZoneName = z.string().regex(/^[A-Za-z][A-Za-z0-9_+/-]{0,63}$/);

/** The Home box's hard bounds of these parts. */
export const CLIMATE_READY_LIMITS = {
  groups: 8,
  zonesPerGroup: 12,
  schedules: 12,
  scheduleBlocks: 42,
  selectors: 4,
  modeWords: 8,
  travelS: { min: 30, max: 900 },
  settleS: { min: 60, max: 7_200 },
  minHoursBetween: { min: 1, max: 168 },
  coolFromC: { min: 14, max: 30 },
  heatFromC: { min: 0, max: 20 },
  /** Between the two outdoor limits, so a mild day never swings the home back and forth. */
  outdoorBandC: 3,
  averageHours: { min: 6, max: 72 },
  heatingMinC: { min: 18, max: 40 },
  coolingMaxC: { min: 8, max: 25 },
  pipeMarginC: { min: 1, max: 6 },
  minOpenValves: { min: 1, max: 8 },
  maxSurfaceC: { min: 20, max: 35 },
  coolingAboveC: { min: 1, max: 8 },
  energyCoolC: { min: 0, max: 3 },
  energyHeatC: { min: 0, max: 2 },
  targetHours: { min: 1, max: 24 },
} as const;
const R = CLIMATE_READY_LIMITS;
const range = (r: { readonly min: number; readonly max: number }) => z.number().min(r.min).max(r.max);
const whole = (r: { readonly min: number; readonly max: number }) => z.int().min(r.min).max(r.max);
const Words = z.array(StateWord).max(R.modeWords).refine(unique, 'each once');

/* The mode of a circuit ------------------------------------------------------------------------------------------- */

/**
 * What says whether the water heats or cools: a heat pump's own state, a KNX heat/cool object, a contact. By words, with
 * the words for work that is neither (hot water, defrosting, standby), or by on and off. Any other word is unknown.
 */
export const ClimateModeReading = z
  .strictObject({
    valueId: ValueId,
    says: z.discriminatedUnion('as', [
      z.strictObject({
        as: z.literal('words'),
        heating: Words.min(1),
        cooling: Words.min(1),
        neither: Words,
      }),
      z.strictObject({ as: z.literal('on'), cooling: z.boolean() }),
    ]),
    /** Expire a reading older than this. Null only for a value its driver reads again after every reconnect. */
    maxAgeS: z.int().min(60).max(86_400).nullable(),
  })
  .refine(
    ({ says }) => says.as === 'on' || unique([...says.heating, ...says.cooling, ...says.neither]),
    'a word says one thing',
  );
export type ClimateModeReading = z.infer<typeof ClimateModeReading>;

/**
 * Who decides. `reading`: whatever `mode` reads leads (the heat pump or a wall switch) and Home follows. `outdoor`: the
 * mean outdoor temperature over `averageHours`, with a band between the two limits. `owner`: only a person, in the app.
 */
export const ClimateModeDecision = z.discriminatedUnion('by', [
  z.strictObject({ by: z.literal('reading') }),
  z
    .strictObject({
      by: z.literal('outdoor'),
      coolFromC: range(R.coolFromC),
      heatFromC: range(R.heatFromC),
      averageHours: whole(R.averageHours),
    })
    .refine((d) => d.coolFromC - d.heatFromC >= R.outdoorBandC, 'at least 3 °C between cooling and heating'),
  z.strictObject({ by: z.literal('owner') }),
]);
export type ClimateModeDecision = z.infer<typeof ClimateModeDecision>;

export const ClimateChangeover = z
  .strictObject({
    decision: ClimateModeDecision,
    mode: ClimateModeReading,
    /**
     * What Home switches to change over, in this order: equipment of role `selector` (the source's mode, a diverting
     * valve, the thermostats' heat/cool object). Empty when the source does it all by itself.
     */
    selectors: z.array(ClimateItemId).max(R.selectors).refine(unique, 'each once'),
    /** The wait between everything closed and the new mode, and again before the first room opens. */
    settleS: whole(R.settleS),
    /** At least this long from one finished changeover to the next. Only frost goes before it, once a day. */
    minHoursBetween: whole(R.minHoursBetween),
  })
  .refine((c) => c.decision.by === 'reading' || c.selectors.length > 0, 'something to switch');
export type ClimateChangeover = z.infer<typeof ClimateChangeover>;

/**
 * The supply water's temperature. It contradicts the mode when it is below `heatingMinC` while heating or above
 * `coolingMaxC` while cooling, once the pump ran for the settling time. `pipeMarginC` keeps cold water that far above
 * the highest dew point of the rooms it serves, since pipes sweat before floors do.
 */
export const ClimateSupplyWater = z
  .strictObject({
    valueId: ValueId,
    heatingMinC: range(R.heatingMinC).nullable(),
    coolingMaxC: range(R.coolingMaxC).nullable(),
    pipeMarginC: range(R.pipeMarginC).nullable(),
  })
  .refine(
    (s) => s.heatingMinC === null || s.coolingMaxC === null || s.heatingMinC > s.coolingMaxC,
    'warm above cold',
  );
export type ClimateSupplyWater = z.infer<typeof ClimateSupplyWater>;

/**
 * Loops behind one supply valve (a manifold). Water reaches a zone only through both valves: the supply valve opens with
 * the first zone and closes after the last one, and an unmeasured supply valve is no flow path.
 */
export const ClimateGroup = z.strictObject({
  id: ClimateItemId,
  name: z.string().trim().min(1).max(60).optional(),
  circuit: ClimateItemId,
  supplyValve: ClimateItemId,
  zones: z.array(ClimateItemId).min(1).max(R.zonesPerGroup).refine(unique, 'each once'),
});
export type ClimateGroup = z.infer<typeof ClimateGroup>;

/* Set temperatures ------------------------------------------------------------------------------------------------ */

/**
 * Where a zone's set temperature comes from. Left out: the zone's own `comfortC`. `thermostat`: the value the room's
 * thermostat is set to, which heats to it and cools to it plus `coolingAboveC` (or its own cooling setting).
 * `schedule`: one of the setup's schedules. A setting that is missing or out of bounds falls back to `comfortC`.
 */
export const ClimateTarget = z.discriminatedUnion('from', [
  z.strictObject({
    from: z.literal('thermostat'),
    setpointValueId: ValueId,
    coolSetpointValueId: ValueId.nullable(),
    coolingAboveC: range(R.coolingAboveC),
  }),
  z.strictObject({ from: z.literal('schedule'), schedule: ClimateItemId }),
]);
export type ClimateTarget = z.infer<typeof ClimateTarget>;

const Comfort = z.number().min(10).max(28);
export const ClimateSchedule = z
  .strictObject({
    id: ClimateItemId,
    name: z.string().trim().min(1).max(60),
    timeZone: TimeZoneName,
    /** From `at` on those days until the next block. */
    blocks: z
      .array(
        z
          .strictObject({
            days: z.array(Weekday).min(1).max(7).refine(unique, 'each day once'),
            at: LocalTime,
            heatC: Comfort,
            coolC: Comfort,
          })
          .refine((b) => b.coolC - b.heatC >= 2, 'cooling at least 2 °C above heating'),
      )
      .min(1)
      .max(R.scheduleBlocks),
  })
  .refine((s) => unique(s.blocks.flatMap((b) => b.days.map((d) => `${d} ${b.at}`))), 'one block at a time');
export type ClimateSchedule = z.infer<typeof ClimateSchedule>;

/** How far the energy manager may move the set temperatures: down for cooling ahead, up for heating ahead. */
export const ClimateEnergyOffset = z.strictObject({
  coolC: range(R.energyCoolC),
  heatC: range(R.energyHeatC),
});
export type ClimateEnergyOffset = z.infer<typeof ClimateEnergyOffset>;
