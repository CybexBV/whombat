/**
 * Path 1 equivalence and durability checks on an isolated Postgres 17 instance (`fsync=on`,
 * `synchronous_commit=on`, `full_page_writes=on`, Unix domain socket).
 *
 * Verifies the integrated production `Pipeline` (1a lean pipeline + 1b durable per-call `run_log` group commit)
 * and `postMessage` in-transaction savepoint search indexing against the frozen pre-step-8 `BaselinePipeline`,
 * including the full managed device session path with both receipt writes, transaction-visibility checks,
 * identical success/failure outputs, and the isolated experimental `1c` prototype guard.
 *
 * Needs Postgres: the hash chain, savepoints, search index, receipts, and MVCC visibility are the database's.
 */
import { generateKeypair, hexToBytes, signBytes, signEnvelope, verifyChain } from '@whombat/core';
import { deserializeIdentity, type Identity } from '@whombat/secure-channel';
import { asc, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { rowToSignedEvent } from '../../../apps/server/src/audit/events.ts';
import { signBytesNative, signEnvelopeNative } from '../../../apps/server/src/audit/sign.ts';
import { runLogLines } from '../../../apps/server/src/commands/agent-runs.ts';
import { registerCommands } from '../../../apps/server/src/commands/index.ts';
import { sendMessage } from '../../../apps/server/src/commands/messages.ts';
import { holdsBurrowLock } from '../../../apps/server/src/commit/lock-scope.ts';
import { GROUP_COMMIT_MAX, Pipeline } from '../../../apps/server/src/commit/pipeline.ts';
import { type CommandScope, runInCommandScope } from '../../../apps/server/src/commit/scope.ts';
import {
  applianceEndpoints,
  burrows,
  commandReceipts,
  events,
  principals,
  runLog,
  runs,
  searchDocuments,
} from '../../../apps/server/src/db/schema/index.ts';
import { ApiError } from '../../../apps/server/src/lib/errors.ts';
import { localId } from '../../../apps/server/src/managed/audit.ts';
import { ManagedRuntime } from '../../../apps/server/src/managed/runtime.ts';
import {
  FakeManager,
  type TestIdentity,
  TestSessionClient,
  testIdentity,
} from '../../../apps/server/src/managed/testing.ts';
import { loadPrincipalRow } from '../../../apps/server/src/read/principals.ts';
import { search } from '../../../apps/server/src/read/search.ts';
import { BaselinePipeline } from '../baselines/01-commit-pipeline-baseline.ts';
import { createPerfDb, type PerfDbHandle } from '../lib/pg-lease.ts';
import { SeededRng } from '../lib/prng.ts';
import {
  type CommitWorld,
  GroupCommitter,
  LeanPipeline,
  openCommitWorld,
} from '../prototypes/01-commit-pipeline.ts';

vi.mock('../../../packages/agent-runtime/src/providers/login/chatgpt-own.ts', () => ({}));
vi.mock('../../../packages/agent-runtime/src/digger/index.ts', () => ({}));

let handle: PerfDbHandle;
let world: CommitWorld;
const keysByActor = new Map<string, string[]>();

function secureIdentityFromTest(id: TestIdentity): Identity {
  const seed = hexToBytes(id.secretKey);
  const pub = hexToBytes(id.publicKey);
  const pb = new Uint8Array(4 + 64);
  pb[0] = 0x08;
  pb[1] = 0x01;
  pb[2] = 0x12;
  pb[3] = 0x40;
  pb.set(seed, 4);
  pb.set(pub, 36);
  return deserializeIdentity(pb);
}

async function docVisible(id: string, expectedType?: 'MESSAGE' | 'THREAD'): Promise<boolean> {
  const [row] = await handle.sql<{ type: string }[]>`select type from search_documents where id = ${id}`;
  if (!row) return false;
  return expectedType ? row.type === expectedType : true;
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

function runLogArgs(i: number) {
  return { run: world.runNumber, lines: [`$ step ${i}`, `✓ step ${i} passed`] };
}

beforeAll(async () => {
  handle = await createPerfDb('perf_commit_test', 10);
  world = await openCommitWorld(handle);
  await rememberKeys();
});

afterAll(async () => {
  await world?.close();
  await handle?.drop();
});

describe('durable storage and native signing parity', () => {
  it('verifies PG17 runs with fsync=on, synchronous_commit=on, full_page_writes=on over Unix socket', () => {
    expect(handle.durability.fsync).toBe('on');
    expect(handle.durability.synchronousCommit).toBe('on');
    expect(handle.durability.fullPageWrites).toBe('on');
    expect(handle.durability.transport).toBe('unix-socket');
  });

  it('keeps production native Ed25519 signing byte-identical to @whombat/core across envelopes', async () => {
    const rng = new SeededRng(0x8032);
    for (let i = 0; i < 32; i++) {
      const pair = generateKeypair();
      const message = rng.bytes(rng.int(0, 200));
      expect(signBytesNative(message, pair.secretKey)).toBe(signBytes(message, pair.secretKey));
    }
    const chain = await burrowChain();
    expect(chain.length).toBeGreaterThan(5);
    const rows = await world.services.db.select().from(principals);
    const secrets = new Map(rows.map((r) => [r.id, world.services.custody.decrypt(r.id, r.secretKeyEnc)]));
    for (const event of chain.slice(0, 12)) {
      const secret = secrets.get(event.actorId);
      if (!secret) continue;
      expect(signEnvelopeNative(event, secret)).toEqual(signEnvelope(event, secret));
    }
  });
});

describe('integrated lean pipeline (1a) vs frozen baseline', () => {
  it('indexes sent messages and replies inside the commit, matches search docs, and avoids extra indexing transactions', async () => {
    const prod = world.services.pipeline;
    const base = new BaselinePipeline(world.services);
    registerCommands(base as unknown as Pipeline);

    // 1. Baseline: deferred post-commit indexing is absent inside beforeCommit (runs in a separate `after` hook tx).
    const n = 8;
    const baseIds: string[] = [];
    for (let i = 0; i < n; i++) {
      let seenInTx: number | null = null;
      const scope: CommandScope = {
        active: true,
        accepted: false,
        async beforeCommit(tx) {
          const [row] = (await tx.execute(
            sql`select count(*)::int as c from search_documents where text like ${`%baseprobe_${i}%`}`,
          )) as unknown as { c: number }[];
          seenInTx = row?.c ?? 0;
        },
        afterCommit() {},
      };
      const text = i === 0 ? 'Shared walprobe_0 **message**.' : `Shared baseprobe_${i} **message**.`;
      const r = await runInCommandScope(scope, () =>
        base.commit(
          sendMessage,
          { conversationId: world.conversationId, text },
          {
            burrowId: world.burrowId,
            actorId: world.personId,
          },
        ),
      );
      expect(r.status).toBe('ok');
      if (i > 0) expect(seenInTx).toBe(0);
      if (r.status === 'ok') {
        baseIds.push(r.result.id);
        expect(await docVisible(r.result.id, 'MESSAGE')).toBe(true);
      }
    }
    await world.services.background.settle();
    expect(base.stats.deferredIndexHooks).toBe(n);

    // 2. Integrated production (1a/1b): search doc is already present on `tx` inside beforeCommit (and still
    // invisible to other READ COMMITTED connections until COMMIT), proving it shares 1 durable transaction.
    const word = 'quokkazebra';
    const prodIds: string[] = [];
    const prodXids = new Set<string>();
    const syncModes = new Set<string>();
    for (let i = 0; i < n; i++) {
      const marker = i === 0 ? 'walprobe_0' : `${word} prodprobe_${i}`;
      const text = i === 0 ? 'Shared walprobe_0 **message**.' : `Production ${marker} message.`;
      let visibleInTx = false;
      let visibleOutsideBeforeCommit = true;
      const scope: CommandScope = {
        active: true,
        accepted: false,
        async beforeCommit(tx) {
          const [meta] = (await tx.execute(
            sql`select pg_current_xact_id()::text as xid, current_setting('synchronous_commit') as sc`,
          )) as unknown as { xid: string; sc: string }[];
          if (meta) {
            prodXids.add(meta.xid);
            syncModes.add(meta.sc);
          }
          if (i > 0) {
            const [inside] = (await tx.execute(
              sql`select count(*)::int as c from search_documents where text like ${`%prodprobe_${i}%`}`,
            )) as unknown as { c: number }[];
            const [outside] = await handle.sql<{ c: number }[]>`
              select count(*)::int as c from search_documents where text like ${`%prodprobe_${i}%`}
            `;
            visibleInTx = (inside?.c ?? 0) === 1;
            visibleOutsideBeforeCommit = (outside?.c ?? 0) > 0;
          }
        },
        afterCommit() {},
      };
      const r = await runInCommandScope(scope, () =>
        prod.commit(
          sendMessage,
          { conversationId: world.conversationId, text },
          {
            burrowId: world.burrowId,
            actorId: world.personId,
          },
        ),
      );
      expect(r.status).toBe('ok');
      if (i > 0) {
        expect(visibleInTx).toBe(true);
        expect(visibleOutsideBeforeCommit).toBe(false);
      }
      if (r.status === 'ok') prodIds.push(r.result.id);
    }
    expect(syncModes).toEqual(new Set(['on']));
    expect(prodXids.size).toBe(n);

    // Check identical search document fields for the same input text.
    const [baseDoc] = await world.services.db
      .select()
      .from(searchDocuments)
      .where(eq(searchDocuments.id, baseIds[0] as string));
    const [prodDoc0] = await world.services.db
      .select()
      .from(searchDocuments)
      .where(eq(searchDocuments.id, prodIds[0] as string));
    expect(baseDoc).toBeDefined();
    expect(prodDoc0).toMatchObject({
      burrowId: baseDoc?.burrowId,
      type: baseDoc?.type,
      conversationId: baseDoc?.conversationId,
      where: baseDoc?.where,
      authorId: baseDoc?.authorId,
      text: baseDoc?.text,
      status: baseDoc?.status,
    });

    // Check searchability immediately without settling background work.
    const lastId = prodIds[prodIds.length - 1] as string;
    const [burrow] = await world.services.db.select().from(burrows).where(eq(burrows.id, world.burrowId));
    const viewer = await loadPrincipalRow(world.services.db, world.personId);
    if (!burrow || !viewer) throw new Error('seeded world missing');
    const found = await search(
      world.services.db,
      viewer,
      burrow,
      { q: word, type: 'all', limit: 20 },
      new Date(),
    );
    expect(found.results.map((r) => r.id)).toContain(lastId);

    // 3. Thread reply: production indexes both reply and root (promoted to THREAD) inside the commit transaction,
    // while baseline leaves both deferred until after commit.
    const baseRootId = baseIds[0] as string;
    let baseRootTypeBeforeCommit: string | undefined;
    const baseReplyScope: CommandScope = {
      active: true,
      accepted: false,
      async beforeCommit(tx) {
        const [row] = (await tx.execute(
          sql`select type from search_documents where id = ${baseRootId}`,
        )) as unknown as { type: string }[];
        baseRootTypeBeforeCommit = row?.type;
      },
      afterCommit() {},
    };
    const baseReply = await runInCommandScope(baseReplyScope, () =>
      base.commit(
        sendMessage,
        { conversationId: world.conversationId, threadRootId: baseRootId, text: 'Base reply probe' },
        { burrowId: world.burrowId, actorId: world.personId },
      ),
    );
    expect(baseReply.status).toBe('ok');
    expect(baseRootTypeBeforeCommit).toBe('MESSAGE');
    expect(await docVisible(baseRootId, 'THREAD')).toBe(true);

    const rootId = prodIds[0] as string;
    for (let i = 0; i < 6; i++) {
      let rootTypeInTx: string | undefined;
      let rootTypeOutside: string | undefined;
      let replyVisibleInTx = false;
      const replyScope: CommandScope = {
        active: true,
        accepted: false,
        async beforeCommit(tx) {
          const [rootIn] = (await tx.execute(
            sql`select type from search_documents where id = ${rootId}`,
          )) as unknown as { type: string }[];
          const [replyIn] = (await tx.execute(
            sql`select count(*)::int as c from search_documents where text like ${`%replyprobe_${i}%`}`,
          )) as unknown as { c: number }[];
          rootTypeInTx = rootIn?.type;
          replyVisibleInTx = (replyIn?.c ?? 0) === 1;
          if (i === 0) {
            const [rootOut] = await handle.sql<{ type: string }[]>`
              select type from search_documents where id = ${rootId}
            `;
            rootTypeOutside = rootOut?.type;
          }
        },
        afterCommit() {},
      };
      const r = await runInCommandScope(replyScope, () =>
        prod.commit(
          sendMessage,
          { conversationId: world.conversationId, threadRootId: rootId, text: `Reply replyprobe_${i}` },
          { burrowId: world.burrowId, actorId: world.personId },
        ),
      );
      expect(r.status).toBe('ok');
      expect(replyVisibleInTx).toBe(true);
      expect(rootTypeInTx).toBe('THREAD');
      if (i === 0) expect(rootTypeOutside).toBe('MESSAGE');
    }
    expect(await docVisible(rootId, 'THREAD')).toBe(true);
    await expectWholeChain();
  });

  it('matches baseline failure behavior on invalid inputs, missing targets, and wrong actors', async () => {
    const prod = world.services.pipeline;
    const base = new BaselinePipeline(world.services);
    registerCommands(base as unknown as Pipeline);

    const captureCode = async (fn: () => Promise<unknown>) => {
      try {
        await fn();
        return 'ok';
      } catch (err) {
        return err instanceof ApiError ? err.code : 'other';
      }
    };

    const cases: Array<[() => Promise<unknown>, () => Promise<unknown>]> = [
      [
        () =>
          base.commit(
            sendMessage,
            { conversationId: world.conversationId, text: '' },
            { burrowId: world.burrowId, actorId: world.personId },
          ),
        () =>
          prod.commit(
            sendMessage,
            { conversationId: world.conversationId, text: '' },
            { burrowId: world.burrowId, actorId: world.personId },
          ),
      ],
      [
        () =>
          base.commit(
            sendMessage,
            { conversationId: world.conversationId, text: 'hi' },
            { burrowId: 'brw_missing_000', actorId: world.personId },
          ),
        () =>
          prod.commit(
            sendMessage,
            { conversationId: world.conversationId, text: 'hi' },
            { burrowId: 'brw_missing_000', actorId: world.personId },
          ),
      ],
      [
        () =>
          base.commit(
            runLogLines,
            { run: 999999, lines: ['nope'] },
            { burrowId: world.burrowId, actorId: world.agentId },
          ),
        () =>
          prod.commit(
            runLogLines,
            { run: 999999, lines: ['nope'] },
            { burrowId: world.burrowId, actorId: world.agentId },
          ),
      ],
      [
        () =>
          base.commit(
            runLogLines,
            { run: world.runNumber, lines: ['wrong-actor'] },
            { burrowId: world.burrowId, actorId: world.personId },
          ),
        () =>
          prod.commit(
            runLogLines,
            { run: world.runNumber, lines: ['wrong-actor'] },
            { burrowId: world.burrowId, actorId: world.personId },
          ),
      ],
    ];

    for (const [runBase, runProd] of cases) {
      const bCode = await captureCode(runBase);
      const pCode = await captureCode(runProd);
      expect(pCode).not.toBe('ok');
      expect(pCode).toBe(bCode);
    }
  });

  it('matches baseline behavior on the full managed device path with both receipt writes and indexes in the commit', async () => {
    const cfg = world.services.config as { WHOMBAT_APP_URL?: string };
    cfg.WHOMBAT_APP_URL ??= 'https://app.example.com';
    const appliance = testIdentity();
    const runtime = new ManagedRuntime(world.services, {
      manager: new FakeManager(),
      appliancePeerId: appliance.peerId,
      applianceIdentity: secureIdentityFromTest(appliance),
      ownAddress: { timers: false },
    });
    await runtime.start();
    const [person] = await world.services.db
      .select()
      .from(principals)
      .where(eq(principals.id, world.personId));
    if (!person?.accountId) throw new Error('Seeded person missing account');
    const device = testIdentity();
    await world.services.db.insert(applianceEndpoints).values({
      id: localId('ep'),
      peerId: device.peerId,
      publicKey: device.publicKey,
      accountId: person.accountId,
      label: 'perf-eq-device',
      platform: 'web',
      enrolledVia: 'pairing',
    });
    const client = new TestSessionClient(runtime, device);
    const welcome = await client.hello();
    expect(welcome.t).toBe('welcome');

    const origPipeline = world.services.pipeline;
    const base = new BaselinePipeline(world.services);
    registerCommands(base as unknown as Pipeline);
    const n = 6;
    const largeText = `Device large ${'segment '.repeat(3000)}`;

    try {
      // Baseline device sends: receipt begin + commit + separate post-commit index + receipt finish.
      world.services.pipeline = base as unknown as Pipeline;
      for (let i = 0; i < n; i++) {
        client.received.length = 0;
        const ans = await client.request('messages.send', {
          params: { burrow: 'burrow-hq', conversationId: world.conversationId },
          body: { text: `Device base ${i}` },
        });
        expect(ans.t).toBe('result');
        expect(client.received.some((m) => m.t === 'accepted')).toBe(true);
      }
      await world.services.background.settle();
      expect(base.stats.deferredIndexHooks).toBe(n);

      // Integrated production device sends: receipt begin (`received`) -> commit+accepted+index -> receipt finish (`completed`).
      world.services.pipeline = origPipeline;
      const eventsBefore = (await burrowChain()).length;
      let firstMessageId = '';
      let activeReqId = '';
      const receiptStates = new Map<string, string[]>();
      const origCommit = origPipeline.commit.bind(origPipeline);
      const commitSpy = vi.spyOn(origPipeline, 'commit').mockImplementation(async (cmd, input, opts) => {
        if (activeReqId) {
          const [before] = await world.services.db
            .select({ state: commandReceipts.state })
            .from(commandReceipts)
            .where(eq(commandReceipts.requestId, activeReqId));
          if (before) receiptStates.set(activeReqId, [before.state]);
        }
        return origCommit(cmd, input, opts);
      });
      // Spy on `bus.publish` (runs synchronously right after COMMIT, before `after` hooks and receipt finish)
      // to record the message id at the exact commit boundary and verify it is already indexed before finish.
      const publishedChecks: Promise<{ msgOk: boolean; rootOk: boolean; state: string | undefined }>[] = [];
      const origPublish = world.services.bus.publish.bind(world.services.bus);
      const publishSpy = vi.spyOn(world.services.bus, 'publish').mockImplementation((frame) => {
        const out = origPublish(frame);
        if (activeReqId && frame.event.type === 'message.created') {
          const reqId = activeReqId;
          const msgId = frame.event.message.id;
          const rootId = frame.event.message.threadRootId;
          publishedChecks.push(
            (async () => {
              const msgOk = await docVisible(msgId, 'MESSAGE');
              const rootOk = rootId ? await docVisible(rootId, 'THREAD') : true;
              const [mid] = await world.services.db
                .select({ state: commandReceipts.state })
                .from(commandReceipts)
                .where(eq(commandReceipts.requestId, reqId));
              return { msgOk, rootOk, state: mid?.state };
            })(),
          );
        }
        return out;
      });
      try {
        for (let i = 0; i < n; i++) {
          client.received.length = 0;
          const reqId = client.newId();
          activeReqId = reqId;
          const ans = await client.request(
            'messages.send',
            {
              params: { burrow: 'burrow-hq', conversationId: world.conversationId },
              body: { text: i === 0 ? largeText : `Device prod ${i}` },
            },
            { id: reqId },
          );
          activeReqId = '';
          expect(ans.t).toBe('result');
          if (ans.t !== 'result') continue;
          const msgId = (ans.output as { message: { id: string } }).message.id;
          if (i === 0) firstMessageId = msgId;
          const acceptedIdx = client.received.findIndex((m) => m.t === 'accepted' && m.id === reqId);
          const resultIdx = client.received.findIndex((m) => m.t === 'result' && m.id === reqId);
          expect(acceptedIdx).toBeGreaterThanOrEqual(0);
          expect(acceptedIdx).toBeLessThan(resultIdx);
          expect(receiptStates.get(reqId)).toEqual(['received']);
          const [receipt] = await world.services.db
            .select()
            .from(commandReceipts)
            .where(eq(commandReceipts.requestId, reqId));
          expect(receipt?.state).toBe('completed');
          expect(receipt?.acceptedAt).not.toBeNull();
          expect(receipt?.finishedAt).not.toBeNull();
          const [msgX] = await handle.sql<
            { x: string }[]
          >`select xmin::text as x from messages where id = ${msgId}`;
          const [rcptX] = await handle.sql<{ x: string }[]>`
            select xmin::text as x from command_receipts where request_id = ${reqId}
          `;
          expect(rcptX?.x).not.toBe(msgX?.x);
        }

        // Thread reply over the full device path: reply and root search doc both updated before commit finishes.
        for (let i = 0; i < 4; i++) {
          client.received.length = 0;
          const reqId = client.newId();
          activeReqId = reqId;
          const ans = await client.request(
            'messages.send',
            {
              params: { burrow: 'burrow-hq', conversationId: world.conversationId },
              body: { text: `Device reply ${i}`, threadRootId: firstMessageId },
            },
            { id: reqId },
          );
          activeReqId = '';
          expect(ans.t).toBe('result');
          expect(receiptStates.get(reqId)).toEqual(['received']);
          expect(await docVisible(firstMessageId, 'THREAD')).toBe(true);
        }
        const seenAtPublish = await Promise.all(publishedChecks);
        expect(seenAtPublish).toHaveLength(n + 4);
        for (const s of seenAtPublish) {
          expect(s.msgOk).toBe(true);
          expect(s.rootOk).toBe(true);
          expect(s.state === 'accepted' || s.state === 'completed').toBe(true);
        }
      } finally {
        publishSpy.mockRestore();
        commitSpy.mockRestore();
      }

      const added = (await burrowChain()).slice(eventsBefore);
      expect(added.filter((e) => e.type === 'message.posted')).toHaveLength(n + 4);
      await expectWholeChain();
    } finally {
      world.services.pipeline = origPipeline;
      client.close();
      await client.closed.catch(() => {});
      await runtime.close();
    }
  });

  it('refuses a revoked principal and signs with the new key after rotation', async () => {
    const send = () =>
      world.services.pipeline.commit(
        sendMessage,
        { conversationId: world.conversationId, text: 'Revocation and rotation check.' },
        { burrowId: world.burrowId, actorId: world.personId },
      );
    const before = await send();
    expect(before.status).toBe('ok');
    await world.services.db
      .update(principals)
      .set({ revokedAt: new Date() })
      .where(eq(principals.id, world.personId));
    try {
      await expect(send()).rejects.toMatchObject({ code: 'forbidden' });
    } finally {
      await world.services.db
        .update(principals)
        .set({ revokedAt: null })
        .where(eq(principals.id, world.personId));
    }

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
    const after = await send();
    if (before.status !== 'ok' || after.status !== 'ok') throw new Error('sends failed');
    const signerOf = async (id: string) => {
      const [row] = await world.services.db
        .select({ signer: events.signer })
        .from(events)
        .where(eq(events.id, id));
      return row?.signer;
    };
    expect(await signerOf(after.eventIds[0] as string)).toBe(rotated.publicKey);
    expect(await signerOf(before.eventIds[0] as string)).not.toBe(rotated.publicKey);
    await expectWholeChain();
  });
});

describe('integrated durable group commit (1b) without audit batching', () => {
  it('batches concurrent run_log calls under <= 12 per tx while emitting one signed audit event per call and preserving durability', async () => {
    const n = 30;
    const beforeChain = (await burrowChain()).length;
    const [runBefore] = await world.services.db
      .select({ id: runs.id, logCount: runs.logCount })
      .from(runs)
      .where(eq(runs.number, world.runNumber));
    if (!runBefore) throw new Error('Seeded run missing');

    const xids: string[] = [];
    const syncModes: string[] = [];
    const locks: boolean[] = [];

    const results = await Promise.all(
      Array.from({ length: n }, (_, i) => {
        const scope: CommandScope = {
          active: true,
          accepted: false,
          async beforeCommit(tx) {
            locks.push(holdsBurrowLock());
            const [row] = (await tx.execute(
              sql`select pg_current_xact_id()::text as xid, current_setting('synchronous_commit') as sc`,
            )) as unknown as { xid: string; sc: string }[];
            if (row) {
              xids.push(row.xid);
              syncModes.push(row.sc);
            }
          },
          afterCommit() {},
        };
        return runInCommandScope(scope, () =>
          world.services.pipeline.commit(runLogLines, runLogArgs(i), {
            burrowId: world.burrowId,
            actorId: world.agentId,
          }),
        );
      }),
    );

    expect(results.every((r) => r.status === 'ok')).toBe(true);
    const counts = results.map((r) => (r.status === 'ok' ? r.result.logCount : -1));
    expect(counts).toEqual(Array.from({ length: n }, (_, i) => runBefore.logCount + (i + 1) * 2));

    // Exact 1 signed `run.log` audit event per call (no audit batching); the first log on a newly linked run may
    // also append a `plan.updated` projection event in the same commit via `followPlanWork`.
    const returnedEventIds = results.flatMap((r) => (r.status === 'ok' ? r.eventIds : []));
    expect(new Set(returnedEventIds).size).toBe(returnedEventIds.length);
    const chain = await burrowChain();
    const added = chain.slice(beforeChain);
    expect(added).toHaveLength(returnedEventIds.length);
    const runLogEvents = added.filter((e) => e.type === 'run.log');
    expect(runLogEvents).toHaveLength(n);
    const byId = new Map(added.map((e) => [e.id, e.type]));
    for (const r of results) {
      expect(r.status).toBe('ok');
      if (r.status !== 'ok') continue;
      expect(r.eventIds.filter((id) => byId.get(id) === 'run.log')).toHaveLength(1);
    }
    expect(await expectWholeChain()).toBe(beforeChain + returnedEventIds.length);

    // Every member held the burrow lock and stayed at synchronous_commit=on.
    expect(locks).toEqual(Array.from({ length: n }, () => true));
    expect(new Set(syncModes)).toEqual(new Set(['on']));

    // Group commit packed calls into durable batches of at most GROUP_COMMIT_MAX (12).
    const perXid = new Map<string, number>();
    for (const xid of xids) perXid.set(xid, (perXid.get(xid) ?? 0) + 1);
    const batchSizes = [...perXid.values()];
    expect(Math.max(...batchSizes)).toBeGreaterThan(1);
    expect(Math.max(...batchSizes)).toBeLessThanOrEqual(GROUP_COMMIT_MAX);
    expect(perXid.size).toBeGreaterThanOrEqual(Math.ceil(n / GROUP_COMMIT_MAX));
    expect(perXid.size).toBeLessThan(n);

    const logRows = await world.services.db
      .select({ seq: runLog.seq })
      .from(runLog)
      .where(eq(runLog.runId, runBefore.id));
    expect(logRows.length).toBe(runBefore.logCount + n * 2);
  });

  it('produces identical final state with groupCommit disabled (1a) and enabled (1b)', async () => {
    const leanProd = new Pipeline(world.services, { groupCommit: false });
    registerCommands(leanProd);
    const defaultProd = world.services.pipeline;

    const beforeChain = (await burrowChain()).length;
    const [runBefore] = await world.services.db
      .select({ logCount: runs.logCount })
      .from(runs)
      .where(eq(runs.number, world.runNumber));
    if (!runBefore) throw new Error('Seeded run missing');

    const r1a = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        leanProd.commit(runLogLines, runLogArgs(500 + i), {
          burrowId: world.burrowId,
          actorId: world.agentId,
        }),
      ),
    );
    const r1b = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        defaultProd.commit(runLogLines, runLogArgs(600 + i), {
          burrowId: world.burrowId,
          actorId: world.agentId,
        }),
      ),
    );
    expect(r1a.every((r) => r.status === 'ok')).toBe(true);
    expect(r1b.every((r) => r.status === 'ok')).toBe(true);
    expect(r1a.map((r) => (r.status === 'ok' ? r.result.logCount : -1))).toEqual([
      runBefore.logCount + 2,
      runBefore.logCount + 4,
      runBefore.logCount + 6,
      runBefore.logCount + 8,
      runBefore.logCount + 10,
      runBefore.logCount + 12,
    ]);
    expect(r1b.map((r) => (r.status === 'ok' ? r.result.logCount : -1))).toEqual([
      runBefore.logCount + 14,
      runBefore.logCount + 16,
      runBefore.logCount + 18,
      runBefore.logCount + 20,
      runBefore.logCount + 22,
      runBefore.logCount + 24,
    ]);
    const added = (await burrowChain()).slice(beforeChain);
    expect(added.map((e) => e.type)).toEqual(Array.from({ length: 12 }, () => 'run.log'));
    await expectWholeChain();
  });
});

describe('experimental 1c prototype guard (kept outside production)', () => {
  it('coalesced durable run_log prototype keeps chain integrity and respects maintenance writesHeld', async () => {
    const lean = new LeanPipeline(world.services, { synchronousCommit: 'on', indexInTx: false });
    const group = new GroupCommitter(lean, { coalesce: true });
    const beforeChain = (await burrowChain()).length;

    const results = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        group.commit(runLogLines, runLogArgs(900 + i), { burrowId: world.burrowId, actorId: world.agentId }),
      ),
    );
    expect(results.every((r) => r.status === 'ok')).toBe(true);
    const counts = results.map((r) => (r.status === 'ok' ? r.result.logCount : -1));
    expect(new Set(counts).size).toBe(8);
    expect(counts).toEqual([...counts].sort((a, b) => a - b));
    const afterChain = await expectWholeChain();
    expect(afterChain - beforeChain).toBeLessThan(8);
    expect(afterChain - beforeChain).toBeGreaterThanOrEqual(1);

    const heldGroup = new GroupCommitter(lean, { coalesce: true });
    const p1 = heldGroup.commit(runLogLines, runLogArgs(950), {
      burrowId: world.burrowId,
      actorId: world.agentId,
    });
    const p2 = heldGroup.commit(runLogLines, runLogArgs(951), {
      burrowId: world.burrowId,
      actorId: world.agentId,
    });
    world.services.maintenance.drain('test-backup', new Date(), {
      requestId: 'test-backup',
      scope: 'writes',
    });
    try {
      expect((await p1).status).toBe('ok');
      expect(heldGroup.heldSkips).toBeGreaterThanOrEqual(1);
      expect((await burrowChain()).length).toBe(afterChain + 1);
    } finally {
      world.services.maintenance.resume('test-backup');
    }
    expect((await p2).status).toBe('ok');
    expect(await expectWholeChain()).toBe(afterChain + 2);
  });
});
