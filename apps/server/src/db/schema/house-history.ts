/**
 * Whombat House history, energy statistics, and resumable Home Assistant statistics imports:
 * - `house_history_hourly`: permanent hourly statistics per capability (`mean`/`min`/`max` for measurements;
 *   `sum`/`state`/`change` for totals), storing canonical units and `origin` (`whombat` | `ha_import`).
 * - `house_history_short`: 5-minute short-term statistics pruned past 10 days.
 * - `house_history_imports`: resumable per-source Home Assistant long-term statistics import jobs.
 *
 * - `house_history_forget`: capabilities whose history housekeeping deletes, in batches.
 *
 * Written by the commit pipeline (starting an import) or in bounded batches through `transactAccount` (the recorder's
 * flushes and the import's pages). Live device state stays in each engine; only rolled-up buckets are stored.
 */
import type {
  HouseHistoryImportError,
  HouseHistoryImportSensorState,
  HouseHistoryImportState,
  HouseHistoryStatKind,
  HouseHistoryStoredOrigin,
} from '@whombat/core';
import { doublePrecision, index, integer, jsonb, pgTable, primaryKey, text } from 'drizzle-orm/pg-core';
import { ts } from './common';
import { houseDevices, houseSources, houses } from './house';
import { burrows } from './tenancy';

export const houseHistoryHourly = pgTable(
  'house_history_hourly',
  {
    // No foreign keys: removing a house or a device marks its capabilities in `house_history_forget`, and
    // housekeeping deletes their history in batches, never inside the removal's commit. No house id either: every
    // read and delete goes by capability, and a row is about 11% smaller without it.
    capabilityId: text('capability_id').notNull(),
    bucketStart: ts('bucket_start').notNull(),
    statKind: text('stat_kind').$type<HouseHistoryStatKind>().notNull(),
    unit: text('unit').notNull(),
    mean: doublePrecision('mean'),
    min: doublePrecision('min'),
    max: doublePrecision('max'),
    sum: doublePrecision('sum'),
    state: doublePrecision('state'),
    change: doublePrecision('change'),
    samples: integer('samples').notNull().default(1),
    /** Milliseconds of the hour a known value covered (the weight of `mean` when merging). */
    coveredMs: integer('covered_ms').notNull().default(0),
    origin: text('origin').$type<HouseHistoryStoredOrigin>().notNull().default('whombat'),
    updatedAt: ts('updated_at').notNull(),
  },
  (t) => [primaryKey({ name: 'house_history_hourly_pk', columns: [t.capabilityId, t.bucketStart] })],
);

export const houseHistoryShort = pgTable(
  'house_history_short',
  {
    // No foreign keys: removing a house or a device marks its capabilities in `house_history_forget`, and
    // housekeeping deletes their history in batches, never inside the removal's commit. No house id either: every
    // read and delete goes by capability, and a row is about 11% smaller without it.
    capabilityId: text('capability_id').notNull(),
    bucketStart: ts('bucket_start').notNull(),
    statKind: text('stat_kind').$type<HouseHistoryStatKind>().notNull(),
    unit: text('unit').notNull(),
    mean: doublePrecision('mean'),
    min: doublePrecision('min'),
    max: doublePrecision('max'),
    sum: doublePrecision('sum'),
    state: doublePrecision('state'),
    change: doublePrecision('change'),
    samples: integer('samples').notNull().default(1),
    /** Milliseconds of the 5 minutes a known value covered (the weight of `mean` when merging). */
    coveredMs: integer('covered_ms').notNull().default(0),
    updatedAt: ts('updated_at').notNull(),
  },
  (t) => [
    primaryKey({ name: 'house_history_short_pk', columns: [t.capabilityId, t.bucketStart] }),
    index('house_history_short_bucket_idx').on(t.bucketStart),
  ],
);

export const houseHistoryImports = pgTable(
  'house_history_imports',
  {
    id: text('id').primaryKey(),
    houseId: text('house_id')
      .notNull()
      .references(() => houses.id, { onDelete: 'cascade' }),
    burrowId: text('burrow_id')
      .notNull()
      .references(() => burrows.id, { onDelete: 'cascade' }),
    sourceId: text('source_id')
      .notNull()
      .references(() => houseSources.id, { onDelete: 'cascade' }),
    deviceId: text('device_id')
      .notNull()
      .references(() => houseDevices.id, { onDelete: 'cascade' }),
    state: text('state').$type<HouseHistoryImportState>().notNull().default('pending'),
    mappings: jsonb('mappings').$type<HouseHistoryImportSensorState[]>().notNull().default([]),
    importedHours: integer('imported_hours').notNull().default(0),
    skippedOverlapHours: integer('skipped_overlap_hours').notNull().default(0),
    /** Runs that stopped on a passing error (Home Assistant away); a job fails for good after a few. */
    attempts: integer('attempts').notNull().default(0),
    errorCode: text('error_code').$type<HouseHistoryImportError>(),
    errorDetail: text('error_detail'),
    /** For a device that moved off Home Assistant: when it moved (the part of that hour before it comes over too). */
    moveAt: ts('move_at'),
    /** A job that waits for Home Assistant to finish an hour runs no earlier than this. */
    notBefore: ts('not_before'),
    startedAt: ts('started_at'),
    completedAt: ts('completed_at'),
    createdAt: ts('created_at').notNull(),
    updatedAt: ts('updated_at').notNull(),
  },
  (t) => [
    index('house_history_imports_source_state_idx').on(t.sourceId, t.state, t.createdAt),
    index('house_history_imports_house_device_idx').on(t.houseId, t.deviceId, t.createdAt),
  ],
);

/**
 * Capabilities whose history is to be deleted: an AFTER DELETE trigger on `house_capabilities` adds a row inside the
 * removal's commit, and housekeeping deletes the history in batches later and then the row.
 */
export const houseHistoryForget = pgTable('house_history_forget', {
  capabilityId: text('capability_id').primaryKey(),
  markedAt: ts('marked_at').notNull(),
});
