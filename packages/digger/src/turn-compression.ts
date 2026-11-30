/**
 * In-turn and between-turn context compression wiring for `DiggerTurnRunner`.
 *
 * - In-turn (`createCompactionBeforeModelCall`): runs `compactIfNeeded` right before each model call
 *   when context nears the model's window, never splits tool call/result pairs, re-injects any active
 *   `todo_list` into the compaction summary, commits the compaction checkpoint to `DiggerSession`,
 *   folds summary token usage into the turn's usage, and stops immediately on AbortSignal.
 * - Between-turn (`scheduleSessionBackgroundCompression`): schedules `BackgroundCompressor` on an
 *   idle session at a lower threshold, committing optimistically by session revision and recording
 *   auxiliary usage without delaying the turn's answer.
 */
import {
  type BackgroundCompressionResult,
  type BackgroundCompressor,
  type CompactionOutcome,
  compactIfNeeded,
  isCompactionSummaryMessage,
} from './compress/index.js';
import type { BeforeModelCallContext, BeforeModelCallHook, BeforeModelCallPatch } from './loop/types.js';
import type {
  ModelEffort,
  ModelMessage,
  ModelRequest,
  ModelToolDefinition,
  ModelTransport,
  ModelUsage,
} from './model/types.js';
import type { SessionStore } from './session/index.js';
import { TODO_INJECTION_HEADER, type TodoStore } from './tools/index.js';
import { addTurnUsage, type DiggerTurnUsage } from './usage/index.js';

export interface TurnCompressionOptions {
  /** Enables automatic in-turn context compaction (default `true`). */
  readonly enabled?: boolean;
  /** Explicit context window override (defaults to `modelContextLength(model)` / 200k). */
  readonly contextWindow?: number;
  /** Optional fraction of `contextWindow` capping the in-turn trigger threshold. */
  readonly thresholdRatio?: number;
  /** Tokens reserved for the next reply and safety headroom. */
  readonly reserveTokens?: number;
  /** Recent token budget preserved verbatim on compaction. */
  readonly keepRecentTokens?: number;
  /** Timeout for one compaction summary call in milliseconds. */
  readonly timeoutMs?: number;
  /** Reasoning effort for compaction summary calls (default `'low'`). */
  readonly summaryEffort?: ModelEffort;
  /** Enables between-turn background compression on idle sessions (default `true`). */
  readonly backgroundEnabled?: boolean;
  /** Lower context fraction triggering between-turn background compression (default `0.65`). */
  readonly backgroundThresholdRatio?: number;
  /** Max concurrent background compression passes across idle sessions (default `1`). */
  readonly backgroundMaxConcurrent?: number;
  /** Cooldown in ms after a failed background compression pass (default `60_000`). */
  readonly backgroundFailureCooldownMs?: number;
  /** Optional observer invoked whenever a between-turn background compression pass finishes. */
  readonly onBackgroundResult?: (result: BackgroundCompressionResult) => void;
}

/** Converts a single compaction call's `ModelUsage` into a sub-run usage delta (without distorting peak call input). */
export function summaryUsageToTurnUsage(usage: ModelUsage | undefined): DiggerTurnUsage | undefined {
  if (!usage) return undefined;
  if (usage.inputTokens <= 0 && usage.outputTokens <= 0 && !(usage.costUsd && usage.costUsd > 0)) {
    return undefined;
  }
  return {
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    ...(usage.cacheReadTokens !== undefined ? { cacheReadTokens: usage.cacheReadTokens } : {}),
    ...(usage.cacheWriteTokens !== undefined ? { cacheWriteTokens: usage.cacheWriteTokens } : {}),
    ...(typeof usage.costUsd === 'number' ? { costUsd: usage.costUsd } : {}),
  };
}

/**
 * Preserves any active `todo_list` across context compression by embedding `formatForInjection()`
 * inside the synthetic compaction summary user message (avoiding adjacent user-message alternation
 * issues across Anthropic and OpenAI wire formats).
 */
export function injectActiveTodosIntoCompactedMessages(
  messages: readonly ModelMessage[],
  todoStore: TodoStore | null,
): ModelMessage[] {
  const note = todoStore?.formatForInjection();
  if (!note) return [...messages];

  const out = messages.slice();
  const summaryIdx = out.findIndex((m) => isCompactionSummaryMessage(m));
  if (summaryIdx >= 0) {
    const summaryMsg = out[summaryIdx];
    if (summaryMsg && summaryMsg.role === 'user') {
      if (typeof summaryMsg.content === 'string') {
        if (!summaryMsg.content.includes(TODO_INJECTION_HEADER)) {
          out[summaryIdx] = {
            ...summaryMsg,
            content: `${summaryMsg.content}\n\n${note}`,
          };
        }
        return out;
      }
      const hasHeader = summaryMsg.content.some(
        (b) => b.type === 'text' && b.text.includes(TODO_INJECTION_HEADER),
      );
      if (!hasHeader) {
        out[summaryIdx] = {
          ...summaryMsg,
          content: [...summaryMsg.content, { type: 'text', text: note }],
        };
      }
      return out;
    }
  }

  return [...out, { role: 'user', content: note }];
}

export interface InTurnCompactionHookParams {
  readonly transport: ModelTransport;
  readonly dispatchId: string;
  readonly todoStore: TodoStore | null;
  readonly options?: TurnCompressionOptions;
  readonly cacheTtl?: '5m' | '1h';
  readonly callerHook?: BeforeModelCallHook;
  readonly now: () => number;
  readonly log: (message: string) => void;
}

/**
 * Creates the turn's `beforeModelCall` hook combining automatic in-turn compaction (`compactIfNeeded`)
 * with any caller-supplied `beforeModelCall` seam.
 */
export function createCompactionBeforeModelCall(params: InTurnCompactionHookParams): BeforeModelCallHook {
  const enabled = params.options?.enabled ?? true;

  return async (ctx: BeforeModelCallContext): Promise<BeforeModelCallPatch | undefined> => {
    let messages = ctx.messages;
    let system = ctx.system;
    let tools = ctx.tools;
    let usage: DiggerTurnUsage | undefined;
    let changed = false;

    if (enabled && !ctx.signal.aborted) {
      try {
        const outcome = await compactIfNeeded({
          transport: params.transport,
          model: ctx.model,
          system,
          messages,
          tools,
          ...(params.cacheTtl ? { cache: { ttl: params.cacheTtl } } : {}),
          lastUsage: ctx.lastCallUsage ?? null,
          enabled: true,
          ...(params.options?.contextWindow !== undefined
            ? { contextWindow: params.options.contextWindow }
            : {}),
          ...(params.options?.thresholdRatio !== undefined
            ? { thresholdRatio: params.options.thresholdRatio }
            : {}),
          ...(params.options?.reserveTokens !== undefined
            ? { reserveTokens: params.options.reserveTokens }
            : {}),
          ...(params.options?.keepRecentTokens !== undefined
            ? { keepRecentTokens: params.options.keepRecentTokens }
            : {}),
          ...(params.options?.summaryEffort ? { summaryEffort: params.options.summaryEffort } : {}),
          ...(params.options?.timeoutMs !== undefined ? { timeoutMs: params.options.timeoutMs } : {}),
          todayIsoDate: new Date(params.now()).toISOString().slice(0, 10),
          signal: ctx.signal,
          now: params.now,
        });

        if (ctx.signal.aborted) return undefined;

        if (outcome.compacted) {
          const withTodos = injectActiveTodosIntoCompactedMessages(outcome.messages, params.todoStore);
          await ctx.session.replaceCompacted(withTodos, {
            ...(outcome.summary !== undefined ? { summary: outcome.summary } : {}),
            dispatchId: params.dispatchId,
            atMs: params.now(),
          });
          messages = withTodos;
          usage = summaryUsageToTurnUsage(outcome.stats.summaryUsage);
          changed = true;
          params.log(
            `turn ${params.dispatchId}: compacted context ${outcome.stats.messagesBefore}→${withTodos.length} messages (${outcome.stats.tokensBefore}→${outcome.stats.tokensAfter} est. tokens)`,
          );
        }
      } catch (err) {
        if (ctx.signal.aborted) return undefined;
        // Compaction failure is best-effort: log and proceed with the uncompacted history.
        params.log(
          `turn ${params.dispatchId}: context compaction skipped after error (${err instanceof Error ? err.message : String(err)})`,
        );
      }
    }

    if (params.callerHook) {
      const callerPatch = await params.callerHook({
        ...ctx,
        messages,
        system,
        tools,
      });
      if (ctx.signal.aborted) return undefined;
      if (callerPatch) {
        if (callerPatch.messages) {
          messages = callerPatch.messages;
          changed = true;
        }
        if (callerPatch.system !== undefined) {
          system = callerPatch.system;
          changed = true;
        }
        if (callerPatch.tools) {
          tools = callerPatch.tools;
          changed = true;
        }
        if (callerPatch.usage) {
          usage = addTurnUsage(usage, callerPatch.usage) ?? callerPatch.usage;
          changed = true;
        }
      }
    }

    if (!changed) return undefined;
    return {
      messages,
      ...(system !== undefined ? { system } : {}),
      tools,
      ...(usage ? { usage } : {}),
    };
  };
}

export interface ScheduleBackgroundCompressionParams {
  readonly compressor: BackgroundCompressor;
  readonly sessionStore: SessionStore;
  readonly sessionId: string;
  readonly dispatchId: string;
  readonly transport: ModelTransport;
  readonly model: string;
  readonly system?: ModelRequest['system'];
  readonly tools?: readonly ModelToolDefinition[];
  readonly cacheTtl?: '5m' | '1h';
  readonly contextWindow?: number;
  readonly todoStore: TodoStore | null;
  readonly now: () => number;
  readonly log: (message: string) => void;
  readonly retainTransport: () => () => void;
}

/**
 * Schedules a non-blocking between-turn background compression pass for an idle session, keeping the
 * turn's transport alive until the pass finishes and recording auxiliary summary usage on completion.
 */
export function scheduleSessionBackgroundCompression(
  params: ScheduleBackgroundCompressionParams,
): Promise<BackgroundCompressionResult> {
  const release = params.retainTransport();
  const done = params.compressor
    .schedule(params.sessionId, {
      transport: params.transport,
      getSnapshot: async () => {
        const session = await params.sessionStore.resume(params.sessionId);
        if (!session) return null;
        return {
          revision: session.revision,
          model: params.model,
          ...(params.system !== undefined ? { system: params.system } : {}),
          messages: session.messages,
          ...(params.tools ? { tools: params.tools } : {}),
          ...(params.cacheTtl ? { cache: { ttl: params.cacheTtl } } : {}),
          ...(params.contextWindow !== undefined ? { contextWindow: params.contextWindow } : {}),
          todayIsoDate: new Date(params.now()).toISOString().slice(0, 10),
        };
      },
      commit: async (outcome: CompactionOutcome, expectedRevision: number | string) => {
        const session = await params.sessionStore.resume(params.sessionId);
        if (!session) return false;
        const expected = typeof expectedRevision === 'number' ? expectedRevision : Number(expectedRevision);
        const withTodos = injectActiveTodosIntoCompactedMessages(outcome.messages, params.todoStore);
        const applied = await session.replaceCompacted(withTodos, {
          ...(outcome.summary !== undefined ? { summary: outcome.summary } : {}),
          dispatchId: params.dispatchId,
          ...(Number.isFinite(expected) ? { expectedRevision: expected } : {}),
          atMs: params.now(),
        });
        const auxUsage = summaryUsageToTurnUsage(outcome.stats.summaryUsage);
        if (auxUsage) {
          await params.sessionStore
            .recordAuxUsage(params.sessionId, {
              task: 'background_compression',
              model: params.model,
              usage: auxUsage,
              dispatchId: params.dispatchId,
              atMs: params.now(),
            })
            .catch(() => {});
        }
        if (applied) {
          params.log(
            `session ${params.sessionId}: background compacted ${outcome.stats.messagesBefore}→${withTodos.length} messages`,
          );
        }
        return applied;
      },
    })
    .finally(() => {
      release();
    });
  return done;
}
