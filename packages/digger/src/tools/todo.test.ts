import { describe, expect, it, vi } from 'vitest';
import type { ModelMessage } from '../model/types.js';
import { createTurnAsker } from './asks';
import { parseToolPolicy } from './policy';
import { canRunInParallel, createTurnRegistry, executeToolCall } from './registry';
import {
  createTodoTool,
  isTodoToolName,
  MAX_TODO_CONTENT_CHARS,
  MAX_TODO_ITEMS,
  TODO_INJECTION_HEADER,
  TODO_TOOL_NAME,
  TodoStore,
} from './todo';
import type { ToolContext } from './types';
import { MemoryWriteRecorder } from './writes';

function makeCtx(overrides: Partial<ToolContext> = {}): ToolContext {
  const asker = createTurnAsker();
  return {
    signal: new AbortController().signal,
    dispatchId: 'dsp_todo_1',
    attempt: 1,
    cwd: '/tmp',
    sandbox: 'read-only',
    network: false,
    policy: parseToolPolicy({ rules: [{ tools: [TODO_TOOL_NAME], action: 'allow' }], default: 'block' }),
    ask: asker.ask,
    recordWrite: new MemoryWriteRecorder(),
    ...overrides,
  };
}

describe('TodoStore semantics', () => {
  it('replaces, merges, tracks monotonic revision, and rolls back atomically on invalid writes', () => {
    const store = new TodoStore();
    expect(store.read()).toEqual([]);
    expect(store.revision).toBe(0);

    const first = store.write([
      { id: '1', content: 'Inspect logs', status: 'pending' },
      { id: '2', content: 'Fix bug', status: 'in_progress' },
    ]);
    // Flat list lifts in_progress before earlier pending.
    expect(first.map((i) => i.id)).toEqual(['2', '1']);
    expect(store.revision).toBe(1);

    // No-op identical write does not bump revision.
    store.write([
      { id: '2', content: 'Fix bug', status: 'in_progress' },
      { id: '1', content: 'Inspect logs', status: 'pending' },
    ]);
    expect(store.revision).toBe(1);

    // Merge updates existing fields, clears parent if empty, and appends new items.
    const merged = store.write(
      [
        { id: '2', status: 'completed' },
        { id: '3', content: 'Verify fix', status: 'pending', parent: '1' },
      ],
      true,
    );
    expect(store.revision).toBe(2);
    expect(merged.find((i) => i.id === '2')).toEqual({ id: '2', content: 'Fix bug', status: 'completed' });
    expect(merged.find((i) => i.id === '3')).toEqual({
      id: '3',
      content: 'Verify fix',
      status: 'pending',
      parent: '1',
    });

    // Clear parent via empty string on merge.
    const cleared = store.write([{ id: '3', parent: '' }], true);
    expect(cleared.find((i) => i.id === '3')?.parent).toBeUndefined();
    expect(store.revision).toBe(3);

    // Validation failure rolls back atomically.
    const before = store.read();
    expect(() => store.write([{ id: 'bad', content: '   ', status: 'pending' }])).toThrow(
      /empty or missing/i,
    );
    expect(store.read()).toEqual(before);
    expect(store.revision).toBe(3);
  });

  it('dedupes ids, sanitizes dangling/cyclic parents, and enforces content and item caps', () => {
    const store = new TodoStore();
    const res = store.write([
      { id: 'a', content: 'old', status: 'pending' },
      { id: 'b', content: 'child', status: 'pending', parent: 'a' },
      { id: 'a', content: 'new', status: 'in_progress', parent: 'b' }, // cycle a -> b -> a
      { id: 'c', content: 'orphan', status: 'pending', parent: 'missing' },
      { id: 'd', content: 'under cycle', status: 'pending', parent: 'b' },
    ]);
    // Duplicate 'a' kept last occurrence; cycle broken; dangling parent dropped.
    expect(res.find((i) => i.id === 'a')?.content).toBe('new');
    expect(res.find((i) => i.id === 'c')?.parent).toBeUndefined();
    // No cycle remains when walking parent links.
    const byId = new Map(res.map((i) => [i.id, i]));
    for (const item of res) {
      const seen = new Set<string>();
      let cur: typeof item | undefined = item;
      while (cur?.parent) {
        expect(seen.has(cur.id)).toBe(false);
        seen.add(cur.id);
        cur = byId.get(cur.parent);
      }
    }

    // Content truncation and item count cap.
    const many = Array.from({ length: MAX_TODO_ITEMS + 20 }, (_, i) => ({
      id: `t${i}`,
      content: i === 0 ? 'x'.repeat(MAX_TODO_CONTENT_CHARS + 500) : `Task ${i}`,
      status: 'pending',
    }));
    const capped = store.write(many);
    expect(capped).toHaveLength(MAX_TODO_ITEMS);
    expect(capped[0]?.content.length).toBe(MAX_TODO_CONTENT_CHARS);
    expect(capped[0]?.content.endsWith('… [truncated]')).toBe(true);
  });

  it('formats active tasks for post-compression injection and hydrates from session history', () => {
    const store = new TodoStore();
    store.write([
      { id: '1', content: 'Done parent with active child', status: 'completed' },
      { id: '1a', content: 'Finish docs', status: 'in_progress', parent: '1' },
      { id: '2', content: 'Done standalone', status: 'completed' },
      { id: '3', content: 'Cancelled item', status: 'cancelled' },
    ]);

    const injected = store.formatForInjection();
    expect(injected).not.toBeNull();
    expect(injected).toContain(TODO_INJECTION_HEADER);
    expect(injected).toContain('- [x] 1. Done parent with active child (completed)');
    expect(injected).toContain('  - [>] 1a. Finish docs (in_progress)');
    expect(injected).not.toContain('Done standalone');
    expect(injected).not.toContain('Cancelled item');

    // When nothing is active, injection returns null.
    store.write([{ id: '1a', status: 'completed' }], true);
    expect(store.formatForInjection()).toBeNull();

    // Snapshot & restore keep revision without incrementing.
    const snap = store.snapshot();
    const restored = new TodoStore();
    restored.restore(snap);
    expect(restored.snapshot()).toEqual(snap);

    // Hydrate from transcript messages (supporting legacy `todo` and current `todo_list`).
    const messages: ModelMessage[] = [
      {
        role: 'assistant',
        content: null,
        toolCalls: [{ id: 'tc_1', name: 'todo_list', input: {} }],
      },
      {
        role: 'tool',
        toolCallId: 'tc_1',
        content: JSON.stringify({
          todos: [{ id: 'k1', content: 'Resumed task', status: 'in_progress' }],
          revision: 7,
        }),
      },
    ];
    const hydrated = new TodoStore();
    expect(hydrated.hydrateFromMessages(messages)).toBe(true);
    expect(hydrated.revision).toBe(7);
    expect(hydrated.read()).toEqual([{ id: 'k1', content: 'Resumed task', status: 'in_progress' }]);
    expect(isTodoToolName('todo_list')).toBe(true);
    expect(isTodoToolName('todo')).toBe(true);
    expect(isTodoToolName('Read')).toBe(false);
  });
});

describe('createTodoTool through executeToolCall', () => {
  it('runs in a read-only sandbox without recording external writes, stays sequential, and fires onChange', async () => {
    const store = new TodoStore();
    const onChange = vi.fn();
    const tool = createTodoTool({ store, onChange });
    const writes = new MemoryWriteRecorder();
    const ctx = makeCtx({ recordWrite: writes, sandbox: 'read-only' });
    const registry = createTurnRegistry({
      policy: ctx.policy,
      builtins: [],
      extra: [tool],
      sandbox: 'read-only',
    });

    expect(canRunInParallel(tool, { action: 'allow', rule: 'r' })).toBe(false);

    // Write via executeToolCall
    const writeRes = await executeToolCall(
      registry,
      {
        name: TODO_TOOL_NAME,
        input: {
          todos: [
            { id: '1', content: 'Step one', status: 'in_progress' },
            { id: '2', content: 'Step two', status: 'pending' },
          ],
        },
      },
      ctx,
    );
    expect(writeRes.ok).toBe(true);
    expect(writes.entries).toEqual([]);
    expect(onChange).toHaveBeenCalledTimes(1);
    const parsed = JSON.parse(writeRes.output);
    expect(parsed.revision).toBe(1);
    expect(parsed.summary).toEqual({ total: 2, pending: 1, in_progress: 1, completed: 0, cancelled: 0 });

    // Read with empty args does not bump revision or call onChange again.
    const readRes = await executeToolCall(registry, { name: TODO_TOOL_NAME, input: {} }, ctx);
    expect(readRes.ok).toBe(true);
    expect(JSON.parse(readRes.output).revision).toBe(1);
    expect(onChange).toHaveBeenCalledTimes(1);

    // Non-array todos fails cleanly.
    const badRes = await executeToolCall(
      registry,
      { name: TODO_TOOL_NAME, input: { todos: 'not-a-list' } },
      ctx,
    );
    expect(badRes.ok).toBe(false);
  });
});
