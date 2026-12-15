/**
 * Reading a thread's tail before a settle (docs/decisions/projects-place.md): the newest items whichever way T3 Code
 * pages a read without a position, and a plan at the thread's end. Pure: the reads are stand-ins.
 */
import { describe, expect, it } from 'vitest';
import { PLAN_WAIT_MARKER } from './brief';
import { planAtEnd, readsTail, readTail } from './settle';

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

describe('a plan at the end', () => {
  it('sees T3 Code’s proposed plan as its last item', () => {
    const body = {
      items: [
        { position: 8, type: 'user_message' },
        { position: 9, type: 'proposed_plan', text: '1. Do it' },
      ],
    };
    expect(planAtEnd(body, 10)).toBe(true);
    expect(planAtEnd(body, 12)).toBe(false);
  });

  it('sees an answer that ends waiting for the go-ahead, only when read whole', () => {
    const answer = (text: string, cut = false) => ({
      items: [{ position: 4, type: 'assistant_message', text, textTruncated: cut }],
    });
    expect(planAtEnd(answer(`The plan.\n${PLAN_WAIT_MARKER}`), 5)).toBe(true);
    expect(planAtEnd(answer('Done and merged.'), 5)).toBe(false);
    expect(planAtEnd(answer('The plan, cut off', true), 5)).toBe(false);
    expect(planAtEnd({ items: [] }, 5)).toBe(false);
  });
});
