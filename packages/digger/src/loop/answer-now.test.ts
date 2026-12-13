import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  type FakeModelResponse,
  FakeModelTransport,
  fakeTextReply,
  fakeToolCallReply,
} from '../model/index.js';
import { SessionStore } from '../session/index.js';
import { WriteRecordStore } from '../writes/index.js';
import {
  AFTER_ANSWER_NOW_NOTE,
  ANSWER_NOW_NOTE,
  LoopMessageQueue,
  type LoopTool,
  type LoopTurnEvent,
  type RunDiggerLoopOptions,
  runDiggerLoop,
} from './index.js';

/** A turn at work: a tool during which the person adds a question, then the turn's result. */
async function run(replies: FakeModelResponse[], opts: Partial<RunDiggerLoopOptions> = {}) {
  const profileDir = await mkdtemp(join(tmpdir(), 'digger-answer-now-'));
  const sessionStore = new SessionStore(profileDir);
  const queue = new LoopMessageQueue();
  let ran = 0;
  const work: LoopTool = {
    name: 'run_command',
    description: 'Run',
    inputSchema: { type: 'object' },
    run: () => {
      ran += 1;
      if (ran === 1) queue.steer({ id: 'msg_q', content: 'Is the scope still the three screens?' });
      return { content: 'ok' };
    },
  };
  const transport = new FakeModelTransport(replies);
  const events: LoopTurnEvent[] = [];
  const result = await runDiggerLoop({
    transport,
    sessionStore,
    writeStore: new WriteRecordStore(profileDir),
    dispatchId: 'dsp_answer_now',
    model: 'claude-sonnet-5-5',
    tools: [work],
    queue,
    answerSteersAtOnce: true,
    prompt: 'Set up the project',
    emit: (ev) => {
      events.push(ev);
    },
    ...opts,
  });
  const milestones = events
    .filter((e) => e.type === 'steered' || e.type === 'final' || e.type === 'answered')
    .map((e) =>
      e.type === 'steered' ? `steered:${e.id}` : e.type === 'final' ? `final:${e.text}` : 'answered',
    );
  const userTexts = (i: number) =>
    transport.requests[i]?.request.messages.filter((m) => m.role === 'user').map((m) => m.content) ?? [];
  return { result, transport, milestones, userTexts, ran: () => ran, sessionStore };
}

const call = (id: string) => fakeToolCallReply([{ id, name: 'run_command', input: { n: id } }]);

describe('a question added while the turn works is answered at once (SX-19)', () => {
  it('posts a short answer before the message joins, then carries on without repeating it', async () => {
    const { result, transport, milestones, userTexts, ran } = await run([
      call('c1'),
      fakeTextReply('Yes, still the three screens.'),
      call('c2'),
      fakeTextReply('The project is set up.'),
    ]);

    expect(result.status).toBe('done');
    expect(result.finalText).toBe('The project is set up.');
    expect(ran()).toBe(2);
    // The quick request ends on the note, after the person's message; the work's next request goes back to it.
    expect(userTexts(1).slice(-2)).toEqual(['Is the scope still the three screens?', ANSWER_NOW_NOTE]);
    expect(userTexts(2).slice(-2)).toEqual([ANSWER_NOW_NOTE, AFTER_ANSWER_NOW_NOTE]);
    const assistant = transport.requests[2]?.request.messages.filter((m) => m.role === 'assistant').at(-1);
    expect(assistant?.content).toBe('Yes, still the three screens.');
    // The answer comes as a `final` right before the message's `steered`: the runner posts it then (SX-06).
    expect(milestones).toEqual([
      'final:Yes, still the three screens.',
      'steered:msg_q',
      'final:The project is set up.',
      'answered',
    ]);
  });

  it('posts nothing when the message needs the work first', async () => {
    const { milestones, userTexts, transport } = await run([
      call('c1'),
      fakeTextReply('NO_REPLY'),
      fakeTextReply('Done, and the scope now includes the fourth screen.'),
    ]);

    expect(milestones).toEqual([
      'steered:msg_q',
      'final:Done, and the scope now includes the fourth screen.',
      'answered',
    ]);
    // Neither note stays in the conversation.
    expect(userTexts(2).at(-1)).toBe('Is the scope still the three screens?');
    expect(transport.requests).toHaveLength(3);
  });

  it('runs no tool the quick reply reaches for, and says nothing then', async () => {
    const { milestones, ran } = await run([call('c1'), call('c_quick'), fakeTextReply('All set.')]);

    expect(ran()).toBe(1);
    expect(milestones).toEqual(['steered:msg_q', 'final:All set.', 'answered']);
  });

  it('asks nothing extra when the turn has no request to spare for it', async () => {
    const { transport, milestones } = await run([call('c1'), fakeTextReply('All set.')], { stepLimit: 2 });

    expect(transport.requests).toHaveLength(2);
    expect(milestones).toEqual(['steered:msg_q', 'final:All set.', 'answered']);
  });

  it('keeps the old way when the option is off', async () => {
    const { transport, milestones } = await run([call('c1'), fakeTextReply('All set.')], {
      answerSteersAtOnce: false,
    });

    expect(transport.requests).toHaveLength(2);
    expect(milestones).toEqual(['steered:msg_q', 'final:All set.', 'answered']);
  });
});
