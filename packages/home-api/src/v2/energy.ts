/**
 * Home API 2.8: energy for any home (`energy` with period bars and role-based sources, `energy.sources`,
 * `energy.sources.set`, `energy.tariff`, `energy.tariff.set`) and multi-range `history` (week/month/year from the
 * hourly and daily tiers), while keeping 2.7's default day views working unchanged.
 */
import { z } from 'zod';
import { Energy, HistoryInput } from '../calls.js';
import {
  CubicMeters,
  Day,
  DeviceId,
  deviceOfValue,
  KilowattHours,
  Name,
  Seconds,
  Timestamp,
  Unit,
  ValueId,
} from '../common.js';

/** The minor of major 2 that adds role-based energy sources, period bars, fixed tariffs and ranged history. */
export const HOME_ENERGY_MINOR = 8;

/* Energy sources by role ----------------------------------------------------------------------------------------- */

/** Energy roles a home can map to any device value (picked automatically by the box or set by an admin). */
export const ENERGY_ROLES = ['grid', 'solar', 'battery', 'car', 'gas'] as const;
export const EnergyRole = z.enum(ENERGY_ROLES);
export type EnergyRole = z.infer<typeof EnergyRole>;

/** How an energy role assignment was chosen: automatically by the box or explicitly by an admin. */
export const EnergySourceOrigin = z.enum(['auto', 'manual']);
export type EnergySourceOrigin = z.infer<typeof EnergySourceOrigin>;

/** A device + value reference (value must belong to device). */
export const EnergyValueRef = z
  .strictObject({
    device: DeviceId,
    value: ValueId,
  })
  .refine((r) => deviceOfValue(r.value) === r.device, 'value must belong to device');
export type EnergyValueRef = z.infer<typeof EnergyValueRef>;

/** A candidate device + value that fits an energy role, offered to admins in `energy.sources`. */
export const EnergySourceCandidate = z
  .object({
    device: DeviceId,
    deviceName: Name,
    value: ValueId,
    valueName: Name,
  })
  .refine((c) => deviceOfValue(c.value) === c.device, 'value must belong to device');
export type EnergySourceCandidate = z.infer<typeof EnergySourceCandidate>;

/** One role's current assignment and available candidates (`energy.sources`). */
export const EnergySourceAssignment = z.object({
  role: EnergyRole,
  /** Primary device+value reference for this role; null when unassigned. */
  ref: EnergyValueRef.nullable(),
  /** Optional return/export or discharge value reference (e.g. grid export or battery out). */
  returnRef: EnergyValueRef.nullable().optional(),
  origin: EnergySourceOrigin,
  candidates: z.array(EnergySourceCandidate).max(64),
});
export type EnergySourceAssignment = z.infer<typeof EnergySourceAssignment>;

export const EnergySources = z.object({
  sources: z.array(EnergySourceAssignment).max(ENERGY_ROLES.length),
});
export type EnergySources = z.infer<typeof EnergySources>;

/** Setting for one energy role: `'auto'` (box picks), `null` (clear), or an explicit device+value reference. */
export const EnergyRoleSetting = z.union([
  z.literal('auto'),
  z.null(),
  z
    .strictObject({
      device: DeviceId,
      value: ValueId,
      returnValue: ValueId.nullable().optional(),
    })
    .refine(
      (r) =>
        deviceOfValue(r.value) === r.device &&
        (r.returnValue == null || deviceOfValue(r.returnValue) === r.device),
      'value must belong to device',
    ),
]);
export type EnergyRoleSetting = z.infer<typeof EnergyRoleSetting>;

export const EnergySourcesSetInput = z
  .strictObject({
    grid: EnergyRoleSetting.optional(),
    solar: EnergyRoleSetting.optional(),
    battery: EnergyRoleSetting.optional(),
    car: EnergyRoleSetting.optional(),
    gas: EnergyRoleSetting.optional(),
  })
  .refine(
    (v) =>
      v.grid !== undefined ||
      v.solar !== undefined ||
      v.battery !== undefined ||
      v.car !== undefined ||
      v.gas !== undefined,
    'set at least one role',
  );
export type EnergySourcesSetInput = z.infer<typeof EnergySourcesSetInput>;

/** Compact per-role source summary included on `energy`'s view. */
export const EnergyViewSource = z
  .object({
    device: DeviceId,
    value: ValueId,
    returnValue: ValueId.nullable().optional(),
    origin: EnergySourceOrigin,
  })
  .refine(
    (r) =>
      deviceOfValue(r.value) === r.device &&
      (r.returnValue == null || deviceOfValue(r.returnValue) === r.device),
    'value must belong to device',
  );
export type EnergyViewSource = z.infer<typeof EnergyViewSource>;

export const EnergyViewSources = z.object({
  grid: EnergyViewSource.nullable(),
  solar: EnergyViewSource.nullable(),
  battery: EnergyViewSource.nullable(),
  car: EnergyViewSource.nullable(),
  gas: EnergyViewSource.nullable(),
});
export type EnergyViewSources = z.infer<typeof EnergyViewSources>;

/* Fixed tariff --------------------------------------------------------------------------------------------------- */

const ClockTime = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);

/** Optional second (low / off-peak) tariff rate and daily window in the home's local time zone. */
export const EnergyLowTariff = z.strictObject({
  importPerKwh: z.number().min(0).max(100),
  exportPerKwh: z.number().min(-10).max(100).optional(),
  /** Local start time of the low tariff (`HH:MM`, e.g. `23:00`). */
  start: ClockTime,
  /** Local end time of the low tariff (`HH:MM`, e.g. `07:00`). */
  end: ClockTime,
  /** Whether weekends run on the low tariff all day. */
  weekends: z.boolean().default(true),
});
export type EnergyLowTariff = z.infer<typeof EnergyLowTariff>;

/** Fixed energy tariff in EUR (price per kWh import, per kWh export, per m³ gas, plus optional low tariff). */
export const EnergyTariff = z.strictObject({
  currency: z.literal('EUR'),
  importPerKwh: z.number().min(0).max(100),
  exportPerKwh: z.number().min(-10).max(100),
  gasPerM3: z.number().min(0).max(100),
  low: EnergyLowTariff.nullable(),
});
export type EnergyTariff = z.infer<typeof EnergyTariff>;

export const EnergyTariffOutput = z.object({
  tariff: EnergyTariff.nullable(),
});
export type EnergyTariffOutput = z.infer<typeof EnergyTariffOutput>;

export const EnergyTariffSetInput = z.strictObject({
  tariff: EnergyTariff.nullable(),
});
export type EnergyTariffSetInput = z.infer<typeof EnergyTariffSetInput>;

/* Energy periods and bars ---------------------------------------------------------------------------------------- */

export const ENERGY_PERIODS = ['day', 'week', 'month', 'year'] as const;
export const EnergyPeriod = z.enum(ENERGY_PERIODS);
export type EnergyPeriod = z.infer<typeof EnergyPeriod>;

export const ENERGY_BAR_BUCKETS = ['hour', 'day', 'month'] as const;
export const EnergyBarBucket = z.enum(ENERGY_BAR_BUCKETS);
export type EnergyBarBucket = z.infer<typeof EnergyBarBucket>;

/** The most bars in one energy period answer (31 days in a month; 25 hours on a DST fallback day; 12 months). */
export const ENERGY_BARS_MAX = 31;

/** Input of `energy`: optional `period` and `day` (omitting both keeps 2.7's default today view working). */
export const HomeEnergyInput = z.object({
  period: EnergyPeriod.optional(),
  day: Day.optional(),
});
export type HomeEnergyInput = z.infer<typeof HomeEnergyInput>;

/** One bar of an energy period: an hour (`day`), a day (`week`/`month`), or a month (`year`). */
export const EnergyBar = z.object({
  start: Timestamp,
  gridImport: KilowattHours.nullable(),
  gridExport: KilowattHours.nullable(),
  solar: KilowattHours.nullable(),
  batteryIn: KilowattHours.nullable(),
  batteryOut: KilowattHours.nullable(),
  car: KilowattHours.nullable(),
  gas: CubicMeters.nullable(),
  /** Estimated net cost in EUR (negative when export earns more than import + gas); null without a tariff. */
  cost: z.number().min(-100_000).max(100_000).nullable(),
});
export type EnergyBar = z.infer<typeof EnergyBar>;

export const EnergyTotals = z.object({
  gridImport: KilowattHours.nullable(),
  gridExport: KilowattHours.nullable(),
  solar: KilowattHours.nullable(),
  batteryIn: KilowattHours.nullable(),
  batteryOut: KilowattHours.nullable(),
  car: KilowattHours.nullable(),
  gas: CubicMeters.nullable(),
  cost: z.number().min(-1_000_000).max(1_000_000).nullable(),
});
export type EnergyTotals = z.infer<typeof EnergyTotals>;

export const EnergyPeriodView = z.object({
  period: EnergyPeriod,
  day: Day,
  from: Day,
  to: Day,
  bucket: EnergyBarBucket,
  currency: z.literal('EUR'),
  bars: z.array(EnergyBar).max(ENERGY_BARS_MAX),
  totals: EnergyTotals,
});
export type EnergyPeriodView = z.infer<typeof EnergyPeriodView>;

/** Home API 2.8 `energy` output: keeps all of 2.7's day view and adds role-based `sources` and `period` bars. */
export const HomeEnergy = Energy.extend({
  /** From Home API 2.8: sources assigned to each energy role. Absent for askers below 2.8. */
  sources: EnergyViewSources.optional(),
  /** From Home API 2.8: period bars and totals. Absent for askers below 2.8. */
  period: EnergyPeriodView.optional(),
});
export type HomeEnergy = z.infer<typeof HomeEnergy>;

/* Multi-range history -------------------------------------------------------------------------------------------- */

export const HISTORY_RANGES = ['day', 'week', 'month', 'year'] as const;
export const HistoryRange = z.enum(HISTORY_RANGES);
export type HistoryRange = z.infer<typeof HistoryRange>;

export const HISTORY_TIERS = ['raw', 'hourly', 'daily'] as const;
export const HistoryTier = z.enum(HISTORY_TIERS);
export type HistoryTier = z.infer<typeof HistoryTier>;

/** Most points in a ranged history series: 366 days in a leap year from the daily tier (day: 300; week: 169). */
export const HISTORY_RANGE_POINTS_MAX = 366;

/** Input of `history`: `values` and `day` (as 2.7), plus optional `range` (`day` default, `week`/`month`/`year`). */
export const HomeHistoryInput = HistoryInput.extend({
  range: HistoryRange.optional(),
});
export type HomeHistoryInput = z.infer<typeof HomeHistoryInput>;

export const HomeHistorySeries = z.object({
  value: ValueId,
  unit: Unit,
  home: z.array(z.number().nullable()).max(HISTORY_RANGE_POINTS_MAX),
  /** Home Assistant's readings of the same, while Compare runs on a day view; null on longer ranges. */
  homeAssistant: z.array(z.number().nullable()).max(HISTORY_RANGE_POINTS_MAX).nullable(),
  /** From Home API 2.8: bucket minimums when answered from the hourly or daily tier. */
  min: z.array(z.number().nullable()).max(HISTORY_RANGE_POINTS_MAX).optional(),
  /** From Home API 2.8: bucket maximums when answered from the hourly or daily tier. */
  max: z.array(z.number().nullable()).max(HISTORY_RANGE_POINTS_MAX).optional(),
});
export type HomeHistorySeries = z.infer<typeof HomeHistorySeries>;

/** Home API 2.8 `history` output: keeps 2.7's day shape and adds `range`, `tier`, `to`, and optional `min`/`max`. */
export const HomeHistory = z.object({
  day: Day,
  start: Timestamp,
  step: Seconds,
  /** From Home API 2.8: range answered (`day`, `week`, `month`, `year`). Absent for askers below 2.8. */
  range: HistoryRange.optional(),
  /** From Home API 2.8: storage tier used (`raw`, `hourly`, `daily`). Absent for askers below 2.8. */
  tier: HistoryTier.optional(),
  /** From Home API 2.8: inclusive end day of a multi-day range. Absent for askers below 2.8. */
  to: Day.optional(),
  series: z.array(HomeHistorySeries).min(1).max(4),
});
export type HomeHistory = z.infer<typeof HomeHistory>;
