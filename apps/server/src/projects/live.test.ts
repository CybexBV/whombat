import { describe, expect, it } from 'vitest';
import type { GhCheckRun } from '../github/adapter';
import { checkRows, checksOf, noteChecks, readWork, workOf } from './live';

const now = new Date('2026-12-12T12:00:00Z');

const todo = (todos: { content: string; status: string }[]) =>
  JSON.stringify({ toolName: 'TodoWrite', input: { todos } });

/** A T3 Code thread of `count` items that pages as T3 Code does: a task list at `planAt`, a helper at work at `helperAt`. */
function timeline(count: number, planAt: number, helperAt: number) {
  const reads: Record<string, unknown>[] = [];
  const itemAt = (position: number) =>
    position === planAt
      ? {
          position,
          itemId: `item-${position}`,
          type: 'dynamic_tool',
          status: 'completed',
          updatedAt: now.toISOString(),
          text: todo([
            { content: 'Read the rooms page', status: 'completed' },
            { content: 'Check an empty room', status: 'in_progress' },
            { content: 'Write the review', status: 'pending' },
          ]),
        }
      : position === helperAt
        ? {
            position,
            itemId: 'turn-item:delegated-task:1',
            subagentId: 'node:delegated-task:1',
            type: 'subagent',
            status: 'running',
            title: 'Check the Dutch words',
            text: '',
            updatedAt: now.toISOString(),
          }
        : { position, itemId: `item-${position}`, type: 'reasoning', status: 'completed' };
  const read = async (args: Record<string, unknown>) => {
    reads.push(args);
    const limit = Number(args.limit);
    const all = Array.from({ length: count }, (_, p) => itemAt(p));
    if (typeof args.beforePosition === 'number') {
      // T3 Code's older page: the newest `limit` items before that position, oldest first.
      const page = all.filter((i) => i.position < Number(args.beforePosition)).slice(-limit);
      return {
        thread: { threadId: 'thr_review', status: 'running', itemCount: count },
        items: page,
        earlierPosition: page[0]?.position ?? null,
      };
    }
    const after = typeof args.afterPosition === 'number' ? args.afterPosition : -1;
    const rest = all.filter((i) => i.position > after);
    const items = rest.slice(0, limit);
    return {
      thread: { threadId: 'thr_review', status: 'running', itemCount: count },
      recentRuns: [],
      items,
      nextPosition: items.at(-1)?.position ?? null,
      hasMore: rest.length > items.length,
    };
  };
  return { read, reads };
}

describe('what a project’s builder or reviewer is doing', () => {
  it('reads its task list and the helpers at work, and reads again only when the thread moved', async () => {
    const { read, reads } = timeline(8, 2, 5);
    await readWork(read, 'con_a', 'thr_review', 8, now);
    expect(workOf('con_a', 'thr_review')).toEqual({
      tasks: [
        { text: 'Read the rooms page', state: 'done' },
        { text: 'Check an empty room', state: 'now' },
        { text: 'Write the review', state: 'next' },
      ],
      helpers: [
        { title: 'Check the Dutch words', kind: 'subagent', state: 'working', since: expect.any(String) },
      ],
    });
    const first = reads.length;
    // Nothing new in the thread: no read at all.
    await readWork(read, 'con_a', 'thr_review', 8, now);
    expect(reads).toHaveLength(first);
    // Another connection's thread of the same id is another thread.
    expect(workOf('con_b', 'thr_review')).toBeNull();
  });

  it('reads a task list T3 Code edits in place while the thread doesn’t grow', async () => {
    const states = ['completed', 'running', 'pending'];
    const item = {
      position: 0,
      itemId: 'item-todo',
      type: 'todo_list',
      updatedAt: now.toISOString(),
      get text() {
        return ['My plan:', ...states.map((s, i) => `[${s}] Task ${i + 1}`)].join('\n');
      },
    };
    const read = async (args: Record<string, unknown>) => ({
      thread: { threadId: 'thr_edit', status: 'running', itemCount: 1 },
      recentRuns: [],
      items: [{ ...item, text: item.text }],
      ...(args.itemId ? {} : { nextPosition: 0, hasMore: false }),
    });
    await readWork(read, 'con_a', 'thr_edit', 1, now);
    expect(workOf('con_a', 'thr_edit')?.tasks.map((t) => t.state)).toEqual(['done', 'now', 'next']);
    states.splice(0, 3, 'completed', 'completed', 'running');
    expect(await readWork(read, 'con_a', 'thr_edit', 1, new Date(now.getTime() + 60_000))).toBe(true);
    expect(await readWork(read, 'con_a', 'thr_edit', 1, new Date(now.getTime() + 120_000))).toBe(false);
    expect(workOf('con_a', 'thr_edit')?.tasks.map((t) => t.state)).toEqual(['done', 'done', 'now']);
  });

  it('starts a long thread’s first read near its end', async () => {
    const { read, reads } = timeline(400, 390, 395);
    await readWork(read, 'con_a', 'thr_long', 400, now);
    expect(reads[0]?.afterPosition).toBeGreaterThanOrEqual(340);
    expect(workOf('con_a', 'thr_long')?.tasks).toHaveLength(3);
    // The list was near the end: no look back.
    expect(reads.some((r) => 'beforePosition' in r)).toBe(false);
  });

  it('looks back for a task list written long before the end, a few pages at most', async () => {
    const early = timeline(400, 100, 395);
    await readWork(early.read, 'con_a', 'thr_early', 400, now);
    expect(workOf('con_a', 'thr_early')?.tasks.map((t) => t.state)).toEqual(['done', 'now', 'next']);
    // A long-running builder may still be ticking off its opening list after the server restarts.
    const opening = timeline(1000, 10, 995);
    await readWork(opening.read, 'con_a', 'thr_opening', 1000, now);
    expect(workOf('con_a', 'thr_opening')?.tasks).toHaveLength(3);
    expect(opening.reads.filter((r) => r.afterPosition === -1)).toHaveLength(1);
    // In the middle outside both windows: no list, and the reads stop.
    const old = timeline(1000, 450, 995);
    await readWork(old.read, 'con_a', 'thr_old', 1000, now);
    expect(workOf('con_a', 'thr_old')?.tasks).toEqual([]);
    expect(old.reads.filter((r) => 'beforePosition' in r)).toHaveLength(3);
  });
});

describe('a step’s checks', () => {
  const run = (id: number, name: string, status = 'completed') => ({ id, name, status }) as GhCheckRun;

  it('says each check’s state, the ones to look at first', () => {
    const runs = [run(1, 'unit'), run(2, 'e2e', 'in_progress'), run(3, 'lint'), run(4, 'build')];
    const rows = checkRows({ runs, red: ['unit'], stopped: [runs[2] as GhCheckRun] }, [
      { context: 'deploy/preview', state: 'pending' },
      { context: 'licence', state: 'success' },
      // GitHub lists a context's newest status first: the older one doesn't count.
      { context: 'licence', state: 'failure' },
    ]);
    expect(rows).toEqual([
      { name: 'unit', state: 'failed' },
      { name: 'e2e', state: 'running' },
      { name: 'deploy/preview', state: 'running' },
      { name: 'lint', state: 'again' },
      { name: 'build', state: 'passed' },
      { name: 'licence', state: 'passed' },
    ]);
  });

  it('shows the checks only on the commit they were read on', () => {
    noteChecks('prj_1', 'b', 'abc1234', [{ name: 'unit', state: 'running' }], now);
    expect(checksOf('prj_1', 'b', 'abc1234')).toEqual([{ name: 'unit', state: 'running' }]);
    expect(checksOf('prj_1', 'b', 'def5678')).toEqual([]);
    expect(checksOf('prj_1', 'b', null)).toEqual([]);
  });
});
