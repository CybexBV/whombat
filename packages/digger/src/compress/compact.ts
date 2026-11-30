/**
 * In-turn context compaction for Digger, modelled on Pi's compaction design with Hermes's
 * structured handoff summary prompt.
 *
 * When a request approaches the model's context window (`modelContextLength` minus reply/tool
 * margins), compacts the older part of `ModelMessage[]` with one `oneShot` model call while:
 * - never splitting a tool call from its matching tool result,
 * - keeping recent messages verbatim (including signed replay carriers),
 * - keeping the system prompt, tool list, and cache prefix untouched so prompt caching still hits,
 * - returning structured before/after counts so the loop can log what happened.
 */
import { modelContextLength } from '../claude/catalog.js';
import {
  collectCompletion,
  type ModelEffort,
  type ModelMessage,
  type ModelRequest,
  type ModelToolDefinition,
  type ModelTransport,
  type ModelUsage,
} from '../model/types.js';
import { DEFAULT_KEEP_RECENT_TOKENS, findCutPoint } from './cut.js';
import {
  buildSummaryPrompt,
  extractFileOperations,
  extractPreviousSummary,
  formatCompactionSummaryMessage,
  formatFileOperations,
  isCompactionSummaryMessage,
  redactSummarySecrets,
  serializeMessagesForSummary,
  stripFileOperationsTags,
  stripThinkBlocks,
} from './prompt.js';
import { type ContextUsageAnchor, estimateRequestTokens, type RequestTokenEstimate } from './tokens.js';

/** Default context window when a model is unknown and does not request `[1m]`. */
export const DEFAULT_CONTEXT_WINDOW = 200_000;

/** Default context window for an unpinned `[1m]` model when `modelContextLength` returns null. */
export const DEFAULT_UNPINNED_1M_WINDOW = 1_000_000;

/** Default free token margin reserved for the model's reply and safety headroom (matching Pi). */
export const DEFAULT_RESERVE_TOKENS = 16_384;

export type CompactionErrorCode = 'truncated' | 'refusal' | 'tool_call' | 'empty';

/** Typed error raised when a summary model call produces an unusable checkpoint. */
export class CompactionError extends Error {
  readonly code: CompactionErrorCode;

  constructor(code: CompactionErrorCode, message: string) {
    super(message);
    this.name = 'CompactionError';
    this.code = code;
  }
}

/** Resolves the usable context window for `model` using `modelContextLength` with an optional override. */
export function resolveContextWindow(model: string, override?: number): number {
  if (typeof override === 'number' && Number.isFinite(override) && override > 0) {
    return Math.floor(override);
  }
  const known = modelContextLength(model);
  if (known !== null && known > 0) return known;
  return model.endsWith('[1m]') ? DEFAULT_UNPINNED_1M_WINDOW : DEFAULT_CONTEXT_WINDOW;
}

export interface ThresholdOptions {
  contextWindow: number;
  /** Tokens reserved for the model reply + safety buffer (defaults to `max(16384, maxTokens ?? 0)`). */
  reserveTokens?: number;
  /** Optional `maxTokens` configured for the next reply; ensures the reserve covers it. */
  maxTokens?: number;
  /** Optional extra margin for tools when `tools` definitions are not supplied directly. */
  toolsMarginTokens?: number;
  /** Optional fraction of `contextWindow` (0 < ratio <= 1) capping the compaction trigger. */
  thresholdRatio?: number;
}

/**
 * Computes the token threshold above which compaction triggers:
 * `contextWindow - reserveTokens - toolsMarginTokens`, optionally capped by `contextWindow * thresholdRatio`.
 */
export function resolveCompactionThreshold(options: ThresholdOptions): number {
  const reserve =
    options.reserveTokens !== undefined
      ? Math.max(0, Math.floor(options.reserveTokens))
      : Math.max(DEFAULT_RESERVE_TOKENS, Math.max(0, Math.floor(options.maxTokens ?? 0)));
  const toolsMargin = Math.max(0, Math.floor(options.toolsMarginTokens ?? 0));
  const hardCeiling = Math.max(0, options.contextWindow - reserve - toolsMargin);
  if (
    options.thresholdRatio !== undefined &&
    Number.isFinite(options.thresholdRatio) &&
    options.thresholdRatio > 0 &&
    options.thresholdRatio < 1
  ) {
    return Math.min(hardCeiling, Math.floor(options.contextWindow * options.thresholdRatio));
  }
  return hardCeiling;
}

/**
 * Resolves the recent token budget kept verbatim. Uses the caller's explicit value when given;
 * otherwise defaults to Pi's 20,000 tokens, scaled down only on tiny context windows so compaction
 * can still make progress.
 */
export function resolveKeepRecentTokens(params: {
  thresholdTokens: number;
  keepRecentTokens?: number;
}): number {
  if (params.keepRecentTokens !== undefined) {
    return Math.max(0, Math.floor(params.keepRecentTokens));
  }
  return Math.min(DEFAULT_KEEP_RECENT_TOKENS, Math.max(256, Math.floor(params.thresholdTokens * 0.25)));
}

export interface CompactionCheckParams {
  model: string;
  system?: ModelRequest['system'];
  messages: readonly ModelMessage[];
  tools?: readonly ModelToolDefinition[];
  /** Provider-reported usage anchor from the previous call, if available. */
  lastUsage?: ContextUsageAnchor | null;
  /** Enables or disables automatic compaction (default true). */
  enabled?: boolean;
  /** Explicit context window override (defaults to `modelContextLength(model)`). */
  contextWindow?: number;
  /** Tokens reserved for the reply and headroom (default 16,384 or `maxTokens` if larger). */
  reserveTokens?: number;
  /** Reply `maxTokens` for the next call, factored into the default reserve when `reserveTokens` is omitted. */
  maxTokens?: number;
  /** Optional extra margin for tool schemas when `tools` is omitted. */
  toolsMarginTokens?: number;
  /** Optional fraction of `contextWindow` (0..1) capping the trigger threshold. */
  thresholdRatio?: number;
  /** Whether local estimates include visible thinking text (default true). */
  includeThinking?: boolean;
}

export interface CompactionCheckResult {
  needed: boolean;
  contextWindow: number;
  thresholdTokens: number;
  estimate: RequestTokenEstimate;
}

/** Pure check determining whether the upcoming request is near the model's context limit. */
export function shouldCompact(params: CompactionCheckParams): CompactionCheckResult {
  const contextWindow = resolveContextWindow(params.model, params.contextWindow);
  const thresholdTokens = resolveCompactionThreshold({
    contextWindow,
    ...(params.reserveTokens !== undefined ? { reserveTokens: params.reserveTokens } : {}),
    ...(params.maxTokens !== undefined ? { maxTokens: params.maxTokens } : {}),
    ...(params.toolsMarginTokens !== undefined ? { toolsMarginTokens: params.toolsMarginTokens } : {}),
    ...(params.thresholdRatio !== undefined ? { thresholdRatio: params.thresholdRatio } : {}),
  });
  const estimate = estimateRequestTokens({
    system: params.system,
    messages: params.messages,
    tools: params.tools,
    lastUsage: params.lastUsage,
    ...(params.includeThinking !== undefined ? { includeThinking: params.includeThinking } : {}),
  });
  const enabled = params.enabled ?? true;
  return {
    needed: enabled && estimate.totalTokens > thresholdTokens,
    contextWindow,
    thresholdTokens,
    estimate,
  };
}

export interface CompactionParams extends CompactionCheckParams {
  /** Model transport used for the single summarization call. */
  transport: ModelTransport;
  /** Cache controls from the caller's request (returned untouched). */
  cache?: ModelRequest['cache'];
  /** Recent token budget kept verbatim (default 20,000, scaled down on small windows). */
  keepRecentTokens?: number;
  /** Optional number of leading messages preserved untouched before the summary (default 0). */
  protectedPrefixCount?: number;
  /** Optional separate model ID for the summary call (defaults to `model`). */
  summaryModel?: string;
  /** Optional reasoning effort for the summary call (defaults to `'low'`). */
  summaryEffort?: ModelEffort;
  /** Optional focus topic to prioritize in the summary. */
  focusTopic?: string;
  /** Optional ISO date (`YYYY-MM-DD`) for temporal anchoring in the summary prompt. */
  todayIsoDate?: string;
  /** Per-call timeout for the summary model request in milliseconds. */
  timeoutMs?: number;
  /** Cancels the summary model call promptly on Stop. */
  signal?: AbortSignal;
  /** When true, skips committing if the compacted estimate did not shrink compared to before. */
  requireShrink?: boolean;
  /** Clock override for deterministic duration stats in tests. */
  now?: () => number;
}

export type CompactionSkipReason = 'disabled' | 'below_threshold' | 'nothing_to_compact' | 'would_not_shrink';

/** Structured compaction report returned for turn logging and observability. */
export interface CompactionStats {
  messagesBefore: number;
  messagesAfter: number;
  summarizedMessages: number;
  keptMessages: number;
  protectedPrefixMessages: number;
  tokensBefore: number;
  tokensAfter: number;
  contextWindow: number;
  thresholdTokens: number;
  estimateBefore: RequestTokenEstimate;
  estimateAfter: RequestTokenEstimate;
  summaryUsage?: ModelUsage;
  isSplitTurn: boolean;
  readFiles: string[];
  modifiedFiles: string[];
  durationMs: number;
}

/** Result of `compactHistory` or `compactIfNeeded`. */
export interface CompactionOutcome {
  compacted: boolean;
  skipReason?: CompactionSkipReason;
  /** System prompt — always returned identical to input so the prompt-cache prefix stays stable. */
  system: ModelRequest['system'];
  /** Tool list — always returned identical to input so the prompt-cache prefix stays stable. */
  tools: ModelRequest['tools'];
  /** Cache controls — always returned identical to input. */
  cache: ModelRequest['cache'];
  /** Resulting message history (`[...protectedPrefix, summaryMessage, ...keptRecent]` when compacted). */
  messages: ModelMessage[];
  /** Bare generated summary body (without handoff prefix), present when `compacted` is true. */
  summary?: string;
  stats: CompactionStats;
}

function makeSkippedOutcome(params: {
  reason: CompactionSkipReason;
  system: ModelRequest['system'];
  tools: ModelRequest['tools'];
  cache: ModelRequest['cache'];
  messages: readonly ModelMessage[];
  check: CompactionCheckResult;
  protectedPrefixMessages?: number;
  isSplitTurn?: boolean;
  durationMs: number;
}): CompactionOutcome {
  return {
    compacted: false,
    skipReason: params.reason,
    system: params.system,
    tools: params.tools,
    cache: params.cache,
    messages: [...params.messages],
    stats: {
      messagesBefore: params.messages.length,
      messagesAfter: params.messages.length,
      summarizedMessages: 0,
      keptMessages: params.messages.length - (params.protectedPrefixMessages ?? 0),
      protectedPrefixMessages: params.protectedPrefixMessages ?? 0,
      tokensBefore: params.check.estimate.totalTokens,
      tokensAfter: params.check.estimate.totalTokens,
      contextWindow: params.check.contextWindow,
      thresholdTokens: params.check.thresholdTokens,
      estimateBefore: params.check.estimate,
      estimateAfter: params.check.estimate,
      isSplitTurn: params.isSplitTurn ?? false,
      readFiles: [],
      modifiedFiles: [],
      durationMs: params.durationMs,
    },
  };
}

/**
 * Unconditionally compacts `messages` (regardless of threshold) when a valid tool-safe cut exists.
 * Makes at most ONE model call via `transport` with `cache: { oneShot: true }` and empty `tools`,
 * leaving `system`, `tools`, `cache`, and the kept recent messages untouched.
 */
export async function compactHistory(params: CompactionParams): Promise<CompactionOutcome> {
  const clock = params.now ?? (() => performance.now());
  const startedAt = clock();
  const check = shouldCompact(params);

  const keepRecentTokens = resolveKeepRecentTokens({
    thresholdTokens: check.thresholdTokens,
    ...(params.keepRecentTokens !== undefined ? { keepRecentTokens: params.keepRecentTokens } : {}),
  });

  const cut = findCutPoint(params.messages, {
    keepRecentTokens,
    ...(params.protectedPrefixCount !== undefined
      ? { protectedPrefixCount: params.protectedPrefixCount }
      : {}),
    isSummaryMessage: isCompactionSummaryMessage,
  });

  if (!cut.hasCompactableMessages) {
    return makeSkippedOutcome({
      reason: 'nothing_to_compact',
      system: params.system,
      tools: params.tools,
      cache: params.cache,
      messages: params.messages,
      check,
      protectedPrefixMessages: cut.protectedPrefix.length,
      isSplitTurn: cut.isSplitTurn,
      durationMs: Math.max(0, Math.round(clock() - startedAt)),
    });
  }

  // On repeated compactions, feed the latest prior summary into the iterative update prompt instead of nesting.
  let previousSummary: string | undefined;
  let lastSummaryIdx = -1;
  for (let i = cut.olderMessages.length - 1; i >= 0; i -= 1) {
    if (isCompactionSummaryMessage(cut.olderMessages[i] as ModelMessage)) {
      lastSummaryIdx = i;
      break;
    }
  }
  const messagesToSummarize =
    lastSummaryIdx >= 0 ? cut.olderMessages.slice(lastSummaryIdx + 1) : cut.olderMessages;
  if (lastSummaryIdx >= 0) {
    previousSummary = extractPreviousSummary(cut.olderMessages[lastSummaryIdx] as ModelMessage);
  }

  const fileOps = extractFileOperations(messagesToSummarize, previousSummary);
  const conversationText = serializeMessagesForSummary(messagesToSummarize);
  const prompt = buildSummaryPrompt({
    conversationText,
    ...(previousSummary ? { previousSummary } : {}),
    isSplitTurn: cut.isSplitTurn,
    ...(params.focusTopic ? { focusTopic: params.focusTopic } : {}),
    ...(params.todayIsoDate ? { todayIsoDate: params.todayIsoDate } : {}),
  });

  const summaryRequest: ModelRequest = {
    model: params.summaryModel ?? params.model,
    system: prompt.system,
    messages: [{ role: 'user', content: prompt.user }],
    tools: [],
    effort: params.summaryEffort ?? 'low',
    cache: { oneShot: true },
    ...(params.timeoutMs !== undefined ? { timeoutMs: params.timeoutMs } : {}),
    ...(params.signal ? { signal: params.signal } : {}),
  };

  const completion = await collectCompletion(params.transport.stream(summaryRequest));

  if (completion.stopReason === 'max_tokens') {
    throw new CompactionError(
      'truncated',
      'Compaction summary hit the output token limit and is incomplete.',
    );
  }
  if (completion.stopReason === 'refusal' || completion.refusal) {
    throw new CompactionError(
      'refusal',
      `Compaction summary was refused: ${completion.refusal || 'model declined to summarize.'}`,
    );
  }
  if (completion.toolCalls.length > 0) {
    throw new CompactionError('tool_call', 'Compaction summarizer attempted to call a tool.');
  }

  const cleaned = redactSummarySecrets(stripThinkBlocks(completion.text)).trim();
  if (!cleaned) {
    throw new CompactionError('empty', 'Compaction summarizer returned an empty summary.');
  }

  const summaryBody = `${stripFileOperationsTags(cleaned)}${formatFileOperations(fileOps)}`.trim();
  const summaryMessage = formatCompactionSummaryMessage(summaryBody);
  const compactedMessages: ModelMessage[] = [...cut.protectedPrefix, summaryMessage, ...cut.keptMessages];

  const estimateAfter = estimateRequestTokens({
    system: params.system,
    messages: compactedMessages,
    tools: params.tools,
    ...(params.includeThinking !== undefined ? { includeThinking: params.includeThinking } : {}),
  });

  const durationMs = Math.max(0, Math.round(clock() - startedAt));

  if (params.requireShrink && estimateAfter.totalTokens >= check.estimate.totalTokens) {
    return makeSkippedOutcome({
      reason: 'would_not_shrink',
      system: params.system,
      tools: params.tools,
      cache: params.cache,
      messages: params.messages,
      check,
      protectedPrefixMessages: cut.protectedPrefix.length,
      isSplitTurn: cut.isSplitTurn,
      durationMs,
    });
  }

  return {
    compacted: true,
    system: params.system,
    tools: params.tools,
    cache: params.cache,
    messages: compactedMessages,
    summary: summaryBody,
    stats: {
      messagesBefore: params.messages.length,
      messagesAfter: compactedMessages.length,
      summarizedMessages: cut.olderMessages.length,
      keptMessages: cut.keptMessages.length,
      protectedPrefixMessages: cut.protectedPrefix.length,
      tokensBefore: check.estimate.totalTokens,
      tokensAfter: estimateAfter.totalTokens,
      contextWindow: check.contextWindow,
      thresholdTokens: check.thresholdTokens,
      estimateBefore: check.estimate,
      estimateAfter,
      summaryUsage: completion.usage,
      isSplitTurn: cut.isSplitTurn,
      readFiles: fileOps.readFiles,
      modifiedFiles: fileOps.modifiedFiles,
      durationMs,
    },
  };
}

/**
 * In-turn compaction entrypoint called before each model request.
 * Returns immediately with zero model calls when disabled or below the model's context threshold;
 * otherwise compacts older history with one model call and returns structured before/after stats.
 */
export async function compactIfNeeded(params: CompactionParams): Promise<CompactionOutcome> {
  const clock = params.now ?? (() => performance.now());
  const startedAt = clock();
  const check = shouldCompact(params);

  if (params.enabled === false) {
    return makeSkippedOutcome({
      reason: 'disabled',
      system: params.system,
      tools: params.tools,
      cache: params.cache,
      messages: params.messages,
      check,
      durationMs: Math.max(0, Math.round(clock() - startedAt)),
    });
  }

  if (!check.needed) {
    return makeSkippedOutcome({
      reason: 'below_threshold',
      system: params.system,
      tools: params.tools,
      cache: params.cache,
      messages: params.messages,
      check,
      durationMs: Math.max(0, Math.round(clock() - startedAt)),
    });
  }

  return compactHistory(params);
}
