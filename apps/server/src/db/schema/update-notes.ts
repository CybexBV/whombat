import type { UpdateNoteFacts } from '@whombat/core';
import { sql } from 'drizzle-orm';
import { check, jsonb, pgTable, primaryKey, text } from 'drizzle-orm/pg-core';
import { ts } from './common';
import { burrows } from './tenancy';

/**
 * The person's note about an update the box installed (docs/decisions/update-notes.md), one row per update it is about:
 * what the update brought (`facts`), and the note the assistant wrote about it (`writing` while its turn runs,
 * `written` with the note) or, without one, Whombat's own plain words built from the facts when the Inbox reads it
 * (`plain`). The Inbox shows the newest for a week.
 */
export const updateNotes = pgTable(
  'update_notes',
  {
    burrowId: text('burrow_id')
      .notNull()
      .references(() => burrows.id, { onDelete: 'cascade' }),
    /** The release the update installed (`whombat-YYYYMMDD.N`). */
    releaseId: text('release_id').notNull(),
    /** The release the note counts from: the one before the update, or an earlier note's when that one wasn't read. */
    fromRelease: text('from_release').notNull(),
    /** When the update installed. */
    installedAt: ts('installed_at').notNull(),
    facts: jsonb('facts').$type<UpdateNoteFacts>().notNull(),
    state: text('state').$type<'writing' | 'written' | 'plain'>().notNull(),
    note: text('note'),
    dispatchId: text('dispatch_id'),
    startedAt: ts('started_at').notNull(),
    writtenAt: ts('written_at'),
  },
  (t) => [
    primaryKey({ columns: [t.burrowId, t.releaseId], name: 'update_notes_pk' }),
    check('update_notes_state', sql`${t.state} IN ('writing', 'written', 'plain')`),
  ],
);
