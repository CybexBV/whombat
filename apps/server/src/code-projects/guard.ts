/**
 * What the agent may change in T3 Code (docs/decisions/projects-place.md): the person's own work there stays theirs.
 * Every T3 Code call the agent makes through `connection_call` passes this allow-list before anything is asked or sent.
 * A call that only reads goes through. A call that changes something goes through only when it targets a thread
 * Whombat started, when it starts something new (a thread, a project, a scheduled task, an issue) or changes T3 Code's
 * own settings, or when it settles a thread (the settle check decides those). A new thread tied to another one, or
 * started in a worktree there is, needs that thread or that worktree's to be Whombat's. A pull request a call changes
 * must lead to a thread Whombat started (by its branch), also when the call names a thread, and a stack merge, which
 * takes layers nobody named, is refused. Anything else, an unknown thread or a tool the list doesn't know included, is
 * refused: it counts as the person's.
 *
 * Whombat's own server calls (a project's builder, a council, the hand-over watcher) don't pass here: they only ever
 * reach threads Whombat started or that the person handed over.
 */
import { type CatalogEntry, mcpCallReads } from '@whombat/core';
import type { CatalogConnectionRow } from '../connections/types';
import { githubScope } from '../managed/providers/github-adapter';
import type { Services } from '../services';
import { threadsOfPullRequest } from '../t3code/pull-requests';
import { callT3 } from '../things/kinds/business/t3code';
import { whombatThreadsOf } from './origins';
import { codeProjectByT3, codeProjectRow, threadRecordOf } from './store';

/**
 * Tools that only read, whatever T3 Code marks them: T3 Code doesn't mark every read as one (reading a thread, waiting
 * on one), and refusing a read protects nothing.
 */
export const T3_READ_TOOLS: ReadonlySet<string> = new Set([
  't3_thread_read',
  't3_thread_wait',
  't3_thread_list',
  't3_thread_search',
  't3_project_list',
  't3_project_read',
  't3_environment_read',
  't3_mcp_servers_read',
  't3_theme_read',
  't3_worktree_list',
  't3_worktree_status',
  't3_preview_list',
  'orchestrator_capabilities',
  'list_issues',
  'read_issue',
  'list_thread_issues',
  'list_thread_pull_requests',
  'pull_request_list',
  'pull_request_read',
  'read_pull_request_guide',
  'ci_logs',
  'list_scheduled_tasks',
  'task_status',
]);

/**
 * Changes that touch no thread: something new (a thread, a project, a scheduled task or its run, an issue), T3 Code's
 * own settings and projects, which hold nobody's work in progress, and issues on the tracker. Deleting a project or a
 * scheduled task still asks the person first, as on every connection.
 */
export const T3_FREE_TOOLS: ReadonlySet<string> = new Set([
  't3_thread_launch',
  't3_project_create',
  't3_project_clone',
  't3_project_update',
  't3_project_delete',
  'schedule_task',
  'run_scheduled_task_now',
  'delete_scheduled_task',
  't3_theme_set',
  't3_environment_preferences_update',
  't3_mcp_server_update',
  'create_issue',
  'comment_on_issue',
  'set_issue_state',
]);

/** Changes to a pull request that name no thread: allowed only when the pull request leads to a thread Whombat started. */
export const T3_PULL_REQUEST_TOOLS: ReadonlySet<string> = new Set([
  'pull_request_create',
  'pull_request_merge',
  'pull_request_update',
  'pull_request_respond',
  'pull_request_review',
  'ci_rerun',
  'write_pull_request_guides',
]);

/** The arguments that name a thread a call acts on. */
const THREAD_ARGS = ['threadId', 'targetThreadId'] as const;

/**
 * A pull request a call changes: its repository (`owner/name`) and number, or the branch it is opened from. `inThread`:
 * the thread the call names, whose repository a number given without one is in.
 */
export interface PullTarget {
  repo: string | null;
  number: number | null;
  branch: string | null;
  inThread?: string | null;
}

/** The worktree a launch starts its thread in (`existing_worktree`), in the T3 Code project it names. */
export interface WorktreeTarget {
  projectId: string | null;
  path: string;
}

/** What the guard checks for one call. */
export type GuardStep =
  /** It only reads. */
  | { kind: 'reads' }
  /** It touches no thread: something new, T3 Code's own settings, an issue. */
  | { kind: 'free' }
  /** A settle: the settle check decides it. */
  | { kind: 'settle' }
  /**
   * It acts on these threads, changes these pull requests, or starts a thread in this worktree: each must be one
   * Whombat started, lead to one, or be one's worktree.
   */
  | { kind: 'checks'; threadIds: string[]; targets: PullTarget[]; worktree: WorktreeTarget | null }
  /** A merge of a stack of pull requests: the layers below may be the person's. */
  | { kind: 'stack' }
  /** A change whose target Whombat can't name: refused. */
  | { kind: 'unknown' };

const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const positive = (v: unknown): number | null =>
  typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : null;
const record = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

/** A pull request's repository and number from its GitHub address. */
export function pullOfUrl(url: string | null): { repo: string; number: number } | null {
  const m = /^https?:\/\/[^/]+\/([^/\s]+\/[^/\s]+)\/pull\/(\d+)/i.exec(url ?? '');
  return m?.[1] && m[2] ? { repo: m[1], number: Number(m[2]) } : null;
}

/** A pull request one call names: `repository` and `number`, or its `url`. */
function pullTargetOf(r: Record<string, unknown>): PullTarget {
  const fromUrl = pullOfUrl(text(r.url));
  return {
    repo: text(r.repository) ?? fromUrl?.repo ?? null,
    number: positive(r.number) ?? fromUrl?.number ?? null,
    branch: null,
  };
}

const checks = (
  threadIds: string[],
  targets: PullTarget[] = [],
  worktree: WorktreeTarget | null = null,
): GuardStep => ({ kind: 'checks', threadIds, targets, worktree });

/**
 * A launch starts something new, unless it ties the new thread to another (`delegatedFrom`) or starts it in a worktree
 * there is (`existing_worktree`): that thread, or that worktree's, must be Whombat's.
 */
function launchStepOf(args: Readonly<Record<string, unknown>>): GuardStep {
  const threadIds: string[] = [];
  if (args.delegatedFrom !== undefined && args.delegatedFrom !== null) {
    const from = text(record(args.delegatedFrom).threadId);
    if (!from) return { kind: 'unknown' };
    threadIds.push(from);
  }
  const strategy = record(args.workspaceStrategy);
  let worktree: WorktreeTarget | null = null;
  if (strategy.type === 'existing_worktree') {
    const path = text(strategy.worktreePath);
    if (!path) return { kind: 'unknown' };
    worktree = { projectId: text(args.projectId), path };
  }
  return threadIds.length || worktree ? checks(threadIds, [], worktree) : { kind: 'free' };
}

/**
 * A pull request tool: every pull request or branch it names must lead to a thread Whombat started, and so must the
 * thread it names. One that names a thread and no pull request changes that thread's own.
 */
function pullRequestStepOf(
  tool: string,
  args: Readonly<Record<string, unknown>>,
  threadIds: string[],
): GuardStep {
  // A stack merge takes every open layer below too, which no call names.
  if (tool === 'pull_request_merge' && args.stack === true) return { kind: 'stack' };
  const targets =
    tool === 'write_pull_request_guides'
      ? (Array.isArray(args.pullRequests) ? args.pullRequests : []).map((p) => pullTargetOf(record(p)))
      : tool === 'pull_request_create'
        ? [{ repo: null, number: null, branch: text(args.head) }]
        : [pullTargetOf(args)];
  if (threadIds.length) {
    const inThread = threadIds[0] ?? null;
    const named = targets
      .filter((t) => t.branch !== null || t.number !== null)
      .map((t) => (t.repo === null && t.branch === null ? { ...t, inThread } : t));
    return checks(threadIds, named);
  }
  // Outside a thread T3 Code can't say which pull request “this branch's” is: a target without one names nothing.
  const named = targets.length > 0 && targets.every((t) => t.branch !== null || (t.repo && t.number));
  return named ? checks([], targets) : { kind: 'unknown' };
}

/**
 * What the guard checks for a call. `listedRead`: the call reads as the connection lists its tool (T3 Code's own mark,
 * or the catalog's reads by argument). Pure.
 */
export function guardStepOf(
  tool: string,
  args: Readonly<Record<string, unknown>>,
  listedRead: boolean,
): GuardStep {
  if (listedRead || T3_READ_TOOLS.has(tool)) return { kind: 'reads' };
  if (tool === 't3_thread_organize' && args.action === 'settle') return { kind: 'settle' };
  const threadIds = [...new Set(THREAD_ARGS.flatMap((k) => text(args[k]) ?? []))];
  if (T3_PULL_REQUEST_TOOLS.has(tool)) return pullRequestStepOf(tool, args, threadIds);
  if (threadIds.length) return checks(threadIds);
  if (tool === 't3_thread_launch') return launchStepOf(args);
  if (T3_FREE_TOOLS.has(tool)) return { kind: 'free' };
  return { kind: 'unknown' };
}

/** Who started a thread and whether it was handed over, as the guard reads it. */
export interface ThreadOwner {
  origin: 'whombat' | 'person' | 'other_agent';
  state: 'shown' | 'handed';
}

/** What the guard looks up while it decides. */
export interface GuardReads {
  /** A thread's record; null when Whombat never recorded it (it then counts as the person's). */
  ownerOf(threadId: string): Promise<ThreadOwner | null>;
  /** The threads a pull request leads to (by the job it was linked to, or its branch). */
  threadsOf(target: PullTarget): Promise<string[]>;
  /** Whether a worktree is the one a thread Whombat started works in. */
  worktreeIsWhombats(target: WorktreeTarget): Promise<boolean>;
}

/** What the agent hears when the guard refuses: what to do instead, in plain words. */
export const GUARD_WORDS = {
  own: 'That T3 Code thread is the person’s own work: Whombat didn’t start it, so it changes nothing there. Tell the person what you would do, or ask them to hand the thread to you in Projects.',
  handed:
    'The person handed that T3 Code thread to you: write to it only with project_thread_say, which sends its fixed messages and passes on the person’s own words.',
  pullRequest:
    'That pull request doesn’t come from a T3 Code thread Whombat started, so it changes nothing there. Tell the person what you would do, or ask them to hand its thread to you in Projects.',
  noTarget:
    'That T3 Code call doesn’t name a thread Whombat started, so it doesn’t run: the person’s own work stays theirs. Name the thread (threadId), or for a pull request its repository and number.',
  worktree:
    'That folder isn’t the worktree of a T3 Code thread Whombat started, so no thread starts there: the person’s own work stays theirs. Start it in a new worktree (workspaceStrategy {"type": "worktree"}).',
  stack:
    'A stack merge also merges the pull requests below this one, which may be the person’s. Merge each pull request on its own, without stack.',
} as const;

/** Why the call may not go through (`GUARD_WORDS`), or null when it may. */
export async function guardRefusal(step: GuardStep, reads: GuardReads): Promise<string | null> {
  switch (step.kind) {
    case 'reads':
    case 'free':
    case 'settle':
      return null;
    case 'unknown':
      return GUARD_WORDS.noTarget;
    case 'stack':
      return GUARD_WORDS.stack;
    case 'checks': {
      for (const threadId of step.threadIds) {
        const owner = await reads.ownerOf(threadId);
        if (owner?.origin === 'whombat') continue;
        return owner?.state === 'handed' ? GUARD_WORDS.handed : GUARD_WORDS.own;
      }
      for (const target of step.targets) {
        const threads = await reads.threadsOf(target);
        if (!threads.length) return GUARD_WORDS.pullRequest;
        for (const threadId of threads)
          if ((await reads.ownerOf(threadId))?.origin !== 'whombat') return GUARD_WORDS.pullRequest;
      }
      if (step.worktree && !(await reads.worktreeIsWhombats(step.worktree))) return GUARD_WORDS.worktree;
      return null;
    }
  }
}

/**
 * Why the agent's T3 Code call may not go through, or null when it may. `listedRead`: the call reads as the connection
 * lists its tool (`connectionCallAccess`). A settle is left to the settle check after it.
 */
export async function t3CallRefusal(
  services: Services,
  connection: CatalogConnectionRow,
  entry: Pick<CatalogEntry, 'mcpTools'>,
  tool: string,
  args: Readonly<Record<string, unknown>>,
  listedRead: boolean,
): Promise<string | null> {
  if (connection.catalogId !== 't3code') return null;
  const step = guardStepOf(tool, args, listedRead || mcpCallReads(entry, tool, args));
  if (step.kind === 'reads' || step.kind === 'free' || step.kind === 'settle') return null;
  return guardRefusal(step, {
    ownerOf: async (threadId) => {
      const row = await threadRecordOf(services.db, connection.id, threadId);
      return row ? { origin: row.origin, state: row.state } : null;
    },
    threadsOf: async (asked) => {
      const repo =
        asked.repo ?? (asked.inThread ? await repoOfThread(services, connection, asked.inThread) : null);
      if (!asked.branch && !repo) return [];
      const target = { ...asked, repo };
      const found = await threadsOfPullRequest(services.db, connection.burrowId, connection.id, target);
      if (found.length || target.branch || !repo || !target.number) return found;
      // A pull request Whombat doesn't mirror is read on GitHub once, for its branch.
      const adapter = services.github.adapter;
      const number = target.number;
      const branch = adapter
        ? await githubScope
            .run({ burrowId: connection.burrowId }, () => adapter.getPullRequest(repo, number))
            .then((pr) => pr.headRef || null)
            .catch(() => null)
        : null;
      return branch
        ? threadsOfPullRequest(services.db, connection.burrowId, connection.id, { ...target, branch })
        : [];
    },
    worktreeIsWhombats: (target) => whombatWorktree(services, connection, target),
  });
}

/** The repository of the code project a thread is in, as Whombat recorded it; null when it doesn't know. */
async function repoOfThread(
  services: Services,
  connection: CatalogConnectionRow,
  threadId: string,
): Promise<string | null> {
  const record = await threadRecordOf(services.db, connection.id, threadId);
  if (!record) return null;
  const project = record.codeProjectId
    ? await codeProjectRow(services.db, connection.burrowId, record.codeProjectId)
    : record.t3ProjectId
      ? await codeProjectByT3(services.db, connection.id, record.t3ProjectId)
      : null;
  return project?.repo ?? null;
}

/** Whombat's newest threads of a project whose worktrees a launch's `existing_worktree` is held against. */
const WORKTREE_THREADS_MAX = 12;

/**
 * Whether a worktree is the one a thread Whombat started in that project works in, as T3 Code shows each of Whombat's
 * newest threads there. False when T3 Code can't say: the worktree then counts as the person's.
 */
async function whombatWorktree(
  services: Services,
  connection: CatalogConnectionRow,
  target: WorktreeTarget,
): Promise<boolean> {
  const bare = (path: string) => path.replace(/\/+$/, '');
  const path = bare(target.path);
  if (!target.projectId || !path) return false;
  const threads = (
    await whombatThreadsOf(services.db, connection.burrowId, connection.id, [target.projectId])
  ).slice(0, WORKTREE_THREADS_MAX);
  const found = await Promise.all(
    threads.map(async ({ threadId }) => {
      try {
        const body = await callT3(services, connection, 't3_thread_read', {
          threadId,
          view: 'activity',
          limit: 1,
          runLimit: 1,
          maxCharsPerItem: 1,
        });
        const at = record(record(body).thread).worktreePath;
        return typeof at === 'string' && bare(at) === path;
      } catch {
        return false;
      }
    }),
  );
  return found.some(Boolean);
}
