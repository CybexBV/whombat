/**
 * Commit pipeline 01a/b integration tests: in-transaction search indexing with savepoint isolation,
 * per-burrow FIFO queueing, in-transaction chain cursor with direct-append fallback, leader/follower
 * durable group commit for `run_log` (one audit event per call, no audit batching), maintenance write
 * barrier isolation, crash recovery, and the full managed device command path with both receipt writes.
 *
 * Needs Postgres: advisory locks, savepoints, `pg_current_xact_id()` transaction grouping, `search_documents`,
 * `command_receipts`, and the append-only audit hash chain are all verified against the database.
 */
import { verifyChain } from '@whombat/core';
import { asc, eq, sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { appendSignedEvent, rowToSignedEvent, unmanagedAppendCount } from '../audit/events';
import { runLogLines } from '../commands/agent-runs';
import { registerCommands } from '../commands/index';
import { reactToMessage, sendMessage } from '../commands/messages';
import {
  burrows,
  commandReceipts,
  events,
  messages,
  principals,
  runLog,
  searchDocuments,
} from '../db/schema/index';
import { postMessage } from '../domain/messages';
import { ApiError } from '../lib/errors';
import { type RequestAnswer, RequestControl } from '../managed/dispatcher';
import { ReceiptSettled } from '../managed/receipts';
import type { SessionPrincipal } from '../managed/trust';
import { loadConversationRow } from '../read/conversations';
import { loadPrincipalRow } from '../read/principals';
import { search } from '../read/search';
import { runInDispatchScope } from '../runtime/dispatch-scope';
import { IDS } from '../seed/test-world';
import { extraBurrow, useManagedRuntime } from '../test/managed';
import { holdsBurrowLock } from './lock-scope';
import { GROUP_COMMIT_MAX, Pipeline } from './pipeline';
import { type CommandScope, CommandStopped, runInCommandScope } from './scope';
import { defineCommand } from './types';

const m = useManagedRuntime({ seed: true });
let mara: Awaited<ReturnType<typeof m.enroll>>;
let maraPrincipal: SessionPrincipal;
const keysByActor = new Map<string, string[]>();

const RUN_NUMBER = 1907;

async function rememberKeys(): Promise<void> {
  const rows = await m.t.services.db
    .select({ id: principals.id, publicKey: principals.publicKey })
    .from(principals);
  for (const r of rows) {
    const list = keysByActor.get(r.id) ?? [];
    if (!list.includes(r.publicKey)) list.push(r.publicKey);
    keysByActor.set(r.id, list);
  }
}

async function burrowChain() {
  const rows = await m.t.services.db
    .select()
    .from(events)
    .where(eq(events.burrowId, m.t.burrowId))
    .orderBy(asc(events.seq));
  return rows.map(rowToSignedEvent);
}

async function expectWholeChain(): Promise<number> {
  await m.t.services.background.settle();
  const chain = await burrowChain();
  chain.forEach((e, i) => {
    expect(e.seq).toBe(i + 1);
  });
  const verdict = verifyChain(chain, { keysOf: (id) => keysByActor.get(id), burrowId: m.t.burrowId });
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

const sendInput = (text: string, extra: Record<string, unknown> = {}) => ({
  params: { burrow: 'burrow-hq', conversationId: IDS.billing },
  body: { text, ...extra },
});

async function dispatch(
  request: { id: string; op: string; input: unknown },
  control = new RequestControl(null),
  onAccepted: () => void = () => {},
): Promise<{ answer: RequestAnswer; accepted: boolean }> {
  let answer: RequestAnswer | null = null;
  let accepted = false;
  await m.runtime.dispatcher.handle(
    maraPrincipal,
    request,
    {
      accepted: () => {
        accepted = true;
        onAccepted();
      },
      result: (a) => {
        answer = a;
      },
    },
    control,
  );
  return { answer: answer as unknown as RequestAnswer, accepted };
}

function makeDeferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function makeScope(overrides: Partial<CommandScope> = {}): CommandScope & {
  acceptedCount: number;
  beforeCommitCount: number;
  resultDecidedCount: number;
  xids: string[];
} {
  const scope = {
    active: true,
    accepted: false,
    acceptedCount: 0,
    beforeCommitCount: 0,
    resultDecidedCount: 0,
    xids: [] as string[],
    beforeCommit: async (tx: Parameters<CommandScope['beforeCommit']>[0]) => {
      scope.beforeCommitCount += 1;
      scope.xids.push(await currentXid(tx));
    },
    afterCommit: () => {
      scope.accepted = true;
      scope.acceptedCount += 1;
    },
    resultDecided: () => {
      scope.resultDecidedCount += 1;
    },
    ...overrides,
  };
  return scope;
}

beforeAll(async () => {
  mara = await m.enroll(IDS.mara);
  maraPrincipal = await m.runtime.trust.identify(mara.peerId, mara.publicKey);
  await rememberKeys();
});

describe('full device path with receipts, indexing and crash recovery', () => {
  it('writes both receipts, emits accepted before result, indexes in-tx and appends one audit event', async () => {
    const c = await m.client(mara);
    try {
      const reqId = c.newId();
      const token = 'zephyrplumb1';
      const eventsBefore = (await burrowChain()).length;
      const receiptsBefore = (
        await m.t.services.db.select({ id: commandReceipts.requestId }).from(commandReceipts)
      ).length;
      const markAcceptedSpy = vi.spyOn(m.runtime.receipts, 'markAccepted');
      let acceptedOrder = -1;
      const onAcceptedSpy = vi.spyOn(m.runtime.receipts, 'accepted');
      try {
        const res = await c.request('messages.send', sendInput(`Device note ${token}.`), { id: reqId });
        expect(res).toMatchObject({ t: 'result', kind: 'ok' });
        const acceptedIdx = c.received.findIndex((x) => x.t === 'accepted');
        const resultIdx = c.received.indexOf(res);
        expect(acceptedIdx).toBeGreaterThanOrEqual(0);
        expect(acceptedIdx).toBeLessThan(resultIdx);
        acceptedOrder = acceptedIdx;
        expect(markAcceptedSpy).toHaveBeenCalledTimes(1);
        expect(onAcceptedSpy).toHaveBeenCalledTimes(1);

        const messageId = (res as unknown as { output: { message: { id: string } } }).output.message.id;
        // Search document is present immediately without waiting for background hooks.
        const [doc] = await m.t.services.db
          .select({ id: searchDocuments.id, text: searchDocuments.text })
          .from(searchDocuments)
          .where(eq(searchDocuments.id, messageId));
        expect(doc?.id).toBe(messageId);
        expect(doc?.text).toContain(token);

        const [receipt] = await m.t.services.db
          .select()
          .from(commandReceipts)
          .where(eq(commandReceipts.requestId, reqId));
        expect(receipt).toMatchObject({ state: 'completed', op: 'messages.send' });
        expect(receipt?.acceptedAt).not.toBeNull();
        expect(receipt?.finishedAt).not.toBeNull();

        const receiptsAfter = (
          await m.t.services.db.select({ id: commandReceipts.requestId }).from(commandReceipts)
        ).length;
        expect(receiptsAfter).toBe(receiptsBefore + 1);

        const added = (await burrowChain()).slice(eventsBefore).filter((e) => e.type === 'message.posted');
        expect(added).toHaveLength(1);
        expect(acceptedOrder).toBeGreaterThanOrEqual(0);
      } finally {
        markAcceptedSpy.mockRestore();
        onAcceptedSpy.mockRestore();
      }
    } finally {
      c.close();
      await c.closed;
    }
  });

  it('recovers cleanly across pre-commit cancel, pre-commit crash, post-commit crash and post-commit publish crash', async () => {
    const db = m.t.services.db;

    // 1. Cancel before commit rolls back message, search_documents and audit event together.
    const cancelId = 'pipe_cancel_before_001';
    const cancelToken = 'cinnabarfox1';
    const cancelControl = new RequestControl(null);
    cancelControl.cancelled = true;
    const cancelled = await dispatch(
      { id: cancelId, op: 'messages.send', input: sendInput(`Cancelled ${cancelToken}.`) },
      cancelControl,
    );
    expect(cancelled.accepted).toBe(false);
    expect(cancelled.answer).toMatchObject({ type: 'error', code: 'cancelled' });
    expect(
      await db
        .select()
        .from(messages)
        .where(eq(messages.text, `Cancelled ${cancelToken}.`)),
    ).toEqual([]);
    expect(
      await db
        .select()
        .from(searchDocuments)
        .where(sql`${searchDocuments.text} like ${`%${cancelToken}%`}`),
    ).toEqual([]);
    const [cancelReceipt] = await db
      .select()
      .from(commandReceipts)
      .where(eq(commandReceipts.requestId, cancelId));
    expect(cancelReceipt?.state).toBe('not_executed');

    // 2. Retry of the same id after pre-commit crash (`received`, no message/doc) succeeds once.
    const crashBeforeId = 'pipe_crash_before_001';
    const crashBeforeToken = 'amberlynx2';
    const first = await dispatch({
      id: crashBeforeId,
      op: 'messages.send',
      input: sendInput(`Retried ${crashBeforeToken}.`),
    });
    expect(first.answer).toMatchObject({ type: 'result' });
    const firstMsgId = (first.answer as { output: { message: { id: string } } }).output.message.id;
    // Remove row + search doc and rewind receipt to `received` to mirror a process crash before commit.
    await db.delete(searchDocuments).where(eq(searchDocuments.id, firstMsgId));
    await db.delete(messages).where(eq(messages.id, firstMsgId));
    await db
      .update(commandReceipts)
      .set({ state: 'received', acceptedAt: null, finishedAt: null, outcome: null })
      .where(eq(commandReceipts.requestId, crashBeforeId));
    const replayedBefore = await dispatch({
      id: crashBeforeId,
      op: 'messages.send',
      input: sendInput(`Retried ${crashBeforeToken}.`),
    });
    expect(replayedBefore.answer).toMatchObject({ type: 'result' });
    expect(
      await db
        .select()
        .from(messages)
        .where(eq(messages.text, `Retried ${crashBeforeToken}.`)),
    ).toHaveLength(1);
    expect(
      await db
        .select()
        .from(searchDocuments)
        .where(sql`${searchDocuments.text} like ${`%${crashBeforeToken}%`}`),
    ).toHaveLength(1);

    // 3. Crash after commit, before bus.publish and before `#finish`: message and search doc already durable,
    //    receipt settled as completed/redacted on retry with no duplicate.
    const crashAfterId = 'pipe_crash_after_001';
    const crashAfterToken = 'cobaltwren3';
    const origPublish = m.t.services.bus.publish.bind(m.t.services.bus);
    const revBefore = m.t.services.bus.globalRevision();
    m.t.services.bus.publish = () => {
      throw new Error('simulated crash after commit');
    };
    try {
      const crashed = await dispatch({
        id: crashAfterId,
        op: 'messages.send',
        input: sendInput(`Durable ${crashAfterToken}.`),
      });
      // `accepted` was already committed; the answer is redacted or rejected depending on handler timing,
      // and the bus revision still bumped so read caches invalidate.
      expect(crashed.accepted).toBe(true);
      expect(m.t.services.bus.globalRevision()).toBeGreaterThan(revBefore);
    } finally {
      m.t.services.bus.publish = origPublish;
    }
    const [savedMsg] = await db
      .select({ id: messages.id })
      .from(messages)
      .where(eq(messages.text, `Durable ${crashAfterToken}.`));
    expect(savedMsg).toBeDefined();
    const [savedDoc] = await db
      .select({ id: searchDocuments.id })
      .from(searchDocuments)
      .where(eq(searchDocuments.id, savedMsg?.id ?? ''));
    expect(savedDoc?.id).toBe(savedMsg?.id);
    // Simulate dying before `#finish` wrote the final outcome.
    await db
      .update(commandReceipts)
      .set({ state: 'accepted', outcome: null, finishedAt: null })
      .where(eq(commandReceipts.requestId, crashAfterId));
    const retryAfter = await dispatch({
      id: crashAfterId,
      op: 'messages.send',
      input: sendInput(`Durable ${crashAfterToken}.`),
    });
    expect(retryAfter.answer).toEqual({ type: 'redacted' });
    expect(
      await db
        .select()
        .from(messages)
        .where(eq(messages.text, `Durable ${crashAfterToken}.`)),
    ).toHaveLength(1);
    const [settled] = await db
      .select()
      .from(commandReceipts)
      .where(eq(commandReceipts.requestId, crashAfterId));
    expect(settled).toMatchObject({ state: 'completed', outcome: { kind: 'result', redacted: true } });

    await expectWholeChain();
  });
});

describe('in-transaction search indexing and error isolation', () => {
  it('indexes both reply and promoted thread root inside the commit, and rolls back when a later beforeCommit fails', async () => {
    const db = m.t.services.db;
    const rootRes = await m.t.services.pipeline.commit(
      sendMessage,
      { conversationId: IDS.billing, text: 'Root topic quartzfern1.' },
      { burrowId: m.t.burrowId, actorId: IDS.mara },
    );
    if (rootRes.status !== 'ok') throw new Error(rootRes.status);
    const replyRes = await m.t.services.pipeline.commit(
      sendMessage,
      { conversationId: IDS.billing, threadRootId: rootRes.result.id, text: 'Reply detail quartzfern2.' },
      { burrowId: m.t.burrowId, actorId: IDS.mara },
    );
    if (replyRes.status !== 'ok') throw new Error(replyRes.status);

    const [rootDoc] = await db
      .select()
      .from(searchDocuments)
      .where(eq(searchDocuments.id, rootRes.result.id));
    const [replyDoc] = await db
      .select()
      .from(searchDocuments)
      .where(eq(searchDocuments.id, replyRes.result.id));
    expect(rootDoc?.type).toBe('THREAD');
    expect(replyDoc?.type).toBe('MESSAGE');

    const failAfterIndex = defineCommand({
      name: 'test_fail_after_index',
      schema: z.object({ text: z.string() }),
      async apply(tx, ctx, input) {
        const posted = await sendMessage.apply(tx, ctx, { conversationId: IDS.billing, text: input.text });
        ctx.beforeCommit(async () => {
          throw new Error('later hook failed');
        });
        return posted;
      },
    });
    const token = 'obsidianmoss9';
    await expect(
      m.t.services.pipeline.commit(
        failAfterIndex,
        { text: `Rollback ${token}.` },
        { burrowId: m.t.burrowId, actorId: IDS.mara },
      ),
    ).rejects.toThrow('later hook failed');
    expect(
      await db
        .select()
        .from(messages)
        .where(eq(messages.text, `Rollback ${token}.`)),
    ).toEqual([]);
    expect(
      await db
        .select()
        .from(searchDocuments)
        .where(sql`${searchDocuments.text} like ${`%${token}%`}`),
    ).toEqual([]);

    // Ordinary reaction command remains unchanged.
    const reacted = await m.t.services.pipeline.commit(
      reactToMessage,
      { messageId: rootRes.result.id, value: '👍', on: true },
      { burrowId: m.t.burrowId, actorId: IDS.mara },
    );
    expect(reacted.status).toBe('ok');
  });

  it('isolates a non-fatal search indexing failure inside its savepoint without leaking message text to logs', async () => {
    const db = m.t.services.db;
    const rawSql = m.t.services.sql;
    const privatePhrase = 'velvetbadger-note';
    const logged: unknown[] = [];
    const origError = m.t.services.log.error;
    m.t.services.log.error = (obj: unknown, msg?: string) => {
      logged.push({ obj, msg });
    };
    await rawSql.unsafe(`
      create or replace function test_fail_search_index() returns trigger language plpgsql as $$
      begin
        if new.text like '%${privatePhrase}%' then
          raise exception 'index boom for %', new.text using errcode = 'P0001';
        end if;
        return new;
      end;
      $$;
      drop trigger if exists test_fail_search_index_trg on search_documents;
      create trigger test_fail_search_index_trg before insert on search_documents
        for each row execute function test_fail_search_index();
    `);
    try {
      const res = await dispatch({
        id: 'pipe_index_fail_001',
        op: 'messages.send',
        input: sendInput(`Keep ${privatePhrase} safe.`),
      });
      expect(res.answer).toMatchObject({ type: 'result' });
      const msgId = (res.answer as { output: { message: { id: string } } }).output.message.id;
      const [msg] = await db.select().from(messages).where(eq(messages.id, msgId));
      expect(msg?.text).toBe(`Keep ${privatePhrase} safe.`);
      expect(await db.select().from(searchDocuments).where(eq(searchDocuments.id, msgId))).toEqual([]);
      expect(logged.length).toBeGreaterThanOrEqual(1);
      expect(JSON.stringify(logged)).not.toContain(privatePhrase);
      expect(JSON.stringify(logged)).toContain('P0001');
    } finally {
      m.t.services.log.error = origError;
      await rawSql.unsafe(
        'drop trigger if exists test_fail_search_index_trg on search_documents; drop function if exists test_fail_search_index();',
      );
    }
  });

  it('keeps unsearchable provenance messages out of search_documents and makes ordinary messages searchable', async () => {
    const postAssessed = defineCommand({
      name: 'test_post_assessed',
      schema: z.object({ text: z.string() }),
      async apply(tx, ctx, input) {
        const conversation = await loadConversationRow(tx, IDS.billing);
        if (!conversation) throw new Error('missing conversation');
        return postMessage(ctx, {
          conversation,
          text: input.text,
          dispatch: false,
          provenance: 'feedback_assessment',
        });
      },
    });
    const hidden = await m.t.services.pipeline.commit(
      postAssessed,
      { text: 'Hidden jasperowl7.' },
      { burrowId: m.t.burrowId, actorId: IDS.dusty },
    );
    const visible = await m.t.services.pipeline.commit(
      sendMessage,
      { conversationId: IDS.billing, text: 'Visible jasperowl8.' },
      { burrowId: m.t.burrowId, actorId: IDS.mara },
    );
    if (hidden.status !== 'ok' || visible.status !== 'ok') throw new Error('failed');
    const [burrow] = await m.t.services.db.select().from(burrows).where(eq(burrows.id, m.t.burrowId));
    const viewer = await loadPrincipalRow(m.t.services.db, IDS.mara);
    if (!burrow || !viewer) throw new Error('missing seeded burrow/viewer');
    const foundHidden = await search(
      m.t.services.db,
      viewer,
      burrow,
      { q: 'jasperowl7', type: 'all', limit: 5 },
      new Date(),
    );
    const foundVisible = await search(
      m.t.services.db,
      viewer,
      burrow,
      { q: 'jasperowl8', type: 'all', limit: 5 },
      new Date(),
    );
    expect(foundHidden.results).toEqual([]);
    expect(foundVisible.results.map((r) => r.id)).toContain(visible.result.id);
  });
});

describe('ordering, group commit, audit granularity and error isolation', () => {
  it('packs concurrent run_log writes up to GROUP_COMMIT_MAX with strictly one audit event per call (no batching)', async () => {
    // Prime the seeded run's linked plan step followKey once so subsequent run_log calls emit only `run.log`.
    await m.t.services.pipeline.commit(
      runLogLines,
      { run: RUN_NUMBER, lines: ['prime-plan-follow'] },
      { burrowId: m.t.burrowId, actorId: IDS.dusty },
    );
    const before = await burrowChain();
    const totalCalls = 30;
    const scopes = Array.from({ length: totalCalls }, () => makeScope());
    const results = await Promise.all(
      scopes.map((scope, i) =>
        runInCommandScope(scope, () =>
          m.t.services.pipeline.commit(
            runLogLines,
            { run: RUN_NUMBER, lines: [`$ cmd ${i}`, `ok ${i}`] },
            { burrowId: m.t.burrowId, actorId: IDS.dusty },
          ),
        ),
      ),
    );
    expect(results.every((r) => r.status === 'ok')).toBe(true);
    const counts = results.map((r) => (r.status === 'ok' ? r.result.logCount : -1));
    expect(counts).toEqual([...counts].sort((a, b) => a - b));
    expect(new Set(counts).size).toBe(totalCalls);
    expect(counts[totalCalls - 1]).toBe((counts[0] ?? 0) + (totalCalls - 1) * 2);

    const eventIds = results.flatMap((r) => (r.status === 'ok' ? r.eventIds : []));
    expect(eventIds).toHaveLength(totalCalls);
    expect(new Set(eventIds).size).toBe(totalCalls);

    const perTx = new Map<string, number>();
    for (const scope of scopes) {
      expect(scope.xids).toHaveLength(1);
      expect(scope.acceptedCount).toBe(1);
      const x = scope.xids[0] as string;
      perTx.set(x, (perTx.get(x) ?? 0) + 1);
    }
    expect(Math.max(...perTx.values())).toBeGreaterThan(1);
    expect(Math.max(...perTx.values())).toBeLessThanOrEqual(GROUP_COMMIT_MAX);

    const afterLen = await expectWholeChain();
    expect(afterLen - before.length).toBe(totalCalls);
    const added = (await burrowChain()).slice(before.length);
    expect(added.filter((e) => e.type === 'run.log')).toHaveLength(totalCalls);
  });

  it('uses distinct transactions per call when groupCommit is false (1a)', async () => {
    const pipeline1a = new Pipeline(m.t.services, { groupCommit: false });
    registerCommands(pipeline1a);
    const scopes = Array.from({ length: 6 }, () => makeScope());
    const results = await Promise.all(
      scopes.map((scope, i) =>
        runInCommandScope(scope, () =>
          pipeline1a.commit(
            runLogLines,
            { run: RUN_NUMBER, lines: [`single-${i}`] },
            { burrowId: m.t.burrowId, actorId: IDS.dusty },
          ),
        ),
      ),
    );
    const eventIds = results.flatMap((r) => (r.status === 'ok' ? r.eventIds : []));
    expect(eventIds).toHaveLength(6);
    expect(new Set(scopes.map((s) => s.xids[0])).size).toBe(6);
  });

  it('preserves strict FIFO ordering across interleaved run_log and non-grouped writes and bus frames', async () => {
    const published: string[] = [];
    const off = m.t.services.bus.onFrame((f) => {
      if (f.event.type === 'run.log') published.push(`log:${f.event.lines[0]?.text ?? ''}`);
      else if (f.event.type === 'message.created') published.push(`msg:${f.event.message.text}`);
    });
    const order: string[] = [];
    const barrier = defineCommand({
      name: 'test_order_marker',
      schema: z.object({ label: z.string() }),
      async apply(_tx, ctx, input) {
        order.push(input.label);
        ctx.background(
          'order-bg',
          async () => {
            order.push(`bg:${input.label}`);
          },
          'order-serial',
        );
        return {};
      },
    });
    try {
      const p = m.t.services.pipeline;
      const [s1, s2, sm, s3, s4] = [makeScope(), makeScope(), makeScope(), makeScope(), makeScope()] as const;
      const [l1, l2, msg, l3, l4, mark] = await Promise.all([
        runInCommandScope(s1, () =>
          p.commit(
            runLogLines,
            { run: RUN_NUMBER, lines: ['fifo-1'] },
            { burrowId: m.t.burrowId, actorId: IDS.dusty },
          ),
        ),
        runInCommandScope(s2, () =>
          p.commit(
            runLogLines,
            { run: RUN_NUMBER, lines: ['fifo-2'] },
            { burrowId: m.t.burrowId, actorId: IDS.dusty },
          ),
        ),
        runInCommandScope(sm, () =>
          p.commit(
            sendMessage,
            { conversationId: IDS.billing, text: 'fifo-msg' },
            { burrowId: m.t.burrowId, actorId: IDS.mara },
          ),
        ),
        runInCommandScope(s3, () =>
          p.commit(
            runLogLines,
            { run: RUN_NUMBER, lines: ['fifo-3'] },
            { burrowId: m.t.burrowId, actorId: IDS.dusty },
          ),
        ),
        runInCommandScope(s4, () =>
          p.commit(
            runLogLines,
            { run: RUN_NUMBER, lines: ['fifo-4'] },
            { burrowId: m.t.burrowId, actorId: IDS.dusty },
          ),
        ),
        p.commit(barrier, { label: 'end' }, { burrowId: m.t.burrowId, actorId: IDS.mara }),
      ]);
      expect(mark.status).toBe('ok');
      expect(published.slice(0, 5)).toEqual([
        'log:fifo-1',
        'log:fifo-2',
        'msg:fifo-msg',
        'log:fifo-3',
        'log:fifo-4',
      ]);
      if (
        l1.status !== 'ok' ||
        l2.status !== 'ok' ||
        msg.status !== 'ok' ||
        l3.status !== 'ok' ||
        l4.status !== 'ok'
      ) {
        throw new Error('unexpected status');
      }
      // Non-grouped `sendMessage` sits in its own top-level transaction separating the two `run_log` groups.
      expect(sm.xids[0]).not.toBe(s2.xids[0]);
      expect(sm.xids[0]).not.toBe(s3.xids[0]);
      expect(s1.xids[0]).not.toBe(s3.xids[0]);
    } finally {
      off();
    }
    await m.t.services.background.settle();
    expect(order).toEqual(['end', 'bg:end']);
  });

  it('never groups an unregistered run_log command or two calls sharing a CommandScope', async () => {
    const fakeRunLog = defineCommand({
      name: 'run_log',
      schema: z.object({ tag: z.string() }),
      async apply(_tx, ctx, input) {
        await ctx.emit({
          type: 'run.log',
          kind: 'Code',
          text: null,
          where: 'fake',
          payload: { tag: input.tag },
        });
        return {};
      },
    });
    const [sr1, sf, sr2] = [makeScope(), makeScope(), makeScope()] as const;
    const [real1, fake, real2] = await Promise.all([
      runInCommandScope(sr1, () =>
        m.t.services.pipeline.commit(
          runLogLines,
          { run: RUN_NUMBER, lines: ['real-1'] },
          { burrowId: m.t.burrowId, actorId: IDS.dusty },
        ),
      ),
      runInCommandScope(sf, () =>
        m.t.services.pipeline.commit(
          fakeRunLog,
          { tag: 'unreg' },
          { burrowId: m.t.burrowId, actorId: IDS.dusty },
        ),
      ),
      runInCommandScope(sr2, () =>
        m.t.services.pipeline.commit(
          runLogLines,
          { run: RUN_NUMBER, lines: ['real-2'] },
          { burrowId: m.t.burrowId, actorId: IDS.dusty },
        ),
      ),
    ]);
    if (real1.status !== 'ok' || fake.status !== 'ok' || real2.status !== 'ok') throw new Error('failed');
    expect(new Set([sr1.xids[0], sf.xids[0], sr2.xids[0]]).size).toBe(3);

    const shared = makeScope();
    const [s1, s2] = await runInCommandScope(shared, () =>
      Promise.all([
        m.t.services.pipeline.commit(
          runLogLines,
          { run: RUN_NUMBER, lines: ['scope-1'] },
          { burrowId: m.t.burrowId, actorId: IDS.dusty },
        ),
        m.t.services.pipeline.commit(
          runLogLines,
          { run: RUN_NUMBER, lines: ['scope-2'] },
          { burrowId: m.t.burrowId, actorId: IDS.dusty },
        ),
      ]),
    );
    if (s1.status !== 'ok' || s2.status !== 'ok') throw new Error('failed');
    expect(new Set(shared.xids).size).toBe(2);
    expect(shared.beforeCommitCount).toBe(2);
    expect(shared.acceptedCount).toBe(2);
  });

  it('isolates leader failure, middle follower failure, and CommandScope cancellation without corrupting the batch', async () => {
    const before = await expectWholeChain();

    // Leader fails -> queued follower behind it still succeeds in the next pass.
    const [badLeader, goodAfter] = await Promise.allSettled([
      m.t.services.pipeline.commit(
        runLogLines,
        { run: 999_999, lines: ['nope'] },
        { burrowId: m.t.burrowId, actorId: IDS.dusty },
      ),
      m.t.services.pipeline.commit(
        runLogLines,
        { run: RUN_NUMBER, lines: ['after-bad-leader'] },
        { burrowId: m.t.burrowId, actorId: IDS.dusty },
      ),
    ]);
    expect(badLeader.status).toBe('rejected');
    expect((badLeader as PromiseRejectedResult).reason).toBeInstanceOf(ApiError);
    expect(goodAfter.status).toBe('fulfilled');

    // Middle follower fails with domain error + another cancelled in scope.beforeCommit -> others share tx & succeed.
    const published: string[] = [];
    const off = m.t.services.bus.onFrame((f) => {
      if (f.event.type === 'run.log') published.push(f.event.lines[0]?.text ?? '');
    });
    const okScope = makeScope();
    const okScope2 = makeScope();
    const cancelScope = makeScope({
      beforeCommit: async () => {
        throw new CommandStopped('cancelled in batch');
      },
    });
    const settledScope = makeScope({
      beforeCommit: async () => {
        throw new ReceiptSettled();
      },
    });
    try {
      const settled = await Promise.allSettled([
        runInCommandScope(okScope, () =>
          m.t.services.pipeline.commit(
            runLogLines,
            { run: RUN_NUMBER, lines: ['iso-1'] },
            { burrowId: m.t.burrowId, actorId: IDS.dusty },
          ),
        ),
        m.t.services.pipeline.commit(
          runLogLines,
          { run: 999_999, lines: ['iso-bad'] },
          { burrowId: m.t.burrowId, actorId: IDS.dusty },
        ),
        runInCommandScope(cancelScope, () =>
          m.t.services.pipeline.commit(
            runLogLines,
            { run: RUN_NUMBER, lines: ['iso-cancel'] },
            { burrowId: m.t.burrowId, actorId: IDS.dusty },
          ),
        ),
        runInCommandScope(settledScope, () =>
          m.t.services.pipeline.commit(
            runLogLines,
            { run: RUN_NUMBER, lines: ['iso-settled'] },
            { burrowId: m.t.burrowId, actorId: IDS.dusty },
          ),
        ),
        runInCommandScope(okScope2, () =>
          m.t.services.pipeline.commit(
            runLogLines,
            { run: RUN_NUMBER, lines: ['iso-2'] },
            { burrowId: m.t.burrowId, actorId: IDS.dusty },
          ),
        ),
      ]);
      expect(settled.map((s) => s.status)).toEqual([
        'fulfilled',
        'rejected',
        'rejected',
        'rejected',
        'fulfilled',
      ]);
      expect((settled[2] as PromiseRejectedResult).reason).toBeInstanceOf(CommandStopped);
      expect((settled[3] as PromiseRejectedResult).reason).toBeInstanceOf(ReceiptSettled);
      expect(okScope.acceptedCount).toBe(1);
      expect(okScope2.acceptedCount).toBe(1);
      expect(cancelScope.acceptedCount).toBe(0);
      expect(settledScope.acceptedCount).toBe(0);
      expect(published).toEqual(['iso-1', 'iso-2']);

      // Leader and surviving follower committed in the same outer top-level Postgres transaction,
      // and their surviving audit events stay contiguous.
      expect(okScope.xids[0]).toBeTruthy();
      expect(okScope.xids[0]).toBe(okScope2.xids[0]);
      const ok1Res = (settled[0] as PromiseFulfilledResult<{ status: string; eventIds?: string[] }>).value;
      const ok2Res = (settled[4] as PromiseFulfilledResult<{ status: string; eventIds?: string[] }>).value;
      const [ok1Evt] = await m.t.services.db
        .select()
        .from(events)
        .where(eq(events.id, ok1Res.eventIds?.[0] ?? ''));
      const [ok2Evt] = await m.t.services.db
        .select()
        .from(events)
        .where(eq(events.id, ok2Res.eventIds?.[0] ?? ''));
      expect(ok2Evt?.seq).toBe((ok1Evt?.seq ?? -1) + 1);
      expect(ok2Evt?.prevHash).toBe(ok1Evt?.hash);
    } finally {
      off();
    }

    // Cancelled follower's run_log row was rolled back.
    expect(await m.t.services.db.select().from(runLog).where(eq(runLog.text, 'iso-cancel'))).toEqual([]);
    await expectWholeChain();
    expect(await expectWholeChain()).toBe(before + 3);
  });

  it('aborts the whole batch on a fatal follower error while preserving prior deterministic failure and later queued calls', async () => {
    const before = await expectWholeChain();
    const s1 = makeScope();
    const sFatal = makeScope({
      beforeCommit: async () => {
        throw Object.assign(new Error('serialization failure'), { code: '40001' });
      },
    });
    const settled = await Promise.allSettled([
      runInCommandScope(s1, () =>
        m.t.services.pipeline.commit(
          runLogLines,
          { run: RUN_NUMBER, lines: ['fatal-1'] },
          { burrowId: m.t.burrowId, actorId: IDS.dusty },
        ),
      ),
      m.t.services.pipeline.commit(
        runLogLines,
        { run: 999_999, lines: ['fatal-det'] },
        { burrowId: m.t.burrowId, actorId: IDS.dusty },
      ),
      runInCommandScope(sFatal, () =>
        m.t.services.pipeline.commit(
          runLogLines,
          { run: RUN_NUMBER, lines: ['fatal-3'] },
          { burrowId: m.t.burrowId, actorId: IDS.dusty },
        ),
      ),
      // Barrier non-group commit stays queued untouched and runs in the next pass after the aborted batch.
      m.t.services.pipeline.commit(
        sendMessage,
        { conversationId: IDS.billing, text: 'after-fatal-batch' },
        { burrowId: m.t.burrowId, actorId: IDS.mara },
      ),
    ]);
    expect(settled.map((s) => s.status)).toEqual(['rejected', 'rejected', 'rejected', 'fulfilled']);
    expect((settled[0] as PromiseRejectedResult).reason).toMatchObject({ code: '40001' });
    expect((settled[1] as PromiseRejectedResult).reason).toBeInstanceOf(ApiError);
    expect((settled[2] as PromiseRejectedResult).reason).toMatchObject({ code: '40001' });
    expect(s1.acceptedCount).toBe(0);
    expect(sFatal.acceptedCount).toBe(0);
    expect(await m.t.services.db.select().from(runLog).where(eq(runLog.text, 'fatal-1'))).toEqual([]);
    expect(await expectWholeChain()).toBe(before + 1);
  });

  it('still notifies later committed members when bus.publish throws on an earlier member of a batch', async () => {
    const s1 = makeScope();
    const s2 = makeScope();
    const origPublish = m.t.services.bus.publish.bind(m.t.services.bus);
    const seen: string[] = [];
    m.t.services.bus.publish = (frame) => {
      if (frame.event.type === 'run.log') {
        const text = frame.event.lines[0]?.text ?? '';
        if (text === 'pub-fail-1') throw new Error('listener boom');
        seen.push(text);
      }
      origPublish(frame);
    };
    try {
      const settled = await Promise.allSettled([
        runInCommandScope(s1, () =>
          m.t.services.pipeline.commit(
            runLogLines,
            { run: RUN_NUMBER, lines: ['pub-fail-1'] },
            { burrowId: m.t.burrowId, actorId: IDS.dusty },
          ),
        ),
        runInCommandScope(s2, () =>
          m.t.services.pipeline.commit(
            runLogLines,
            { run: RUN_NUMBER, lines: ['pub-ok-2'] },
            { burrowId: m.t.burrowId, actorId: IDS.dusty },
          ),
        ),
      ]);
      expect(settled[0]?.status).toBe('rejected');
      expect(settled[1]?.status).toBe('fulfilled');
      expect(s1.acceptedCount).toBe(1);
      expect(s2.acceptedCount).toBe(1);
      expect(seen).toEqual(['pub-ok-2']);
    } finally {
      m.t.services.bus.publish = origPublish;
    }
    expect(await m.t.services.db.select().from(runLog).where(eq(runLog.text, 'pub-fail-1'))).toHaveLength(1);
    expect(await m.t.services.db.select().from(runLog).where(eq(runLog.text, 'pub-ok-2'))).toHaveLength(1);
  });

  it('stops pulling followers when maintenance holds writes mid-batch and lets activeWrites drain to zero', async () => {
    const before = await expectWholeChain();
    const leaderInBeforeCommit = makeDeferred();
    const releaseLeader = makeDeferred();
    let leaderXid = '';
    const leaderScope = makeScope({
      beforeCommit: async (tx) => {
        leaderXid = await currentXid(tx);
        leaderInBeforeCommit.resolve();
        await releaseLeader.promise;
      },
    });
    const followerScope = makeScope();
    const p1 = runInCommandScope(leaderScope, () =>
      m.t.services.pipeline.commit(
        runLogLines,
        { run: RUN_NUMBER, lines: ['maint-1'] },
        { burrowId: m.t.burrowId, actorId: IDS.dusty },
      ),
    );
    const p2 = runInCommandScope(followerScope, () =>
      m.t.services.pipeline.commit(
        runLogLines,
        { run: RUN_NUMBER, lines: ['maint-2'] },
        { burrowId: m.t.burrowId, actorId: IDS.dusty },
      ),
    );
    let p2Done = false;
    void p2.then(() => {
      p2Done = true;
    });

    await leaderInBeforeCommit.promise;
    m.t.services.maintenance.drain('backup-test', new Date(), { requestId: 'backup-test', scope: 'writes' });
    let r1: Awaited<typeof p1>;
    try {
      releaseLeader.resolve();
      r1 = await p1;
      expect(r1.status).toBe('ok');
      expect(m.t.services.maintenance.activeWrites).toBe(0);
      expect(p2Done).toBe(false);
      expect(await m.t.services.db.select().from(runLog).where(eq(runLog.text, 'maint-2'))).toEqual([]);
    } finally {
      m.t.services.maintenance.resume('backup-test');
    }
    const r2 = await p2;
    expect(r2.status).toBe('ok');
    if (r1.status !== 'ok' || r2.status !== 'ok') throw new Error('failed');
    expect(leaderXid).toBeTruthy();
    expect(leaderXid).not.toBe(followerScope.xids[0]);
    expect(await expectWholeChain()).toBe(before + 2);
  });

  it('does not block a second burrow or transactAccount behind a busy burrow queue', async () => {
    const other = await extraBurrow(m.t.services, mara.accountId, 'Side Burrow');
    await rememberKeys();
    const entered = makeDeferred();
    const release = makeDeferred();
    const held = m.t.services.pipeline.transact(m.t.burrowId, async () => {
      entered.resolve();
      await release.promise;
      return 'held';
    });
    await entered.promise;
    try {
      const accountRes = await m.t.services.pipeline.transactAccount(async () => 'account-ok');
      expect(accountRes).toBe('account-ok');
      const otherRes = await m.t.services.pipeline.transact(other.burrowId, async () => 'other-ok');
      expect(otherRes.result).toBe('other-ok');
    } finally {
      release.resolve();
    }
    expect((await held).result).toBe('held');
  });

  it('re-reads chain head after direct appendSignedEvent, rewinds on attempt rollback, and respects dispatch scope and lock state', async () => {
    const before = await expectWholeChain();
    const genBefore = unmanagedAppendCount();
    const out = await m.t.services.pipeline.transact(m.t.burrowId, async (session) => {
      expect(holdsBurrowLock()).toBe(true);
      const first = await session.append(IDS.mara, {
        type: 'message.posted',
        kind: 'Messages',
        text: null,
        where: 'cursor',
        createdAt: new Date().toISOString(),
        payload: { step: 1 },
      });
      // Direct append bypassing the session cursor must bump unmanagedAppendCount so the next append re-reads head.
      const direct = await appendSignedEvent(session.tx, m.t.services.custody, {
        id: 'evt_direct_cursor_check',
        burrowId: m.t.burrowId,
        actorId: IDS.mara,
        type: 'message.posted',
        kind: 'Messages',
        text: null,
        where: 'cursor',
        createdAt: new Date().toISOString(),
        payload: { step: 2 },
      });
      await expect(
        session.attempt(async () => {
          await session.append(IDS.mara, {
            type: 'message.posted',
            kind: 'Messages',
            text: null,
            where: 'cursor',
            createdAt: new Date().toISOString(),
            payload: { step: 'rolled-back' },
          });
          throw new Error('undo attempt');
        }),
      ).rejects.toThrow('undo attempt');
      const third = await session.append(IDS.mara, {
        type: 'message.posted',
        kind: 'Messages',
        text: null,
        where: 'cursor',
        createdAt: new Date().toISOString(),
        payload: { step: 3 },
      });
      return { first, direct, third };
    });
    expect(holdsBurrowLock()).toBe(false);
    expect(unmanagedAppendCount()).toBe(genBefore + 1);
    expect(out.result.direct.seq).toBe(out.result.first.seq + 1);
    expect(out.result.third.seq).toBe(out.result.direct.seq + 1);
    expect(out.result.third.prevHash).toBe(out.result.direct.hash);
    expect(await expectWholeChain()).toBe(before + 3);

    // Distinct dispatch scopes inside a grouped batch still see their own lock state.
    const locksSeen: boolean[] = [];
    const scopeA = {
      beforeCommit: async () => {
        locksSeen.push(holdsBurrowLock());
      },
    };
    const scopeB = {
      beforeCommit: async () => {
        locksSeen.push(holdsBurrowLock());
      },
    };
    await Promise.all([
      runInDispatchScope(
        { dispatchId: 'dsp_a', agentId: IDS.dusty, onBehalfOfAccountId: mara.accountId },
        () =>
          runInCommandScope(makeScope(scopeA), () =>
            m.t.services.pipeline.commit(
              runLogLines,
              { run: RUN_NUMBER, lines: ['dsp-a'] },
              { burrowId: m.t.burrowId, actorId: IDS.dusty },
            ),
          ),
      ),
      runInDispatchScope(
        { dispatchId: 'dsp_b', agentId: IDS.dusty, onBehalfOfAccountId: mara.accountId },
        () =>
          runInCommandScope(makeScope(scopeB), () =>
            m.t.services.pipeline.commit(
              runLogLines,
              { run: RUN_NUMBER, lines: ['dsp-b'] },
              { burrowId: m.t.burrowId, actorId: IDS.dusty },
            ),
          ),
      ),
    ]);
    expect(locksSeen).toEqual([true, true]);
    expect(holdsBurrowLock()).toBe(false);
  });

  it('honors key rotation and revocation across consecutive commits', async () => {
    const before = await m.t.services.pipeline.commit(
      sendMessage,
      { conversationId: IDS.billing, text: 'before-rot' },
      { burrowId: m.t.burrowId, actorId: IDS.mara },
    );
    const rotated = m.t.services.custody.newPrincipalKeys(IDS.mara);
    const [orig] = await m.t.services.db.select().from(principals).where(eq(principals.id, IDS.mara));
    await m.t.services.db
      .update(principals)
      .set({
        publicKey: rotated.publicKey,
        fingerprint: rotated.fingerprint,
        secretKeyEnc: rotated.secretKeyEnc,
      })
      .where(eq(principals.id, IDS.mara));
    await rememberKeys();
    try {
      const after = await m.t.services.pipeline.commit(
        sendMessage,
        { conversationId: IDS.billing, text: 'after-rot' },
        { burrowId: m.t.burrowId, actorId: IDS.mara },
      );
      if (before.status !== 'ok' || after.status !== 'ok') throw new Error('failed');
      const [bEvt] = await m.t.services.db
        .select({ signer: events.signer })
        .from(events)
        .where(eq(events.id, before.eventIds[0] as string));
      const [aEvt] = await m.t.services.db
        .select({ signer: events.signer })
        .from(events)
        .where(eq(events.id, after.eventIds[0] as string));
      expect(aEvt?.signer).toBe(rotated.publicKey);
      expect(aEvt?.signer).not.toBe(bEvt?.signer);

      await m.t.services.db
        .update(principals)
        .set({ revokedAt: new Date() })
        .where(eq(principals.id, IDS.mara));
      await expect(
        m.t.services.pipeline.commit(
          sendMessage,
          { conversationId: IDS.billing, text: 'revoked' },
          { burrowId: m.t.burrowId, actorId: IDS.mara },
        ),
      ).rejects.toMatchObject({ code: 'forbidden' });
    } finally {
      if (orig) {
        await m.t.services.db
          .update(principals)
          .set({
            publicKey: orig.publicKey,
            fingerprint: orig.fingerprint,
            secretKeyEnc: orig.secretKeyEnc,
            revokedAt: null,
          })
          .where(eq(principals.id, IDS.mara));
      }
    }
    await expectWholeChain();
  });

  it('keeps the audit chain contiguous across plain, nested, rollback(), restore-style, and raw SQL savepoint rollbacks', async () => {
    const before = await expectWholeChain();
    const draft = (step: string) => ({
      type: 'message.posted' as const,
      kind: 'Messages' as const,
      text: null,
      where: 'savepoint-cursor',
      createdAt: new Date().toISOString(),
      payload: { step },
    });

    // Exact plain tx.transaction rollback without session.attempt or any tx.execute call.
    const plain = await m.t.services.pipeline.transact(m.t.burrowId, async (s) => {
      const e1 = await s.append(IDS.mara, draft('plain-1'));
      await s.tx
        .transaction(async () => {
          await s.append(IDS.mara, draft('plain-rolled-back'));
          throw new Error('undo');
        })
        .catch(() => {});
      // Ordinary successful plain savepoint must keep working unchanged.
      const e2 = await s.tx.transaction(async () => s.append(IDS.mara, draft('plain-2-kept')));
      // Nested sp.transaction: inner rolls back and is caught, outer continues.
      const e3 = await s.tx.transaction(async (sp) => {
        await sp
          .transaction(async () => {
            await s.append(IDS.mara, draft('nested-inner-rolled-back'));
            throw new Error('undo-inner');
          })
          .catch(() => {});
        return s.append(IDS.mara, draft('nested-3-kept'));
      });
      // Nested sp.transaction: inner succeeds, outer then rolls back.
      await s.tx
        .transaction(async (sp) => {
          await sp.transaction(async () => s.append(IDS.mara, draft('nested-outer-rolled-back')));
          throw new Error('undo-outer');
        })
        .catch(() => {});
      // Explicit sp.rollback() after append.
      await s.tx
        .transaction(async (sp) => {
          await s.append(IDS.mara, draft('explicit-rollback'));
          sp.rollback();
        })
        .catch(() => {});
      // Direct appendSignedEvent inside a rolled-back savepoint.
      await s.tx
        .transaction(async (sp) => {
          await appendSignedEvent(sp, m.t.services.custody, {
            id: 'evt_direct_sp_rolled_back',
            burrowId: m.t.burrowId,
            actorId: IDS.mara,
            ...draft('direct-sp-rolled-back'),
          });
          throw new Error('undo-direct');
        })
        .catch(() => {});
      // Failed append (duplicate id) on the savepoint handle, plus a signing failure inside session.append.
      await s.tx
        .transaction(async (sp) => {
          await appendSignedEvent(sp, m.t.services.custody, {
            id: e1.id,
            burrowId: m.t.burrowId,
            actorId: IDS.mara,
            ...draft('dup-id'),
          });
        })
        .catch(() => {});
      vi.spyOn(m.t.services.custody, 'decrypt').mockImplementationOnce(() => {
        throw new Error('decrypt boom');
      });
      await expect(s.append(IDS.mara, draft('decrypt-failed'))).rejects.toThrow('decrypt boom');
      const e4 = await s.append(IDS.mara, draft('plain-4-after-all'));
      return [e1, e2, e3, e4];
    });
    expect(plain.result.map((e) => e.seq)).toEqual([before + 1, before + 2, before + 3, before + 4]);
    expect(plain.result[1]?.prevHash).toBe(plain.result[0]?.hash);
    expect(plain.result[2]?.prevHash).toBe(plain.result[1]?.hash);
    expect(plain.result[3]?.prevHash).toBe(plain.result[2]?.hash);
    expect(await expectWholeChain()).toBe(before + 4);

    // Raw SQL savepoint rollback, including a PgRaw constructed before append and awaited after.
    const raw = await m.t.services.pipeline.transact(m.t.burrowId, async (s) => {
      const r1 = await s.append(IDS.mara, draft('raw-1'));
      await s.tx.execute(sql`savepoint raw_sp`);
      await s.append(IDS.mara, draft('raw-rolled-back'));
      await s.tx.execute(sql`rollback to savepoint raw_sp`);
      const r2 = await s.append(IDS.mara, draft('raw-2'));
      await s.tx.execute(sql`savepoint raw_sp2`);
      const deferredRollback = s.tx.execute(sql`rollback to savepoint raw_sp2`);
      await s.append(IDS.mara, draft('raw-rolled-back-2'));
      await deferredRollback;
      const r3 = await s.append(IDS.mara, draft('raw-3'));
      return [r1, r2, r3];
    });
    expect(raw.result.map((e) => e.seq)).toEqual([before + 5, before + 6, before + 7]);
    expect(raw.result[1]?.prevHash).toBe(raw.result[0]?.hash);
    expect(raw.result[2]?.prevHash).toBe(raw.result[1]?.hash);
    expect(await expectWholeChain()).toBe(before + 7);

    // Backup-restore pattern: command applies records in plain outer/inner tx.transaction savepoints using ctx.emit.
    const restoreLike = defineCommand({
      name: 'test.restore_like',
      schema: z.object({}),
      async apply(tx, ctx) {
        const kept: number[] = [];
        await tx.transaction(async () => {
          kept.push((await ctx.emit(draft('rec-1'))).seq);
        });
        await tx
          .transaction(async () => {
            await ctx.emit(draft('rec-2-main'));
            await tx.transaction(async () => ctx.emit(draft('rec-2-inner')));
            throw new Error('record 2 failed');
          })
          .catch(() => {});
        await tx.transaction(async () => {
          kept.push((await ctx.emit(draft('rec-3-main'))).seq);
          await tx
            .transaction(async () => {
              await ctx.emit(draft('rec-3-inner-failed'));
              throw new Error('inner optional step failed');
            })
            .catch(() => {});
        });
        kept.push((await ctx.emit(draft('batch-done'))).seq);
        return kept;
      },
    });
    const restored = await m.t.services.pipeline.commit(
      restoreLike,
      {},
      { burrowId: m.t.burrowId, actorId: IDS.mara },
    );
    expect(restored.status).toBe('ok');
    if (restored.status === 'ok') {
      expect(restored.result).toEqual([before + 8, before + 9, before + 10]);
    }
    expect(await expectWholeChain()).toBe(before + 10);
  });

  it('rejects nested same-burrow pipeline writes instead of deadlocking, while allowing cross-burrow and after-commit writes', async () => {
    const other = await extraBurrow(m.t.services, mara.accountId, 'Nested Side Burrow');
    await rememberKeys();
    const afterRuns: string[] = [];

    const outer = await m.t.services.pipeline.transact(m.t.burrowId, async (session) => {
      await expect(m.t.services.pipeline.transact(m.t.burrowId, async () => 'never')).rejects.toThrow(
        /nested pipeline write/i,
      );
      await expect(
        m.t.services.pipeline.commit(
          runLogLines,
          { run: RUN_NUMBER, lines: ['never-grouped'] },
          { burrowId: m.t.burrowId, actorId: IDS.dusty },
        ),
      ).rejects.toThrow(/nested pipeline write/i);

      // Cross-burrow nested write is allowed, but cycling back to the outer burrow fails immediately.
      const nestedOther = await m.t.services.pipeline.transact(other.burrowId, async () => {
        await expect(m.t.services.pipeline.transact(m.t.burrowId, async () => 'cycle')).rejects.toThrow(
          /nested pipeline write/i,
        );
        return 'other-nested-ok';
      });
      expect(nestedOther.result).toBe('other-nested-ok');

      // An after-commit hook runs once the lock has ended and may write to the same burrow.
      session.after(async () => {
        const res = await m.t.services.pipeline.commit(
          runLogLines,
          { run: RUN_NUMBER, lines: ['after-nested-check'] },
          { burrowId: m.t.burrowId, actorId: IDS.dusty },
        );
        if (res.status === 'ok') afterRuns.push('ok');
      });
      return 'outer-ok';
    });

    expect(outer.result).toBe('outer-ok');
    expect(afterRuns).toEqual(['ok']);

    // Queue remains healthy for subsequent writes.
    const followUp = await m.t.services.pipeline.transact(m.t.burrowId, async () => 'next-ok');
    expect(followUp.result).toBe('next-ok');
    await expectWholeChain();
  });
});
