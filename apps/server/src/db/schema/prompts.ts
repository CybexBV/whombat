/**
 * The person's prompts (docs/decisions/prompts.md): one row per prompt of their own, and one per shipped prompt they
 * changed, removed or ran. A shipped prompt nobody touched has no row and follows `STARTER_PROMPTS` in code; on its row
 * `title` and `text` stay null until the person changes its words, so an unedited one still follows the shipped words.
 * Changed only through the commit pipeline (`prompts/commands.ts`).
 */
import type { PromptAi, PromptPart, PromptRun } from '@whombat/core';
import { sql } from 'drizzle-orm';
import { boolean, index, integer, jsonb, pgTable, primaryKey, text, uniqueIndex } from 'drizzle-orm/pg-core';
import { ts } from './common';
import { burrows } from './tenancy';

export const prompts = pgTable(
  'prompts',
  {
    /** `prm_…` for the person's own; a shipped prompt's row has an id of its own too, and is known by `starter_key`. */
    id: text('id').primaryKey(),
    burrowId: text('burrow_id')
      .notNull()
      .references(() => burrows.id, { onDelete: 'cascade' }),
    /** The shipped prompt this row changes (`STARTER_PROMPTS`' key); null for the person's own. */
    starterKey: text('starter_key'),
    /** Null on a shipped prompt's row while its words are as shipped. */
    title: text('title'),
    /** One line on what it does. On a shipped prompt's row null follows the shipped one and '' means none. */
    description: text('description'),
    text: text('text'),
    /** The question it asks before it runs. On a shipped prompt's row null follows the shipped one and '' means none. */
    ask: text('ask'),
    onRepository: boolean('on_repository').notNull().default(true),
    ownIt: boolean('own_it').notNull().default(false),
    /** Whombat merges the thread's pull request into the default branch once it is done (`t3_watches.merge`). */
    merge: boolean('merge').notNull().default(false),
    ai: jsonb('ai').$type<PromptAi>(),
    /** A shipped prompt the person removed; it returns when they bring the shipped ones back. */
    hidden: boolean('hidden').notNull().default(false),
    /** Where it ran, the latest first. */
    runs: jsonb('runs').$type<PromptRun[]>().notNull().default(sql`'[]'::jsonb`),
    /** The order of the person's own: the order they were made in. */
    position: integer('position').notNull().default(0),
    createdAt: ts('created_at').notNull(),
    updatedAt: ts('updated_at').notNull(),
  },
  (t) => [
    index('prompts_burrow_idx').on(t.burrowId, t.position),
    uniqueIndex('prompts_starter_idx').on(t.burrowId, t.starterKey).where(sql`${t.starterKey} is not null`),
  ],
);

export type PromptRow = typeof prompts.$inferSelect;

/**
 * The main parts of a T3 Code project's repository for `/code`'s step after the project (docs/decisions/prompts.md):
 * the list the last look found, and a look under way. One row per project; changed only through the commit pipeline
 * (`prompts/parts.ts`).
 */
export const promptParts = pgTable(
  'prompt_parts',
  {
    burrowId: text('burrow_id')
      .notNull()
      .references(() => burrows.id, { onDelete: 'cascade' }),
    /** T3 Code's id of the project. */
    projectId: text('project_id').notNull(),
    /** The last list a look found; null until one did. A look that failed later keeps it. */
    parts: jsonb('parts').$type<PromptPart[]>(),
    lookedAt: ts('looked_at'),
    /** When the look under way started; null while none is. */
    lookingSince: ts('looking_since'),
    /** When the last look ended without a list; null once one found a list. */
    failedAt: ts('failed_at'),
    updatedAt: ts('updated_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.burrowId, t.projectId] })],
);

export type PromptPartsRow = typeof promptParts.$inferSelect;
