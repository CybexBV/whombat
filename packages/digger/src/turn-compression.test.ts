import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  estimateMessagesTokens,
  formatCompactionSummaryMessage,
  isCompactionSummaryMessage,
  OVERFLOW_TARGET_RATIO,
} from './compress/index.js';
import type { BeforeModelCallContext } from './loop/types.js';
import { FakeModelTransport, fakeErrorReply, fakeTextReply } from './model/fake.js';
import type { ModelMessage, ModelToolDefinition } from './model/types.js';
import { SessionStore } from './session/store.js';
import { TODO_INJECTION_HEADER, TodoStore } from './tools/index.js';
import { createCompactionBeforeModelCall, overflowRecoveryBudget } from './turn-compression.js';

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

function longText(label: string, chars: number): string {
  return `${label}: ${'alpha beta gamma delta '.repeat(Math.ceil(chars / 23)).slice(0, chars)}`;
}

async function sessionWith(messages: readonly ModelMessage[]) {
  const dir = await mkdtemp(join(tmpdir(), 'digger-turn-compression-'));
  tempDirs.push(dir);
  const store = new SessionStore(dir);
  const session = await store.create();
  await session.appendMany(messages);
  return { store, session };
}

function contextFor(
  session: BeforeModelCallContext['session'],
  extra: Partial<BeforeModelCallContext> = {},
): BeforeModelCallContext {
  return {
    session,
    messages: session.messages,
    system: 'You are Dusty.',
    tools: [],
    model: 'sonnet',
    modelCalls: 1,
    usage: { inputTokens: 0, outputTokens: 0 },
    lastCallUsage: null,
    signal: new AbortController().signal,
    ...extra,
  };
}

const conversation: ModelMessage[] = [
  { role: 'user', content: 'Opening.' },
  { role: 'assistant', content: 'Hello.' },
  { role: 'user', content: 'Please keep the backups on the NAS.' },
  { role: 'assistant', content: longText('plan', 2_000) },
  { role: 'user', content: longText('details', 2_000) },
  { role: 'assistant', content: longText('reply', 2_000) },
  { role: 'user', content: 'What now?' },
];

describe('in-turn compaction hook', () => {
  it('compacts when the provider refused the request as too long, even below the threshold', async () => {
    const { store, session } = await sessionWith(conversation);
    const transport = new FakeModelTransport([
      fakeTextReply('## Goal\nKeep backups on the NAS.', { usage: { inputTokens: 700, outputTokens: 60 } }),
    ]);
    const logs: string[] = [];
    const todos = new TodoStore();
    todos.write([{ id: '1', content: 'Check the NAS schedule', status: 'in_progress' }]);
    const hook = createCompactionBeforeModelCall({
      transport,
      dispatchId: 'd-1',
      todoStore: todos,
      options: { keepRecentTokens: 200 },
      now: () => 1_000,
      log: (m) => logs.push(m),
    });

    // Without the refusal the request is far below the window: nothing happens.
    expect(await hook(contextFor(session))).toBeUndefined();
    expect(transport.requests).toHaveLength(0);

    const patch = await hook(contextFor(session, { forceCompaction: true, overflowLimitTokens: 150_000 }));
    expect(transport.requests).toHaveLength(1);
    const messages = patch?.messages ?? [];
    expect(messages.slice(0, 3)).toEqual(conversation.slice(0, 3));
    const summary = messages.find((m) => isCompactionSummaryMessage(m));
    expect(String(summary?.content)).toContain('Keep backups on the NAS.');
    expect(String(summary?.content)).toContain(TODO_INJECTION_HEADER);
    expect(patch?.usage).toMatchObject({ inputTokens: 700, outputTokens: 60 });
    expect(logs.some((l) => l.includes('too long'))).toBe(true);

    // The checkpoint is in the log: a cold resume reads the compacted history.
    store.evictWarm(session.id);
    const resumed = await store.resume(session.id);
    expect(resumed?.messages.some((m) => isCompactionSummaryMessage(m))).toBe(true);
  });

  it('carries on with a summary written without the model when the summariser keeps failing', async () => {
    const { session } = await sessionWith(conversation);
    const cutOff = () => fakeTextReply('## Goal\nCut off mid', { stopReason: 'max_tokens' });
    const transport = new FakeModelTransport([cutOff(), cutOff(), cutOff()]);
    const logs: string[] = [];
    const tools: ModelToolDefinition[] = [
      { name: 'session_search', description: 'Search past sessions.', inputSchema: { type: 'object' } },
    ];
    const hook = createCompactionBeforeModelCall({
      transport,
      dispatchId: 'd-2',
      todoStore: null,
      options: { contextWindow: 1_500, reserveTokens: 300, keepRecentTokens: 200 },
      now: () => 1_000,
      log: (m) => logs.push(m),
    });

    const patch = await hook(contextFor(session, { tools }));
    expect(transport.requests).toHaveLength(3);
    const summary = (patch?.messages ?? []).find((m) => isCompactionSummaryMessage(m));
    expect(summary).toBeDefined();
    expect(String(summary?.content)).toContain('> details: alpha beta');
    expect(String(summary?.content)).toContain(`session_id='${session.id}'`);
    expect(logs.some((l) => l.includes('without the model'))).toBe(true);
    expect(session.messages.some((m) => isCompactionSummaryMessage(m))).toBe(true);
  });

  it('leaves the messages as they are when the provider is down during routine compaction', async () => {
    const failures = [
      { message: 'Overloaded', code: 'overloaded' as const, retryable: true },
      { message: 'Bad gateway', code: 'server_error' as const, retryable: true, statusCode: 502 },
      { message: 'Upstream timed out', code: 'timeout' as const, retryable: true },
      {
        message: 'fetch failed: ECONNRESET',
        code: 'upstream_incomplete' as const,
        retryable: true,
        credentialState: 'outage' as const,
      },
    ];
    for (const failure of failures) {
      const { store, session } = await sessionWith(conversation);
      const transport = new FakeModelTransport([fakeErrorReply(failure), fakeErrorReply(failure)]);
      const logs: string[] = [];
      const hook = createCompactionBeforeModelCall({
        transport,
        dispatchId: 'd-outage',
        todoStore: null,
        options: { contextWindow: 1_500, reserveTokens: 300, keepRecentTokens: 200 },
        now: () => 1_000,
        log: (m) => logs.push(m),
      });

      // The one failed try still counts against the turn's requests.
      expect(await hook(contextFor(session))).toEqual({ modelRequests: 1 });
      // One try, no summary written without the model, and nothing saved: a later call compacts instead.
      expect(transport.requests).toHaveLength(1);
      expect(session.messages).toEqual(conversation);
      store.evictWarm(session.id);
      expect((await store.resume(session.id))?.messages).toEqual(conversation);
      expect(logs.some((l) => l.includes('skipped after error'))).toBe(true);
    }
  });

  it('still writes the summary without the model when the provider is down and the request no longer fits', async () => {
    const { session } = await sessionWith(conversation);
    const overloaded = { message: 'Overloaded', code: 'overloaded' as const, retryable: true };
    const transport = new FakeModelTransport([
      fakeErrorReply(overloaded),
      fakeErrorReply(overloaded),
      fakeErrorReply(overloaded),
    ]);
    const hook = createCompactionBeforeModelCall({
      transport,
      dispatchId: 'd-outage-forced',
      todoStore: null,
      options: { keepRecentTokens: 200 },
      now: () => 1_000,
      log: () => {},
    });
    const patch = await hook(contextFor(session, { forceCompaction: true, overflowLimitTokens: 150_000 }));
    expect(transport.requests).toHaveLength(3);
    const summary = (patch?.messages ?? []).find((m) => isCompactionSummaryMessage(m));
    expect(String(summary?.content)).toContain('put together without it');
  });

  it('cuts a huge new tool output when there is nothing older to summarise, without a todo note', async () => {
    const messages: ModelMessage[] = [
      formatCompactionSummaryMessage('## Goal\nImport the export.'),
      {
        role: 'assistant',
        content: null,
        toolCalls: [{ id: 'big', name: 'Read', input: { file_path: 'export.csv' } }],
      },
      { role: 'tool', toolCallId: 'big', content: longText('rows', 200_000) },
    ];
    const { session } = await sessionWith(messages);
    const todos = new TodoStore();
    todos.write([{ id: '1', content: 'Import rows', status: 'pending' }]);
    const transport = new FakeModelTransport([]);
    const hook = createCompactionBeforeModelCall({
      transport,
      dispatchId: 'd-3',
      todoStore: todos,
      now: () => 1_000,
      log: () => {},
    });

    const patch = await hook(contextFor(session, { forceCompaction: true, overflowLimitTokens: 30_000 }));
    expect(transport.requests).toHaveLength(0);
    const out = patch?.messages ?? [];
    expect(out).toHaveLength(3);
    expect(String(out[2]?.content).length).toBeLessThan(60_000);
    expect(String(out[2]?.content)).toContain('cut to fit');
    expect(out.some((m) => String(m.content).includes(TODO_INJECTION_HEADER))).toBe(false);
  });

  it('aims at half the size, keeping half as much recent history, on a second refusal in one turn', async () => {
    const history: ModelMessage[] = [{ role: 'user', content: 'Opening.' }];
    for (let i = 0; i < 12; i += 1) {
      history.push({ role: 'assistant', content: longText(`reply-${i}`, 6_000) });
      history.push({ role: 'user', content: longText(`ask-${i}`, 6_000) });
    }
    const keptBy = async (overflowAttempt: number) => {
      const { session } = await sessionWith(history);
      const transport = new FakeModelTransport([fakeTextReply('## Goal\nKeep going.')]);
      const logs: string[] = [];
      const hook = createCompactionBeforeModelCall({
        transport,
        dispatchId: `d-${overflowAttempt}`,
        todoStore: null,
        options: { keepRecentTokens: 8_000 },
        now: () => 1_000,
        log: (m) => logs.push(m),
      });
      const patch = await hook(
        contextFor(session, { forceCompaction: true, overflowLimitTokens: 60_000, overflowAttempt }),
      );
      const out = patch?.messages ?? [];
      const summaryAt = out.findIndex((m) => isCompactionSummaryMessage(m));
      return { kept: estimateMessagesTokens(out.slice(summaryAt + 1)), logs };
    };

    const first = await keptBy(1);
    const second = await keptBy(2);
    expect(first.kept).toBeGreaterThan(0);
    expect(second.kept).toBeLessThan(first.kept * 0.6);
    expect(second.logs.some((l) => l.includes('aiming smaller'))).toBe(true);
    expect(first.logs.some((l) => l.includes('aiming smaller'))).toBe(false);
  });

  it('works out a smaller budget for each further recovery only', () => {
    expect(overflowRecoveryBudget(undefined, 8_000)).toBeNull();
    expect(overflowRecoveryBudget(1, 8_000)).toBeNull();
    expect(overflowRecoveryBudget(2, 8_000)).toEqual({
      targetRatio: OVERFLOW_TARGET_RATIO / 2,
      keepRecentTokens: 4_000,
    });
  });

  it('makes no more summary calls than the turn has requests left, and says how many it made', async () => {
    const cutOff = () => fakeTextReply('## Goal\nCut off mid', { stopReason: 'max_tokens' });
    const run = async (modelRequestsLeft: number | undefined, replies: ReturnType<typeof cutOff>[]) => {
      const { session } = await sessionWith(conversation);
      const transport = new FakeModelTransport(replies);
      const logs: string[] = [];
      const hook = createCompactionBeforeModelCall({
        transport,
        dispatchId: 'd-budget',
        todoStore: null,
        options: { keepRecentTokens: 200 },
        now: () => 1_000,
        log: (m) => logs.push(m),
      });
      const patch = await hook(
        contextFor(session, {
          forceCompaction: true,
          overflowLimitTokens: 150_000,
          ...(modelRequestsLeft !== undefined ? { modelRequestsLeft } : {}),
        }),
      );
      const summary = (patch?.messages ?? []).find((m) => isCompactionSummaryMessage(m));
      return { patch, summary, sent: transport.requests.length, logs };
    };

    // Nothing left (the wrap-up's single request is the answer's): the summary is written without the model.
    const none = await run(0, [fakeTextReply('## Goal\nnever asked')]);
    expect(none.sent).toBe(0);
    expect(none.patch?.modelRequests).toBeUndefined();
    expect(String(none.summary?.content)).toContain('put together without it');
    expect(none.logs.some((l) => l.includes('no model request left'))).toBe(true);

    // Two left and the summariser keeps failing: two tries, not three, then the summary without the model.
    const two = await run(2, [cutOff(), cutOff(), cutOff()]);
    expect(two.sent).toBe(2);
    expect(two.patch?.modelRequests).toBe(2);
    expect(two.summary).toBeDefined();

    // Plenty left, or no cap at all: one good summary is one request.
    const plenty = await run(10, [fakeTextReply('## Goal\nKeep backups on the NAS.')]);
    expect(plenty.sent).toBe(1);
    expect(plenty.patch?.modelRequests).toBe(1);
    const uncapped = await run(undefined, [cutOff(), cutOff(), cutOff()]);
    expect(uncapped.sent).toBe(3);
    expect(uncapped.patch?.modelRequests).toBe(3);
  });

  it('keeps the messages when no request is left and writing without the model is off', async () => {
    const { session } = await sessionWith(conversation);
    const transport = new FakeModelTransport([fakeTextReply('## Goal\nnever asked')]);
    const logs: string[] = [];
    const hook = createCompactionBeforeModelCall({
      transport,
      dispatchId: 'd-none-left',
      todoStore: null,
      options: { keepRecentTokens: 200, fallbackSummary: false },
      now: () => 1_000,
      log: (m) => logs.push(m),
    });
    const patch = await hook(
      contextFor(session, { forceCompaction: true, overflowLimitTokens: 150_000, modelRequestsLeft: 0 }),
    );
    expect(patch).toBeUndefined();
    expect(transport.requests).toHaveLength(0);
    expect(session.messages).toEqual(conversation);
    expect(logs.some((l) => l.includes('skipped after error'))).toBe(true);
  });

  it('hands a caller’s hook what is left of the budget and adds the requests it made', async () => {
    const { session } = await sessionWith(conversation);
    const transport = new FakeModelTransport([fakeTextReply('## Goal\nKeep backups on the NAS.')]);
    const seen: (number | undefined)[] = [];
    const hook = createCompactionBeforeModelCall({
      transport,
      dispatchId: 'd-caller',
      todoStore: null,
      options: { keepRecentTokens: 200 },
      callerHook: (ctx) => {
        seen.push(ctx.modelRequestsLeft);
        return { modelRequests: 1 };
      },
      now: () => 1_000,
      log: () => {},
    });
    const patch = await hook(
      contextFor(session, { forceCompaction: true, overflowLimitTokens: 150_000, modelRequestsLeft: 4 }),
    );
    expect(seen).toEqual([3]);
    expect(patch?.modelRequests).toBe(2);
  });

  it('stops without compacting when the turn is stopped', async () => {
    const { session } = await sessionWith(conversation);
    const stop = new AbortController();
    stop.abort();
    const transport = new FakeModelTransport([fakeTextReply('## Goal\nnever')]);
    const hook = createCompactionBeforeModelCall({
      transport,
      dispatchId: 'd-4',
      todoStore: null,
      now: () => 1_000,
      log: () => {},
    });
    expect(await hook(contextFor(session, { forceCompaction: true, signal: stop.signal }))).toBeUndefined();
    expect(transport.requests).toHaveLength(0);
  });

  it('carries the task list as it is now into a later summary, not the one an earlier summary kept', async () => {
    const { session } = await sessionWith(conversation);
    const todos = new TodoStore();
    todos.write([{ id: '1', content: 'Check the NAS schedule', status: 'in_progress' }]);
    const cutOff = () => fakeTextReply('## Goal\nCut off mid', { stopReason: 'max_tokens' });
    const transport = new FakeModelTransport([
      fakeTextReply('## Goal\nKeep backups on the NAS.'),
      // The second summary fails, so it is written without the model from the first one.
      cutOff(),
      cutOff(),
      cutOff(),
    ]);
    const hook = createCompactionBeforeModelCall({
      transport,
      dispatchId: 'd-5',
      todoStore: todos,
      options: { keepRecentTokens: 200 },
      now: () => 1_000,
      log: () => {},
    });

    const first = await hook(contextFor(session, { forceCompaction: true, overflowLimitTokens: 150_000 }));
    expect(String(first?.messages?.find((m) => isCompactionSummaryMessage(m))?.content)).toContain(
      'Check the NAS schedule',
    );

    // The first task is done and a new one started; the chat grows and is compacted again.
    todos.write([
      { id: '1', content: 'Check the NAS schedule', status: 'completed' },
      { id: '2', content: 'Copy the photos', status: 'in_progress' },
    ]);
    await session.appendMany([
      { role: 'assistant', content: longText('more', 2_000) },
      { role: 'user', content: longText('again', 2_000) },
      { role: 'assistant', content: longText('later', 2_000) },
      { role: 'user', content: 'And now?' },
    ]);
    const second = await hook(contextFor(session, { forceCompaction: true, overflowLimitTokens: 150_000 }));
    const summary = String(second?.messages?.find((m) => isCompactionSummaryMessage(m))?.content);
    expect(summary).toContain('Copy the photos');
    expect(summary).not.toContain('Check the NAS schedule (in_progress)');
    expect(summary.split(TODO_INJECTION_HEADER)).toHaveLength(2);
  });
});
