/**
 * Idempotent T3 Code launches, launch record commands, renewed sign-in refusal, transient launch retry,
 * watch-arm retry, unanswered launch notices, and automation failure notice mentions against a real Postgres.
 * Postgres because `t3_launches`, `t3_watches`, `dispatches`, `messages` and `notifications` are written and locked
 * through the commit pipeline.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { api, buildPath } from '@whombat/core';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { postRunNotice } from '../automations/notice';
import { createAutomationPrincipal } from '../automations/principal';
import { defineCommand } from '../commit/types';
import { startT3Code, type T3CodeStub } from '../connections/testing/t3code-stub';
import {
  accounts,
  catalogConnections,
  conversations,
  dispatches,
  messages,
  notifications,
  t3Launches,
  t3Watches,
  vaultNetworks,
} from '../db/schema/index';
import { clearLocaleCache } from '../i18n/locale';
import { IDS } from '../seed/test-world';
import { setConnectionKeys } from '../test/connections';
import { useTestServer } from '../test/harness';
import { mcpClient } from '../test/mcp';
import { accountOf, agentTokenFor, sessionFor, tokenForDispatch } from '../test/tokens';
import { useVaultNetForTests } from '../vault/net';
import { followT3Call, followT3Thread } from './follow';
import {
  LAUNCH_KEEP_MS,
  LAUNCH_UNANSWERED_MS,
  launchAnswered,
  launchSent,
  prepareT3Call,
  resetLaunchOrdinals,
  sweepLaunches,
  t3ClientRequestId,
} from './launches';

const t = useTestServer({ seed: true, listen: true });

const HOSTS: Record<string, string> = { 't3-launch.home.test': '192.168.93.10' };
const ROOT = 'msg_dm-mara-1402';

// biome-ignore lint/suspicious/noExplicitAny: untyped JSON answers in a test
type Json = Record<string, any>;

let t3: T3CodeStub;
let proxy: http.Server;
let proxyPort = 0;
let failNextTool: {
  name: string;
  status: number;
  remaining: number;
  jsonRpcError?: { code: number; message: string };
} | null = null;
let mara = '';
let connectionId = '';
let baseTime = new Date('2026-12-03T10:00:00Z');

const db = () => t.services.db;
const lastCall = (name: string) => t3.calls.filter((c) => c.name === name).at(-1);

function readBody(req: http.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
  });
}

async function openTurn(
  options: { conversationId?: string; threadRootId?: string | null; attempts?: number } = {},
) {
  const convId = options.conversationId ?? IDS.dmDusty;
  const rootId = options.threadRootId === undefined ? ROOT : options.threadRootId;
  const d = await agentTokenFor(t.services, t.burrowId, IDS.dusty, convId, {
    onBehalfOfAccountId: mara,
    threadRootId: rootId,
  });
  if (options.attempts !== undefined)
    await db().update(dispatches).set({ attempts: options.attempts }).where(eq(dispatches.id, d.dispatchId));
  const mcp = await mcpClient(t.baseUrl, d.token);
  return {
    id: d.dispatchId,
    async call(tool: string, args: Record<string, unknown>): Promise<Json> {
      const res = await mcp.client.callTool({
        name: 'connection_call',
        arguments: { connection: 't3', tool, arguments: args },
      });
      return (res.structuredContent ?? {}) as Json;
    },
    async end(state: 'done' | 'failed' | 'cancelled' = 'done') {
      await mcp.close();
      await db().update(dispatches).set({ state }).where(eq(dispatches.id, d.dispatchId));
    },
    async close() {
      await mcp.close();
    },
  };
}

async function retryTurn(dispatchId: string, attempts: number) {
  await db().update(dispatches).set({ state: 'running', attempts }).where(eq(dispatches.id, dispatchId));
  const tok = await tokenForDispatch(t.services, dispatchId);
  const mcp = await mcpClient(t.baseUrl, tok.token);
  return {
    async call(tool: string, args: Record<string, unknown>): Promise<Json> {
      const res = await mcp.client.callTool({
        name: 'connection_call',
        arguments: { connection: 't3', tool, arguments: args },
      });
      return (res.structuredContent ?? {}) as Json;
    },
    async end(state: 'done' | 'failed' | 'cancelled' = 'done') {
      await mcp.close();
      await db().update(dispatches).set({ state }).where(eq(dispatches.id, dispatchId));
    },
  };
}

async function launchRow(requestId: string) {
  const [row] = await db()
    .select()
    .from(t3Launches)
    .where(and(eq(t3Launches.connectionId, connectionId), eq(t3Launches.requestId, requestId)));
  return row;
}

beforeAll(async () => {
  t.services.clock = () => baseTime;
  t3 = await startT3Code();
  // Thin proxy in front of the T3 Code stub so tests can inject transient HTTP 5xx failures per tool.
  proxy = http.createServer(async (req, res) => {
    const body = await readBody(req);
    if (failNextTool && failNextTool.remaining > 0 && req.url === '/mcp') {
      try {
        const parsed = JSON.parse(body.toString('utf8')) as {
          id?: string | number;
          method?: string;
          params?: { name?: string };
        };
        if (parsed.method === 'tools/call' && parsed.params?.name === failNextTool.name) {
          failNextTool.remaining--;
          res.writeHead(failNextTool.status, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify(
              failNextTool.jsonRpcError
                ? { jsonrpc: '2.0', id: parsed.id ?? null, error: failNextTool.jsonRpcError }
                : { error: 'transient' },
            ),
          );
          return;
        }
      } catch {
        // Forward non-JSON requests untouched.
      }
    }
    const headers: Record<string, string | string[]> = {};
    for (const [k, v] of Object.entries(req.headers)) if (v !== undefined) headers[k] = v;
    const up = http.request(
      {
        hostname: '127.0.0.1',
        port: t3.port,
        path: req.url,
        method: req.method,
        headers,
      },
      (upRes) => {
        res.writeHead(upRes.statusCode ?? 502, upRes.headers);
        upRes.pipe(res);
      },
    );
    up.on('error', () => {
      res.writeHead(502);
      res.end();
    });
    up.end(body);
  });
  await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
  proxyPort = (proxy.address() as AddressInfo).port;

  useVaultNetForTests(t.services, {
    resolve: async (host) => {
      const address = HOSTS[host];
      if (!address) throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND' });
      return [{ address, family: 4 }];
    },
    dialAddress: (address) => (address.startsWith('192.168.93.') ? '127.0.0.1' : address),
    deadlineMs: 5000,
  });
  await db()
    .insert(vaultNetworks)
    .values({
      id: 'vnw_t3launch_test',
      cidr: '192.168.93.0/24',
      ports: [proxyPort],
      note: 'T3 Code launch test proxy',
      addedAt: baseTime,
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
      fields: { url: `http://t3-launch.home.test:${proxyPort}` },
      login: { password: t3.pairingCode() },
      access: 'manage',
    },
  });
  expect(res.statusCode).toBe(201);
  connectionId = res.json().connection.id;
});

beforeEach(() => {
  failNextTool = null;
  resetLaunchOrdinals();
  baseTime = new Date('2026-12-03T10:00:00Z');
  t.services.clock = () => baseTime;
});

afterAll(async () => {
  await new Promise<void>((resolve) => proxy?.close(() => resolve()));
  await t3?.close();
});

describe('idempotent clientRequestId, launch_sent and launch_answered', () => {
  it('sets clientRequestId on launches and sends (overriding agent input), records launch and marks answered', async () => {
    const turn = await openTurn({ attempts: 1 });
    const callsBefore = t3.calls.length;
    const launchRes = await turn.call('t3_thread_launch', {
      projectId: 'mcp:project-1',
      title: 'Add launch records',
      message: 'Implement it.',
      clientRequestId: 'agent-supplied-id',
    });
    expect(launchRes).toMatchObject({ status: 'ok', isError: false });
    const threadId = JSON.parse(launchRes.content).threadId as string;

    const launchCall = t3.calls.slice(callsBefore).find((c) => c.name === 't3_thread_launch');
    const expectedLaunchId = t3ClientRequestId({
      burrowId: t.burrowId,
      dispatchId: turn.id,
      tool: 't3_thread_launch',
      target: 'mcp:project-1',
      ordinal: 1,
    });
    expect(launchCall?.args.clientRequestId).toBe(expectedLaunchId);

    const row = await launchRow(expectedLaunchId);
    expect(row).toMatchObject({
      burrowId: t.burrowId,
      connectionId,
      requestId: expectedLaunchId,
      dispatchId: turn.id,
      agentId: IDS.dusty,
      conversationId: IDS.dmDusty,
      threadRootId: ROOT,
      personId: IDS.mara,
      title: 'Dusty - Add launch records',
      credentialVersion: 1,
      threadId,
      toldAt: null,
    });
    expect(row?.answeredAt).not.toBeNull();

    // A second launch in the same attempt to the same project gets ordinal 2 (distinct id).
    const secondRes = await turn.call('t3_thread_launch', {
      projectId: 'mcp:project-1',
      title: 'Second job',
      message: 'Another task.',
    });
    expect(secondRes).toMatchObject({ status: 'ok', isError: false });
    const secondCall = lastCall('t3_thread_launch');
    const expectedSecondId = t3ClientRequestId({
      burrowId: t.burrowId,
      dispatchId: turn.id,
      tool: 't3_thread_launch',
      target: 'mcp:project-1',
      ordinal: 2,
    });
    expect(secondCall?.args.clientRequestId).toBe(expectedSecondId);
    expect(expectedSecondId).not.toBe(expectedLaunchId);

    // A send gets its own clientRequestId, overriding any supplied by the agent, and writes no t3_launches row.
    const sendRes = await turn.call('t3_thread_send', {
      threadId,
      message: 'One more detail.',
      clientRequestId: 'agent-send-id',
    });
    expect(sendRes).toMatchObject({ status: 'ok', isError: false });
    const sendCall = lastCall('t3_thread_send');
    const expectedSendId = t3ClientRequestId({
      burrowId: t.burrowId,
      dispatchId: turn.id,
      tool: 't3_thread_send',
      target: threadId,
      ordinal: 1,
    });
    expect(sendCall?.args.clientRequestId).toBe(expectedSendId);
    expect(await launchRow(expectedSendId)).toBeUndefined();
    await turn.end();

    // Retrying the same dispatch on attempt 2 reproduces ordinal 1's clientRequestId and goes out cleanly
    // because the row is already answered.
    const retry = await retryTurn(turn.id, 2);
    const replayRes = await retry.call('t3_thread_launch', {
      projectId: 'mcp:project-1',
      title: 'Add launch records',
      message: 'Implement it.',
    });
    expect(replayRes).toMatchObject({ status: 'ok', isError: false });
    expect(lastCall('t3_thread_launch')?.args.clientRequestId).toBe(expectedLaunchId);
    await retry.end();

    // “Try again” is a new turn that carries the first one on: its launch goes out with the first turn's id.
    const again = await openTurn({ attempts: 1 });
    await db()
      .update(dispatches)
      .set({ trigger: 'retry', retryOfId: turn.id })
      .where(eq(dispatches.id, again.id));
    const againRes = await again.call('t3_thread_launch', {
      projectId: 'mcp:project-1',
      title: 'Add launch records',
      message: 'Implement it.',
    });
    expect(againRes).toMatchObject({ status: 'ok', isError: false });
    expect(lastCall('t3_thread_launch')?.args.clientRequestId).toBe(expectedLaunchId);
    await again.end();
  });

  it('refuses an unanswered launch after sign-in renewal, then allows the next try after moving credentialVersion', async () => {
    const turn = await openTurn({ attempts: 1 });
    const requestId = t3ClientRequestId({
      burrowId: t.burrowId,
      dispatchId: turn.id,
      tool: 't3_thread_launch',
      target: 'mcp:project-1',
      ordinal: 1,
    });
    // Record an unanswered launch under the current credentialVersion, as if the first try dropped before answering.
    const [connBefore] = await db()
      .select({ credentialVersion: catalogConnections.credentialVersion })
      .from(catalogConnections)
      .where(eq(catalogConnections.id, connectionId));
    const oldVer = connBefore?.credentialVersion ?? 1;

    const sent = await t.services.pipeline.commit(
      launchSent,
      {
        connectionId,
        requestId,
        dispatchId: turn.id,
        conversationId: IDS.dmDusty,
        threadRootId: ROOT,
        personId: IDS.mara,
        title: 'Dusty - Build feature',
      },
      { burrowId: t.burrowId, actorId: IDS.dusty },
    );
    expect(sent.status).toBe('ok');
    expect((await launchRow(requestId))?.credentialVersion).toBe(oldVer);

    // Same credentialVersion: a retry goes out to T3 Code (simulated with a second attempt).
    await turn.close();
    const sameSignIn = await retryTurn(turn.id, 2);
    // Simulate another failure before answer by injecting 503 on both tries so the row stays unanswered.
    failNextTool = { name: 't3_thread_launch', status: 503, remaining: 2 };
    const failedSame = await sameSignIn.call('t3_thread_launch', {
      projectId: 'mcp:project-1',
      title: 'Build feature',
      message: 'Do it.',
    });
    expect(failedSame.status).toBe('failed');
    expect((await launchRow(requestId))?.answeredAt).toBeNull();
    await sameSignIn.end('failed');

    // Renew sign-in (bumps credentialVersion).
    await db()
      .update(catalogConnections)
      .set({ credentialVersion: oldVer + 1 })
      .where(eq(catalogConnections.id, connectionId));

    const callsBeforeRefusal = t3.calls.length;
    const afterRenewal = await retryTurn(turn.id, 3);
    const blocked = await afterRenewal.call('t3_thread_launch', {
      projectId: 'mcp:project-1',
      title: 'Build feature',
      message: 'Do it.',
    });
    expect(blocked.status).toBe('blocked');
    expect(blocked.message).toContain('t3_thread_list');
    // No launch went to T3 Code (the guard only read where the thread would start).
    expect(t3.calls.slice(callsBeforeRefusal).some((c) => c.name === 't3_thread_launch')).toBe(false);
    // Row's credentialVersion moved to the current one so the next try goes out.
    expect((await launchRow(requestId))?.credentialVersion).toBe(oldVer + 1);

    // Next try in the same attempt goes out with the same requestId and marks the row answered.
    const nextTry = await afterRenewal.call('t3_thread_launch', {
      projectId: 'mcp:project-1',
      title: 'Build feature',
      message: 'Do it.',
    });
    expect(nextTry).toMatchObject({ status: 'ok', isError: false });
    const threadId = JSON.parse(nextTry.content).threadId as string;
    expect(lastCall('t3_thread_launch')?.args.clientRequestId).toBe(requestId);
    expect(await launchRow(requestId)).toMatchObject({
      requestId,
      threadId,
      credentialVersion: oldVer + 1,
    });
    expect((await launchRow(requestId))?.answeredAt).not.toBeNull();
    await afterRenewal.end();
  });

  it('retries a launch once on a passing 5xx failure with the same clientRequestId, and never retries sends', async () => {
    const turn = await openTurn({ attempts: 1 });
    const expectedLaunchId = t3ClientRequestId({
      burrowId: t.burrowId,
      dispatchId: turn.id,
      tool: 't3_thread_launch',
      target: 'mcp:project-1',
      ordinal: 1,
    });
    // First attempt gets 503; immediate retry reaches T3 Code and succeeds with the same requestId.
    failNextTool = { name: 't3_thread_launch', status: 503, remaining: 1 };
    const res = await turn.call('t3_thread_launch', {
      projectId: 'mcp:project-1',
      title: 'Transient launch',
      message: 'Retry me once.',
    });
    expect(res).toMatchObject({ status: 'ok', isError: false });
    const threadId = JSON.parse(res.content).threadId as string;
    expect(lastCall('t3_thread_launch')?.args.clientRequestId).toBe(expectedLaunchId);
    expect((await launchRow(expectedLaunchId))?.threadId).toBe(threadId);

    // A send that hits 503 is NOT retried.
    const sendsBefore = t3.calls.filter((c) => c.name === 't3_thread_send').length;
    failNextTool = { name: 't3_thread_send', status: 503, remaining: 1 };
    const sendRes = await turn.call('t3_thread_send', {
      threadId,
      message: 'Do not retry send.',
    });
    expect(sendRes.status).toBe('failed');
    expect(t3.calls.filter((c) => c.name === 't3_thread_send').length).toBe(sendsBefore);
    await turn.end();
  });

  it('does not retry a launch rejected with MCP invalid params and marks the launch refused', async () => {
    const turn = await openTurn({ attempts: 1 });
    const expectedLaunchId = t3ClientRequestId({
      burrowId: t.burrowId,
      dispatchId: turn.id,
      tool: 't3_thread_launch',
      target: 'mcp:project-1',
      ordinal: 1,
    });
    failNextTool = {
      name: 't3_thread_launch',
      status: 200,
      remaining: 2,
      jsonRpcError: { code: -32602, message: 'Unknown argument "envMode".' },
    };
    const res = await turn.call('t3_thread_launch', {
      projectId: 'mcp:project-1',
      title: 'Bad params launch',
      message: 'Fix it.',
    });
    expect(res).toMatchObject({ status: 'failed', reason: 'invalid_arguments' });
    expect(res.message).toContain('connection_tools');
    expect(res.message).not.toContain('envMode');
    // Only sent once: invalid arguments are never retried.
    expect(failNextTool.remaining).toBe(1);
    // Refused launches are marked answered so the unanswered-launch sweep never posts a false notice.
    expect((await launchRow(expectedLaunchId))?.answeredAt).not.toBeNull();
    await turn.end();
  });

  it('retries followT3Thread arm commit when it fails transiently and still marks launch answered', async () => {
    const turn = await openTurn({ attempts: 1 });
    const requestId = t3ClientRequestId({
      burrowId: t.burrowId,
      dispatchId: turn.id,
      tool: 't3_thread_launch',
      target: 'mcp:project-1',
      ordinal: 1,
    });
    await t.services.pipeline.commit(
      launchSent,
      {
        connectionId,
        requestId,
        dispatchId: turn.id,
        conversationId: IDS.dmDusty,
        threadRootId: ROOT,
        personId: IDS.mara,
        title: 'Dusty - Arm retry',
      },
      { burrowId: t.burrowId, actorId: IDS.dusty },
    );
    const [dispatch] = await db().select().from(dispatches).where(eq(dispatches.id, turn.id));
    if (!dispatch) throw new Error('missing dispatch');

    const origCommit = t.services.pipeline.commit.bind(t.services.pipeline);
    let armFails = 2;
    const spy = vi.spyOn(t.services.pipeline, 'commit').mockImplementation(async (cmd, input, opts) => {
      if (cmd === launchAnswered) throw new Error('receipt unavailable');
      if (cmd === followT3Thread && armFails > 0) {
        armFails--;
        throw new Error('transient lock error');
      }
      return origCommit(cmd, input, opts);
    });
    try {
      await followT3Call(t.services, {
        burrowId: t.burrowId,
        agentId: IDS.dusty,
        connectionId,
        dispatch,
        personId: IDS.mara,
        tool: 't3_thread_launch',
        args: { projectId: 'mcp:project-1', title: 'Dusty - Arm retry', clientRequestId: requestId },
        output: {
          content: JSON.stringify({ threadId: 'mcp:thread-arm-retry', link: '[Dusty - Arm retry](t3://x)' }),
          isError: false,
        },
        armWaits: [1, 1, 1],
      });
    } finally {
      spy.mockRestore();
    }
    expect(armFails).toBe(0);
    expect((await launchRow(requestId))?.threadId).toBe('mcp:thread-arm-retry');
    const [watch] = await db()
      .select()
      .from(t3Watches)
      .where(and(eq(t3Watches.connectionId, connectionId), eq(t3Watches.threadId, 'mcp:thread-arm-retry')));
    expect(watch?.state).toBe('watching');

    // Marking already answered again is an idempotent no-op.
    const again = await t.services.pipeline.commit(
      launchAnswered,
      { connectionId, requestId, threadId: 'mcp:thread-arm-retry' },
      { burrowId: t.burrowId, actorId: IDS.dusty },
    );
    expect(again).toMatchObject({ status: 'ok', result: { answered: false } });
    await turn.end();
  });
});

describe('sweepLaunches', () => {
  it('reuses an unanswered launch for an identical retry and keeps a different job with the same title separate', async () => {
    const turn = await openTurn();
    const dispatch = { id: turn.id, conversationId: IDS.dmDusty, threadRootId: ROOT };
    const prepare = async (message: string) => {
      const result = await prepareT3Call(t.services, {
        burrowId: t.burrowId,
        baseUrl: 'http://t3.home.test',
        agentId: IDS.dusty,
        connectionId,
        dispatch,
        personId: IDS.mara,
        tool: 't3_thread_launch',
        args: { projectId: 'mcp:project-1', title: 'Release', message },
      });
      if (!result.ok) throw new Error(result.message);
      return result.args.clientRequestId as string;
    };
    const first = await prepare('Release one');
    const other = await prepare('Release two');
    expect(other).not.toBe(first);
    const retry = await prepare('Release one');
    expect(retry).toBe(first);
    await t.services.pipeline.commit(
      launchAnswered,
      { connectionId, requestId: retry, threadId: 'mcp:thread-release' },
      { burrowId: t.burrowId, actorId: IDS.dusty },
    );
    await turn.end();
    baseTime = new Date(baseTime.getTime() + LAUNCH_UNANSWERED_MS + 1);
    await sweepLaunches(t.services);
    expect((await launchRow(first))?.toldAt).toBeNull();
    expect((await launchRow(other))?.toldAt).toBeInstanceOf(Date);
  });

  it('tells the person once in a Mentions channel after 15m once the turn ends, supports NL, and deletes rows older than 7d', async () => {
    // Create a channel set to Mentions for Mara.
    const chanId = 'cnv_t3_launch_mentions';
    await db().insert(conversations).values({
      id: chanId,
      burrowId: t.burrowId,
      kind: 'channel',
      slug: 'factory-ops',
      title: 'factory-ops',
      notify: 'mentions',
      createdAt: baseTime,
    });
    const rootMsgId = 'msg_t3_launch_root';
    await db().insert(messages).values({
      id: rootMsgId,
      burrowId: t.burrowId,
      conversationId: chanId,
      authorId: IDS.dusty,
      text: 'Starting factory thread.',
      createdAt: baseTime,
    });

    // Launch whose turn is still running -> not told.
    const liveTurn = await openTurn({ conversationId: chanId, threadRootId: rootMsgId, attempts: 1 });
    const liveReqId = 'wb-live-unanswered-0001';
    await t.services.pipeline.commit(
      launchSent,
      {
        connectionId,
        requestId: liveReqId,
        dispatchId: liveTurn.id,
        conversationId: chanId,
        threadRootId: rootMsgId,
        personId: IDS.mara,
        title: 'Dusty - Still running',
      },
      { burrowId: t.burrowId, actorId: IDS.dusty },
    );

    // Launch whose turn ended -> told once after 15m.
    const doneTurn = await openTurn({ conversationId: chanId, threadRootId: rootMsgId, attempts: 1 });
    const doneReqId = 'wb-done-unanswered-0002';
    await t.services.pipeline.commit(
      launchSent,
      {
        connectionId,
        requestId: doneReqId,
        dispatchId: doneTurn.id,
        conversationId: chanId,
        threadRootId: rootMsgId,
        personId: IDS.mara,
        title: 'Dusty - Dropped launch',
      },
      { burrowId: t.burrowId, actorId: IDS.dusty },
    );
    await doneTurn.end('done');

    // Old launch > 7 days ago -> deleted without posting.
    const oldReqId = 'wb-week-old-0003';
    await db()
      .insert(t3Launches)
      .values({
        burrowId: t.burrowId,
        connectionId,
        requestId: oldReqId,
        dispatchId: doneTurn.id,
        agentId: IDS.dusty,
        conversationId: chanId,
        threadRootId: rootMsgId,
        personId: IDS.mara,
        title: 'Dusty - Very old',
        credentialVersion: 1,
        sentAt: new Date(baseTime.getTime() - LAUNCH_KEEP_MS - 60_000),
      });

    // Before 15 minutes pass: neither recent row is told, but the 7-day-old row is deleted.
    baseTime = new Date(baseTime.getTime() + LAUNCH_UNANSWERED_MS - 60_000);
    await sweepLaunches(t.services);
    expect(await launchRow(oldReqId)).toBeUndefined();
    expect((await launchRow(doneReqId))?.toldAt).toBeNull();
    expect((await launchRow(liveReqId))?.toldAt).toBeNull();

    // Past 15 minutes: doneTurn is told once, mentioning Mara and notifying her despite Mentions-only channel.
    baseTime = new Date(baseTime.getTime() + 120_000);
    await sweepLaunches(t.services);
    expect((await launchRow(liveReqId))?.toldAt).toBeNull();
    expect((await launchRow(doneReqId))?.toldAt).not.toBeNull();

    const posted = await db()
      .select()
      .from(messages)
      .where(and(eq(messages.conversationId, chanId), eq(messages.threadRootId, rootMsgId)));
    expect(posted).toHaveLength(1);
    const notice = posted[0];
    expect(notice?.authorId).toBe(IDS.dusty);
    expect(notice?.mentions).toContain(IDS.mara);
    expect(notice?.text).toContain('Dusty - Dropped launch');
    expect(notice?.text).toContain('T3 Code');

    await t.services.background.settle();
    const notifs = await db()
      .select()
      .from(notifications)
      .where(and(eq(notifications.principalId, IDS.mara), eq(notifications.messageId, notice?.id as string)));
    expect(notifs).toHaveLength(1);
    expect(notifs[0]?.kind).toBe('mention');

    // Second pass does not post again.
    await sweepLaunches(t.services);
    const postedAgain = await db()
      .select()
      .from(messages)
      .where(and(eq(messages.conversationId, chanId), eq(messages.threadRootId, rootMsgId)));
    expect(postedAgain).toHaveLength(1);

    // Dutch locale test: switch Mara's locale to nl-NL and end the liveTurn.
    const [maraAcc] = await db().select().from(accounts).where(eq(accounts.id, mara));
    if (!maraAcc) throw new Error('missing mara account');
    await db()
      .update(accounts)
      .set({ preferences: { ...maraAcc.preferences, locale: 'nl-NL' } })
      .where(eq(accounts.id, mara));
    clearLocaleCache(t.services);
    try {
      await liveTurn.end('failed');
      await sweepLaunches(t.services);
      expect((await launchRow(liveReqId))?.toldAt).not.toBeNull();
      const nlPosts = await db()
        .select()
        .from(messages)
        .where(and(eq(messages.conversationId, chanId), eq(messages.threadRootId, rootMsgId)));
      expect(nlPosts).toHaveLength(2);
      const nlNotice = nlPosts.find((m) => m.id !== notice?.id);
      expect(nlNotice?.text).toContain('Dusty - Still running');
      expect(nlNotice?.text).toContain('mogelijk niet gestart');
      expect(nlNotice?.mentions).toContain(IDS.mara);
    } finally {
      await db().update(accounts).set({ preferences: maraAcc.preferences }).where(eq(accounts.id, mara));
      clearLocaleCache(t.services);
    }
  });
});

describe('automation failure notice mentions', () => {
  it('mentions the automation publisher on failure in a Mentions room, but not on cancel in a non-channel room', async () => {
    // Set IDS.billing (a branch room, default notify = mentions) and create a dedicated automation principal.
    const { result: principalId } = await t.services.pipeline.transact(t.burrowId, async (session) =>
      createAutomationPrincipal(session, { name: 'Nightly build', createdAt: baseTime }),
    );
    const rootId = 'msg_billing-dusty-0941';
    const postNoticeCmd = defineCommand({
      name: 'test.post_run_notice',
      schema: z.object({
        status: z.enum(['failed', 'cancelled']),
        number: z.number().int(),
        conversationId: z.string(),
        threadRootId: z.string(),
      }),
      async apply(_tx, ctx, input) {
        return postRunNotice(
          ctx,
          {
            id: `run_notice_${input.number}`,
            number: input.number,
            burrowId: t.burrowId,
            publishedById: IDS.mara,
            conversationId: input.conversationId,
            threadRootId: input.threadRootId,
            trigger: { kind: 'schedule' },
          },
          'Nightly build',
          input.status,
          'Tests timed out.',
        );
      },
    });

    const failedRes = await t.services.pipeline.commit(
      postNoticeCmd,
      { status: 'failed', number: 901, conversationId: IDS.billing, threadRootId: rootId },
      { burrowId: t.burrowId, actorId: principalId },
    );
    expect(failedRes.status).toBe('ok');
    const failedMsgId = failedRes.status === 'ok' ? (failedRes.result as string) : '';
    const [failedMsg] = await db().select().from(messages).where(eq(messages.id, failedMsgId));
    expect(failedMsg?.mentions).toEqual([IDS.mara]);

    await t.services.background.settle();
    const failedNotifs = await db()
      .select()
      .from(notifications)
      .where(and(eq(notifications.principalId, IDS.mara), eq(notifications.messageId, failedMsgId)));
    expect(failedNotifs).toHaveLength(1);
    expect(failedNotifs[0]?.kind).toBe('mention');

    // Cancelled notice in the same non-channel room does not add a mention.
    const cancelledRes = await t.services.pipeline.commit(
      postNoticeCmd,
      { status: 'cancelled', number: 902, conversationId: IDS.billing, threadRootId: rootId },
      { burrowId: t.burrowId, actorId: principalId },
    );
    expect(cancelledRes.status).toBe('ok');
    const cancelledMsgId = cancelledRes.status === 'ok' ? (cancelledRes.result as string) : '';
    const [cancelledMsg] = await db().select().from(messages).where(eq(messages.id, cancelledMsgId));
    expect(cancelledMsg?.mentions).toEqual([]);

    // Also verify a channel set to Mentions notifies the publisher on failure.
    const chanId = 'cnv_auto_fail_mentions';
    await db().insert(conversations).values({
      id: chanId,
      burrowId: t.burrowId,
      kind: 'channel',
      slug: 'builds-mentions',
      title: 'builds-mentions',
      notify: 'mentions',
      createdAt: baseTime,
    });
    const chanRoot = 'msg_auto_fail_root';
    await db().insert(messages).values({
      id: chanRoot,
      burrowId: t.burrowId,
      conversationId: chanId,
      authorId: IDS.dusty,
      text: 'Build thread.',
      createdAt: baseTime,
    });
    const chanRes = await t.services.pipeline.commit(
      postNoticeCmd,
      { status: 'failed', number: 903, conversationId: chanId, threadRootId: chanRoot },
      { burrowId: t.burrowId, actorId: principalId },
    );
    expect(chanRes.status).toBe('ok');
    const chanMsgId = chanRes.status === 'ok' ? (chanRes.result as string) : '';
    const [chanMsg] = await db().select().from(messages).where(eq(messages.id, chanMsgId));
    expect(chanMsg?.mentions).toEqual([IDS.mara]);
    await t.services.background.settle();
    const chanNotifs = await db()
      .select()
      .from(notifications)
      .where(and(eq(notifications.principalId, IDS.mara), eq(notifications.messageId, chanMsgId)));
    expect(chanNotifs).toHaveLength(1);
    expect(chanNotifs[0]?.kind).toBe('mention');
  });
});
