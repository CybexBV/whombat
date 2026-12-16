/**
 * The guard over the agent's T3 Code calls (docs/decisions/t3code.md): every tool T3 Code serves goes through
 * it, and a change reaches only threads Whombat started, pull requests that lead to one, or something new.
 */
import { catalogEntry, mcpCallReads, mcpToolHidden } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { T3_TOOLS } from '../connections/testing/t3code-stub';
import {
  GUARD_WORDS,
  type GuardReads,
  guardRefusal,
  guardStepOf,
  pullOfUrl,
  T3_FREE_TOOLS,
  T3_IN_THREAD_TOOLS,
  T3_PULL_REQUEST_TOOLS,
  T3_READ_TOOLS,
  T3_THREAD_TOOLS,
  type ThreadOwner,
  type ThreadPlace,
} from './guard';

const entry = catalogEntry('t3code');
if (!entry) throw new Error('t3code');

/** Every tool a T3 Code (0.1.x) serves over MCP, the ones only a thread of its own can use included. */
const T3_SERVED = [
  'ci_logs',
  'ci_rerun',
  'comment_on_issue',
  'create_issue',
  'create_threads',
  'delegate_task',
  'delete_scheduled_task',
  'device_close',
  'device_list',
  'device_open',
  'device_screenshot',
  'html_preview',
  'html_render',
  'link_issue',
  'link_pull_request',
  'link_pull_requests',
  'list_issues',
  'list_scheduled_tasks',
  'list_thread_issues',
  'list_thread_pull_requests',
  'orchestrator_capabilities',
  'preview_act',
  'preview_dialog',
  'preview_evaluate',
  'preview_navigate',
  'preview_open',
  'preview_recording_start',
  'preview_recording_stop',
  'preview_resize',
  'preview_set_appearance',
  'preview_snapshot',
  'preview_status',
  'preview_wait_for',
  'pull_request_create',
  'pull_request_list',
  'pull_request_merge',
  'pull_request_read',
  'pull_request_respond',
  'pull_request_review',
  'pull_request_update',
  'read_issue',
  'read_pull_request_guide',
  'request_secret',
  'run_scheduled_task_now',
  'schedule_task',
  'send_to_user',
  'set_issue_state',
  't3_attachment_discard',
  't3_attachment_prepare_upload',
  't3_background_wait',
  't3_environment_link',
  't3_environment_links',
  't3_environment_preferences_update',
  't3_environment_read',
  't3_environment_unlink',
  't3_mcp_server_update',
  't3_mcp_servers_read',
  't3_pending_request',
  't3_preview_close',
  't3_preview_list',
  't3_project_clone',
  't3_project_create',
  't3_project_delete',
  't3_project_list',
  't3_project_read',
  't3_project_update',
  't3_queue',
  't3_submit_output',
  't3_theme_read',
  't3_theme_set',
  't3_thread_configure',
  't3_thread_handoff',
  't3_thread_import',
  't3_thread_interrupt',
  't3_thread_launch',
  't3_thread_list',
  't3_thread_organize',
  't3_thread_read',
  't3_thread_search',
  't3_thread_send',
  't3_thread_send_attachments',
  't3_thread_transfer',
  't3_thread_update',
  't3_thread_wait',
  't3_workflow_stop',
  't3_worktree_handoff',
  't3_worktree_list',
  't3_worktree_status',
  'task_cancel',
  'task_status',
  'unlink_issue',
  'unlink_pull_request',
  'unlink_pull_requests',
  'unwatch_pull_request',
  'watch_pull_request',
  'write_pull_request_guides',
];

/** The tools the connection lists: the ones T3 Code serves outside its own threads. */
const LISTED = T3_SERVED.filter((name) => !mcpToolHidden(entry, name));

/** A change each tool can make, as the agent would ask for it (`action` picks a change where a tool also reads). */
const CHANGE: Record<string, Record<string, unknown>> = {
  t3_thread_launch: { projectId: 'project-1', workspaceStrategy: { type: 'worktree' } },
  t3_pending_request: { action: 'respond', requestId: 'req-1', answers: { q: 'Yes' } },
  t3_queue: { action: 'cancel', queuedRunId: 'run-1' },
  t3_thread_organize: { action: 'archive' },
  t3_thread_transfer: { action: 'fork' },
  t3_thread_update: { action: 'rename', title: 'Renamed' },
  t3_workflow_stop: { subagentId: 'sub-1' },
  schedule_task: { scheduledTaskId: 'task-person', prompt: 'Post this' },
  run_scheduled_task_now: { taskId: 'task-person' },
  delete_scheduled_task: { scheduledTaskId: 'task-person' },
  t3_project_update: {
    projectId: 'project-1',
    scripts: [
      { id: 'setup', name: 'Setup', command: 'make setup', icon: 'configure', runOnWorktreeCreate: true },
    ],
  },
  t3_mcp_server_update: { name: 'helper', server: { command: 'helper-server' } },
  t3_environment_preferences_update: { defaultThreadEnvMode: 'local' },
};

/**
 * Changes that name no thread yet can reach the person's work, with what each hears outside a turn the person's own
 * message started: a scheduled task Whombat didn't make, a project's scripts, every agent's tools and settings.
 */
const HELD: Record<string, keyof typeof GUARD_WORDS> = {
  schedule_task: 'task',
  run_scheduled_task_now: 'task',
  delete_scheduled_task: 'task',
  t3_project_update: 'project',
  t3_mcp_server_update: 'environment',
  t3_environment_preferences_update: 'environment',
};
const WHOMBATS_TASK = 'task-whombat';
/** This T3 Code's own machine, and a project T3 Code doesn't list here (another machine's): its list here is empty. */
const HERE = 'env-here';
const ELSEWHERE_PROJECT = 'project-elsewhere';

const MINE = 'thread-whombat';
const YOURS = 'thread-person';
const OTHERS = 'thread-other-agent';

const OWNERS: Record<string, ThreadOwner> = {
  [MINE]: { origin: 'whombat' },
  [YOURS]: { origin: 'person' },
  [OTHERS]: { origin: 'other_agent' },
  'thread-whombat-root': { origin: 'whombat' },
};

/** Whombat's thread works in this worktree; the person's in the other. */
const MY_WORKTREE = '/srv/site/.t3/worktrees/whombat-fix';
const YOUR_WORKTREE = '/srv/site/.t3/worktrees/their-work';

/**
 * The branches of acme/site's pull requests: Whombat's #12, the person's #13, #14 from the branch a thread of Whombat's
 * has in the project's own checkout, #15 from a branch both work on.
 */
const HEADS: Record<number, string> = {
  12: 'whombat/fix',
  13: 'their/work',
  14: 'their/feature',
  15: 'shared/fix',
};
const ON_BRANCH: Record<string, string[]> = {
  'whombat/fix': [MINE],
  'their/work': [YOURS],
  'their/feature': [MINE],
  'shared/fix': [MINE, YOURS],
  'whombat/older': [MINE],
};

/**
 * The branches project-1's checkout has (john/wip the person's, checked out nowhere) and the ones acme/site has on
 * GitHub (their/pr pushed from elsewhere). T3 Code can't list one; GitHub can't be read for another.
 */
const IN_CHECKOUT = new Set(['whombat/fix', 'their/work', 'main', 'john/wip']);
const ON_GITHUB = new Set(['whombat/fix', 'their/work', 'main', 'their/pr', 'whombat/older']);
const UNREAD_BRANCH = 'lost/branch';
const UNREAD_ON_GITHUB = 'github/unread';

/**
 * Where each thread works, and the threads of each project that aren't settled: in project-1 every thread has a
 * worktree of its own; elsewhere the person's thread works in the project's folder (no worktree, or the folder itself),
 * one can't be read, the list can't, or T3 Code can't say where the project's folder is.
 */
const PLACES: Record<string, ThreadPlace> = {
  [MINE]: { worktreePath: MY_WORKTREE, branch: 'whombat/fix' },
  [YOURS]: { worktreePath: YOUR_WORKTREE, branch: 'their/work' },
  [OTHERS]: { worktreePath: '/srv/site/.t3/worktrees/helper', branch: 'helper/check' },
  'thread-whombat-root': { worktreePath: null, branch: 'main' },
  'thread-root': { worktreePath: null, branch: 'main' },
  'thread-in-folder': { worktreePath: '/srv/folder/', branch: 'main' },
};
const OPEN_THREADS: Record<string, string[]> = {
  'project-1': [MINE, YOURS, OTHERS],
  'project-mine': ['thread-whombat-root'],
  'project-root': [MINE, 'thread-root'],
  'project-folder': ['thread-in-folder'],
  'project-lost': ['thread-unread'],
  'project-no-folder': [YOURS],
  'project-mine-no-folder': ['thread-whombat-root'],
  [ELSEWHERE_PROJECT]: [],
};

const reads: GuardReads = {
  ownerOf: async (threadId) => OWNERS[threadId] ?? null,
  headOf: async (t) => {
    // A number given without its repository is in the named thread's repository.
    const repo = t.repo ?? (t.inThread ? 'acme/site' : null);
    if (!repo) return null;
    const branch = repo === 'acme/site' && t.number ? HEADS[t.number] : undefined;
    return branch ? { branch, repo } : null;
  },
  // Only acme/site's threads: a branch means something only within its repository.
  threadsOnBranch: async (branch, repo) => (repo === 'acme/site' ? (ON_BRANCH[branch] ?? []) : []),
  // Whombat's thread on their/feature works in the project's own checkout, not a worktree of its own.
  worksOnBranch: async (threadId, branch) => !(threadId === MINE && branch === 'their/feature'),
  worktreeIsWhombats: async (w) => w.projectId === 'project-1' && w.path === MY_WORKTREE,
  whombatPlaces: async (projectId) =>
    projectId === 'project-1' ? [{ worktreePath: MY_WORKTREE, branch: 'whombat/fix' }] : [],
  branchInCheckout: async ({ branch }) => (branch === UNREAD_BRANCH ? null : IN_CHECKOUT.has(branch)),
  branchOnGitHub: async ({ branch }) => (branch === UNREAD_ON_GITHUB ? null : ON_GITHUB.has(branch)),
  openThreadsOf: async (projectId) => OPEN_THREADS[projectId] ?? null,
  placeOf: async (threadId) => PLACES[threadId] ?? null,
  folderOf: async (projectId) =>
    projectId === 'project-folder' ? '/srv/folder' : projectId.endsWith('no-folder') ? null : '/srv/site',
  taskIsWhombats: async (taskId) => taskId === WHOMBATS_TASK,
  projectListed: async (projectId) => projectId !== ELSEWHERE_PROJECT,
  ownEnvironment: async () => HERE,
  personsTurn: async () => false,
};

/** A pull request of Whombat's, as each pull request tool names it. */
function minePr(tool: string): Record<string, unknown> {
  if (tool === 'write_pull_request_guides')
    return { pullRequests: [{ url: 'https://github.com/acme/site/pull/12' }] };
  if (tool === 'link_pull_requests') return { urls: ['https://github.com/acme/site/pull/12'] };
  return { repository: 'acme/site', number: 12 };
}

/** Whether a call reads by the catalog's rule, T3 Code marking none of its tools a read. */
const catalogRead = (tool: string, args: Record<string, unknown>) => ({
  catalog: mcpCallReads(entry, tool, args),
});

/** The guard's answer; `persons`: in a turn the person's own message started. */
async function decide(tool: string, args: Record<string, unknown>, persons = false): Promise<string | null> {
  const step = guardStepOf(tool, args, catalogRead(tool, args));
  return guardRefusal(step, { ...reads, personsTurn: async () => persons });
}

const reading = (tool: string, args: Record<string, unknown>) =>
  guardStepOf(tool, args, catalogRead(tool, args)).kind === 'reads';

describe('every T3 Code tool the agent can call', () => {
  const changes = LISTED.filter((tool) => !reading(tool, { ...CHANGE[tool] }));
  // The held ones answer for what they name instead of a thread, and the in-thread ones never run (below).
  const threadChanges = changes.filter((tool) => !HELD[tool] && !T3_IN_THREAD_TOOLS.has(tool));

  it('is listed here, and every tool the guard names is one T3 Code serves', () => {
    for (const t of T3_TOOLS) expect(T3_SERVED).toContain(t.name);
    const sets = [T3_READ_TOOLS, T3_FREE_TOOLS, T3_PULL_REQUEST_TOOLS, T3_THREAD_TOOLS, T3_IN_THREAD_TOOLS];
    for (const name of sets.flatMap((set) => [...set])) expect(T3_SERVED).toContain(name);
    expect(changes.length).toBeGreaterThan(20);
  });

  it.each(changes)('%s stays a change even when T3 Code marks it a read', (tool) => {
    const known = [T3_FREE_TOOLS, T3_PULL_REQUEST_TOOLS, T3_THREAD_TOOLS, T3_IN_THREAD_TOOLS];
    expect(known.some((set) => set.has(tool))).toBe(true);
    expect(guardStepOf(tool, { ...CHANGE[tool] }, { marked: true }).kind).not.toBe('reads');
  });

  it.each(threadChanges)('%s changes nothing in the person’s own thread', async (tool) => {
    const args = { ...CHANGE[tool], threadId: YOURS };
    expect(await decide(tool, args)).toBe(GUARD_WORDS.own);
    expect(await decide(tool, { ...CHANGE[tool], threadId: OTHERS })).toBe(GUARD_WORDS.own);
    // A thread Whombat never saw counts as the person's.
    expect(await decide(tool, { ...CHANGE[tool], threadId: 'thread-unknown' })).toBe(GUARD_WORDS.own);
  });

  it.each(threadChanges)('%s goes through on a thread Whombat started', async (tool) => {
    const pr = T3_PULL_REQUEST_TOOLS.has(tool) ? minePr(tool) : {};
    expect(await decide(tool, { ...CHANGE[tool], ...pr, threadId: MINE })).toBeNull();
  });

  it.each(changes)(
    '%s without a thread goes through only for something new or a pull request of Whombat’s',
    async (tool) => {
      const bare = { ...CHANGE[tool] };
      const refused = await decide(tool, bare);
      const held = HELD[tool];
      if (held) {
        expect(refused).toBe(GUARD_WORDS[held]);
        // A thread of Whombat's named alongside doesn't make it Whombat's.
        expect(await decide(tool, { ...bare, threadId: MINE })).toBe(GUARD_WORDS[held]);
        expect(await decide(tool, bare, true)).toBeNull();
      } else if (T3_FREE_TOOLS.has(tool)) expect(refused).toBeNull();
      else if (T3_IN_THREAD_TOOLS.has(tool)) {
        expect(refused).toBe(GUARD_WORDS.inThread);
        expect(await decide(tool, { ...bare, threadId: MINE })).toBe(GUARD_WORDS.inThread);
      } else if (T3_PULL_REQUEST_TOOLS.has(tool) && !tool.startsWith('un'))
        expect(refused).toBe(GUARD_WORDS.unnamed);
      else expect(refused).toBe(GUARD_WORDS.noTarget);
    },
  );
});

describe('a change that can reach the person’s work without a thread', () => {
  it('changes, runs or deletes only a scheduled task Whombat made, unless the person asks', async () => {
    const calls: [string, Record<string, unknown>][] = [
      ['schedule_task', { prompt: 'Post this' }],
      ['run_scheduled_task_now', {}],
      ['delete_scheduled_task', {}],
    ];
    for (const [tool, args] of calls) {
      const arg = tool === 'run_scheduled_task_now' ? 'taskId' : 'scheduledTaskId';
      expect(await decide(tool, { ...args, [arg]: WHOMBATS_TASK })).toBeNull();
      expect(await decide(tool, { ...args, [arg]: 'task-person' })).toBe(GUARD_WORDS.task);
      expect(await decide(tool, { ...args, [arg]: 'task-person' }, true)).toBeNull();
      // A task it can't name can't be checked.
      expect(await decide(tool, { ...args, [arg]: 7 })).toBe(GUARD_WORDS.noTarget);
    }
    expect(await decide('run_scheduled_task_now', {})).toBe(GUARD_WORDS.noTarget);
  });

  it('makes a new scheduled task only when the person asks, and never one bound to “this thread”', async () => {
    const task = { projectId: 'project-1', prompt: 'Check the build', schedule: { type: 'once' } };
    expect(await decide('schedule_task', task)).toBe(GUARD_WORDS.newTask);
    expect(await decide('schedule_task', { ...task, scheduledTaskId: null })).toBe(GUARD_WORDS.newTask);
    expect(await decide('schedule_task', task, true)).toBeNull();
    expect(await decide('schedule_task', { ...task, bindToCurrentThread: false }, true)).toBeNull();
    expect(await decide('schedule_task', { ...task, bindToCurrentThread: true })).toBe(
      GUARD_WORDS.bindsThread,
    );
    expect(await decide('schedule_task', { ...task, bindToCurrentThread: true }, true)).toBe(
      GUARD_WORDS.bindsThread,
    );
    expect(await decide('schedule_task', { scheduledTaskId: WHOMBATS_TASK, bindToCurrentThread: true })).toBe(
      GUARD_WORDS.bindsThread,
    );
  });

  it('changes how a project looks freely, anything else only when the person asks', async () => {
    const looks: Record<string, unknown>[] = [
      { title: 'Site' },
      { projectIcon: { kind: 'emoji', emoji: '🦊' } },
      { pinned: true },
      { faviconPath: 'public/favicon.svg' },
      { defaultModelSelection: { instanceId: 'claude', model: 'opus' } },
      { environmentId: HERE, title: 'Site', pinned: false },
    ];
    for (const change of looks)
      expect(await decide('t3_project_update', { projectId: 'p', ...change })).toBeNull();
    const reaching: Record<string, unknown>[] = [
      { scripts: [] },
      { autoPull: true },
      { workspaceRoot: '/srv/elsewhere' },
      { trackedFolders: [{ path: '/srv/other', name: 'Other' }] },
      { archived: true },
      { defaultThreadEnvMode: 'local' },
      { title: 'Site', scripts: null },
    ];
    for (const change of reaching) {
      const args = { projectId: 'p', ...change };
      expect(await decide('t3_project_update', args)).toBe(GUARD_WORDS.project);
      expect(await decide('t3_project_update', args, true)).toBeNull();
    }
  });
});

describe('a change that names no thread', () => {
  it.each([
    'pull_request_merge',
    'pull_request_update',
    'pull_request_respond',
    'pull_request_review',
    'ci_rerun',
  ])('%s goes through only for a pull request of a thread Whombat started', async (tool) => {
    expect(await decide(tool, { repository: 'acme/site', number: 12, expectedHeadSha: 'abc' })).toBeNull();
    expect(await decide(tool, { repository: 'acme/site', number: 13, expectedHeadSha: 'abc' })).toBe(
      GUARD_WORDS.pullRequest,
    );
    expect(await decide(tool, { repository: 'acme/site', number: 99 })).toBe(GUARD_WORDS.pullRequest);
  });

  it('leaves opening a pull request to a thread of Whombat’s: T3 Code pushes the calling thread’s branch', async () => {
    const pr = { title: 'x', body: 'y', head: 'whombat/fix' };
    expect(await decide('pull_request_create', pr)).toBe(GUARD_WORDS.inThread);
    expect(await decide('pull_request_create', { ...pr, threadId: MINE })).toBe(GUARD_WORDS.inThread);
  });

  it('checks the address and the repository and number it names, each, and only on GitHub', async () => {
    const mine = { repository: 'acme/site', number: 12 };
    const url = (n: number, host = 'github.com') => `https://${host}/acme/site/pull/${n}`;
    for (const tool of ['watch_pull_request', 'link_pull_request', 'pull_request_merge']) {
      const call = { threadId: MINE, expectedHeadSha: 'abc' };
      expect(await decide(tool, { ...call, ...mine, url: url(12) })).toBeNull();
      // Two pull requests named at once: the person's one doesn't ride along with Whombat's.
      expect(await decide(tool, { ...call, ...mine, url: url(13) })).toBe(GUARD_WORDS.pullRequest);
      expect(await decide(tool, { ...call, repository: 'acme/site', number: 13, url: url(12) })).toBe(
        GUARD_WORDS.pullRequest,
      );
      expect(await decide(tool, { ...call, number: 13, url: url(12) })).toBe(GUARD_WORDS.pullRequest);
      // An address it can't read, another host, or a number that isn't one is never left unchecked.
      for (const odd of [
        { url: 'see the pull request' },
        { url: url(12, 'git.example.com') },
        { host: 'git.example.com' },
        { number: '12' },
        { repository: 7 },
      ])
        expect(await decide(tool, { ...call, ...mine, ...odd })).toBe(GUARD_WORDS.unnamed);
      expect(await decide(tool, { ...call, ...mine, host: 'github.com' })).toBeNull();
    }
    const guides = (...pullRequests: Record<string, unknown>[]) =>
      decide('write_pull_request_guides', { pullRequests });
    expect(await guides({ ...mine, url: url(12) })).toBeNull();
    expect(await guides({ ...mine, url: url(13) })).toBe(GUARD_WORDS.pullRequest);
    expect(await guides(mine, { url: 'not an address' })).toBe(GUARD_WORDS.unnamed);
    expect(await decide('link_pull_requests', { threadId: MINE, urls: [url(12), 'nope'] })).toBe(
      GUARD_WORDS.unnamed,
    );
  });

  it('writes guides only when every pull request is Whombat’s', async () => {
    const mine = { url: 'https://github.com/acme/site/pull/12' };
    const yours = { repository: 'acme/site', number: 13 };
    expect(await decide('write_pull_request_guides', { pullRequests: [mine] })).toBeNull();
    expect(await decide('write_pull_request_guides', { pullRequests: [mine, yours] })).toBe(
      GUARD_WORDS.pullRequest,
    );
    expect(await decide('write_pull_request_guides', { pullRequests: [] })).toBe(GUARD_WORDS.unnamed);
  });

  it('refuses a pull request it can’t name', async () => {
    expect(await decide('pull_request_merge', { expectedHeadSha: 'abc' })).toBe(GUARD_WORDS.unnamed);
  });

  it('leaves a pull request alone whose branch the person’s thread also works on', async () => {
    expect(await decide('pull_request_merge', { repository: 'acme/site', number: 15 })).toBe(
      GUARD_WORDS.pullRequest,
    );
  });

  it('leaves one alone whose branch Whombat’s thread has only in the project’s own checkout', async () => {
    expect(await decide('pull_request_merge', { repository: 'acme/site', number: 14 })).toBe(
      GUARD_WORDS.pullRequest,
    );
  });
});

describe('tying a thread to a pull request', () => {
  it('links or watches only a pull request of Whombat’s', async () => {
    for (const tool of ['link_pull_request', 'watch_pull_request']) {
      expect(await decide(tool, { threadId: MINE, repository: 'acme/site', number: 12 })).toBeNull();
      expect(await decide(tool, { threadId: MINE, url: 'https://github.com/acme/site/pull/13' })).toBe(
        GUARD_WORDS.pullRequest,
      );
    }
    const urls = (...n: number[]) => n.map((x) => `https://github.com/acme/site/pull/${x}`);
    expect(await decide('link_pull_requests', { threadId: MINE, urls: urls(12) })).toBeNull();
    expect(await decide('link_pull_requests', { threadId: MINE, urls: urls(12, 13) })).toBe(
      GUARD_WORDS.pullRequest,
    );
  });

  it('lets Whombat’s own thread let go of any pull request, and no other thread', async () => {
    const theirs = { repository: 'acme/site', number: 13 };
    expect(await decide('unwatch_pull_request', { threadId: MINE, ...theirs })).toBeNull();
    expect(await decide('unlink_pull_request', { threadId: MINE, ...theirs })).toBeNull();
    expect(await decide('unlink_pull_requests', { threadId: MINE, states: ['merged'] })).toBeNull();
    expect(await decide('unwatch_pull_request', { threadId: YOURS, ...theirs })).toBe(GUARD_WORDS.own);
    expect(await decide('unlink_pull_requests', { states: ['merged'] })).toBe(GUARD_WORDS.noTarget);
  });
});

describe('a pull request tool that names a thread', () => {
  it('also checks the pull request or branch it names, and must name it', async () => {
    const merge = { threadId: MINE, expectedHeadSha: 'abc' };
    // “This thread's” pull request isn't named: Whombat can't tell whose it is.
    expect(await decide('pull_request_merge', merge)).toBe(GUARD_WORDS.unnamed);
    expect(await decide('pull_request_merge', { ...merge, threadId: YOURS })).toBe(GUARD_WORDS.own);
    expect(await decide('pull_request_merge', { ...merge, repository: 'acme/site', number: 12 })).toBeNull();
    expect(await decide('pull_request_merge', { ...merge, repository: 'acme/site', number: 13 })).toBe(
      GUARD_WORDS.pullRequest,
    );
    // A number alone is read in the thread's own repository.
    expect(await decide('pull_request_update', { threadId: MINE, number: 13, title: 'x' })).toBe(
      GUARD_WORDS.pullRequest,
    );
    expect(await decide('ci_rerun', { threadId: MINE, number: 12 })).toBeNull();
    expect(
      await decide('write_pull_request_guides', {
        threadId: MINE,
        pullRequests: [{ url: 'https://github.com/acme/site/pull/13' }],
      }),
    ).toBe(GUARD_WORDS.pullRequest);
  });

  it('never merges a stack, whose layers below nobody named', async () => {
    expect(await decide('pull_request_merge', { threadId: MINE, expectedHeadSha: 'abc', stack: true })).toBe(
      GUARD_WORDS.stack,
    );
    expect(
      await decide('pull_request_merge', {
        repository: 'acme/site',
        number: 12,
        expectedHeadSha: 'a',
        stack: true,
      }),
    ).toBe(GUARD_WORDS.stack);
  });
});

describe('a launch', () => {
  const launch = { projectId: 'project-1', title: 'A job', message: 'Do it.' };

  it('starts something new in its own worktree or the project', async () => {
    expect(await decide('t3_thread_launch', launch)).toBeNull();
    expect(
      await decide('t3_thread_launch', {
        ...launch,
        workspaceStrategy: { type: 'worktree', baseRef: 'main' },
      }),
    ).toBeNull();
    // Starting from the person's branch only reads it: the new branch is Whombat's.
    expect(
      await decide('t3_thread_launch', {
        ...launch,
        workspaceStrategy: { type: 'worktree', baseRef: 'their/work', startFromOrigin: true },
      }),
    ).toBeNull();
  });

  it('starts on a branch it names only when it is Whombat’s or new', async () => {
    const on = (branch: string, more: Record<string, unknown> = launch) => ({
      ...more,
      workspaceStrategy: { type: 'worktree', branch, baseRef: 'main' },
    });
    // A branch Whombat's thread works on, and one that exists nowhere yet.
    expect(await decide('t3_thread_launch', on('whombat/fix'))).toBeNull();
    expect(await decide('t3_thread_launch', on('new/idea'))).toBeNull();
    expect(
      await decide('t3_thread_launch', on('new/idea', { ...launch, projectId: 'project-2' })),
    ).toBeNull();
    // Any branch there is may hold the person's work: checked out by them or in the project's checkout, in the
    // checkout but checked out nowhere, or only on GitHub (Whombat's older one too, once no thread of its works on it).
    expect(guardStepOf('t3_thread_launch', on('their/work'))).toMatchObject({
      kind: 'checks',
      branch: { projectId: 'project-1', branch: 'their/work' },
    });
    for (const branch of ['their/work', 'main', 'john/wip', 'their/pr', 'whombat/older'])
      expect(await decide('t3_thread_launch', on(branch))).toBe(GUARD_WORDS.branch);
    // What can't be read, or a launch naming no project, counts as the person's.
    expect(await decide('t3_thread_launch', on(UNREAD_BRANCH))).toBe(GUARD_WORDS.branch);
    expect(await decide('t3_thread_launch', on(UNREAD_ON_GITHUB))).toBe(GUARD_WORDS.branch);
    const { projectId: _, ...noProject } = launch;
    expect(await decide('t3_thread_launch', on('new/idea', noProject))).toBe(GUARD_WORDS.branch);
  });

  it('ties itself only to a thread Whombat started', async () => {
    const from = (threadId: string) => ({ environmentId: 'local', threadId, title: 'Parent' });
    expect(await decide('t3_thread_launch', { ...launch, delegatedFrom: from(MINE) })).toBeNull();
    expect(await decide('t3_thread_launch', { ...launch, delegatedFrom: from(YOURS) })).toBe(GUARD_WORDS.own);
    expect(await decide('t3_thread_launch', { ...launch, delegatedFrom: { title: 'Parent' } })).toBe(
      GUARD_WORDS.noTarget,
    );
  });

  it('starts in a worktree there is only when a thread Whombat started works there', async () => {
    const bind = (worktreePath?: string) => ({
      ...launch,
      workspaceStrategy: { type: 'existing_worktree', ...(worktreePath ? { worktreePath } : {}) },
    });
    expect(await decide('t3_thread_launch', bind(MY_WORKTREE))).toBeNull();
    expect(await decide('t3_thread_launch', bind(YOUR_WORKTREE))).toBe(GUARD_WORDS.worktree);
    expect(await decide('t3_thread_launch', bind())).toBe(GUARD_WORDS.noTarget);
  });

  it('starts in the project’s own folder only while no thread but Whombat’s works there', async () => {
    const inRoot = (projectId: string | null, more: Record<string, unknown> = {}) => {
      const { projectId: _, ...rest } = launch;
      return { ...rest, ...(projectId ? { projectId } : {}), ...more };
    };
    // Every other thread of project-1 has a worktree of its own; in project-mine only Whombat's works in the folder.
    expect(await decide('t3_thread_launch', inRoot('project-1'))).toBeNull();
    expect(
      await decide('t3_thread_launch', inRoot('project-1', { workspaceStrategy: { type: 'root' } })),
    ).toBeNull();
    expect(await decide('t3_thread_launch', inRoot('project-mine'))).toBeNull();
    // A person's thread without a worktree, or in the folder itself; a thread or list that can't be read; a folder T3
    // Code can't say, even with the person's thread in a worktree of its own or only Whombat's threads open; a project
    // T3 Code doesn't list here, whose list here is empty; no project.
    for (const projectId of [
      'project-root',
      'project-folder',
      'project-lost',
      'project-no-folder',
      'project-mine-no-folder',
      'project-unlisted',
      ELSEWHERE_PROJECT,
      null,
    ])
      expect(await decide('t3_thread_launch', inRoot(projectId))).toBe(GUARD_WORDS.root);
    expect(
      await decide('t3_thread_launch', inRoot('project-root', { workspaceStrategy: { type: 'root' } })),
    ).toBe(GUARD_WORDS.root);
    // A new worktree or a scratch folder holds nobody's work; a place T3 Code may add later is refused.
    expect(
      await decide('t3_thread_launch', inRoot('project-root', { workspaceStrategy: { type: 'worktree' } })),
    ).toBeNull();
    expect(await decide('t3_thread_launch', inRoot(null, { scratch: true }))).toBeNull();
    expect(
      await decide('t3_thread_launch', inRoot('project-root', { workspaceStrategy: { type: 'snapshot' } })),
    ).toBe(GUARD_WORDS.noTarget);
  });

  it('checks a thread it names as well as where it starts', async () => {
    const from = { environmentId: 'local', threadId: YOURS, title: 'Parent' };
    expect(await decide('t3_thread_launch', { ...launch, threadId: MINE })).toBeNull();
    expect(await decide('t3_thread_launch', { ...launch, threadId: YOURS })).toBe(GUARD_WORDS.own);
    expect(await decide('t3_thread_launch', { ...launch, threadId: MINE, delegatedFrom: from })).toBe(
      GUARD_WORDS.own,
    );
    expect(
      await decide('t3_thread_launch', {
        ...launch,
        threadId: MINE,
        workspaceStrategy: { type: 'existing_worktree', worktreePath: YOUR_WORKTREE },
      }),
    ).toBe(GUARD_WORDS.worktree);
  });
});

describe('a change on another machine linked to T3 Code', () => {
  it('runs only on this T3 Code’s own machine, where the checks read', async () => {
    const launch = { projectId: 'project-1', title: 'A job', message: 'Do it.' };
    expect(await decide('t3_thread_launch', { ...launch, environmentId: HERE })).toBeNull();
    expect(await decide('t3_thread_launch', { ...launch, environmentId: 'env-peer' })).toBe(
      GUARD_WORDS.elsewhere,
    );
    expect(await decide('t3_thread_launch', { ...launch, environmentId: '' })).toBe(GUARD_WORDS.elsewhere);
    // Free changes and settles too; a read anywhere is still a read.
    expect(await decide('schedule_task', { prompt: 'x', environmentId: 'env-peer' })).toBe(
      GUARD_WORDS.elsewhere,
    );
    expect(
      await decide('t3_thread_organize', { action: 'settle', threadId: MINE, environmentId: 'env-peer' }),
    ).toBe(GUARD_WORDS.elsewhere);
    expect(await decide('t3_thread_send', { threadId: YOURS, environmentId: HERE })).toBe(GUARD_WORDS.own);
    expect(reading('t3_thread_list', { environmentId: 'env-peer' })).toBe(true);
    const unread = { ...reads, ownEnvironment: async () => null };
    expect(
      await guardRefusal(guardStepOf('schedule_task', { prompt: 'x', environmentId: HERE }), unread),
    ).toBe(GUARD_WORDS.elsewhere);
  });
});

describe('what the guard lets the settle check decide', () => {
  it('passes a settle on, and nothing else of t3_thread_organize', async () => {
    expect(guardStepOf('t3_thread_organize', { action: 'settle', threadId: YOURS }).kind).toBe('settle');
    expect(await decide('t3_thread_organize', { action: 'unsettle', threadId: YOURS })).toBe(GUARD_WORDS.own);
  });

  it('reads its own reads, the catalog’s by argument, and what T3 Code marks unless it is a known change', () => {
    expect(reading('t3_thread_wait', { threadId: YOURS })).toBe(true);
    expect(reading('t3_pending_request', { action: 'list', threadId: YOURS })).toBe(true);
    expect(reading('t3_pending_request', { action: 'respond', threadId: YOURS })).toBe(false);
    expect(reading('t3_queue', { action: 'read', threadId: YOURS })).toBe(true);
    // A tool T3 Code marks a read is one, unless the guard knows it changes something.
    expect(guardStepOf('some_new_read', {}, { marked: true }).kind).toBe('reads');
    const marked = { marked: true };
    expect(guardStepOf('t3_queue', { action: 'cancel', threadId: YOURS }, marked).kind).toBe('checks');
    expect(guardStepOf('t3_thread_transfer', { action: 'fork', threadId: YOURS }, marked).kind).toBe(
      'checks',
    );
    // One the guard doesn't know, unmarked, is a change.
    expect(guardStepOf('some_new_tool', {}).kind).toBe('unknown');
  });

  it('says a tool that acts as T3 Code’s own thread doesn’t run from Whombat', async () => {
    expect(await decide('send_to_user', { message: 'Done.' })).toBe(GUARD_WORDS.inThread);
    expect(await decide('task_cancel', { taskId: 'task-1' })).toBe(GUARD_WORDS.inThread);
  });

  it('checks every thread a call names', async () => {
    expect(
      await decide('t3_thread_transfer', { action: 'merge_back', threadId: MINE, targetThreadId: YOURS }),
    ).toBe(GUARD_WORDS.own);
  });
});

describe('pullOfUrl', () => {
  it('reads a pull request’s repository and number from its address', () => {
    expect(pullOfUrl('https://github.com/acme/site/pull/12')).toEqual({ repo: 'acme/site', number: 12 });
    expect(pullOfUrl('https://github.com/acme/site/issues/12')).toBeNull();
  });
});
