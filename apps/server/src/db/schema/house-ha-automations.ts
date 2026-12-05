/**
 * Whombat House's tables for bringing Home Assistant's automations over: what it read from Home Assistant, and what it
 * brought over.
 *
 * Whombat House is gone: nothing reads or writes these tables any more. They stay, untyped, with their migrations so
 * drizzle-kit still knows them, until a later release drops them.
 */
import { boolean, index, integer, jsonb, pgTable, primaryKey, text, uniqueIndex } from 'drizzle-orm/pg-core';
import { ts } from './common';
import { houseSources, houses } from './house';
import { burrows } from './tenancy';

export const houseHaAutomationSnapshots = pgTable(
  'house_ha_automation_snapshots',
  {
    houseId: text('house_id')
      .notNull()
      .references(() => houses.id, { onDelete: 'cascade' }),
    sourceId: text('source_id')
      .notNull()
      .references(() => houseSources.id, { onDelete: 'cascade' }),
    burrowId: text('burrow_id')
      .notNull()
      .references(() => burrows.id, { onDelete: 'cascade' }),
    snapshot: jsonb('snapshot'),
    readAt: ts('read_at'),
    updatedAt: ts('updated_at').notNull(),
  },
  (t) => [primaryKey({ name: 'house_ha_automation_snapshots_pk', columns: [t.houseId, t.sourceId] })],
);

export const houseHaAutomationImports = pgTable(
  'house_ha_automation_imports',
  {
    id: text('id').primaryKey(),
    houseId: text('house_id')
      .notNull()
      .references(() => houses.id, { onDelete: 'cascade' }),
    sourceId: text('source_id')
      .notNull()
      .references(() => houseSources.id, { onDelete: 'cascade' }),
    burrowId: text('burrow_id')
      .notNull()
      .references(() => burrows.id, { onDelete: 'cascade' }),
    itemKind: text('item_kind').notNull(),
    haEntityId: text('ha_entity_id').notNull(),
    haSourceId: text('ha_source_id'),
    name: text('name').notNull(),
    enabled: boolean('enabled').notNull().default(false),
    revision: integer('revision').notNull().default(1),
    program: jsonb('program'),
    sequence: jsonb('sequence'),
    helperDefinition: jsonb('helper_definition'),
    helperState: jsonb('helper_state'),
    selectOptionMap: jsonb('select_option_map'),
    scene: jsonb('scene'),
    changes: jsonb('changes').notNull().default([]),
    haEnabledLastSeen: boolean('ha_enabled_last_seen').notNull().default(false),
    bothOnSince: ts('both_on_since'),
    haSwitchedOffAt: ts('ha_switched_off_at'),
    importedAt: ts('imported_at').notNull(),
    updatedAt: ts('updated_at').notNull(),
  },
  (t) => [
    uniqueIndex('house_ha_automation_imports_source_entity_uidx').on(
      t.houseId,
      t.sourceId,
      t.itemKind,
      t.haEntityId,
    ),
    index('house_ha_automation_imports_house_kind_idx').on(t.houseId, t.itemKind),
  ],
);
