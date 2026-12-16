/**
 * Who started each T3 Code thread Whombat knows, the threads Whombat settled, and the scheduled tasks it made in T3 Code
 * (docs/decisions/t3code.md): what the guard and the settle check read.
 */
import type { CodeSettleWhy, CodeThreadOrigin } from '@whombat/core';
import { sql } from 'drizzle-orm';
import { check, index, pgTable, primaryKey, text } from 'drizzle-orm/pg-core';
import { ts } from './common';
import { catalogConnections } from './connections-catalog';
import { burrows } from './tenancy';

/**
 * Every T3 Code thread Whombat knows, with who started it: written when Whombat starts a thread (`whombat`), and when it
 * first sees one it didn't start (`person`, or `other_agent` under a parent). Kept while the thread exists, unlike
 * `t3_launches` and `t3_watches`, so who started a thread is known for good.
 */
export const codeProjectThreads = pgTable(
  'code_project_threads',
  {
    connectionId: text('connection_id')
      .notNull()
      .references(() => catalogConnections.id, { onDelete: 'cascade' }),
    threadId: text('thread_id').notNull(),
    burrowId: text('burrow_id')
      .notNull()
      .references(() => burrows.id, { onDelete: 'cascade' }),
    /** T3 Code's project id. */
    t3ProjectId: text('t3_project_id'),
    origin: text('origin').$type<CodeThreadOrigin>().notNull(),
    parentThreadId: text('parent_thread_id'),
    title: text('title'),
    firstSeenAt: ts('first_seen_at').notNull(),
    /** When it was settled (by anyone); null while open. */
    settledAt: ts('settled_at'),
    updatedAt: ts('updated_at').notNull(),
  },
  (t) => [
    primaryKey({ name: 'code_project_threads_pk', columns: [t.connectionId, t.threadId] }),
    check('code_project_threads_origin', sql`${t.origin} in ('whombat', 'person', 'other_agent')`),
  ],
);
export type CodeProjectThreadRow = typeof codeProjectThreads.$inferSelect;

/**
 * A thread Whombat settled, or (`mode` `would`) would have settled while Dusty only lists the person's own threads:
 * What Dusty did, the Threads settled tile and the list-only week read these.
 */
export const codeProjectSettles = pgTable(
  'code_project_settles',
  {
    connectionId: text('connection_id')
      .notNull()
      .references(() => catalogConnections.id, { onDelete: 'cascade' }),
    threadId: text('thread_id').notNull(),
    burrowId: text('burrow_id')
      .notNull()
      .references(() => burrows.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    origin: text('origin').$type<CodeThreadOrigin>().notNull(),
    why: text('why').$type<CodeSettleWhy>().notNull(),
    /** Where it was settled from: the watcher, a release tracker, a prompt's look, the agent, the person. */
    source: text('source').notNull(),
    mode: text('mode').$type<'settled' | 'would'>().notNull(),
    at: ts('at').notNull(),
  },
  (t) => [
    primaryKey({ name: 'code_project_settles_pk', columns: [t.connectionId, t.threadId] }),
    index('code_project_settles_at_idx').on(t.burrowId, t.at),
    check('code_project_settles_mode', sql`${t.mode} in ('settled', 'would')`),
  ],
);

/**
 * A scheduled task Whombat made in T3 Code, recorded from `schedule_task`'s answer: only these are Whombat's to change,
 * run or delete. Every other task is the person's (one may post in their own thread).
 */
export const codeProjectTasks = pgTable(
  'code_project_tasks',
  {
    connectionId: text('connection_id')
      .notNull()
      .references(() => catalogConnections.id, { onDelete: 'cascade' }),
    taskId: text('task_id').notNull(),
    burrowId: text('burrow_id')
      .notNull()
      .references(() => burrows.id, { onDelete: 'cascade' }),
    createdAt: ts('created_at').notNull(),
  },
  (t) => [primaryKey({ name: 'code_project_tasks_pk', columns: [t.connectionId, t.taskId] })],
);
