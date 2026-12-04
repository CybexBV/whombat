/**
 * Whombat House automations tables (migration 0095_house_automations):
 * - `house_automations`: runner ownership (`house` | `server`), placement reasons, lifecycle transition
 *   state (`running_in_house`, `running_in_server`, `turning_off`, `moving_to_house`, `moving_to_server`,
 *   `off`, `draft`), revision acks, pending turn-off/move timestamps, and why Whombat switched it off itself.
 * - `house_helpers`: persisted mode/number/timer helpers with last-writer-wins `changed_at_ms`.
 * - `house_sequences`: named house action sequences.
 * - `house_automation_deadlines`: persisted server-side watering valve and siren shutoff deadlines.
 * - `house_automation_state`: per-house presence map and the server engine's alarm firing window, schedule anchors
 *   and last active time (its own table, so `houses` needs no change). The house's spot is the box's place.
 * - `house_automation_alerts`: active/resolved watch alerts for What Whombat watches (`house.automation_failed`,
 *   `house.automation_refused`, `house.automation_deadline_failed`).
 */
import type {
  HouseAutomationDeadline,
  HouseAutomationRunnerKind,
  HouseAutomationRuntimeState,
  HouseAutomationWatchCheckId,
  HouseHelperDefinition,
  HouseHelperState,
  HousePresenceState,
  HouseSequenceDefinition,
} from '@whombat/core';
import { bigint, index, integer, jsonb, pgTable, text, uniqueIndex } from 'drizzle-orm/pg-core';
import { automations } from './automations';
import { ts } from './common';
import { houses } from './house';
import { burrows } from './tenancy';

export const houseAutomations = pgTable(
  'house_automations',
  {
    automationId: text('automation_id')
      .primaryKey()
      .references(() => automations.id, { onDelete: 'cascade' }),
    burrowId: text('burrow_id')
      .notNull()
      .references(() => burrows.id, { onDelete: 'cascade' }),
    houseId: text('house_id')
      .notNull()
      .references(() => houses.id, { onDelete: 'cascade' }),
    owner: text('owner').$type<HouseAutomationRunnerKind | null>(),
    targetRunner: text('target_runner').$type<HouseAutomationRunnerKind>().notNull(),
    placementReasons: jsonb('placement_reasons').$type<string[]>().notNull().default([]),
    state: text('state').$type<HouseAutomationRuntimeState>().notNull(),
    revision: integer('revision').notNull().default(1),
    houseAckRevision: integer('house_ack_revision'),
    pendingSince: ts('pending_since'),
    turningOffNotifiedAt: ts('turning_off_notified_at'),
    /**
     * Whombat switched it off itself because one of its devices may no longer be used (the refusal's code), so it
     * switches it on again once that is allowed; null once its person switched it on or off, changed or published it.
     */
    offReason: text('off_reason'),
    updatedAt: ts('updated_at').notNull(),
  },
  (t) => [
    index('house_automations_burrow_state_idx').on(t.burrowId, t.state),
    index('house_automations_house_idx').on(t.houseId),
  ],
);

export const houseHelpers = pgTable(
  'house_helpers',
  {
    id: text('id').primaryKey(),
    burrowId: text('burrow_id')
      .notNull()
      .references(() => burrows.id, { onDelete: 'cascade' }),
    houseId: text('house_id')
      .notNull()
      .references(() => houses.id, { onDelete: 'cascade' }),
    definition: jsonb('definition').$type<HouseHelperDefinition>().notNull(),
    state: jsonb('state').$type<HouseHelperState>().notNull(),
    changedAtMs: bigint('changed_at_ms', { mode: 'number' }).notNull(),
    updatedAt: ts('updated_at').notNull(),
  },
  (t) => [index('house_helpers_house_idx').on(t.houseId)],
);

export const houseSequences = pgTable(
  'house_sequences',
  {
    id: text('id').primaryKey(),
    burrowId: text('burrow_id')
      .notNull()
      .references(() => burrows.id, { onDelete: 'cascade' }),
    houseId: text('house_id')
      .notNull()
      .references(() => houses.id, { onDelete: 'cascade' }),
    definition: jsonb('definition').$type<HouseSequenceDefinition>().notNull(),
    updatedAt: ts('updated_at').notNull(),
  },
  (t) => [index('house_sequences_house_idx').on(t.houseId)],
);

export const houseAutomationDeadlines = pgTable(
  'house_automation_deadlines',
  {
    id: text('id').primaryKey(),
    burrowId: text('burrow_id')
      .notNull()
      .references(() => burrows.id, { onDelete: 'cascade' }),
    houseId: text('house_id')
      .notNull()
      .references(() => houses.id, { onDelete: 'cascade' }),
    deadline: jsonb('deadline').$type<HouseAutomationDeadline>().notNull(),
    deadlineAt: ts('deadline_at').notNull(),
    updatedAt: ts('updated_at').notNull(),
  },
  (t) => [index('house_automation_deadlines_house_idx').on(t.houseId, t.deadlineAt)],
);

export const houseAutomationState = pgTable('house_automation_state', {
  houseId: text('house_id')
    .primaryKey()
    .references(() => houses.id, { onDelete: 'cascade' }),
  burrowId: text('burrow_id')
    .notNull()
    .references(() => burrows.id, { onDelete: 'cascade' }),
  presence: jsonb('presence').$type<Record<string, HousePresenceState>>().notNull().default({}),
  alarmFiringStartedAtMs: bigint('alarm_firing_started_at_ms', { mode: 'number' }),
  scheduleAnchors: jsonb('schedule_anchors').$type<Record<string, number>>().notNull().default({}),
  lastActiveAtMs: bigint('last_active_at_ms', { mode: 'number' }),
  updatedAt: ts('updated_at').notNull(),
});

export const houseAutomationAlerts = pgTable(
  'house_automation_alerts',
  {
    id: text('id').primaryKey(),
    burrowId: text('burrow_id')
      .notNull()
      .references(() => burrows.id, { onDelete: 'cascade' }),
    houseId: text('house_id')
      .notNull()
      .references(() => houses.id, { onDelete: 'cascade' }),
    checkId: text('check_id').$type<HouseAutomationWatchCheckId>().notNull(),
    subject: text('subject').notNull(),
    automationId: text('automation_id'),
    deviceId: text('device_id'),
    code: text('code'),
    detail: text('detail'),
    occurredAt: ts('occurred_at').notNull(),
    resolvedAt: ts('resolved_at'),
  },
  (t) => [
    uniqueIndex('house_automation_alerts_house_check_subject_idx').on(t.houseId, t.checkId, t.subject),
    index('house_automation_alerts_burrow_open_idx').on(t.burrowId, t.resolvedAt),
  ],
);

export type HouseAutomationRow = typeof houseAutomations.$inferSelect;
export type HouseHelperRow = typeof houseHelpers.$inferSelect;
export type HouseSequenceRow = typeof houseSequences.$inferSelect;
export type HouseAutomationDeadlineRow = typeof houseAutomationDeadlines.$inferSelect;
export type HouseAutomationStateRow = typeof houseAutomationState.$inferSelect;
export type HouseAutomationAlertRow = typeof houseAutomationAlerts.$inferSelect;
