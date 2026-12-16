/**
 * The guard on the agent's T3 Code calls against a real Postgres and a stand-in T3 Code: the agent can't change the
 * person's thread or start one in their worktree, on their branch or in the project's own folder; a thread it knew
 * before a launch stays whose it was; it runs or changes only a scheduled task Whombat made unless the person asks; a
 * pull request is Whombat's by its branch, never by a link; filling in old records leaves a thread the agent only sent
 * to the person's. Postgres because the thread records and the hand-overs are rows the guard reads back; the stand-in
 * because T3 Code's lists and threads are read live.
 */
import { api, buildPath, catalogEntry } from '@whombat/core';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startT3Code, type T3CodeStub } from '../connections/testing/t3code-stub';
import {
  catalogConnections,
  codeProjectTasks,
  dispatches,
  t3Watches,
  vaultNetworks,
} from '../db/schema/index';
import { IDS } from '../seed/test-world';
import { setConnectionKeys } from '../test/connections';
import { useTestServer } from '../test/harness';
import { mcpClient } from '../test/mcp';
import { accountOf, agentTokenFor, sessionFor } from '../test/tokens';
import { forgetConnectionReads } from '../things/kinds/read';
import { useVaultNetForTests } from '../vault/net';
import { GUARD_WORDS, t3CallRefusal } from './guard';
import { PULL_FIRST_MARK } from './launch-rules';
import { recordLaunchOrigin } from './origins';
import { backfillThreadOrigins } from './origins-backfill';
import { knownProjects } from './project-repo';
import { recordThreadOrigin, threadRecordOf } from './store';

const t = useTestServer({ seed: true, listen: true });

const HOSTS: Record<string, string> = { 't3.places.test': '192.168.96.10' };
const ROOT = 'msg_dm-mara-1402';

// biome-ignore lint/suspicious/noExplicitAny: untyped JSON answers in a test
type Json = Record<string, any>;

let t3: T3CodeStub;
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

/** A thread the person started in T3 Code, at work, recorded as theirs. */
async function ownThread(id: string, title: string) {
  const thread = t3.addThread(id, title, 'gpt-5.5');
  Object.assign(thread, { status: 'running', items: 3, runs: ['run-1'] });
  await recordThreadOrigin(db(), {
    burrowId: t.burrowId,
    connectionId,
    threadId: id,
    origin: 'person',
    t3ProjectId: 'mcp:project-1',
    title,
    at: t.services.clock(),
  });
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
    {
      id: 'mcp:project-billing',
      title: 'Billing',
      workspaceRoot: '/srv/billing',
      repositoryIdentity: { displayName: 'whombat/billing' },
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
      id: 'vnw_t3_guard_test',
      cidr: '192.168.96.0/24',
      ports: [t3.port],
      note: 'T3 Code stand-in',
      addedAt: t.services.clock(),
    });
  const { cookie } = await sessionFor(t.services, IDS.mara);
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
});

afterAll(async () => {
  await t3?.close();
});

describe('the guard on the agent’s T3 Code calls', () => {
  let launched = '';

  it('records the agent’s thread as Whombat’s, started with the standing rules', async () => {
    const a = await turn();
    const res = await a.t3('t3_thread_launch', {
      projectId: 'mcp:project-1',
      title: 'Look into the slow page',
      message: 'Find out why the page is slow.',
      workKind: 'research',
      workspaceStrategy: { type: 'worktree' },
    });
    await a.end();
    expect(res.status).toBe('ok');
    launched = [...t3.threads.keys()].find((id) => t3.threads.get(id)?.title.includes('slow page')) ?? '';
    expect(launched).not.toBe('');
    expect(await threadRecordOf(db(), connectionId, launched)).toMatchObject({ origin: 'whombat' });
    // Full access, from origin, pulling the latest code first, and none of Whombat's own arguments.
    const call = t3.calls.filter((c) => c.name === 't3_thread_launch').at(-1);
    expect(call?.args).toMatchObject({
      runtimeMode: 'full-access',
      workspaceStrategy: { type: 'worktree', startFromOrigin: true },
    });
    expect(String(call?.args.message)).toContain(PULL_FIRST_MARK);
    expect(call?.args).not.toHaveProperty('workKind');
  });

  it('refuses the agent’s change to the person’s thread, and lets it change its own', async () => {
    await ownThread('mcp:person-1', 'Tidy the footer');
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

  it('starts a thread in a worktree there is, or on a branch, only when it is Whombat’s', async () => {
    const theirs = await ownThread('mcp:person-tree', 'Their branch');
    theirs.worktreePath = '/srv/demo/.t3/worktrees/their-work';
    theirs.branch = 'their/work';
    const a = await turn();
    const own = await a.t3('t3_thread_launch', {
      projectId: 'mcp:project-1',
      title: 'Try the new layout',
      message: 'Try it.',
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
        workspaceStrategy: { type: 'worktree', branch, ...more },
      });
    const theirBranch = await onBranch('their/work');
    const fromTheirs = await onBranch('whombat/their-work', { baseRef: 'their/work' });
    // The person's own threads work in the project's folder: no thread of Whombat's starts there.
    const inFolder = await a.t3('t3_thread_launch', {
      projectId: 'mcp:project-1',
      title: 'Look at the footer',
      message: 'Look.',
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
    // A new thread on the branch of an open pull request that leads to no thread of Whombat's stays off it: the
    // pull request is in whombat/billing, the repository of the project the launch names.
    const launch = (branch: string) =>
      refusal('t3_thread_launch', {
        projectId: 'mcp:project-billing',
        title: 'Go on',
        message: 'Go on.',
        workspaceStrategy: { type: 'worktree', branch },
      });
    thread.branch = 'look/slow-page';
    await watch({ branch: 'look/slow-page' }, []);
    // T3 Code lists a project's branches through a thread of Whombat's there.
    const billing = t3.addThread('mcp:billing-look', 'Look at billing', 'gpt-5.5');
    billing.projectId = 'mcp:project-billing';
    await recordThreadOrigin(db(), {
      burrowId: t.burrowId,
      connectionId,
      threadId: 'mcp:billing-look',
      origin: 'whombat',
      t3ProjectId: 'mcp:project-billing',
      at: t.services.clock(),
    });
    expect(await launch('feat/invoice-pdf')).toBe(GUARD_WORDS.branch);
    expect(await launch('look/faster-page')).toBeNull();
  });

  it('reads a number alone in the repository T3 Code lists for the thread’s project now', async () => {
    const [row] = await db().select().from(catalogConnections).where(eq(catalogConnections.id, connectionId));
    const entry = catalogEntry('t3code');
    const thread = t3.threads.get(launched);
    const project = t3.knobs.projects.find((p) => p.id === 'mcp:project-1');
    if (!row || !entry || !thread || !project) throw new Error('t3code');
    const refusal = () =>
      t3CallRefusal(
        t.services,
        row,
        entry,
        'pull_request_merge',
        { threadId: launched, number: 482, expectedHeadSha: 'e9f114' },
        false,
        { dispatch: { trigger: 'automation', askedById: null, capped: false }, reportTurn: false },
      );
    // Whombat's thread works on #482's branch in a worktree of its own.
    Object.assign(thread, {
      worktreePath: '/srv/demo/.t3/worktrees/feat-invoice-pdf',
      branch: 'feat/invoice-pdf',
    });
    await db()
      .update(t3Watches)
      .set({ progress: { branch: 'feat/invoice-pdf' }, prs: [] })
      .where(eq(t3Watches.threadId, launched));
    const identity = project.repositoryIdentity;
    project.repositoryIdentity = { displayName: 'whombat/billing' };
    expect(await refusal()).toBeNull();
    // The minute's kept list still says whombat/billing; T3 Code now says the project is another repository.
    forgetConnectionReads(t.services, connectionId);
    await knownProjects(t.services, row);
    project.repositoryIdentity = identity;
    expect(await refusal()).toBe(GUARD_WORDS.pullRequest);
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
});
