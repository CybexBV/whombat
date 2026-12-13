/**
 * In-turn and between-turn context compression wiring for `DiggerTurnRunner`.
 *
 * - In-turn (`createCompactionBeforeModelCall`): runs `compactIfNeeded` right before each model call
 *   when context nears the model's window, and `compactForOverflow` right away when the provider
 *   refused the previous request as too long. Never splits tool call/result pairs, retries a failed
 *   summary and falls back to one written without the model (so a failed summary doesn't leave the
 *   turn to overflow; an outage during routine compaction instead leaves the messages for a later
 *   call), makes no more summary calls than the turn's request budget has left and reports how many
 *   it made, cuts oversized tool output when the result still doesn't fit, re-injects any
 *   active `todo_list` into the compaction summary, commits the compaction checkpoint to
 *   `DiggerSession`, folds summary token usage into the turn's usage, and stops immediately on
 *   AbortSignal.
 * - Between-turn (`scheduleSessionBackgroundCompression`): schedules `BackgroundCompressor` on an
 *   idle session at a lower threshold, committing optimistically by session revision and recording
 *   auxiliary usage without delaying the turn's answer.
 */
import {
  type BackgroundCompressionResult,
  type BackgroundCompressor,
  type CompactionOutcome,
  type CompactionParams,
  compactForOverflow,
  compactIfNeeded,
  DEFAULT_KEEP_RECENT_TOKENS,
  fitOutcomeToolOutput,
  isCompactionSummaryMessage,
  OVERFLOW_TARGET_RATIO,
  resolveCompactionThreshold,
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
import type { TodoStore } from './tools/index.js';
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
  /** Optional fast model for compaction summary calls (defaults to the turn's model). */
  readonly summaryModel?: string;
  /** Reasoning effort for compaction summary calls (default `'low'`). */
  readonly summaryEffort?: ModelEffort;
  /** Output token cap for compaction summary calls (default `DEFAULT_SUMMARY_MAX_TOKENS`). */
  readonly summaryMaxTokens?: number;
  /** In-turn summary calls tried before writing the summary without the model (default 3, as Hermes). */
  readonly summaryAttempts?: number;
  /** Write the in-turn summary without the model when every attempt fails (default `true`). */
  readonly fallbackSummary?: boolean;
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

/** In-turn summary attempts before the summary is written without the model (Hermes's `max_attempts`). */
export const IN_TURN_SUMMARY_ATTEMPTS = 3;

/**
 * How much smaller each further recovery from a too-long refusal in one turn aims than the one before. A second
 * refusal means the local estimate undercounts this conversation (code, JSON and some languages take more tokens
 * than their length suggests), so the same target would send the same request again.
 */
export const REPEATED_OVERFLOW_SHRINK = 0.5;

/** The target share and recent budget for recovery `attempt` (1-based): the first as usual, each later one smaller. */
export function overflowRecoveryBudget(
  attempt: number | undefined,
  keepRecentTokens: number | undefined,
): { targetRatio: number; keepRecentTokens: number } | null {
  const later = Math.floor(attempt ?? 1) - 1;
  if (!Number.isFinite(later) || later < 1) return null;
  const shrink = REPEATED_OVERFLOW_SHRINK ** later;
  return {
    targetRatio: OVERFLOW_TARGET_RATIO * shrink,
    keepRecentTokens: Math.floor((keepRecentTokens ?? DEFAULT_KEEP_RECENT_TOKENS) * shrink),
  };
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
 * issues across Anthropic and OpenAI wire formats). The list is added as it is now even when the summary
 * already mentions a task list: that one came from an earlier summary and may be out of date.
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
        if (!summaryMsg.content.trimEnd().endsWith(note)) {
          out[summaryIdx] = {
            ...summaryMsg,
            content: `${summaryMsg.content}\n\n${note}`,
          };
        }
        return out;
      }
      const hasNote = summaryMsg.content.some((b) => b.type === 'text' && b.text.trim() === note);
      if (!hasNote) {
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
    // Every summary call is a model request on the turn's budget, counted as it is sent, failed ones too.
    let modelRequests = 0;
    const countedTransport: ModelTransport = {
      name: params.transport.name,
      stream: (request) => {
        modelRequests += 1;
        return params.transport.stream(request);
      },
    };
    const requestsLeft =
      typeof ctx.modelRequestsLeft === 'number' && Number.isFinite(ctx.modelRequestsLeft)
        ? Math.max(0, Math.floor(ctx.modelRequestsLeft))
        : undefined;

    if (enabled && !ctx.signal.aborted) {
      const force = ctx.forceCompaction === true;
      try {
        const opts = params.options;
        const attempts = opts?.summaryAttempts ?? IN_TURN_SUMMARY_ATTEMPTS;
        const compaction: CompactionParams = {
          transport: countedTransport,
          model: ctx.model,
          system,
          messages,
          tools,
          ...(params.cacheTtl ? { cache: { ttl: params.cacheTtl } } : {}),
          lastUsage: ctx.lastCallUsage ?? null,
          enabled: true,
          ...(opts?.contextWindow !== undefined ? { contextWindow: opts.contextWindow } : {}),
          ...(opts?.thresholdRatio !== undefined ? { thresholdRatio: opts.thresholdRatio } : {}),
          ...(opts?.reserveTokens !== undefined ? { reserveTokens: opts.reserveTokens } : {}),
          ...(opts?.keepRecentTokens !== undefined ? { keepRecentTokens: opts.keepRecentTokens } : {}),
          ...(opts?.summaryModel ? { summaryModel: opts.summaryModel } : {}),
          ...(opts?.summaryEffort ? { summaryEffort: opts.summaryEffort } : {}),
          ...(opts?.summaryMaxTokens !== undefined ? { summaryMaxTokens: opts.summaryMaxTokens } : {}),
          ...(opts?.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
          // With no request left the summary is written without the model, so the turn stays within its limit.
          summaryAttempts: requestsLeft === undefined ? attempts : Math.min(attempts, requestsLeft),
          fallbackSummary: opts?.fallbackSummary ?? true,
          sessionId: ctx.session.id,
          todayIsoDate: new Date(params.now()).toISOString().slice(0, 10),
          signal: ctx.signal,
          now: params.now,
        };

        let outcome: CompactionOutcome;
        const smaller = force ? overflowRecoveryBudget(ctx.overflowAttempt, opts?.keepRecentTokens) : null;
        if (force) {
          outcome = await compactForOverflow({
            ...compaction,
            ...(ctx.overflowLimitTokens !== undefined
              ? { overflowLimitTokens: ctx.overflowLimitTokens }
              : {}),
            ...(smaller ?? {}),
          });
        } else {
          outcome = await compactIfNeeded(compaction);
          // A huge recent tool output can keep the request over the window even after a summary.
          if (outcome.compacted || outcome.skipReason === 'nothing_to_compact') {
            outcome = fitOutcomeToolOutput(outcome, {
              system,
              tools,
              targetTokens: resolveCompactionThreshold({
                contextWindow: outcome.stats.contextWindow,
                ...(opts?.reserveTokens !== undefined ? { reserveTokens: opts.reserveTokens } : {}),
              }),
            });
          }
        }

        if (ctx.signal.aborted) return undefined;

        if (outcome.compacted) {
          // Cutting tool output alone loses no todo items, so the list is re-added only with a summary.
          const withTodos =
            outcome.summary !== undefined
              ? injectActiveTodosIntoCompactedMessages(outcome.messages, params.todoStore)
              : outcome.messages;
          await ctx.session.replaceCompacted(withTodos, {
            ...(outcome.summary !== undefined ? { summary: outcome.summary } : {}),
            dispatchId: params.dispatchId,
            atMs: params.now(),
          });
          messages = withTodos;
          usage = summaryUsageToTurnUsage(outcome.stats.summaryUsage);
          changed = true;
          const notes = [
            force ? 'after the provider refused the request as too long' : '',
            smaller ? `aiming smaller on try ${ctx.overflowAttempt}` : '',
            outcome.stats.fallbackUsed
              ? outcome.stats.summaryAttempts > 0
                ? `summary written without the model after ${outcome.stats.summaryAttempts} failed attempt(s)`
                : 'summary written without the model, no model request left for it'
              : '',
            outcome.stats.trimmedToolOutputs > 0
              ? `${outcome.stats.trimmedToolOutputs} tool output(s) cut`
              : '',
          ].filter(Boolean);
          const modelNote = outcome.stats.summaryModel ? ` via ${outcome.stats.summaryModel}` : '';
          params.log(
            `turn ${params.dispatchId}: compacted context ${outcome.stats.messagesBefore}→${withTodos.length} messages (${outcome.stats.tokensBefore}→${outcome.stats.tokensAfter} est. tokens${modelNote} in ${outcome.stats.durationMs}ms)${notes.length > 0 ? `; ${notes.join('; ')}` : ''}`,
          );
        } else if (force) {
          params.log(
            `turn ${params.dispatchId}: forced compaction found nothing to compact (${outcome.skipReason ?? 'unknown'})`,
          );
        }
      } catch (err) {
        if (ctx.signal.aborted) return undefined;
        // Usually a stop, or a rate limit, sign-in, billing or setup failure that no retry can help, or an outage
        // during routine compaction, which can wait for a later call (other summary failures fall back to a summary
        // written without the model); the turn's own call meets and reports the same problem.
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
        ...(requestsLeft !== undefined
          ? { modelRequestsLeft: Math.max(0, requestsLeft - modelRequests) }
          : {}),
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
        if (callerPatch.modelRequests) modelRequests += callerPatch.modelRequests;
      }
    }

    if (!changed) return modelRequests > 0 ? { modelRequests } : undefined;
    return {
      messages,
      ...(system !== undefined ? { system } : {}),
      tools,
      ...(usage ? { usage } : {}),
      ...(modelRequests > 0 ? { modelRequests } : {}),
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
  readonly summaryModel?: string;
  readonly summaryMaxTokens?: number;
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
          sessionId: params.sessionId,
          ...(params.tools ? { tools: params.tools } : {}),
          ...(params.cacheTtl ? { cache: { ttl: params.cacheTtl } } : {}),
          ...(params.contextWindow !== undefined ? { contextWindow: params.contextWindow } : {}),
          ...(params.summaryModel ? { summaryModel: params.summaryModel } : {}),
          ...(params.summaryMaxTokens !== undefined ? { summaryMaxTokens: params.summaryMaxTokens } : {}),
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
              model: outcome.stats.summaryModel ?? params.model,
              usage: auxUsage,
              dispatchId: params.dispatchId,
              atMs: params.now(),
            })
            .catch(() => {});
        }
        if (applied) {
          const via = outcome.stats.summaryModel ? ` via ${outcome.stats.summaryModel}` : '';
          params.log(
            `session ${params.sessionId}: background compacted ${outcome.stats.messagesBefore}→${withTodos.length} messages${via} in ${outcome.stats.durationMs}ms`,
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
