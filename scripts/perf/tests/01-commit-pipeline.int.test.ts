/**
 * Path 1 equivalence and durability checks on an isolated Postgres 17 instance (`fsync=on`,
 * `synchronous_commit=on`, `full_page_writes=on`, Unix domain socket).
 *
 * Verifies the integrated production `Pipeline` (1a lean pipeline + 1b durable per-call `run_log` group commit)
 * and `postMessage` in-transaction savepoint search indexing against the frozen pre-step-8 `BaselinePipeline`,
 * including the full managed device session path with both receipt writes, per-database transaction counts, and
 * the isolated experimental `1c` prototype guard.
 *
 * Needs Postgres: the hash chain, savepoints, search index, receipts, and top-level `pg_current_xact_id()` values
 * live in the database.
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

interface WriteXidRow {
  tbl: string;
  op: string;
  rowId: string;
  xid: string;
  syncMode: string;
}

/**
 * Records top-level `pg_current_xact_id()` and `synchronous_commit` for writes to core tables inside this
 * throwaway database only, avoiding interference from sibling integration test files sharing the Postgres cluster.
 * Because every savepoint rolls back its own trigger inserts and reports its parent top-level XID, distinct XID
 * counts with `synchronous_commit=on` reflect the exact number of durable commits performed by the test.
 */
async function withWriteXidLog<T>(
  h: PerfDbHandle,
  fn: (log: { clear: () => Promise<void>; read: () => Promise<WriteXidRow[]> }) => Promise<T>,
): Promise<T> {
  const tables = ['messages', 'search_documents', 'events', 'command_receipts'] as const;
  await h.sql`
    create table if not exists _perf_write_xids (
      seq serial primary key,
      tbl text not null,
      op text not null,
      row_id text not null,
      xid text not null,
      sync_mode text not null
    )
  `;
  await h.sql`
    create or replace function _perf_record_write_xid() returns trigger as $$
    declare
      payload jsonb := to_jsonb(new);
      rid text;
    begin
      if tg_table_name = 'command_receipts' then
        rid := coalesce(payload->>'request_id', '') || ':' || coalesce(payload->>'state', '');
      else
        rid := coalesce(payload->>'id', '');
      end if;
      insert into _perf_write_xids (tbl, op, row_id, xid, sync_mode)
      values (tg_table_name, tg_op, rid, pg_current_xact_id()::text, current_setting('synchronous_commit'));
      return new;
    end;
    $$ language plpgsql
  `;
  for (const tbl of tables) {
    await h.sql.unsafe(`drop trigger if exists _perf_write_xid_trg on "${tbl}"`);
    await h.sql.unsafe(
      `create trigger _perf_write_xid_trg after insert or update on "${tbl}" for each row execute function _perf_record_write_xid()`,
    );
  }
  const clear = async () => {
    await h.sql`truncate _perf_write_xids`;
  };
  const read = async (): Promise<WriteXidRow[]> => {
    const rows = await h.sql<WriteXidRow[]>`
      select tbl, op, row_id as "rowId", xid, sync_mode as "syncMode"
      from _perf_write_xids
      order by seq asc
    `;
    return [...rows];
  };
  try {
    await clear();
    return await fn({ clear, read });
  } finally {
    for (const tbl of tables) {
      await h.sql.unsafe(`drop trigger if exists _perf_write_xid_trg on "${tbl}"`);
    }
    await h.sql`drop function if exists _perf_record_write_xid()`;
    await h.sql`drop table if exists _perf_write_xids`;
  }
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
  it('indexes sent messages and replies inside the commit and cuts durable commits vs baseline', async () => {
    const prod = world.services.pipeline;
    const base = new BaselinePipeline(world.services);
    registerCommands(base as unknown as Pipeline);

    await withWriteXidLog(handle, async (xidLog) => {
      // 1. Baseline: deferred post-commit indexing uses 2 durable top-level transactions per message.
      await world.services.background.settle();
      await xidLog.clear();
      const n = 8;
      const baseIds: string[] = [];
      for (let i = 0; i < n; i++) {
        const r = await base.commit(
          sendMessage,
          { conversationId: world.conversationId, text: `Baseline xidprobe_${i} message.` },
          { burrowId: world.burrowId, actorId: world.personId },
        );
        expect(r.status).toBe('ok');
        if (r.status === 'ok') baseIds.push(r.result.id);
      }
      await world.services.background.settle();
      const baseRows = await xidLog.read();
      expect(base.stats.deferredIndexHooks).toBe(n);
      expect(new Set(baseRows.map((r) => r.syncMode))).toEqual(new Set(['on']));
      for (const id of baseIds) {
        const msgXid = baseRows.find((r) => r.tbl === 'messages' && r.rowId === id)?.xid;
        const docXid = baseRows.find((r) => r.tbl === 'search_documents' && r.rowId === id)?.xid;
        expect(msgXid).toBeDefined();
        expect(docXid).toBeDefined();
        expect(docXid).not.toBe(msgXid);
      }
      const baseXids = new Set(baseRows.map((r) => r.xid)).size;
      expect(baseXids).toBe(n * 2);

      // 2. Integrated production (1a/1b): in-tx savepoint indexing uses 1 durable tx per message and is searchable immediately.
      await xidLog.clear();
      const word = 'quokkazebra';
      const prodIds: string[] = [];
      for (let i = 0; i < n; i++) {
        const r = await prod.commit(
          sendMessage,
          { conversationId: world.conversationId, text: `Production ${word} xidprobe_${i} message.` },
          { burrowId: world.burrowId, actorId: world.personId },
        );
        expect(r.status).toBe('ok');
        if (r.status === 'ok') prodIds.push(r.result.id);
      }
      // Check searchability immediately without settling background work.
      const lastId = prodIds[prodIds.length - 1] as string;
      const [doc] = await world.services.db
        .select({ id: searchDocuments.id })
        .from(searchDocuments)
        .where(eq(searchDocuments.id, lastId));
      expect(doc?.id).toBe(lastId);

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

      await world.services.background.settle();
      const prodRows = await xidLog.read();
      expect(new Set(prodRows.map((r) => r.syncMode))).toEqual(new Set(['on']));
      for (const id of prodIds) {
        const msgXid = prodRows.find((r) => r.tbl === 'messages' && r.rowId === id)?.xid;
        const docXid = prodRows.find((r) => r.tbl === 'search_documents' && r.rowId === id)?.xid;
        expect(msgXid).toBeDefined();
        expect(docXid).toBe(msgXid);
      }
      expect(new Set(prodRows.map((r) => r.xid)).size).toBe(n);

      // 3. Thread reply: indexes both reply and root in the same durable transaction (1 vs 3 in baseline).
      const rootId = prodIds[0] as string;
      const baseReplyCount = 4;
      await xidLog.clear();
      for (let i = 0; i < baseReplyCount; i++) {
        const r = await base.commit(
          sendMessage,
          { conversationId: world.conversationId, threadRootId: rootId, text: `Base reply ${i}` },
          { burrowId: world.burrowId, actorId: world.personId },
        );
        expect(r.status).toBe('ok');
      }
      await world.services.background.settle();
      expect(new Set((await xidLog.read()).map((r) => r.xid)).size).toBe(baseReplyCount * 3);

      const prodReplyCount = 6;
      await xidLog.clear();
      for (let i = 0; i < prodReplyCount; i++) {
        const r = await prod.commit(
          sendMessage,
          { conversationId: world.conversationId, threadRootId: rootId, text: `Reply syncprobe_${i}` },
          { burrowId: world.burrowId, actorId: world.personId },
        );
        expect(r.status).toBe('ok');
      }
      await world.services.background.settle();
      const replyRows = await xidLog.read();
      expect(new Set(replyRows.map((r) => r.syncMode))).toEqual(new Set(['on']));
      expect(replyRows.filter((r) => r.tbl === 'search_documents' && r.rowId === rootId)).toHaveLength(
        prodReplyCount,
      );
      expect(new Set(replyRows.map((r) => r.xid)).size).toBe(prodReplyCount);
    });
    await expectWholeChain();
  });

  it('matches baseline behavior on the full managed device path with both receipt writes and saves a durable commit', async () => {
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
      await withWriteXidLog(handle, async (xidLog) => {
        // Baseline device sends (4 durable commits/send: receipt received + commit/accepted + index + receipt completed).
        world.services.pipeline = base as unknown as Pipeline;
        await world.services.background.settle();
        await xidLog.clear();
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
        const baseRows = await xidLog.read();
        expect(base.stats.deferredIndexHooks).toBe(n);
        expect(new Set(baseRows.map((r) => r.syncMode))).toEqual(new Set(['on']));
        expect(new Set(baseRows.map((r) => r.xid)).size).toBe(n * 4);

        // Integrated production device sends (3 durable commits/send: receipt received + commit/accepted/index + receipt completed).
        world.services.pipeline = origPipeline;
        await world.services.background.settle();
        await xidLog.clear();
        const eventsBefore = (await burrowChain()).length;
        const reqIds: string[] = [];
        for (let i = 0; i < n; i++) {
          client.received.length = 0;
          const reqId = client.newId();
          reqIds.push(reqId);
          const ans = await client.request(
            'messages.send',
            {
              params: { burrow: 'burrow-hq', conversationId: world.conversationId },
              body: { text: i === 0 ? largeText : `Device prod ${i}` },
            },
            { id: reqId },
          );
          expect(ans.t).toBe('result');
          const acceptedIdx = client.received.findIndex((m) => m.t === 'accepted' && m.id === reqId);
          const resultIdx = client.received.findIndex((m) => m.t === 'result' && m.id === reqId);
          expect(acceptedIdx).toBeGreaterThanOrEqual(0);
          expect(acceptedIdx).toBeLessThan(resultIdx);
          const [receipt] = await world.services.db
            .select()
            .from(commandReceipts)
            .where(eq(commandReceipts.requestId, reqId));
          expect(receipt?.state).toBe('completed');
          expect(receipt?.acceptedAt).not.toBeNull();
          expect(receipt?.finishedAt).not.toBeNull();
        }
        await world.services.background.settle();
        const prodRows = await xidLog.read();
        expect(new Set(prodRows.map((r) => r.syncMode))).toEqual(new Set(['on']));
        for (const reqId of reqIds) {
          const recvXid = prodRows.find(
            (r) => r.tbl === 'command_receipts' && r.rowId === `${reqId}:received`,
          )?.xid;
          const accXid = prodRows.find(
            (r) => r.tbl === 'command_receipts' && r.rowId === `${reqId}:accepted`,
          )?.xid;
          const doneXid = prodRows.find(
            (r) => r.tbl === 'command_receipts' && r.rowId === `${reqId}:completed`,
          )?.xid;
          expect(recvXid).toBeDefined();
          expect(accXid).toBeDefined();
          expect(doneXid).toBeDefined();
          // Both outer receipt writes remain separate durable transactions; accepted shares the commit + index tx.
          expect(new Set([recvXid, accXid, doneXid]).size).toBe(3);
        }
        expect(new Set(prodRows.map((r) => r.xid)).size).toBe(n * 3);

        const added = (await burrowChain()).slice(eventsBefore);
        expect(added.filter((e) => e.type === 'message.posted')).toHaveLength(n);
      });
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

    await world.services.background.settle();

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

    await world.services.background.settle();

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

    // Group commit packed calls into batches of at most GROUP_COMMIT_MAX (12) and cut durable commits sharply.
    const perXid = new Map<string, number>();
    for (const xid of xids) perXid.set(xid, (perXid.get(xid) ?? 0) + 1);
    const batchSizes = [...perXid.values()];
    expect(Math.max(...batchSizes)).toBeGreaterThan(1);
    expect(Math.max(...batchSizes)).toBeLessThanOrEqual(GROUP_COMMIT_MAX);
    expect(perXid.size).toBeGreaterThanOrEqual(Math.ceil(n / GROUP_COMMIT_MAX));
    expect(perXid.size / n).toBeLessThan(0.5);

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
