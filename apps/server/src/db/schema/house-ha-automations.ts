/**
 * Whombat House Home Assistant automation migration tables: raw config snapshots read from Home
 * Assistant and brought-over Whombat house automations, sequences, helpers and scenes with HA
 * provenance and temporary both-on tracking.
 *
 * Written only through the commit pipeline.
 */
import type {
  HouseAutomationProgram,
  HouseHaChange,
  HouseHaItemKind,
  HouseHaMigrationSnapshot,
  HouseHelperDefinition,
  HouseHelperState,
  HouseSceneDefinition,
  HouseSequenceDefinition,
} from '@whombat/core';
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
    snapshot: jsonb('snapshot').$type<HouseHaMigrationSnapshot | null>(),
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
    itemKind: text('item_kind').$type<HouseHaItemKind>().notNull(),
    haEntityId: text('ha_entity_id').notNull(),
    haSourceId: text('ha_source_id'),
    name: text('name').notNull(),
    enabled: boolean('enabled').notNull().default(false),
    revision: integer('revision').notNull().default(1),
    program: jsonb('program').$type<HouseAutomationProgram | null>(),
    sequence: jsonb('sequence').$type<HouseSequenceDefinition | null>(),
    helperDefinition: jsonb('helper_definition').$type<HouseHelperDefinition | null>(),
    helperState: jsonb('helper_state').$type<HouseHelperState | null>(),
    selectOptionMap: jsonb('select_option_map').$type<{ off: string; on: string; first?: string } | null>(),
    scene: jsonb('scene').$type<HouseSceneDefinition | null>(),
    changes: jsonb('changes').$type<HouseHaChange[]>().notNull().default([]),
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
