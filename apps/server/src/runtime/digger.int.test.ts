/**
 * Digger pilot server integration tests against real Postgres (throwaway database):
 * needs Postgres for the `0054_digger_pilot` schema (`chat_thread_engines`, `burrows.digger_new_chats`,
 * `dispatches.engine`, `hermes_session_drops.dispatch_ids`), the transactional claim lock, the commit pipeline,
 * AI gateway routes and durable session forgetting.
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hermesPersonProfile } from '@whombat/agent-runtime';
import { scriptedHermesLauncher } from '@whombat/agent-runtime/testing/hermes';
import {
  type AgentEngine,
  type AgentProvider,
  api,
  buildPath,
  type DispatchContext,
  newId,
  runnerApi,
  type TurnFailureReport,
} from '@whombat/core';
import { HermesHomeService } from '@whombat/runner';
import { and, eq, max } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { clearChat } from '../chats/clear';
import { startChat } from '../chats/commands';
import { setChatThreadRuntime } from '../chats/runtime';
import { setDiggerNewChats } from '../commands/burrows';
import { deleteMessage, editMessage } from '../commands/message-edits';
import { sendMessage } from '../commands/messages';
import {
  burrows,
  chatThreadEngines,
  chatThreadRuntimes,
  conversations,
  dispatches,
  events,
  hermesSessionDrops,
  messages,
  principals,
  runs,
  vaultNetworks,
} from '../db/schema/index';
import { hermesHomeRestored, hermesHousekeeping, kickHermesHousekeeping } from '../hermes-home/housekeeping';
import { useHermesHome } from '../hermes-home/service';
import { providerLogins } from '../managed/providers/service';
import { IDS } from '../seed/test-world';
import { FakeFusebox } from '../test/fusebox';
import { useTestServer } from '../test/harness';
import { waitFor } from '../test/runner';
import { accountOf, sessionFor } from '../test/tokens';
import { useVaultNetForTests } from '../vault/net';

const t = useTestServer({
  seed: true,
  app: true,
  env: { WHOMBAT_SIGNIN_EXECUTOR: 'local' },
});

const RUNNER_AUTH = { authorization: 'Bearer dev-runner-token' };
const B = { burrow: 'burrow-hq' };
const fusebox = new FakeFusebox();
const FUSEBOX_HOST = 'fusebox-digger.home.test';
const FUSEBOX_IP = '10.100.92.10';

let root = '';
let home: HermesHomeService;
let ownerAccountId = '';
const forgottenWarm: string[] = [];

beforeAll(async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wb-digger-server-'));
  root = join(dir, 'root');
  mkdirSync(root, { mode: 0o700 });
  home = new HermesHomeService({
    root,
    bin: await scriptedHermesLauncher(dir),
    digger: {
      forgetSession(id) {
        forgottenWarm.push(id);
      },
    },
  });
  useHermesHome(t.services, home);
  ownerAccountId = (await accountOf(t.services, IDS.mara)) as string;
  // Ensure Dusty defaults to Claude for these tests.
  await t.services.db
    .update(principals)
    .set({ runtime: { provider: 'claude' } })
    .where(eq(principals.id, IDS.dusty));

  await fusebox.start();
  useVaultNetForTests(t.services, {
    resolve: async (host) => {
      if (host !== FUSEBOX_HOST)
        throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND' });
      return [{ address: FUSEBOX_IP, family: 4 }];
    },
    dialAddress: (a) => (a === FUSEBOX_IP ? '127.0.0.1' : a),
    deadlineMs: 3000,
  });
  await t.services.db.insert(vaultNetworks).values({
    id: 'vnw_digger_fusebox',
    cidr: '10.100.92.0/24',
    ports: [fusebox.port],
    note: 'Fake Fusebox for Digger tests',
    addedAt: t.services.clock(),
  });
});

afterAll(async () => {
  await fusebox.stop();
});

async function apiCall(
  who: string,
  method: 'GET' | 'PUT' | 'POST' | 'PATCH' | 'DELETE',
  path: string,
  payload?: object,
) {
  const { cookie } = await sessionFor(t.services, who);
  const res = await t.api.inject({
    method,
    url: `/api/v1${path}`,
    headers: { cookie },
    ...(payload ? { payload } : {}),
  });
  return { status: res.statusCode, body: res.json() as Record<string, unknown> };
}

async function setDiggerSwitch(on: boolean) {
  const res = await t.commit(IDS.mara, setDiggerNewChats, { diggerNewChats: on });
  expect(res.status).toBe('ok');
}

async function clearQueuedDispatches() {
  await t.services.db
    .update(dispatches)
    .set({ state: 'cancelled', finishedAt: t.services.clock() })
    .where(eq(dispatches.state, 'queued'));
}

async function claim(
  opts: { runnerId?: string; providers?: AgentProvider[]; engines?: AgentEngine[]; waitMs?: number } = {},
): Promise<DispatchContext | null> {
  const res = await t.api.inject({
    method: 'POST',
    url: `/internal/runner${runnerApi.claim.path}`,
    headers: RUNNER_AUTH,
    payload: {
      runnerId: opts.runnerId ?? 'rnr_digger',
      providers: opts.providers ?? ['claude', 'codex', 'local'],
      ...(opts.engines ? { engines: opts.engines } : {}),
      waitMs: opts.waitMs ?? 0,
    },
  });
  expect(res.statusCode, res.body).toBe(200);
  return runnerApi.claim.response.parse(res.json()).dispatch;
}

async function mustClaim(opts: Parameters<typeof claim>[0] = {}): Promise<DispatchContext> {
  const d = await claim({ waitMs: 500, ...opts });
  if (!d) throw new Error('expected a dispatch to claim');
  return d;
}

async function complete(
  ctx: DispatchContext,
  body: {
    outcome: 'done' | 'failed' | 'cancelled';
    providerSessionId?: string;
    error?: string;
    refusal?: string;
    failure?: TurnFailureReport;
  },
  runnerId = ctx.dispatch.runnerId ?? 'rnr_digger',
) {
  const res = await t.api.inject({
    method: 'POST',
    url: `/internal/runner/dispatches/${ctx.dispatch.id}/complete`,
    headers: RUNNER_AUTH,
    payload: { runnerId, attempt: ctx.dispatch.attempts, ...body },
  });
  expect(res.statusCode, res.body).toBe(200);
  // A completed run can queue a recovery turn after the response. Let it finish before clearing the queue.
  await t.services.runtime.recovery;
}

async function beat(
  ctx: DispatchContext,
  providerSessionId: string,
  runnerId = ctx.dispatch.runnerId ?? 'rnr_digger',
) {
  const res = await t.api.inject({
    method: 'POST',
    url: `/internal/runner/dispatches/${ctx.dispatch.id}/progress`,
    headers: RUNNER_AUTH,
    payload: { runnerId, attempt: ctx.dispatch.attempts, state: 'running', providerSessionId },
  });
  expect(res.statusCode, res.body).toBe(200);
}

async function say(
  actor: string,
  conversationId: string,
  text: string,
  threadRootId?: string,
): Promise<string> {
  const res = await t.commit(actor, sendMessage, {
    conversationId,
    text,
    ...(threadRootId ? { threadRootId } : {}),
  });
  if (res.status !== 'ok') throw new Error(`send failed: ${res.status}`);
  return res.result.id as string;
}

function writeDiggerSessionFiles(bareId: string, dispatchIds: string[]) {
  const profile = hermesPersonProfile(root);
  const sessionsDir = join(profile, 'digger', 'sessions');
  const writesDir = join(profile, 'digger', 'writes');
  mkdirSync(sessionsDir, { recursive: true, mode: 0o700 });
  mkdirSync(writesDir, { recursive: true, mode: 0o700 });
  const sessionPath = join(sessionsDir, `${bareId}.jsonl`);
  writeFileSync(sessionPath, `${JSON.stringify({ type: 'session', id: bareId })}\n`);
  const writePaths: string[] = [];
  for (const id of dispatchIds) {
    const p = join(writesDir, `${id}.jsonl`);
    writeFileSync(p, `${JSON.stringify({ dispatchId: id })}\n`);
    writePaths.push(p);
  }
  return { sessionPath, writePaths };
}

const shownText = (ctx: DispatchContext) => [
  ...ctx.window.map((m) => m.text),
  ...(ctx.thread ? [ctx.thread.root.text, ...ctx.thread.replies.map((m) => m.text)] : []),
];

describe('Digger pilot server behavior', () => {
  it('exposes burrow setting diggerNewChats (default off), toggles via API and signs audit events', async () => {
    const got = await apiCall(IDS.mara, 'GET', buildPath(api.burrows.get.path, B));
    expect(got.status).toBe(200);
    expect((got.body.burrow as { diggerNewChats?: boolean }).diggerNewChats).toBe(false);

    const path = buildPath(api.burrows.setDiggerNewChats.path, B);
    const noop = await apiCall(IDS.mara, 'PUT', path, { diggerNewChats: false });
    expect(noop.status).toBe(200);
    expect(noop.body).toMatchObject({ burrow: { diggerNewChats: false }, eventId: null });

    const on = await apiCall(IDS.mara, 'PUT', path, { diggerNewChats: true });
    expect(on.status).toBe(200);
    expect(on.body).toMatchObject({ burrow: { diggerNewChats: true } });
    expect(on.body.eventId).toBeTruthy();

    const [ev] = await t.services.db
      .select()
      .from(events)
      .where(eq(events.id, on.body.eventId as string));
    expect(ev).toMatchObject({
      type: 'burrow.digger_new_chats_changed',
      kind: 'System',
      payload: { diggerNewChats: true },
    });

    const off = await apiCall(IDS.mara, 'PUT', path, { diggerNewChats: false });
    expect(off.status).toBe(200);
    expect(off.body).toMatchObject({ burrow: { diggerNewChats: false } });
    expect(off.body.eventId).toBeTruthy();
  });

  it('stores engine per thread apart from model choice; silently switches old Hermes threads to Digger and starts new threads on Digger by default', async () => {
    await clearQueuedDispatches();
    await setDiggerSwitch(false);

    // Pre-existing Hermes thread (claimed by a Hermes-only runner before Digger arrived).
    (t.services.runtime as unknown as { runners: Map<string, unknown> }).runners.clear();
    const oldRoot = await say(IDS.mara, IDS.dmDusty, 'Started on Hermes before switch');
    const oldTurn = await mustClaim({ runnerId: 'rnr_hermes_old', engines: ['hermes'] });
    expect(oldTurn.dispatch.engine).toBe('hermes');
    await complete(oldTurn, { outcome: 'done', providerSessionId: 'hermes:old-thread' });

    // Follow-up claimed by a Digger-capable runner silently switches the thread to a fresh Digger session.
    await say(IDS.mara, IDS.dmDusty, 'Follow-up in old thread', oldRoot);
    const oldReply = await mustClaim({ runnerId: 'rnr_both', engines: ['hermes', 'digger'] });
    expect(oldReply.dispatch.engine).toBe('digger');
    expect(oldReply.dispatch.providerSessionId).toBeNull();
    expect(oldReply.session).toMatchObject({ resumed: false });
    await complete(oldReply, { outcome: 'done', providerSessionId: 'digger:migrated-old' });

    // New private Chat thread via chats.start starts with engine digger even with legacy switches off.
    const started = await t.commit(IDS.mara, startChat, { text: 'New private chat on Digger' });
    expect(started.status).toBe('ok');
    const diggerRoot = started.status === 'ok' ? (started.result.messageId as string) : '';
    const [engineRow] = await t.services.db
      .select()
      .from(chatThreadEngines)
      .where(eq(chatThreadEngines.rootId, diggerRoot));
    expect(engineRow?.engine).toBe('digger');

    const diggerTurn = await mustClaim({ runnerId: 'rnr_both', engines: ['hermes', 'digger'] });
    expect(diggerTurn.dispatch.engine).toBe('digger');
    expect(diggerTurn.dispatch.providerSessionId).toBeNull();
    await complete(diggerTurn, { outcome: 'done', providerSessionId: 'digger:sess-first' });

    // Changing and clearing chat_thread_runtimes keeps chat_thread_engines untouched.
    await t.services.db.insert(chatThreadRuntimes).values({
      rootId: diggerRoot,
      burrowId: t.burrowId,
      conversationId: IDS.dmDusty,
      runtime: { provider: 'claude', model: 'claude-sonnet-4-6' },
      setById: IDS.mara,
      setAt: t.services.clock(),
    });
    const [rtRow] = await t.services.db
      .select()
      .from(chatThreadRuntimes)
      .where(eq(chatThreadRuntimes.rootId, diggerRoot));
    expect(rtRow?.runtime.model).toBe('claude-sonnet-4-6');
    const cleared = await t.commit(IDS.mara, setChatThreadRuntime, {
      rootId: diggerRoot,
      runtime: null,
    });
    expect(cleared.status).toBe('ok');
    const [stillDigger] = await t.services.db
      .select()
      .from(chatThreadEngines)
      .where(eq(chatThreadEngines.rootId, diggerRoot));
    expect(stillDigger?.engine).toBe('digger');
  });

  it('runs every supported turn kind, room and provider on Digger by default with full parity stage', async () => {
    await clearQueuedDispatches();
    await setDiggerSwitch(false);

    const root = await say(IDS.mara, IDS.dmDusty, 'Owner Digger thread for default-parity checks');
    const first = await mustClaim({ runnerId: 'rnr_both', engines: ['hermes', 'digger'] });
    expect(first.dispatch.engine).toBe('digger');
    expect(first.diggerStage).toBe('parity');
    await complete(first, { outcome: 'done', providerSessionId: 'digger:boundary-sess' });

    const runId = newId('run');
    const [last] = await t.services.db.select({ number: max(runs.number) }).from(runs);
    await t.services.db.insert(runs).values({
      id: runId,
      burrowId: t.burrowId,
      number: (last?.number ?? 0) + 1,
      agentId: IDS.dusty,
      title: 'Default Digger run',
      branch: 'feat/boundary',
      repoId: 'rep_billing',
      status: 'live',
      askedById: IDS.mara,
      conversationId: IDS.dmDusty,
      dispatchId: first.dispatch.id,
      startedAt: t.services.clock(),
    });

    const checkDiggerDefault = async (label: string, values: Partial<typeof dispatches.$inferInsert>) => {
      await clearQueuedDispatches();
      const id = newId('dispatch');
      await t.services.db.insert(dispatches).values({
        id,
        burrowId: t.burrowId,
        agentId: IDS.dusty,
        trigger: 'dm',
        mode: 'reply',
        conversationId: IDS.dmDusty,
        threadRootId: root,
        state: 'queued',
        onBehalfOfAccountId: ownerAccountId,
        createdAt: t.services.clock(),
        ...values,
      });
      const claimed = await mustClaim({ runnerId: 'rnr_both', engines: ['hermes', 'digger'] });
      expect(claimed.dispatch.id, label).toBe(id);
      expect(claimed.dispatch.engine, label).toBe('digger');
      expect(claimed.diggerStage, label).toBe('parity');
      await complete(claimed, { outcome: 'done' });
    };

    const checkDiggerClaimOne = async (label: string, values: Partial<typeof dispatches.$inferInsert>) => {
      await clearQueuedDispatches();
      const id = newId('dispatch');
      await t.services.db.insert(dispatches).values({
        id,
        burrowId: t.burrowId,
        agentId: IDS.dusty,
        trigger: 'dm',
        mode: 'reply',
        conversationId: IDS.dmDusty,
        threadRootId: root,
        state: 'queued',
        onBehalfOfAccountId: ownerAccountId,
        createdAt: t.services.clock(),
        ...values,
      });
      const claimed = await t.services.runtime.claimOne(
        'rnr_both',
        ['claude', 'codex', 'local'],
        ['hermes', 'digger'],
      );
      expect(claimed, label).toMatchObject({ id, engine: 'digger' });
      await t.services.runtime.finalize(id, { outcome: 'done' });
    };

    await checkDiggerDefault('run turn', { mode: 'run', trigger: 'run_control', runId });
    await checkDiggerDefault('automation', { trigger: 'automation' });
    await checkDiggerDefault('schedule', { trigger: 'schedule', scheduleId: 'sch_boundary' });
    await checkDiggerDefault('outsiders turn', { onBehalfOfAccountId: null });
    await checkDiggerClaimOne('feedback assessment', { trigger: 'feedback', onBehalfOfAccountId: null });
    await checkDiggerDefault('looks ahead', { trigger: 'ahead' });
    await checkDiggerDefault('update note', { trigger: 'update_note' });
    await checkDiggerClaimOne('search answer', {
      mode: 'answer',
      trigger: 'search',
      search: { answerId: 'ans_boundary', query: 'x', scope: 'all' } as never,
    });
    await checkDiggerDefault('capped turn', { capped: true });
    await checkDiggerDefault('codex provider', { runtime: { provider: 'codex' } });
    await checkDiggerDefault('local provider', { runtime: { provider: 'local' } });

    // Channel with members and Feedback room both record and run on Digger by default.
    const chanId = newId('conversation');
    await t.services.db.insert(conversations).values({
      id: chanId,
      burrowId: t.burrowId,
      kind: 'channel',
      title: 'General',
      slug: 'general-digger-test',
      createdAt: t.services.clock(),
    });
    const chanRoot = await say(IDS.mara, chanId, '@Dusty hello channel');
    const [chanEngine] = await t.services.db
      .select()
      .from(chatThreadEngines)
      .where(eq(chatThreadEngines.rootId, chanRoot));
    expect(chanEngine?.engine).toBe('digger');
    const chanTurn = await mustClaim({ runnerId: 'rnr_both', engines: ['hermes', 'digger'] });
    expect(chanTurn.dispatch.engine).toBe('digger');
    await complete(chanTurn, { outcome: 'done' });

    const fbId = newId('conversation');
    await t.services.db.insert(conversations).values({
      id: fbId,
      burrowId: t.burrowId,
      kind: 'dm',
      slug: 'feedback-digger-test',
      title: 'Feedback',
      dmAgentId: IDS.dusty,
      dmPersonId: IDS.mara,
      taskKey: 'feedback',
      createdAt: t.services.clock(),
    });
    const fbRoot = await say(IDS.mara, fbId, 'Feedback message');
    const [fbEngine] = await t.services.db
      .select()
      .from(chatThreadEngines)
      .where(eq(chatThreadEngines.rootId, fbRoot));
    expect(fbEngine?.engine).toBe('digger');
    const fbTurn = await mustClaim({ runnerId: 'rnr_both', engines: ['hermes', 'digger'] });
    expect(fbTurn.dispatch.engine).toBe('digger');
    await complete(fbTurn, { outcome: 'done' });

    // Claude own sign-in with api_key also runs on Digger (full parity).
    const logins = providerLogins(t.services);
    const readableSpy = vi.spyOn(logins, 'readable', 'get').mockReturnValue(true);
    const signInsSpy = vi.spyOn(logins, 'personSignIns').mockResolvedValue([
      {
        provider: 'claude',
        meta: { authMode: 'api_key', updatedAt: new Date().toISOString(), signal: null },
      } as never,
    ]);
    try {
      await say(IDS.mara, IDS.dmDusty, 'Uses Digger for api_key too', root);
      const apiKeyTurn = await mustClaim({ runnerId: 'rnr_both', engines: ['hermes', 'digger'] });
      expect(apiKeyTurn.dispatch.engine).toBe('digger');
      expect(apiKeyTurn.diggerStage).toBe('parity');
      await complete(apiKeyTurn, { outcome: 'done', providerSessionId: 'digger:apikey-ok' });
    } finally {
      readableSpy.mockRestore();
      signInsSpy.mockRestore();
    }
  });

  it('supports Digger on the AI gateway (Fusebox) form including cross-provider fallback to Codex', async () => {
    await clearQueuedDispatches();
    await setDiggerSwitch(false);

    // Connect fake Fusebox and switch Claude on through the gateway.
    const created = await apiCall(IDS.mara, 'POST', buildPath(api.connections.create.path, B), {
      catalogId: 'fusebox',
      scope: 'shared',
      signIn: 'token',
      fields: { url: `http://${FUSEBOX_HOST}:${fusebox.port}` },
      secret: fusebox.managementKey,
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const switched = await apiCall(IDS.mara, 'PUT', buildPath(api.burrows.setAiGateway.path, B), {
      claude: true,
    });
    expect(switched.status).toBe(200);

    const root = await say(IDS.mara, IDS.dmDusty, 'Digger over Fusebox gateway');
    const gwTurn = await mustClaim({ runnerId: 'rnr_both', engines: ['hermes', 'digger'] });
    expect(gwTurn.dispatch.engine).toBe('digger');
    expect(gwTurn.diggerStage).toBe('parity');
    expect(gwTurn.gateway).toMatchObject({ provider: 'claude', kind: 'fusebox' });
    await complete(gwTurn, { outcome: 'done', providerSessionId: 'digger:gw-sess-1' });

    // Even if own Claude sign-in is api_key, the gateway route stays on Digger.
    const logins = providerLogins(t.services);
    const readableSpy = vi.spyOn(logins, 'readable', 'get').mockReturnValue(true);
    const signInsSpy = vi.spyOn(logins, 'personSignIns').mockResolvedValue([
      {
        provider: 'claude',
        meta: { authMode: 'api_key', updatedAt: new Date().toISOString(), signal: null },
      } as never,
      {
        provider: 'codex',
        meta: { authMode: 'chatgpt', updatedAt: new Date().toISOString(), signal: null },
      } as never,
    ]);
    try {
      await say(IDS.mara, IDS.dmDusty, 'Gateway turn with api_key own login', root);
      const gwTurn2 = await mustClaim({ runnerId: 'rnr_both', engines: ['hermes', 'digger'] });
      expect(gwTurn2.dispatch.engine).toBe('digger');
      expect(gwTurn2.dispatch.providerSessionId).toBe('digger:gw-sess-1');
      expect(gwTurn2.gateway).toMatchObject({ provider: 'claude' });
      await complete(gwTurn2, { outcome: 'done', providerSessionId: 'digger:gw-sess-1' });

      // When Fusebox goes unreachable and only Codex (ChatGPT) is a subscription login, parity Digger
      // follows the server's cross-provider fallback onto ChatGPT on a fresh Digger session.
      const [conn] = await t.services.db
        .select({ id: burrows.aiGateway })
        .from(burrows)
        .where(eq(burrows.id, t.burrowId));
      expect(conn?.id?.claude).toBe(true);
      await t.services.db
        .update(burrows)
        .set({ aiGateway: { connectionId: 'con_missing_gateway', claude: true, codex: false } })
        .where(eq(burrows.id, t.burrowId));
      // A runner with gateway-only ChatGPT cannot borrow the person's sign-in as a fallback.
      await say(IDS.mara, IDS.dmDusty, 'No personal ChatGPT helper here', root);
      expect(await claim({ runnerId: 'rnr_gateway_only', engines: ['digger'] })).toBeNull();

      await say(IDS.mara, IDS.dmDusty, 'Falls back to codex on Digger', root);
      const fb = await mustClaim({ runnerId: 'rnr_both', engines: ['hermes', 'digger'] });
      expect(fb.dispatch.engine).toBe('digger');
      expect(fb.diggerStage).toBe('parity');
      expect(fb.dispatch.providerSessionId).toBeNull();
      expect(fb.gatewayFallback).toMatchObject({ from: 'claude', code: 'gateway.missing' });
      await complete(fb, { outcome: 'done', providerSessionId: 'digger:gw-codex-fb' });
    } finally {
      readableSpy.mockRestore();
      signInsSpy.mockRestore();
      // Clear gateway so later tests run on own Claude plan.
      await t.services.db.update(burrows).set({ aiGateway: null }).where(eq(burrows.id, t.burrowId));
    }
  });

  it('resumes Digger sessions across tool-list changes, falls back cleanly to Hermes, and respects ClaimBody.engines', async () => {
    await clearQueuedDispatches();
    await setDiggerSwitch(true);

    const root = await say(IDS.mara, IDS.dmDusty, 'First Digger question about backups');
    // Register a Digger runner first, then check that a Hermes-only runner leaves the Digger turn for it.
    await claim({
      runnerId: 'rnr_digger_live',
      providers: ['claude'],
      engines: ['hermes', 'digger'],
      waitMs: 0,
    });
    // Queue another Digger thread to test Hermes-only skipping when a Digger runner is connected.
    const root2 = await say(IDS.mara, IDS.dmDusty, 'Second Digger thread');
    expect(await claim({ runnerId: 'rnr_hermes_only', providers: ['claude'], waitMs: 0 })).toBeNull();

    // Digger runner claims the second thread (first was already claimed above).
    const first = await mustClaim({
      runnerId: 'rnr_digger_live',
      providers: ['claude'],
      engines: ['hermes', 'digger'],
    });
    expect(first.dispatch.engine).toBe('digger');
    expect(first.dispatch.threadRootId).toBe(root2);
    // Complete the first thread's turn too (which was claimed by the first `claim` call above).
    const [root1Dispatch] = await t.services.db
      .select()
      .from(dispatches)
      .where(eq(dispatches.threadRootId, root));
    if (root1Dispatch && root1Dispatch.state === 'claimed') {
      await t.services.runtime.finalize(root1Dispatch.id, {
        outcome: 'done',
        providerSessionId: 'digger:sess-root1',
      });
    }
    await complete(first, { outcome: 'done', providerSessionId: 'digger:sess-root2' });

    // Adding a new tool (servedTools mismatch) does NOT reset a Digger session.
    await t.services.db
      .update(dispatches)
      .set({ servedTools: ['post_message'] })
      .where(eq(dispatches.id, first.dispatch.id));
    await say(IDS.mara, IDS.dmDusty, 'Follow-up after new tool added', root2);
    const resumed = await mustClaim({
      runnerId: 'rnr_digger_live',
      providers: ['claude'],
      engines: ['hermes', 'digger'],
    });
    expect(resumed.dispatch.engine).toBe('digger');
    expect(resumed.dispatch.providerSessionId).toBe('digger:sess-root2');
    expect(resumed.session).toMatchObject({ resumed: true });
    expect(resumed.thread?.replies.map((m) => m.text)).toEqual(['Follow-up after new tool added']);
    // Cross-engine session report on a Digger dispatch is ignored.
    await beat(resumed, 'hermes:wrong-engine');
    const [afterWrongBeat] = await t.services.db
      .select()
      .from(dispatches)
      .where(eq(dispatches.id, resumed.dispatch.id));
    expect(afterWrongBeat?.providerSessionId).toBe('digger:sess-root2');
    await complete(resumed, { outcome: 'done', providerSessionId: 'digger:sess-root2' });

    // When only a Hermes-only runner is connected (e.g. WHOMBAT_DIGGER=0), turns fall back to Hermes with a
    // fresh Hermes session and full thread window.
    (t.services.runtime as unknown as { runners: Map<string, unknown> }).runners.clear();
    await say(IDS.mara, IDS.dmDusty, 'After falling back to Hermes-only runner', root2);
    const fbOff = await mustClaim({
      runnerId: 'rnr_hermes_only',
      providers: ['claude'],
      engines: ['hermes'],
    });
    expect(fbOff.dispatch.engine).toBe('hermes');
    expect(fbOff.dispatch.providerSessionId).toBeNull();
    expect(fbOff.session).toMatchObject({ resumed: false });
    expect(shownText(fbOff)).toContain('Second Digger thread');
    expect(shownText(fbOff)).toContain('After falling back to Hermes-only runner');
    // Digger thread stays readable through the API.
    const threadView = await apiCall(
      IDS.mara,
      'GET',
      buildPath(api.messages.thread.path, { ...B, messageId: root2 }),
    );
    expect(threadView.status).toBe(200);
    await complete(fbOff, { outcome: 'done', providerSessionId: 'hermes:after-off' });

    // When a Digger runner returns, it does NOT resume the stale pre-Hermes `digger:sess-root2`: starts fresh Digger!
    await say(IDS.mara, IDS.dmDusty, 'Back on Digger after Hermes turn', root2);
    const backOn = await mustClaim({
      runnerId: 'rnr_digger_live',
      providers: ['claude'],
      engines: ['hermes', 'digger'],
    });
    expect(backOn.dispatch.engine).toBe('digger');
    expect(backOn.dispatch.providerSessionId).toBeNull();
    expect(backOn.session).toMatchObject({ resumed: false });
    expect(shownText(backOn)).toContain('After falling back to Hermes-only runner');
    await complete(backOn, { outcome: 'done', providerSessionId: 'digger:sess-root2-fresh' });

    // Moving the Digger thread onto Codex (e.g. changing the thread's runtime or agent default) continues on Digger
    // and resumes the thread's canonical Digger session seamlessly.
    await t.services.db
      .insert(chatThreadRuntimes)
      .values({
        rootId: root2,
        burrowId: t.burrowId,
        conversationId: IDS.dmDusty,
        runtime: { provider: 'codex' },
        setById: IDS.mara,
        setAt: t.services.clock(),
      })
      .onConflictDoUpdate({
        target: chatThreadRuntimes.rootId,
        set: { runtime: { provider: 'codex' }, setAt: t.services.clock() },
      });
    await say(IDS.mara, IDS.dmDusty, 'Now answer on Codex', root2);
    const onCodex = await mustClaim({
      runnerId: 'rnr_digger_live',
      providers: ['claude', 'codex'],
      engines: ['hermes', 'digger'],
    });
    expect(onCodex.dispatch.engine).toBe('digger');
    expect(onCodex.dispatch.providerSessionId).toBe('digger:sess-root2-fresh');
    expect(onCodex.session).toMatchObject({ resumed: true });
    expect(shownText(onCodex)).not.toContain('Back on Digger after Hermes turn');
    expect(shownText(onCodex)).toContain('Now answer on Codex');
    await complete(onCodex, { outcome: 'done', providerSessionId: 'digger:sess-root2-fresh' });

    // When NO connected runner runs Digger, a Hermes-only runner falls back and claims a Digger turn on Hermes.
    await t.services.db.delete(chatThreadRuntimes).where(eq(chatThreadRuntimes.rootId, root2));
    // Clear all Digger-capable runners so only rnr_hermes_only is connected.
    (t.services.runtime as unknown as { runners: Map<string, unknown> }).runners.clear();
    await say(IDS.mara, IDS.dmDusty, 'No digger runner available', root);
    const noDiggerRunner = await mustClaim({
      runnerId: 'rnr_hermes_only',
      providers: ['claude'],
      waitMs: 500,
    });
    expect(noDiggerRunner.dispatch.engine).toBe('hermes');
    expect(noDiggerRunner.dispatch.providerSessionId).toBeNull();
    expect(noDiggerRunner.session).toMatchObject({ resumed: false });
    expect(shownText(noDiggerRunner)).toContain('First Digger question about backups');
    await complete(noDiggerRunner, { outcome: 'done', providerSessionId: 'hermes:no-digger-runner' });
  });

  it('never automatically retries a final refusal on its first attempt, nor by hand', async () => {
    await clearQueuedDispatches();
    await setDiggerSwitch(true);

    const root = await say(IDS.mara, IDS.dmDusty, 'Retry and refusal test');
    const first = await mustClaim({
      runnerId: 'rnr_retry',
      providers: ['claude'],
      engines: ['hermes', 'digger'],
    });
    expect(first.dispatch.engine).toBe('digger');
    await complete(first, { outcome: 'done', providerSessionId: 'digger:sess-before-refusal' });

    // The next turn ends with a final refusal (write record says a write may have happened):
    // server MUST end immediately on attempt 1 (state: 'failed', no automatic retry), post the refusal,
    // and disallow dispatches.retry.
    await say(IDS.mara, IDS.dmDusty, 'Write-uncertainty refusal turn', root);
    const refused = await mustClaim({
      runnerId: 'rnr_retry',
      providers: ['claude'],
      engines: ['hermes', 'digger'],
    });
    expect(refused.dispatch.engine).toBe('digger');
    expect(refused.dispatch.attempts).toBe(1);
    const refusalText =
      'I stopped before retrying because a change may already have run before the crash. Check it before asking again.';
    await complete(refused, {
      outcome: 'failed',
      error: 'digger_write_uncertain',
      refusal: refusalText,
      failure: { code: 'refused' },
    });

    const [failedRow] = await t.services.db
      .select()
      .from(dispatches)
      .where(eq(dispatches.id, refused.dispatch.id));
    expect(failedRow).toMatchObject({
      state: 'failed',
      attempts: 1,
      engine: 'digger',
      failure: { code: 'refused', reason: refusalText },
    });
    expect(failedRow?.finishedAt).not.toBeNull();
    // No second dispatch was automatically queued.
    const queuedForThread = await t.services.db
      .select()
      .from(dispatches)
      .where(and(eq(dispatches.threadRootId, root), eq(dispatches.state, 'queued')));
    expect(queuedForThread).toHaveLength(0);

    // The refusal message was posted in the thread with a turn_failed card carrying the refusal.
    const [cardMsg] = await t.services.db
      .select()
      .from(messages)
      .where(eq(messages.id, failedRow?.failure?.messageId as string));
    expect(cardMsg?.text).toBe(refusalText);
    expect(cardMsg?.card).toMatchObject({ kind: 'turn_failed', code: 'refused', reason: refusalText });

    // Manual Try again is also rejected for `refused`.
    const retryRes = await apiCall(
      IDS.mara,
      'POST',
      buildPath(api.dispatches.retry.path, { ...B, dispatchId: refused.dispatch.id }),
    );
    expect(retryRes.status).toBe(409);
  });

  it('forgets Digger sessions on delete, edit and restore, removing files and calling warm-copy hook', async () => {
    await clearQueuedDispatches();
    await setDiggerSwitch(true);
    forgottenWarm.length = 0;

    // 1. Deleting a Digger thread forgets its session, removes digger/sessions/<id>.jsonl + digger/writes/<dispatchId>.jsonl,
    // and notifies the warm-copy hook.
    const delRoot = await say(IDS.mara, IDS.dmDusty, 'Thread to delete');
    const delTurn = await mustClaim({
      runnerId: 'rnr_del',
      providers: ['claude'],
      engines: ['hermes', 'digger'],
    });
    expect(delTurn.dispatch.engine).toBe('digger');
    await complete(delTurn, { outcome: 'done', providerSessionId: 'digger:del-sess' });
    const delFiles = writeDiggerSessionFiles('del-sess', [delTurn.dispatch.id]);

    expect((await t.commit(IDS.mara, deleteMessage, { messageId: delRoot })).status).toBe('ok');
    await t.services.background.settle();
    await home.idle();
    await waitFor(() => !existsSync(delFiles.sessionPath), 5_000, 'digger session log deleted');
    expect(existsSync(delFiles.writePaths[0] as string)).toBe(false);
    expect(forgottenWarm).toContain('del-sess');

    const [dropRow] = await t.services.db
      .select()
      .from(hermesSessionDrops)
      .where(and(eq(hermesSessionDrops.home, 'person'), eq(hermesSessionDrops.sessionId, 'digger:del-sess')));
    expect(dropRow?.dispatchIds).toContain(delTurn.dispatch.id);
    expect(dropRow?.handedAt).not.toBeNull();

    // 2. Editing a message in a Digger thread forgets the session and ignores late reports for it.
    const editRoot = await say(IDS.mara, IDS.dmDusty, 'Original question');
    const editTurn = await mustClaim({
      runnerId: 'rnr_del',
      providers: ['claude'],
      engines: ['hermes', 'digger'],
    });
    await beat(editTurn, 'digger:edit-sess');
    const editFiles = writeDiggerSessionFiles('edit-sess', [editTurn.dispatch.id]);
    expect(
      (await t.commit(IDS.mara, editMessage, { messageId: editRoot, text: 'Edited question' })).status,
    ).toBe('ok');
    await complete(editTurn, { outcome: 'done', providerSessionId: 'digger:edit-sess' });
    const [afterLate] = await t.services.db
      .select()
      .from(dispatches)
      .where(eq(dispatches.id, editTurn.dispatch.id));
    expect(afterLate?.providerSessionId).toBeNull();
    await t.services.background.settle();
    await home.idle();
    await waitFor(() => !existsSync(editFiles.sessionPath), 5_000, 'edited digger session deleted');
    expect(existsSync(editFiles.writePaths[0] as string)).toBe(false);

    // 3. After a backup restore brings back files of a forgotten Digger session, housekeeping deletes them again.
    const restoredFiles = writeDiggerSessionFiles('del-sess', [delTurn.dispatch.id]);
    await t.services.pipeline.transactAccount(async (tx, session) => {
      await hermesHomeRestored(tx, 'person');
      kickHermesHousekeeping(session, { home: 'person' });
    });
    await hermesHousekeeping(t.services).run();
    await home.idle();
    await waitFor(
      () => !existsSync(restoredFiles.sessionPath),
      5_000,
      'restored forgotten digger session deleted',
    );
    expect(existsSync(restoredFiles.writePaths[0] as string)).toBe(false);
  });

  it.each<{ providers: AgentProvider[] }>([{ providers: ['claude'] }, { providers: ['claude', 'codex'] }])(
    'sweeps own ChatGPT turns when Digger alone advertises $providers',
    async ({ providers }) => {
      await clearQueuedDispatches();
      await setDiggerSwitch(false);

      // Clear all previous runners so ONLY a Digger-only runner is connected.
      (t.services.runtime as unknown as { runners: Map<string, unknown> }).runners.clear();
      // Register Digger-only runner and set server startedAt in the past so sweepUnrunnable does not defer.
      await claim({ runnerId: 'rnr_digger_only', providers, engines: ['digger'], waitMs: 0 });
      (t.services.runtime as unknown as { startedAt: number }).startedAt = 0;

      // Queue an older Codex automation turn (unrunnable for a runner without the ChatGPT helper) and a newer Claude turn:
      // the Digger-only runner skips the Codex turn and claims the Claude turn.
      const codexId = newId('dispatch');
      const oldTime = new Date(t.services.clock().getTime() - 60_000);
      await t.services.db.insert(dispatches).values({
        id: codexId,
        burrowId: t.burrowId,
        agentId: IDS.dusty,
        trigger: 'automation',
        mode: 'reply',
        conversationId: IDS.billing,
        threadRootId: null,
        runtime: { provider: 'codex' },
        state: 'queued',
        onBehalfOfAccountId: ownerAccountId,
        createdAt: oldTime,
      });
      const diggerRoot = await say(IDS.mara, IDS.dmDusty, 'Digger-only runner can take this');
      const claimed = await mustClaim({
        runnerId: 'rnr_digger_only',
        providers,
        engines: ['digger'],
      });
      expect(claimed.dispatch.threadRootId).toBe(diggerRoot);
      expect(claimed.dispatch.engine).toBe('digger');
      await complete(claimed, { outcome: 'done', providerSessionId: 'digger:only-runner' });

      // Digger-only runner cannot claim the Codex automation turn; sweepUnrunnable answers it as unrunnable.
      expect(
        await claim({ runnerId: 'rnr_digger_only', providers, engines: ['digger'], waitMs: 0 }),
      ).toBeNull();
      await t.services.runtime.sweepUnrunnable();
      const [codexRow] = await t.services.db.select().from(dispatches).where(eq(dispatches.id, codexId));
      expect(codexRow).toMatchObject({ state: 'failed', error: 'unrunnable:provider' });
    },
  );

  it('gives a personal ChatGPT turn to Digger alone once its runner says ChatGPT is ready there', async () => {
    await clearQueuedDispatches();
    (t.services.runtime as unknown as { runners: Map<string, unknown> }).runners.clear();
    const runnerId = 'rnr_digger_chatgpt';
    t.services.runtime.seen(runnerId, {
      status: {
        hermes: { ready: false, version: null, problem: 'missing', detail: null },
        digger: { ready: true, problem: null, detail: null },
        providers: [{ provider: 'codex', state: 'ready', version: 'Digger', detail: null }],
        checkedAt: new Date().toISOString(),
      },
    });
    const codexId = newId('dispatch');
    await t.services.db.insert(dispatches).values({
      id: codexId,
      burrowId: t.burrowId,
      agentId: IDS.dusty,
      trigger: 'automation',
      mode: 'reply',
      conversationId: IDS.billing,
      threadRootId: null,
      runtime: { provider: 'codex' },
      state: 'queued',
      onBehalfOfAccountId: ownerAccountId,
      createdAt: t.services.clock(),
    });
    const turn = await mustClaim({ runnerId, providers: ['codex', 'local'], engines: ['digger'] });
    expect(turn.dispatch).toMatchObject({ id: codexId, engine: 'digger' });
    expect(turn.gateway).toBeNull();
    await complete(turn, { outcome: 'done' });
  });

  it('leaves personal Claude turns for a runner with Claude Code when a different burrow uses the gateway', async () => {
    await clearQueuedDispatches();
    (t.services.runtime as unknown as { runners: Map<string, unknown> }).runners.clear();
    const runnerId = 'rnr_claude_gateway';
    t.services.runtime.seen(runnerId, {
      status: {
        hermes: { ready: true, version: '0.22.5', problem: null, detail: null },
        providers: [{ provider: 'claude', state: 'missing', version: null, detail: 'Missing Claude Code' }],
        checkedAt: new Date().toISOString(),
      },
    });
    const root = await say(IDS.mara, IDS.dmDusty, 'A personal Claude turn');
    expect(await claim({ runnerId, providers: ['claude'], engines: ['hermes'] })).toBeNull();
    const turn = await mustClaim({ runnerId: 'rnr_cli', providers: ['claude'], engines: ['hermes'] });
    expect(turn.dispatch.threadRootId).toBe(root);
    await complete(turn, { outcome: 'done' });
  });

  it('handles 529 retry backoff and limits, 429 usage_limit honest failure, and multi-session Clear chats with late-report suppression', async () => {
    await clearQueuedDispatches();
    await setDiggerSwitch(true);
    forgottenWarm.length = 0;

    // Seed a Digger thread to verify retry backoff + maxAttempts + honest failure codes.
    const root = await say(IDS.mara, IDS.dmDusty, 'Rate limit and overload handling');
    const first = await mustClaim({
      runnerId: 'rnr_rl',
      providers: ['claude'],
      engines: ['hermes', 'digger'],
    });
    expect(first.dispatch.engine).toBe('digger');
    await complete(first, { outcome: 'done', providerSessionId: 'digger:rl-sess-1' });

    // 1. Transient 529 overloaded: Attempt 1 requeues with notBefore > now keeping the Digger session;
    // Attempt 2 hits maxAttempts and ends honestly with failure.code = 'provider' (no 3rd attempt).
    await say(IDS.mara, IDS.dmDusty, 'Trigger 529 overload', root);
    const over1 = await mustClaim({
      runnerId: 'rnr_rl',
      providers: ['claude'],
      engines: ['hermes', 'digger'],
    });
    expect(over1.dispatch.providerSessionId).toBe('digger:rl-sess-1');
    const beforeFail = t.services.clock().getTime();
    await complete(over1, {
      outcome: 'failed',
      error: 'Anthropic API overloaded (529): Overloaded',
      failure: { code: 'provider' },
    });
    const [afterOver1] = await t.services.db
      .select()
      .from(dispatches)
      .where(eq(dispatches.id, over1.dispatch.id));
    expect(afterOver1).toMatchObject({
      state: 'queued',
      attempts: 1,
      engine: 'digger',
      providerSessionId: 'digger:rl-sess-1',
    });
    expect(afterOver1?.notBefore && afterOver1.notBefore.getTime() > beforeFail).toBe(true);

    await t.services.db
      .update(dispatches)
      .set({ notBefore: null })
      .where(eq(dispatches.id, over1.dispatch.id));
    const over2 = await mustClaim({
      runnerId: 'rnr_rl',
      providers: ['claude'],
      engines: ['hermes', 'digger'],
    });
    expect(over2.dispatch.id).toBe(over1.dispatch.id);
    expect(over2.dispatch.attempts).toBe(2);
    expect(over2.dispatch.providerSessionId).toBe('digger:rl-sess-1');
    await complete(over2, {
      outcome: 'failed',
      error: 'Anthropic API overloaded (529): Overloaded',
      failure: { code: 'provider' },
    });
    const [afterOver2] = await t.services.db
      .select()
      .from(dispatches)
      .where(eq(dispatches.id, over1.dispatch.id));
    expect(afterOver2).toMatchObject({
      state: 'failed',
      attempts: 2,
      failure: { code: 'provider' },
    });
    expect(afterOver2?.finishedAt).not.toBeNull();

    // 2. Quota / Fusebox 429 (`usage_limit` with resetsAt beyond retryBackoffMs): does NOT retry immediately
    // on the same dispatch, reports honest `usage_limit` + `resetsAt`.
    await say(IDS.mara, IDS.dmDusty, 'Trigger 429 quota limit', root);
    const limit1 = await mustClaim({
      runnerId: 'rnr_rl',
      providers: ['claude'],
      engines: ['hermes', 'digger'],
    });
    const resetsAt = new Date(t.services.clock().getTime() + 15 * 60_000).toISOString();
    await complete(limit1, {
      outcome: 'failed',
      error: `Claude plan limit reached until ${resetsAt}.`,
      failure: { code: 'usage_limit', resetsAt },
    });
    const [afterLimit] = await t.services.db
      .select()
      .from(dispatches)
      .where(eq(dispatches.id, limit1.dispatch.id));
    expect(afterLimit).toMatchObject({
      state: 'failed',
      attempts: 1,
      failure: { code: 'usage_limit', resetsAt },
    });
    expect(afterLimit?.finishedAt).not.toBeNull();

    // 3. Clear chats forgets EVERY top-level Digger session (removing files & notifying warm-copy hook),
    // ignores late progress & complete reports for a forgotten in-flight session, and preserves thread sessions.
    await clearQueuedDispatches();
    const threadKeepFiles = writeDiggerSessionFiles('rl-sess-1', [first.dispatch.id]);
    const topMsgId = await say(IDS.mara, IDS.dmDusty, 'Top-level message before clear');
    expect(topMsgId).toBeTruthy();
    const inflightTurn = await mustClaim({
      runnerId: 'rnr_rl',
      providers: ['claude'],
      engines: ['hermes', 'digger'],
    });
    // Mark this in-flight dispatch as top-level (no threadRootId) and report its Digger session.
    await t.services.db
      .update(dispatches)
      .set({ threadRootId: null })
      .where(eq(dispatches.id, inflightTurn.dispatch.id));
    await beat(inflightTurn, 'digger:clear-inflight');
    const inflightFiles = writeDiggerSessionFiles('clear-inflight', [inflightTurn.dispatch.id]);

    const extraTopId = newId('dispatch');
    await t.services.db.insert(dispatches).values({
      id: extraTopId,
      burrowId: t.burrowId,
      agentId: IDS.dusty,
      trigger: 'dm',
      mode: 'reply',
      engine: 'digger',
      conversationId: IDS.dmDusty,
      threadRootId: null,
      state: 'done',
      onBehalfOfAccountId: ownerAccountId,
      providerSessionId: 'digger:clear-older',
      claimedAt: t.services.clock(),
      finishedAt: t.services.clock(),
      createdAt: t.services.clock(),
    });
    const olderFiles = writeDiggerSessionFiles('clear-older', [extraTopId]);

    expect((await t.commit(IDS.mara, clearChat, { room: 'chat' })).status).toBe('ok');

    // Late progress beat AND late complete report for the forgotten top-level session must both be ignored!
    await beat(inflightTurn, 'digger:clear-inflight');
    await complete(inflightTurn, { outcome: 'done', providerSessionId: 'digger:clear-inflight' });
    const [inflightRow] = await t.services.db
      .select()
      .from(dispatches)
      .where(eq(dispatches.id, inflightTurn.dispatch.id));
    expect(inflightRow?.providerSessionId).toBeNull();

    await t.services.background.settle();
    await home.idle();
    await waitFor(
      () => !existsSync(inflightFiles.sessionPath) && !existsSync(olderFiles.sessionPath),
      5_000,
      'all cleared top-level digger sessions deleted',
    );
    expect(existsSync(inflightFiles.writePaths[0] as string)).toBe(false);
    expect(existsSync(olderFiles.writePaths[0] as string)).toBe(false);
    expect(forgottenWarm).toContain('clear-inflight');
    expect(forgottenWarm).toContain('clear-older');
    // Thread session was NOT cleared by Clear chats.
    expect(existsSync(threadKeepFiles.sessionPath)).toBe(true);
  });
});
