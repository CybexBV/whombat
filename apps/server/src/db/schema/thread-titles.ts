import type { ThreadTitleBy, ThreadTitleTurn } from '@whombat/core';
import { sql } from 'drizzle-orm';
import { check, index, integer, pgTable, text } from 'drizzle-orm/pg-core';
import { ts } from './common';
import { messages } from './conversations';
import { burrows } from './tenancy';

/** Where a thread's title stands: a turn to start, one at work, one waiting for the assistant's first reply, or none. */
export type ThreadTitleState = 'due' | 'writing' | 'after_reply' | 'done' | 'failed';

/**
 * A thread's title (docs/decisions/thread-titles.md), one row per thread that has one or is getting one: the title and
 * who gave it (`auto` Whombat's, `person` a name someone typed, which Whombat never changes by itself), and the quiet
 * turn that writes Whombat's (`state`, `turn`, `dispatch_id`). No row: the thread is called by its first line.
 */
export const threadTitles = pgTable(
  'thread_titles',
  {
    /** The thread's first message. */
    rootId: text('root_id')
      .primaryKey()
      .references(() => messages.id, { onDelete: 'cascade' }),
    burrowId: text('burrow_id')
      .notNull()
      .references(() => burrows.id, { onDelete: 'cascade' }),
    conversationId: text('conversation_id').notNull(),
    title: text('title'),
    titleBy: text('title_by').$type<ThreadTitleBy>(),
    titledAt: ts('titled_at'),
    /** Why the turn below runs (or ran last). */
    turn: text('turn').$type<ThreadTitleTurn>(),
    state: text('state').$type<ThreadTitleState>().notNull(),
    /** The title's turn while it runs, and after: a late `thread_title` from an older turn is ignored. */
    dispatchId: text('dispatch_id'),
    /** Turns that ended without a title since the last one; a few, then it stops trying. */
    tries: integer('tries').notNull().default(0),
    /** When a `due` turn may start. */
    dueAt: ts('due_at'),
    updatedAt: ts('updated_at').notNull(),
  },
  (t) => [
    index('thread_titles_open_idx').on(t.burrowId, t.state).where(sql`${t.state} in ('due', 'writing')`),
    index('thread_titles_dispatch_idx').on(t.dispatchId).where(sql`${t.dispatchId} is not null`),
    check('thread_titles_by', sql`(${t.title} is null) = (${t.titleBy} is null)`),
    check(
      'thread_titles_state',
      sql`${t.state} in ('due', 'writing', 'after_reply', 'done', 'failed') and (${t.titleBy} is null or ${t.titleBy} in ('auto', 'person')) and (${t.turn} is null or ${t.turn} in ('first', 'again', 'refresh'))`,
    ),
  ],
);
