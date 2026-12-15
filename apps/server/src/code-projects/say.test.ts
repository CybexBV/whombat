import { describe, expect, it } from 'vitest';
import type { CodeThreadSend } from '../db/schema/index';
import { PLAN_WAIT_MARKER } from '../t3code/brief';
import type { T3Request } from '../things/kinds/business/t3code';
import {
  optionAnswers,
  PERSON_QUIET_MS,
  personWroteAt,
  personWroteLately,
  planWaits,
  readLiveWith,
  readMessagesSince,
  sendDigest,
  type T3Read,
  type ThreadMessage,
  userMessagesOf,
  wordsAnswers,
  wordsAsAnswers,
} from './say';

const now = new Date('2026-12-15T12:00:00Z');
const ago = (ms: number) => new Date(now.getTime() - ms);
const handedAt = ago(3 * 3_600_000);
const msg = (text: string, at: Date | null, createdBy = 'user'): ThreadMessage => ({ text, at, createdBy });
const sent = (text: string, at: Date): CodeThreadSend => ({
  at: at.toISOString(),
  intent: 'go_on',
  by: 'dusty',
  digest: sendDigest(text),
});

describe('personWroteLately', () => {
  it('counts a message the person wrote since handing it over, in the last two hours', () => {
    expect(personWroteLately([msg('Use the blue one.', ago(30 * 60_000))], [], handedAt, now)).toBe(true);
  });

  it('counts another agent’s message as the person’s', () => {
    expect(personWroteLately([msg('Hi', ago(60_000), 'agent')], [], handedAt, now)).toBe(true);
  });

  it('leaves out what this box sent, by its words and time', () => {
    const at = ago(10 * 60_000);
    expect(
      personWroteLately([msg('Please  go on.', at, 'agent')], [sent('Please go on.', at)], handedAt, now),
    ).toBe(false);
    // The same words typed in T3 Code itself are the person's, and so are they long after the recorded send.
    expect(personWroteLately([msg('Please go on.', at)], [sent('Please go on.', at)], handedAt, now)).toBe(
      true,
    );
    expect(
      personWroteLately(
        [msg('Please go on.', ago(60_000), 'agent')],
        [sent('Please go on.', ago(PERSON_QUIET_MS))],
        handedAt,
        now,
      ),
    ).toBe(true);
  });

  it('ignores writing older than two hours or before the hand-over', () => {
    expect(personWroteLately([msg('Earlier', ago(PERSON_QUIET_MS + 60_000))], [], null, now)).toBe(false);
    expect(personWroteLately([msg('Before', ago(20 * 60_000))], [], ago(10 * 60_000), now)).toBe(false);
  });

  it('fails closed on a message without a time and on a read that didn’t reach back far enough', () => {
    expect(personWroteLately([msg('When?', null)], [], handedAt, now)).toBe(true);
    expect(personWroteLately([], [], handedAt, now, false)).toBe(true);
  });
});

describe('personWroteAt', () => {
  it('is the latest message this box didn’t send', () => {
    const latest = ago(5 * 3_600_000);
    const ours = ago(3_600_000);
    expect(
      personWroteAt(
        [msg('First', ago(6 * 3_600_000)), msg('Second', latest), msg('Ours', ours, 'agent')],
        [sent('Ours', ours)],
        now,
      ),
    ).toEqual(latest);
    expect(personWroteAt([], [], now)).toBeNull();
  });
});

describe('userMessagesOf', () => {
  it('reads the messages sent to the thread, not its answers', () => {
    const body = {
      items: [
        { type: 'user_message', text: 'Do it', createdBy: 'user', createdAt: '2026-12-15T10:00:00Z' },
        { type: 'assistant_message', text: 'Done' },
      ],
    };
    expect(userMessagesOf(body)).toEqual([
      { text: 'Do it', createdBy: 'user', at: new Date('2026-12-15T10:00:00Z') },
    ]);
  });
});

const request = (options: string[], questions = 1): T3Request =>
  ({
    threadId: 'thread-1',
    requestId: 'request-1',
    questions: Array.from({ length: questions }, (_, i) => ({
      id: `q${i + 1}`,
      header: 'Question',
      question: 'Which one?',
      options: options.map((label) => ({ label, description: '' })),
      multiSelect: false,
    })),
  }) as T3Request;

describe('optionAnswers', () => {
  it('answers with one of the question’s own options', () => {
    expect(optionAnswers(request(['Blue', 'Green']), 'Green')).toEqual({ q1: 'Green' });
  });

  it('refuses an option the question doesn’t offer, and a request of several questions', () => {
    expect(optionAnswers(request(['Blue', 'Green']), 'Red')).toBeNull();
    expect(optionAnswers(request(['Blue'], 2), 'Blue')).toBeNull();
  });
});

describe('wordsAnswers', () => {
  it('answers only a question that offers no options', () => {
    expect(wordsAnswers(request([]), 'Call it Ferns')).toEqual({ q1: 'Call it Ferns' });
    expect(wordsAnswers(request(['Blue']), 'Call it Ferns')).toBeNull();
  });
});

describe('wordsAsAnswers', () => {
  it('takes the person’s words as the option they name, else as a free-text answer', () => {
    expect(wordsAsAnswers(request(['Blue', 'Green']), 'Green')).toEqual({ q1: 'Green' });
    expect(wordsAsAnswers(request(['Blue', 'Green']), 'Teal')).toBeNull();
    expect(wordsAsAnswers(request([]), 'Teal')).toEqual({ q1: 'Teal' });
  });
});

/** A read that answers each call with the next body, keeping what it was asked. */
function reads(...bodies: unknown[]): T3Read & { asked: Record<string, unknown>[] } {
  const asked: Record<string, unknown>[] = [];
  const read = async (_tool: string, args: Record<string, unknown>) => {
    asked.push(args);
    return bodies.shift() ?? {};
  };
  return Object.assign(read, { asked });
}

describe('planWaits', () => {
  const answer = (text: string, extra: Record<string, unknown> = {}) => ({
    type: 'assistant_message',
    position: 5,
    itemId: 'item-5',
    text,
    ...extra,
  });

  it('sees T3 Code’s own plan in the latest turn, or an answer ending with the marker', async () => {
    const plan = { type: 'proposed_plan', position: 6 };
    expect(await planWaits(reads(), 't', [plan, answer('Done.')])).toBe(true);
    // A short answer after T3 Code's plan doesn't hide it.
    const asked = { type: 'user_message', position: 2, text: 'Plan the footer.' };
    const early = { type: 'proposed_plan', position: 4 };
    const ready = { ...answer('Plan ready, approve?'), position: 7 };
    expect(await planWaits(reads(), 't', [asked, early, ready])).toBe(true);
    expect(await planWaits(reads(), 't', [answer(`The plan.\n${PLAN_WAIT_MARKER}`)])).toBe(true);
    // A message sent after it: the plan was answered.
    const later = { type: 'user_message', position: 9, text: 'Go ahead.' };
    expect(await planWaits(reads(), 't', [answer(`The plan.\n${PLAN_WAIT_MARKER}`), later])).toBe(false);
  });

  it('reads a long answer on to its end for the marker', async () => {
    const cut = answer('The plan, part one', { textTruncated: true, nextTextOffset: 18 });
    const rest = (text: string) => ({ items: [{ itemId: 'item-5', text, textTruncated: false }] });
    const read = reads(rest(`, part two.\n${PLAN_WAIT_MARKER}`));
    expect(await planWaits(read, 't', [cut])).toBe(true);
    expect(read.asked[0]).toMatchObject({ itemId: 'item-5', textOffset: 18 });
    expect(await planWaits(reads(rest(', and done.')), 't', [cut])).toBe(false);
  });

  it('counts an answer it can’t read to its end as a plan', async () => {
    const cut = answer('The plan…', { textTruncated: true, nextTextOffset: 9 });
    expect(await planWaits(reads({ items: [] }), 't', [cut])).toBe(true);
    expect(await planWaits(reads(), 't', [{ ...cut, itemId: undefined }])).toBe(true);
  });
});

describe('readMessagesSince', () => {
  const page = (at: Date, earlierPosition: number | null) => ({
    items: [{ type: 'user_message', text: 'Hi', createdBy: 'user', createdAt: at.toISOString() }],
    earlierPosition,
  });

  it('pages back until it passes the moment, or reaches the thread’s start', async () => {
    const since = ago(PERSON_QUIET_MS);
    const read = reads(page(ago(60_000), 40), page(ago(3 * 3_600_000), 10));
    expect(await readMessagesSince(read, 't', since)).toMatchObject({ complete: true });
    expect(read.asked.map((a) => a.beforePosition)).toEqual([undefined, 40]);
    expect(await readMessagesSince(reads(page(ago(60_000), null)), 't', since)).toMatchObject({
      complete: true,
    });
  });

  it('says so when its pages run out before the moment', async () => {
    const recent = () => page(ago(60_000), 40);
    const read = reads(recent(), recent(), recent(), recent());
    const res = await readMessagesSince(read, 't', ago(PERSON_QUIET_MS));
    expect(res.complete).toBe(false);
    expect(res.messages.length).toBe(read.asked.length);
  });
});

describe('readLiveWith', () => {
  const question = (requestId: string, questions: unknown[]) => ({ requestId, questions });
  const asks = [{ id: 'q1', question: 'Which colour?', options: [{ label: 'Blue' }] }];
  /** A running thread with `pending` waiting, the ids T3 Code lists and what each one reads as. */
  function thread(pending: number, listed: Record<string, unknown>) {
    const body = {
      thread: { threadId: 't', status: 'running', pendingRequestCount: pending, itemCount: 2 },
      recentRuns: [],
      items: [],
    };
    return async (tool: string, args: Record<string, unknown>) => {
      if (tool === 't3_pending_request')
        return args.action === 'list' ? { requestIds: Object.keys(listed) } : listed[String(args.requestId)];
      return args.view === 'activity' ? body : { items: [], earlierPosition: null };
    };
  }

  it('answers the one question it can read', async () => {
    const live = await readLiveWith(thread(1, { r1: question('r1', asks) }), 't', now);
    expect(live.question?.requestId).toBe('r1');
    expect(live.permission).toBe(false);
  });

  it('counts anything waiting it can’t read as that question as a permission', async () => {
    // A request of a shape it can't read.
    const odd = await readLiveWith(thread(1, { r1: question('r1', []) }), 't', now);
    expect(odd).toMatchObject({ question: null, permission: true });
    // More waiting than T3 Code lists: a permission request beside the question.
    const more = await readLiveWith(thread(2, { r1: question('r1', asks) }), 't', now);
    expect(more.permission).toBe(true);
    // Nothing listed at all.
    expect((await readLiveWith(thread(1, {}), 't', now)).permission).toBe(true);
  });
});
