/**
 * What the agent may change in T3 Code (docs/decisions/projects-place.md): the person's own work there stays theirs.
 * Every T3 Code call the agent makes through `connection_call` passes this allow-list before anything is asked or sent.
 * A call that only reads goes through. A call that changes something goes through only when it targets a thread
 * Whombat started, when it starts something new (a thread, a project, a scheduled task, an issue) or changes T3 Code's
 * own settings, or when it settles a thread (the settle check decides those). A new thread tied to another one, or
 * started in a worktree there is, needs that thread or that worktree's to be Whombat's; one started on a branch it
 * names needs that branch to be free of the person's work (no thread of theirs on it, no open pull request of theirs
 * from it) or to be a Whombat thread's. A pull request a call changes,
 * links or watches must be named, and is Whombat's only by its branch: Whombat's threads alone work on it, each in a
 * worktree of its own. A link never counts (any thread can link any pull request), and a stack merge, which takes
 * layers nobody named, is refused. Anything else, an unknown thread or a tool the list doesn't know included, is
 * refused: it counts as the person's.
 *
 * Whombat's own server calls (a project's builder, a council, the hand-over watcher) don't pass here: they only ever
 * reach threads Whombat started or that the person handed over.
 */
import { type CatalogEntry, mcpCallReads } from '@whombat/core';
import type { CatalogConnectionRow } from '../connections/types';
import { prBranch } from '../github/adapter';
import { githubScope } from '../managed/providers/github-adapter';
import type { Services } from '../services';
import { mirroredPullRequestBranch, openPullRequestFrom, threadsOnBranch } from '../t3code/pull-requests';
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

/**
 * Tools that change a pull request or tie a thread to one: each pull request they name must lead to a thread Whombat
 * started (by its branch), and so must the thread they name. Linking or watching one counts: a thread that watches a
 * pull request acts on it inside T3 Code, where no guard runs.
 */
export const T3_PULL_REQUEST_TOOLS: ReadonlySet<string> = new Set([
  'pull_request_create',
  'pull_request_merge',
  'pull_request_update',
  'pull_request_respond',
  'pull_request_review',
  'ci_rerun',
  'write_pull_request_guides',
  'link_pull_request',
  'link_pull_requests',
  'watch_pull_request',
  'unlink_pull_request',
  'unlink_pull_requests',
  'unwatch_pull_request',
]);

/** Pull request tools that only take a thread off pull requests: they change no pull request, so only the thread counts. */
const LETTING_GO: ReadonlySet<string> = new Set([
  'unlink_pull_request',
  'unlink_pull_requests',
  'unwatch_pull_request',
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

/** The branch a launch names for its new worktree (`worktree` with `branch`), in the T3 Code project it names. */
export interface BranchTarget {
  projectId: string | null;
  branch: string;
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
   * It acts on these threads, changes these pull requests, or starts a thread in this worktree or on this branch: each
   * must be one Whombat started, lead to one, be one's worktree, or be free of the person's work.
   */
  | {
      kind: 'checks';
      threadIds: string[];
      targets: PullTarget[];
      worktree: WorktreeTarget | null;
      branch: BranchTarget | null;
      /** A pull request tool that doesn't name its pull request (“this thread's”): Whombat can't check which it is. */
      unnamed: boolean;
    }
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
  more: Partial<
    Pick<Extract<GuardStep, { kind: 'checks' }>, 'targets' | 'worktree' | 'branch' | 'unnamed'>
  > = {},
): GuardStep => ({
  kind: 'checks',
  threadIds,
  targets: more.targets ?? [],
  worktree: more.worktree ?? null,
  branch: more.branch ?? null,
  unnamed: more.unnamed ?? false,
});

/**
 * A launch starts something new, unless it names a thread, ties the new thread to another (`delegatedFrom`), starts it
 * in a worktree there is (`existing_worktree`) or on a branch it names: that thread, or that worktree's, must be
 * Whombat's, and that branch free of the person's work. Starting from their branch (`baseRef`) only reads it: the new
 * branch is Whombat's.
 */
function launchStepOf(args: Readonly<Record<string, unknown>>, named: readonly string[]): GuardStep {
  const threadIds = [...named];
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
  const onBranch = strategy.type === 'worktree' ? text(strategy.branch) : null;
  const branch: BranchTarget | null = onBranch ? { projectId: text(args.projectId), branch: onBranch } : null;
  return threadIds.length || worktree || branch
    ? checks([...new Set(threadIds)], { worktree, branch })
    : { kind: 'free' };
}

/** The pull requests a pull request tool names. */
function pullTargetsOf(tool: string, args: Readonly<Record<string, unknown>>): PullTarget[] {
  const many = (v: unknown) => (Array.isArray(v) ? v : []);
  if (tool === 'write_pull_request_guides')
    return many(args.pullRequests).map((p) => pullTargetOf(record(p)));
  if (tool === 'link_pull_requests') return many(args.urls).map((url) => pullTargetOf({ url }));
  if (tool === 'pull_request_create') return [{ repo: null, number: null, branch: text(args.head) }];
  return [pullTargetOf(args)];
}

/**
 * A pull request tool: every pull request it names must lead to a thread Whombat started, and so must the thread it
 * names. It must name each: “this thread's” pull request may be the person's, and Whombat doesn't read which it is.
 */
function pullRequestStepOf(
  tool: string,
  args: Readonly<Record<string, unknown>>,
  threadIds: string[],
): GuardStep {
  // A stack merge takes every open layer below too, which no call names.
  if (tool === 'pull_request_merge' && args.stack === true) return { kind: 'stack' };
  if (LETTING_GO.has(tool)) return threadIds.length ? checks(threadIds) : { kind: 'unknown' };
  const inThread = threadIds[0] ?? null;
  const targets = pullTargetsOf(tool, args).map((t) => (t.repo === null ? { ...t, inThread } : t));
  // A number alone is in the named thread's repository.
  const named =
    targets.length > 0 &&
    targets.every((t) => t.branch !== null || (t.number !== null && (t.repo !== null || inThread !== null)));
  return named ? checks(threadIds, { targets }) : checks(threadIds, { unnamed: true });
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
  if (tool === 't3_thread_launch') return launchStepOf(args, threadIds);
  if (threadIds.length) return checks(threadIds);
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
  /**
   * The branch a pull request is opened from, and its repository: as the call names it, else Whombat's copy, else
   * GitHub. Null when none can be read.
   */
  headOf(target: PullTarget): Promise<{ branch: string; repo: string | null } | null>;
  /** The threads Whombat watches that work on a branch (of that repository, when it is known). */
  threadsOnBranch(branch: string, repo: string | null): Promise<string[]>;
  /** Whether T3 Code shows the thread in a worktree of its own on that branch, not in the project's own checkout. */
  worksOnBranch(threadId: string, branch: string): Promise<boolean>;
  /** Whether a worktree is the one a thread Whombat started works in. */
  worktreeIsWhombats(target: WorktreeTarget): Promise<boolean>;
  /** Where Whombat's newest threads in a T3 Code project work, as T3 Code shows them (unread ones left out). */
  whombatPlaces(projectId: string): Promise<ThreadPlace[]>;
  /**
   * Where a branch of a T3 Code project is checked out (`path` null: nowhere), as T3 Code lists it. Null when it can't
   * be read.
   */
  branchCheckout(target: BranchTarget & { projectId: string }): Promise<{ path: string | null } | null>;
  /**
   * An open pull request in Whombat's copy from that branch, in the project's repository (any repository when Whombat
   * doesn't know the project's): its repository, or null when there is none.
   */
  openPullRequestFrom(target: BranchTarget & { projectId: string }): Promise<{ repo: string } | null>;
}

/** Where T3 Code shows a thread working: its own worktree (null: the project's checkout) and branch. */
export interface ThreadPlace {
  worktreePath: string | null;
  branch: string | null;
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
  unnamed:
    'Name the pull request this call is about: its repository and number (or its url), or for a new one its branch (head). Whombat checks that it comes from a T3 Code thread it started.',
  branch:
    'That branch may hold the person’s own work (one of their threads is on it, or an open pull request comes from it), or Whombat can’t tell, so no thread starts on it. Leave out branch so T3 Code makes a new one; to build on their work, name their branch as baseRef instead.',
} as const;

const bare = (path: string) => path.replace(/\/+$/, '');

/** Whether a pull request opened from a branch leads only to threads Whombat started, each in a worktree on it. */
async function leadsToWhombat(branch: string, repo: string | null, reads: GuardReads): Promise<boolean> {
  const threads = await reads.threadsOnBranch(branch, repo);
  if (!threads.length) return false;
  for (const threadId of threads) {
    if ((await reads.ownerOf(threadId))?.origin !== 'whombat') return false;
    if (!(await reads.worksOnBranch(threadId, branch))) return false;
  }
  return true;
}

/**
 * Whether a new thread may start on a branch a launch names: a thread Whombat started works on it, or no thread of
 * anyone else's has it checked out and no open pull request from it leads elsewhere. What can't be read counts as the
 * person's.
 */
async function branchIsFree(target: BranchTarget, reads: GuardReads): Promise<boolean> {
  if (!target.projectId) return false;
  const at = { projectId: target.projectId, branch: target.branch };
  const places = await reads.whombatPlaces(at.projectId);
  if (places.some((p) => !!p.worktreePath && p.branch === at.branch)) return true;
  // Checked out anywhere else (another thread's worktree, the project's own checkout): someone else works on it.
  const checkout = await reads.branchCheckout(at);
  if (!checkout) return false;
  const path = checkout.path ? bare(checkout.path) : null;
  if (path && !places.some((p) => !!p.worktreePath && bare(p.worktreePath) === path)) return false;
  const open = await reads.openPullRequestFrom(at);
  return !open || leadsToWhombat(at.branch, open.repo, reads);
}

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
      if (step.unnamed) return GUARD_WORDS.unnamed;
      // A pull request is Whombat's only by its branch: every thread on it is Whombat's, in a worktree of its own.
      for (const target of step.targets) {
        const head = await reads.headOf(target);
        if (!head || !(await leadsToWhombat(head.branch, head.repo, reads))) return GUARD_WORDS.pullRequest;
      }
      if (step.worktree && !(await reads.worktreeIsWhombats(step.worktree))) return GUARD_WORDS.worktree;
      if (step.branch && !(await branchIsFree(step.branch, reads))) return GUARD_WORDS.branch;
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
  // Whombat's threads of the project a launch names, read once for its worktree and branch checks.
  const mine = new Map<string, Promise<string[]>>();
  const whombatThreadIds = (projectId: string) => {
    const known = mine.get(projectId);
    if (known) return known;
    const read = whombatThreadsOf(services.db, connection.burrowId, connection.id, [projectId]).then((rows) =>
      rows.slice(0, PLACES_THREADS_MAX).map((r) => r.threadId),
    );
    mine.set(projectId, read);
    return read;
  };
  const whombatPlaces = async (projectId: string): Promise<ThreadPlace[]> => {
    const ids = await whombatThreadIds(projectId);
    const places = await Promise.all(ids.map((id) => placeOf(services, connection, id)));
    return places.filter((p): p is ThreadPlace => p !== null);
  };
  return guardRefusal(step, {
    ownerOf: async (threadId) => {
      const row = await threadRecordOf(services.db, connection.id, threadId);
      return row ? { origin: row.origin, state: row.state } : null;
    },
    headOf: async (target) => {
      const repo =
        target.repo ?? (target.inThread ? await repoOfThread(services, connection, target.inThread) : null);
      if (target.branch) return { branch: target.branch, repo };
      if (!repo || !target.number) return null;
      const number = target.number;
      const kept = await mirroredPullRequestBranch(services.db, connection.burrowId, repo, number);
      if (kept) return { branch: kept, repo };
      // A pull request Whombat doesn't mirror is read on GitHub, as the burrow, for its branch.
      const adapter = services.github.adapter;
      const branch = adapter
        ? await githubScope
            .run({ burrowId: connection.burrowId }, () => adapter.getPullRequest(repo, number))
            .then((pr) => prBranch(pr) || null)
            .catch(() => null)
        : null;
      return branch ? { branch, repo } : null;
    },
    threadsOnBranch: (branch, repo) =>
      threadsOnBranch(services.db, connection.burrowId, connection.id, branch, repo),
    worksOnBranch: async (threadId, branch) => {
      const place = await placeOf(services, connection, threadId);
      return !!place?.worktreePath && place.branch === branch;
    },
    worktreeIsWhombats: async (target) => {
      const path = bare(target.path);
      if (!target.projectId || !path) return false;
      const places = await whombatPlaces(target.projectId);
      return places.some((p) => !!p.worktreePath && bare(p.worktreePath) === path);
    },
    whombatPlaces,
    branchCheckout: async (target) => {
      // T3 Code lists a project's branches through one of its threads: Whombat's newest, else the newest listed.
      const mine = (await whombatThreadIds(target.projectId))[0];
      const seen = mine ? await checkoutOf(services, connection, mine, target.branch) : null;
      if (seen) return seen;
      const any = await anyThreadOf(services, connection, target.projectId);
      // A project without a single thread has none on the branch either.
      if (any === null) return { path: null };
      return any ? checkoutOf(services, connection, any, target.branch) : null;
    },
    openPullRequestFrom: async (target) => {
      const project = await codeProjectByT3(services.db, connection.id, target.projectId);
      return openPullRequestFrom(services.db, connection.burrowId, target.branch, project?.repo ?? null);
    },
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

/** Whombat's newest threads of a project whose worktrees and branches a launch is held against. */
const PLACES_THREADS_MAX = 12;

/** Where T3 Code shows a thread working: its own worktree (null: the project's checkout) and branch; null unread. */
async function placeOf(
  services: Services,
  connection: CatalogConnectionRow,
  threadId: string,
): Promise<ThreadPlace | null> {
  try {
    const body = await callT3(services, connection, 't3_thread_read', {
      threadId,
      view: 'activity',
      limit: 1,
      runLimit: 1,
      maxCharsPerItem: 1,
    });
    const thread = record(record(body).thread);
    return { worktreePath: text(thread.worktreePath), branch: text(thread.branch) };
  } catch {
    return null;
  }
}

/**
 * The newest thread of a T3 Code project, to ask T3 Code through about the project's branches: null when it has none,
 * undefined when the list can't be read.
 */
async function anyThreadOf(
  services: Services,
  connection: CatalogConnectionRow,
  projectId: string,
): Promise<string | null | undefined> {
  try {
    const body = await callT3(services, connection, 't3_thread_list', {
      projectId,
      includeSubagents: true,
      limit: 1,
    });
    const threads = record(body).threads;
    if (!Array.isArray(threads)) return undefined;
    return threads.length ? (text(record(threads[0]).threadId) ?? undefined) : null;
  } catch {
    return undefined;
  }
}

/** Branches T3 Code lists in one read, looking for the one a launch names. */
const REFS_MAX = 100;

/**
 * Where T3 Code shows a branch checked out (path null: nowhere), through one of its project's threads. Null when it
 * can't be read, or the branch may be past the page read.
 */
async function checkoutOf(
  services: Services,
  connection: CatalogConnectionRow,
  threadId: string,
  branch: string,
): Promise<{ path: string | null } | null> {
  try {
    const body = record(
      await callT3(services, connection, 't3_worktree_list', {
        threadId,
        query: branch,
        refKind: 'local',
        limit: REFS_MAX,
      }),
    );
    if (!Array.isArray(body.refs)) return null;
    const ref = body.refs.map(record).find((r) => r.name === branch && r.isRemote !== true);
    if (ref) return { path: text(ref.worktreePath) };
    return body.nextCursor === null || body.nextCursor === undefined ? { path: null } : null;
  } catch {
    return null;
  }
}
