/**
 * How a turn ends at its edges: a failed model call frees its stream, retries count against the hard cap, a turn at its
 * limit keeps what it already said, a wrap-up that reaches for a tool doesn't become the answer, a cut-off edit keeps
 * its "check the file" note, and the loop's own words follow the chat's language.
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
  joinAnswerTexts,
  type LoopTool,
  type LoopTurnEvent,
  type RunDiggerLoopOptions,
  runDiggerLoop,
  wrapUpFallbackText,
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
    const transport = new FakeModelTransport([fakeTextReply('Let me check the logs.')]);
    const { result } = await run(transport, { tools: [tool], maxModelCalls: 1 });
    expect(result.status).toBe('done');
    expect(result.finalText).toBe('Let me check the logs.');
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
    expect(result.finalText).toBe('Half an answer,');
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
    expect(result.finalText).toBe('The disk is 40% free.');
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
    const nudged = 'The deploy is running. Let me check on it again.';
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
  });

  it('stay English when the language is unknown or missing', async () => {
    const unknown = await run(new FakeModelTransport([fakeErrorReply(overflow)]), { replyLanguage: 'xx' });
    expect(unknown.result.error?.message).toBe(CONTEXT_OVERFLOW_MESSAGE);
    expect(wrapUpFallbackText('step_limit')).toBe(en.t('turn.stepLimit'));
  });
});

describe('an edit cut off on an earlier attempt', () => {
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
});
