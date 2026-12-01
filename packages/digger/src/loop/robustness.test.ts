/**
 * The loop gets the job done: failed model calls are retried, half-done answers are picked up again, a conversation
 * that outgrew the context window is compacted and retried, and a turn that runs out of steps or keeps repeating a
 * blocked call ends with a summary instead of an error.
 */
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  FakeModelTransport,
  fakeErrorReply,
  fakeTextReply,
  fakeToolCallReply,
  type ModelErrorInfo,
  type ModelMessage,
} from '../model/index.js';
import { SessionStore } from '../session/index.js';
import { CONTEXT_OVERFLOW_ERROR_CODE, CONTEXT_OVERFLOW_MESSAGE } from '../usage/index.js';
import { WriteRecordStore } from '../writes/index.js';
import {
  ACT_NOW_NOTE,
  type BeforeModelCallContext,
  CONTINUE_NOTE,
  EMPTY_AFTER_TOOLS_NOTE,
  EMPTY_REPLY_NOTE,
  joinAnswerTexts,
  type LoopTool,
  type LoopTurnEvent,
  type RunDiggerLoopOptions,
  runDiggerLoop,
  wrapUpFallbackText,
} from './index.js';

async function makeStores() {
  const profileDir = await mkdtemp(join(tmpdir(), 'digger-robust-'));
  return { sessionStore: new SessionStore(profileDir), writeStore: new WriteRecordStore(profileDir) };
}

function countingTool(name: string, result: (input: Record<string, unknown>) => string = () => 'ok') {
  const runs: Record<string, unknown>[] = [];
  const tool: LoopTool = {
    name,
    description: name,
    inputSchema: { type: 'object' },
    readOnly: true,
    run: (input) => {
      runs.push(input);
      return { content: result(input) };
    },
  };
  return { tool, runs };
}

async function run(
  transport: FakeModelTransport,
  extra: Partial<RunDiggerLoopOptions> = {},
): Promise<{
  result: Awaited<ReturnType<typeof runDiggerLoop>>;
  events: LoopTurnEvent[];
  sessionStore: SessionStore;
}> {
  const { sessionStore, writeStore } = await makeStores();
  const events: LoopTurnEvent[] = [];
  const result = await runDiggerLoop({
    transport,
    sessionStore,
    writeStore,
    dispatchId: `dsp_${Math.random().toString(36).slice(2)}`,
    model: 'claude-sonnet-5-5',
    prompt: 'Do the job',
    emit: (ev) => {
      events.push(ev);
    },
    ...extra,
  });
  return { result, events, sessionStore };
}

function lastMessage(transport: FakeModelTransport, index: number): ModelMessage | undefined {
  return transport.requests[index]?.request.messages.at(-1);
}

const overloaded: ModelErrorInfo = {
  message: 'Overloaded',
  code: 'overloaded',
  statusCode: 529,
  retryable: true,
};

describe('retrying failed model calls', () => {
  it('backs off, then waits out an outage in short steps while saying it is still busy', async () => {
    const sleeps: number[] = [];
    const transport = new FakeModelTransport([
      fakeErrorReply(overloaded),
      fakeErrorReply(overloaded),
      fakeErrorReply(overloaded),
      fakeErrorReply(overloaded),
      fakeTextReply('Back online.'),
    ]);
    const { result, events } = await run(transport, {
      retry: {
        sleep: async (ms) => {
          sleeps.push(ms);
        },
      },
    });

    expect(result.status).toBe('done');
    expect(result.finalText).toBe('Back online.');
    expect(result.modelCalls).toBe(1);
    expect(transport.requests).toHaveLength(5);
    // 2 s and 4 s backoff, then the 15 s and 30 s outage rounds, each waited in steps of at most 15 s.
    expect(sleeps).toEqual([2000, 4000, 15_000, 15_000, 15_000]);
    expect(events.filter((e) => e.type === 'thinking').length).toBeGreaterThanOrEqual(sleeps.length);
  });

  it('gives up after the last outage round', async () => {
    const sleeps: number[] = [];
    const transport = new FakeModelTransport(Array.from({ length: 9 }, () => fakeErrorReply(overloaded)));
    const { result } = await run(transport, { retry: { sleep: async (ms) => void sleeps.push(ms) } });

    expect(result.status).toBe('error');
    // The first try, 2 quick retries and 5 outage rounds.
    expect(transport.requests).toHaveLength(8);
    expect(sleeps.reduce((a, b) => a + b, 0)).toBe(2000 + 4000 + 15_000 + 30_000 + 3 * 60_000);
    expect(Math.max(...sleeps)).toBeLessThanOrEqual(15_000);
  });

  it('stops waiting at once on Stop', async () => {
    const controller = new AbortController();
    const transport = new FakeModelTransport([fakeErrorReply(overloaded), fakeTextReply('never')]);
    const { result, events } = await run(transport, {
      signal: controller.signal,
      retry: {
        sleep: async () => {
          controller.abort();
        },
      },
    });

    expect(result.status).toBe('cancelled');
    expect(transport.requests).toHaveLength(1);
    expect(events.some((e) => e.type === 'error' || e.type === 'final')).toBe(false);
  });

  it('never retries sign-in problems, a limit that lifts much later, or a reply that already streamed text', async () => {
    const now = Date.parse('2026-12-01T10:00:00Z');
    const sleeps: number[] = [];
    const retry = { sleep: async (ms: number) => void sleeps.push(ms) };

    const signin = new FakeModelTransport([
      fakeErrorReply({ message: 'Signed out', code: 'authentication_failed', retryable: true }),
    ]);
    expect((await run(signin, { retry })).result.status).toBe('error');
    expect(signin.requests).toHaveLength(1);

    const later = new FakeModelTransport([
      fakeErrorReply({
        message: 'Rate limited',
        code: 'rate_limit',
        statusCode: 429,
        retryable: true,
        credentialUntil: '2026-12-01T11:00:00Z',
      }),
    ]);
    expect((await run(later, { retry, now: () => now })).result.status).toBe('error');
    expect(later.requests).toHaveLength(1);

    const streamed = new FakeModelTransport([
      [
        { type: 'text_delta', text: 'Half an answer' },
        { type: 'error', error: overloaded },
      ],
    ]);
    expect((await run(streamed, { retry })).result.status).toBe('error');
    expect(streamed.requests).toHaveLength(1);
    expect(sleeps).toEqual([]);
  });
});

describe('the step limit', () => {
  it('ends a turn that ran out of steps with a summary, answered rather than failed', async () => {
    const { tool, runs } = countingTool('step');
    const transport = new FakeModelTransport([
      fakeToolCallReply([{ id: 's1', name: 'step', input: { n: 1 } }]),
      fakeToolCallReply([{ id: 's2', name: 'step', input: { n: 2 } }]),
      fakeTextReply('I did steps 1 and 2; step 3 is left.'),
    ]);
    const { result, events, sessionStore } = await run(transport, { tools: [tool], stepLimit: 2 });

    expect(result.status).toBe('done');
    expect(result.finalText).toBe('I did steps 1 and 2; step 3 is left.');
    expect(result.modelCalls).toBe(3);
    expect(runs).toHaveLength(2);
    // The last call is told not to use tools, and still carries them so the cached prompt stays the same.
    expect(String(lastMessage(transport, 2)?.content)).toContain('Do not call any tools');
    expect(transport.requests[2]?.request.tools?.map((t) => t.name)).toEqual(['step']);
    expect(events.some((e) => e.type === 'error')).toBe(false);
    expect(events.at(-1)).toEqual({ type: 'answered' });
    const saved = await sessionStore.resume(result.sessionId ?? '');
    expect(saved?.messages.at(-1)).toMatchObject({ role: 'assistant', content: result.finalText });
  });

  it('falls back to a plain sentence when the summary is empty', async () => {
    const { tool } = countingTool('step');
    const transport = new FakeModelTransport([
      fakeToolCallReply([{ id: 's1', name: 'step', input: {} }]),
      fakeTextReply(''),
    ]);
    const { result } = await run(transport, { tools: [tool], stepLimit: 1 });

    expect(result.status).toBe('done');
    expect(result.finalText).toBe(wrapUpFallbackText('step_limit'));
  });
});

describe('half-done answers', () => {
  it('nudges a reply that only announces an action, at most twice per turn', async () => {
    const { tool, runs } = countingTool('read_logs', () => 'no errors');
    const transport = new FakeModelTransport([
      fakeTextReply('Let me now check the logs.'),
      fakeToolCallReply([{ id: 'r1', name: 'read_logs', input: {} }]),
      fakeTextReply('The logs are clean.'),
    ]);
    const { result, sessionStore } = await run(transport, { tools: [tool] });

    expect(result.finalText).toBe('The logs are clean.');
    expect(runs).toHaveLength(1);
    expect(lastMessage(transport, 1)).toMatchObject({ role: 'user', content: ACT_NOW_NOTE });
    const saved = await sessionStore.resume(result.sessionId ?? '');
    expect(saved?.messages.some((m) => m.role === 'user' && m.content === ACT_NOW_NOTE)).toBe(true);

    const stubborn = new FakeModelTransport([
      fakeTextReply('Let me now check.'),
      fakeTextReply('I’ll now check again.'),
      fakeTextReply('Let me now look again.'),
    ]);
    const second = await run(stubborn, { tools: [tool] });
    // Every nudged reply streamed to the person, so the answer keeps them all.
    expect(second.result.finalText).toBe(
      joinAnswerTexts(['Let me now check.', 'I’ll now check again.', 'Let me now look again.']),
    );
    expect(stubborn.requests).toHaveLength(3);

    // Without tools there is nothing to do, so the reply stands.
    const toolless = new FakeModelTransport([fakeTextReply('Let me now check the logs.')]);
    expect((await run(toolless)).result.finalText).toBe('Let me now check the logs.');
  });

  it('asks again after an empty reply, with a note that is never saved', async () => {
    const transport = new FakeModelTransport([fakeTextReply(''), fakeTextReply('Here it is.')]);
    const { result, sessionStore } = await run(transport);

    expect(result.finalText).toBe('Here it is.');
    expect(lastMessage(transport, 1)).toMatchObject({ role: 'user', content: EMPTY_REPLY_NOTE });
    const saved = await sessionStore.resume(result.sessionId ?? '');
    expect(saved?.messages.map((m) => m.role)).toEqual(['user', 'assistant']);
  });

  it('answers with everything said so far when the last reply stays empty after tool work', async () => {
    const { tool } = countingTool('df');
    const transport = new FakeModelTransport([
      fakeToolCallReply([{ id: 'd1', name: 'df', input: {} }], { text: 'Checking the disk.' }),
      fakeTextReply(''),
      fakeTextReply(''),
      fakeTextReply(''),
      fakeTextReply(''),
    ]);
    const { result } = await run(transport, { tools: [tool] });

    expect(result.status).toBe('done');
    expect(result.finalText).toBe('Checking the disk.');
    expect(transport.requests).toHaveLength(5);
    expect(lastMessage(transport, 2)).toMatchObject({ role: 'user', content: EMPTY_AFTER_TOOLS_NOTE });
  });

  it('asks a reply cut off at the output limit to carry on, and joins the pieces into one answer', async () => {
    const transport = new FakeModelTransport([
      fakeTextReply('Part one, ', { stopReason: 'max_tokens' }),
      fakeTextReply('part two, ', { stopReason: 'max_tokens' }),
      fakeTextReply('the end.'),
    ]);
    const { result } = await run(transport);

    expect(result.finalText).toBe('Part one, part two, the end.');
    expect(lastMessage(transport, 1)).toMatchObject({ role: 'user', content: CONTINUE_NOTE });
  });

  it('retries a tool call cut off at the output limit with more room, without running the cut-off call', async () => {
    const { tool, runs } = countingTool('Write');
    const call = { id: 'w1', name: 'Write', input: { file_path: 'a.txt', content: 'long' } };
    const transport = new FakeModelTransport([
      fakeToolCallReply([call], { stopReason: 'max_tokens' }),
      fakeToolCallReply([{ ...call, id: 'w2' }]),
      fakeTextReply('Saved.'),
    ]);
    const { result } = await run(transport, { tools: [tool], maxTokens: 4096 });

    expect(result.finalText).toBe('Saved.');
    expect(runs).toHaveLength(1);
    expect(transport.requests.map((r) => r.request.maxTokens)).toEqual([4096, 8192, 8192]);
    expect(transport.requests[1]?.request.messages.some((m) => m.role === 'assistant')).toBe(false);

    // Without an output limit to raise, the cut-off call is refused and the model is told to split the work.
    const unbounded = new FakeModelTransport([
      fakeToolCallReply([call], { stopReason: 'max_tokens' }),
      fakeTextReply('I will split it.'),
    ]);
    const second = countingTool('Write');
    await run(unbounded, { tools: [second.tool] });
    expect(second.runs).toHaveLength(0);
    const refused = unbounded.requests[1]?.request.messages.at(-1);
    expect(refused).toMatchObject({ role: 'tool', toolCallId: 'w1', isError: true });
    expect(String(refused?.content)).toContain('smaller calls');
  });
});

describe('the repeat guard', () => {
  it('blocks the next lap of an A-B-A-B cycle with the same results', async () => {
    const a = countingTool('status', () => 'pending');
    const b = countingTool('logs', () => 'nothing new');
    const transport = new FakeModelTransport([
      fakeToolCallReply([{ id: 'a1', name: 'status', input: {} }]),
      fakeToolCallReply([{ id: 'b1', name: 'logs', input: {} }]),
      fakeToolCallReply([{ id: 'a2', name: 'status', input: {} }]),
      fakeToolCallReply([{ id: 'b2', name: 'logs', input: {} }]),
      fakeToolCallReply([{ id: 'a3', name: 'status', input: {} }]),
      fakeTextReply('Still pending; I’ll stop checking for now.'),
    ]);
    const { result } = await run(transport, {
      tools: [a.tool, b.tool],
      repeatGuard: { warnAt: 2, stopAt: 3 },
    });

    expect(result.status).toBe('done');
    expect(a.runs).toHaveLength(2);
    expect(b.runs).toHaveLength(2);
    expect(String(lastMessage(transport, 4)?.content)).toContain('same 2 tool calls');
    expect(lastMessage(transport, 5)).toMatchObject({ role: 'tool', toolCallId: 'a3', isError: true });
  });

  it('lets polling that sees a new result each time carry on', async () => {
    let n = 0;
    const poll = countingTool('job_status', () => `step ${++n}`);
    const transport = new FakeModelTransport([
      ...Array.from({ length: 6 }, (_, i) =>
        fakeToolCallReply([{ id: `p${i}`, name: 'job_status', input: {} }]),
      ),
      fakeTextReply('The job finished.'),
    ]);
    const { result } = await run(transport, { tools: [poll.tool], repeatGuard: { warnAt: 2, stopAt: 3 } });

    expect(result.finalText).toBe('The job finished.');
    expect(poll.runs).toHaveLength(6);
  });

  it('wraps the turn up when the model keeps making the blocked call', async () => {
    const { tool, runs } = countingTool('lookup', () => 'empty');
    const same = (id: string) => fakeToolCallReply([{ id, name: 'lookup', input: { q: 'x' } }]);
    const transport = new FakeModelTransport([
      same('l1'),
      same('l2'),
      same('l3'),
      same('l4'),
      fakeTextReply('I looked twice and found nothing; try another name.'),
    ]);
    const { result } = await run(transport, {
      tools: [tool],
      repeatGuard: { warnAt: 2, stopAt: 3, wrapUpAfter: 2 },
    });

    expect(result.status).toBe('done');
    expect(result.finalText).toContain('found nothing');
    expect(runs).toHaveLength(2);
    expect(String(lastMessage(transport, 4)?.content)).toContain('Do not call any tools');
  });
});

describe('a conversation that outgrew the context window', () => {
  const overflow: ModelErrorInfo = {
    message: 'prompt is too long: 212000 tokens > 200000 maximum',
    code: 'context_overflow',
    statusCode: 400,
    retryable: false,
  };

  it('compacts and tries again when the provider says the prompt is too long', async () => {
    const contexts: BeforeModelCallContext[] = [];
    const transport = new FakeModelTransport([
      fakeErrorReply({ message: 'Prompt is too long', code: 'native_error', retryable: false }),
      fakeTextReply('Fits now.'),
    ]);
    const { result } = await run(transport, {
      beforeModelCall: (ctx) => {
        contexts.push(ctx);
        return undefined;
      },
    });

    expect(result.finalText).toBe('Fits now.');
    expect(contexts.map((c) => c.forceCompaction === true)).toEqual([false, true]);

    const named = new FakeModelTransport([fakeErrorReply(overflow), fakeTextReply('Fits now.')]);
    const namedContexts: BeforeModelCallContext[] = [];
    await run(named, { beforeModelCall: (ctx) => void namedContexts.push(ctx) });
    expect(namedContexts[1]).toMatchObject({ forceCompaction: true, overflowLimitTokens: 200_000 });
  });

  it('fails in plain words after two recoveries, or at once without a way to compact', async () => {
    const transport = new FakeModelTransport([
      fakeErrorReply(overflow),
      fakeErrorReply(overflow),
      fakeErrorReply(overflow),
      fakeTextReply('never'),
    ]);
    const { result } = await run(transport, { beforeModelCall: () => undefined });
    expect(result.status).toBe('error');
    expect(result.error).toMatchObject({
      code: CONTEXT_OVERFLOW_ERROR_CODE,
      message: CONTEXT_OVERFLOW_MESSAGE,
    });
    expect(transport.requests).toHaveLength(3);

    const bare = new FakeModelTransport([fakeErrorReply(overflow)]);
    const second = await run(bare);
    expect(second.result.error?.code).toBe(CONTEXT_OVERFLOW_ERROR_CODE);
    expect(bare.requests).toHaveLength(1);
  });
});
