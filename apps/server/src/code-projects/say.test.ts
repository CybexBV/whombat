import { describe, expect, it } from 'vitest';
import type { CodeThreadSend } from '../db/schema/index';
import type { T3Request } from '../things/kinds/business/t3code';
import {
  optionAnswers,
  PERSON_QUIET_MS,
  personWroteAt,
  personWroteLately,
  sendDigest,
  type ThreadMessage,
  userMessagesOf,
  wordsAnswers,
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
    // The same words long after the recorded send are someone else's.
    expect(
      personWroteLately(
        [msg('Please go on.', ago(60_000))],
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
        [msg('First', ago(6 * 3_600_000)), msg('Second', latest), msg('Ours', ours)],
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
