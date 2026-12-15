/**
 * What the agent may change in T3 Code (docs/decisions/projects-place.md): the person's own work there stays theirs.
 * Every T3 Code call the agent makes through `connection_call` passes this allow-list before anything is asked or sent.
 * A call that only reads goes through (T3 Code's own read mark never makes a known change one). A call that changes
 * something goes through only when it targets a thread Whombat started, when it starts something new (a thread, a
 * project, an issue) or changes how T3 Code or a project looks, or when it settles a thread (the settle check decides
 * those). A scheduled task is Whombat's to change, run or delete only when Whombat made it; a new one, a project's
 * scripts, folders and archive, the MCP servers every agent gets and the environment's settings come only in a turn the
 * person's own message started: each reaches the person's own work (a task's runs start threads in the project when
 * nobody watches, or post in their thread; a script runs in their worktree). A new thread tied to another one, or started in a worktree there is, needs that thread or that
 * worktree's to be Whombat's; one started on a branch it names needs that branch to be a Whombat thread's or to exist
 * nowhere yet (not in the checkout, not on GitHub); one started in the
 * project's own folder needs no thread but Whombat's to work there, in a project T3 Code lists. A pull request a call
 * changes, links or watches must be named on GitHub (its repository and number, and its address when given, each
 * checked), and is Whombat's only by its branch: Whombat's threads alone work on it, each in a
 * worktree of its own. A link never counts (any thread can link any pull request), and a stack merge, which takes
 * layers nobody named, is refused. A change on another machine linked to T3 Code (`environmentId`) is refused: the
 * checks read only this one. Anything else, an unknown thread or a tool the list doesn't know included, is refused: it
 * counts as the person's.
 *
 * Whombat's own server calls (a project's builder, a council, the hand-over watcher) don't pass here: they only ever
 * reach threads Whombat started or that the person handed over.
 */
import { type CatalogEntry, mcpCallReads } from '@whombat/core';
import type { CatalogConnectionRow } from '../connections/types';
import { GitHubError, prBranch } from '../github/adapter';
import { githubScope } from '../managed/providers/github-adapter';
import type { Services } from '../services';
import { listPages } from '../t3code/list-pages';
import { repoOfProject } from '../t3code/project-repo';
import { mirroredPullRequestBranch, threadsOnBranch } from '../t3code/pull-requests';
import { callT3 } from '../things/kinds/business/t3code';
import { whombatThreadsOf } from './origins';
import { personsAsk } from './settle';
import { codeProjectByT3, codeProjectRow, isWhombatTask, threadRecordOf } from './store';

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
 * Changes that touch no thread: something new (a thread, a project, a scheduled task, an issue), T3 Code's own settings
 * and projects, and issues on the tracker. Those that can still reach the person's work are held to more: a scheduled
 * task, new or there (`TASK_ARG`), a project's settings beyond its looks (`PROJECT_LOOKS`) and the settings every
 * agent works with (`PERSONS_SETTINGS`). Deleting a project or a scheduled task still asks the person first, as on every
 * connection.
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

/**
 * Tools that change a thread they name: with T3_FREE_TOOLS and T3_PULL_REQUEST_TOOLS, every change T3 Code serves.
 * T3 Code's own read mark never makes one of these a read; only the catalog's rule by argument does (`t3_queue` list).
 */
export const T3_THREAD_TOOLS: ReadonlySet<string> = new Set([
  't3_thread_send',
  't3_thread_send_attachments',
  't3_thread_interrupt',
  't3_thread_update',
  't3_thread_configure',
  't3_thread_organize',
  't3_thread_transfer',
  't3_thread_handoff',
  't3_worktree_handoff',
  't3_queue',
  't3_pending_request',
  't3_workflow_stop',
  'link_issue',
  'unlink_issue',
]);

/**
 * Tools that act as the T3 Code thread calling them and take no thread to name: called from Whombat they have none, so
 * they never run. Opening a pull request pushes the calling thread's branch (or a `head` relative to it).
 */
export const T3_IN_THREAD_TOOLS: ReadonlySet<string> = new Set([
  'pull_request_create',
  'send_to_user',
  't3_submit_output',
  'task_cancel',
  'delegate_task',
  'create_threads',
]);

/** The scheduled task a call changes, runs or deletes, by the argument that names it; a new task names none. */
const TASK_ARG: ReadonlyMap<string, string> = new Map([
  ['schedule_task', 'scheduledTaskId'],
  ['run_scheduled_task_now', 'taskId'],
  ['delete_scheduled_task', 'scheduledTaskId'],
]);

/**
 * What `t3_project_update` changes freely: which project, how it looks and the model new threads start with. Anything
 * else reaches the person's own work: a script runs in their next worktree or settle, the folders and pulls change what
 * they work in, an archive hides their threads.
 */
const PROJECT_LOOKS: ReadonlySet<string> = new Set([
  'projectId',
  'environmentId',
  'title',
  'projectIcon',
  'pinned',
  'faviconPath',
  'defaultModelSelection',
]);

/** Changes that reach every T3 Code thread, the person's too: the MCP servers agents get, the environment's settings. */
const PERSONS_SETTINGS: ReadonlySet<string> = new Set([
  't3_mcp_server_update',
  't3_environment_preferences_update',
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
 * A pull request a call changes: its repository (`owner/name`) and number on GitHub. `inThread`: the thread the call
 * names, whose repository a number given without one is in.
 */
export interface PullTarget {
  repo: string | null;
  number: number | null;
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

/** A launch into the T3 Code project's own folder (`root`, T3 Code's default), in the project it names. */
export interface RootTarget {
  projectId: string | null;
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
   * It acts on these threads, changes these pull requests, or starts a thread in this worktree, on this branch or in the
   * project's own folder: each must be one Whombat started, lead to one, be one's worktree, or be free of the person's
   * work.
   */
  | {
      kind: 'checks';
      threadIds: string[];
      targets: PullTarget[];
      worktree: WorktreeTarget | null;
      branch: BranchTarget | null;
      root: RootTarget | null;
      /** A pull request tool that doesn't name its pull request (“this thread's”): Whombat can't check which it is. */
      unnamed: boolean;
    }
  /** A merge of a stack of pull requests: the layers below may be the person's. */
  | { kind: 'stack' }
  /** A tool that acts as the T3 Code thread calling it: Whombat's call has none. */
  | { kind: 'inThread' }
  /** A change on the machine `environmentId` names: it goes on as `here` only when that is this T3 Code's own. */
  | { kind: 'elsewhere'; environmentId: string; here: GuardStep }
  /** A scheduled task that is there: Whombat's to change, run or delete when it made it, else only when the person asks. */
  | { kind: 'task'; taskId: string }
  /** A scheduled task bound to the thread calling: Whombat's call has none, so it may land in the person's. */
  | { kind: 'bindsThread' }
  /**
   * A change that reaches the person's own work (a project's scripts and folders, every agent's tools and settings): only
   * in a turn the person's own message started.
   */
  | { kind: 'personsTurn'; words: 'newTask' | 'project' | 'environment' }
  /** A change whose target Whombat can't name: refused. */
  | { kind: 'unknown' };

const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const positive = (v: unknown): number | null =>
  typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : null;
const record = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

const given = (v: unknown) => v !== undefined && v !== null;

/** A pull request's repository and number from its address on GitHub; null for any other address. */
export function pullOfUrl(url: string | null): { repo: string; number: number } | null {
  const m = /^https?:\/\/(?:www\.)?github\.com\/([^/\s]+\/[^/\s]+)\/pull\/(\d+)(?:[/?#]|$)/i.exec(url ?? '');
  const number = positive(Number(m?.[2]));
  return m?.[1] && number ? { repo: m[1], number } : null;
}

/**
 * The pull requests one call names: by `repository` and `number`, and by its `url`, each checked when both are given
 * (they may name two). Null when it names one Whombat can't read: an address that isn't a GitHub pull request's, a
 * `host` other than GitHub, or a repository or number that isn't one.
 */
function pullTargetsIn(r: Record<string, unknown>): PullTarget[] | null {
  if (given(r.host) && !/^(?:www\.)?github\.com$/i.test(text(r.host) ?? '')) return null;
  const repo = text(r.repository);
  const number = positive(r.number);
  if ((given(r.repository) && !repo) || (given(r.number) && !number)) return null;
  const fromUrl = given(r.url) ? pullOfUrl(text(r.url)) : null;
  if (given(r.url) && !fromUrl) return null;
  const targets: PullTarget[] = fromUrl ? [fromUrl] : [];
  if (!fromUrl || repo !== null || number !== null)
    targets.push({ repo: repo ?? fromUrl?.repo ?? null, number: number ?? fromUrl?.number ?? null });
  return targets;
}

const checks = (
  threadIds: string[],
  more: Partial<
    Pick<Extract<GuardStep, { kind: 'checks' }>, 'targets' | 'worktree' | 'branch' | 'root' | 'unnamed'>
  > = {},
): GuardStep => ({
  kind: 'checks',
  threadIds,
  targets: more.targets ?? [],
  worktree: more.worktree ?? null,
  branch: more.branch ?? null,
  root: more.root ?? null,
  unnamed: more.unnamed ?? false,
});

/**
 * A launch starts something new, unless it names a thread, ties the new thread to another (`delegatedFrom`), or starts
 * it in a worktree there is (`existing_worktree`), on a branch it names, or in the project's own folder (`root`, T3
 * Code's default): that thread, or that worktree's, must be Whombat's, that branch free of the person's work, and that
 * folder free of anyone else's thread. Starting from their branch (`baseRef`) only reads it: the new branch is
 * Whombat's. A scratch folder is new.
 */
function launchStepOf(args: Readonly<Record<string, unknown>>, named: readonly string[]): GuardStep {
  const threadIds = [...named];
  if (args.delegatedFrom !== undefined && args.delegatedFrom !== null) {
    const from = text(record(args.delegatedFrom).threadId);
    if (!from) return { kind: 'unknown' };
    threadIds.push(from);
  }
  const projectId = text(args.projectId);
  const given = args.workspaceStrategy !== undefined && args.workspaceStrategy !== null;
  const strategy = record(args.workspaceStrategy);
  let worktree: WorktreeTarget | null = null;
  let branch: BranchTarget | null = null;
  let root: RootTarget | null = null;
  if (strategy.type === 'existing_worktree') {
    const path = text(strategy.worktreePath);
    if (!path) return { kind: 'unknown' };
    worktree = { projectId, path };
  } else if (strategy.type === 'worktree') {
    const onBranch = text(strategy.branch);
    if (onBranch) branch = { projectId, branch: onBranch };
  } else if (!given || strategy.type === 'root') {
    if (args.scratch !== true) root = { projectId };
  } else return { kind: 'unknown' };
  return threadIds.length || worktree || branch || root
    ? checks([...new Set(threadIds)], { worktree, branch, root })
    : { kind: 'free' };
}

/** The pull requests a pull request tool names; null when one of them can't be read. */
function pullTargetsOf(tool: string, args: Readonly<Record<string, unknown>>): PullTarget[] | null {
  const many = (v: unknown) => (Array.isArray(v) ? v : []);
  const each = (named: Record<string, unknown>[]) => {
    const all = named.map(pullTargetsIn);
    return all.every((t) => t !== null) ? all.flat() : null;
  };
  if (tool === 'write_pull_request_guides') return each(many(args.pullRequests).map(record));
  if (tool === 'link_pull_requests') return each(many(args.urls).map((url) => ({ url })));
  return pullTargetsIn(args);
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
  const read = pullTargetsOf(tool, args);
  if (!read) return checks(threadIds, { unnamed: true });
  const targets = read.map((t) => (t.repo === null ? { ...t, inThread } : t));
  // A number alone is in the named thread's repository.
  const named =
    targets.length > 0 && targets.every((t) => t.number !== null && (t.repo !== null || inThread !== null));
  return named ? checks(threadIds, { targets }) : checks(threadIds, { unnamed: true });
}

/**
 * A scheduled task tool: a new task comes only when the person asks (its runs start threads in the project, maybe in its
 * own folder, when nobody watches), one that is there is checked. Bound to the thread calling, a task has no thread of
 * Whombat's to post in and may land in the person's.
 */
function taskStepOf(tool: string, args: Readonly<Record<string, unknown>>, arg: string): GuardStep {
  if (args.bindToCurrentThread === true) return { kind: 'bindsThread' };
  const named = args[arg];
  if (named === undefined || named === null)
    return tool === 'schedule_task' ? { kind: 'personsTurn', words: 'newTask' } : { kind: 'unknown' };
  const taskId = text(named);
  return taskId ? { kind: 'task', taskId } : { kind: 'unknown' };
}

/** Whether a call reads: `catalog`, the catalog's rule by argument; `marked`, as the connection lists the tool. */
export interface ReadMarks {
  catalog?: boolean;
  marked?: boolean;
}

/** Every change the guard knows: T3 Code marking one read later doesn't make it skip the checks. */
const knownChange = (tool: string) =>
  T3_FREE_TOOLS.has(tool) ||
  T3_PULL_REQUEST_TOOLS.has(tool) ||
  T3_THREAD_TOOLS.has(tool) ||
  T3_IN_THREAD_TOOLS.has(tool);

/**
 * What the guard checks for a call. A call reads when the guard lists its tool as a read or the catalog's rule by
 * argument says so; T3 Code's own mark counts only for a tool the guard doesn't know as a change. A change that names a
 * machine (`environmentId`) goes on only on this T3 Code's own: every check reads this one. Pure.
 */
export function guardStepOf(
  tool: string,
  args: Readonly<Record<string, unknown>>,
  read: ReadMarks = {},
): GuardStep {
  const step = stepHere(tool, args, read);
  if (step.kind === 'reads' || !given(args.environmentId)) return step;
  return { kind: 'elsewhere', environmentId: text(args.environmentId) ?? '', here: step };
}

/** What the guard checks for a call on this T3 Code's own machine. */
function stepHere(tool: string, args: Readonly<Record<string, unknown>>, read: ReadMarks): GuardStep {
  if (read.catalog || T3_READ_TOOLS.has(tool)) return { kind: 'reads' };
  if (read.marked && !knownChange(tool)) return { kind: 'reads' };
  if (tool === 't3_thread_organize' && args.action === 'settle') return { kind: 'settle' };
  // A thread named alongside (no such tool takes one) never lets these through.
  if (T3_IN_THREAD_TOOLS.has(tool)) return { kind: 'inThread' };
  const taskArg = TASK_ARG.get(tool);
  if (taskArg) return taskStepOf(tool, args, taskArg);
  if (tool === 't3_project_update')
    return Object.keys(args).every((k) => PROJECT_LOOKS.has(k))
      ? { kind: 'free' }
      : { kind: 'personsTurn', words: 'project' };
  if (PERSONS_SETTINGS.has(tool)) return { kind: 'personsTurn', words: 'environment' };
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
   * Whether the project's checkout has a branch of that name, checked out or not (a fetched remote one too), as T3 Code
   * lists them. Null when it can't be read.
   */
  branchInCheckout(target: BranchTarget & { projectId: string }): Promise<boolean | null>;
  /**
   * Whether the project's repository on GitHub has a branch of that name; false for a project not on GitHub. Null when
   * it can't be read.
   */
  branchOnGitHub(target: BranchTarget & { projectId: string }): Promise<boolean | null>;
  /**
   * The threads of a T3 Code project that aren't settled, helpers included, as T3 Code lists them. Null when the list
   * can't be read, or holds more than can be looked at.
   */
  openThreadsOf(projectId: string): Promise<string[] | null>;
  /** Where T3 Code shows a thread working; null when it can't be read. */
  placeOf(threadId: string): Promise<ThreadPlace | null>;
  /** The project's own folder, as Whombat knows it from T3 Code; null when it doesn't. */
  folderOf(projectId: string): Promise<string | null>;
  /** Whether Whombat made that scheduled task. */
  taskIsWhombats(taskId: string): Promise<boolean>;
  /** Whether T3 Code lists the project (it isn't another machine's, or gone). */
  projectListed(projectId: string): Promise<boolean>;
  /** This T3 Code's own machine (`environmentId`); null when it can't be read. */
  ownEnvironment(): Promise<string | null>;
  /** Whether the person's own message started this turn (not a wake, a schedule, a member's or a report's turn). */
  personsTurn(): Promise<boolean>;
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
    'Name the pull request this call is about on GitHub: its repository and number, or its url (both name the same one when you give both). Whombat checks that it comes from a T3 Code thread it started.',
  branch:
    'That branch already exists and isn’t the branch of a T3 Code thread Whombat started, or Whombat can’t tell, so no thread starts on it: it may hold the person’s own work. Name a new branch, or leave out branch so T3 Code makes one; to build on their work, name their branch as baseRef instead.',
  root: 'Someone may be working in that project’s own folder (a T3 Code thread there isn’t Whombat’s), or Whombat can’t tell, so no thread starts there: the person’s own work stays theirs. Start it in a new worktree from the default branch: workspaceStrategy {"type": "worktree", "startFromOrigin": true}.',
  inThread:
    'That T3 Code tool works only inside one of T3 Code’s own threads, for that thread, so it doesn’t run from Whombat. Tell the person what you would do, or ask a thread Whombat started to do it (t3_thread_send).',
  newTask:
    'A T3 Code scheduled task runs on its own later, starting threads in the project (maybe in its own folder) when nobody watches, so Whombat makes one only when the person asks in their own message. Ask the person, or tell them what you would schedule.',
  task: 'That T3 Code scheduled task isn’t one Whombat made: it may post in the person’s own thread, so Whombat changes, runs or deletes it only when the person asks in their own message. Tell the person what you would do.',
  elsewhere:
    'That call names another machine linked to T3 Code (environmentId), where Whombat can’t check whose work it reaches, so it doesn’t run. Leave out environmentId to work on this T3 Code itself.',
  bindsThread:
    'Whombat’s call has no T3 Code thread of its own, so a task can’t post “here”: leave out bindToCurrentThread, and each run starts a thread of its own.',
  project:
    'That change reaches the person’s own work in the project: its scripts run in their worktrees and when they settle, and its folders, pulls and archive change what they work in. Whombat makes it only when the person asks in their own message; the title, icon, pin, favicon and default model it may change any time.',
  environment:
    'That change reaches every T3 Code thread, the person’s too: the tools their agents get, and how their threads start and write. Whombat makes it only when the person asks in their own message.',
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
 * Whether a new thread may start on a branch a launch names: a thread Whombat started works on it in a worktree of its
 * own, or the branch exists nowhere yet, so the new thread makes it. Any other branch may hold the person's work, even
 * one nobody has checked out or opened a pull request from. What can't be read counts as the person's.
 */
async function branchIsFree(target: BranchTarget, reads: GuardReads): Promise<boolean> {
  if (!target.projectId) return false;
  const at = { projectId: target.projectId, branch: target.branch };
  const places = await reads.whombatPlaces(at.projectId);
  if (places.some((p) => !!p.worktreePath && p.branch === at.branch)) return true;
  const [inCheckout, onGitHub] = await Promise.all([reads.branchInCheckout(at), reads.branchOnGitHub(at)]);
  return inCheckout === false && onGitHub === false;
}

/** T3 Code threads read at once while looking for one in the project's own folder. */
const PLACE_READS_AT_ONCE = 8;

/**
 * Whether a new thread may start in the project's own folder: no thread there but Whombat's, as T3 Code shows each
 * thread that isn't settled (no worktree of its own, or the folder itself). What can't be read counts as someone's.
 */
async function rootIsFree(target: RootTarget, reads: GuardReads): Promise<boolean> {
  if (!target.projectId) return false;
  // A project T3 Code doesn't list (another machine's, or gone) has no list of its threads here to go by.
  if (!(await reads.projectListed(target.projectId))) return false;
  const threads = await reads.openThreadsOf(target.projectId);
  if (!threads) return false;
  const others: string[] = [];
  for (const threadId of threads)
    if ((await reads.ownerOf(threadId))?.origin !== 'whombat') others.push(threadId);
  if (!others.length) return true;
  const folder = await reads.folderOf(target.projectId);
  for (let i = 0; i < others.length; i += PLACE_READS_AT_ONCE) {
    const places = await Promise.all(others.slice(i, i + PLACE_READS_AT_ONCE).map((id) => reads.placeOf(id)));
    const inFolder = (p: ThreadPlace | null) =>
      !p?.worktreePath || (folder !== null && bare(p.worktreePath) === bare(folder));
    if (places.some(inFolder)) return false;
  }
  return true;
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
    case 'inThread':
      return GUARD_WORDS.inThread;
    case 'bindsThread':
      return GUARD_WORDS.bindsThread;
    case 'elsewhere': {
      const own = step.environmentId ? await reads.ownEnvironment() : null;
      return own !== null && own === step.environmentId
        ? guardRefusal(step.here, reads)
        : GUARD_WORDS.elsewhere;
    }
    case 'task':
      if (await reads.taskIsWhombats(step.taskId)) return null;
      return (await reads.personsTurn()) ? null : GUARD_WORDS.task;
    case 'personsTurn':
      return (await reads.personsTurn()) ? null : GUARD_WORDS[step.words];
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
      if (step.root && !(await rootIsFree(step.root, reads))) return GUARD_WORDS.root;
      return null;
    }
  }
}

/** The turn a call is made in, as the person-turn test reads it. */
export type GuardTurn = Parameters<typeof personsAsk>[1];

/**
 * Why the agent's T3 Code call may not go through, or null when it may. `listedRead`: the call reads as the connection
 * lists its tool (`connectionCallAccess`, T3 Code's own mark included). `turn`: the turn it is made in, for the changes
 * only the person's own message may ask for. A settle is left to the settle check after it.
 */
export async function t3CallRefusal(
  services: Services,
  connection: CatalogConnectionRow,
  entry: Pick<CatalogEntry, 'mcpTools'>,
  tool: string,
  args: Readonly<Record<string, unknown>>,
  listedRead: boolean,
  turn: GuardTurn,
): Promise<string | null> {
  if (connection.catalogId !== 't3code') return null;
  const step = guardStepOf(tool, args, { catalog: mcpCallReads(entry, tool, args), marked: listedRead });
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
      // A number means something only within its repository.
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
    openThreadsOf: (projectId) => openThreadsOf(services, connection, projectId),
    placeOf: (threadId) => placeOf(services, connection, threadId),
    folderOf: async (projectId) =>
      (await codeProjectByT3(services.db, connection.id, projectId))?.folder ?? null,
    branchInCheckout: async (target) => {
      // T3 Code lists a project's branches only through one of its threads: Whombat's newest, else the newest listed.
      // A project without a thread can't be asked.
      const mine = (await whombatThreadIds(target.projectId))[0];
      const seen = mine ? await branchListed(services, connection, mine, target.branch) : null;
      if (seen !== null) return seen;
      const any = await anyThreadOf(services, connection, target.projectId);
      return any ? branchListed(services, connection, any, target.branch) : null;
    },
    branchOnGitHub: (target) => branchOnGitHub(services, connection, target.projectId, target.branch),
    taskIsWhombats: (taskId) => isWhombatTask(services.db, connection.id, taskId),
    projectListed: (projectId) => projectListed(services, connection, projectId),
    ownEnvironment: async () => {
      try {
        return text(record(await callT3(services, connection, 't3_environment_read', {})).environmentId);
      } catch {
        return null;
      }
    },
    personsTurn: () => personsAsk(services, turn),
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

/** Pages of T3 Code's project list read while looking for one project. */
const PROJECT_PAGES_MAX = 5;

/** Whether T3 Code lists the project; false when it doesn't, or the list can't be read. */
async function projectListed(
  services: Services,
  connection: CatalogConnectionRow,
  projectId: string,
): Promise<boolean> {
  try {
    let cursor = 0;
    for (let page = 0; page < PROJECT_PAGES_MAX; page++) {
      const body = record(
        await callT3(services, connection, 't3_project_list', { limit: 100, ...(cursor ? { cursor } : {}) }),
      );
      if (!Array.isArray(body.projects)) return false;
      if (body.projects.map(record).some((p) => p.id === projectId && !p.deletedAt)) return true;
      const next = body.nextCursor;
      if (typeof next !== 'number' || !Number.isSafeInteger(next) || next <= cursor) return false;
      cursor = next;
    }
  } catch {
    // Unread: it can't be told from another machine's.
  }
  return false;
}

/** The most threads of a project that aren't settled the guard looks at before a launch into its folder. */
const OPEN_THREADS_MAX = 40;

/** A project's threads that aren't settled, helpers included; null when unread or more than `OPEN_THREADS_MAX`. */
async function openThreadsOf(
  services: Services,
  connection: CatalogConnectionRow,
  projectId: string,
): Promise<string[] | null> {
  try {
    const body = await listPages(
      (args) => callT3(services, connection, 't3_thread_list', args),
      { projectId, settled: false, includeSubagents: true },
      OPEN_THREADS_MAX + 1,
    );
    const open = body.threads.map(record).filter((t) => t.settled !== true);
    if (open.length > OPEN_THREADS_MAX) return null;
    const ids = open.map((t) => text(t.threadId));
    return ids.every((id): id is string => id !== null) ? ids : null;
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
 * Whether T3 Code lists a branch of that name in the project's checkout, through one of its threads: a local one,
 * checked out or not, or a fetched remote one (`origin/<branch>`). Null when it can't be read, or the branch may be
 * past the page read.
 */
async function branchListed(
  services: Services,
  connection: CatalogConnectionRow,
  threadId: string,
  branch: string,
): Promise<boolean | null> {
  try {
    const body = record(
      await callT3(services, connection, 't3_worktree_list', {
        threadId,
        query: branch,
        refKind: 'all',
        includeMatchingRemoteRefs: true,
        limit: REFS_MAX,
      }),
    );
    if (!Array.isArray(body.refs)) return null;
    const named = (r: Record<string, unknown>) =>
      typeof r.name === 'string' &&
      (r.name === branch || (r.isRemote === true && r.name.endsWith(`/${branch}`)));
    if (body.refs.map(record).some(named)) return true;
    return body.nextCursor === null || body.nextCursor === undefined ? false : null;
  } catch {
    return null;
  }
}

/**
 * Whether the project's repository on GitHub has a branch of that name, read as the burrow: the repository Whombat
 * knows for the code project, else the one T3 Code finds for the checkout. False for a project not on GitHub (or a
 * repository GitHub doesn't show); null when it can't be read.
 */
async function branchOnGitHub(
  services: Services,
  connection: CatalogConnectionRow,
  projectId: string,
  branch: string,
): Promise<boolean | null> {
  try {
    const kept = await codeProjectByT3(services.db, connection.id, projectId);
    const repo = kept ? kept.repo : (await repoOfProject(services, connection, projectId)) || null;
    if (!repo) return false;
    const adapter = services.github.adapter;
    if (!adapter) return null;
    return await githubScope.run({ burrowId: connection.burrowId }, () => adapter.branchExists(repo, branch));
  } catch (err) {
    if (err instanceof GitHubError && err.status === 404) return false;
    return null;
  }
}
