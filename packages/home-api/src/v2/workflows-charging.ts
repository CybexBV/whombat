/**
 * Home API 2.33, charging: the items of a charging setup, as the Home box's charging workflows take them, and the rows
 * of its chargers and shared supplies. Bounds are the Home box's own hard limits.
 *
 * A charger (an EV charger, or a switched socket feeding a portable charger) charges within the limits its owner set:
 * current, power, session energy and time, starts per session, a shared supply and interlocks elsewhere in the house.
 * Stops are measured from the charger's own counter and power. Every charger's effects are `simulated`: there is no
 * other word for them here. A charger's payment price makes a separate request per measured session
 * (`workflows-payments.ts`), which no control reads.
 */
import { z } from 'zod';
import { DeviceId, deviceOfValue, StateWord, Timestamp, Unit, ValueId } from '../common.js';
import { ChargingItemId, unique } from './workflows.js';

/** The Home box's hard bounds of a charging setup. */
export const CHARGING_SETUP_LIMITS = {
  chargers: 8,
  supplies: 4,
  interlocks: 16,
  interlockStates: 16,
  phases: 3,
  currentA: { min: 1, max: 80 },
  nominalCurrentA: { min: 1, max: 32 },
  maxPowerW: { min: 100, max: 50_000 },
  maxSessionKwh: { min: 0.5, max: 200 },
  maxSessionMinutes: { min: 5, max: 1_440 },
  maxStartsPerSession: { min: 1, max: 6 },
  restartBackoffS: { min: 60, max: 3_600 },
  flowingW: { min: 50, max: 5_000 },
  idleW: { min: 0, max: 1_000 },
  maxImportPerKwh: { min: -10, max: 10 },
  pricePerKwhMinor: { min: 0, max: 10_000 },
  meterMaxAgeS: { min: 5, max: 600 },
  supplyLimitA: { min: 6, max: 400 },
  recoverMarginA: { min: 1, max: 100 },
  supplyMaxAgeS: { min: 5, max: 600 },
  interlockMaxAgeS: { min: 5, max: 3_600 },
  /** A person's pause or `charge_now`: one minute to a day. */
  overrideMinutes: { min: 1, max: 1_440 },
} as const;

const L = CHARGING_SETUP_LIMITS;
const range = (r: { readonly min: number; readonly max: number }) => z.number().min(r.min).max(r.max);
const whole = (r: { readonly min: number; readonly max: number }) => z.int().min(r.min).max(r.max);
const Ids = z.array(ChargingItemId).min(1).max(L.chargers).refine(unique, 'each once');

/** A word an H1 equipment profile names: the charger's switch, current, state, mode, power or energy. */
export const EquipmentWord = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/);
export type EquipmentWord = z.infer<typeof EquipmentWord>;
/** An ISO 4217 currency, as the tariff and the price name it. */
export const Currency = z.string().regex(/^[A-Z]{3}$/);

/* A charger ------------------------------------------------------------------------------------------------------- */

/**
 * The profile's words a charger is read and written by. `switch` and `current` are declared writes; a switched socket
 * has no `current` and no `state`. `energy` is a counter that only rises: sessions are measured from it.
 */
export const ChargerWords = z.strictObject({
  switch: EquipmentWord,
  current: EquipmentWord.nullable(),
  state: EquipmentWord.nullable(),
  mode: EquipmentWord.nullable(),
  power: EquipmentWord,
  energy: EquipmentWord,
});

/**
 * A charger's limits. A charger with current control takes `minCurrentA` and `maxCurrentA` (within its profile's own
 * write bounds, which the Home box checks); a switched socket takes the `nominalCurrentA` it draws, for the supply.
 */
export const ChargerLimits = z
  .strictObject({
    minCurrentA: whole(L.currentA).nullable(),
    maxCurrentA: whole(L.currentA).nullable(),
    nominalCurrentA: whole(L.nominalCurrentA).nullable(),
    /** Measured power above this, held for two evaluations, lowers the current or stops. */
    maxPowerW: range(L.maxPowerW),
    /** Measured by the charger's own counter since the session began: a stop that completes the session. */
    maxSessionKwh: range(L.maxSessionKwh),
    maxSessionMinutes: whole(L.maxSessionMinutes),
    maxStartsPerSession: whole(L.maxStartsPerSession),
    restartBackoffS: whole(L.restartBackoffS),
    /** At or above this power counts as flowing; at or below `idleW` as stopped. */
    flowingW: range(L.flowingW),
    idleW: range(L.idleW),
  })
  .refine((l) => l.idleW < l.flowingW, 'idle below flowing')
  .refine(
    (l) => l.minCurrentA === null || l.maxCurrentA === null || l.minCurrentA <= l.maxCurrentA,
    'the least current at most the most',
  );
export type ChargerLimits = z.infer<typeof ChargerLimits>;

export const Charger = z
  .strictObject({
    id: ChargingItemId,
    deviceId: DeviceId,
    /** Always simulated: the contract has no other word for a charger's effects. */
    effects: z.literal('simulated'),
    words: ChargerWords,
    limits: ChargerLimits,
    /** Start, and keep charging, only while a fresh tariff granted to charging is at or below this. */
    tariff: z.strictObject({ maxImportPerKwh: range(L.maxImportPerKwh), currency: Currency }).nullable(),
    /** An independent meter on the charger's circuit, on another device: for contradictions only. */
    meter: z.strictObject({ powerValueId: ValueId, maxAgeS: whole(L.meterMaxAgeS) }).nullable(),
    /** The price of a measured session's payment request, in whole minor units (cents) per kWh. Never a payment. */
    payment: z.strictObject({ pricePerKwhMinor: whole(L.pricePerKwhMinor), currency: Currency }).nullable(),
    alerts: z.strictObject({
      minRole: z.enum(['admin', 'owner']),
      quiet: z.enum(['respect', 'break_through']),
    }),
  })
  .refine(
    (c) =>
      c.words.current === null
        ? c.limits.minCurrentA === null && c.limits.maxCurrentA === null && c.limits.nominalCurrentA !== null
        : c.limits.minCurrentA !== null && c.limits.maxCurrentA !== null && c.limits.nominalCurrentA === null,
    'current limits with a current word, a nominal current without',
  )
  .refine(
    (c) => c.meter === null || deviceOfValue(c.meter.powerValueId) !== c.deviceId,
    'a meter of its own',
  );
export type Charger = z.infer<typeof Charger>;

/** A shared supply (a feeder or the main connection): its phase currents and limit, for the chargers it lists. */
export const ChargingSupply = z
  .strictObject({
    id: ChargingItemId,
    /** In order: the last are lowered first and raised last. */
    chargers: Ids,
    phaseValueIds: z.array(ValueId).min(1).max(L.phases).refine(unique, 'each once'),
    limitA: range(L.supplyLimitA),
    /** Current rises again only below `limitA − recoverMarginA`. */
    recoverMarginA: range(L.recoverMarginA),
    maxAgeS: whole(L.supplyMaxAgeS),
  })
  .refine((s) => s.recoverMarginA * 2 <= s.limitA, 'a margin of at most half the limit');
export type ChargingSupply = z.infer<typeof ChargingSupply>;

/** A condition elsewhere that stops and blocks the chargers it lists, and no others. Stale or missing blocks too. */
export const ChargingInterlock = z.strictObject({
  id: ChargingItemId,
  chargers: Ids,
  valueId: ValueId,
  blockWhen: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('on'), on: z.boolean() }),
    z.strictObject({
      kind: z.literal('state'),
      states: z.array(StateWord).min(1).max(L.interlockStates).refine(unique, 'each once'),
    }),
    z.strictObject({ kind: z.literal('above'), value: z.number().min(-1e6).max(1e6), unit: Unit }),
  ]),
  maxAgeS: whole(L.interlockMaxAgeS),
});
export type ChargingInterlock = z.infer<typeof ChargingInterlock>;

/* Items of a draft ------------------------------------------------------------------------------------------------ */

export const CHARGING_LIST_SECTIONS = ['charger', 'supply', 'interlock'] as const;

export const ChargingSetupItem = z.discriminatedUnion('section', [
  z.strictObject({ section: z.literal('charger'), item: Charger }),
  z.strictObject({ section: z.literal('supply'), item: ChargingSupply }),
  z.strictObject({ section: z.literal('interlock'), item: ChargingInterlock }),
]);
export type ChargingSetupItem = z.infer<typeof ChargingSetupItem>;

export const ChargingSetupRemove = z.strictObject({
  section: z.enum(CHARGING_LIST_SECTIONS),
  id: ChargingItemId,
});
export type ChargingSetupRemove = z.infer<typeof ChargingSetupRemove>;

export const CHARGING_SECTION_MAX = {
  charger: L.chargers,
  supply: L.supplies,
  interlock: L.interlocks,
} as const satisfies Record<(typeof CHARGING_LIST_SECTIONS)[number], number>;

/* Status rows ----------------------------------------------------------------------------------------------------- */

export const CHARGER_PHASES = [
  'idle',
  'starting',
  'active',
  'stopping',
  'completed',
  'yielded',
  'interrupted',
] as const;
export const ChargerPhase = z.enum(CHARGER_PHASES);

/** Why a charger doesn't start now, or what it last did: words the apps' catalogs say. At most this many. */
export const CHARGER_WORDS_MAX = 16;
const Words = z.array(StateWord).max(CHARGER_WORDS_MAX).refine(unique, 'each once');

/**
 * One charger: switched on or not, its phase, the session so far (measured from its own counter, or not measured),
 * why it doesn't start now (`blocks`), a person's pause or `charge_now` and until when, and the current last confirmed
 * by a reading. Always simulated.
 */
export const ChargerRow = z
  .strictObject({
    charger: ChargingItemId,
    enabled: z.boolean(),
    phase: ChargerPhase,
    session: z
      .strictObject({
        opened: Timestamp,
        firstStart: Timestamp.nullable(),
        energyKwh: z
          .number()
          .min(0)
          .max(L.maxSessionKwh.max * 2)
          .nullable(),
        measured: z.boolean(),
        starts: z.int().min(0).max(L.maxStartsPerSession.max),
      })
      .nullable(),
    blocks: Words,
    override: z.strictObject({ kind: z.enum(['pause', 'charge_now']), until: Timestamp }).nullable(),
    confirmedCurrentA: z.number().min(0).max(L.currentA.max).nullable(),
    stopReason: StateWord.nullable(),
    simulated: z.literal(true),
  })
  .refine(
    (c) => c.session === null || c.session.measured || c.session.energyKwh === null,
    'no energy unmeasured',
  )
  .refine((c) => c.phase !== 'yielded' || c.session !== null, 'a person takes over a session');
export type ChargerRow = z.infer<typeof ChargerRow>;

/** A shared supply now: the highest phase current read, whether that is fresh, and how much room is left. */
export const ChargingSupplyRow = z.strictObject({
  supply: ChargingItemId,
  limitA: range(L.supplyLimitA),
  highestA: z.number().min(0).max(1_000).nullable(),
  fresh: z.boolean(),
  /** Lowered chargers wait for the current to fall below `limitA − recoverMarginA`. */
  lowering: z.boolean(),
  chargers: Ids,
});
export type ChargingSupplyRow = z.infer<typeof ChargingSupplyRow>;
