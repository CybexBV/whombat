/**
 * How a turn ends at its edges: a failed model call frees its stream, retries count against the step limit and the hard
 * cap, a turn at its limit keeps what it already said, a wrap-up that reaches for a tool doesn't become the answer, a
 * cut-off edit keeps its "check the file" note, a turn never ends on the loop's own note, a silent answer stays silent,
 * the loop's own words follow the chat's language, and shortening the conversation spends the turn's own requests.
 */
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { coreTranslator } from '@whombat/core/i18n';
import { describe, expect, it } from 'vitest';
import {
  FakeModelTransport,
  fakeErrorReply,
  fakeTextReply,
  fakeToolCallReply,
  type ModelErrorInfo,
  type ModelEvent,
  type ModelMessage,
  type ModelTransport,
} from '../model/index.js';
import { SessionStore } from '../session/index.js';
import { CONTEXT_OVERFLOW_ERROR_CODE, CONTEXT_OVERFLOW_MESSAGE } from '../usage/index.js';
import { WriteRecordStore } from '../writes/index.js';
import {
  ACT_NOW_NOTE,
  announcesActionWithoutDoingIt,
  type BeforeModelCallContext,
  CONTINUE_NOTE,
  joinAnswerTexts,
  type LoopTool,
  type LoopTurnEvent,
  MAX_CUT_OFF_TOOL_REPLIES,
  type RunDiggerLoopOptions,
  runDiggerLoop,
  SILENT_REPLY,
  wrapUpFallbackText,
  wrapUpNote,
} from './index.js';

async function makeStores() {
  const profileDir = await mkdtemp(join(tmpdir(), 'digger-ends-'));
  return { sessionStore: new SessionStore(profileDir), writeStore: new WriteRecordStore(profileDir) };
}

function countingTool(name: string, result = 'ok') {
  const runs: Record<string, unknown>[] = [];
  const tool: LoopTool = {
    name,
    description: name,
    inputSchema: { type: 'object' },
    readOnly: true,
    run: (input) => {
      runs.push(input);
      return { content: result };
    },
  };
  return { tool, runs };
}

async function run(transport: ModelTransport, extra: Partial<RunDiggerLoopOptions> = {}) {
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
const overflow: ModelErrorInfo = {
  message: 'prompt is too long: 212000 tokens > 200000 maximum',
  code: 'context_overflow',
  statusCode: 400,
  retryable: false,
};
const noWait = { sleep: async () => {} };

describe('a failed model call', () => {
  /** Wraps a fake so every stream it opens is counted, and counted again once it is closed. */
  function closingTransport(fake: FakeModelTransport) {
    const counts = { opened: 0, closed: 0 };
    const transport: ModelTransport = {
      name: 'closing',
      stream(request) {
        counts.opened += 1;
        const inner = fake.stream(request);
        return (async function* () {
          try {
            yield* inner;
          } finally {
            counts.closed += 1;
          }
        })();
      },
    };
    return { transport, counts };
  }

  it('closes its stream before trying again, and when it gives up', async () => {
    const retried = closingTransport(
      new FakeModelTransport([
        fakeErrorReply(overloaded),
        fakeErrorReply(overloaded),
        fakeTextReply('Back.'),
      ]),
    );
    const first = await run(retried.transport, { retry: noWait });
    expect(first.result.finalText).toBe('Back.');
    expect(retried.counts).toEqual({ opened: 3, closed: 3 });

    const failed = closingTransport(
      new FakeModelTransport([
        fakeErrorReply({ message: 'Signed out', code: 'logged_out', retryable: false }),
      ]),
    );
    const second = await run(failed.transport, { retry: noWait });
    expect(second.result.status).toBe('error');
    expect(failed.counts).toEqual({ opened: 1, closed: 1 });
  });

  it('counts its retries against the hard cap', async () => {
    const capped = new FakeModelTransport([
      fakeErrorReply(overloaded),
      fakeErrorReply(overloaded),
      fakeTextReply('never'),
    ]);
    const first = await run(capped, { maxModelCalls: 1, retry: noWait });
    expect(first.result.status).toBe('error');
    expect(capped.requests).toHaveLength(1);

    const roomForOne = new FakeModelTransport([fakeErrorReply(overloaded), fakeTextReply('Back.')]);
    const second = await run(roomForOne, { maxModelCalls: 2, retry: noWait });
    expect(second.result.finalText).toBe('Back.');
    expect(roomForOne.requests).toHaveLength(2);
  });

  it('counts its retries against the step limit, so a turn sends at most one request past it', async () => {
    const { tool, runs } = countingTool('step');
    const retried = new FakeModelTransport([
      fakeToolCallReply([{ id: 's1', name: 'step', input: { n: 1 } }]),
      fakeErrorReply(overloaded),
      fakeToolCallReply([{ id: 's2', name: 'step', input: { n: 2 } }]),
      fakeTextReply('Summed up.'),
    ]);
    const first = await run(retried, { tools: [tool], stepLimit: 3, retry: noWait });
    expect(first.result).toMatchObject({ status: 'done', finalText: 'Summed up.' });
    expect(runs).toHaveLength(2);
    expect(retried.requests).toHaveLength(4);
    expect(lastMessage(retried, 3)).toMatchObject({ role: 'user', content: wrapUpNote('step_limit') });

    // At the limit a failed request is not tried again: the turn sums up instead, once.
    const failing = new FakeModelTransport([
      fakeToolCallReply([{ id: 's1', name: 'step', input: {} }]),
      ...Array.from({ length: 8 }, () => fakeErrorReply(overloaded)),
    ]);
    const second = await run(failing, { tools: [countingTool('step').tool], stepLimit: 2, retry: noWait });
    expect(second.result).toMatchObject({ status: 'done', finalText: wrapUpFallbackText('step_limit') });
    expect(failing.requests).toHaveLength(3);
  });

  it('on the last request the step limit allows, sums the turn up instead of failing it', async () => {
    const step = () => fakeToolCallReply([{ id: 's1', name: 'step', input: {} }]);
    const passing = new FakeModelTransport([step(), fakeErrorReply(overloaded), fakeTextReply('Summed up.')]);
    const first = await run(passing, { tools: [countingTool('step').tool], stepLimit: 2, retry: noWait });
    expect(first.result).toMatchObject({ status: 'done', finalText: 'Summed up.' });
    expect(lastMessage(passing, 2)).toMatchObject({ role: 'user', content: wrapUpNote('step_limit') });

    // A failure a retry can't get past is the person's to hear about.
    const signedOut = new FakeModelTransport([
      step(),
      fakeErrorReply({ message: 'Signed out', code: 'logged_out', retryable: false }),
    ]);
    const second = await run(signedOut, { tools: [countingTool('step').tool], stepLimit: 2, retry: noWait });
    expect(second.result.error?.code).toBe('logged_out');
    expect(signedOut.requests).toHaveLength(2);

    // At a hard cap there is no request left to sum up with.
    const capped = new FakeModelTransport([step(), fakeErrorReply(overloaded), fakeTextReply('never')]);
    const third = await run(capped, { tools: [countingTool('step').tool], maxModelCalls: 2, retry: noWait });
    expect(third.result.status).toBe('error');
    expect(capped.requests).toHaveLength(2);
  });
});

describe('the wrap-up request', () => {
  it('is sent once, and a failure falls back to plain words', async () => {
    const { tool } = countingTool('step');
    const transport = new FakeModelTransport([
      fakeToolCallReply([{ id: 's1', name: 'step', input: {} }]),
      fakeErrorReply(overloaded),
      fakeTextReply('Summed up.'),
    ]);
    const { result } = await run(transport, { tools: [tool], stepLimit: 1, retry: noWait });
    expect(result.status).toBe('done');
    expect(result.finalText).toBe(wrapUpFallbackText('step_limit'));
    expect(transport.requests).toHaveLength(2);
  });

  it('never goes past the hard cap when the turn gets stuck', async () => {
    const same = (id: string) => fakeToolCallReply([{ id, name: 'lookup', input: { q: 'x' } }]);
    const script = () => [same('l1'), same('l2'), same('l3'), same('l4'), fakeTextReply('Found nothing.')];
    const repeatGuard = { warnAt: 2, stopAt: 3, wrapUpAfter: 2 };

    const room = new FakeModelTransport(script());
    const first = await run(room, { tools: [countingTool('lookup').tool], repeatGuard, maxModelCalls: 5 });
    expect(first.result).toMatchObject({ status: 'done', finalText: 'Found nothing.' });
    expect(room.requests).toHaveLength(5);

    const capped = new FakeModelTransport(script());
    const second = await run(capped, { tools: [countingTool('lookup').tool], repeatGuard, maxModelCalls: 4 });
    expect(second.result.status).toBe('max_model_calls');
    expect(capped.requests).toHaveLength(4);
  });
});

describe('a tool call cut off at the output limit', () => {
  it('is not asked for again with more room when its words already streamed', async () => {
    const write = countingTool('Write');
    const call = { id: 'w1', name: 'Write', input: { file_path: 'report.md' } };
    const transport = new FakeModelTransport([
      fakeToolCallReply([call], { text: 'Writing the report now.', stopReason: 'max_tokens' }),
      fakeToolCallReply([{ ...call, id: 'w2' }]),
      fakeTextReply('Saved.'),
    ]);
    const { result } = await run(transport, { tools: [write.tool], maxTokens: 4096 });
    expect(result.finalText).toBe('Saved.');
    expect(transport.requests.map((r) => r.request.maxTokens)).toEqual([4096, 4096, 4096]);
    expect(transport.requests[1]?.request.messages.find((m) => m.role === 'tool')).toMatchObject({
      toolCallId: 'w1',
      isError: true,
    });
    expect(write.runs).toHaveLength(1);
  });
});

describe('a tool call cut off at the output limit again and again', () => {
  it('wraps the turn up instead of spending the step limit on it', async () => {
    const write = countingTool('Write');
    const cutOff = (id: string) =>
      fakeToolCallReply([{ id, name: 'Write', input: { file_path: 'big.txt' } }], {
        stopReason: 'max_tokens',
      });
    const transport = new FakeModelTransport([
      ...Array.from({ length: MAX_CUT_OFF_TOOL_REPLIES }, (_, i) => cutOff(`w${i}`)),
      fakeTextReply('The file was too large to write in one go.'),
    ]);
    const { result } = await run(transport, { tools: [write.tool] });
    expect(result.status).toBe('done');
    expect(write.runs).toHaveLength(0);
    expect(transport.requests).toHaveLength(MAX_CUT_OFF_TOOL_REPLIES + 1);
    expect(lastMessage(transport, MAX_CUT_OFF_TOOL_REPLIES)).toMatchObject({
      role: 'user',
      content: wrapUpNote('stuck'),
    });
  });

  it('counts only replies in a row', async () => {
    const write = countingTool('Write');
    const cutOff = (id: string) =>
      fakeToolCallReply([{ id, name: 'Write', input: { file_path: 'big.txt' } }], {
        stopReason: 'max_tokens',
      });
    const transport = new FakeModelTransport([
      cutOff('w1'),
      cutOff('w2'),
      fakeToolCallReply([{ id: 'p1', name: 'Write', input: { file_path: 'part1.txt' } }]),
      cutOff('w3'),
      cutOff('w4'),
      fakeTextReply('Wrote the first part.'),
    ]);
    const { result } = await run(transport, { tools: [write.tool] });
    expect(result.finalText).toBe('Wrote the first part.');
    expect(write.runs).toHaveLength(1);
  });
});

describe('a turn at its limit keeps what it said', () => {
  it('answers with a reply cut off at the output limit when no call is left to carry on', async () => {
    const capped = new FakeModelTransport([
      fakeTextReply('Part one, ', { stopReason: 'max_tokens' }),
      fakeTextReply('part two', { stopReason: 'max_tokens' }),
    ]);
    const first = await run(capped, { maxModelCalls: 2 });
    expect(first.result.status).toBe('done');
    expect(first.result.finalText).toBe('Part one, part two');
    expect(capped.requests).toHaveLength(2);

    const stepped = new FakeModelTransport([fakeTextReply('Part one', { stopReason: 'max_tokens' })]);
    const second = await run(stepped, { stepLimit: 1 });
    expect(second.result.status).toBe('done');
    expect(second.result.finalText).toBe('Part one');
    expect(stepped.requests).toHaveLength(1);
  });

  it('lets an announced action stand when no call is left to nudge it', async () => {
    const { tool, runs } = countingTool('read_logs');
    const transport = new FakeModelTransport([fakeTextReply('Let me now check the logs.')]);
    const { result } = await run(transport, { tools: [tool], maxModelCalls: 1 });
    expect(result.status).toBe('done');
    expect(result.finalText).toBe('Let me now check the logs.');
    expect(runs).toHaveLength(0);
  });

  it('answers with what was said before an empty last reply instead of asking again', async () => {
    const { tool } = countingTool('df');
    const transport = new FakeModelTransport([
      fakeToolCallReply([{ id: 'd1', name: 'df', input: {} }], { text: 'Checking the disk.' }),
      fakeTextReply(''),
    ]);
    const { result } = await run(transport, { tools: [tool], maxModelCalls: 2 });
    expect(result.status).toBe('done');
    expect(result.finalText).toBe('Checking the disk.');
    expect(transport.requests).toHaveLength(2);
  });

  it('keeps what was said when the cap stops tools from running', async () => {
    const { tool, runs } = countingTool('deploy');
    const transport = new FakeModelTransport([
      fakeToolCallReply([{ id: 'x1', name: 'deploy', input: {} }], { text: 'Starting on it.' }),
    ]);
    const { result } = await run(transport, { tools: [tool], maxModelCalls: 1 });
    expect(result.status).toBe('max_model_calls');
    expect(result.finalText).toBe('Starting on it.');
    expect(runs).toHaveLength(0);
  });

  it('starts the answer afresh after a cut-off reply went on to tools', async () => {
    const { tool } = countingTool('lookup');
    const transport = new FakeModelTransport([
      fakeTextReply('Half a thought ', { stopReason: 'max_tokens' }),
      fakeToolCallReply([{ id: 'l1', name: 'lookup', input: {} }]),
      fakeTextReply('Done.'),
    ]);
    const { result } = await run(transport, { tools: [tool] });
    expect(result.finalText).toBe('Done.');
  });

  it('falls back to the cut-off pieces when the wrap-up gives nothing', async () => {
    const write = countingTool('Write');
    const transport = new FakeModelTransport([
      fakeTextReply('Half an answer, ', { stopReason: 'max_tokens' }),
      fakeToolCallReply([{ id: 'w1', name: 'Write', input: { file_path: 'a.txt' } }], {
        stopReason: 'max_tokens',
      }),
      fakeTextReply(''),
    ]);
    const { result } = await run(transport, { tools: [write.tool], stepLimit: 2, maxTokens: 4096 });
    expect(result.status).toBe('done');
    expect(result.finalText).toBe(joinAnswerTexts(['Half an answer,', wrapUpFallbackText('step_limit')]));
    expect(write.runs).toHaveLength(0);
    expect(transport.requests).toHaveLength(3);
  });
});

describe('the wrap-up call', () => {
  it('ignores a reply that reaches for a tool, and answers with what the turn said', async () => {
    const { tool, runs } = countingTool('step');
    const transport = new FakeModelTransport([
      fakeToolCallReply([{ id: 's1', name: 'step', input: {} }], { text: 'The disk is 40% free.' }),
      fakeToolCallReply([{ id: 's2', name: 'step', input: {} }], { text: 'Let me run the tests.' }),
    ]);
    const { result, sessionStore } = await run(transport, { tools: [tool], stepLimit: 1 });
    expect(result.status).toBe('done');
    expect(result.finalText).toBe(
      joinAnswerTexts(['The disk is 40% free.', wrapUpFallbackText('step_limit')]),
    );
    expect(runs).toHaveLength(1);
    const saved = await sessionStore.resume(result.sessionId ?? '');
    expect(JSON.stringify(saved?.messages)).not.toContain('Let me run the tests.');

    const bare = new FakeModelTransport([
      fakeToolCallReply([{ id: 's1', name: 'step', input: {} }]),
      fakeToolCallReply([{ id: 's2', name: 'step', input: {} }], { text: 'Let me run the tests.' }),
    ]);
    const second = await run(bare, { tools: [countingTool('step').tool], stepLimit: 1 });
    expect(second.result.finalText).toBe(wrapUpFallbackText('step_limit'));
  });

  it('without a summary, answers with the turn’s last words and why it stopped, not every piece', async () => {
    const { tool } = countingTool('step');
    const said = ['Checked the disk.', 'Checked the logs.', 'Restarting the service.'];
    const transport = new FakeModelTransport([
      ...said.map((text, i) => fakeToolCallReply([{ id: `s${i}`, name: 'step', input: { i } }], { text })),
      fakeTextReply(''),
    ]);
    const { result } = await run(transport, { tools: [tool], stepLimit: 3 });
    expect(result.status).toBe('done');
    expect(result.finalText).toBe(joinAnswerTexts([said[2] ?? '', wrapUpFallbackText('step_limit')]));
    expect(result.finalText).not.toContain(said[0]);
    expect(transport.requests).toHaveLength(4);
  });

  it('shortens a conversation that just outgrew the context window first', async () => {
    const contexts: BeforeModelCallContext[] = [];
    const transport = new FakeModelTransport([fakeErrorReply(overflow), fakeTextReply('Summed up.')]);
    const { result } = await run(transport, {
      stepLimit: 1,
      beforeModelCall: (ctx) => void contexts.push(ctx),
    });
    expect(result.finalText).toBe('Summed up.');
    expect(contexts[1]).toMatchObject({ forceCompaction: true, overflowAttempt: 1 });
  });
});

describe('an act-now nudge', () => {
  it('keeps the nudged reply when the model then answers without doing anything', async () => {
    const { tool, runs } = countingTool('deploy_status');
    const nudged = 'The deploy is running. Let me now check on it again.';
    expect(announcesActionWithoutDoingIt(nudged)).toBe(true);
    const transport = new FakeModelTransport([
      fakeTextReply(nudged),
      fakeTextReply('Nothing more to check right now.'),
    ]);
    const { result } = await run(transport, { tools: [tool] });
    expect(lastMessage(transport, 1)).toMatchObject({ role: 'user', content: ACT_NOW_NOTE });
    expect(result.finalText).toBe(joinAnswerTexts([nudged, 'Nothing more to check right now.']));
    expect(runs).toHaveLength(0);
  });

  it('lets an answer of only the silent marker stay silent', async () => {
    const { tool } = countingTool('read_logs');
    const transport = new FakeModelTransport([
      fakeTextReply('Let me now check the logs.'),
      fakeTextReply(SILENT_REPLY),
    ]);
    const { result } = await run(transport, { tools: [tool] });
    expect(lastMessage(transport, 1)).toMatchObject({ role: 'user', content: ACT_NOW_NOTE });
    expect(result.finalText).toBe(SILENT_REPLY);
  });
});

describe('a note asking the model to carry on', () => {
  async function savedMessages(sessionStore: SessionStore, sessionId: string | null) {
    const saved = await sessionStore.resume(sessionId ?? '');
    return saved?.messages ?? [];
  }

  it('is never the last thing a turn saves when the reply after it is empty', async () => {
    const cut = new FakeModelTransport([
      fakeTextReply('Part one', { stopReason: 'max_tokens' }),
      fakeTextReply(''),
    ]);
    const first = await run(cut);
    expect(first.result.finalText).toBe('Part one');
    expect(lastMessage(cut, 1)).toMatchObject({ role: 'user', content: CONTINUE_NOTE });
    const firstSaved = await savedMessages(first.sessionStore, first.result.sessionId);
    expect(firstSaved.at(-1)).toMatchObject({ role: 'assistant', content: 'Part one' });
    expect(firstSaved.some((m) => m.content === CONTINUE_NOTE)).toBe(false);

    const { tool } = countingTool('read_logs');
    const nudged = new FakeModelTransport([
      fakeTextReply('Let me now check the logs.'),
      ...Array.from({ length: 4 }, () => fakeTextReply('')),
    ]);
    const second = await run(nudged, { tools: [tool] });
    expect(second.result.finalText).toBe('Let me now check the logs.');
    const secondSaved = await savedMessages(second.sessionStore, second.result.sessionId);
    expect(secondSaved.map((m) => m.role)).toEqual(['user', 'assistant']);
  });

  it('is saved right before the reply it asked for, as the request sent it', async () => {
    const { tool } = countingTool('lookup');
    const transport = new FakeModelTransport([
      fakeTextReply('Part one, ', { stopReason: 'max_tokens' }),
      fakeToolCallReply([{ id: 'l1', name: 'lookup', input: {} }]),
      fakeTextReply('Done.'),
    ]);
    const { result, sessionStore } = await run(transport, { tools: [tool] });
    expect(result.finalText).toBe('Done.');
    const saved = await savedMessages(sessionStore, result.sessionId);
    expect(saved.map((m) => m.role)).toEqual(['user', 'assistant', 'user', 'assistant', 'tool', 'assistant']);
    expect(saved[2]).toMatchObject({ role: 'user', content: CONTINUE_NOTE });
    // The request that asked to carry on ended where the saved history now continues.
    expect(transport.requests[1]?.request.messages).toHaveLength(3);
    expect(transport.requests[2]?.request.messages.slice(0, 3).map((m) => m.role)).toEqual([
      'user',
      'assistant',
      'user',
    ]);
  });
});

describe('recovering from a conversation that outgrew the context window', () => {
  it('says which recovery each shortening is', async () => {
    const contexts: BeforeModelCallContext[] = [];
    const transport = new FakeModelTransport([
      fakeErrorReply(overflow),
      fakeErrorReply(overflow),
      fakeTextReply('Fits now.'),
    ]);
    const { result } = await run(transport, { beforeModelCall: (ctx) => void contexts.push(ctx) });
    expect(result.finalText).toBe('Fits now.');
    expect(contexts.map((c) => c.overflowAttempt)).toEqual([undefined, 1, 2]);
  });
});

describe('shortening the conversation inside the turn', () => {
  const SUMMARY_SYSTEM = 'Summarise the conversation.';

  /**
   * One model for the turn and its summaries, as the turn's own compaction hook has: every request is counted here,
   * summaries fail, so a hook would spend every attempt it is given.
   */
  function sharedModel(turn: FakeModelTransport) {
    const sent = { turn: 0, summaries: 0 };
    const transport: ModelTransport = {
      name: 'shared',
      stream(request) {
        if (request.system === SUMMARY_SYSTEM) {
          sent.summaries += 1;
          return (async function* (): AsyncGenerator<ModelEvent> {
            yield { type: 'error', error: overloaded };
          })();
        }
        sent.turn += 1;
        return turn.stream(request);
      },
    };
    return { transport, sent };
  }

  /** A compaction hook that asks the model for a summary up to three times, within what the loop gives it. */
  function summarisingHook(transport: ModelTransport, contexts: BeforeModelCallContext[]) {
    return async (ctx: BeforeModelCallContext) => {
      contexts.push(ctx);
      if (!ctx.forceCompaction) return undefined;
      const attempts = Math.min(3, ctx.modelRequestsLeft ?? 3);
      for (let i = 0; i < attempts; i += 1) {
        for await (const _ of transport.stream({
          model: 'm',
          system: SUMMARY_SYSTEM,
          messages: ctx.messages,
        })) {
          // The summary fails; the hook tries again.
        }
      }
      return { messages: ctx.messages.slice(-1), modelRequests: attempts };
    };
  }

  it('leaves the wrap-up’s one request for the summary', async () => {
    const contexts: BeforeModelCallContext[] = [];
    const { transport, sent } = sharedModel(
      new FakeModelTransport([fakeErrorReply(overflow), fakeTextReply('Summed up.')]),
    );
    const { result } = await run(transport, {
      stepLimit: 1,
      beforeModelCall: summarisingHook(transport, contexts),
    });
    expect(result.finalText).toBe('Summed up.');
    expect(contexts[0]?.modelRequestsLeft).toBeUndefined();
    expect(contexts[1]).toMatchObject({ forceCompaction: true, modelRequestsLeft: 0 });
    expect(sent).toEqual({ turn: 2, summaries: 0 });
  });

  it('counts the summary requests against the hard cap', async () => {
    const contexts: BeforeModelCallContext[] = [];
    const { transport, sent } = sharedModel(
      new FakeModelTransport([
        fakeErrorReply(overflow),
        fakeToolCallReply([{ id: 's1', name: 'step', input: {} }]),
        fakeTextReply('never'),
      ]),
    );
    const { result } = await run(transport, {
      tools: [countingTool('step').tool],
      maxModelCalls: 4,
      beforeModelCall: summarisingHook(transport, contexts),
    });
    expect(result.status).toBe('max_model_calls');
    expect(contexts.map((c) => c.modelRequestsLeft)).toEqual([3, 2]);
    expect(sent).toEqual({ turn: 2, summaries: 2 });

    const one = sharedModel(new FakeModelTransport([fakeErrorReply(overflow), fakeTextReply('never')]));
    const capped = await run(one.transport, {
      maxModelCalls: 1,
      beforeModelCall: summarisingHook(one.transport, []),
    });
    expect(capped.result.status).toBe('max_model_calls');
    expect(one.sent).toEqual({ turn: 1, summaries: 0 });
  });

  it('stops at the hard cap when a hook asks the model for more than it was given', async () => {
    const { transport, sent } = sharedModel(
      new FakeModelTransport([fakeErrorReply(overflow), fakeTextReply('never')]),
    );
    const { result } = await run(transport, {
      maxModelCalls: 3,
      beforeModelCall: (ctx) => (ctx.forceCompaction ? { modelRequests: 5 } : undefined),
    });
    expect(result.status).toBe('max_model_calls');
    expect(sent.turn).toBe(1);
  });
});

describe('the loop’s own words', () => {
  const nl = coreTranslator('nl');
  const en = coreTranslator('en');

  it('are Dutch in a Dutch chat', async () => {
    const { tool } = countingTool('step');
    const stepped = new FakeModelTransport([
      fakeToolCallReply([{ id: 's1', name: 'step', input: {} }]),
      fakeTextReply(''),
    ]);
    const first = await run(stepped, { tools: [tool], stepLimit: 1, replyLanguage: 'nl' });
    expect(first.result.finalText).toBe(nl.t('turn.stepLimit'));
    expect(first.result.finalText).not.toBe(en.t('turn.stepLimit'));
    expect(wrapUpFallbackText('stuck', 'nl')).toBe(nl.t('turn.stuckRepeating'));

    const tooLong = new FakeModelTransport([fakeErrorReply(overflow)]);
    const second = await run(tooLong, { replyLanguage: 'nl' });
    expect(second.result.error).toMatchObject({
      code: CONTEXT_OVERFLOW_ERROR_CODE,
      message: nl.t('turn.tooLong'),
    });
    expect(second.events.find((e) => e.type === 'error')).toMatchObject({ message: nl.t('turn.tooLong') });

    const capped = new FakeModelTransport([fakeToolCallReply([{ id: 's1', name: 'step', input: {} }])]);
    const third = await run(capped, { tools: [tool], maxModelCalls: 1, replyLanguage: 'nl' });
    expect(third.result.status).toBe('max_model_calls');
    expect(third.result.error?.message).toBe(nl.t('turn.stepLimit'));
  });

  it('stay English when the language is unknown or missing', async () => {
    const unknown = await run(new FakeModelTransport([fakeErrorReply(overflow)]), { replyLanguage: 'xx' });
    expect(unknown.result.error?.message).toBe(CONTEXT_OVERFLOW_MESSAGE);
    expect(wrapUpFallbackText('step_limit')).toBe(en.t('turn.stepLimit'));
  });
});

describe('an edit cut off on an earlier attempt', () => {
  it('is shown as cut off, not as an earlier finished edit that had the same call id', async () => {
    // Some model servers number calls per reply, so a later call can reuse an earlier one's id.
    const { sessionStore, writeStore } = await makeStores();
    const dispatchId = 'dsp_reused_id';
    const session = await sessionStore.create();
    const first = { file_path: 'a.txt', old_string: 'a', new_string: 'b' };
    const second = { file_path: 'notes.txt', old_string: 'c', new_string: 'd' };
    await session.append({ role: 'user', content: 'Fix both files' }, { dispatchId });
    await session.append(
      { role: 'assistant', content: null, toolCalls: [{ id: 'call_0', name: 'Edit', input: first }] },
      { dispatchId },
    );
    await session.append({ role: 'tool', toolCallId: 'call_0', content: 'Edited a.txt.' }, { dispatchId });
    await writeStore.recordStart(dispatchId, { callId: 'call_0', tool: 'Edit', input: first, attempt: 1 });
    await writeStore.recordResult(dispatchId, {
      callId: 'call_0',
      tool: 'Edit',
      attempt: 1,
      ok: true,
      content: 'Edited a.txt.',
    });
    // The engine stopped while the second edit ran: its call has no result anywhere.
    await session.append(
      { role: 'assistant', content: null, toolCalls: [{ id: 'call_0', name: 'Edit', input: second }] },
      { dispatchId },
    );
    await writeStore.recordStart(dispatchId, { callId: 'call_0', tool: 'Edit', input: second, attempt: 1 });

    const transport = new FakeModelTransport([fakeTextReply('Checked it.')]);
    const result = await runDiggerLoop({
      transport,
      sessionStore,
      writeStore,
      dispatchId,
      attempt: 2,
      resumeSessionId: session.id,
      model: 'claude-sonnet-5-5',
      prompt: 'Fix both files',
      emit: () => {},
    });
    expect(result.status).toBe('done');
    const sent = transport.requests[0]?.request.messages ?? [];
    // The second call is closed as possibly not made, never with the first edit's "Edited a.txt.".
    const closing = sent.filter((m) => m.role === 'tool').at(-1);
    expect(closing).toMatchObject({ role: 'tool', toolCallId: 'call_0', isError: true });
    expect(JSON.stringify(closing)).not.toContain('Edited a.txt.');
  });

  it('leaves a delegated child’s finished writes out of the parent’s history on a retry', async () => {
    const { sessionStore, writeStore } = await makeStores();
    const dispatchId = 'dsp_child_writes';
    const session = await sessionStore.create();
    await session.append({ role: 'user', content: 'Tidy the notes' }, { dispatchId });
    await session.append(
      {
        role: 'assistant',
        content: null,
        toolCalls: [{ id: 'd_1', name: 'delegate_task', input: { goal: 'x' } }],
      },
      { dispatchId },
    );
    await session.append(
      { role: 'tool', toolCallId: 'd_1', content: 'The helper tidied both notes.' },
      { dispatchId },
    );
    // The child's writes are recorded under the parent's dispatch; its model server reused one call id.
    const childId = 'delegate:d_1:0:sa-0-abcd:call_0';
    for (const file of ['a.txt', 'b.txt']) {
      const input = { file_path: file, content: 'tidy' };
      await writeStore.recordStart(dispatchId, { callId: childId, tool: 'Write', input, attempt: 1 });
      await writeStore.recordResult(dispatchId, {
        callId: childId,
        tool: 'Write',
        attempt: 1,
        ok: true,
        content: `Wrote ${file}.`,
      });
    }

    const transport = new FakeModelTransport([fakeTextReply('Done.')]);
    const result = await runDiggerLoop({
      transport,
      sessionStore,
      writeStore,
      dispatchId,
      attempt: 2,
      resumeSessionId: session.id,
      model: 'claude-sonnet-5-5',
      prompt: 'Tidy the notes',
      emit: () => {},
    });
    expect(result.status).toBe('done');
    const sent = transport.requests[0]?.request.messages ?? [];
    const callIds = sent.flatMap((m) =>
      m.role === 'assistant' ? (m.toolCalls ?? []).map((tc) => tc.id) : [],
    );
    expect(callIds).toEqual(['d_1']);
  });

  it('tells a retry what a cut-off helper had already done, under the delegate call', async () => {
    const { sessionStore, writeStore } = await makeStores();
    const dispatchId = 'dsp_child_cut_off';
    const session = await sessionStore.create();
    await session.append({ role: 'user', content: 'Tidy the notes' }, { dispatchId });
    // The crash came while the helper was still working: the delegate call has no result.
    await session.append(
      {
        role: 'assistant',
        content: null,
        toolCalls: [{ id: 'd_1', name: 'delegate_task', input: { goal: 'x' } }],
      },
      { dispatchId },
    );
    const finished = [
      {
        callId: 'delegate:d_1:0:sa-0-abcd:call_0',
        tool: 'Write',
        input: { file_path: 'a.txt', content: 'x' },
      },
      { callId: 'delegate:d_1:0:sa-0-abcd:call_1', tool: 'Bash', input: { command: 'git commit -m tidy' } },
      {
        callId: 'delegate:d_9:0:sa-0-ffff:call_0',
        tool: 'Write',
        input: { file_path: 'other.txt', content: 'x' },
      },
    ];
    for (const w of finished) {
      await writeStore.recordStart(dispatchId, { ...w, attempt: 1 });
      await writeStore.recordResult(dispatchId, {
        callId: w.callId,
        tool: w.tool,
        attempt: 1,
        ok: true,
        content: 'done',
      });
    }

    const transport = new FakeModelTransport([fakeTextReply('Done.')]);
    await runDiggerLoop({
      transport,
      sessionStore,
      writeStore,
      dispatchId,
      attempt: 2,
      resumeSessionId: session.id,
      model: 'claude-sonnet-5-5',
      prompt: 'Tidy the notes',
      emit: () => {},
    });
    const sent = transport.requests[0]?.request.messages ?? [];
    const results = sent.filter((m) => m.role === 'tool');
    expect(results.map((m) => m.toolCallId)).toEqual(['d_1']);
    const text = String(results[0]?.content);
    expect(text).toContain('a.txt');
    expect(text).toContain('git commit -m tidy');
    expect(text).not.toContain('other.txt');
  });

  it('gives finished writes missing from the history ids of their own when the server reused one', async () => {
    const { sessionStore, writeStore } = await makeStores();
    const dispatchId = 'dsp_reused_missing';
    const session = await sessionStore.create();
    await session.append({ role: 'user', content: 'Write both notes' }, { dispatchId });
    // Two writes under one id, after a write whose own id is what a renamed copy might be called.
    for (const [callId, file] of [
      ['call_0_2', 'a.txt'],
      ['call_0', 'b.txt'],
      ['call_0', 'c.txt'],
    ] as const) {
      const input = { file_path: file, content: 'note' };
      await writeStore.recordStart(dispatchId, { callId, tool: 'Write', input, attempt: 1 });
      await writeStore.recordResult(dispatchId, {
        callId,
        tool: 'Write',
        attempt: 1,
        ok: true,
        content: `Wrote ${file}.`,
      });
    }

    const transport = new FakeModelTransport([fakeTextReply('Done.')]);
    await runDiggerLoop({
      transport,
      sessionStore,
      writeStore,
      dispatchId,
      attempt: 2,
      resumeSessionId: session.id,
      model: 'claude-sonnet-5-5',
      prompt: 'Write both notes',
      emit: () => {},
    });
    const sent = transport.requests[0]?.request.messages ?? [];
    const callIds = sent.flatMap((m) =>
      m.role === 'assistant' ? (m.toolCalls ?? []).map((tc) => tc.id) : [],
    );
    expect(callIds).toHaveLength(3);
    expect(new Set(callIds).size).toBe(3);
    const resultIds = sent.flatMap((m) => (m.role === 'tool' ? [m.toolCallId] : []));
    expect(resultIds).toEqual(callIds);
  });

  it('shows a second finished write under a reused id even when the first is in the history', async () => {
    const { sessionStore, writeStore } = await makeStores();
    const dispatchId = 'dsp_reused_recorded';
    const session = await sessionStore.create();
    await session.append({ role: 'user', content: 'Write both notes' }, { dispatchId });
    const first = { file_path: 'a.txt', content: 'note' };
    await session.append(
      { role: 'assistant', content: null, toolCalls: [{ id: 'call_0', name: 'Write', input: first }] },
      { dispatchId },
    );
    await session.append({ role: 'tool', toolCallId: 'call_0', content: 'Wrote a.txt.' }, { dispatchId });
    // The server reused the id for the next call, which finished before the crash but never reached the history.
    for (const file of ['a.txt', 'b.txt']) {
      const input = { file_path: file, content: 'note' };
      await writeStore.recordStart(dispatchId, { callId: 'call_0', tool: 'Write', input, attempt: 1 });
      await writeStore.recordResult(dispatchId, {
        callId: 'call_0',
        tool: 'Write',
        attempt: 1,
        ok: true,
        content: `Wrote ${file}.`,
      });
    }

    const transport = new FakeModelTransport([fakeTextReply('Done.')]);
    await runDiggerLoop({
      transport,
      sessionStore,
      writeStore,
      dispatchId,
      attempt: 2,
      resumeSessionId: session.id,
      model: 'claude-sonnet-5-5',
      prompt: 'Write both notes',
      emit: () => {},
    });
    const sent = transport.requests[0]?.request.messages ?? [];
    const results = sent.flatMap((m) => (m.role === 'tool' ? [String(m.content)] : []));
    expect(results.filter((text) => text.includes('b.txt'))).toHaveLength(1);
    expect(results.filter((text) => text.includes('a.txt'))).toHaveLength(1);
    const callIds = sent.flatMap((m) =>
      m.role === 'assistant' ? (m.toolCalls ?? []).map((tc) => tc.id) : [],
    );
    expect(new Set(callIds).size).toBe(callIds.length);
  });

  it('shows a finished write whose id an earlier turn also used', async () => {
    const { sessionStore, writeStore } = await makeStores();
    const session = await sessionStore.create();
    // A server that numbers its calls from zero every turn: the last turn's call had this id too.
    await session.append({ role: 'user', content: 'Read the notes' }, { dispatchId: 'dsp_earlier' });
    await session.append(
      {
        role: 'assistant',
        content: null,
        toolCalls: [{ id: 'call_0', name: 'Read', input: { file_path: 'a.txt' } }],
      },
      { dispatchId: 'dsp_earlier' },
    );
    await session.append(
      { role: 'tool', toolCallId: 'call_0', content: 'note' },
      { dispatchId: 'dsp_earlier' },
    );
    await session.append({ role: 'assistant', content: 'Read it.' }, { dispatchId: 'dsp_earlier' });

    const dispatchId = 'dsp_now';
    await session.append({ role: 'user', content: 'Write the summary' }, { dispatchId });
    const input = { file_path: 'summary.txt', content: 'done' };
    await writeStore.recordStart(dispatchId, { callId: 'call_0', tool: 'Write', input, attempt: 1 });
    await writeStore.recordResult(dispatchId, {
      callId: 'call_0',
      tool: 'Write',
      attempt: 1,
      ok: true,
      content: 'Wrote summary.txt.',
    });

    const transport = new FakeModelTransport([fakeTextReply('Done.')]);
    await runDiggerLoop({
      transport,
      sessionStore,
      writeStore,
      dispatchId,
      attempt: 2,
      resumeSessionId: session.id,
      model: 'claude-sonnet-5-5',
      prompt: 'Write the summary',
      emit: () => {},
    });
    const sent = transport.requests[0]?.request.messages ?? [];
    const results = sent.flatMap((m) => (m.role === 'tool' ? [String(m.content)] : []));
    expect(results.some((text) => text.includes('summary.txt'))).toBe(true);
    const callIds = sent.flatMap((m) =>
      m.role === 'assistant' ? (m.toolCalls ?? []).map((tc) => tc.id) : [],
    );
    expect(new Set(callIds).size).toBe(callIds.length);
  });

  it('keeps its “check the file” note when the edit was closed as cancelled', async () => {
    const { sessionStore, writeStore } = await makeStores();
    const dispatchId = 'dsp_cancelled_edit';
    const session = await sessionStore.create();
    const input = { file_path: 'notes.txt', old_string: 'a', new_string: 'b' };
    await session.append({ role: 'user', content: 'Fix the notes' }, { dispatchId });
    await session.append(
      { role: 'assistant', content: null, toolCalls: [{ id: 'e_1', name: 'Edit', input }] },
      { dispatchId },
    );
    // Stop (or a lost runner) closed the call with a plain "Cancelled." while the edit itself may have landed.
    await session.append(
      { role: 'tool', toolCallId: 'e_1', content: 'Cancelled.', isError: true },
      { dispatchId },
    );
    await writeStore.recordStart(dispatchId, { callId: 'e_1', tool: 'Edit', input, attempt: 1 });

    const retry = async (attempt: number) => {
      const result = await runDiggerLoop({
        transport: new FakeModelTransport([fakeTextReply('Checked it.')]),
        sessionStore,
        writeStore,
        dispatchId,
        attempt,
        resumeSessionId: session.id,
        model: 'claude-sonnet-5-5',
        prompt: 'Fix the notes',
        emit: () => {},
      });
      expect(result.status).toBe('done');
      const saved = await sessionStore.resume(session.id);
      return (saved?.messages ?? []).filter(
        (m) => m.role === 'user' && typeof m.content === 'string' && m.content.includes('notes.txt'),
      );
    };

    expect(await retry(2)).toHaveLength(1);
    // A later retry finds the note already there.
    expect(await retry(3)).toHaveLength(1);
  });

  it('gets its own note when an earlier job’s cut-off edit of the same file already has one', async () => {
    const { sessionStore, writeStore } = await makeStores();
    const session = await sessionStore.create();
    const input = { file_path: 'notes.txt', old_string: 'a', new_string: 'b' };

    const cutOffThenRetry = async (dispatchId: string, callId: string) => {
      await session.append({ role: 'user', content: 'Fix the notes' }, { dispatchId });
      await session.append(
        { role: 'assistant', content: null, toolCalls: [{ id: callId, name: 'Edit', input }] },
        { dispatchId },
      );
      await session.append(
        { role: 'tool', toolCallId: callId, content: 'Cancelled.', isError: true },
        { dispatchId },
      );
      await writeStore.recordStart(dispatchId, { callId, tool: 'Edit', input, attempt: 1 });
      const result = await runDiggerLoop({
        transport: new FakeModelTransport([fakeTextReply('Checked it.')]),
        sessionStore,
        writeStore,
        dispatchId,
        attempt: 2,
        resumeSessionId: session.id,
        model: 'claude-sonnet-5-5',
        prompt: 'Fix the notes',
        emit: () => {},
      });
      expect(result.status).toBe('done');
      const saved = await sessionStore.resume(session.id);
      return (saved?.messages ?? []).filter(
        (m) => m.role === 'user' && typeof m.content === 'string' && m.content.includes('notes.txt'),
      );
    };

    expect(await cutOffThenRetry('dsp_first_edit', 'e_1')).toHaveLength(1);
    expect(await cutOffThenRetry('dsp_second_edit', 'e_2')).toHaveLength(2);
  });
});

describe('whether the turn saved its prompt', () => {
  it('is true only when this run saved it', async () => {
    const fresh = await run(new FakeModelTransport([fakeTextReply('Hi.')]));
    expect(fresh.result.promptSaved).toBe(true);

    const gone = await run(new FakeModelTransport([fakeTextReply('Hi.')]), {
      resumeSessionId: 'digger:missing',
    });
    expect(gone.result).toMatchObject({ status: 'error', promptSaved: false });

    const stopped = new AbortController();
    stopped.abort();
    const cancelled = await run(new FakeModelTransport([fakeTextReply('Hi.')]), { signal: stopped.signal });
    expect(cancelled.result).toMatchObject({ status: 'cancelled', promptSaved: false });
  });

  it('is false on a retry that found the prompt saved, or that was refused', async () => {
    const { sessionStore, writeStore } = await makeStores();
    const session = await sessionStore.create();
    const retry = async (dispatchId: string) =>
      await runDiggerLoop({
        transport: new FakeModelTransport([fakeTextReply('Done.')]),
        sessionStore,
        writeStore,
        dispatchId,
        attempt: 2,
        resumeSessionId: session.id,
        model: 'claude-sonnet-5-5',
        prompt: 'Do the job',
        emit: () => {},
      });

    // The first attempt saved the prompt and then the runner was lost.
    await session.append({ role: 'user', content: 'Do the job' }, { dispatchId: 'dsp_saved' });
    expect((await retry('dsp_saved')).promptSaved).toBe(false);

    // The first attempt was lost before it saved anything.
    expect((await retry('dsp_unsaved')).promptSaved).toBe(true);

    // A change outside the workspace may or may not have happened: the retry is refused before the prompt is saved.
    await writeStore.recordStart('dsp_refused', {
      callId: 'x_1',
      tool: 'deploy',
      input: { target: 'web' },
      attempt: 1,
    });
    const refused = await retry('dsp_refused');
    expect(refused).toMatchObject({ status: 'uncertain_write', promptSaved: false });
  });
});
