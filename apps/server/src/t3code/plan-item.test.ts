import { describe, expect, it } from 'vitest';
import { PLAN_RECHECK_MS, withPlan } from './plan-item';
import { EMPTY_PROGRESS } from './progress';

const at = new Date('2026-12-12T12:00:00Z');
const later = (ms: number) => new Date(at.getTime() + ms);

/** T3 Code's to-do item as it is now: its text changes in place, its id stays. */
function thread(states: string[]) {
  const reads: Record<string, unknown>[] = [];
  const item = (cut: boolean) => {
    const text = ['Here is my plan.', ...states.map((s, i) => `[${s}] Task ${i + 1}`)].join('\n');
    return {
      position: 3,
      itemId: 'item-todo',
      type: 'todo_list',
      updatedAt: at.toISOString(),
      text: cut ? text.slice(0, 20) : text,
      textTruncated: cut,
    };
  };
  const read = async (args: Record<string, unknown>) => {
    reads.push(args);
    return { items: [item(false)] };
  };
  return { read, reads, item };
}

describe('a thread’s task list', () => {
  it('reads a list cut short in full once, and not again while it stays the same', async () => {
    const t = thread(['completed', 'running', 'pending']);
    const p = await withPlan(t.read, 'thr_a', { items: [t.item(true)] }, EMPTY_PROGRESS, {
      now: at,
      key: 'a',
    });
    expect(p.plan.map((s) => s.state)).toEqual(['done', 'now', 'next']);
    expect(t.reads).toHaveLength(1);
    expect(await withPlan(t.read, 'thr_a', { items: [t.item(true)] }, p, { now: at, key: 'a' })).toBe(p);
    expect(t.reads).toHaveLength(1);
  });

  it('reads an edit made in place, beyond the items read, at most once a minute while the thread works', async () => {
    const states = ['completed', 'running', 'pending'];
    const t = thread(states);
    const opts = { working: true, key: 'b' };
    const p = await withPlan(t.read, 'thr_b', { items: [t.item(false)] }, EMPTY_PROGRESS, {
      ...opts,
      now: at,
    });
    expect(t.reads).toHaveLength(0);
    // T3 Code ticks a task off in the same item; the newest items read no longer hold it.
    states.splice(0, 3, 'completed', 'completed', 'running');
    const soon = await withPlan(t.read, 'thr_b', { items: [] }, p, { ...opts, now: later(1000) });
    expect(soon).toBe(p);
    const due = await withPlan(t.read, 'thr_b', { items: [] }, p, { ...opts, now: later(PLAN_RECHECK_MS) });
    expect(due.plan.map((s) => s.state)).toEqual(['done', 'done', 'now']);
    expect(t.reads).toEqual([expect.objectContaining({ itemId: 'item-todo' })]);
    // A thread that ended isn't read again.
    await withPlan(t.read, 'thr_b', { items: [] }, due, { key: 'b', now: later(3 * PLAN_RECHECK_MS) });
    expect(t.reads).toHaveLength(1);
  });

  it('counts an edit that keeps the item’s time as a change', async () => {
    const states = ['running', 'pending'];
    const t = thread(states);
    const p = await withPlan(t.read, 'thr_c', { items: [t.item(false)] }, EMPTY_PROGRESS, { now: at });
    states[0] = 'completed';
    const q = await withPlan(t.read, 'thr_c', { items: [t.item(false)] }, p, { now: at });
    expect(q.plan.map((s) => s.state)).toEqual(['done', 'next']);
  });
});
