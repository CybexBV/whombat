/**
 * Settling T3 Code threads through one function (docs/decisions/projects-place.md), against a real Postgres, a stand-in
 * T3 Code and the in-memory GitHub: the watcher's quiet thread, a project's ended thread, a release's thread, the
 * agent's settle and the person's Settle quiet threads each settle through the live check and leave a record; the agent
 * settles a thread of the person's only in a turn their own message started; a T3 Code that can't say refuses; and the
 * person's own threads whose work is proven merged are only listed while Dusty only lists them, and settled once it
 * doesn't. Postgres because the records, the watches and the agent's calls are rows and commits.
 */
import { api, buildPath, CodeSettleLine, dayWindowOf, newId } from '@whombat/core';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { decideApproval } from '../commands/approvals';
import { startT3Code, type T3CodeStub, type T3StubThread } from '../connections/testing/t3code-stub';
import type { CatalogConnectionRow } from '../connections/types';
import {
  approvals,
  catalogConnections,
  codeProjectSettles,
  codeProjects,
  codeProjectThreads,
  dispatches,
  projectLaunches,
  projects,
  t3Watches,
  vaultNetworks,
} from '../db/schema/index';
import { settleEndedThreads } from '../projects/settle';
import { IDS } from '../seed/test-world';
import { SETTLE_WAIT_WORDS, settleRefusal } from '../t3code/settle';
import { settleQuietThreads } from '../t3code/settle-quiet';
import { setConnectionKeys } from '../test/connections';
import { useTestServer } from '../test/harness';
import { mcpClient } from '../test/mcp';
import { accountOf, agentTokenFor, sessionFor } from '../test/tokens';
import { buttonRefusal } from '../things/kinds/buttons';
import { settleReleaseThread } from '../trackers/release';
import { useVaultNetForTests } from '../vault/net';
import { LOOK_ONLY, NOT_YOURS_TO_SETTLE, settleThread } from './settle';
import { settleForPerson, settleLineOf } from './settle-line';
import { sweepOwnThreads, useOwnThreadsListOnlyForTests } from './settle-sweep';
import { recordThreadOrigin } from './store';

const t = useTestServer({ seed: true, listen: true, env: { WHOMBAT_GITHUB: 'fake' } });

const HOSTS: Record<string, string> = { 't3.code-settle.test': '192.168.88.10' };
const REPO = 'acme/settle';
const T3_PROJECT = 'mcp:project-1';
const HOUR = 3_600_000;

// biome-ignore lint/suspicious/noExplicitAny: untyped JSON answers in a test
type Json = Record<string, any>;

let t3: T3CodeStub;
let mara = '';
let connection: CatalogConnectionRow;
let codeProjectId = '';
const db = () => t.services.db;
const ago = (ms: number) => new Date(Date.now() - ms);

/** A thread in T3 Code whose run ended `endedAgo` ago, on `branch`, with these items after its first message. */
function thread(
  id: string,
  opts: {
    endedAgo?: number;
    branch?: string | null;
    status?: string;
    steps?: Record<string, unknown>[];
  } = {},
): T3StubThread {
  const t = t3.addThread(id, `Thread ${id}`, 'gpt-5.5');
  const steps = (opts.steps ?? []).map((s, i) => ({ itemId: `${id}-${i}`, position: i + 1, ...s }));
  Object.assign(t, {
    status: opts.status ?? 'completed',
    runs: [`run:${id}:1`],
    startedAt: ago((opts.endedAgo ?? 3 * HOUR) + HOUR).toISOString(),
    completedAt: ago(opts.endedAgo ?? 3 * HOUR).toISOString(),
    branch: opts.branch ?? null,
    steps,
    items: steps.length + 1,
  });
  return t;
}

/** Who started a thread, as the Projects place records it; `look: false` keeps Dusty's look at it away. */
async function recordOf(threadId: string, origin: 'whombat' | 'person', look = false) {
  await recordThreadOrigin(db(), {
    burrowId: t.burrowId,
    connectionId: connection.id,
    threadId,
    origin,
    t3ProjectId: T3_PROJECT,
    codeProjectId,
    title: `Thread ${threadId}`,
    at: new Date(),
  });
  if (!look)
    await db()
      .update(codeProjectThreads)
      .set({ settleLookAt: new Date(Date.now() + 30 * 24 * HOUR) })
      .where(eq(codeProjectThreads.threadId, threadId));
}

const settlesOf = (threadId: string) =>
  db().select().from(codeProjectSettles).where(eq(codeProjectSettles.threadId, threadId));
const organized = (threadId: string) =>
  t3.calls.some(
    (c) => c.name === 't3_thread_organize' && c.args.threadId === threadId && c.args.action === 'settle',
  );

/** One of Dusty's turns for Mara, started as `trigger` says; a T3 Code call through the connection. */
async function agentSettles(threadId: string, trigger: 't3_thread' | 'mention'): Promise<Json> {
  const d = await agentTokenFor(t.services, t.burrowId, IDS.dusty, IDS.dmDusty, {
    onBehalfOfAccountId: mara,
    trigger,
  });
  const mcp = await mcpClient(t.baseUrl, d.token);
  try {
    const res = await mcp.client.callTool({
      name: 'connection_call',
      arguments: {
        connection: connection.handle,
        tool: 't3_thread_organize',
        arguments: { threadId, action: 'settle' },
      },
    });
    return (res.structuredContent ?? {}) as Json;
  } finally {
    await mcp.close();
    await db().update(dispatches).set({ state: 'done' }).where(eq(dispatches.id, d.dispatchId));
  }
}

beforeAll(async () => {
  t3 = await startT3Code();
  t3.knobs.projects = [
    {
      id: T3_PROJECT,
      title: 'Settle site',
      workspaceRoot: '/srv/settle',
      repositoryIdentity: { displayName: REPO },
    },
  ];
  useVaultNetForTests(t.services, {
    resolve: async (host) => {
      const address = HOSTS[host];
      if (!address) throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND' });
      return [{ address, family: 4 }];
    },
    dialAddress: (address) => (address.startsWith('192.168.88.') ? '127.0.0.1' : address),
    deadlineMs: 5000,
  });
  await db()
    .insert(vaultNetworks)
    .values({
      id: 'vnw_code_settle_test',
      cidr: '192.168.88.0/24',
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
      fields: { url: `http://t3.code-settle.test:${t3.port}` },
      login: { password: t3.pairingCode() },
      access: 'manage',
    },
  });
  expect(res.statusCode, res.body).toBe(201);
  const [row] = await db()
    .select()
    .from(catalogConnections)
    .where(eq(catalogConnections.catalogId, 't3code'));
  if (!row) throw new Error('no connection');
  connection = row;
  codeProjectId = newId('codeProject');
  const now = new Date();
  await db().insert(codeProjects).values({
    id: codeProjectId,
    burrowId: t.burrowId,
    connectionId: connection.id,
    t3ProjectId: T3_PROJECT,
    name: 'Settle site',
    repo: REPO,
    lastSeenAt: now,
    createdAt: now,
    updatedAt: now,
  });
  const github = t.services.github.fake;
  if (!github) throw new Error('no FakeGitHub');
  await github.addRepo({ fullName: REPO, defaultBranch: 'main' });
  await github.simulateCommitOn({ repo: REPO, branch: 'main', message: 'Start', files: ['README.md'] });
});

afterAll(async () => {
  useOwnThreadsListOnlyForTests(t.services, null);
  await t3?.close();
});

describe('every settle goes through one function and is recorded', () => {
  it('the watcher’s quiet thread of a step', async () => {
    thread('mcp:thread-watched');
    await recordOf('mcp:thread-watched', 'whombat');
    const from = ago(3 * HOUR).toISOString();
    await db()
      .insert(t3Watches)
      .values({
        burrowId: t.burrowId,
        connectionId: connection.id,
        threadId: 'mcp:thread-watched',
        title: 'A step’s thread',
        conversationId: IDS.dmDusty,
        agentId: IDS.dusty,
        state: 'idle',
        wakes: false,
        armedAt: ago(4 * HOUR),
        progress: { settle: { from, at: from } },
      });
    await settleQuietThreads(t.services, { quietMs: HOUR, lookMs: 0 });
    expect(organized('mcp:thread-watched')).toBe(true);
    expect(await settlesOf('mcp:thread-watched')).toEqual([
      expect.objectContaining({
        source: 'watcher',
        why: 'finished',
        mode: 'settled',
        origin: 'whombat',
        codeProjectId,
      }),
    ]);
  });

  it('a project’s ended thread', async () => {
    thread('mcp:thread-project');
    const projectId = newId('project');
    const now = new Date();
    await db().insert(projects).values({
      id: projectId,
      burrowId: t.burrowId,
      title: 'A project',
      conversationId: IDS.dmDusty,
      agentId: IDS.dusty,
      personId: IDS.mara,
      state: 'running',
      createdAt: now,
      updatedAt: now,
    });
    await db()
      .insert(projectLaunches)
      .values({
        requestId: 'req_settle_project',
        burrowId: t.burrowId,
        projectId,
        milestoneId: 'mst_1',
        stage: 'backend',
        attempt: 1,
        kind: 'lead',
        connectionId: connection.id,
        credentialVersion: 1,
        state: 'ended',
        call: {},
        threadId: 'mcp:thread-project',
        sentAt: ago(HOUR),
        endedAt: ago(5 * 60_000),
      });
    await settleEndedThreads(t.services, new Set([t.burrowId]));
    const [launch] = await db()
      .select()
      .from(projectLaunches)
      .where(eq(projectLaunches.requestId, 'req_settle_project'));
    expect(launch?.settledAt).not.toBeNull();
    expect(await settlesOf('mcp:thread-project')).toEqual([
      expect.objectContaining({ source: 'project', why: 'finished', origin: 'whombat' }),
    ]);
  });

  it('a release’s thread that is over', async () => {
    thread('mcp:thread-release');
    const done = await settleReleaseThread(
      t.services,
      { t3ConnectionId: connection.id, threadId: 'mcp:thread-release', from: ago(3 * HOUR).toISOString() },
      new Date(),
    );
    expect(done).toEqual({ done: true });
    expect(await settlesOf('mcp:thread-release')).toEqual([
      expect.objectContaining({ source: 'release', why: 'finished' }),
    ]);
  });

  it('the agent’s settle, and a thread of the person’s only in a turn their own message started', async () => {
    thread('mcp:thread-agents');
    await recordOf('mcp:thread-agents', 'whombat');
    expect(await agentSettles('mcp:thread-agents', 't3_thread')).toMatchObject({
      status: 'ok',
      isError: false,
    });
    expect(await settlesOf('mcp:thread-agents')).toEqual([
      expect.objectContaining({ source: 'agent', why: 'agent', origin: 'whombat' }),
    ]);

    thread('mcp:thread-persons');
    await recordOf('mcp:thread-persons', 'person');
    expect(await agentSettles('mcp:thread-persons', 't3_thread')).toMatchObject({
      status: 'blocked',
      message: NOT_YOURS_TO_SETTLE,
    });
    expect(organized('mcp:thread-persons')).toBe(false);
    expect(await agentSettles('mcp:thread-persons', 'mention')).toMatchObject({
      status: 'ok',
      isError: false,
    });
    expect(await settlesOf('mcp:thread-persons')).toEqual([
      expect.objectContaining({ source: 'agent', origin: 'person' }),
    ]);
  });

  it('an agent’s settle the person said yes to later', async () => {
    thread('mcp:thread-asked');
    await recordOf('mcp:thread-asked', 'whombat');
    await setConnectionKeys(t.services, IDS.dusty, { read: 'can', write: 'ask' });
    try {
      const asked = await agentSettles('mcp:thread-asked', 'mention');
      expect(asked).toMatchObject({ status: 'pending_approval' });
      expect(organized('mcp:thread-asked')).toBe(false);
      const decided = await t.services.pipeline.commit(
        decideApproval,
        { number: asked.approvalNumber, decision: 'approve' },
        { burrowId: t.burrowId, actorId: IDS.mara },
      );
      expect(decided.status).toBe('ok');
      await expect
        .poll(async () => (await settlesOf('mcp:thread-asked')).length, { timeout: 10_000 })
        .toBe(1);
    } finally {
      await setConnectionKeys(t.services, IDS.dusty, { read: 'can', write: 'can' });
    }
    expect(organized('mcp:thread-asked')).toBe(true);
    expect(await settlesOf('mcp:thread-asked')).toEqual([
      expect.objectContaining({ source: 'agent', why: 'agent', origin: 'whombat' }),
    ]);
  });

  it('checks a settle the person says yes to later again, and leaves a thread at work by then', async () => {
    thread('mcp:thread-asked-busy');
    await recordOf('mcp:thread-asked-busy', 'whombat');
    await setConnectionKeys(t.services, IDS.dusty, { read: 'can', write: 'ask' });
    try {
      const asked = await agentSettles('mcp:thread-asked-busy', 'mention');
      expect(asked).toMatchObject({ status: 'pending_approval' });
      // While the card waits, the person writes to the thread in T3 Code and it works again.
      t3.message('mcp:thread-asked-busy', 'One more thing.');
      await t.services.pipeline.commit(
        decideApproval,
        { number: asked.approvalNumber, decision: 'approve' },
        { burrowId: t.burrowId, actorId: IDS.mara },
      );
      const execution = async () =>
        (await db().select().from(approvals).where(eq(approvals.id, asked.approvalId)))[0]?.execution;
      await expect.poll(async () => (await execution())?.state, { timeout: 10_000 }).toBe('failed');
      expect((await execution())?.error).toContain(SETTLE_WAIT_WORDS.at_work);
    } finally {
      await setConnectionKeys(t.services, IDS.dusty, { read: 'can', write: 'can' });
    }
    expect(organized('mcp:thread-asked-busy')).toBe(false);
    expect(await settlesOf('mcp:thread-asked-busy')).toEqual([]);
  });

  it('settles nothing through a connection set to Look only', async () => {
    thread('mcp:thread-look-only');
    await recordOf('mcp:thread-look-only', 'person');
    const lookOnly = { ...connection, access: 'read' as const };
    const row = eq(codeProjectThreads.threadId, 'mcp:thread-look-only');
    const access = (to: typeof connection.access) =>
      db().update(catalogConnections).set({ access: to }).where(eq(catalogConnections.id, connection.id));
    await access('read');
    try {
      expect(
        await settleForPerson(
          t.services,
          { burrowId: t.burrowId, personId: IDS.mara },
          { threads: [{ threadId: 'mcp:thread-look-only', codeProjectId }] },
        ),
      ).toEqual({
        settled: [],
        refused: [{ threadId: 'mcp:thread-look-only', why: buttonRefusal({ row: lookOnly }) }],
      });
      expect(
        await settleThread(t.services, {
          connection: lookOnly,
          threadId: 'mcp:thread-look-only',
          source: 'watcher',
          why: 'finished',
        }),
      ).toEqual({ kind: 'declined', code: LOOK_ONLY });
      // Due for Dusty's look, which passes it by.
      await db().update(codeProjectThreads).set({ settleLookAt: null }).where(row);
      await sweepOwnThreads(t.services);
      expect((await db().select().from(codeProjectThreads).where(row))[0]?.settleLookAt).toBeNull();
    } finally {
      await access(connection.access);
      await db()
        .update(codeProjectThreads)
        .set({ settleLookAt: new Date(Date.now() + 30 * 24 * HOUR) })
        .where(row);
    }
    expect(organized('mcp:thread-look-only')).toBe(false);
    expect(await settlesOf('mcp:thread-look-only')).toEqual([]);
  });

  it('the person’s Settle quiet threads, leaving one still at work with why', async () => {
    thread('mcp:thread-picked');
    await recordOf('mcp:thread-picked', 'person');
    thread('mcp:thread-busy', { status: 'running' });
    await recordOf('mcp:thread-busy', 'person');
    const res = await settleForPerson(
      t.services,
      { burrowId: t.burrowId, personId: IDS.mara },
      {
        threads: [
          { threadId: 'mcp:thread-picked', codeProjectId },
          { threadId: 'mcp:thread-busy', codeProjectId },
          { threadId: 'mcp:thread-nobody-knows', codeProjectId: null },
        ],
      },
    );
    expect(res.settled).toEqual(['mcp:thread-picked']);
    expect(res.refused.map((r) => r.threadId).sort()).toEqual(['mcp:thread-busy', 'mcp:thread-nobody-knows']);
    expect(res.refused.every((r) => r.why.length > 0)).toBe(true);
    expect(organized('mcp:thread-busy')).toBe(false);
    expect(await settlesOf('mcp:thread-picked')).toEqual([
      expect.objectContaining({ source: 'person', why: 'person', origin: 'person' }),
    ]);
  });

  it('refuses when T3 Code can’t say what the thread is doing, and says when it is gone', async () => {
    // The stand-in answers a thread it doesn't know with something that isn't a thread.
    expect(
      await settleRefusal(t.services, connection, { action: 'settle', threadId: 'unknown-thread' }),
    ).toBe(SETTLE_WAIT_WORDS.unreadable);
    expect(
      await settleRefusal(t.services, connection, { action: 'settle', threadId: 'mcp:thread-none' }),
    ).toBe(SETTLE_WAIT_WORDS.gone);
    // A T3 Code Whombat can't reach.
    const unreachable = {
      ...connection,
      id: 'cco_settle_unreachable',
      baseUrl: 'http://t3.code-settle.test:1',
    };
    expect(
      await settleRefusal(t.services, unreachable, { action: 'settle', threadId: 'mcp:thread-agents' }),
    ).toBe(SETTLE_WAIT_WORDS.unreadable);
  });
});

describe('the settle line', () => {
  it('counts only Dusty’s settles today and says what Dusty did, the newest first', async () => {
    const now = new Date();
    const at = now.toISOString();
    const row = (threadId: string) =>
      and(eq(codeProjectThreads.connectionId, connection.id), eq(codeProjectThreads.threadId, threadId));
    // Dusty took one of Mara's threads over by the switch and sent it on; she wrote in it herself too.
    await db()
      .update(codeProjectThreads)
      .set({
        state: 'handed',
        handedAt: now,
        handedHow: 'switch',
        sends: [
          { at, intent: 'go_on', by: 'dusty' },
          { at, intent: 'person_words', by: 'person' },
        ],
        updatedAt: now,
      })
      .where(row('mcp:thread-busy'));
    await db()
      .update(codeProjectThreads)
      .set({ takenBackAt: now, updatedAt: now })
      .where(row('mcp:thread-persons'));

    const line = CodeSettleLine.parse(
      await settleLineOf(t.services, t.burrowId, codeProjectId, dayWindowOf(now, 'UTC')),
    );
    const did = line.did ?? [];
    const settled = did.filter((d) => d.kind === 'settled').map((d) => d.threadId);
    expect(settled).toEqual(
      expect.arrayContaining(['mcp:thread-watched', 'mcp:thread-agents', 'mcp:thread-asked']),
    );
    expect(settled).not.toContain('mcp:thread-picked');
    expect(line.log.map((l) => l.threadId)).toContain('mcp:thread-picked');
    expect(line.today).toBe(line.log.filter((l) => l.why !== 'person').length);
    expect(did).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'sent', threadId: 'mcp:thread-busy', intent: 'go_on' }),
        expect.objectContaining({ kind: 'handed', threadId: 'mcp:thread-busy', how: 'switch' }),
        expect.objectContaining({ kind: 'taken_back', threadId: 'mcp:thread-persons' }),
      ]),
    );
    expect(did.filter((d) => d.kind === 'sent')).toHaveLength(1);
    const times = did.map((d) => Date.parse(d.at));
    expect(times).toEqual([...times].sort((a, b) => b - a));
  });
});

describe('the person’s own threads', () => {
  it('are only listed while Dusty only lists them, and settled with the proof once it doesn’t', async () => {
    const github = t.services.github.fake;
    if (!github) throw new Error('no FakeGitHub');
    // Mara's thread pushed its branch, and its pull request was merged after its run started.
    thread('mcp:thread-mine', {
      branch: 't3/fix-sign-in',
      steps: [
        {
          type: 'command_execution',
          status: 'completed',
          text: '$ git push origin t3/fix-sign-in',
          updatedAt: ago(3.5 * HOUR).toISOString(),
        },
      ],
    });
    const number = await github.simulateOpenPullRequest({
      repo: REPO,
      head: 't3/fix-sign-in',
      title: 'Fix sign-in',
      login: 'mara',
    });
    await github.mergePullRequest({
      repo: REPO,
      number,
      method: 'squash',
      title: 'Fix sign-in',
      message: '',
    });
    await github.deleteBranch(REPO, 't3/fix-sign-in');
    await recordOf('mcp:thread-mine', 'person', true);
    // Another of hers never got merged.
    thread('mcp:thread-unmerged', { branch: 't3/try-this' });
    await recordOf('mcp:thread-unmerged', 'person', true);

    await sweepOwnThreads(t.services);
    expect(organized('mcp:thread-mine')).toBe(false);
    expect(await settlesOf('mcp:thread-mine')).toEqual([
      expect.objectContaining({ mode: 'would', why: 'merged', origin: 'person' }),
    ]);
    const window = dayWindowOf(new Date(), 'UTC');
    const listed = await settleLineOf(t.services, t.burrowId, codeProjectId, window);
    expect(listed.listOnly).toBe(true);
    expect(Object.fromEntries(listed.quiet.map((q) => [q.threadId, q.reason]))).toEqual({
      'mcp:thread-mine': 'would_settle',
      'mcp:thread-unmerged': 'not_merged',
    });
    expect(listed.log.map((l) => l.threadId)).not.toContain('mcp:thread-mine');

    useOwnThreadsListOnlyForTests(t.services, false);
    await db()
      .update(codeProjectThreads)
      .set({ settleLookAt: null })
      .where(
        and(
          eq(codeProjectThreads.connectionId, connection.id),
          eq(codeProjectThreads.threadId, 'mcp:thread-mine'),
        ),
      );
    await sweepOwnThreads(t.services);
    expect(organized('mcp:thread-mine')).toBe(true);
    expect(organized('mcp:thread-unmerged')).toBe(false);
    expect(await settlesOf('mcp:thread-mine')).toEqual([
      expect.objectContaining({ mode: 'settled', why: 'merged', source: 'watcher' }),
    ]);
    const settled = await settleLineOf(t.services, t.burrowId, codeProjectId, window);
    expect(settled.listOnly).toBe(false);
    expect(settled.log.map((l) => l.threadId)).toContain('mcp:thread-mine');
    expect(settled.quiet.map((q) => q.threadId)).toEqual(['mcp:thread-unmerged']);
    expect(settled.today).toBe(settled.log.filter((l) => l.why !== 'person').length);
  });
});
