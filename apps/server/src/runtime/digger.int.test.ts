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
import { and, eq } from 'drizzle-orm';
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

  it('stores engine per thread apart from model choice; old Hermes threads stay Hermes, new threads start on Digger', async () => {
    await clearQueuedDispatches();
    await setDiggerSwitch(false);

    const oldRoot = await say(IDS.mara, IDS.dmDusty, 'Started while Digger was off');
    const oldTurn = await mustClaim({ runnerId: 'rnr_both', engines: ['hermes', 'digger'] });
    expect(oldTurn.dispatch.engine).toBe('hermes');
    await complete(oldTurn, { outcome: 'done', providerSessionId: 'hermes:old-thread' });

    await setDiggerSwitch(true);

    // Reply in the pre-existing thread stays on Hermes.
    await say(IDS.mara, IDS.dmDusty, 'Follow-up in old thread', oldRoot);
    const oldReply = await mustClaim({ runnerId: 'rnr_both', engines: ['hermes', 'digger'] });
    expect(oldReply.dispatch.engine).toBe('hermes');
    expect(oldReply.dispatch.providerSessionId).toBe('hermes:old-thread');
    await complete(oldReply, { outcome: 'done', providerSessionId: 'hermes:old-thread' });

    // New private Chat thread via chats.start starts with engine digger.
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

  it('enforces the pilot boundary on every excluded kind even in a Digger thread or with setting on', async () => {
    await clearQueuedDispatches();
    await setDiggerSwitch(true);

    // Open a Digger thread first.
    const root = await say(IDS.mara, IDS.dmDusty, 'Owner Digger thread for boundary checks');
    const first = await mustClaim({ runnerId: 'rnr_both', engines: ['hermes', 'digger'] });
    expect(first.dispatch.engine).toBe('digger');
    await complete(first, { outcome: 'done', providerSessionId: 'digger:boundary-sess' });

    // Create a run started by that Digger turn so we also verify previousSessionForRun skips `digger:`.
    const runId = newId('run');
    await t.services.db.insert(runs).values({
      id: runId,
      burrowId: t.burrowId,
      number: 9901,
      agentId: IDS.dusty,
      title: 'Boundary run',
      branch: 'feat/boundary',
      repoId: 'rep_billing',
      status: 'live',
      askedById: IDS.mara,
      conversationId: IDS.dmDusty,
      dispatchId: first.dispatch.id,
      startedAt: t.services.clock(),
    });

    // Helper to insert a queued dispatch directly in the Digger thread and verify it claims as Hermes.
    const checkHermesOnly = async (label: string, values: Partial<typeof dispatches.$inferInsert>) => {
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
      expect(claimed.dispatch.engine, label).toBe('hermes');
      expect(claimed.dispatch.providerSessionId, `${label} must not resume digger:`).toBeNull();
      await complete(claimed, { outcome: 'done' });
    };

    await checkHermesOnly('run turn', { mode: 'run', trigger: 'run_control', runId });
    await checkHermesOnly('automation', { trigger: 'automation' });
    await checkHermesOnly('schedule', { trigger: 'schedule', scheduleId: 'sch_boundary' });
    const checkHermesClaimOne = async (label: string, values: Partial<typeof dispatches.$inferInsert>) => {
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
      expect(claimed, label).toMatchObject({ id, engine: 'hermes', providerSessionId: null });
      await t.services.runtime.finalize(id, { outcome: 'done' });
    };

    await checkHermesOnly('outsiders turn', { onBehalfOfAccountId: null });
    await checkHermesClaimOne('feedback assessment', { trigger: 'feedback', onBehalfOfAccountId: null });
    await checkHermesOnly('looks ahead', { trigger: 'ahead' });
    await checkHermesOnly('update note', { trigger: 'update_note' });
    await checkHermesClaimOne('search answer', {
      mode: 'answer',
      trigger: 'search',
      search: { answerId: 'ans_boundary', query: 'x', scope: 'all' } as never,
    });
    await checkHermesOnly('capped turn', { capped: true });
    await checkHermesOnly('codex provider', { runtime: { provider: 'codex' } });
    await checkHermesOnly('local provider', { runtime: { provider: 'local' } });

    // Channel with members (not private Chat) stays on Hermes.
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
    expect(chanEngine).toBeUndefined();
    const chanTurn = await mustClaim({ runnerId: 'rnr_both', engines: ['hermes', 'digger'] });
    expect(chanTurn.dispatch.engine).toBe('hermes');
    await complete(chanTurn, { outcome: 'done' });

    // Feedback room stays on Hermes.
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
    expect(fbEngine).toBeUndefined();
    const fbTurn = await mustClaim({ runnerId: 'rnr_both', engines: ['hermes', 'digger'] });
    expect(fbTurn.dispatch.engine).toBe('hermes');
    await complete(fbTurn, { outcome: 'done' });

    // Claude own sign-in with api_key (when gateway is off) falls back to Hermes.
    const logins = providerLogins(t.services);
    const readableSpy = vi.spyOn(logins, 'readable', 'get').mockReturnValue(true);
    const signInsSpy = vi.spyOn(logins, 'personSignIns').mockResolvedValue([
      {
        provider: 'claude',
        meta: { authMode: 'api_key', updatedAt: new Date().toISOString(), signal: null },
      } as never,
    ]);
    try {
      await say(IDS.mara, IDS.dmDusty, 'Should use Hermes for api_key', root);
      const apiKeyTurn = await mustClaim({ runnerId: 'rnr_both', engines: ['hermes', 'digger'] });
      expect(apiKeyTurn.dispatch.engine).toBe('hermes');
      expect(apiKeyTurn.dispatch.providerSessionId).toBeNull();
      expect(apiKeyTurn.session).toMatchObject({ resumed: false });
      await complete(apiKeyTurn, { outcome: 'done', providerSessionId: 'hermes:apikey-fallback' });
    } finally {
      readableSpy.mockRestore();
      signInsSpy.mockRestore();
    }
  });

  it('supports Digger on the AI gateway (Fusebox) form and refuses cross-provider fallback to Codex', async () => {
    await clearQueuedDispatches();
    await setDiggerSwitch(true);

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

      // If Fusebox goes unreachable and only Codex (ChatGPT) is a subscription login, a Digger thread MUST NOT
      // fall back to Codex: the gateway claim refuses instead.
      const [conn] = await t.services.db
        .select({ id: burrows.aiGateway })
        .from(burrows)
        .where(eq(burrows.id, t.burrowId));
      expect(conn?.id?.claude).toBe(true);
      await t.services.db
        .update(burrows)
        .set({ aiGateway: { connectionId: 'con_missing_gateway', claude: true, codex: false } })
        .where(eq(burrows.id, t.burrowId));
      await say(IDS.mara, IDS.dmDusty, 'Must not fall back to codex', root);
      const claimed = await claim({ runnerId: 'rnr_both', engines: ['hermes', 'digger'], waitMs: 50 });
      expect(claimed).toBeNull();
      const [failed] = await t.services.db
        .select()
        .from(dispatches)
        .where(and(eq(dispatches.threadRootId, root), eq(dispatches.state, 'failed')));
      expect(failed?.error).toBe('gateway.missing');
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

    // Turning diggerNewChats off falls back to Hermes with a fresh Hermes session and full thread window.
    await setDiggerSwitch(false);
    await say(IDS.mara, IDS.dmDusty, 'After switch turned off', root2);
    const fbOff = await mustClaim({
      runnerId: 'rnr_digger_live',
      providers: ['claude'],
      engines: ['hermes', 'digger'],
    });
    expect(fbOff.dispatch.engine).toBe('hermes');
    expect(fbOff.dispatch.providerSessionId).toBeNull();
    expect(fbOff.session).toMatchObject({ resumed: false });
    expect(shownText(fbOff)).toContain('Second Digger thread');
    expect(shownText(fbOff)).toContain('After switch turned off');
    // Digger thread stays readable through the API while the setting is off.
    const threadView = await apiCall(
      IDS.mara,
      'GET',
      buildPath(api.messages.thread.path, { ...B, messageId: root2 }),
    );
    expect(threadView.status).toBe(200);
    await complete(fbOff, { outcome: 'done', providerSessionId: 'hermes:after-off' });

    // Turning diggerNewChats back on does NOT resume the stale pre-Hermes `digger:sess-root2`: starts fresh Digger!
    await setDiggerSwitch(true);
    await say(IDS.mara, IDS.dmDusty, 'Back on Digger after Hermes turn', root2);
    const backOn = await mustClaim({
      runnerId: 'rnr_digger_live',
      providers: ['claude'],
      engines: ['hermes', 'digger'],
    });
    expect(backOn.dispatch.engine).toBe('digger');
    expect(backOn.dispatch.providerSessionId).toBeNull();
    expect(backOn.session).toMatchObject({ resumed: false });
    expect(shownText(backOn)).toContain('After switch turned off');
    await complete(backOn, { outcome: 'done', providerSessionId: 'digger:sess-root2-fresh' });

    // Moving the Digger thread onto Codex (e.g. changing the thread's runtime or agent default) continues it on a
    // fresh Hermes session with its window.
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
    expect(onCodex.dispatch.engine).toBe('hermes');
    expect(onCodex.dispatch.providerSessionId).toBeNull();
    expect(onCodex.session).toMatchObject({ resumed: false });
    expect(shownText(onCodex)).toContain('Back on Digger after Hermes turn');
    await complete(onCodex, { outcome: 'done', providerSessionId: 'hermes:codex-turn' });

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

  it('keeps Digger session on retry and never automatically retries a final refusal', async () => {
    await clearQueuedDispatches();
    await setDiggerSwitch(true);

    const root = await say(IDS.mara, IDS.dmDusty, 'Retry and refusal test');
    const first = await mustClaim({
      runnerId: 'rnr_retry',
      providers: ['claude'],
      engines: ['hermes', 'digger'],
    });
    expect(first.dispatch.engine).toBe('digger');
    await complete(first, { outcome: 'done', providerSessionId: 'digger:sess-keep-on-retry' });

    // Second turn resumes `digger:sess-keep-on-retry`, then fails transiently: server MUST keep providerSessionId!
    await say(IDS.mara, IDS.dmDusty, 'Transient failure turn', root);
    const second = await mustClaim({
      runnerId: 'rnr_retry',
      providers: ['claude'],
      engines: ['hermes', 'digger'],
    });
    expect(second.dispatch.engine).toBe('digger');
    expect(second.dispatch.providerSessionId).toBe('digger:sess-keep-on-retry');
    await complete(second, { outcome: 'failed', error: 'connection reset by peer' });

    const [requeued] = await t.services.db
      .select()
      .from(dispatches)
      .where(eq(dispatches.id, second.dispatch.id));
    expect(requeued).toMatchObject({
      state: 'queued',
      engine: 'digger',
      providerSessionId: 'digger:sess-keep-on-retry',
    });

    await t.services.db
      .update(dispatches)
      .set({ notBefore: null })
      .where(eq(dispatches.id, second.dispatch.id));
    const retry = await mustClaim({
      runnerId: 'rnr_retry',
      providers: ['claude'],
      engines: ['hermes', 'digger'],
    });
    expect(retry.dispatch.id).toBe(second.dispatch.id);
    expect(retry.dispatch.engine).toBe('digger');
    expect(retry.dispatch.providerSessionId).toBe('digger:sess-keep-on-retry');
    await complete(retry, { outcome: 'done', providerSessionId: 'digger:sess-keep-on-retry' });

    // Third turn ends with a final refusal (write record says a write may have happened):
    // server MUST end immediately on attempt 1 (state: 'failed', no automatic retry), post the refusal,
    // and disallow dispatches.retry.
    await say(IDS.mara, IDS.dmDusty, 'Write-uncertainty refusal turn', root);
    const third = await mustClaim({
      runnerId: 'rnr_retry',
      providers: ['claude'],
      engines: ['hermes', 'digger'],
    });
    expect(third.dispatch.engine).toBe('digger');
    expect(third.dispatch.attempts).toBe(1);
    const refusalText =
      'I stopped before retrying because a change may already have run before the crash. Check it before asking again.';
    await complete(third, {
      outcome: 'failed',
      error: 'digger_write_uncertain',
      refusal: refusalText,
      failure: { code: 'refused' },
    });

    const [failedRow] = await t.services.db
      .select()
      .from(dispatches)
      .where(eq(dispatches.id, third.dispatch.id));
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
      buildPath(api.dispatches.retry.path, { ...B, dispatchId: third.dispatch.id }),
    );
    expect(retryRes.status).toBe(409);
  });

  it('forgets Digger sessions on delete, edit, Clear chats and restore, removing files and calling warm-copy hook', async () => {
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

    // 3. Clear chats forgets top-level Digger sessions too.
    const topId = newId('dispatch');
    await t.services.db.insert(dispatches).values({
      id: topId,
      burrowId: t.burrowId,
      agentId: IDS.dusty,
      trigger: 'dm',
      mode: 'reply',
      engine: 'digger',
      conversationId: IDS.dmDusty,
      threadRootId: null,
      state: 'done',
      onBehalfOfAccountId: ownerAccountId,
      providerSessionId: 'digger:top-clear',
      claimedAt: t.services.clock(),
      finishedAt: t.services.clock(),
      createdAt: t.services.clock(),
    });
    const topFiles = writeDiggerSessionFiles('top-clear', [topId]);
    expect((await t.commit(IDS.mara, clearChat, { room: 'chat' })).status).toBe('ok');
    await t.services.background.settle();
    await home.idle();
    await waitFor(() => !existsSync(topFiles.sessionPath), 5_000, 'cleared top-level digger session deleted');
    expect(existsSync(topFiles.writePaths[0] as string)).toBe(false);

    // 4. After a backup restore brings back files of a forgotten Digger session, housekeeping deletes them again.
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

  it('handles Digger-only runners and marks unrunnable Hermes turns in sweepUnrunnable', async () => {
    await clearQueuedDispatches();
    await setDiggerSwitch(true);

    // Clear all previous runners so ONLY a Digger-only runner is connected.
    (t.services.runtime as unknown as { runners: Map<string, unknown> }).runners.clear();
    // Register Digger-only runner and set server startedAt in the past so sweepUnrunnable does not defer.
    await claim({ runnerId: 'rnr_digger_only', providers: ['claude'], engines: ['digger'], waitMs: 0 });
    (t.services.runtime as unknown as { startedAt: number }).startedAt = 0;

    // Queue an older Hermes turn (automation in another room) and a newer Digger turn: Digger-only runner skips
    // the Hermes turn and claims the Digger turn.
    const autoId = newId('dispatch');
    const oldTime = new Date(t.services.clock().getTime() - 60_000);
    await t.services.db.insert(dispatches).values({
      id: autoId,
      burrowId: t.burrowId,
      agentId: IDS.dusty,
      trigger: 'automation',
      mode: 'reply',
      conversationId: IDS.billing,
      threadRootId: null,
      state: 'queued',
      onBehalfOfAccountId: ownerAccountId,
      createdAt: oldTime,
    });
    const diggerRoot = await say(IDS.mara, IDS.dmDusty, 'Digger-only runner can take this');
    const claimed = await mustClaim({
      runnerId: 'rnr_digger_only',
      providers: ['claude'],
      engines: ['digger'],
    });
    expect(claimed.dispatch.threadRootId).toBe(diggerRoot);
    expect(claimed.dispatch.engine).toBe('digger');
    await complete(claimed, { outcome: 'done', providerSessionId: 'digger:only-runner' });

    // Digger-only runner cannot claim the Hermes automation turn; sweepUnrunnable answers it as unrunnable:engine. The
    // runtime runs the same check by itself (a queued turn's timer, the sweep), and on a slow machine it may have
    // answered first: how the turn ended counts, not which call ended it.
    expect(
      await claim({ runnerId: 'rnr_digger_only', providers: ['claude'], engines: ['digger'], waitMs: 0 }),
    ).toBeNull();
    await t.services.runtime.sweepUnrunnable();
    const [autoRow] = await t.services.db.select().from(dispatches).where(eq(dispatches.id, autoId));
    expect(autoRow).toMatchObject({ state: 'failed', error: 'unrunnable:engine' });
  });

  it('handles 529 retry backoff and limits, 429 usage_limit honest failure, provider.uncertain_write refusal, and multi-session Clear chats with late-report suppression', async () => {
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

    // 3. Real crash on Attempt 1 followed by `provider.uncertain_write` refusal on Attempt 2:
    // ends as final refusal (`code: 'refused'`), never auto-retries, and blocks manual retry with 409.
    await clearQueuedDispatches();
    await say(IDS.mara, IDS.dmDusty, 'Crash then uncertain write refusal', root);
    const crash1 = await mustClaim({
      runnerId: 'rnr_rl',
      providers: ['claude'],
      engines: ['hermes', 'digger'],
    });
    await complete(crash1, { outcome: 'failed', error: 'SIGKILL mid-write' });
    await t.services.db
      .update(dispatches)
      .set({ notBefore: null })
      .where(eq(dispatches.id, crash1.dispatch.id));
    const crash2 = await mustClaim({
      runnerId: 'rnr_rl',
      providers: ['claude'],
      engines: ['hermes', 'digger'],
    });
    expect(crash2.dispatch.attempts).toBe(2);
    const uncertainRefusal =
      'I stopped before retrying because a change may or may not have completed before the crash.';
    await complete(crash2, {
      outcome: 'failed',
      error: 'provider.uncertain_write',
      refusal: uncertainRefusal,
      failure: { code: 'refused' },
    });
    const [afterUncertain] = await t.services.db
      .select()
      .from(dispatches)
      .where(eq(dispatches.id, crash1.dispatch.id));
    expect(afterUncertain).toMatchObject({
      state: 'failed',
      error: 'provider.uncertain_write',
      failure: { code: 'refused', reason: uncertainRefusal },
    });
    const manualRetry = await apiCall(
      IDS.mara,
      'POST',
      buildPath(api.dispatches.retry.path, { ...B, dispatchId: crash1.dispatch.id }),
    );
    expect(manualRetry.status).toBe(409);

    // 4. Clear chats forgets EVERY top-level Digger session (removing files & notifying warm-copy hook),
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
