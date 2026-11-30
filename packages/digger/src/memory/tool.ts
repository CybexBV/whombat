/**
 * The `memory` tool against Digger's minimal local tool shape, matching Hermes's schema, batch and single-op
 * semantics, and dynamic narrowing when only one of `MEMORY.md` / `USER.md` is enabled.
 */
import {
  type MemoryBatchOperation,
  type MemoryResult,
  type MemoryStore,
  type MemoryTarget,
  PATCH_DROP_HINT,
  REPLACE_REMOVED_ERROR,
} from './store.ts';

export interface DiggerToolContext {
  signal?: AbortSignal;
}

export interface DiggerToolResult {
  content: string;
  isError?: boolean;
}

/** Minimal tool shape adapted to the loop's tool registry at merge. */
export interface DiggerTool<TInput = Record<string, unknown>> {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  readonly readOnly: boolean;
  run(input: TInput, ctx?: DiggerToolContext): Promise<DiggerToolResult>;
}

export interface MemoryToolInput {
  target?: string | null;
  operations?: MemoryBatchOperation[] | null;
  action?: string | null;
  content?: string | null;
  new_text?: string | null;
  old_text?: string | null;
}

const BASE_MEMORY_DESCRIPTION =
  'Save durable facts to persistent memory that survive across sessions. Memory is ' +
  'injected into every future turn, so keep entries compact and high-signal.\n\n' +
  "HOW: make ALL your changes to one target in ONE call via an 'operations' array (each " +
  'item: {action, content?, old_text?}). The batch applies atomically and the char limit is ' +
  'checked only on the FINAL result — so a single call can remove/patch stale entries ' +
  'to free room AND add new ones, even when an add alone would overflow. The response ' +
  'reports current/limit chars and confirms completion; one batch call finishes the ' +
  "update, so don't repeat it.\n\n" +
  'WHEN: only for facts that apply to EVERY session regardless of task: who the user ' +
  'is, stable environment facts, standing conventions with no task home. Task-specific ' +
  'procedures and workflows do not belong in memory; memory is injected into every turn ' +
  'and must stay small.\n\n' +
  'IF FULL: an add is rejected with the current entries shown. Reissue as ONE batch that ' +
  'removes or shortens enough stale entries and adds the new one together.\n\n' +
  "TARGETS: 'user' = who the user is (name, role, preferences, style). 'memory' = your " +
  'notes (environment, conventions, tool quirks, lessons).\n\n' +
  'SKIP: trivial/obvious info, easily re-discovered facts, raw data dumps, task progress, ' +
  'completed-work logs, temporary TODO state. Reusable procedures belong in a skill, not memory.';

function buildMemorySchema(targets: readonly MemoryTarget[]): {
  description: string;
  inputSchema: Record<string, unknown>;
} {
  let description = BASE_MEMORY_DESCRIPTION;
  let targetDescription = "Which memory store: 'memory' for personal notes, 'user' for user profile.";

  if (targets.length === 1 && targets[0] === 'memory') {
    targetDescription = "The enabled built-in store: 'memory' for personal notes.";
    description = description.replace(
      "TARGETS: 'user' = who the user is (name, role, preferences, style). 'memory' = your notes (environment, conventions, tool quirks, lessons).",
      "TARGET: only 'memory' is enabled for personal notes (environment, conventions, tool quirks, lessons).",
    );
  } else if (targets.length === 1 && targets[0] === 'user') {
    targetDescription = "The enabled built-in store: 'user' for user profile.";
    description = description.replace(
      "TARGETS: 'user' = who the user is (name, role, preferences, style). 'memory' = your notes (environment, conventions, tool quirks, lessons).",
      "TARGET: only 'user' is enabled for user profile facts (name, role, preferences, style).",
    );
  }

  return {
    description,
    inputSchema: {
      type: 'object',
      properties: {
        target: {
          type: 'string',
          enum: [...targets],
          description: targetDescription,
        },
        operations: {
          type: 'array',
          description:
            'Changes applied atomically in one call against the final char budget; a single change is a one-item list.',
          items: {
            type: 'object',
            properties: {
              action: { type: 'string', enum: ['add', 'patch', 'remove'] },
              content: {
                type: 'string',
                description:
                  "Required for 'add' and 'patch'. For 'add', the new entry. For 'patch', the text that replaces old_text; the rest of the entry is kept.",
              },
              old_text: {
                type: 'string',
                description:
                  "REQUIRED for 'patch' and 'remove': text from one entry. 'patch' replaces exactly this span (it must occur once in the entry); 'remove' deletes the whole entry. Omit for 'add'.",
              },
            },
            required: ['action'],
            additionalProperties: false,
          },
        },
      },
      required: ['target', 'operations'],
    },
  };
}

function asToolResult(result: MemoryResult): DiggerToolResult {
  return {
    content: JSON.stringify(result),
    ...(result.success ? {} : { isError: true }),
  };
}

/** Creates Digger's `memory` tool backed by `store`. */
export function createMemoryTool(store: MemoryStore | null): DiggerTool<MemoryToolInput> {
  const targets: MemoryTarget[] = [];
  if (store?.memoryEnabled) targets.push('memory');
  if (store?.userProfileEnabled) targets.push('user');
  const { description, inputSchema } = buildMemorySchema(targets.length > 0 ? targets : ['memory', 'user']);

  return {
    name: 'memory',
    description,
    inputSchema,
    readOnly: false,
    async run(rawInput: MemoryToolInput): Promise<DiggerToolResult> {
      if (!store || (!store.memoryEnabled && !store.userProfileEnabled)) {
        return asToolResult({
          success: false,
          error: 'Memory is not available. It may be disabled in config or this environment.',
        });
      }

      const input = rawInput ?? {};
      const target = input.target;
      const operations = input.operations;
      const action = input.action ?? undefined;
      const content = input.content || input.new_text || undefined;
      const oldText = input.old_text ?? undefined;

      const targetErr = store.validateTarget(target, Array.isArray(operations) ? operations : undefined);
      if (targetErr) return asToolResult(targetErr);
      const validTarget = target as MemoryTarget;

      if (operations !== undefined && operations !== null) {
        if (!Array.isArray(operations)) {
          return asToolResult({
            success: false,
            error: 'operations must be a list of {action, content?, old_text?} objects.',
          });
        }
        return asToolResult(await store.applyBatch(validTarget, operations));
      }

      if (!action) {
        return asToolResult({
          success: false,
          error:
            "Missing required parameter: 'operations', a list of {action: add/patch/remove, content?, old_text?} changes; a single change is a one-item list.",
        });
      }

      if (action === 'replace') return asToolResult({ success: false, error: REPLACE_REMOVED_ERROR });

      if (action === 'add') {
        if (!content) return asToolResult({ success: false, error: "Content is required for 'add' action." });
        return asToolResult(await store.add(validTarget, content));
      }

      if (action === 'patch') {
        if (!oldText) {
          return asToolResult({
            success: false,
            error:
              "'patch' needs old_text -- a short unique substring of the entry to patch. None was provided. " +
              'Reissue the patch with old_text set to part of one of the current_entries below.',
            current_entries: store.entriesFor(validTarget),
            usage: `${store.charCountFor(validTarget).toLocaleString('en-US')}/${store.charLimitFor(validTarget).toLocaleString('en-US')}`,
          });
        }
        if (!content) {
          return asToolResult({
            success: false,
            error: `content (the new text for the old_text span) is required for 'patch' action. ${PATCH_DROP_HINT}`,
          });
        }
        return asToolResult(await store.patch(validTarget, oldText, content));
      }

      if (action === 'remove') {
        if (!oldText) {
          return asToolResult({
            success: false,
            error:
              "'remove' needs old_text -- a short unique substring of the entry to remove. None was provided. " +
              'Reissue the remove with old_text set to part of one of the current_entries below.',
            current_entries: store.entriesFor(validTarget),
            usage: `${store.charCountFor(validTarget).toLocaleString('en-US')}/${store.charLimitFor(validTarget).toLocaleString('en-US')}`,
          });
        }
        return asToolResult(await store.remove(validTarget, oldText));
      }

      return asToolResult({
        success: false,
        error: `Unknown action '${action}'. Use: add, patch, remove`,
      });
    },
  };
}
