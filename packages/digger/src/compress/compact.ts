/**
 * In-turn context compaction for Digger, modelled on Pi's compaction design with Hermes's
 * structured handoff summary prompt and Hermes's lean-mode additions.
 *
 * When a request approaches the model's context window (`modelContextLength` minus reply/tool
 * margins), compacts the older part of `ModelMessage[]` with a `oneShot` model call while:
 * - keeping the first few messages of the conversation as they are,
 * - never splitting a tool call from its matching tool result,
 * - keeping recent messages verbatim apart from Claude's signed thinking (`thinking.ts`),
 * - adding what a model's summary loses (the person's own words, exact ids, skills to load again,
 *   a `session_search` pointer; see `extras.ts`),
 * - retrying a failed summary with shorter input and, when asked, falling back to a summary built
 *   without the model (`fallback.ts`),
 * - keeping the system prompt, tool list, and cache prefix untouched so prompt caching still hits,
 * - returning structured before/after counts so the loop can log what happened.
 */
import {
  isClaudeAccountDefault,
  MODEL_METADATA,
  modelContextLength,
  nativeModel,
} from '../claude/catalog.js';
import {
  collectCompletion,
  type ModelEffort,
  type ModelErrorCode,
  type ModelMessage,
  type ModelRequest,
  type ModelToolDefinition,
  type ModelTransport,
  ModelTransportError,
  type ModelUsage,
} from '../model/types.js';
import { alignPrefixEnd, type CutPlan, DEFAULT_KEEP_RECENT_TOKENS, findCutPoint } from './cut.js';
import { buildSummaryExtras, hasSessionSearch, stripSummaryExtras, stripTaskListNote } from './extras.js';
import { buildFallbackSummary } from './fallback.js';
import {
  buildSummaryPrompt,
  extractFileOperations,
  extractPreviousSummary,
  formatCompactionSummaryMessage,
  formatFileOperations,
  isCompactionSummaryMessage,
  MAX_SUMMARY_INPUT_CHARS,
  redactSummarySecrets,
  SUMMARY_TOOL_RESULT_MAX_CHARS,
  serializeMessagesForSummary,
  stripFileOperationsTags,
  stripThinkBlocks,
} from './prompt.js';
import { stripClaudeThinking } from './thinking.js';
import {
  type ContextUsageAnchor,
  estimateMessagesTokens,
  estimateRequestTokens,
  type RequestTokenEstimate,
} from './tokens.js';
import { fitToolOutput } from './trim.js';

/** Default context window when a model is unknown and does not request `[1m]`. */
export const DEFAULT_CONTEXT_WINDOW = 200_000;

/** Default context window for an unpinned `[1m]` model when `modelContextLength` returns null. */
export const DEFAULT_UNPINNED_1M_WINDOW = 1_000_000;

/** Default free token margin reserved for the model's reply and safety headroom (matching Pi). */
export const DEFAULT_RESERVE_TOKENS = 16_384;

/** Default output token cap for compaction summaries so a slow reasoning model cannot spend tens of thousands of tokens. */
export const DEFAULT_SUMMARY_MAX_TOKENS = 8_192;

export type CompactionErrorCode = 'truncated' | 'refusal' | 'tool_call' | 'empty';

/** Typed error raised when a summary model call produces an unusable checkpoint. */
export class CompactionError extends Error {
  readonly code: CompactionErrorCode;
  /** What the unusable summary call cost, so retries are still counted. */
  readonly usage?: ModelUsage;

  constructor(code: CompactionErrorCode, message: string, usage?: ModelUsage) {
    super(message);
    this.name = 'CompactionError';
    this.code = code;
    if (usage) this.usage = usage;
  }
}

/** Opening messages kept as they are ahead of the summary (Hermes's `protect_first_n`). */
export const DEFAULT_PROTECTED_PREFIX_COUNT = 3;

/**
 * Largest share of the compaction threshold those opening messages may take. A huge first message (a pasted
 * document) is summarised like the rest instead, or every compaction would have to keep it.
 */
export const PROTECTED_PREFIX_MAX_SHARE = 0.1;

/**
 * What the summariser reads on each attempt. A summary that failed (cut off, refused, timed out, too long) is
 * retried with shorter tool output and a shorter transcript.
 */
export const SUMMARY_INPUT_STEPS: readonly { toolResultChars: number; totalChars: number }[] = [
  { toolResultChars: SUMMARY_TOOL_RESULT_MAX_CHARS, totalChars: MAX_SUMMARY_INPUT_CHARS },
  { toolResultChars: 500, totalChars: 80_000 },
  { toolResultChars: 200, totalChars: 40_000 },
];

/**
 * Share of the usable limit a compaction forced by the provider's refusal aims for. The local estimate let the
 * refused request through, so it is trusted with a wide margin.
 */
export const OVERFLOW_TARGET_RATIO = 0.7;

/**
 * Failures a retry or a summary without the model can't help: a stop, a rate limit, a sign-in, billing or setup
 * problem. The turn's own next call meets the same problem, so cutting history down for it would lose detail for
 * nothing.
 */
const SUMMARY_FAILURES_NOT_RETRIED: ReadonlySet<ModelErrorCode> = new Set<ModelErrorCode>([
  'cancelled',
  'rate_limit',
  'authentication_failed',
  'logged_out',
  'billing_error',
  'extra_usage_blocked',
  'extra_usage_unknown',
  'cli_missing',
  'gateway_config',
]);

/**
 * Failures that affect the whole account or setup even when falling back from a separate fast summary model to the
 * turn's main model. A rate limit on the small model alone is allowed to fall back to the main model.
 */
const SUMMARY_FALLBACK_BLOCKED: ReadonlySet<ModelErrorCode> = new Set<ModelErrorCode>([
  'cancelled',
  'authentication_failed',
  'logged_out',
  'billing_error',
  'extra_usage_blocked',
  'extra_usage_unknown',
  'cli_missing',
  'gateway_config',
]);

/** Errors from a separate summary model where the main model should still read the full excerpt instead of shrinking it. */
const SUMMARY_FALLBACK_KEEP_INPUT: ReadonlySet<ModelErrorCode> = new Set<ModelErrorCode>([
  'request_rejected',
  'rate_limit',
  'context_overflow',
]);

/** True when a failure on a separate `summaryModel` should fall back to the turn's main model. */
function canFallbackSummaryModel(err: unknown): boolean {
  if (err instanceof ModelTransportError) return !SUMMARY_FALLBACK_BLOCKED.has(err.code);
  return true;
}

/** True when a failed summary call is worth another attempt, or a summary built without the model. */
export function isRecoverableSummaryFailure(err: unknown): boolean {
  if (err instanceof ModelTransportError) return !SUMMARY_FAILURES_NOT_RETRIED.has(err.code);
  return true;
}

/** Failures that mean the provider is down or struggling right now. */
const OUTAGE_FAILURES: ReadonlySet<ModelErrorCode> = new Set<ModelErrorCode>([
  'overloaded',
  'server_error',
  'timeout',
  'upstream_incomplete',
]);

/** True when a failed summary call met an outage: overloaded, a server error, a dropped connection or a timeout. */
export function isOutageFailure(err: unknown): boolean {
  return (
    err instanceof ModelTransportError && (OUTAGE_FAILURES.has(err.code) || err.credentialState === 'outage')
  );
}

/**
 * The context window a request to `model` gets, or null when Digger doesn't know it (an alias it can't resolve, a
 * ChatGPT model, the plan's `default[1m]`). Callers that must stay cautious use this instead of the 200k guess.
 *
 * The plan's `default` without `[1m]` counts as 200k whatever model answers: Claude Code opens the 1M window only
 * when `[1m]` is named, even for a model that has one.
 */
export function knownContextWindow(model: string): number | null {
  const name = model.trim();
  if (isClaudeAccountDefault(name)) return modelContextLength(name);
  try {
    return MODEL_METADATA[nativeModel(name)]?.contextWindow ?? null;
  } catch {
    return null;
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

/**
 * Resolves how many opening messages stay as they are. Once a summary exists, exactly the messages before it
 * (an earlier compaction kept them, and anything before a summary would otherwise be lost; a conversation
 * compacted before this rule has its summary first and keeps none). Before that, `requested` (default 3),
 * and by default none when they would take more than `PROTECTED_PREFIX_MAX_SHARE` of the threshold.
 */
export function resolveProtectedPrefixCount(
  messages: readonly ModelMessage[],
  params: { requested?: number; thresholdTokens: number },
): number {
  const firstSummary = messages.findIndex((m) => isCompactionSummaryMessage(m));
  if (firstSummary >= 0) return firstSummary;
  const requested = Math.max(0, Math.floor(params.requested ?? DEFAULT_PROTECTED_PREFIX_COUNT));
  if (requested === 0 || params.requested !== undefined) return requested;
  const end = alignPrefixEnd(messages, requested);
  if (estimateMessagesTokens(messages.slice(0, end)) > params.thresholdTokens * PROTECTED_PREFIX_MAX_SHARE) {
    return 0;
  }
  return requested;
}

/**
 * Plans where to cut: the opening messages from `resolveProtectedPrefixCount`, then the summarised part, then
 * the recent messages kept as they are. On a conversation not yet compacted, the default opening is given up
 * when keeping it would leave nothing to summarise.
 */
export function planCompactionCut(
  messages: readonly ModelMessage[],
  params: { keepRecentTokens: number; protectedPrefixCount?: number; thresholdTokens: number },
): CutPlan {
  const protectedPrefixCount = resolveProtectedPrefixCount(messages, {
    ...(params.protectedPrefixCount !== undefined ? { requested: params.protectedPrefixCount } : {}),
    thresholdTokens: params.thresholdTokens,
  });
  const plan = (prefix: number) =>
    findCutPoint(messages, {
      keepRecentTokens: params.keepRecentTokens,
      protectedPrefixCount: prefix,
      isSummaryMessage: isCompactionSummaryMessage,
    });
  const cut = plan(protectedPrefixCount);
  const canGiveUpOpening =
    !cut.hasCompactableMessages &&
    protectedPrefixCount > 0 &&
    params.protectedPrefixCount === undefined &&
    !messages.some((m) => isCompactionSummaryMessage(m));
  return canGiveUpOpening ? plan(0) : cut;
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
  /** Leading messages preserved untouched before the summary (default 3, see `resolveProtectedPrefixCount`). */
  protectedPrefixCount?: number;
  /** Optional separate model ID for the summary call (defaults to `model`). */
  summaryModel?: string;
  /** Optional reasoning effort for the summary call (defaults to `'low'`). */
  summaryEffort?: ModelEffort;
  /** Maximum output tokens for the summary call (defaults to `DEFAULT_SUMMARY_MAX_TOKENS`). */
  summaryMaxTokens?: number;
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
  /**
   * Summary calls tried before giving up (default 1); each retry reads shorter input (`SUMMARY_INPUT_STEPS`). 0 makes
   * no call: with `fallbackSummary` the summary is written without the model, otherwise the compaction throws.
   */
  summaryAttempts?: number;
  /** When every attempt fails, write the summary without the model instead of throwing (default false). */
  fallbackSummary?: boolean;
  /**
   * When true, an outage (see `isOutageFailure`) stops the compaction at once with that error, without another
   * attempt or a summary written without the model, so the messages stay as they are, as with a rate limit.
   * `compactIfNeeded` sets it by default: routine compaction can wait for a later call, and losing detail to a
   * summary written without the model is only worth it when the request no longer fits.
   */
  keepOnOutage?: boolean;
  /** The conversation's session id, named in the summary so lost detail can be found with `session_search`. */
  sessionId?: string;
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
  /** Summary calls made (0 when nothing was summarised). */
  summaryAttempts: number;
  /** Model ID that produced (or last attempted) the summary when a model call was made. */
  summaryModel?: string;
  /** True when the summary was written without the model after every attempt failed. */
  fallbackUsed: boolean;
  /** Why the last failed summary attempt failed, when one did. */
  summaryError?: string;
  /** Tool outputs cut to make the request fit (see `trim.ts`). */
  trimmedToolOutputs: number;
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
  /**
   * Bare summary body (without handoff prefix), present when a summary was made. A compaction that only cut
   * oversized tool output is `compacted` without one.
   */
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
      summaryAttempts: 0,
      fallbackUsed: false,
      trimmedToolOutputs: 0,
    },
  };
}

function addUsage(a: ModelUsage | undefined, b: ModelUsage | undefined): ModelUsage | undefined {
  if (!b) return a;
  if (!a) return b;
  const cost =
    typeof a.costUsd === 'number' || typeof b.costUsd === 'number'
      ? (a.costUsd ?? 0) + (b.costUsd ?? 0)
      : undefined;
  const reasoning =
    a.reasoningTokens !== undefined || b.reasoningTokens !== undefined
      ? (a.reasoningTokens ?? 0) + (b.reasoningTokens ?? 0)
      : undefined;
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    uncachedInputTokens: a.uncachedInputTokens + b.uncachedInputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    cacheReadTokens: a.cacheReadTokens + b.cacheReadTokens,
    cacheWriteTokens: a.cacheWriteTokens + b.cacheWriteTokens,
    ...(reasoning !== undefined ? { reasoningTokens: reasoning } : {}),
    ...(cost !== undefined ? { costUsd: cost } : {}),
  };
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

interface SummaryRequestInput {
  model: string;
  inputStep: number;
  messages: readonly ModelMessage[];
  previousSummary?: string;
  isSplitTurn: boolean;
}

/** One summary call; throws `CompactionError` when the answer can't be used as a summary. */
async function requestSummary(
  params: CompactionParams,
  input: SummaryRequestInput,
): Promise<{ text: string; usage: ModelUsage }> {
  const step = SUMMARY_INPUT_STEPS[Math.min(input.inputStep, SUMMARY_INPUT_STEPS.length - 1)] as {
    toolResultChars: number;
    totalChars: number;
  };
  const conversationText = serializeMessagesForSummary(input.messages, {
    maxToolResultChars: step.toolResultChars,
    maxTotalChars: step.totalChars,
  });
  const prompt = buildSummaryPrompt({
    conversationText,
    ...(input.previousSummary ? { previousSummary: input.previousSummary } : {}),
    isSplitTurn: input.isSplitTurn,
    ...(params.focusTopic ? { focusTopic: params.focusTopic } : {}),
    ...(params.todayIsoDate ? { todayIsoDate: params.todayIsoDate } : {}),
    previousSummaryMaxChars: Math.floor(step.totalChars * 0.4),
  });

  const maxTokens =
    typeof params.summaryMaxTokens === 'number' &&
    Number.isFinite(params.summaryMaxTokens) &&
    params.summaryMaxTokens > 0
      ? Math.floor(params.summaryMaxTokens)
      : DEFAULT_SUMMARY_MAX_TOKENS;

  const summaryRequest: ModelRequest = {
    model: input.model,
    system: prompt.system,
    messages: [{ role: 'user', content: prompt.user }],
    tools: [],
    effort: params.summaryEffort ?? 'low',
    maxTokens,
    cache: { oneShot: true },
    ...(params.timeoutMs !== undefined ? { timeoutMs: params.timeoutMs } : {}),
    ...(params.signal ? { signal: params.signal } : {}),
  };

  const completion = await collectCompletion(params.transport.stream(summaryRequest));

  if (completion.stopReason === 'max_tokens') {
    throw new CompactionError(
      'truncated',
      'Compaction summary hit the output token limit and is incomplete.',
      completion.usage,
    );
  }
  if (completion.stopReason === 'refusal' || completion.refusal) {
    throw new CompactionError(
      'refusal',
      `Compaction summary was refused: ${completion.refusal || 'model declined to summarize.'}`,
      completion.usage,
    );
  }
  if (completion.toolCalls.length > 0) {
    throw new CompactionError(
      'tool_call',
      'Compaction summarizer attempted to call a tool.',
      completion.usage,
    );
  }

  const cleaned = redactSummarySecrets(stripThinkBlocks(completion.text)).trim();
  if (!cleaned) {
    throw new CompactionError('empty', 'Compaction summarizer returned an empty summary.', completion.usage);
  }
  return { text: cleaned, usage: completion.usage };
}

/**
 * Unconditionally compacts `messages` (regardless of threshold) when a valid tool-safe cut exists.
 * Makes up to `summaryAttempts` model calls via `transport` with `cache: { oneShot: true }` and empty
 * `tools`, leaving `system`, `tools`, `cache`, the opening messages and the kept recent messages
 * untouched. When every attempt fails (or none was allowed) it throws, or with `fallbackSummary` writes
 * the summary without the model; a stop, sign-in, billing or setup failure always throws.
 */
export async function compactHistory(params: CompactionParams): Promise<CompactionOutcome> {
  const clock = params.now ?? (() => performance.now());
  const startedAt = clock();
  const check = shouldCompact(params);

  const keepRecentTokens = resolveKeepRecentTokens({
    thresholdTokens: check.thresholdTokens,
    ...(params.keepRecentTokens !== undefined ? { keepRecentTokens: params.keepRecentTokens } : {}),
  });

  const cut = planCompactionCut(params.messages, {
    keepRecentTokens,
    ...(params.protectedPrefixCount !== undefined
      ? { protectedPrefixCount: params.protectedPrefixCount }
      : {}),
    thresholdTokens: check.thresholdTokens,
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
    const previous = extractPreviousSummary(cut.olderMessages[lastSummaryIdx] as ModelMessage);
    previousSummary = previous ? stripTaskListNote(previous) || undefined : undefined;
  }

  const fileOps = extractFileOperations(messagesToSummarize, previousSummary);
  const extras = redactSummarySecrets(
    buildSummaryExtras({
      summarized: messagesToSummarize,
      kept: cut.keptMessages,
      ...(previousSummary ? { previousSummary } : {}),
      contextWindow: check.contextWindow,
      ...(params.sessionId ? { sessionId: params.sessionId } : {}),
      sessionSearchAvailable: hasSessionSearch(params.tools),
    }),
  );
  // The sections rebuilt here are left out of what the summariser reads, so it doesn't spend its answer copying them.
  const previousForPrompt = previousSummary ? stripSummaryExtras(previousSummary) || undefined : undefined;

  const requested = Math.floor(params.summaryAttempts ?? 1);
  const maxAttempts = Number.isFinite(requested) ? Math.max(0, requested) : 1;
  const preferredModel = params.summaryModel?.trim() || params.model;
  let activeModel = preferredModel;
  let inputStep = 0;
  let summaryUsage: ModelUsage | undefined;
  let modelSummary: string | null = null;
  let lastError: unknown;
  let attemptsMade = 0;
  let lastSummaryModel: string | undefined;
  for (let attempt = 0; attempt < maxAttempts && !params.signal?.aborted; attempt += 1) {
    attemptsMade += 1;
    lastSummaryModel = activeModel;
    try {
      const result = await requestSummary(params, {
        model: activeModel,
        inputStep,
        messages: messagesToSummarize,
        ...(previousForPrompt ? { previousSummary: previousForPrompt } : {}),
        isSplitTurn: cut.isSplitTurn,
      });
      summaryUsage = addUsage(summaryUsage, result.usage);
      modelSummary = result.text;
      break;
    } catch (err) {
      if (err instanceof CompactionError) summaryUsage = addUsage(summaryUsage, err.usage);
      lastError = err;
      if (params.signal?.aborted) throw err;
      if (params.keepOnOutage && isOutageFailure(err)) throw err;

      // If a separate fast summary model was rejected or rate-limited, fall back to the turn's main model.
      if (activeModel !== params.model) {
        if (!canFallbackSummaryModel(err)) throw err;
        const keepFullInput = err instanceof ModelTransportError && SUMMARY_FALLBACK_KEEP_INPUT.has(err.code);
        activeModel = params.model;
        if (!keepFullInput) inputStep += 1;
        continue;
      }

      if (!isRecoverableSummaryFailure(err)) throw err;
      inputStep += 1;
    }
  }

  let core: string;
  let fallbackUsed = false;
  if (modelSummary !== null) {
    core = stripSummaryExtras(stripFileOperationsTags(modelSummary));
  } else {
    if (params.signal?.aborted || !params.fallbackSummary) {
      if (lastError !== undefined) throw lastError;
      if (params.signal?.aborted || maxAttempts > 0) {
        throw new ModelTransportError({
          message: 'Compaction was cancelled.',
          code: 'cancelled',
          retryable: false,
        });
      }
      throw new Error('No model request was left for a summary, and writing one without the model is off.');
    }
    core = buildFallbackSummary({
      messages: messagesToSummarize,
      ...(previousSummary ? { previousSummary } : {}),
      ...(lastError !== undefined ? { reason: errorText(lastError) } : {}),
    });
    fallbackUsed = true;
  }

  // File paths come from tool arguments as given, and a link or a key passed as a path must not travel on either.
  const summaryBody = `${core}${extras}${redactSummarySecrets(formatFileOperations(fileOps))}`.trim();
  const summaryMessage = formatCompactionSummaryMessage(summaryBody);
  // The kept messages' Claude thinking was signed against the history the summary just replaced.
  const compactedMessages: ModelMessage[] = [
    ...stripClaudeThinking([...cut.protectedPrefix, summaryMessage, ...cut.keptMessages]),
  ];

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
      ...(summaryUsage ? { summaryUsage } : {}),
      isSplitTurn: cut.isSplitTurn,
      readFiles: fileOps.readFiles,
      modifiedFiles: fileOps.modifiedFiles,
      durationMs,
      summaryAttempts: attemptsMade,
      ...(lastSummaryModel ? { summaryModel: lastSummaryModel } : {}),
      fallbackUsed,
      ...(lastError !== undefined ? { summaryError: errorText(lastError) } : {}),
      trimmedToolOutputs: 0,
    },
  };
}

/**
 * Cuts oversized tool output in `outcome`'s messages, compacted or not, until the estimated request fits
 * `targetTokens`. Returns `outcome` unchanged when nothing needed cutting; otherwise a `compacted` outcome whose
 * `summary` is whatever the compaction made (none when it only cut tool output).
 */
export function fitOutcomeToolOutput(
  outcome: CompactionOutcome,
  params: {
    system?: ModelRequest['system'];
    tools?: readonly ModelToolDefinition[];
    targetTokens: number;
    includeThinking?: boolean;
  },
): CompactionOutcome {
  const fitted = fitToolOutput({
    messages: outcome.messages,
    system: params.system,
    tools: params.tools,
    targetTokens: params.targetTokens,
    ...(params.includeThinking !== undefined ? { includeThinking: params.includeThinking } : {}),
  });
  if (fitted.trimmed === 0) return outcome;
  // A cut tool output changes the history every later thinking block was signed against.
  const messages = [...stripClaudeThinking(fitted.messages)];
  const estimateAfter = estimateRequestTokens({
    system: params.system,
    messages,
    tools: params.tools,
    ...(params.includeThinking !== undefined ? { includeThinking: params.includeThinking } : {}),
  });
  const { skipReason: _skipReason, ...rest } = outcome;
  return {
    ...rest,
    compacted: true,
    messages,
    stats: {
      ...outcome.stats,
      messagesAfter: messages.length,
      tokensAfter: estimateAfter.totalTokens,
      estimateAfter,
      trimmedToolOutputs: fitted.trimmed,
    },
  };
}

export interface OverflowCompactionParams extends CompactionParams {
  /** The context limit the provider named when it refused the request, in tokens (default: the model's window). */
  overflowLimitTokens?: number;
  /** Share of the limit (less the reply reserve) the result aims for (default `OVERFLOW_TARGET_RATIO`). */
  targetRatio?: number;
}

/**
 * Compacts right away after the provider refused a request as too long, whatever the usual threshold says,
 * aiming at `targetRatio` of the limit (less the reply reserve) so the retried request fits. When the summary
 * and the kept messages still don't fit, oversized tool output among them is cut.
 */
export async function compactForOverflow(params: OverflowCompactionParams): Promise<CompactionOutcome> {
  const window = resolveContextWindow(params.model, params.contextWindow);
  const named = params.overflowLimitTokens;
  const limit =
    typeof named === 'number' && Number.isFinite(named) && named > 0
      ? Math.min(window, Math.floor(named))
      : window;
  const reserve =
    params.reserveTokens !== undefined
      ? Math.max(0, Math.floor(params.reserveTokens))
      : Math.max(DEFAULT_RESERVE_TOKENS, Math.max(0, Math.floor(params.maxTokens ?? 0)));
  const ratio =
    typeof params.targetRatio === 'number' && params.targetRatio > 0 && params.targetRatio <= 1
      ? params.targetRatio
      : OVERFLOW_TARGET_RATIO;
  const targetTokens = Math.max(1, Math.floor(Math.max(1, limit - reserve) * ratio));
  const recentShare = Math.max(256, Math.floor(targetTokens * 0.25));
  const keepRecentTokens = Math.min(params.keepRecentTokens ?? DEFAULT_KEEP_RECENT_TOKENS, recentShare);

  const outcome = await compactHistory({ ...params, contextWindow: limit, keepRecentTokens });
  return fitOutcomeToolOutput(outcome, {
    system: params.system,
    tools: params.tools,
    targetTokens,
    ...(params.includeThinking !== undefined ? { includeThinking: params.includeThinking } : {}),
  });
}

/**
 * In-turn compaction entrypoint called before each model request.
 * Returns immediately with zero model calls when disabled or below the model's context threshold;
 * otherwise compacts older history with one model call and returns structured before/after stats.
 * An outage during the summary throws and keeps the messages (`keepOnOutage`, on by default here).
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

  return compactHistory({ ...params, keepOnOutage: params.keepOnOutage ?? true });
}
