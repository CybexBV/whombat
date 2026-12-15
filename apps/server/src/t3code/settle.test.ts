/**
 * Reading a thread's tail before a settle (docs/decisions/projects-place.md): the newest items whichever way T3 Code
 * pages a read without a position, and a plan at the thread's end. Pure: the reads are stand-ins.
 */
import { describe, expect, it } from 'vitest';
import { PLAN_WAIT_MARKER } from './brief';
import { cutAnswerWaits, planAtEnd, proposedPlanAtEnd, readsTail, readTail } from './settle';
import { readNewestMessages } from './threads';

const thread = (itemCount: number) => ({
  threadId: 't1',
  status: 'completed',
  latestRunId: 'run-1',
  activeRunId: null,
  runCount: 1,
  itemCount,
  pendingRequestCount: 0,
});
const items = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => ({
    position: from + i,
    type: 'reasoning',
    status: 'completed',
  }));

describe('the tail of a thread', () => {
  it('reads again from the item count when T3 Code answers with the first items', async () => {
    const asked: Record<string, unknown>[] = [];
    const body = await readTail(async (args) => {
      asked.push(args);
      return typeof args.afterPosition === 'number'
        ? { thread: thread(40), items: items(args.afterPosition + 1, 39) }
        : { thread: thread(40), items: items(0, 3) };
    }, 't1');
    expect(asked).toHaveLength(2);
    expect(asked[1]?.afterPosition).toBe(35);
    expect(readsTail(body, 40)).toBe(true);
  });

  it('takes the first read when T3 Code answers with the newest items', async () => {
    let reads = 0;
    const body = await readTail(async () => {
      reads++;
      return { thread: thread(40), items: items(36, 39) };
    }, 't1');
    expect(reads).toBe(1);
    expect(readsTail(body, 40)).toBe(true);
  });

  it('counts a thread with no items, or few, as read to its end', async () => {
    expect(readsTail({ items: [] }, 0)).toBe(true);
    expect(readsTail({ items: items(0, 2) }, 3)).toBe(true);
    expect(readsTail({ items: items(0, 3) }, 9)).toBe(false);
  });
});

describe('the newest messages of a thread', () => {
  // The task, six answers, then a plan at 30 that nine tool calls (31–39) follow: none of them is a message.
  const messages = [
    { position: 0, type: 'user_message', status: 'completed', text: 'Fix the login' },
    ...[2, 4, 6, 8, 10, 12].map((position) => ({
      position,
      type: 'assistant_message',
      status: 'completed',
      text: 'Looking.',
    })),
    { position: 30, type: 'proposed_plan', status: 'completed', text: 'The plan.' },
  ];
  /** T3 Code's messages view: the newest without a position from 0.1.17, the first ones before it. */
  const t3 =
    (newestFirst: boolean, asked: Record<string, unknown>[]) => async (args: Record<string, unknown>) => {
      asked.push(args);
      const limit = Number(args.limit);
      if (typeof args.afterPosition === 'number') {
        const after = args.afterPosition;
        const rest = messages.filter((m) => m.position > after);
        return { items: rest.slice(0, limit), hasMore: rest.length > limit };
      }
      if (!newestFirst) return { items: messages.slice(0, limit), hasMore: messages.length > limit };
      const page = messages.slice(-limit);
      return { items: page, hasMore: false, earlierPosition: messages.at(-limit - 1)?.position ?? null };
    };

  it('finds a plan that many tool calls follow, in one read', async () => {
    const asked: Record<string, unknown>[] = [];
    const read = await readNewestMessages(t3(true, asked), 't1', 40, 4000);
    expect(planAtEnd(read)).toEqual({ kind: 'plan' });
    expect(asked).toHaveLength(1);
    expect(asked[0]?.afterPosition).toBeUndefined();
  });

  it('reads the latest from the item count when T3 Code answers with the first messages', async () => {
    const asked: Record<string, unknown>[] = [];
    await readNewestMessages(t3(false, asked), 't1', 40, 4000);
    expect(asked).toHaveLength(2);
    expect(asked[1]?.afterPosition).toBe(33);
  });
});

describe('a plan at the end', () => {
  it('sees T3 Code’s proposed plan after the last message, in whichever order the items come', () => {
    const plan = { position: 9, type: 'proposed_plan', text: '1. Do it' };
    const asked = { position: 8, type: 'user_message' };
    // Newest first, as T3 Code answers a read without a position.
    expect(planAtEnd({ items: [plan, asked] })).toEqual({ kind: 'plan' });
    expect(proposedPlanAtEnd({ items: [{ position: 10, type: 'reasoning' }, plan, asked] })).toBe(true);
    // Sent on: the go-ahead came after it.
    const goAhead = { position: 10, type: 'user_message' };
    expect(planAtEnd({ items: [goAhead, plan, asked] })).toEqual({ kind: 'none' });
    expect(proposedPlanAtEnd({ items: [plan, goAhead] })).toBe(false);
  });

  it('sees an answer that ends waiting for the go-ahead, and asks for the rest of one cut off', () => {
    const answer = (text: string, cut = false) => ({
      items: [
        {
          position: 4,
          type: 'assistant_message',
          text,
          itemId: 'a4',
          textTruncated: cut,
          nextTextOffset: 10,
        },
        { position: 3, type: 'assistant_message', text: `Earlier.\n${PLAN_WAIT_MARKER}` },
      ],
    });
    expect(planAtEnd(answer(`The plan.\n${PLAN_WAIT_MARKER}`))).toEqual({ kind: 'plan' });
    expect(planAtEnd(answer('Done and merged.'))).toEqual({ kind: 'none' });
    expect(planAtEnd(answer('A long pla', true))).toMatchObject({ kind: 'cut', itemId: 'a4', more: 10 });
    expect(planAtEnd({ items: [] })).toEqual({ kind: 'none' });
  });
});

describe('the end of a cut-off answer', () => {
  const cut = { kind: 'cut' as const, itemId: 'a4', text: 'A long plan', more: 11 };
  /**
   * The answer's text, read on from `textOffset` a page at a time, as T3 Code reads the rest of a message: a page shorter
   * than asked, so only its `nextTextOffset` says where the rest goes on.
   */
  const reader = (text: string, page = 20, asked: number[] = []) => {
    return async (args: Record<string, unknown>) => {
      if ((args.maxCharsPerItem as number) > 20_000) throw new Error('more than T3 Code gives in one read');
      const from = args.textOffset as number;
      asked.push(from);
      const more = from + page < text.length;
      return {
        items: [
          {
            itemId: 'a4',
            text: text.slice(from, from + page),
            textTruncated: more,
            nextTextOffset: more ? from + page : null,
          },
        ],
      };
    };
  };

  it('reads on to the end and finds the marker there', async () => {
    const text = `A long plan${' with many steps'.repeat(5)}\n${PLAN_WAIT_MARKER}\n`;
    const asked: number[] = [];
    expect(await cutAnswerWaits(reader(text, 20, asked), 't1', cut)).toBe(true);
    expect(asked[0]).toBe(11);
    expect(asked.length).toBeGreaterThan(2);
    expect(await cutAnswerWaits(reader(`A long plan, then it was done.`), 't1', cut)).toBe(false);
  });

  it('can’t tell when the rest can’t be read to its end', async () => {
    expect(await cutAnswerWaits(reader('x'.repeat(10_000), 20), 't1', cut)).toBeNull();
    expect(await cutAnswerWaits(async () => ({ items: [] }), 't1', cut)).toBeNull();
    expect(await cutAnswerWaits(reader('irrelevant'), 't1', { ...cut, itemId: null })).toBeNull();
    expect(await cutAnswerWaits(reader('irrelevant'), 't1', { ...cut, more: null })).toBeNull();
  });
});
