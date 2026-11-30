/**
 * Digger's `todo_list` tool: an in-memory, revisioned task list kept with the session and
 * re-injected after context compression, matching Hermes's `todo_list` semantics.
 *
 * Call with no parameters to read the current list, or pass `todos` (replacing by default, or
 * `merge: true` to update by id). Every write bumps a monotonic revision when the list changes
 * and rolls back cleanly on validation errors.
 */
import type { ModelMessage } from '../model/types.js';
import { makeToolResult } from './output';
import type { DiggerTool } from './types';

export const TODO_TOOL_NAME = 'todo_list';
export const TODO_LEGACY_ALIASES = ['todo'] as const;

export const VALID_TODO_STATUSES = ['pending', 'in_progress', 'completed', 'cancelled'] as const;
export type TodoStatus = (typeof VALID_TODO_STATUSES)[number];

const VALID_STATUS_SET: ReadonlySet<string> = new Set(VALID_TODO_STATUSES);
const ACTIVE_STATUS_SET: ReadonlySet<TodoStatus> = new Set(['pending', 'in_progress']);

const STATUS_MARKERS: Readonly<Record<TodoStatus, string>> = {
  completed: '[x]',
  in_progress: '[>]',
  pending: '[ ]',
  cancelled: '[~]',
};

/** Maximum characters kept per todo item description. */
export const MAX_TODO_CONTENT_CHARS = 4000;
/** Maximum items retained in a session's todo list. */
export const MAX_TODO_ITEMS = 256;
/** Maximum serialized todo tool-result payload accepted during history hydration. */
export const MAX_TODO_RESULT_CHARS = 512_000;
/** Stable header marking a post-compaction task-list re-injection message. */
export const TODO_INJECTION_HEADER = '[Your active task list was preserved across context compression]';

const TRUNCATION_MARKER = '… [truncated]';

export interface TodoItem {
  id: string;
  content: string;
  status: TodoStatus;
  parent?: string;
}

export interface TodoSnapshot {
  todos: TodoItem[];
  revision: number;
}

export interface TodoSummary {
  total: number;
  pending: number;
  in_progress: number;
  completed: number;
  cancelled: number;
}

export function isTodoToolName(name: unknown): boolean {
  return name === TODO_TOOL_NAME || name === 'todo';
}

function isPlainObj(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function itemsEqual(a: readonly TodoItem[], b: readonly TodoItem[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i] as TodoItem;
    const y = b[i] as TodoItem;
    if (x.id !== y.id || x.content !== y.content || x.status !== y.status || x.parent !== y.parent) {
      return false;
    }
  }
  return true;
}

function capContent(content: string): string {
  if (content.length <= MAX_TODO_CONTENT_CHARS) return content;
  return `${content.slice(0, MAX_TODO_CONTENT_CHARS - TRUNCATION_MARKER.length)}${TRUNCATION_MARKER}`;
}

function validateItem(raw: unknown): TodoItem {
  if (!isPlainObj(raw)) {
    return { id: '?', content: '(invalid item)', status: 'pending' };
  }
  const id = String(raw.id ?? '').trim() || '?';
  const content = String(raw.content ?? '').trim();
  if (!content) {
    throw new Error(
      `Todo item '${id}' has empty or missing content. Each item must have a non-empty description.`,
    );
  }
  const rawStatus = String(raw.status ?? 'pending')
    .trim()
    .toLowerCase();
  const status: TodoStatus = VALID_STATUS_SET.has(rawStatus) ? (rawStatus as TodoStatus) : 'pending';
  const item: TodoItem = { id, content: capContent(content), status };
  const parent = String(raw.parent ?? '').trim();
  if (parent && parent !== id) {
    item.parent = parent;
  }
  return item;
}

function dedupeById(todos: readonly unknown[]): unknown[] {
  const lastIndex = new Map<string, number>();
  for (let i = 0; i < todos.length; i += 1) {
    const item = todos[i];
    const key = isPlainObj(item) ? String(item.id ?? '').trim() || '?' : `__invalid_${i}`;
    lastIndex.set(key, i);
  }
  return [...lastIndex.values()].sort((a, b) => a - b).map((idx) => todos[idx]);
}

function sanitizeParents(items: TodoItem[]): void {
  const byId = new Map<string, TodoItem>();
  for (const item of items) byId.set(item.id, item);

  for (const item of items) {
    if (item.parent && !byId.has(item.parent)) {
      delete item.parent;
    }
  }

  for (const item of items) {
    const walked = new Map<string, TodoItem>([[item.id, item]]);
    let node: TodoItem = item;
    while (node.parent) {
      const cycleTarget = walked.get(node.parent);
      if (cycleTarget) {
        delete cycleTarget.parent;
        break;
      }
      const parentNode = byId.get(node.parent);
      if (!parentNode) {
        delete node.parent;
        break;
      }
      node = parentNode;
      walked.set(node.id, node);
    }
  }
}

function normalizeOrder(items: TodoItem[]): TodoItem[] {
  if (items.some((item) => Boolean(item.parent))) return items;
  const activeIdx = items.findIndex((item) => item.status === 'in_progress');
  if (activeIdx === -1) return items;
  const firstPendingIdx = items.findIndex((item) => item.status === 'pending');
  if (firstPendingIdx === -1 || firstPendingIdx > activeIdx) return items;

  const normalized = items.slice();
  const [active] = normalized.splice(activeIdx, 1);
  if (active) normalized.splice(firstPendingIdx, 0, active);
  return normalized;
}

/**
 * Session-scoped revisioned todo store.
 * List order is priority; items are `{ id, content, status, parent? }`.
 */
export class TodoStore {
  #items: TodoItem[] = [];
  #revision = 0;

  get revision(): number {
    return this.#revision;
  }

  hasItems(): boolean {
    return this.#items.length > 0;
  }

  read(): TodoItem[] {
    return this.#items.map((item) => ({ ...item }));
  }

  summary(): TodoSummary {
    const counts: TodoSummary = {
      total: this.#items.length,
      pending: 0,
      in_progress: 0,
      completed: 0,
      cancelled: 0,
    };
    for (const item of this.#items) {
      counts[item.status] += 1;
    }
    return counts;
  }

  snapshot(): TodoSnapshot {
    return { todos: this.read(), revision: this.#revision };
  }

  /**
   * Replaces the list (`merge = false`, default) or merges updates by `id` (`merge = true`).
   * Throws and leaves the previous list intact if any item fails validation.
   */
  write(todos: readonly unknown[], merge = false): TodoItem[] {
    const before = this.read();
    try {
      if (merge) {
        this.#merge(todos);
      } else {
        this.#items = this.#freshItems(todos);
      }
    } catch (err) {
      this.#items = before;
      throw err;
    }
    this.#settle();
    if (!itemsEqual(this.#items, before)) {
      this.#revision += 1;
    }
    return this.read();
  }

  /** Restores a trusted session snapshot without manufacturing a new revision. */
  restore(snapshotOrTodos: TodoSnapshot | readonly unknown[], revision?: number): TodoItem[] {
    const rawTodos = Array.isArray(snapshotOrTodos)
      ? snapshotOrTodos
      : Array.isArray((snapshotOrTodos as TodoSnapshot).todos)
        ? (snapshotOrTodos as TodoSnapshot).todos
        : [];
    const rawRev = Array.isArray(snapshotOrTodos) ? revision : (snapshotOrTodos as TodoSnapshot).revision;

    const validItems: unknown[] = [];
    for (const entry of rawTodos) {
      try {
        validateItem(entry);
        validItems.push(entry);
      } catch {
        // Ignore corrupt restored entries rather than failing session resume.
      }
    }
    this.#items = this.#freshItems(validItems);
    this.#settle();
    this.#revision =
      typeof rawRev === 'number' && Number.isFinite(rawRev) ? Math.max(0, Math.floor(rawRev)) : 0;
    return this.read();
  }

  /**
   * Hydrates the store from the latest valid `todo_list`/`todo` tool result in a replayed session
   * transcript. Returns true when state was restored.
   */
  hydrateFromMessages(messages: readonly ModelMessage[]): boolean {
    const todoCallIds = new Set<string>();
    for (const msg of messages) {
      if (msg.role === 'assistant' && msg.toolCalls) {
        for (const call of msg.toolCalls) {
          if (isTodoToolName(call.name)) todoCallIds.add(call.id);
        }
      }
    }
    if (todoCallIds.size === 0) return false;

    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const msg = messages[i];
      if (msg?.role !== 'tool' || !todoCallIds.has(msg.toolCallId) || msg.isError) continue;
      const text =
        typeof msg.content === 'string'
          ? msg.content
          : msg.content
              .filter((b): b is { type: 'text'; text: string } => b.type === 'text')
              .map((b) => b.text)
              .join('\n');
      if (!text || text.length > MAX_TODO_RESULT_CHARS) continue;
      try {
        const parsed = JSON.parse(text) as unknown;
        if (!isPlainObj(parsed) || !Array.isArray(parsed.todos)) continue;
        this.restore({
          todos: parsed.todos as TodoItem[],
          revision: typeof parsed.revision === 'number' ? parsed.revision : 0,
        });
        return true;
      } catch {
        // Ignore malformed historical payload and look for an earlier one.
      }
    }
    return false;
  }

  /**
   * Formats active (`pending`/`in_progress`) tasks for post-compression injection, preserving
   * parent context when any descendant is active. Returns `null` when nothing is active.
   */
  formatForInjection(): string | null {
    if (this.#items.length === 0) return null;
    const children = new Map<string, TodoItem[]>();
    for (const item of this.#items) {
      if (item.parent) {
        const list = children.get(item.parent) ?? [];
        list.push(item);
        children.set(item.parent, list);
      }
    }

    const render = (item: TodoItem, depth: number, out: string[]): boolean => {
      const kidLines: string[] = [];
      let hasActiveKid = false;
      for (const kid of children.get(item.id) ?? []) {
        if (render(kid, depth + 1, kidLines)) hasActiveKid = true;
      }
      const keep = ACTIVE_STATUS_SET.has(item.status) || hasActiveKid;
      if (keep) {
        const marker = STATUS_MARKERS[item.status] ?? '[?]';
        out.push(`${'  '.repeat(depth)}- ${marker} ${item.id}. ${item.content} (${item.status})`);
        out.push(...kidLines);
      }
      return keep;
    };

    const lines = [TODO_INJECTION_HEADER];
    for (const item of this.#items) {
      if (!item.parent) {
        render(item, 0, lines);
      }
    }
    return lines.length > 1 ? lines.join('\n') : null;
  }

  #freshItems(todos: readonly unknown[]): TodoItem[] {
    return normalizeOrder(dedupeById(todos).map(validateItem));
  }

  #merge(todos: readonly unknown[]): void {
    const working = this.#items.map((item) => ({ ...item }));
    const existing = new Map<string, TodoItem>(working.map((item) => [item.id, item]));

    for (const raw of dedupeById(todos)) {
      if (!isPlainObj(raw)) continue;
      const id = String(raw.id ?? '').trim();
      if (!id) continue;
      const cur = existing.get(id);
      if (!cur) {
        const validated = validateItem(raw);
        existing.set(validated.id, validated);
        working.push(validated);
        continue;
      }
      if (raw.content !== undefined && String(raw.content).trim()) {
        cur.content = capContent(String(raw.content).trim());
      }
      if (raw.status !== undefined) {
        const st = String(raw.status).trim().toLowerCase();
        if (VALID_STATUS_SET.has(st)) cur.status = st as TodoStatus;
      }
      if ('parent' in raw) {
        const parent = String(raw.parent ?? '').trim();
        if (parent && parent !== cur.id) cur.parent = parent;
        else delete cur.parent;
      }
    }

    const rebuilt: TodoItem[] = [];
    const seen = new Set<string>();
    for (const item of working) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      rebuilt.push(existing.get(item.id) ?? item);
    }
    this.#items = normalizeOrder(rebuilt);
  }

  #settle(): void {
    if (this.#items.length > MAX_TODO_ITEMS) {
      this.#items.length = MAX_TODO_ITEMS;
    }
    sanitizeParents(this.#items);
  }
}

export interface TodoToolOptions {
  /** Session-scoped store instance (a fresh `TodoStore` is created when omitted). */
  store?: TodoStore;
  /** Called whenever a write advances the list revision (for persistence or plan updates). */
  onChange?: (snapshot: TodoSnapshot) => void;
}

/** Creates Digger's `todo_list` tool backed by a session-scoped `TodoStore`. */
export function createTodoTool(options: TodoToolOptions = {}): DiggerTool {
  const store = options.store ?? new TodoStore();

  return {
    name: TODO_TOOL_NAME,
    description:
      'Track a task list for multi-step work (3+ steps). Use for complex tasks with 3+ steps or when ' +
      "the user provides multiple tasks. For 'all N items' tasks, enumerate every instance as its own " +
      'checklist item so none are silently dropped. Call with no parameters to read the current list.\n' +
      'List order is priority. Only ONE item in_progress at a time. Break large phases into subtasks ' +
      'via parent. Mark an item completed only after the work is verified done, never based on intent. ' +
      'If something fails, cancel it and add a revised item. Always returns the full current list.',
    category: 'other',
    // No external side effects (safe in read-only sandboxes and never triggers write-crash refusal),
    // but sequential so multiple writes in one turn apply in deterministic order.
    readOnly: true,
    parallelSafe: false,
    inputSchema: {
      type: 'object',
      properties: {
        todos: {
          type: 'array',
          description: 'Task items to write. Omit to read the current list.',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              content: { type: 'string', description: 'Task description' },
              status: {
                type: 'string',
                enum: ['pending', 'in_progress', 'completed', 'cancelled'],
              },
              parent: {
                type: 'string',
                description: 'Optional id of another item, making this a nested subtask. Omit for top-level.',
              },
            },
            required: ['id', 'content', 'status'],
          },
        },
        merge: {
          type: 'boolean',
          description:
            'true: update existing items by id and add new ones. false (default): replace the entire list with a fresh plan.',
          default: false,
        },
      },
      required: [],
    },
    async run(input, ctx) {
      if (ctx.signal.aborted) {
        return makeToolResult({ ok: false, output: 'Tool call cancelled.', error: 'cancelled' });
      }
      const args = isPlainObj(input) ? input : {};
      const prevRevision = store.revision;
      let items: TodoItem[];

      if (args.todos === undefined || args.todos === null) {
        items = store.read();
      } else if (!Array.isArray(args.todos)) {
        const errObj = { error: `todos must be a list, got ${typeof args.todos}` };
        return makeToolResult({
          ok: false,
          output: JSON.stringify(errObj),
          error: 'error',
          structured: errObj,
        });
      } else {
        try {
          items = store.write(args.todos, args.merge === true);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const errObj = { error: msg };
          return makeToolResult({
            ok: false,
            output: JSON.stringify(errObj),
            error: 'error',
            structured: errObj,
          });
        }
      }

      const snapshot = store.snapshot();
      if (snapshot.revision !== prevRevision) {
        options.onChange?.(snapshot);
      }

      const payload = {
        todos: items,
        revision: snapshot.revision,
        summary: store.summary(),
      };
      return makeToolResult({
        ok: true,
        output: JSON.stringify(payload),
        structured: payload,
      });
    },
  };
}
