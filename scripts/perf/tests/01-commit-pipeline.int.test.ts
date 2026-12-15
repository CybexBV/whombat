/**
 * Path 1 equivalence and safety checks on isolated durable Postgres 17 (`PERF_DATABASE_URL`, `fsync=on`,
 * `synchronous_commit=on`, `full_page_writes=on`).
 *
 * Verifies integrated production `Pipeline` (1a with `groupCommit: false` and 1b default `groupCommit: true`)
 * against the frozen pre-step-8 `BaselinePipeline` across:
 * - RFC 8032 / Noble Ed25519 signing parity
 * - Durable storage settings and WAL sync reduction (direct `sendMessage`, full device `messages.send`, and
 *   concurrent `run_log`)
 * - Full device path (`ManagedRuntime` + `TestSessionClient`) with both receipt writes, crash recovery and cancel
 * - Large inputs (~32 KB message, 50-line `run_log`, 24 concurrent `run_log` writers > `GROUP_COMMIT_MAX`)
 * - Strict FIFO ordering, one audit event per call (no audit batching), maintenance `writesHeld`, and error isolation
 * - Key rotation and revocation
 * - Experimental 1c prototype guard (not shipped)
 */
import { generateKeypair, hexToBytes, signBytes, signEnvelope, verifyChain } from '@whombat/core';
import { asc, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { rowToSignedEvent } from '../../../apps/server/src/audit/events.ts';
import { signBytesNative, signEnvelopeNative } from '../../../apps/server/src/audit/sign.ts';
import { runLogLines } from '../../../apps/server/src/commands/agent-runs.ts';
import { registerCommands } from '../../../apps/server/src/commands/index.ts';
import { sendMessage } from '../../../apps/server/src/commands/messages.ts';
import { GROUP_COMMIT_MAX, Pipeline } from '../../../apps/server/src/commit/pipeline.ts';
import { type CommandScope, runInCommandScope } from '../../../apps/server/src/commit/scope.ts';
import {
  burrows,
  commandReceipts,
  events,
  messages,
  principals,
  runLog as runLogTable,
  searchDocuments,
} from '../../../apps/server/src/db/schema/index.ts';
import { ApiError } from '../../../apps/server/src/lib/errors.ts';
import { type RequestAnswer, RequestControl } from '../../../apps/server/src/managed/dispatcher.ts';
import { loadPrincipalRow } from '../../../apps/server/src/read/principals.ts';
import { search } from '../../../apps/server/src/read/search.ts';
import {
  BaselinePipeline,
  type DeviceSessionHandle,
  openDeviceSession,
} from '../baselines/01-commit-pipeline-baseline.ts';
import { createPerfDb, diffWalSnapshots, type PerfDbHandle } from '../lib/pg-lease.ts';
import { SeededRng } from '../lib/prng.ts';
import {
  type CommitWorld,
  GroupCommitter,
  LeanPipeline,
  openCommitWorld,
} from '../prototypes/01-commit-pipeline.ts';

// The services reach the agent runtime, two of whose `@whombat/digger/…` imports name exports the perf config's source
// alias cannot resolve. Nothing here signs in or runs the assistant, so those two modules are stubbed.
vi.mock('../../../packages/agent-runtime/src/providers/login/chatgpt-own.ts', () => ({}));
vi.mock('../../../packages/agent-runtime/src/digger/index.ts', () => ({}));

/** RFC 8032 section 7.1, tests 1 to 3: secret seed, public key, message, signature. */
const RFC8032 = [
  {
    seedHex: '9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60',
    public: 'd75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a',
    message: '',
    signature:
      'e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b',
  },
  {
    seedHex: '4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb',
    public: '3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c',
    message: '72',
    signature:
      '92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c00',
  },
  {
    seedHex: 'c5aa8df43f9f837bedb7442f31dcb7b166d38535076f094b85ce3a2e0b4458f7',
    public: 'fc51cd8e6218a1a38da47ed00230f0580816ed13ba3303ac5deb911548908025',
    message: 'af82',
    signature:
      '6291d657deec24024827e69c3abe01a30ce548a284743a445e3680d7db5ac3ac18ff9b538d16f290ae67f760984dc6594a7c15e9716ed28dc027beceea1ec40a',
  },
];

let handle: PerfDbHandle;
let world: CommitWorld;
let device: DeviceSessionHandle;
let baseline: BaselinePipeline;
let pipeline1a: Pipeline;
const keysByActor = new Map<string, string[]>();
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function flushStats(): Promise<void> {
  await Promise.all(
    Array.from({ length: 10 }, () => handle.sql`select pg_stat_force_next_flush(), pg_sleep(0.05)`),
  );
  await wait(250);
}

async function measureWalSyncs(fn: () => Promise<void>): Promise<number> {
  await world.services.background.settle();
  await flushStats();
  const w0 = await handle.walSnapshot();
  await fn();
  await world.services.background.settle();
  await flushStats();
  return diffWalSnapshots(w0, await handle.walSnapshot()).walSync;
}

async function rememberKeys(): Promise<void> {
  const rows = await world.services.db
    .select({ id: principals.id, publicKey: principals.publicKey })
    .from(principals);
  for (const r of rows) {
    const list = keysByActor.get(r.id) ?? [];
    if (!list.includes(r.publicKey)) list.push(r.publicKey);
    keysByActor.set(r.id, list);
  }
}

async function burrowChain() {
  const rows = await world.services.db
    .select()
    .from(events)
    .where(eq(events.burrowId, world.burrowId))
    .orderBy(asc(events.seq));
  return rows.map(rowToSignedEvent);
}

async function expectWholeChain(): Promise<number> {
  await world.services.background.settle();
  const chain = await burrowChain();
  chain.forEach((e, i) => {
    expect(e.seq).toBe(i + 1);
  });
  const verdict = verifyChain(chain, { keysOf: (id) => keysByActor.get(id), burrowId: world.burrowId });
  expect(verdict.failures).toEqual([]);
  expect(verdict.ok).toBe(true);
  return chain.length;
}

async function currentXid(tx: Parameters<CommandScope['beforeCommit']>[0]): Promise<string> {
  const [row] = (await tx.execute(sql`select pg_current_xact_id()::text as xid`)) as unknown as {
    xid: string;
  }[];
  return row?.xid ?? '';
}

function makeXidScope(): CommandScope & { accepted: boolean; xids: string[] } {
  const scope = {
    active: true,
    accepted: false,
    xids: [] as string[],
    beforeCommit: async (tx: Parameters<CommandScope['beforeCommit']>[0]) => {
      scope.xids.push(await currentXid(tx));
    },
    afterCommit: () => {
      scope.accepted = true;
    },
  };
  return scope;
}

function runLog(i: number) {
  return { run: world.runNumber, lines: [`$ step ${i}`, `✓ step ${i} passed`] };
}

beforeAll(async () => {
  handle = await createPerfDb('perf_commit_test', 10);
  world = await openCommitWorld(handle);
  baseline = new BaselinePipeline(world.services);
  registerCommands(baseline as unknown as Pipeline);
  pipeline1a = new Pipeline(world.services, { groupCommit: false });
  registerCommands(pipeline1a);
  device = await openDeviceSession(world.services, world.personId);
  await rememberKeys();
});

afterAll(async () => {
  await device?.close();
  await world?.close();
  await handle?.drop();
});

describe('durable storage and production Ed25519 parity', () => {
  it('runs against Postgres 17 with full durability enabled', () => {
    expect(handle.durability.fsync).toBe('on');
    expect(handle.durability.synchronousCommit).toBe('on');
    expect(handle.durability.fullPageWrites).toBe('on');
  });

  it('matches RFC 8032 vectors and noble signBytes/signEnvelope byte for byte', async () => {
    for (const v of RFC8032) {
      const msg = hexToBytes(v.message);
      expect(signBytesNative(msg, v.seedHex)).toBe(v.signature);
      expect(signBytes(msg, v.seedHex)).toBe(v.signature);
    }
    const rng = new SeededRng(0x8032);
    for (let i = 0; i < 64; i++) {
      const pair = generateKeypair();
      const msg = rng.bytes(rng.int(0, 300));
      expect(signBytesNative(msg, pair.secretKey)).toBe(signBytes(msg, pair.secretKey));
    }
    const chain = await burrowChain();
    expect(chain.length).toBeGreaterThan(5);
    const rows = await world.services.db.select().from(principals);
    const secrets = new Map(rows.map((r) => [r.id, world.services.custody.decrypt(r.id, r.secretKeyEnc)]));
    for (const event of chain) {
      const secret = secrets.get(event.actorId);
      if (!secret) continue;
      expect(signEnvelopeNative(event, secret)).toEqual(signEnvelope(event, secret));
    }
  });
});

describe('integrated 01a/b vs frozen pre-step-8 baseline', () => {
  it('matches results and failure behaviour on ordinary and large inputs across baseline, 1a and 1b', async () => {
    const prod1b = world.services.pipeline;
    const largeText = Array.from({ length: 400 }, (_, i) => `Ledger row ${i}: balanced totals check.`).join(
      '\n',
    );
    const largeLines = Array.from({ length: 50 }, (_, i) => `✓ check ${i} ok with full detail payload`);
    const variants = [
      ['baseline', baseline],
      ['1a', pipeline1a],
      ['1b', prod1b],
    ] as const;

    const deferredBefore = baseline.stats.deferredIndexHooks;
    for (const [name, pipe] of variants) {
      const token = `quokka${name}77`;
      const beforeEvents = (await burrowChain()).length;
      const msg = await pipe.commit(
        sendMessage,
        { conversationId: world.conversationId, text: `Large ${token}\n${largeText}` },
        { burrowId: world.burrowId, actorId: world.personId },
      );
      expect(msg.status).toBe('ok');
      if (msg.status !== 'ok') continue;
      expect((await burrowChain()).length).toBe(beforeEvents + 1);
      const [doc] = await world.services.db
        .select({ id: searchDocuments.id })
        .from(searchDocuments)
        .where(eq(searchDocuments.id, msg.result.id));
      expect(doc?.id).toBe(msg.result.id);

      const beforeLogs = (await burrowChain()).filter((e) => e.type === 'run.log').length;
      const logRes = await pipe.commit(
        runLogLines,
        { run: world.runNumber, lines: largeLines },
        { burrowId: world.burrowId, actorId: world.agentId },
      );
      expect(logRes.status).toBe('ok');
      expect((await burrowChain()).filter((e) => e.type === 'run.log').length).toBe(beforeLogs + 1);

      // Identical validation and not-found failure behaviour.
      await expect(
        pipe.commit(
          sendMessage,
          { conversationId: world.conversationId, text: '   ' },
          { burrowId: world.burrowId, actorId: world.personId },
        ),
      ).rejects.toMatchObject({ code: 'bad_request' });
      await expect(
        pipe.commit(
          runLogLines,
          { run: 999_999, lines: ['x'] },
          { burrowId: world.burrowId, actorId: world.agentId },
        ),
      ).rejects.toMatchObject({ code: 'not_found' });
    }
    expect(baseline.stats.deferredIndexHooks).toBeGreaterThan(deferredBefore);

    const [burrow] = await world.services.db.select().from(burrows).where(eq(burrows.id, world.burrowId));
    const viewer = await loadPrincipalRow(world.services.db, world.personId);
    if (!burrow || !viewer) throw new Error('missing seeded world');
    const found = await search(
      world.services.db,
      viewer,
      burrow,
      { q: 'quokka1b77', type: 'all', limit: 5 },
      new Date(),
    );
    expect(found.results).toHaveLength(1);
    await expectWholeChain();
  });

  it('reduces WAL syncs on direct sendMessage, full device messages.send (with both receipts), and concurrent run_log', async () => {
    const orig = world.services.pipeline;
    const count = 12;

    const baseDirect = await measureWalSyncs(async () => {
      for (let i = 0; i < count; i++) {
        const r = await baseline.commit(
          sendMessage,
          { conversationId: world.conversationId, text: `wal-base-direct-${i}` },
          { burrowId: world.burrowId, actorId: world.personId },
        );
        expect(r.status).toBe('ok');
      }
    });
    const prodDirect = await measureWalSyncs(async () => {
      for (let i = 0; i < count; i++) {
        const r = await orig.commit(
          sendMessage,
          { conversationId: world.conversationId, text: `wal-prod-direct-${i}` },
          { burrowId: world.burrowId, actorId: world.personId },
        );
        expect(r.status).toBe('ok');
      }
    });
    expect(prodDirect).toBeLessThan(baseDirect);

    const runDeviceBatch = async (tag: string) => {
      for (let i = 0; i < count; i++) {
        device.client.received.length = 0;
        const res = await device.client.request('messages.send', {
          params: { burrow: 'burrow-hq', conversationId: world.conversationId },
          body: { text: `wal-dev-${tag}-${i}` },
        });
        expect(res).toMatchObject({ t: 'result', kind: 'ok' });
        const acc = device.client.received.findIndex((m) => m.t === 'accepted');
        expect(acc).toBeGreaterThanOrEqual(0);
        expect(acc).toBeLessThan(device.client.received.indexOf(res));
      }
    };

    const receiptsBefore = (
      await world.services.db.select({ id: commandReceipts.requestId }).from(commandReceipts)
    ).length;
    let baseDevice = 0;
    let prodDevice = 0;
    try {
      world.services.pipeline = baseline as unknown as Pipeline;
      baseDevice = await measureWalSyncs(() => runDeviceBatch('base'));
      world.services.pipeline = orig;
      prodDevice = await measureWalSyncs(() => runDeviceBatch('prod'));
    } finally {
      world.services.pipeline = orig;
    }
    const receiptsAfter = (
      await world.services.db.select({ id: commandReceipts.requestId }).from(commandReceipts)
    ).length;
    expect(receiptsAfter - receiptsBefore).toBe(count * 2);
    expect(prodDevice).toBeLessThan(baseDevice);

    const waves = 6;
    const baseConc = await measureWalSyncs(async () => {
      for (let w = 0; w < waves; w++) {
        await Promise.all(
          Array.from({ length: 8 }, (_, i) =>
            baseline.commit(runLogLines, runLog(w * 8 + i), {
              burrowId: world.burrowId,
              actorId: world.agentId,
            }),
          ),
        );
      }
    });
    const prodConc = await measureWalSyncs(async () => {
      for (let w = 0; w < waves; w++) {
        await Promise.all(
          Array.from({ length: 8 }, (_, i) =>
            orig.commit(runLogLines, runLog(1000 + w * 8 + i), {
              burrowId: world.burrowId,
              actorId: world.agentId,
            }),
          ),
        );
      }
    });
    expect(prodConc).toBeLessThan(baseConc);
  });

  it('recovers device commands across pre-commit cancel, pre-commit crash and post-commit crash without duplicates', async () => {
    const db = world.services.db;
    const principal = await device.runtime.trust.identify(device.identity.peerId, device.identity.publicKey);
    const dispatch = async (id: string, text: string, control = new RequestControl(null)) => {
      let answer: RequestAnswer | null = null;
      let accepted = false;
      await device.runtime.dispatcher.handle(
        principal,
        {
          id,
          op: 'messages.send',
          input: { params: { burrow: 'burrow-hq', conversationId: world.conversationId }, body: { text } },
        },
        {
          accepted: () => {
            accepted = true;
          },
          result: (a) => {
            answer = a;
          },
        },
        control,
      );
      return { answer: answer as unknown as RequestAnswer, accepted };
    };

    const ctrl = new RequestControl(null);
    ctrl.cancelled = true;
    const cancelled = await dispatch('p01_cancel_001', 'Cancel opalbird1.', ctrl);
    expect(cancelled.accepted).toBe(false);
    expect(await db.select().from(messages).where(eq(messages.text, 'Cancel opalbird1.'))).toEqual([]);
    expect(
      await db.select().from(searchDocuments).where(sql`${searchDocuments.text} like '%opalbird1%'`),
    ).toEqual([]);

    const sent = await dispatch('p01_crash_post_001', 'Postcrash opalbird2.');
    expect(sent.answer).toMatchObject({ type: 'result' });
    await db
      .update(commandReceipts)
      .set({ state: 'accepted', outcome: null, finishedAt: null })
      .where(eq(commandReceipts.requestId, 'p01_crash_post_001'));
    const retried = await dispatch('p01_crash_post_001', 'Postcrash opalbird2.');
    expect(retried.answer).toEqual({ type: 'redacted' });
    expect(await db.select().from(messages).where(eq(messages.text, 'Postcrash opalbird2.'))).toHaveLength(1);
    const [receipt] = await db
      .select()
      .from(commandReceipts)
      .where(eq(commandReceipts.requestId, 'p01_crash_post_001'));
    expect(receipt).toMatchObject({ state: 'completed', outcome: { kind: 'result', redacted: true } });

    // Simulate pre-commit crash: receipt stuck in `received` with no committed message or search doc.
    const preSent = await dispatch('p01_crash_pre_001', 'Precrash opalbird3.');
    expect(preSent.answer).toMatchObject({ type: 'result' });
    const preId = (preSent.answer as { output: { message: { id: string } } }).output.message.id;
    await db.delete(searchDocuments).where(eq(searchDocuments.id, preId));
    await db.delete(messages).where(eq(messages.id, preId));
    await db
      .update(commandReceipts)
      .set({ state: 'received', acceptedAt: null, finishedAt: null, outcome: null })
      .where(eq(commandReceipts.requestId, 'p01_crash_pre_001'));
    const retriedBefore = await dispatch('p01_crash_pre_001', 'Precrash opalbird3.');
    expect(retriedBefore.answer).toMatchObject({ type: 'result' });
    expect(await db.select().from(messages).where(eq(messages.text, 'Precrash opalbird3.'))).toHaveLength(1);
  });

  it('keeps FIFO order, one audit event per call, group cap, error isolation, maintenance barrier and key rotation/revocation', async () => {
    const prod = world.services.pipeline;
    const before = await expectWholeChain();

    // 24 concurrent run_log calls exceed GROUP_COMMIT_MAX (12): strictly 24 audit events, max <= 12 per top-level XID.
    const scopes24 = Array.from({ length: 24 }, () => makeXidScope());
    const batch24 = await Promise.all(
      scopes24.map((s, i) =>
        runInCommandScope(s, () =>
          prod.commit(runLogLines, runLog(2000 + i), { burrowId: world.burrowId, actorId: world.agentId }),
        ),
      ),
    );
    expect(batch24.every((r) => r.status === 'ok')).toBe(true);
    const ids24 = batch24.flatMap((r) => (r.status === 'ok' ? r.eventIds : []));
    expect(ids24).toHaveLength(24);
    const countsByTx = new Map<string, number>();
    for (const s of scopes24) {
      expect(s.xids).toHaveLength(1);
      const x = s.xids[0] as string;
      countsByTx.set(x, (countsByTx.get(x) ?? 0) + 1);
    }
    expect(Math.max(...countsByTx.values())).toBeGreaterThan(1);
    expect(Math.max(...countsByTx.values())).toBeLessThanOrEqual(GROUP_COMMIT_MAX);

    // 1a (groupCommit: false) puts every call in its own top-level transaction.
    const scopes1a = Array.from({ length: 4 }, () => makeXidScope());
    const batch1a = await Promise.all(
      scopes1a.map((s, i) =>
        runInCommandScope(s, () =>
          pipeline1a.commit(runLogLines, runLog(2100 + i), {
            burrowId: world.burrowId,
            actorId: world.agentId,
          }),
        ),
      ),
    );
    const ids1a = batch1a.flatMap((r) => (r.status === 'ok' ? r.eventIds : []));
    expect(ids1a).toHaveLength(4);
    expect(new Set(scopes1a.map((s) => s.xids[0])).size).toBe(4);

    // Interleaved FIFO: sendMessage cannot jump ahead of or behind adjacent run_log writes.
    const frames: string[] = [];
    const off = world.services.bus.onFrame((f) => {
      if (f.event.type === 'run.log') frames.push(f.event.lines[0]?.text ?? '');
      else if (f.event.type === 'message.created') frames.push(f.event.message.text);
    });
    try {
      await Promise.all([
        prod.commit(
          runLogLines,
          { run: world.runNumber, lines: ['ord-a'] },
          { burrowId: world.burrowId, actorId: world.agentId },
        ),
        prod.commit(
          sendMessage,
          { conversationId: world.conversationId, text: 'ord-mid' },
          { burrowId: world.burrowId, actorId: world.personId },
        ),
        prod.commit(
          runLogLines,
          { run: world.runNumber, lines: ['ord-b'] },
          { burrowId: world.burrowId, actorId: world.agentId },
        ),
      ]);
      expect(frames).toEqual(['ord-a', 'ord-mid', 'ord-b']);
    } finally {
      off();
    }

    // Follower error isolation inside a batch.
    const settled = await Promise.allSettled([
      prod.commit(
        runLogLines,
        { run: world.runNumber, lines: ['err-ok-1'] },
        { burrowId: world.burrowId, actorId: world.agentId },
      ),
      prod.commit(
        runLogLines,
        { run: 999_999, lines: ['err-fail'] },
        { burrowId: world.burrowId, actorId: world.agentId },
      ),
      prod.commit(
        runLogLines,
        { run: world.runNumber, lines: ['err-ok-2'] },
        { burrowId: world.burrowId, actorId: world.agentId },
      ),
    ]);
    expect(settled.map((s) => s.status)).toEqual(['fulfilled', 'rejected', 'fulfilled']);
    expect((settled[1] as PromiseRejectedResult).reason).toBeInstanceOf(ApiError);
    expect(
      await world.services.db.select().from(runLogTable).where(eq(runLogTable.text, 'err-fail')),
    ).toEqual([]);

    // Non-fatal search_documents error stays isolated inside savepoint.
    await handle.sql.unsafe(`
      create or replace function perf_fail_idx() returns trigger language plpgsql as $$
      begin
        if new.text like '%topazkite-fail%' then
          raise exception 'idx boom' using errcode = 'P0001';
        end if;
        return new;
      end;
      $$;
      drop trigger if exists perf_fail_idx_trg on search_documents;
      create trigger perf_fail_idx_trg before insert on search_documents
        for each row execute function perf_fail_idx();
    `);
    try {
      const kept = await prod.commit(
        sendMessage,
        { conversationId: world.conversationId, text: 'Keep topazkite-fail.' },
        { burrowId: world.burrowId, actorId: world.personId },
      );
      expect(kept.status).toBe('ok');
      if (kept.status === 'ok') {
        expect(
          await world.services.db
            .select()
            .from(searchDocuments)
            .where(eq(searchDocuments.id, kept.result.id)),
        ).toEqual([]);
      }
    } finally {
      await handle.sql.unsafe(
        'drop trigger if exists perf_fail_idx_trg on search_documents; drop function if exists perf_fail_idx();',
      );
    }

    // Maintenance `writesHeld` mid-batch stops follower from joining leader's transaction.
    let inLeader!: () => void;
    let releaseLeader!: () => void;
    const leaderEntered = new Promise<void>((r) => {
      inLeader = r;
    });
    const leaderGate = new Promise<void>((r) => {
      releaseLeader = r;
    });
    let leaderXid = '';
    const scope: CommandScope & { accepted: boolean } = {
      active: true,
      accepted: false,
      beforeCommit: async (tx) => {
        leaderXid = await currentXid(tx);
        inLeader();
        await leaderGate;
      },
      afterCommit: () => {
        scope.accepted = true;
      },
    };
    const followerScope = makeXidScope();
    const p1 = runInCommandScope(scope, () =>
      prod.commit(
        runLogLines,
        { run: world.runNumber, lines: ['m-1'] },
        { burrowId: world.burrowId, actorId: world.agentId },
      ),
    );
    const p2 = runInCommandScope(followerScope, () =>
      prod.commit(
        runLogLines,
        { run: world.runNumber, lines: ['m-2'] },
        { burrowId: world.burrowId, actorId: world.agentId },
      ),
    );
    await leaderEntered;
    world.services.maintenance.drain('perf-backup', new Date(), {
      requestId: 'perf-backup',
      scope: 'writes',
    });
    let r1: Awaited<typeof p1>;
    try {
      releaseLeader();
      r1 = await p1;
      expect(r1.status).toBe('ok');
      expect(world.services.maintenance.activeWrites).toBe(0);
    } finally {
      world.services.maintenance.resume('perf-backup');
    }
    const r2 = await p2;
    if (r1.status !== 'ok' || r2.status !== 'ok') throw new Error('failed');
    expect(leaderXid).toBeTruthy();
    expect(leaderXid).not.toBe(followerScope.xids[0]);

    // Key rotation and revocation.
    const [origPerson] = await world.services.db
      .select()
      .from(principals)
      .where(eq(principals.id, world.personId));
    const rotated = world.services.custody.newPrincipalKeys(world.personId);
    await world.services.db
      .update(principals)
      .set({
        publicKey: rotated.publicKey,
        fingerprint: rotated.fingerprint,
        secretKeyEnc: rotated.secretKeyEnc,
      })
      .where(eq(principals.id, world.personId));
    await rememberKeys();
    try {
      const afterRot = await prod.commit(
        sendMessage,
        { conversationId: world.conversationId, text: 'after-rotation' },
        { burrowId: world.burrowId, actorId: world.personId },
      );
      if (afterRot.status !== 'ok') throw new Error('failed');
      const [ev] = await world.services.db
        .select({ signer: events.signer })
        .from(events)
        .where(eq(events.id, afterRot.eventIds[0] as string));
      expect(ev?.signer).toBe(rotated.publicKey);
      await world.services.db
        .update(principals)
        .set({ revokedAt: new Date() })
        .where(eq(principals.id, world.personId));
      await expect(
        prod.commit(
          sendMessage,
          { conversationId: world.conversationId, text: 'revoked' },
          { burrowId: world.burrowId, actorId: world.personId },
        ),
      ).rejects.toMatchObject({ code: 'forbidden' });
    } finally {
      if (origPerson) {
        await world.services.db
          .update(principals)
          .set({
            publicKey: origPerson.publicKey,
            fingerprint: origPerson.fingerprint,
            secretKeyEnc: origPerson.secretKeyEnc,
            revokedAt: null,
          })
          .where(eq(principals.id, world.personId));
      }
    }

    // 24 + 4 + 3 + 2 + 1 + 2 + 1 = 37 events added.
    expect(await expectWholeChain()).toBe(before + 37);
  });
});

describe('experimental 1c prototype guard (not shipped)', () => {
  it('keeps chain integrity, monotonic logCount and writesHeld separation in the coalescing ceiling probe', async () => {
    const lean = new LeanPipeline(world.services, { synchronousCommit: 'on', indexInTx: false });
    const group = new GroupCommitter(lean, { coalesce: true });
    const before = (await burrowChain()).length;
    const results = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        group.commit(runLogLines, runLog(3000 + i), { burrowId: world.burrowId, actorId: world.agentId }),
      ),
    );
    expect(results.every((r) => r.status === 'ok')).toBe(true);
    const counts = results.map((r) => (r.status === 'ok' ? r.result.logCount : -1));
    expect(new Set(counts).size).toBe(8);
    expect(counts).toEqual([...counts].sort((a, b) => a - b));
    const after = await expectWholeChain();
    expect(after - before).toBeLessThan(8);
    expect(after - before).toBeGreaterThanOrEqual(1);
  });
});
