/**
 * The Projects place's views and its guard against a real Postgres and a stand-in T3 Code: All projects fills its code
 * projects from T3 Code's own list; a thread the agent starts is recorded as Whombat's and shows as Chat's job, a
 * thread the person started as theirs with another agent's under it, and what the person's own thread asks shows under
 * Needs you, a plan waiting for them included; the agent can't change the person's thread or start one in their
 * worktree, and a pull request is Whombat's by its branch, never by a link; the settled threads make one row of Done
 * today; filling in old records leaves a thread the agent only sent to the person's; the root socket answers as the
 * owner. Postgres because the code projects, the thread records and the hand-overs are rows the views read back; the
 * stand-in because T3 Code's lists and pages are read live.
 */
import { api, buildPath, catalogEntry } from '@whombat/core';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startT3Code, type T3CodeStub } from '../connections/testing/t3code-stub';
import {
  catalogConnections,
  codeProjects,
  codeProjectTasks,
  codeProjectThreads,
  dispatches,
  projectVisits,
  repoChanges,
  t3Watches,
  vaultNetworks,
} from '../db/schema/index';
import { rootAnswer } from '../managed/root-socket';
import { IDS } from '../seed/test-world';
import { setConnectionKeys } from '../test/connections';
import { useTestServer } from '../test/harness';
import { mcpClient } from '../test/mcp';
import { accountOf, agentTokenFor, sessionFor } from '../test/tokens';
import { useVaultNetForTests } from '../vault/net';
import { GUARD_WORDS, t3CallRefusal } from './guard';
import { recordLaunchOrigin } from './origins';
import { backfillThreadOrigins } from './origins-backfill';
import { recordSettle, recordThreadOrigin, threadRecordOf } from './store';

const t = useTestServer({ seed: true, listen: true });

const HOSTS: Record<string, string> = { 't3.places.test': '192.168.96.10' };
const ROOT = 'msg_dm-mara-1402';

// biome-ignore lint/suspicious/noExplicitAny: untyped JSON answers in a test
type Json = Record<string, any>;

let t3: T3CodeStub;
let cookie = '';
let mara = '';
let connectionId = '';
const db = () => t.services.db;

/** A turn of Dusty's for Mara: a T3 Code call through the connection. `trigger`: what started it (her message). */
async function turn(trigger: 'mention' | 'automation' = 'mention') {
  const d = await agentTokenFor(t.services, t.burrowId, IDS.dusty, IDS.dmDusty, {
    onBehalfOfAccountId: mara,
    threadRootId: ROOT,
    trigger,
  });
  const mcp = await mcpClient(t.baseUrl, d.token);
  return {
    async t3(tool: string, args: Record<string, unknown>): Promise<Json> {
      const res = await mcp.client.callTool({
        name: 'connection_call',
        arguments: { connection: 't3', tool, arguments: args },
      });
      return (res.structuredContent ?? {}) as Json;
    },
    async end() {
      await mcp.close();
      await db().update(dispatches).set({ state: 'done' }).where(eq(dispatches.id, d.dispatchId));
    },
  };
}

async function read(
  ep: typeof api.codeProjects.list | typeof api.codeProjects.get,
  params: Record<string, string>,
) {
  const res = await t.api.inject({
    method: ep.method,
    url: `${ep.base}${buildPath(ep.path, { burrow: 'burrow-hq', ...params })}`,
    headers: { cookie },
  });
  expect(res.statusCode).toBe(200);
  return res.json() as Json;
}

/** A thread the person started in T3 Code, at work. */
function ownThread(id: string, title: string, parentThreadId: string | null = null) {
  const thread = t3.addThread(id, title, 'gpt-5.5');
  Object.assign(thread, { status: 'running', items: 3, runs: ['run-1'], parentThreadId });
  return thread;
}

beforeAll(async () => {
  t3 = await startT3Code();
  t3.knobs.projects = [
    {
      id: 'mcp:project-1',
      title: 'Demo site',
      workspaceRoot: '/srv/demo',
      repositoryIdentity: { displayName: 'acme/site' },
    },
  ];
  useVaultNetForTests(t.services, {
    resolve: async (host) => {
      const address = HOSTS[host];
      if (!address) throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND' });
      return [{ address, family: 4 }];
    },
    dialAddress: (address) => (address.startsWith('192.168.96.') ? '127.0.0.1' : address),
    deadlineMs: 5000,
  });
  await db()
    .insert(vaultNetworks)
    .values({
      id: 'vnw_code_projects_view_test',
      cidr: '192.168.96.0/24',
      ports: [t3.port],
      note: 'T3 Code stand-in',
      addedAt: t.services.clock(),
    });
  ({ cookie } = await sessionFor(t.services, IDS.mara));
  mara = await accountOf(t.services, IDS.mara);
  await setConnectionKeys(t.services, IDS.dusty, { read: 'can', write: 'can' });
  const ep = api.connections.create;
  const res = await t.api.inject({
    method: ep.method,
    url: `${ep.base}${buildPath(ep.path, { burrow: 'burrow-hq' })}`,
    headers: { cookie },
    payload: {
      catalogId: 't3code',
      signIn: 'password',
      fields: { url: `http://t3.places.test:${t3.port}` },
      login: { password: t3.pairingCode() },
      access: 'manage',
    },
  });
  expect(res.statusCode).toBe(201);
  connectionId = (res.json() as Json).connection.id;
  const on = api.software.setOn;
  const set = await t.api.inject({
    method: on.method,
    url: `${on.base}${buildPath(on.path, { burrow: 'burrow-hq' })}`,
    headers: { cookie },
    payload: { on: true },
  });
  expect(set.statusCode).toBe(200);
});

afterAll(async () => {
  await t3?.close();
});

describe('the Projects place', () => {
  let codeProjectId = '';
  let launched = '';

  it('lists every T3 Code project as a code project, calm before anything runs', async () => {
    const all = await read(api.codeProjects.list, {});
    expect(all.on).toBe(true);
    expect(all.morning).toEqual({ enabled: false, hour: 8, revision: 0 });
    expect(all.t3).toBe('ready');
    expect(all.projects).toHaveLength(1);
    const [one] = all.projects;
    expect(one.project).toMatchObject({ t3ProjectId: 'mcp:project-1', name: 'Demo site', repo: 'acme/site' });
    expect(one.busy).toBe(false);
    codeProjectId = one.project.id;
  });

  it('marks only a visit, never repeats a shipment', async () => {
    const visit = async () => {
      const ep = api.codeProjects.visit;
      const response = await t.api.inject({
        method: ep.method,
        url: ep.base + buildPath(ep.path, { burrow: 'burrow-hq' }),
        headers: { cookie },
        payload: {},
      });
      expect(response.statusCode).toBe(200);
      return ep.response.parse(response.json());
    };
    const now = t.services.clock();
    const githubRepoId = 235511;
    await db().update(codeProjects).set({ githubRepoId }).where(eq(codeProjects.id, codeProjectId));
    const change = { burrowId: t.burrowId, githubRepoId, repo: 'acme/site', readAt: now };
    await db()
      .insert(repoChanges)
      .values([
        {
          ...change,
          sha: 'abc1234',
          title: 'fix: align',
          whatsNew: 'The footer lines up.',
          landedAt: new Date(now.getTime() - 2000),
        },
        {
          ...change,
          sha: 'def5678',
          title: 'Show the menu',
          prNumber: 23,
          landedAt: new Date(now.getTime() - 3 * 86400000),
        },
      ]);
    try {
      expect(await db().select().from(projectVisits)).toHaveLength(0);
      const first = await visit();
      expect(first.updates).toContainEqual(
        expect.objectContaining({ codeProjectId, landed: 1, title: 'The footer lines up.' }),
      );
      await read(api.codeProjects.list, {});
      const second = await visit();
      expect(second.since).toBe(first.at);
      expect(second.updates).toEqual([]);
      // History keeps earlier days and their source even after the briefing has been read.
      const page = await read(api.codeProjects.get, { codeProjectId });
      expect(page.board.history).toMatchObject([
        { stage: 'landed', url: expect.stringContaining('/acme/site/commit/abc1234') },
        { stage: 'landed', url: expect.stringContaining('/acme/site/pull/23') },
      ]);
    } finally {
      await db().delete(repoChanges).where(eq(repoChanges.githubRepoId, githubRepoId));
      await db().update(codeProjects).set({ githubRepoId: null }).where(eq(codeProjects.id, codeProjectId));
    }
  });

  it('keeps a memory correction when a second device saves a stale schedule', async () => {
    const ep = api.codeProjects.manage;
    const change = (payload: Record<string, unknown>) =>
      t.api.inject({
        method: ep.method,
        url: ep.base + buildPath(ep.path, { burrow: 'burrow-hq', codeProjectId }),
        headers: { cookie },
        payload,
      });
    const first = (await read(api.codeProjects.get, { codeProjectId })).board;
    expect(first.queue.enabled).toBe(false);
    const memory = { ...first.memory, purpose: 'Help people share recipes' };
    expect((await change({ revision: first.revision, action: 'memory', memory })).statusCode).toBe(200);
    expect(
      (await change({ revision: first.revision, action: 'queue', queue: { ...first.queue, enabled: true } }))
        .statusCode,
    ).toBe(409);
    const latest = (await read(api.codeProjects.get, { codeProjectId })).board;
    expect(latest).toMatchObject({ revision: first.revision + 1, memory, queue: first.queue });
  });

  it('shares a goal across views, guards a concurrent edit and lets the owner complete and clear it', async () => {
    const ep = api.codeProjects.manage;
    const change = (revision: number, goal: unknown) =>
      t.api.inject({
        method: ep.method,
        url: ep.base + buildPath(ep.path, { burrow: 'burrow-hq', codeProjectId }),
        headers: { cookie },
        payload: { action: 'goal', revision, goal },
      });
    const first = (await read(api.codeProjects.get, { codeProjectId })).board;
    expect(first.goal).toBeNull();
    const goal = {
      outcome: 'Welcome new readers',
      success: 'A subscriber gets a welcome email',
      due: '2000-01-01',
      achieved: false,
    };
    expect((await change(first.revision, goal)).statusCode).toBe(200);
    expect((await change(first.revision, null)).statusCode).toBe(409);
    const all = await read(api.codeProjects.list, {});
    expect(all.projects[0]).toMatchObject({
      goal,
      health: { status: 'behind', reason: 'overdue' },
      quiet: false,
    });
    const page = await read(api.codeProjects.get, { codeProjectId });
    expect(page.health).toEqual(all.projects[0].health);
    expect(page.board).toMatchObject({ goal, memory: first.memory });
    expect((await change(page.board.revision, { ...goal, achieved: true })).statusCode).toBe(200);
    const done = await read(api.codeProjects.get, { codeProjectId });
    expect(done.health.reason).not.toBe('overdue');
    expect(done.board.goal.achieved).toBe(true);
    expect((await change(done.board.revision, null)).statusCode).toBe(200);
    expect((await read(api.codeProjects.list, {})).projects[0].goal).toBeNull();
  });

  it('records the agent’s thread as Whombat’s and shows it as a job from Chat', async () => {
    const a = await turn();
    const res = await a.t3('t3_thread_launch', {
      projectId: 'mcp:project-1',
      title: 'Look into the slow page',
      message: 'Find out why the page is slow.',
      workKind: 'research',
    });
    await a.end();
    expect(res.status).not.toBe('blocked');
    launched = [...t3.threads.keys()].find((id) => t3.threads.get(id)?.title.includes('slow page')) ?? '';
    expect(launched).not.toBe('');
    expect(await threadRecordOf(db(), connectionId, launched)).toMatchObject({
      origin: 'whombat',
      workKind: 'research',
    });

    const page = await read(api.codeProjects.get, { codeProjectId });
    expect(page.work.chat.map((w: Json) => w.title).join(' ')).toContain('slow page');
    expect(page.work.chat.some((w: Json) => w.inProject)).toBe(false);
    expect(page.work.own.map((c: Json) => c.threadId)).not.toContain(launched);
  });

  it('shows a job started in the project chat as the project’s, not one from Chat', async () => {
    // The job was started in Dusty's chat: for this check that chat is the project's own.
    const chatOf = (chatConversationId: string | null) =>
      db().update(codeProjects).set({ chatConversationId }).where(eq(codeProjects.id, codeProjectId));
    await chatOf(IDS.dmDusty);
    const page = await read(api.codeProjects.get, { codeProjectId });
    const all = await read(api.codeProjects.list, {});
    await chatOf(null);
    const job = (page.work.chat as Json[]).find((w) => w.title.includes('slow page'));
    expect(job).toMatchObject({ kind: 'handoff', inProject: true });
    const peek = (all.projects[0].work as Json[]).find((p) => p.title.includes('slow page'));
    expect(peek).toMatchObject({ origin: 'dusty' });
  });

  it('shows the person’s own threads, another agent’s under its parent, and what they ask', async () => {
    ownThread('mcp:person-1', 'Tidy the footer');
    ownThread('mcp:helper-1', 'Review the footer', 'mcp:person-1');
    // T3 Code's request ids run to hundreds of characters.
    t3.ask('mcp:person-1', `req-${'r'.repeat(400)}`, 'Which colour should it be?', ['Blue', 'Green']);

    const visit = api.codeProjects.visit;
    const opened = await t.api.inject({
      method: visit.method,
      url: visit.base + buildPath(visit.path, { burrow: 'burrow-hq' }),
      headers: { cookie },
      payload: {},
    });
    expect(opened.statusCode).toBe(200);
    expect((await read(api.codeProjects.list, {})).projects[0].needsYou).toBeGreaterThan(0);
    const page = await read(api.codeProjects.get, { codeProjectId });
    const own = page.work.own as Json[];
    expect(own.map((c) => c.threadId)).toEqual(['mcp:person-1', 'mcp:helper-1']);
    expect(own[0]).toMatchObject({ origin: 'person', state: 'shown', status: 'waiting' });
    expect(own[1]).toMatchObject({ origin: 'other_agent', parentThreadId: 'mcp:person-1' });
    const ask = (page.needsYou.asks as Json[])[0] as Json;
    expect(ask).toMatchObject({ threadId: 'mcp:person-1', kind: 'question', origin: 'person' });
    expect(ask.id.length).toBeLessThanOrEqual(300);
    expect(ask.options.map((o: Json) => o.label)).toEqual(['Blue', 'Green']);
    expect((await threadRecordOf(db(), connectionId, 'mcp:helper-1'))?.origin).toBe('other_agent');

    const all = await read(api.codeProjects.list, {});
    expect(all.projects[0]).toMatchObject({ busy: true, health: { status: 'blocked', reason: 'decision' } });
    expect(all.projects[0].needsYou).toBeGreaterThanOrEqual(1);
    expect(all.projects[0].work.map((p: Json) => p.title)).toContain('Tidy the footer');

    // The person answers in T3 Code and the thread goes on: All projects no longer counts its question.
    const person = t3.threads.get('mcp:person-1');
    if (!person) throw new Error('person-1');
    Object.assign(person, { asks: [], items: person.items + 2 });
    const after = await read(api.codeProjects.list, {});
    expect(after.projects[0].needsYou).toBe(all.projects[0].needsYou - 1);
  });

  it('opens a settled thread again once T3 Code lists it at work', async () => {
    const thread = and(
      eq(codeProjectThreads.connectionId, connectionId),
      eq(codeProjectThreads.threadId, 'mcp:person-1'),
    );
    await db().update(codeProjectThreads).set({ settledAt: t.services.clock() }).where(thread);
    const page = await read(api.codeProjects.get, { codeProjectId });
    expect((await threadRecordOf(db(), connectionId, 'mcp:person-1'))?.settledAt).toBeNull();
    expect(page.work.own.map((c: Json) => c.threadId)).toContain('mcp:person-1');
    // One that had gone quiet and would settle no longer says so once it is at work again.
    const now = t.services.clock();
    await db()
      .update(codeProjectThreads)
      .set({
        quietReason: 'would_settle',
        quietSince: now,
        settleLookAt: new Date(now.getTime() + 3_600_000),
      })
      .where(thread);
    await read(api.codeProjects.get, { codeProjectId });
    expect(await threadRecordOf(db(), connectionId, 'mcp:person-1')).toMatchObject({
      quietReason: null,
      quietSince: null,
      settleLookAt: null,
    });
  });

  it('refuses the agent’s change to the person’s thread, and lets it change its own', async () => {
    const a = await turn();
    const theirs = await a.t3('t3_thread_send', { threadId: 'mcp:person-1', message: 'Use blue.' });
    const mine = await a.t3('t3_thread_send', { threadId: launched, message: 'Look at the images too.' });
    await a.end();
    expect(theirs).toMatchObject({ status: 'blocked' });
    expect(JSON.stringify(theirs)).toContain(GUARD_WORDS.own.slice(0, 40));
    expect(t3.calls.some((c) => c.name === 't3_thread_send' && c.args.threadId === 'mcp:person-1')).toBe(
      false,
    );
    expect(mine.status).not.toBe('blocked');
  });

  it('keeps a thread it knew before a launch whose answer names it', async () => {
    const connection = { id: connectionId, burrowId: t.burrowId, catalogId: 't3code' };
    const now = t.services.clock();
    const minute = 60_000;
    // T3 Code answering a reused request id with the person's earlier thread doesn't make that thread Whombat's.
    await recordLaunchOrigin(
      t.services,
      connection,
      { projectId: 'mcp:project-1' },
      { threadId: 'mcp:person-1' },
      { sentAt: new Date(now.getTime() + minute) },
    );
    expect(await threadRecordOf(db(), connectionId, 'mcp:person-1')).toMatchObject({ origin: 'person' });
    // One first listed while its launch was on the way is Whombat's.
    await recordThreadOrigin(db(), {
      burrowId: t.burrowId,
      connectionId,
      threadId: 'mcp:raced-1',
      origin: 'person',
      at: now,
    });
    await recordLaunchOrigin(
      t.services,
      connection,
      { projectId: 'mcp:project-1' },
      { threadId: 'mcp:raced-1' },
      { sentAt: new Date(now.getTime() - minute) },
    );
    expect(await threadRecordOf(db(), connectionId, 'mcp:raced-1')).toMatchObject({ origin: 'whombat' });
  });

  it('changes, runs or deletes only a scheduled task Whombat made, unless the person asks', async () => {
    const asked = await turn();
    const made = await asked.t3('schedule_task', { projectId: 'mcp:project-1', prompt: 'Check the build.' });
    expect(made.status).not.toBe('blocked');
    const [task] = await db()
      .select()
      .from(codeProjectTasks)
      .where(eq(codeProjectTasks.connectionId, connectionId));
    if (!task) throw new Error('no task recorded');
    // Changing it records nothing new.
    await asked.t3('schedule_task', { scheduledTaskId: 'scheduled-task:person', prompt: 'Check it twice.' });
    const theirsAsked = await asked.t3('run_scheduled_task_now', { taskId: 'scheduled-task:person' });
    await asked.end();
    expect(theirsAsked.status).not.toBe('blocked');
    expect(await db().select().from(codeProjectTasks)).toHaveLength(1);

    const woken = await turn('automation');
    const mine = await woken.t3('run_scheduled_task_now', { taskId: task.taskId });
    const theirs = await woken.t3('run_scheduled_task_now', { taskId: 'scheduled-task:person' });
    const rewrite = await woken.t3('schedule_task', {
      scheduledTaskId: 'scheduled-task:person',
      prompt: 'Hi.',
    });
    const bound = await woken.t3('schedule_task', {
      projectId: 'mcp:project-1',
      prompt: 'Post here.',
      bindToCurrentThread: true,
    });
    const unasked = await woken.t3('schedule_task', { projectId: 'mcp:project-1', prompt: 'Check nightly.' });
    await woken.end();
    expect(JSON.stringify(mine)).not.toContain(GUARD_WORDS.task.slice(0, 40));
    expect(theirs).toMatchObject({ status: 'blocked' });
    expect(JSON.stringify(theirs)).toContain(GUARD_WORDS.task.slice(0, 40));
    expect(rewrite).toMatchObject({ status: 'blocked' });
    expect(JSON.stringify(bound)).toContain(GUARD_WORDS.bindsThread.slice(0, 40));
    // A new task only when the person asks: its runs start threads when nobody watches.
    expect(JSON.stringify(unasked)).toContain(GUARD_WORDS.newTask.slice(0, 40));
    expect(await db().select().from(codeProjectTasks)).toHaveLength(1);
    const sent = t3.calls.filter((c) => c.name === 'run_scheduled_task_now');
    expect(sent.filter((c) => c.args.taskId === 'scheduled-task:person')).toHaveLength(1);
  });

  it('shows a plan that waits for the person under Needs you', async () => {
    const thread = ownThread('mcp:person-plan', 'Plan the header');
    Object.assign(thread, { status: 'completed', interactionMode: 'plan' });
    t3.step('mcp:person-plan', { type: 'proposed_plan', text: 'Plan: move the logo left.' });
    const page = await read(api.codeProjects.get, { codeProjectId });
    expect(page.needsYou.asks).toContainEqual(
      expect.objectContaining({ threadId: 'mcp:person-plan', kind: 'plan' }),
    );
    expect(page.work.own).toContainEqual(
      expect.objectContaining({ threadId: 'mcp:person-plan', status: 'waiting' }),
    );
    // All projects lists only what is at work, and still counts it from what its page showed.
    const all = await read(api.codeProjects.list, {});
    expect(all.projects[0].work).toContainEqual(
      expect.objectContaining({ title: 'Plan the header', needsYou: true }),
    );
  });

  it('starts a thread in a worktree there is, or on a branch, only when it is Whombat’s', async () => {
    const theirs = ownThread('mcp:person-tree', 'Their branch');
    theirs.worktreePath = '/srv/demo/.t3/worktrees/their-work';
    theirs.branch = 'their/work';
    const a = await turn();
    const own = await a.t3('t3_thread_launch', {
      projectId: 'mcp:project-1',
      title: 'Try the new layout',
      message: 'Try it.',
      workKind: 'research',
      workspaceStrategy: { type: 'worktree', baseRef: 'main', branch: 'whombat/layout' },
    });
    expect(own.status).toBe('ok');
    const started = [...t3.threads.values()].find((th) => th.title.includes('new layout'));
    expect(started?.worktreePath).toBeTruthy();
    const bind = (worktreePath: string) =>
      a.t3('t3_thread_launch', {
        projectId: 'mcp:project-1',
        title: `Go on in ${worktreePath}`,
        message: 'Go on.',
        workKind: 'research',
        workspaceStrategy: { type: 'existing_worktree', worktreePath },
      });
    const mine = await bind(started?.worktreePath ?? '');
    const refused = await bind('/srv/demo/.t3/worktrees/their-work');
    // A new thread on the person's branch would add to their work; starting from it is fine.
    const onBranch = (branch: string, more: Record<string, unknown> = {}) =>
      a.t3('t3_thread_launch', {
        projectId: 'mcp:project-1',
        title: `Work on ${branch}`,
        message: 'Go on.',
        workKind: 'research',
        workspaceStrategy: { type: 'worktree', branch, ...more },
      });
    const theirBranch = await onBranch('their/work');
    const fromTheirs = await onBranch('whombat/their-work', { baseRef: 'their/work' });
    // The person's own threads work in the project's folder: no thread of Whombat's starts there.
    const inFolder = await a.t3('t3_thread_launch', {
      projectId: 'mcp:project-1',
      title: 'Look at the footer',
      message: 'Look.',
      workKind: 'research',
    });
    await a.end();
    expect(mine.status).toBe('ok');
    expect(refused).toMatchObject({ status: 'blocked' });
    expect(JSON.stringify(refused)).toContain(GUARD_WORDS.worktree.slice(0, 40));
    expect(theirBranch).toMatchObject({ status: 'blocked' });
    expect(JSON.stringify(theirBranch)).toContain(GUARD_WORDS.branch.slice(0, 40));
    expect(fromTheirs.status).toBe('ok');
    expect(inFolder).toMatchObject({ status: 'blocked' });
    expect(JSON.stringify(inFolder)).toContain(GUARD_WORDS.root.slice(0, 40));
  });

  it('lets a pull request through by its branch alone, never by a link to it', async () => {
    const [row] = await db().select().from(catalogConnections).where(eq(catalogConnections.id, connectionId));
    const entry = catalogEntry('t3code');
    if (!row || !entry) throw new Error('t3code');
    const refusal = (tool: string, args: Record<string, unknown>) =>
      t3CallRefusal(t.services, row, entry, tool, args, false, {
        dispatch: { trigger: 'automation', askedById: null, capped: false },
        reportTurn: false,
      });
    // The seeded pull request #482 of whombat/billing, opened from feat/invoice-pdf.
    const merge = { repository: 'whombat/billing', number: 482, expectedHeadSha: 'e9f114' };
    const watch = (progress: Record<string, unknown>, prs: string[]) =>
      db()
        .insert(t3Watches)
        .values({
          burrowId: t.burrowId,
          connectionId,
          threadId: launched,
          title: 'Look into the slow page',
          conversationId: IDS.dmDusty,
          agentId: IDS.dusty,
          armedAt: t.services.clock(),
          repo: 'whombat/billing',
          progress,
          prs,
        })
        .onConflictDoUpdate({
          target: [t3Watches.connectionId, t3Watches.threadId],
          set: { repo: 'whombat/billing', progress, prs },
        });
    // Whombat's thread links and watches the person's pull request on a branch of its own: that makes it no one's.
    await watch({ branch: 'look/slow-page', pullRequest: { repo: 'whombat/billing', number: 482 } }, [
      'https://github.com/whombat/billing/pull/482',
    ]);
    expect(await refusal('pull_request_merge', merge)).toBe(GUARD_WORDS.pullRequest);
    expect(await refusal('watch_pull_request', { threadId: launched, ...merge })).toBe(
      GUARD_WORDS.pullRequest,
    );
    // On the pull request's branch, in a worktree of its own, the pull request is Whombat's.
    const thread = t3.threads.get(launched);
    if (!thread) throw new Error('launched');
    Object.assign(thread, {
      worktreePath: '/srv/demo/.t3/worktrees/feat-invoice-pdf',
      branch: 'feat/invoice-pdf',
    });
    await watch({ branch: 'feat/invoice-pdf' }, []);
    expect(await refusal('pull_request_merge', merge)).toBeNull();
    // In the project's own checkout that branch may be the person's.
    thread.worktreePath = null;
    expect(await refusal('pull_request_merge', merge)).toBe(GUARD_WORDS.pullRequest);
    // A new thread on the branch of an open pull request that leads to no thread of Whombat's stays off it.
    const launch = (branch: string) =>
      refusal('t3_thread_launch', {
        projectId: 'mcp:project-1',
        title: 'Go on',
        message: 'Go on.',
        workspaceStrategy: { type: 'worktree', branch },
      });
    thread.branch = 'look/slow-page';
    await watch({ branch: 'look/slow-page' }, []);
    // The pull request is in whombat/billing: the project is, for this check.
    const inRepo = (repo: string) =>
      db().update(codeProjects).set({ repo }).where(eq(codeProjects.id, codeProjectId));
    await inRepo('whombat/billing');
    const onTheirs = await launch('feat/invoice-pdf');
    const onNew = await launch('look/faster-page');
    await inRepo('acme/site');
    expect(onTheirs).toBe(GUARD_WORDS.branch);
    expect(onNew).toBeNull();
  });

  it('lists the threads settled today as one row of Done today', async () => {
    for (const threadId of ['mcp:old-1', 'mcp:old-2'])
      await recordSettle(db(), {
        burrowId: t.burrowId,
        connectionId,
        threadId,
        codeProjectId,
        title: `Old ${threadId}`,
        origin: 'person',
        why: 'person',
        source: 'person',
        mode: 'settled',
        at: t.services.clock(),
      });
    const page = await read(api.codeProjects.get, { codeProjectId });
    const settled = (page.done as Json[]).filter((d) => d.kind === 'settled');
    expect(settled).toHaveLength(1);
    expect(settled[0]?.title).toContain('2');
  });

  it('leaves a thread the agent only sent to the person’s when it fills in old records', async () => {
    await db().insert(t3Watches).values({
      burrowId: t.burrowId,
      connectionId,
      threadId: 'mcp:sent-1',
      title: 'Their old thread',
      conversationId: IDS.dmDusty,
      agentId: IDS.dusty,
      armedAt: t.services.clock(),
    });
    await backfillThreadOrigins(t.services);
    expect(await threadRecordOf(db(), connectionId, 'mcp:sent-1')).toBeNull();
  });

  it('answers on the root socket as the owner', async () => {
    const all = await rootAnswer(t.services, 'GET', '/code-projects', {});
    expect(all.status).toBe(200);
    expect((all.body as Json).projects).toHaveLength(1);
    const one = await rootAnswer(t.services, 'GET', `/code-projects/${codeProjectId}`, {});
    expect(one.status).toBe(200);
    expect((one.body as Json).project.id).toBe(codeProjectId);
    expect((await rootAnswer(t.services, 'GET', '/code-projects/nope', {})).status).toBe(400);
  });

  it('reads a handed thread older than the lists’ newest on its own, with the plan it waits on', async () => {
    const old = ownThread('mcp:old-handed', 'Plan the old footer');
    Object.assign(old, {
      status: 'completed',
      interactionMode: 'plan',
      createdAt: '2020-01-01T00:00:00.000Z',
    });
    t3.step('mcp:old-handed', { type: 'proposed_plan', text: 'Plan: tidy the old footer.' });
    for (let i = 0; i < 21; i++)
      Object.assign(ownThread(`mcp:newer-${i}`, `Newer ${i}`), { status: 'completed' });
    const now = t.services.clock();
    await db().insert(codeProjectThreads).values({
      connectionId,
      threadId: 'mcp:old-handed',
      burrowId: t.burrowId,
      codeProjectId,
      t3ProjectId: 'mcp:project-1',
      origin: 'person',
      state: 'handed',
      handedAt: now,
      handedHow: 'person',
      title: 'Plan the old footer',
      firstSeenAt: now,
      updatedAt: now,
    });
    const page = await read(api.codeProjects.get, { codeProjectId });
    expect(page.needsYou.asks).toContainEqual(
      expect.objectContaining({ threadId: 'mcp:old-handed', kind: 'plan', state: 'handed' }),
    );
    expect(page.work.handed).toContainEqual(
      expect.objectContaining({ threadId: 'mcp:old-handed', status: 'waiting' }),
    );

    // The person settles it in T3 Code: it leaves the page, and its record says so.
    old.settled = true;
    const after = await read(api.codeProjects.get, { codeProjectId });
    expect(after.work.handed.map((c: Json) => c.threadId)).not.toContain('mcp:old-handed');
    expect(after.needsYou.asks.map((a: Json) => a.threadId)).not.toContain('mcp:old-handed');
    expect((await threadRecordOf(db(), connectionId, 'mcp:old-handed'))?.settledAt).not.toBeNull();
  });
});
