/**
 * The Projects place (docs/decisions/projects-place.md): the person's T3 Code projects as code projects, every thread of
 * them with who started it, the threads Dusty settled, and the changes and days its numbers count.
 */
import type {
  CodeChangeKind,
  CodeKindSource,
  CodeSettleWhy,
  CodeThreadOrigin,
  CodeThreadState,
  ProjectSoftwareOverrides,
} from '@whombat/core';
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import { ts } from './common';
import { catalogConnections } from './connections-catalog';
import { conversations } from './conversations';
import { principals } from './principals';
import { burrows } from './tenancy';

/**
 * A code project: one T3 Code project of one T3 Code connection, filled from T3 Code's project list. A project T3 Code
 * no longer lists is hidden (`hiddenAt`), its row kept. Its repository follows GitHub's id through renames.
 */
export const codeProjects = pgTable(
  'code_projects',
  {
    id: text('id').primaryKey(),
    burrowId: text('burrow_id')
      .notNull()
      .references(() => burrows.id, { onDelete: 'cascade' }),
    connectionId: text('connection_id')
      .notNull()
      .references(() => catalogConnections.id, { onDelete: 'cascade' }),
    /** T3 Code's id for the project. */
    t3ProjectId: text('t3_project_id').notNull(),
    name: text('name').notNull(),
    /** Its folder on the person's computer, when T3 Code says. */
    folder: text('folder'),
    /** `owner/name` on GitHub; null without one. */
    repo: text('repo'),
    githubRepoId: bigint('github_repo_id', { mode: 'number' }),
    /** Dusty looks after the person's own threads of this project on this Whombat. */
    ownThreads: boolean('own_threads').notNull().default(false),
    /** The project's own choices over Settings → Software development; null: none. */
    overrides: jsonb('overrides').$type<ProjectSoftwareOverrides>(),
    /** The project chat (a threaded room keyed `code-project:<id>`); null until its first use. */
    chatConversationId: text('chat_conversation_id').references(() => conversations.id, {
      onDelete: 'set null',
    }),
    hiddenAt: ts('hidden_at'),
    lastSeenAt: ts('last_seen_at').notNull(),
    createdAt: ts('created_at').notNull(),
    updatedAt: ts('updated_at').notNull(),
  },
  (t) => [
    uniqueIndex('code_projects_t3_idx').on(t.connectionId, t.t3ProjectId),
    index('code_projects_burrow_idx').on(t.burrowId),
  ],
);
export type CodeProjectRow = typeof codeProjects.$inferSelect;

/** One thread Dusty sent to a handed thread: when, and which of the fixed messages. */
export interface CodeThreadSend {
  at: string;
  intent: string;
}

/**
 * Every T3 Code thread of a code project Whombat knows, with who started it: written when Whombat starts a thread
 * (`whombat`), and when the Projects place first sees one it didn't start (`person`, or `other_agent` under a parent).
 * Kept while the thread exists, unlike `t3_launches` and `t3_watches`, so who started a thread is known for good.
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
    codeProjectId: text('code_project_id').references(() => codeProjects.id, { onDelete: 'set null' }),
    /** T3 Code's project id, kept also before a code project row exists for it. */
    t3ProjectId: text('t3_project_id'),
    origin: text('origin').$type<CodeThreadOrigin>().notNull(),
    parentThreadId: text('parent_thread_id'),
    state: text('state').$type<CodeThreadState>().notNull().default('shown'),
    handedAt: ts('handed_at'),
    handedBy: text('handed_by').references(() => principals.id, { onDelete: 'set null' }),
    /** How it was handed: by the person (`person`) or by the own-threads switch after two quiet hours (`switch`). */
    handedHow: text('handed_how').$type<'person' | 'switch'>(),
    /** The person took it back: the switch never takes it again. */
    takenBackAt: ts('taken_back_at'),
    /** What Dusty sent it (`project_thread_say`), the newest last. */
    sends: jsonb('sends').$type<CodeThreadSend[]>().notNull().default(sql`'[]'::jsonb`),
    title: text('title'),
    firstSeenAt: ts('first_seen_at').notNull(),
    /** When it was settled (by anyone); null while open. */
    settledAt: ts('settled_at'),
    updatedAt: ts('updated_at').notNull(),
  },
  (t) => [
    primaryKey({ name: 'code_project_threads_pk', columns: [t.connectionId, t.threadId] }),
    index('code_project_threads_project_idx').on(t.codeProjectId),
    index('code_project_threads_handed_idx').on(t.burrowId).where(sql`${t.state} = 'handed'`),
    check(
      'code_project_threads_kind',
      sql`${t.origin} in ('whombat', 'person', 'other_agent') and ${t.state} in ('shown', 'handed') and (${t.state} = 'shown' or ${t.handedAt} is not null)`,
    ),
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
    codeProjectId: text('code_project_id').references(() => codeProjects.id, { onDelete: 'set null' }),
    title: text('title').notNull(),
    origin: text('origin').$type<CodeThreadOrigin>().notNull(),
    why: text('why').$type<CodeSettleWhy>().notNull(),
    /** Where it was settled from: the watcher, a project, a release tracker, a prompt's look, the agent, the person. */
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
export type CodeProjectSettleRow = typeof codeProjectSettles.$inferSelect;

/**
 * A change on a repository's default branch (its first-parent line), kept once per Whombat and repository (by GitHub's
 * id, so two T3 Code projects on one repository count it once), with its pull request and its kind.
 */
export const repoChanges = pgTable(
  'repo_changes',
  {
    burrowId: text('burrow_id')
      .notNull()
      .references(() => burrows.id, { onDelete: 'cascade' }),
    githubRepoId: bigint('github_repo_id', { mode: 'number' }).notNull(),
    sha: text('sha').notNull(),
    /** `owner/name` when it was read. */
    repo: text('repo').notNull(),
    landedAt: ts('landed_at').notNull(),
    /** The commit's first line. */
    title: text('title').notNull(),
    prNumber: integer('pr_number'),
    prTitle: text('pr_title'),
    labels: jsonb('labels').$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    /** Null while Dusty hasn't read it. */
    kind: text('kind').$type<CodeChangeKind>(),
    kindFrom: text('kind_from').$type<CodeKindSource>(),
    /** Readings that ended without a kind; a few, then it counts as `other`. */
    kindTries: integer('kind_tries').notNull().default(0),
    readAt: ts('read_at').notNull(),
  },
  (t) => [
    primaryKey({ name: 'repo_changes_pk', columns: [t.burrowId, t.githubRepoId, t.sha] }),
    index('repo_changes_landed_idx').on(t.burrowId, t.githubRepoId, t.landedAt),
    index('repo_changes_pending_idx').on(t.burrowId).where(sql`${t.kind} is null`),
  ],
);
export type RepoChangeRow = typeof repoChanges.$inferSelect;

/**
 * What Whombat read of a repository per day in the person's time zone: the issues closed as completed that day (kept,
 * so the week needs no re-read), and how far its default branch was walked.
 */
export const repoDays = pgTable(
  'repo_days',
  {
    burrowId: text('burrow_id')
      .notNull()
      .references(() => burrows.id, { onDelete: 'cascade' }),
    githubRepoId: bigint('github_repo_id', { mode: 'number' }).notNull(),
    /** `YYYY-MM-DD` in `timeZone`. */
    day: text('day').notNull(),
    timeZone: text('time_zone').notNull(),
    /** The issues closed as completed that day: number, title, when. */
    issues: jsonb('issues')
      .$type<Array<{ number: number; title: string; closedAt: string }>>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    /** The day is over and was read after it ended: never read again. */
    complete: boolean('complete').notNull().default(false),
    readAt: ts('read_at').notNull(),
  },
  (t) => [primaryKey({ name: 'repo_days_pk', columns: [t.burrowId, t.githubRepoId, t.day] })],
);
export type RepoDayRow = typeof repoDays.$inferSelect;
