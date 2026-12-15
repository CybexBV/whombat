/**
 * Commit pipeline (01a/b) integration tests: full managed device path with both receipt writes,
 * strict FIFO ordering across grouped and ungrouped writes, cross-burrow concurrency, pool connection
 * isolation, crash recovery and mid-batch disconnect handling, maintenance write-barrier isolation,
 * savepoint error isolation, in-transaction chain-head tracking, and one signed audit event per call
 * (no audit batching).
 *
 * Needs Postgres: transactions, advisory locks, savepoints, triggers, backend termination,
 * `command_receipts`, `events`, and `search_documents` are the database's.
 */
import { asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { appendSignedEvent } from '../audit/events';
import { verifyBurrowChain } from '../audit/verify';
import { runLogLines } from '../commands/agent-runs';
import { sendMessage } from '../commands/messages';
import { pauseRun, resumeRun } from '../commands/runs';
import { commandReceipts, events, messages, runLog, runs, searchDocuments } from '../db/schema/index';
import { CancelledBeforeAccept, RequestControl } from '../managed/dispatcher';
import { CommandReceipts } from '../managed/receipts';
import type { BusFrame } from '../realtime/bus';
import { currentDispatchScope, runInDispatchScope } from '../runtime/dispatch-scope';
import { IDS } from '../seed/test-world';
import { extraBurrow, useManagedRuntime } from '../test/managed';
import { holdsBurrowLock } from './lock-scope';
import { GROUP_COMMIT_MAX } from './pipeline';
import { type CommandScope, runInCommandScope } from './scope';

const m = useManagedRuntime({ seed: true });
let mara: Awaited<ReturnType<typeof m.enroll>>;

beforeAll(async () => {
  mara = await m.enroll(IDS.mara);
});

const RUN_NUMBER = 1907;

function sendInput(text: string, threadRootId?: string) {
  return {
    params: { burrow: 'burrow-hq', conversationId: IDS.billing },
    body: { text, ...(threadRootId ? { threadRootId } : {}) },
  };
}

function logInput(tag: string) {
  return { run: RUN_NUMBER, lines: [`line:${tag}`] };
}

async function runRow() {
  const [row] = await m.t.services.db.select().from(runs).where(eq(runs.number, RUN_NUMBER));
  if (!row) throw new Error('Seeded run missing');
  return row;
}

async function expectChainOk() {
  await m.t.services.background.settle();
  const report = await verifyBurrowChain(m.t.services.db, m.t.burrowId);
  expect(report.failures).toEqual([]);
  expect(report.ok).toBe(true);
  return report.checked;
}

async function xidScope(
  onBeforeCommit?: (tx: Parameters<CommandScope['beforeCommit']>[0], xid: string) => Promise<void> | void,
): Promise<{
  scope: CommandScope;
  xid: () => string | null;
  afterCount: () => number;
  heldLock: () => boolean | null;
  dispatchId: () => string | null | undefined;
}> {
  let seenXid: string | null = null;
  let after = 0;
  let lock: boolean | null = null;
  let seenDispatch: string | null | undefined;
  const scope: CommandScope = {
    active: true,
    accepted: false,
    async beforeCommit(tx) {
      lock = holdsBurrowLock();
      seenDispatch = currentDispatchScope()?.dispatchId;
      const [row] = (await tx.execute(sql`select pg_current_xact_id()::text as xid`)) as unknown as {
        xid: string;
      }[];
      seenXid = row?.xid ?? null;
      if (onBeforeCommit && seenXid) await onBeforeCommit(tx, seenXid);
    },
    afterCommit() {
      after += 1;
    },
  };
  return {
    scope,
    xid: () => seenXid,
    afterCount: () => after,
    heldLock: () => lock,
    dispatchId: () => seenDispatch,
  };
}

describe('full device path with both receipt writes and crash recovery', () => {
  it('transitions receipt received -> accepted -> completed, indexes inside commit, and replays duplicates once', async () => {
    const c = await m.client(mara);
    const reqId = c.newId();
    const statesObserved: string[] = [];
    const origCommit = m.t.services.pipeline.commit.bind(m.t.services.pipeline);
    const spy = vi.spyOn(m.t.services.pipeline, 'commit').mockImplementation(async (cmd, input, opts) => {
      const [before] = await m.t.services.db
        .select({ state: commandReceipts.state })
        .from(commandReceipts)
        .where(eq(commandReceipts.requestId, reqId));
      if (before) statesObserved.push(before.state);
      return origCommit(cmd, input, opts);
    });
    const acceptedStates: string[] = [];
    const origAccepted = m.runtime.receipts.accepted.bind(m.runtime.receipts);
    const accSpy = vi.spyOn(m.runtime.receipts, 'accepted').mockImplementation((key) => {
      origAccepted(key);
      if (key.requestId === reqId) acceptedStates.push('accepted_notified');
    });
    const word = 'velvetfalcon';
    try {
      const res = await c.request('messages.send', sendInput(`Receipt test ${word}`), { id: reqId });
      expect(res.t).toBe('result');
      if (res.t !== 'result') return;
      const messageId = (res.output as { message: { id: string } }).message.id;
      const acceptedIdx = c.received.findIndex((x) => x.t === 'accepted' && x.id === reqId);
      const resultIdx = c.received.indexOf(res);
      expect(acceptedIdx).toBeGreaterThanOrEqual(0);
      expect(acceptedIdx).toBeLessThan(resultIdx);
      expect(statesObserved).toEqual(['received']);
      expect(acceptedStates).toEqual(['accepted_notified']);

      // Search document exists immediately and receipt is completed with timestamps.
      const [doc] = await m.t.services.db
        .select({ id: searchDocuments.id })
        .from(searchDocuments)
        .where(eq(searchDocuments.id, messageId));
      expect(doc?.id).toBe(messageId);

      const [receipt] = await m.t.services.db
        .select()
        .from(commandReceipts)
        .where(eq(commandReceipts.requestId, reqId));
      expect(receipt?.state).toBe('completed');
      expect(receipt?.acceptedAt).not.toBeNull();
      expect(receipt?.finishedAt).not.toBeNull();

      // Replaying the same requestId returns the exact same outcome and does not write a second message.
      const replay = await c.request('messages.send', sendInput(`Receipt test ${word}`), { id: reqId });
      expect(replay).toEqual(res);
      const rows = await m.t.services.db
        .select({ id: messages.id })
        .from(messages)
        .where(eq(messages.text, `Receipt test ${word}`));
      expect(rows).toHaveLength(1);
    } finally {
      spy.mockRestore();
      accSpy.mockRestore();
      c.close();
      await c.closed;
    }
    await expectChainOk();
  });

  it('recovers across received, effect-marked, accepted, pending_result, cancelled, and externally-settled receipts', async () => {
    const db = m.t.services.db;
    const principal = await m.runtime.trust.identify(mara.peerId, mara.publicKey);
    const dispatch = async (id: string, text: string, control = new RequestControl(null)) => {
      let answer: unknown;
      await m.runtime.dispatcher.handle(
        principal,
        { id, op: 'messages.send', input: sendInput(text) },
        {
          accepted: () => {},
          result: (a) => {
            answer = a;
          },
        },
        control,
      );
      return answer as Record<string, unknown>;
    };

    // 1. Cancelled before commit: message, event, and in-tx search document all roll back (no orphan index row).
    const cancelWord = 'orphancancelword';
    const cancelCtrl = new RequestControl(null);
    cancelCtrl.cancelled = true;
    const cancelRes = await dispatch('rcpt_cancel_idx_001', `Should not stay ${cancelWord}`, cancelCtrl);
    expect(cancelRes).toMatchObject({ type: 'error', code: 'cancelled' });
    expect(
      await db
        .select()
        .from(searchDocuments)
        .where(sql`${searchDocuments.text} ilike ${`%${cancelWord}%`}`),
    ).toEqual([]);

    // 2. Externally settled receipt during execute -> ReceiptSettled rolls back message and search document.
    const settledWord = 'externallysettledword';
    const settledId = 'rcpt_settled_race_001';
    const origMark = m.runtime.receipts.markAccepted.bind(m.runtime.receipts);
    const markSpy = vi.spyOn(m.runtime.receipts, 'markAccepted').mockImplementationOnce(async (tx, key) => {
      if (key.requestId === settledId) {
        await db
          .update(commandReceipts)
          .set({
            state: 'rejected',
            outcome: { kind: 'error', code: 'unknown_outcome', message: 'settled', retryable: false },
          })
          .where(eq(commandReceipts.requestId, settledId));
      }
      return origMark(tx, key);
    });
    try {
      await dispatch(settledId, `Should rollback ${settledWord}`);
    } finally {
      markSpy.mockRestore();
    }
    expect(
      await db
        .select()
        .from(messages)
        .where(eq(messages.text, `Should rollback ${settledWord}`)),
    ).toEqual([]);
    expect(
      await db
        .select()
        .from(searchDocuments)
        .where(sql`${searchDocuments.text} ilike ${`%${settledWord}%`}`),
    ).toEqual([]);

    // 3. Fresh CommandReceipts instance simulating a restart across crash states.
    const fresh = new CommandReceipts(db, m.t.services.clock);
    const acc = mara.accountId;

    // 3a. Crashed while `received` with no effect mark -> `not_found`, retries cleanly.
    await db.insert(commandReceipts).values({
      principalId: acc,
      op: 'messages.send',
      requestId: 'rcpt_crash_received_1',
      digest: 'd1',
      state: 'received',
      createdAt: new Date(),
    });
    expect(await fresh.status([acc], 'rcpt_crash_received_1')).toEqual({ state: 'not_found' });
    let ran = 0;
    const retryRecv = await fresh.execute(
      { principalId: acc, op: 'messages.send', requestId: 'rcpt_crash_received_1' },
      'd1',
      { endpointId: null, deadlineAt: null },
      async () => {
        ran += 1;
        return { state: 'completed', outcome: { kind: 'result', resultKind: 'ok', output: { ok: true } } };
      },
      () => {},
    );
    expect(ran).toBe(1);
    expect(retryRecv).toMatchObject({ kind: 'outcome', state: 'completed', replayed: false });

    // 3b. Crashed while `received` with an effect mark -> settled `rejected` / `unknown_outcome`, never re-runs.
    await db.insert(commandReceipts).values({
      principalId: acc,
      op: 'messages.send',
      requestId: 'rcpt_crash_effect_1',
      digest: 'd2',
      state: 'received',
      outcome: { kind: 'effect', label: 'ext', at: new Date().toISOString() },
      createdAt: new Date(),
    });
    expect(await fresh.status([acc], 'rcpt_crash_effect_1')).toMatchObject({
      state: 'rejected',
      outcome: { kind: 'error', code: 'unknown_outcome' },
    });
    let ranEffect = 0;
    const retryEffect = await fresh.execute(
      { principalId: acc, op: 'messages.send', requestId: 'rcpt_crash_effect_1' },
      'd2',
      { endpointId: null, deadlineAt: null },
      async () => {
        ranEffect += 1;
        return { state: 'completed', outcome: { kind: 'result', resultKind: 'ok', output: {} } };
      },
      () => {},
    );
    expect(ranEffect).toBe(0);
    expect(retryEffect).toMatchObject({
      kind: 'outcome',
      state: 'rejected',
      outcome: { kind: 'error', code: 'unknown_outcome' },
      replayed: true,
    });

    // 3c. Crashed while `accepted` with no outcome -> `completed` redacted, message + search doc remain intact.
    const c = await m.client(mara);
    const crashAccId = c.newId();
    const crashAccWord = 'crashacceptedword';
    try {
      const sent = await c.request('messages.send', sendInput(`Stay ${crashAccWord}`), { id: crashAccId });
      expect(sent.t).toBe('result');
      await db
        .update(commandReceipts)
        .set({ state: 'accepted', outcome: null, finishedAt: null })
        .where(eq(commandReceipts.requestId, crashAccId));
      expect(await fresh.status([acc], crashAccId)).toMatchObject({
        state: 'completed',
        outcome: { kind: 'result', redacted: true },
      });
      expect(
        await db
          .select()
          .from(searchDocuments)
          .where(sql`${searchDocuments.text} ilike ${`%${crashAccWord}%`}`),
      ).toHaveLength(1);
    } finally {
      c.close();
      await c.closed;
    }

    // 3d. Crashed while `accepted` with `pending_result` -> `rejected` / `unknown_outcome`, never re-runs.
    await db.insert(commandReceipts).values({
      principalId: acc,
      op: 'messages.send',
      requestId: 'rcpt_crash_pending_1',
      digest: 'd4',
      state: 'accepted',
      outcome: { kind: 'pending_result' },
      createdAt: new Date(),
    });
    expect(await fresh.status([acc], 'rcpt_crash_pending_1')).toMatchObject({
      state: 'rejected',
      outcome: { kind: 'error', code: 'unknown_outcome' },
    });
    await expectChainOk();
  });

  it('commits the message and completes its device receipt when in-transaction search indexing fails', async () => {
    const db = m.t.services.db;
    const c = await m.client(mara);
    const reqId = c.newId();
    const failWord = 'triggerindexboom';
    const logged: string[] = [];
    const origError = m.t.services.log.error.bind(m.t.services.log);
    m.t.services.log.error = (obj, msg) => {
      logged.push(msg ?? String(obj));
      origError(obj, msg);
    };
    await m.t.services.sql.unsafe(`
      create or replace function test_fail_search_index() returns trigger language plpgsql as $$
      begin
        if new.text like '%${failWord}%' then
          raise exception 'simulated search index failure';
        end if;
        return new;
      end;
      $$;
      drop trigger if exists trg_test_fail_search_index on search_documents;
      create trigger trg_test_fail_search_index before insert or update on search_documents
        for each row execute function test_fail_search_index();
    `);
    try {
      const res = await c.request('messages.send', sendInput(`Keep me ${failWord}`), { id: reqId });
      expect(res.t).toBe('result');
      const [msg] = await db
        .select()
        .from(messages)
        .where(eq(messages.text, `Keep me ${failWord}`));
      expect(msg).toBeDefined();
      const [doc] = await db
        .select()
        .from(searchDocuments)
        .where(eq(searchDocuments.id, msg?.id ?? ''));
      expect(doc).toBeUndefined();
      const [receipt] = await db.select().from(commandReceipts).where(eq(commandReceipts.requestId, reqId));
      expect(receipt?.state).toBe('completed');
      expect(logged).toContain('message search indexing failed');
    } finally {
      m.t.services.log.error = origError;
      await m.t.services.sql.unsafe(`
        drop trigger if exists trg_test_fail_search_index on search_documents;
        drop function if exists test_fail_search_index();
      `);
      c.close();
      await c.closed;
    }
    await expectChainOk();
  });
});

describe('ordering, isolation, maintenance, and group commit guarantees', () => {
  it('preserves strict FIFO ordering across run_log and non-grouped commands (pause_run stops following run_log)', async () => {
    const pipeline = m.t.services.pipeline;
    const s1 = await xidScope();
    const s2 = await xidScope();
    const sPause = await xidScope();
    const s3 = await xidScope();

    const p1 = runInCommandScope(s1.scope, () =>
      pipeline.commit(runLogLines, logInput('fifo-1'), { burrowId: m.t.burrowId, actorId: IDS.dusty }),
    );
    const p2 = runInCommandScope(s2.scope, () =>
      pipeline.commit(runLogLines, logInput('fifo-2'), { burrowId: m.t.burrowId, actorId: IDS.dusty }),
    );
    const pPause = runInCommandScope(sPause.scope, () =>
      pipeline.commit(pauseRun, { number: RUN_NUMBER }, { burrowId: m.t.burrowId, actorId: IDS.mara }),
    );
    const p3 = runInCommandScope(s3.scope, () =>
      pipeline.commit(runLogLines, logInput('fifo-3'), { burrowId: m.t.burrowId, actorId: IDS.dusty }),
    );

    const [r1, r2, rPause, r3] = await Promise.allSettled([p1, p2, pPause, p3]);
    try {
      expect(r1.status).toBe('fulfilled');
      expect(r2.status).toBe('fulfilled');
      expect(rPause.status).toBe('fulfilled');
      expect(r3.status).toBe('rejected');
      if (r3.status === 'rejected') expect(r3.reason).toMatchObject({ code: 'conflict' });
      // `pause_run` must never share a transaction with `run_log`.
      expect(s1.xid()).not.toBeNull();
      expect(sPause.xid()).not.toBe(s1.xid());
      expect(sPause.xid()).not.toBe(s2.xid());
      // `s1` and `s2` could batch together, and both succeeded before pause.
      expect(s1.xid()).toBe(s2.xid());
    } finally {
      await pipeline.commit(resumeRun, { number: RUN_NUMBER }, { burrowId: m.t.burrowId, actorId: IDS.mara });
    }
    await expectChainOk();
  });

  it('publishes realtime frames in commit order, isolates DispatchScope per follower, and runs cross-burrow writes concurrently', async () => {
    const pipeline = m.t.services.pipeline;
    const frames: number[] = [];
    const off = m.t.services.bus.onFrame((f: BusFrame) => {
      if (f.event.type === 'run.log') {
        for (const l of f.event.lines) frames.push(l.seq);
      }
    });
    const scopes = await Promise.all([xidScope(), xidScope(), xidScope(), xidScope()]);
    const dispatchIds = ['dsp_a', 'dsp_b', 'dsp_c', 'dsp_d'];
    try {
      const settled = await Promise.all(
        scopes.map((s, i) =>
          runInDispatchScope(
            { dispatchId: dispatchIds[i] as string, agentId: IDS.dusty, onBehalfOfAccountId: mara.accountId },
            () =>
              runInCommandScope(s.scope, () =>
                pipeline.commit(runLogLines, logInput(`ord-${i}`), {
                  burrowId: m.t.burrowId,
                  actorId: IDS.dusty,
                }),
              ),
          ),
        ),
      );
      expect(settled.every((r) => r.status === 'ok')).toBe(true);
      expect(frames).toEqual([...frames].sort((a, b) => a - b));
      expect(scopes.map((s) => s.dispatchId())).toEqual(dispatchIds);
      expect(scopes.map((s) => s.heldLock())).toEqual([true, true, true, true]);
      expect(scopes.map((s) => s.afterCount())).toEqual([1, 1, 1, 1]);
      expect(new Set(scopes.map((s) => s.xid())).size).toBe(1);
    } finally {
      off();
    }

    // Two distinct burrows must not block each other on the per-burrow FIFO queue.
    const other = await extraBurrow(m.t.services, mara.accountId, 'Second');
    let releaseA = () => {};
    let enteredA = () => {};
    const waitA = new Promise<void>((r) => {
      releaseA = r;
    });
    const aReady = new Promise<void>((r) => {
      enteredA = r;
    });
    const txA = pipeline.transact(m.t.burrowId, async () => {
      enteredA();
      await waitA;
      return 'a';
    });
    await aReady;
    const txB = await pipeline.transact(other.burrowId, async () => 'b');
    expect(txB.result).toBe('b');
    releaseA();
    expect((await txA).result).toBe('a');
    await expectChainOk();
  });

  it('holds at most one active transaction and pool connection per burrow when many writers queue concurrently', async () => {
    const pipeline = m.t.services.pipeline;
    await m.t.services.background.settle();
    let inFlight = 0;
    let maxInFlight = 0;
    const order: number[] = [];
    let releaseFirst = () => {};
    const firstGate = new Promise<void>((r) => {
      releaseFirst = r;
    });
    let enteredFirst = () => {};
    const firstEntered = new Promise<void>((r) => {
      enteredFirst = r;
    });
    const writes = Array.from({ length: 12 }, (_, i) =>
      pipeline.transact(m.t.burrowId, async (s) => {
        inFlight += 1;
        if (inFlight > maxInFlight) maxInFlight = inFlight;
        order.push(i);
        if (i === 0) {
          enteredFirst();
          await firstGate;
        } else {
          await s.tx.execute(sql`select 1`);
        }
        inFlight -= 1;
      }),
    );
    await firstEntered;
    // While 11 other writers wait in the FIFO queue, only writer 0 holds a Postgres transaction on the pool,
    // leaving the remaining connections free for concurrent reads.
    const [active] = await m.t.services.sql<{ n: number }[]>`
      select count(*)::int as n from pg_stat_activity
      where datname = current_database() and backend_type = 'client backend' and pid <> pg_backend_pid() and state <> 'idle'
    `;
    expect(active?.n ?? 99).toBeLessThanOrEqual(1);
    releaseFirst();
    await Promise.all(writes);
    expect(maxInFlight).toBe(1);
    expect(order).toEqual(Array.from({ length: 12 }, (_, i) => i));
  });

  it('isolates leader failures and follower failures (both savepoint SQL error and beforeCommit cancel)', async () => {
    const pipeline = m.t.services.pipeline;
    const run = await runRow();
    const beforeChain = await expectChainOk();

    // 1. Leader fails -> only leader rejects; queued followers succeed in the next batch.
    const [leadRes, fol1, fol2] = await Promise.allSettled([
      pipeline.commit(
        runLogLines,
        { run: 999999, lines: ['bad-leader'] },
        { burrowId: m.t.burrowId, actorId: IDS.dusty },
      ),
      pipeline.commit(runLogLines, logInput('after-bad-leader-1'), {
        burrowId: m.t.burrowId,
        actorId: IDS.dusty,
      }),
      pipeline.commit(runLogLines, logInput('after-bad-leader-2'), {
        burrowId: m.t.burrowId,
        actorId: IDS.dusty,
      }),
    ]);
    expect(leadRes.status).toBe('rejected');
    expect(fol1.status).toBe('fulfilled');
    expect(fol2.status).toBe('fulfilled');
    expect(await expectChainOk()).toBe(beforeChain + 2);

    // 2. Middle followers fail inside the SAME batch: one via beforeCommit cancel (after run_log + events insert)
    // and one via a Postgres trigger on run_log.
    await m.t.services.sql.unsafe(`
      create or replace function test_fail_run_log() returns trigger language plpgsql as $$
      begin
        if new.text = 'line:boom-sql' then
          raise exception 'simulated run_log failure';
        end if;
        return new;
      end;
      $$;
      drop trigger if exists trg_test_fail_run_log on run_log;
      create trigger trg_test_fail_run_log before insert on run_log
        for each row execute function test_fail_run_log();
    `);
    const midBefore = await expectChainOk();
    const sa = await xidScope();
    const sb = await xidScope(async () => {
      throw new CancelledBeforeAccept();
    });
    const sc = await xidScope();
    const sd = await xidScope();
    const published: string[] = [];
    const off = m.t.services.bus.onFrame((f) => {
      if (f.event.type === 'run.log') published.push(...f.event.lines.map((l) => l.text));
    });
    try {
      const settled = await Promise.allSettled([
        runInCommandScope(sa.scope, () =>
          pipeline.commit(runLogLines, logInput('iso-a'), { burrowId: m.t.burrowId, actorId: IDS.dusty }),
        ),
        runInCommandScope(sb.scope, () =>
          pipeline.commit(runLogLines, logInput('iso-cancel'), {
            burrowId: m.t.burrowId,
            actorId: IDS.dusty,
          }),
        ),
        runInCommandScope(sc.scope, () =>
          pipeline.commit(runLogLines, logInput('boom-sql'), { burrowId: m.t.burrowId, actorId: IDS.dusty }),
        ),
        runInCommandScope(sd.scope, () =>
          pipeline.commit(runLogLines, logInput('iso-d'), { burrowId: m.t.burrowId, actorId: IDS.dusty }),
        ),
      ]);
      expect(settled.map((s) => s.status)).toEqual(['fulfilled', 'rejected', 'rejected', 'fulfilled']);
      if (settled[1]?.status === 'rejected') expect(settled[1].reason).toBeInstanceOf(CancelledBeforeAccept);
      // Leader and surviving follower committed in the exact same transaction.
      expect(sa.xid()).toBe(sd.xid());
      expect(sb.xid()).toBe(sa.xid());
      expect(sb.afterCount()).toBe(0);
      expect(published).toEqual(['line:iso-a', 'line:iso-d']);
      expect(await expectChainOk()).toBe(midBefore + 2);
      const saved = await m.t.services.db
        .select({ text: runLog.text })
        .from(runLog)
        .where(eq(runLog.runId, run.id))
        .orderBy(desc(runLog.seq))
        .limit(2);
      expect(saved.map((r) => r.text)).toEqual(['line:iso-d', 'line:iso-a']);
    } finally {
      off();
      await m.t.services.sql.unsafe(`
        drop trigger if exists trg_test_fail_run_log on run_log;
        drop function if exists test_fail_run_log();
      `);
    }
  });

  it('keeps concurrent calls sharing one CommandScope in separate transactions', async () => {
    const pipeline = m.t.services.pipeline;
    const shared = await xidScope();
    const xids: string[] = [];
    const orig = shared.scope.beforeCommit.bind(shared.scope);
    shared.scope.beforeCommit = async (tx) => {
      await orig(tx);
      const id = shared.xid();
      if (id) xids.push(id);
    };
    const [r1, r2] = await runInCommandScope(shared.scope, () =>
      Promise.all([
        pipeline.commit(runLogLines, logInput('same-scope-1'), {
          burrowId: m.t.burrowId,
          actorId: IDS.dusty,
        }),
        pipeline.commit(runLogLines, logInput('same-scope-2'), {
          burrowId: m.t.burrowId,
          actorId: IDS.dusty,
        }),
      ]),
    );
    expect(r1.status).toBe('ok');
    expect(r2.status).toBe('ok');
    expect(xids).toHaveLength(2);
    expect(xids[0]).not.toBe(xids[1]);
  });

  it('does not pull followers into an open batch once maintenance writesHeld starts', async () => {
    const pipeline = m.t.services.pipeline;
    const beforeChain = await expectChainOk();
    const s1 = await xidScope(async () => {
      // Hold writes while leader is inside the open transaction, before the follower loop polls the queue.
      m.t.services.maintenance.drain('backup-hold', new Date(), {
        requestId: 'backup-hold',
        scope: 'writes',
      });
    });
    const s2 = await xidScope();
    const p1 = runInCommandScope(s1.scope, () =>
      pipeline.commit(runLogLines, logInput('maint-1'), { burrowId: m.t.burrowId, actorId: IDS.dusty }),
    );
    const p2 = runInCommandScope(s2.scope, () =>
      pipeline.commit(runLogLines, logInput('maint-2'), { burrowId: m.t.burrowId, actorId: IDS.dusty }),
    );
    const c = await m.client(mara);
    let deviceSettled = false;
    let devicePromise: ReturnType<typeof c.request> | undefined;
    try {
      expect((await p1).status).toBe('ok');
      expect(await expectChainOk()).toBe(beforeChain + 1);
      // Follower must still be waiting on the barrier.
      expect(s2.xid()).toBeNull();
      expect(m.t.services.maintenance.activeWrites).toBe(0);
      // A device send started during the write hold also waits until resume, then commits cleanly.
      devicePromise = c.request('messages.send', sendInput('device-during-hold')).then((res) => {
        deviceSettled = true;
        return res;
      });
      await Promise.resolve();
      expect(deviceSettled).toBe(false);
    } finally {
      m.t.services.maintenance.resume('backup-hold');
    }
    try {
      expect((await p2).status).toBe('ok');
      expect(s2.xid()).not.toBe(s1.xid());
      expect((await devicePromise)?.t).toBe('result');
      expect(await expectChainOk()).toBeGreaterThanOrEqual(beforeChain + 3);
    } finally {
      c.close();
      await c.closed;
    }
  });

  it('rejects every taken batch member cleanly (no hang) when the backend disconnects mid-batch, and later writes succeed', async () => {
    const pipeline = m.t.services.pipeline;
    const run = await runRow();
    const beforeChain = await expectChainOk();
    const beforeLogs = run.logCount;

    const s1 = await xidScope();
    const s2 = await xidScope(async (tx) => {
      const [pidRow] = (await tx.execute(sql`select pg_backend_pid() as pid`)) as unknown as {
        pid: number;
      }[];
      if (pidRow) {
        // Terminate this transaction's backend from a separate pooled connection while s2 is executing.
        await m.t.services.sql`select pg_terminate_backend(${pidRow.pid})`;
        await tx.execute(sql`select 1`);
      }
    });

    const settled = await Promise.allSettled([
      runInCommandScope(s1.scope, () =>
        pipeline.commit(runLogLines, logInput('kill-1'), { burrowId: m.t.burrowId, actorId: IDS.dusty }),
      ),
      runInCommandScope(s2.scope, () =>
        pipeline.commit(runLogLines, logInput('kill-2'), { burrowId: m.t.burrowId, actorId: IDS.dusty }),
      ),
    ]);
    expect(settled[0]?.status).toBe('rejected');
    expect(settled[1]?.status).toBe('rejected');
    expect(s1.afterCount()).toBe(0);
    expect(s2.afterCount()).toBe(0);
    expect((await runRow()).logCount).toBe(beforeLogs);
    expect(await expectChainOk()).toBe(beforeChain);

    // Subsequent write recovers cleanly on a fresh connection.
    const after = await pipeline.commit(runLogLines, logInput('after-kill'), {
      burrowId: m.t.burrowId,
      actorId: IDS.dusty,
    });
    expect(after.status).toBe('ok');
    expect((await runRow()).logCount).toBe(beforeLogs + 1);
    expect(await expectChainOk()).toBe(beforeChain + 1);
  });

  it('rewinds the in-transaction chain cursor on attempt() rollback and refreshes after direct appendSignedEvent', async () => {
    const beforeChain = await expectChainOk();
    await m.t.services.pipeline.transact(m.t.burrowId, async (session) => {
      const first = await session.append(IDS.dusty, {
        type: 'run.log',
        kind: 'Code',
        text: null,
        where: 'cursor-test',
        createdAt: new Date().toISOString(),
        payload: { step: 1 },
      });
      expect(first.seq).toBe(beforeChain + 1);

      await expect(
        session.attempt(async () => {
          const doomed = await session.append(IDS.dusty, {
            type: 'run.log',
            kind: 'Code',
            text: null,
            where: 'cursor-test',
            createdAt: new Date().toISOString(),
            payload: { step: 'doomed' },
          });
          expect(doomed.seq).toBe(beforeChain + 2);
          throw new Error('rollback attempt');
        }),
      ).rejects.toThrow('rollback attempt');

      const direct = await appendSignedEvent(session.tx, m.t.services.custody, {
        id: 'evt_cursor_direct_001',
        burrowId: m.t.burrowId,
        actorId: IDS.dusty,
        type: 'run.log',
        kind: 'Code',
        text: null,
        where: 'cursor-test',
        createdAt: new Date().toISOString(),
        payload: { step: 'direct' },
      });
      expect(direct.seq).toBe(beforeChain + 2);

      const third = await session.append(IDS.dusty, {
        type: 'run.log',
        kind: 'Code',
        text: null,
        where: 'cursor-test',
        createdAt: new Date().toISOString(),
        payload: { step: 3 },
      });
      expect(third.seq).toBe(beforeChain + 3);
      expect(third.prevHash).toBe(direct.hash);
    });
    expect(await expectChainOk()).toBe(beforeChain + 3);
  });

  it('splits bursts above GROUP_COMMIT_MAX into <= 12 per batch with one audit event per call and no batching', async () => {
    const n = GROUP_COMMIT_MAX + 5;
    const beforeChain = await expectChainOk();
    const scopes = await Promise.all(Array.from({ length: n }, () => xidScope()));
    const results = await Promise.all(
      scopes.map((s, i) =>
        runInCommandScope(s.scope, () =>
          m.t.services.pipeline.commit(runLogLines, logInput(`cap-${i}`), {
            burrowId: m.t.burrowId,
            actorId: IDS.dusty,
          }),
        ),
      ),
    );
    expect(results.every((r) => r.status === 'ok')).toBe(true);
    const ids = results.flatMap((r) => (r.status === 'ok' ? r.eventIds : []));
    expect(new Set(ids).size).toBe(ids.length);
    const stored = await m.t.services.db
      .select({ id: events.id, type: events.type })
      .from(events)
      .where(inArray(events.id, ids))
      .orderBy(asc(events.seq));
    expect(stored).toHaveLength(ids.length);
    const byId = new Map(stored.map((r) => [r.id, r.type]));
    expect(stored.filter((r) => r.type === 'run.log')).toHaveLength(n);
    for (const r of results) {
      expect(r.status).toBe('ok');
      if (r.status === 'ok') expect(r.eventIds.filter((id) => byId.get(id) === 'run.log')).toHaveLength(1);
    }
    const perXid = new Map<string, number>();
    for (const s of scopes) {
      const id = s.xid();
      if (id) perXid.set(id, (perXid.get(id) ?? 0) + 1);
    }
    expect(perXid.size).toBeGreaterThanOrEqual(2);
    expect(Math.max(...perXid.values())).toBeLessThanOrEqual(GROUP_COMMIT_MAX);
    expect(await expectChainOk()).toBe(beforeChain + ids.length);

    // Ordinary non-grouped command still works unchanged.
    const msg = await m.t.services.pipeline.commit(
      sendMessage,
      { conversationId: IDS.billing, text: 'Ordinary post after burst.' },
      { burrowId: m.t.burrowId, actorId: IDS.mara },
    );
    expect(msg.status).toBe('ok');
    expect(await expectChainOk()).toBeGreaterThanOrEqual(beforeChain + n + 1);
  });
});
