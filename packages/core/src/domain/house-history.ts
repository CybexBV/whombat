/**
 * Whombat House history, energy figures, and Home Assistant long-term statistics import schemas.
 * Pure Zod definitions shared by the server, web, and phone.
 */
import { z } from 'zod';
import {
  HouseCapabilityId,
  HouseDeviceId,
  HouseHistoryImportId,
  HouseId,
  HouseRoomId,
  HouseSourceId,
} from '../ids.js';
import { Count, Cursor, Timestamp } from './common.js';
import { HouseEngineKind, HouseNameNumber, HousePhase } from './house.js';
import { HouseNameKey } from './house-names.js';

// ---------------------------------------------------------------------------------------------------------------
// Capability History
// ---------------------------------------------------------------------------------------------------------------

export const HOUSE_HISTORY_STAT_KINDS = ['measurement', 'total'] as const;
export const HouseHistoryStatKind = z.enum(HOUSE_HISTORY_STAT_KINDS);
export type HouseHistoryStatKind = z.infer<typeof HouseHistoryStatKind>;

export const HOUSE_HISTORY_RESOLUTIONS = ['5m', '1h', '1d'] as const;
export const HouseHistoryResolution = z.enum(HOUSE_HISTORY_RESOLUTIONS);
export type HouseHistoryResolution = z.infer<typeof HouseHistoryResolution>;

export const HouseHistoryResolutionQuery = z.enum(['auto', '5m', '1h', '1d']);
export type HouseHistoryResolutionQuery = z.infer<typeof HouseHistoryResolutionQuery>;

export const HOUSE_HISTORY_RANGES = ['24h', '7d', '30d', '1y', 'custom'] as const;
export const HouseHistoryRange = z.enum(HOUSE_HISTORY_RANGES);
export type HouseHistoryRange = z.infer<typeof HouseHistoryRange>;

export const HouseHistoryOrigin = z.enum(['whombat', 'ha_import', 'mixed']);
export type HouseHistoryOrigin = z.infer<typeof HouseHistoryOrigin>;

export const HouseHistoryStoredOrigin = z.enum(['whombat', 'ha_import']);
export type HouseHistoryStoredOrigin = z.infer<typeof HouseHistoryStoredOrigin>;

export const HouseHistoryPoint = z.object({
  start: Timestamp,
  end: Timestamp,
  /** Arithmetic mean over the bucket (measurements). */
  mean: z.number().nullable(),
  /** Minimum value over the bucket (measurements). */
  min: z.number().nullable(),
  /** Maximum value over the bucket (measurements). */
  max: z.number().nullable(),
  /** Cumulative total at the end of the bucket (totals). */
  sum: z.number().nullable(),
  /** Last observed sensor state at the end of the bucket. */
  state: z.number().nullable(),
  /** Non-negative increase during this bucket (totals). */
  change: z.number().nullable(),
  samples: Count,
  origin: HouseHistoryOrigin,
});
export type HouseHistoryPoint = z.infer<typeof HouseHistoryPoint>;

export const HouseHistorySummary = z.object({
  mean: z.number().nullable(),
  min: z.number().nullable(),
  max: z.number().nullable(),
  totalChange: z.number().nullable(),
  latestState: z.number().nullable(),
  pointCount: Count,
});
export type HouseHistorySummary = z.infer<typeof HouseHistorySummary>;

export const HouseCapabilityHistoryResponse = z.object({
  houseId: HouseId,
  deviceId: HouseDeviceId,
  capabilityId: HouseCapabilityId,
  name: z.string().min(1).max(120),
  nameKey: HouseNameKey.optional(),
  nameNumber: HouseNameNumber.optional(),
  statKind: HouseHistoryStatKind,
  unit: z.string().max(32).nullable(),
  resolution: HouseHistoryResolution,
  rangeStart: Timestamp,
  rangeEnd: Timestamp,
  summary: HouseHistorySummary,
  points: z.array(HouseHistoryPoint),
  nextCursor: Cursor.nullable(),
});
export type HouseCapabilityHistoryResponse = z.infer<typeof HouseCapabilityHistoryResponse>;

// ---------------------------------------------------------------------------------------------------------------
// House Energy
// ---------------------------------------------------------------------------------------------------------------

export const HOUSE_ENERGY_PERIODS = ['day', 'week', 'month', 'year'] as const;
export const HouseEnergyPeriod = z.enum(HOUSE_ENERGY_PERIODS);
export type HouseEnergyPeriod = z.infer<typeof HouseEnergyPeriod>;

export const HouseEnergyBucketResolution = z.enum(['hour', 'day', 'month']);
export type HouseEnergyBucketResolution = z.infer<typeof HouseEnergyBucketResolution>;

export const HOUSE_ENERGY_ROLES = [
  'grid_in',
  'grid_out',
  'solar',
  'battery_in',
  'battery_out',
  'device',
] as const;
export const HouseEnergyRole = z.enum(HOUSE_ENERGY_ROLES);
export type HouseEnergyRole = z.infer<typeof HouseEnergyRole>;

const HaStatisticId = z.string().min(1).max(256);

/**
 * The energy setup a Home Assistant source has in its own Energy dashboard (`energy/get_prefs`), as statistic ids per
 * role: which counters are the grid's, the sun's and the battery's, and which devices it lists.
 */
export const HouseHaEnergyPrefs = z.object({
  gridIn: z.array(HaStatisticId).max(50),
  gridOut: z.array(HaStatisticId).max(50),
  solar: z.array(HaStatisticId).max(50),
  batteryIn: z.array(HaStatisticId).max(50),
  batteryOut: z.array(HaStatisticId).max(50),
  devices: z.array(HaStatisticId).max(300),
});
export type HouseHaEnergyPrefs = z.infer<typeof HouseHaEnergyPrefs>;

/**
 * The house's energy meter picks keyed by Whombat capability id so roles survive device moves off Home Assistant and
 * stay active while Home Assistant is paused or gone.
 */
export const HouseEnergyPicks = z.object({
  gridIn: z.array(HouseCapabilityId).max(50),
  gridOut: z.array(HouseCapabilityId).max(50),
  solar: z.array(HouseCapabilityId).max(50),
  batteryIn: z.array(HouseCapabilityId).max(50),
  batteryOut: z.array(HouseCapabilityId).max(50),
  devices: z.array(HouseCapabilityId).max(300),
});
export type HouseEnergyPicks = z.infer<typeof HouseEnergyPicks>;

export const HOUSE_ENERGY_PICKS_ORIGINS = ['owner', 'ha_seed'] as const;
export const HouseEnergyPicksOrigin = z.enum(HOUSE_ENERGY_PICKS_ORIGINS);
export type HouseEnergyPicksOrigin = z.infer<typeof HouseEnergyPicksOrigin>;

/** Persisted in `houses.energy_picks`: the capability picks and whether the owner saved them or Whombat seeded them. */
export const HouseEnergyPicksSetting = z.object({
  picks: HouseEnergyPicks,
  origin: HouseEnergyPicksOrigin,
});
export type HouseEnergyPicksSetting = z.infer<typeof HouseEnergyPicksSetting>;

export const HOUSE_ENERGY_PICKS_SOURCES = ['owner', 'ha_seed', 'suggested'] as const;
export const HouseEnergyPicksSource = z.enum(HOUSE_ENERGY_PICKS_SOURCES);
export type HouseEnergyPicksSource = z.infer<typeof HouseEnergyPicksSource>;

/** One `kWh` total meter the owner may assign to an energy role in House settings. */
export const HouseEnergyCandidate = z.object({
  capabilityId: HouseCapabilityId,
  deviceId: HouseDeviceId,
  deviceName: z.string().min(1).max(120),
  deviceNameKey: HouseNameKey.nullable().optional(),
  deviceNameNumber: HouseNameNumber.nullable().optional(),
  capName: z.string().min(1).max(120),
  capNameKey: HouseNameKey.nullable().optional(),
  capPhase: HousePhase.nullable().optional(),
  roomId: HouseRoomId.nullable(),
  roomName: z.string().max(80).nullable(),
  sourceId: HouseSourceId,
  sourceName: z.string().min(1).max(120),
  engine: HouseEngineKind,
  sourceEnabled: z.boolean(),
  suggestedRole: HouseEnergyRole.nullable(),
});
export type HouseEnergyCandidate = z.infer<typeof HouseEnergyCandidate>;

export const HouseEnergyTotals = z.object({
  gridInKwh: z.number().min(0).nullable(),
  gridOutKwh: z.number().min(0).nullable(),
  solarKwh: z.number().min(0).nullable(),
  batteryInKwh: z.number().min(0).nullable(),
  batteryOutKwh: z.number().min(0).nullable(),
  /** Derived household consumption over the period when flow or device totals exist. */
  homeKwh: z.number().min(0).nullable(),
  /** Share of home consumption covered without grid import (0–100), when computable. */
  selfSufficiencyPct: z.number().min(0).max(100).nullable(),
});
export type HouseEnergyTotals = z.infer<typeof HouseEnergyTotals>;

export const HouseEnergyBucket = z.object({
  start: Timestamp,
  end: Timestamp,
  /** Local calendar key in the house timezone (`YYYY-MM-DDTHH`, `YYYY-MM-DD`, or `YYYY-MM`). */
  labelKey: z.string().min(1).max(32),
  gridInKwh: z.number().min(0).nullable(),
  gridOutKwh: z.number().min(0).nullable(),
  solarKwh: z.number().min(0).nullable(),
  batteryInKwh: z.number().min(0).nullable(),
  batteryOutKwh: z.number().min(0).nullable(),
});
export type HouseEnergyBucket = z.infer<typeof HouseEnergyBucket>;

export const HouseEnergyDeviceConsumption = z.object({
  deviceId: HouseDeviceId,
  capabilityId: HouseCapabilityId,
  name: z.string().min(1).max(120),
  nameKey: HouseNameKey.optional(),
  nameNumber: HouseNameNumber.optional(),
  roomId: HouseRoomId.nullable(),
  roomName: z.string().max(80).nullable(),
  energyKwh: z.number().min(0),
  sharePct: z.number().min(0).max(100).nullable(),
});
export type HouseEnergyDeviceConsumption = z.infer<typeof HouseEnergyDeviceConsumption>;

export const HouseEnergyDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export type HouseEnergyDate = z.infer<typeof HouseEnergyDate>;

export const HouseEnergyResponse = z.object({
  houseId: HouseId,
  period: HouseEnergyPeriod,
  /** Anchor calendar date in the house's timezone (`YYYY-MM-DD`). */
  date: HouseEnergyDate,
  timeZone: z.string().min(1).max(64),
  rangeStart: Timestamp,
  rangeEnd: Timestamp,
  bucketResolution: HouseEnergyBucketResolution,
  /** True when the viewer may see house-wide grid/solar/battery flow (owner or `technical`). */
  hasHouseFlow: z.boolean(),
  totals: HouseEnergyTotals,
  buckets: z.array(HouseEnergyBucket),
  devices: z.array(HouseEnergyDeviceConsumption),
  totalDevices: Count,
  nextCursor: Cursor.nullable(),
});
export type HouseEnergyResponse = z.infer<typeof HouseEnergyResponse>;

// ---------------------------------------------------------------------------------------------------------------
// Home Assistant Long-Term Statistics Import
// ---------------------------------------------------------------------------------------------------------------

export const HOUSE_HISTORY_IMPORT_STATES = ['pending', 'running', 'done', 'failed'] as const;
export const HouseHistoryImportState = z.enum(HOUSE_HISTORY_IMPORT_STATES);
export type HouseHistoryImportState = z.infer<typeof HouseHistoryImportState>;

/** Why one sensor of an import brought nothing: Home Assistant has no statistic by that id, or not one of its kind. */
export const HOUSE_HISTORY_IMPORT_SENSOR_ERRORS = [
  'not_found',
  'incompatible_unit',
  'incompatible_kind',
] as const;
export const HouseHistoryImportSensorError = z.enum(HOUSE_HISTORY_IMPORT_SENSOR_ERRORS);
export type HouseHistoryImportSensorError = z.infer<typeof HouseHistoryImportSensorError>;

/**
 * Why an import stopped (or waits to try again): Home Assistant away, refusing the read, or refusing the statistics to
 * this connection's user.
 */
export const HOUSE_HISTORY_IMPORT_ERRORS = ['source_unavailable', 'source_refused', 'access_denied'] as const;
export const HouseHistoryImportError = z.enum(HOUSE_HISTORY_IMPORT_ERRORS);
export type HouseHistoryImportError = z.infer<typeof HouseHistoryImportError>;

/**
 * One sensor's checkpoint inside `house_history_imports.mappings`. The import reads back in time, newest page first:
 * `rangeEnd` is where it began, `cursorAt` the end of the next page to read, `rangeStart` where Home Assistant's
 * history turned out to start.
 */
export const HouseHistoryImportSensorState = z.object({
  capabilityId: HouseCapabilityId,
  haEntityId: z.string().min(1).max(256),
  statKind: HouseHistoryStatKind,
  targetUnit: z.string().min(1).max(32),
  haUnit: z.string().max(32).nullable(),
  rangeStart: Timestamp.nullable(),
  rangeEnd: Timestamp.nullable(),
  cursorAt: Timestamp.nullable(),
  importedHours: Count,
  skippedOverlapHours: Count,
  done: z.boolean(),
  /** For a moved device: the part of the move's hour before the move came over too. */
  moveHourDone: z.boolean().optional(),
  error: HouseHistoryImportSensorError.nullable(),
});
export type HouseHistoryImportSensorState = z.infer<typeof HouseHistoryImportSensorState>;

export const HouseHistoryImportJobView = z.object({
  id: HouseHistoryImportId,
  houseId: HouseId,
  sourceId: HouseSourceId,
  deviceId: HouseDeviceId,
  state: HouseHistoryImportState,
  sensorCount: Count,
  sensorsDone: Count,
  importedHours: Count,
  skippedOverlapHours: Count,
  errorCode: HouseHistoryImportError.nullable(),
  /** Sensors that brought nothing, and why. */
  sensorErrors: z
    .array(z.object({ capabilityId: HouseCapabilityId, error: HouseHistoryImportSensorError }))
    .max(100),
  startedAt: Timestamp.nullable(),
  completedAt: Timestamp.nullable(),
  createdAt: Timestamp,
  updatedAt: Timestamp,
});
export type HouseHistoryImportJobView = z.infer<typeof HouseHistoryImportJobView>;
