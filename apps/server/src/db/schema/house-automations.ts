/**
 * Whombat House's automation tables (migration 0095): house automations, helpers, sequences, deadlines, each house's
 * automation state and its watch alerts.
 *
 * Whombat House is gone: nothing reads or writes these tables any more. They stay, untyped, with their migrations so
 * drizzle-kit still knows them, until a later release drops them.
 */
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
    owner: text('owner'),
    targetRunner: text('target_runner').notNull(),
    placementReasons: jsonb('placement_reasons').notNull().default([]),
    state: text('state').notNull(),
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
    definition: jsonb('definition').notNull(),
    state: jsonb('state').notNull(),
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
    definition: jsonb('definition').notNull(),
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
    deadline: jsonb('deadline').notNull(),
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
  presence: jsonb('presence').notNull().default({}),
  alarmFiringStartedAtMs: bigint('alarm_firing_started_at_ms', { mode: 'number' }),
  scheduleAnchors: jsonb('schedule_anchors').notNull().default({}),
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
    checkId: text('check_id').notNull(),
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
