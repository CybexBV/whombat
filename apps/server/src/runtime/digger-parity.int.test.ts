/**
 * Digger parity boundary integration tests against real Postgres (throwaway database):
 * needs Postgres for the `0056_digger_all_turns` migration (`burrows.digger_all_turns`), `chat_thread_engines`
 * stickiness across rooms, transactional claim locking and `outsidersTurnsInFlight` serialization,
 * `previousSessionForRun` engine matching, stalled-run wake-ups, and AI gateway cross-provider fallback.
 */
import { mkdirSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scriptedHermesLauncher } from '@whombat/agent-runtime/testing/hermes';
import {
  type AgentEngine,
  type AgentProvider,
  api,
  buildPath,
  type DispatchContext,
  newId,
  runnerApi,
} from '@whombat/core';
import { HermesHomeService } from '@whombat/runner';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { startChat } from '../chats/commands';
import { setDiggerAllTurns, setDiggerNewChats } from '../commands/burrows';
import { sendMessage } from '../commands/messages';
import {
  burrows,
  chatThreadEngines,
  chatThreadRuntimes,
  conversations,
  dispatches,
  events,
  principals,
  runs,
  vaultNetworks,
} from '../db/schema/index';
import { useHermesHome } from '../hermes-home/service';
import { providerLogins } from '../managed/providers/service';
import { IDS } from '../seed/test-world';
import { FakeFusebox } from '../test/fusebox';
import { useTestServer } from '../test/harness';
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
const FUSEBOX_HOST = 'fusebox-parity.example.com';
const FUSEBOX_IP = '10.100.93.10';

let ownerAccountId = '';

beforeAll(async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wb-digger-parity-'));
  const root = join(dir, 'root');
  mkdirSync(root, { mode: 0o700 });
  const home = new HermesHomeService({
    root,
    bin: await scriptedHermesLauncher(dir),
  });
  useHermesHome(t.services, home);
  ownerAccountId = (await accountOf(t.services, IDS.mara)) as string;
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
    id: 'vnw_digger_parity_fusebox',
    cidr: '10.100.93.0/24',
    ports: [fusebox.port],
    note: 'Fake Fusebox for Digger parity tests',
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

async function setSwitches(opts: { diggerNewChats?: boolean; diggerAllTurns?: boolean }) {
  if (opts.diggerNewChats !== undefined) {
    const res = await t.commit(IDS.mara, setDiggerNewChats, { diggerNewChats: opts.diggerNewChats });
    expect(res.status).toBe('ok');
  }
  if (opts.diggerAllTurns !== undefined) {
    const res = await t.commit(IDS.mara, setDiggerAllTurns, { diggerAllTurns: opts.diggerAllTurns });
    expect(res.status).toBe('ok');
  }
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
      runnerId: opts.runnerId ?? 'rnr_parity',
      providers: opts.providers ?? ['claude', 'codex', 'local'],
      ...(opts.engines ? { engines: opts.engines } : { engines: ['hermes', 'digger'] }),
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
  body: { outcome: 'done' | 'failed' | 'cancelled'; providerSessionId?: string },
  runnerId = ctx.dispatch.runnerId ?? 'rnr_parity',
) {
  const res = await t.api.inject({
    method: 'POST',
    url: `/internal/runner/dispatches/${ctx.dispatch.id}/complete`,
    headers: RUNNER_AUTH,
    payload: { runnerId, attempt: ctx.dispatch.attempts, ...body },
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

const shownText = (ctx: DispatchContext) => [
  ...ctx.window.map((m) => m.text),
  ...(ctx.thread ? [ctx.thread.root.text, ...ctx.thread.replies.map((m) => m.text)] : []),
];

describe('Digger parity boundary (diggerAllTurns)', () => {
  it('exposes diggerAllTurns (default off), toggles via API with signed audit events, and implies new private chats start on Digger', async () => {
    await clearQueuedDispatches();
    await setSwitches({ diggerNewChats: false, diggerAllTurns: false });

    const got = await apiCall(IDS.mara, 'GET', buildPath(api.burrows.get.path, B));
    expect(got.status).toBe(200);
    expect((got.body.burrow as { diggerAllTurns?: boolean }).diggerAllTurns).toBe(false);

    const path = buildPath(api.burrows.setDiggerAllTurns.path, B);
    const noop = await apiCall(IDS.mara, 'PUT', path, { diggerAllTurns: false });
    expect(noop.status).toBe(200);
    expect(noop.body).toMatchObject({ burrow: { diggerAllTurns: false }, eventId: null });

    const on = await apiCall(IDS.mara, 'PUT', path, { diggerAllTurns: true });
    expect(on.status).toBe(200);
    expect(on.body).toMatchObject({ burrow: { diggerAllTurns: true } });
    expect(on.body.eventId).toBeTruthy();

    const [ev] = await t.services.db
      .select()
      .from(events)
      .where(eq(events.id, on.body.eventId as string));
    expect(ev).toMatchObject({
      type: 'burrow.digger_all_turns_changed',
      kind: 'System',
      payload: { diggerAllTurns: true },
    });

    // With diggerAllTurns on and diggerNewChats still off, new private Chat threads start on Digger (parity stage).
    const started = await t.commit(IDS.mara, startChat, { text: 'Private chat under diggerAllTurns' });
    expect(started.status).toBe('ok');
    const rootId = started.status === 'ok' ? (started.result.messageId as string) : '';
    const [engineRow] = await t.services.db
      .select()
      .from(chatThreadEngines)
      .where(eq(chatThreadEngines.rootId, rootId));
    expect(engineRow?.engine).toBe('digger');

    const turn = await mustClaim();
    expect(turn.dispatch.engine).toBe('digger');
    expect(turn.diggerStage).toBe('parity');
    await complete(turn, { outcome: 'done', providerSessionId: 'digger:all-turns-private' });

    const off = await apiCall(IDS.mara, 'PUT', path, { diggerAllTurns: false });
    expect(off.status).toBe(200);
    expect(off.body).toMatchObject({ burrow: { diggerAllTurns: false } });
    expect(off.body.eventId).toBeTruthy();
  });

  it('silently moves existing Hermes threads (private Chat and channels) onto Digger, runs capped turns on Digger, and falls back to Hermes when only a Hermes runner is connected', async () => {
    await clearQueuedDispatches();
    await setSwitches({ diggerNewChats: false, diggerAllTurns: false });

    // Create a channel shared with members.
    const chanId = newId('conversation');
    await t.services.db.insert(conversations).values({
      id: chanId,
      burrowId: t.burrowId,
      kind: 'channel',
      title: 'Parity Channel',
      slug: 'parity-channel-test',
      createdAt: t.services.clock(),
    });

    // 1. Pre-existing threads that previously ran on Hermes (simulated via a Hermes-only runner).
    (t.services.runtime as unknown as { runners: Map<string, unknown> }).runners.clear();
    const oldPrivateRoot = await say(IDS.mara, IDS.dmDusty, 'Old private Hermes thread');
    const oldPrivateTurn = await mustClaim({ runnerId: 'rnr_hermes_legacy', engines: ['hermes'] });
    expect(oldPrivateTurn.dispatch.engine).toBe('hermes');
    await complete(oldPrivateTurn, { outcome: 'done', providerSessionId: 'hermes:old-priv' });

    const oldChanRoot = await say(IDS.mara, chanId, '@Dusty old channel Hermes thread');
    const oldChanTurn = await mustClaim({ runnerId: 'rnr_hermes_legacy', engines: ['hermes'] });
    expect(oldChanTurn.dispatch.engine).toBe('hermes');
    await complete(oldChanTurn, { outcome: 'done', providerSessionId: 'hermes:old-chan' });

    // 2. Next turn with a Digger-capable runner silently switches both pre-existing Hermes threads onto Digger
    //    on fresh Digger sessions seeded with the full conversation window (even with legacy switches off).
    await say(IDS.mara, IDS.dmDusty, 'Follow-up in old private thread', oldPrivateRoot);
    const oldPrivReply = await mustClaim();
    expect(oldPrivReply.dispatch.engine).toBe('digger');
    expect(oldPrivReply.diggerStage).toBe('parity');
    expect(oldPrivReply.dispatch.providerSessionId).toBeNull();
    expect(oldPrivReply.session).toMatchObject({ resumed: false });
    expect(shownText(oldPrivReply)).toContain('Old private Hermes thread');
    expect(shownText(oldPrivReply)).toContain('Follow-up in old private thread');
    await complete(oldPrivReply, { outcome: 'done', providerSessionId: 'digger:migrated-priv' });

    await say(IDS.mara, chanId, '@Dusty follow-up in old channel thread', oldChanRoot);
    const oldChanReply = await mustClaim();
    expect(oldChanReply.dispatch.engine).toBe('digger');
    expect(oldChanReply.diggerStage).toBe('parity');
    expect(oldChanReply.dispatch.providerSessionId).toBeNull();
    expect(oldChanReply.session).toMatchObject({ resumed: false });
    expect(shownText(oldChanReply)).toContain('@Dusty old channel Hermes thread');
    await complete(oldChanReply, { outcome: 'done', providerSessionId: 'digger:migrated-chan' });

    // New channel thread starts on Digger.
    const newChanRoot = await say(IDS.mara, chanId, '@Dusty new channel thread on Digger');
    const [chanEngine] = await t.services.db
      .select()
      .from(chatThreadEngines)
      .where(eq(chatThreadEngines.rootId, newChanRoot));
    expect(chanEngine?.engine).toBe('digger');

    const newChanTurn = await mustClaim();
    expect(newChanTurn.dispatch.engine).toBe('digger');
    expect(newChanTurn.diggerStage).toBe('parity');
    await complete(newChanTurn, { outcome: 'done', providerSessionId: 'digger:chan-sess-1' });

    // Capped member turn in that channel thread also runs on Digger (with its own separate Digger session).
    const cappedDispatchId = newId('dispatch');
    await t.services.db.insert(dispatches).values({
      id: cappedDispatchId,
      burrowId: t.burrowId,
      agentId: IDS.dusty,
      trigger: 'mention',
      mode: 'reply',
      conversationId: chanId,
      threadRootId: newChanRoot,
      state: 'queued',
      // Made as the server makes every turn now: where it came from is known (not the desk).
      fromDesk: false,
      onBehalfOfAccountId: ownerAccountId,
      capped: true,
      createdAt: t.services.clock(),
    });
    const cappedTurn = await mustClaim();
    expect(cappedTurn.dispatch.id).toBe(cappedDispatchId);
    expect(cappedTurn.dispatch.engine).toBe('digger');
    expect(cappedTurn.diggerStage).toBe('parity');
    expect(cappedTurn.dispatch.providerSessionId).toBeNull();
    await complete(cappedTurn, { outcome: 'done', providerSessionId: 'digger:chan-capped-1' });

    // 3. When no Digger runner is connected (e.g. WHOMBAT_DIGGER=0), turns fall back cleanly to dormant Hermes
    //    on a fresh Hermes session with the full thread window.
    (t.services.runtime as unknown as { runners: Map<string, unknown> }).runners.clear();
    await say(IDS.mara, chanId, '@Dusty channel with Hermes-only fallback runner', newChanRoot);
    const chanFallback = await mustClaim({ runnerId: 'rnr_hermes_fb', engines: ['hermes'] });
    expect(chanFallback.dispatch.engine).toBe('hermes');
    expect(chanFallback.diggerStage).toBeUndefined();
    expect(chanFallback.dispatch.providerSessionId).toBeNull();
    expect(chanFallback.session).toMatchObject({ resumed: false });
    expect(shownText(chanFallback)).toContain('@Dusty new channel thread on Digger');
    expect(shownText(chanFallback)).toContain('@Dusty channel with Hermes-only fallback runner');
    await complete(chanFallback, { outcome: 'done', providerSessionId: 'hermes:chan-fb' });
  });

  it('runs every widened kind (runs with resume/approvals/stalled wake-up, automations, schedules, Feedback, Looks ahead, update notes, search, Looks) on Digger by default and falls back to Hermes when only Hermes is connected', async () => {
    await clearQueuedDispatches();
    await setSwitches({ diggerNewChats: false, diggerAllTurns: false });

    // --- Runs: start, approval resume, stalled-run wake-up, and mid-run Hermes fallback ---
    const runId = newId('run');
    await t.services.db.insert(runs).values({
      id: runId,
      burrowId: t.burrowId,
      // A number of its own each try: a retried test finds the row its first try made.
      number: 9000 + Math.floor(Math.random() * 900),
      agentId: IDS.dusty,
      title: 'Parity Digger run',
      branch: 'feat/digger-parity',
      repoId: 'rep_billing',
      status: 'live',
      askedById: IDS.mara,
      conversationId: IDS.dmDusty,
      startedAt: t.services.clock(),
    });

    const queueAndClaim = async (
      values: Partial<typeof dispatches.$inferInsert>,
      claimOpts: { runnerId?: string; engines?: AgentEngine[] } = {},
    ) => {
      const id = newId('dispatch');
      await t.services.db.insert(dispatches).values({
        id,
        burrowId: t.burrowId,
        agentId: IDS.dusty,
        trigger: 'dm',
        mode: 'reply',
        conversationId: IDS.dmDusty,
        state: 'queued',
        // Made as the server makes every turn now: where it came from is known (not the desk).
        fromDesk: false,
        onBehalfOfAccountId: ownerAccountId,
        createdAt: t.services.clock(),
        ...values,
      });
      const ctx = await mustClaim(claimOpts);
      expect(ctx.dispatch.id).toBe(id);
      return ctx;
    };

    const run1 = await queueAndClaim({ mode: 'run', trigger: 'run_control', runId });
    expect(run1.dispatch.engine).toBe('digger');
    expect(run1.diggerStage).toBe('parity');
    expect(run1.dispatch.providerSessionId).toBeNull();
    await complete(run1, { outcome: 'done', providerSessionId: 'digger:run-sess-1' });

    // Approval granted resumes the run's digger: session.
    const runApproval = await queueAndClaim({ mode: 'run', trigger: 'approval_granted', runId });
    expect(runApproval.dispatch.engine).toBe('digger');
    expect(runApproval.diggerStage).toBe('parity');
    expect(runApproval.dispatch.providerSessionId).toBe('digger:run-sess-1');
    await complete(runApproval, { outcome: 'done', providerSessionId: 'digger:run-sess-1' });

    // Stalled-run wake-up resumes the run's digger: session and sets stalledRun: true.
    const stallAt = new Date(t.services.clock().getTime() - 1000);
    await t.services.db.update(runs).set({ stalledAt: stallAt }).where(eq(runs.id, runId));
    const runStalled = await queueAndClaim({ mode: 'run', trigger: 'run_control', runId });
    expect(runStalled.dispatch.engine).toBe('digger');
    expect(runStalled.diggerStage).toBe('parity');
    expect(runStalled.dispatch.providerSessionId).toBe('digger:run-sess-1');
    expect(runStalled.stalledRun).toBe(true);
    await complete(runStalled, { outcome: 'done', providerSessionId: 'digger:run-sess-1' });

    // When only a Hermes runner is connected mid-run, it falls back to a fresh Hermes session (never resumes digger:).
    (t.services.runtime as unknown as { runners: Map<string, unknown> }).runners.clear();
    const runOff = await queueAndClaim(
      { mode: 'run', trigger: 'run_control', runId },
      { runnerId: 'rnr_hermes_fb', engines: ['hermes'] },
    );
    expect(runOff.dispatch.engine).toBe('hermes');
    expect(runOff.dispatch.providerSessionId).toBeNull();
    await complete(runOff, { outcome: 'done', providerSessionId: 'hermes:run-fallback' });

    // --- Every standalone widened kind: Digger by default, Hermes when only a Hermes runner is connected ---
    const checkKind = async (
      label: string,
      values: Partial<typeof dispatches.$inferInsert>,
      viaClaimOne = false,
    ) => {
      for (const diggerRunner of [true, false]) {
        await clearQueuedDispatches();
        (t.services.runtime as unknown as { runners: Map<string, unknown> }).runners.clear();
        const id = newId('dispatch');
        await t.services.db.insert(dispatches).values({
          id,
          burrowId: t.burrowId,
          agentId: IDS.dusty,
          trigger: 'dm',
          mode: 'reply',
          conversationId: IDS.dmDusty,
          state: 'queued',
          // Made as the server makes every turn now: where it came from is known (not the desk).
          fromDesk: false,
          onBehalfOfAccountId: ownerAccountId,
          createdAt: t.services.clock(),
          ...values,
        });
        const expectedEngine: AgentEngine = diggerRunner ? 'digger' : 'hermes';
        const engines: AgentEngine[] = diggerRunner ? ['hermes', 'digger'] : ['hermes'];
        if (viaClaimOne) {
          const claimed = await t.services.runtime.claimOne(
            diggerRunner ? 'rnr_parity' : 'rnr_hermes_fb',
            ['claude', 'codex', 'local'],
            engines,
          );
          expect(claimed, `${label} (diggerRunner=${diggerRunner})`).toMatchObject({
            id,
            engine: expectedEngine,
          });
          await t.services.runtime.finalize(id, { outcome: 'done' });
        } else {
          const ctx = await mustClaim({
            runnerId: diggerRunner ? 'rnr_parity' : 'rnr_hermes_fb',
            engines,
          });
          expect(ctx.dispatch.id, `${label} (diggerRunner=${diggerRunner})`).toBe(id);
          expect(ctx.dispatch.engine, `${label} (diggerRunner=${diggerRunner})`).toBe(expectedEngine);
          expect(ctx.diggerStage, `${label} (diggerRunner=${diggerRunner})`).toBe(
            diggerRunner ? 'parity' : undefined,
          );
          if (values.onBehalfOfAccountId === null) expect(ctx.outside, label).toBe(true);
          await complete(ctx, { outcome: 'done' });
        }
      }
    };

    await checkKind('person automation', { trigger: 'automation' });
    await checkKind('outsider automation', { trigger: 'automation', onBehalfOfAccountId: null });
    await checkKind('schedule', { trigger: 'schedule', scheduleId: 'sch_parity_1' });
    await checkKind('feedback assessment', { trigger: 'feedback', onBehalfOfAccountId: null }, true);
    await checkKind('looks ahead', { trigger: 'ahead' });
    await checkKind('update note', { trigger: 'update_note' });
    await checkKind(
      'search answer',
      {
        mode: 'answer',
        trigger: 'search',
        search: { answerId: 'ans_parity', query: 'x', scope: 'all' } as never,
      },
      true,
    );
    await checkKind('look', { trigger: 'look' });

    // --- Outsiders' Digger turns serialize one at a time via outsidersTurnsInFlight ---
    await clearQueuedDispatches();
    await setSwitches({ diggerNewChats: false, diggerAllTurns: true });
    const out1Id = newId('dispatch');
    const out2Id = newId('dispatch');
    await t.services.db.insert(dispatches).values([
      {
        id: out1Id,
        burrowId: t.burrowId,
        agentId: IDS.dusty,
        trigger: 'automation',
        mode: 'reply',
        conversationId: IDS.dmDusty,
        state: 'queued',
        // Made as the server makes every turn now: where it came from is known (not the desk).
        fromDesk: false,
        onBehalfOfAccountId: null,
        createdAt: new Date(t.services.clock().getTime() - 2000),
      },
      {
        id: out2Id,
        burrowId: t.burrowId,
        agentId: IDS.dusty,
        trigger: 'automation',
        mode: 'reply',
        conversationId: IDS.dmDusty,
        state: 'queued',
        // Made as the server makes every turn now: where it came from is known (not the desk).
        fromDesk: false,
        onBehalfOfAccountId: null,
        createdAt: new Date(t.services.clock().getTime() - 1000),
      },
    ]);
    const out1 = await mustClaim();
    expect(out1.dispatch.id).toBe(out1Id);
    expect(out1.dispatch.engine).toBe('digger');
    expect(out1.outside).toBe(true);
    // While out1 is in flight, out2 MUST wait (not claimed concurrently).
    expect(await claim({ waitMs: 0 })).toBeNull();
    await complete(out1, { outcome: 'done' });
    // Once out1 completes, out2 is immediately claimed on Digger.
    const out2 = await mustClaim();
    expect(out2.dispatch.id).toBe(out2Id);
    expect(out2.dispatch.engine).toBe('digger');
    expect(out2.outside).toBe(true);
    await complete(out2, { outcome: 'done' });
  });

  it('allows every provider, API key, local model, gateway and cross-provider gateway fallback with diggerStage:parity', async () => {
    await clearQueuedDispatches();
    await setSwitches({ diggerNewChats: false, diggerAllTurns: true });

    const root = await say(IDS.mara, IDS.dmDusty, 'Multi-provider parity thread');
    const first = await mustClaim();
    expect(first.dispatch.engine).toBe('digger');
    expect(first.diggerStage).toBe('parity');
    await complete(first, { outcome: 'done', providerSessionId: 'digger:multi-1' });

    const setThreadProvider = async (provider: AgentProvider) => {
      await t.services.db
        .insert(chatThreadRuntimes)
        .values({
          rootId: root,
          burrowId: t.burrowId,
          conversationId: IDS.dmDusty,
          runtime: { provider },
          setById: IDS.mara,
          setAt: t.services.clock(),
        })
        .onConflictDoUpdate({
          target: chatThreadRuntimes.rootId,
          set: { runtime: { provider }, setAt: t.services.clock() },
        });
    };

    // 1. Claude API key runs on Digger in parity (whereas pilot kept it on Hermes).
    const logins = providerLogins(t.services);
    const readableSpy = vi.spyOn(logins, 'readable', 'get').mockReturnValue(true);
    const signInsSpy = vi.spyOn(logins, 'personSignIns').mockResolvedValue([
      {
        provider: 'claude',
        meta: { authMode: 'api_key', updatedAt: new Date().toISOString(), signal: null },
      } as never,
      {
        provider: 'codex',
        meta: { authMode: 'api_key', updatedAt: new Date().toISOString(), signal: null },
      } as never,
    ]);
    try {
      await setThreadProvider('claude');
      await say(IDS.mara, IDS.dmDusty, 'Claude API key turn', root);
      const claudeKey = await mustClaim();
      expect(claudeKey.dispatch.engine).toBe('digger');
      expect(claudeKey.diggerStage).toBe('parity');
      expect(claudeKey.agent.runtime.provider).toBe('claude');
      await complete(claudeKey, { outcome: 'done', providerSessionId: 'digger:multi-1' });

      // 2. ChatGPT (codex) API key / own plan runs on Digger.
      await setThreadProvider('codex');
      await say(IDS.mara, IDS.dmDusty, 'Codex turn on Digger', root);
      const codexTurn = await mustClaim();
      expect(codexTurn.dispatch.engine).toBe('digger');
      expect(codexTurn.diggerStage).toBe('parity');
      expect(codexTurn.agent.runtime.provider).toBe('codex');
      await complete(codexTurn, { outcome: 'done', providerSessionId: 'digger:codex-1' });

      // 3. Local model runs on Digger.
      await t.services.db
        .update(burrows)
        .set({
          localModel: {
            baseUrl: 'http://10.100.0.20:11434/v1',
            model: 'qwen2.5-coder:32b',
            label: null,
            check: null,
            updatedAt: t.services.clock().toISOString(),
          },
        })
        .where(eq(burrows.id, t.burrowId));
      await setThreadProvider('local');
      await say(IDS.mara, IDS.dmDusty, 'Local model turn on Digger', root);
      const localTurn = await mustClaim();
      expect(localTurn.dispatch.engine).toBe('digger');
      expect(localTurn.diggerStage).toBe('parity');
      expect(localTurn.agent.runtime.provider).toBe('local');
      expect(localTurn.localModel).toMatchObject({
        baseUrl: 'http://10.100.0.20:11434/v1',
        model: 'qwen2.5-coder:32b',
      });
      await complete(localTurn, { outcome: 'done', providerSessionId: 'digger:local-1' });

      // 4. Fusebox AI gateway works on both Claude and ChatGPT (codex) in parity.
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
        codex: true,
      });
      expect(switched.status).toBe(200);

      await setThreadProvider('claude');
      await say(IDS.mara, IDS.dmDusty, 'Claude over Fusebox in parity', root);
      const claudeGw = await mustClaim();
      expect(claudeGw.dispatch.engine).toBe('digger');
      expect(claudeGw.diggerStage).toBe('parity');
      expect(claudeGw.gateway).toMatchObject({ provider: 'claude', kind: 'fusebox' });
      expect(claudeGw.gatewayFallback).toBeUndefined();
      await complete(claudeGw, { outcome: 'done', providerSessionId: 'digger:gw-claude' });

      await setThreadProvider('codex');
      await say(IDS.mara, IDS.dmDusty, 'Codex over Fusebox in parity', root);
      const codexGw = await mustClaim();
      expect(codexGw.dispatch.engine).toBe('digger');
      expect(codexGw.diggerStage).toBe('parity');
      expect(codexGw.gateway).toMatchObject({ provider: 'codex', kind: 'fusebox' });
      expect(codexGw.gatewayFallback).toBeUndefined();
      await complete(codexGw, { outcome: 'done', providerSessionId: 'digger:gw-codex' });

      // 5. Cross-provider AI gateway fallback: Claude gateway missing -> falls back to ChatGPT own plan on Digger!
      signInsSpy.mockResolvedValue([
        {
          provider: 'claude',
          meta: { authMode: 'api_key', updatedAt: new Date().toISOString(), signal: null },
        } as never,
        {
          provider: 'codex',
          meta: { authMode: 'chatgpt', updatedAt: new Date().toISOString(), signal: null },
        } as never,
      ]);
      await t.services.db
        .update(burrows)
        .set({ aiGateway: { connectionId: 'con_gone', claude: true, codex: true } })
        .where(eq(burrows.id, t.burrowId));

      await setThreadProvider('claude');
      await say(IDS.mara, IDS.dmDusty, 'Claude gateway missing -> fallback to codex on Digger', root);
      const fbToCodex = await mustClaim();
      expect(fbToCodex.dispatch.engine).toBe('digger');
      expect(fbToCodex.diggerStage).toBe('parity');
      expect(fbToCodex.agent.runtime.provider).toBe('codex');
      expect(fbToCodex.gateway).toBeFalsy();
      expect(fbToCodex.gatewayFallback).toMatchObject({ from: 'claude', code: 'gateway.missing' });
      await complete(fbToCodex, { outcome: 'done', providerSessionId: 'digger:fb-codex' });

      // 6. Reverse cross-provider AI gateway fallback: Codex gateway missing -> falls back to Claude own plan on Digger!
      signInsSpy.mockResolvedValue([
        {
          provider: 'claude',
          meta: { authMode: 'subscription_cli', updatedAt: new Date().toISOString(), signal: null },
        } as never,
      ]);
      await setThreadProvider('codex');
      await say(IDS.mara, IDS.dmDusty, 'Codex gateway missing -> fallback to claude on Digger', root);
      const fbToClaude = await mustClaim();
      expect(fbToClaude.dispatch.engine).toBe('digger');
      expect(fbToClaude.diggerStage).toBe('parity');
      expect(fbToClaude.agent.runtime.provider).toBe('claude');
      expect(fbToClaude.gateway).toBeFalsy();
      expect(fbToClaude.gatewayFallback).toMatchObject({ from: 'codex', code: 'gateway.missing' });
      await complete(fbToClaude, { outcome: 'done', providerSessionId: 'digger:fb-claude' });
    } finally {
      readableSpy.mockRestore();
      signInsSpy.mockRestore();
      await t.services.db
        .update(burrows)
        .set({ aiGateway: null, localModel: null })
        .where(eq(burrows.id, t.burrowId));
      await t.services.db.delete(chatThreadRuntimes).where(eq(chatThreadRuntimes.rootId, root));
    }
  });
});
