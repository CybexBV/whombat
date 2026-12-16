/**
 * Settling T3 Code threads through one function (`settleThread`), against a real Postgres, a stand-in T3 Code and the
 * in-memory GitHub: the watcher's quiet thread, a release's thread and the agent's settle each settle through the live
 * check and leave a record; the agent settles a thread of the person's only in a turn their own message started, and a
 * settle the person says yes to later is checked again; a connection set to Look only settles nothing; a T3 Code that
 * can't say refuses. Postgres because the records, the watches and the agent's calls are rows and commits.
 */
import { api, buildPath } from '@whombat/core';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { decideApproval } from '../commands/approvals';
import { startT3Code, type T3CodeStub, type T3StubThread } from '../connections/testing/t3code-stub';
import type { CatalogConnectionRow } from '../connections/types';
import {
  approvals,
  catalogConnections,
  codeProjectSettles,
  dispatches,
  t3Watches,
  vaultNetworks,
} from '../db/schema/index';
import { IDS } from '../seed/test-world';
import { setConnectionKeys } from '../test/connections';
import { useTestServer } from '../test/harness';
import { mcpClient } from '../test/mcp';
import { accountOf, agentTokenFor, sessionFor } from '../test/tokens';
import { settleReleaseThread } from '../trackers/release';
import { useVaultNetForTests } from '../vault/net';
import { SETTLE_WAIT_WORDS, settleRefusal } from './settle';
import { settleQuietThreads } from './settle-quiet';
import { LOOK_ONLY, NOT_YOURS_TO_SETTLE, settleThread } from './settle-thread';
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
const db = () => t.services.db;
const ago = (ms: number) => new Date(Date.now() - ms);

/** A thread in T3 Code whose run ended `endedAgo` ago, with these items after its first message. */
function thread(id: string, opts: { endedAgo?: number; status?: string } = {}): T3StubThread {
  const t = t3.addThread(id, `Thread ${id}`, 'gpt-5.5');
  Object.assign(t, {
    status: opts.status ?? 'completed',
    runs: [`run:${id}:1`],
    startedAt: ago((opts.endedAgo ?? 3 * HOUR) + HOUR).toISOString(),
    completedAt: ago(opts.endedAgo ?? 3 * HOUR).toISOString(),
    branch: null,
    steps: [],
    items: 1,
  });
  return t;
}

/** Who started a thread, as Whombat records it. */
async function recordOf(threadId: string, origin: 'whombat' | 'person') {
  await recordThreadOrigin(db(), {
    burrowId: t.burrowId,
    connectionId: connection.id,
    threadId,
    origin,
    t3ProjectId: T3_PROJECT,
    title: `Thread ${threadId}`,
    at: new Date(),
  });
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
  const github = t.services.github.fake;
  if (!github) throw new Error('no FakeGitHub');
  await github.addRepo({ fullName: REPO, defaultBranch: 'main' });
  await github.simulateCommitOn({ repo: REPO, branch: 'main', message: 'Start', files: ['README.md'] });
});

afterAll(async () => {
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
      expect.objectContaining({ source: 'watcher', why: 'finished', mode: 'settled', origin: 'whombat' }),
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
    expect(
      await settleThread(t.services, {
        connection: lookOnly,
        threadId: 'mcp:thread-look-only',
        source: 'watcher',
        why: 'finished',
      }),
    ).toEqual({ kind: 'declined', code: LOOK_ONLY });
    expect(organized('mcp:thread-look-only')).toBe(false);
    expect(await settlesOf('mcp:thread-look-only')).toEqual([]);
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
