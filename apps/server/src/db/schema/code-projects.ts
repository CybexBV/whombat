/**
 * The Projects place (docs/decisions/archive/projects-place.md): the person's T3 Code projects as code projects, every thread of
 * them with who started it, the threads Dusty settled, and the changes and days its numbers count.
 */
import type {
  CodeChangeKind,
  CodeKindSource,
  CodeProjectManagement,
  CodeQuietReason,
  CodeSettleWhy,
  CodeThreadOrigin,
  CodeThreadState,
  ProjectSoftwareOverrides,
  WorkKind,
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
import { ts, withoutLeftovers } from './common';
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
    /** When the person starred it: All projects never folds it with the quiet ones. Null: not starred. */
    favoriteAt: ts('favorite_at'),
    management: jsonb('management').$type<CodeProjectManagement>(),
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

/**
 * One thing Whombat sent a thread it didn't start: when, what (`project_thread_say`'s intent, or the person's own answer
 * from Needs you), who chose it, and the digest of the words it sent (null for a question's answer, which is no message),
 * so the thread's own messages tell this box's sends from the person's.
 */
export interface CodeThreadSend {
  at: string;
  intent: string;
  /** Absent on a record from before it was kept: Dusty's. */
  by?: 'dusty' | 'person';
  digest?: string | null;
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
    /** What Whombat sent it (`project_thread_say`, the person's answers), the newest last, the latest 20. */
    sends: jsonb('sends').$type<CodeThreadSend[]>().notNull().default(sql`'[]'::jsonb`),
    title: text('title'),
    /**
     * The kind of work Whombat started it for (a hand-over's `workKind`), when it said: a change it landed counts as a fix
     * when this is `bugfix`.
     */
    workKind: text('work_kind').$type<WorkKind>(),
    firstSeenAt: ts('first_seen_at').notNull(),
    /** When it was settled (by anyone); null while open. */
    settledAt: ts('settled_at'),
    /**
     * Why Dusty left this quiet thread of the person's for them (Settle quiet threads), as its last look found; null
     * while it is at work, not quiet long enough, or not looked at yet.
     */
    quietReason: text('quiet_reason').$type<CodeQuietReason>(),
    /** Since when it is quiet, as that look found. */
    quietSince: ts('quiet_since'),
    /** When Dusty looks at this thread of the person's again, to settle it or list it; null: soon. */
    settleLookAt: ts('settle_look_at'),
    updatedAt: ts('updated_at').notNull(),
  },
  (t) => [
    primaryKey({ name: 'code_project_threads_pk', columns: [t.connectionId, t.threadId] }),
    index('code_project_threads_project_idx').on(t.codeProjectId),
    index('code_project_threads_handed_idx').on(t.burrowId).where(sql`${t.state} = 'handed'`),
    index('code_project_threads_look_idx')
      .on(t.settleLookAt)
      .where(sql`${t.settledAt} is null and ${t.origin} <> 'whombat'`),
    check(
      'code_project_threads_kind',
      sql`${t.origin} in ('whombat', 'person', 'other_agent') and ${t.state} in ('shown', 'handed') and (${t.state} = 'shown' or ${t.handedAt} is not null)`,
    ),
  ],
);

/**
 * What the Projects place kept on a thread (its code project, who it was handed to, its kind of work, its quiet look):
 * nothing reads or writes these any more. Left out of every read and insert until a later release drops them.
 */
const THREAD_LEFTOVERS = [
  'codeProjectId',
  'state',
  'handedAt',
  'handedBy',
  'handedHow',
  'takenBackAt',
  'sends',
  'workKind',
  'quietReason',
  'quietSince',
  'settleLookAt',
] as const;
export const codeProjectThreadColumns = withoutLeftovers(codeProjectThreads, THREAD_LEFTOVERS);
export type CodeProjectThreadRow = Omit<
  typeof codeProjectThreads.$inferSelect,
  (typeof THREAD_LEFTOVERS)[number]
>;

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
/** A settle's code project: nothing reads or writes it any more, until a later release drops it. */
export const codeProjectSettleColumns = withoutLeftovers(codeProjectSettles, ['codeProjectId']);
export type CodeProjectSettleRow = Omit<typeof codeProjectSettles.$inferSelect, 'codeProjectId'>;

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
    /** The branch it brought in (its pull request's, or the one its merge names), to find the Whombat work behind it. */
    branch: text('branch'),
    labels: jsonb('labels').$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    /** The files it changed (the first few); null until read. */
    paths: jsonb('paths').$type<string[]>(),
    /** How many more files it changed than `paths` keeps, or that GitHub didn't list. */
    pathsMore: integer('paths_more').notNull().default(0),
    /** The What's new line it added, when the repository keeps one. */
    whatsNew: text('whats_new'),
    /** Null while Dusty hasn't read it. */
    kind: text('kind').$type<CodeChangeKind>(),
    kindFrom: text('kind_from').$type<CodeKindSource>(),
    /** Readings that ended without a kind; a few, then it counts as `other`. */
    kindTries: integer('kind_tries').notNull().default(0),
    /** The reading turn that has it now. */
    kindDispatchId: text('kind_dispatch_id'),
    /** When a reading last took it, or found no AI ready: the next waits a little. */
    kindTriedAt: ts('kind_tried_at'),
    /** Whether it changes what a Whombat runs (Whombat's own repository); null: not known yet. */
    runtime: boolean('runtime'),
    /** When the build that brought it first ran on this Whombat, and that build's version. */
    betaAt: ts('beta_at'),
    betaVersion: text('beta_version'),
    readAt: ts('read_at').notNull(),
  },
  (t) => [
    primaryKey({ name: 'repo_changes_pk', columns: [t.burrowId, t.githubRepoId, t.sha] }),
    index('repo_changes_landed_idx').on(t.burrowId, t.githubRepoId, t.landedAt),
    index('repo_changes_pending_idx').on(t.burrowId).where(sql`${t.kind} is null`),
    index('repo_changes_dispatch_idx').on(t.kindDispatchId).where(sql`${t.kindDispatchId} is not null`),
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

/** The owner's last explicit visit, shared across devices. The sidebar never marks it. */
export const projectVisits = pgTable('project_visits', {
  burrowId: text('burrow_id')
    .primaryKey()
    .references(() => burrows.id, { onDelete: 'cascade' }),
  visitedAt: ts('visited_at').notNull(),
});

/**
 * Opt-in daily Projects briefing settings and delivery cursor, per burrow: once per local calendar day at the chosen
 * whole hour in the burrow's time zone, independent of `project_visits`.
 */
export const projectMorningSettings = pgTable(
  'project_morning',
  {
    burrowId: text('burrow_id')
      .primaryKey()
      .references(() => burrows.id, { onDelete: 'cascade' }),
    enabled: boolean('enabled').notNull().default(false),
    hour: integer('hour').notNull().default(8),
    revision: integer('revision').notNull().default(0),
    /** Raw `burrows.time_zone` that `nextAt` was computed against, so a zone change triggers rescheduling. */
    timeZone: text('time_zone'),
    /** Next scheduled evaluation instant while enabled; null while disabled. */
    nextAt: ts('next_at'),
    /** Last local calendar day (`YYYY-MM-DD`) evaluated or skipped, keeping delivery at most once per day. */
    lastDay: text('last_day'),
    /** End of the last evaluated briefing window, used as `since` on the next day (clamped on long gaps). */
    lastCheckedAt: ts('last_checked_at'),
    /** When a morning briefing message was last posted in private owner Chat. */
    lastSentAt: ts('last_sent_at'),
    updatedAt: ts('updated_at').notNull(),
  },
  (t) => [
    index('project_morning_due_idx').on(t.nextAt).where(sql`${t.enabled} = true and ${t.nextAt} is not null`),
    check('project_morning_hour_check', sql`${t.hour} >= 0 and ${t.hour} <= 23`),
    check('project_morning_revision_check', sql`${t.revision} >= 0`),
  ],
);
export type ProjectMorningRow = typeof projectMorningSettings.$inferSelect;
