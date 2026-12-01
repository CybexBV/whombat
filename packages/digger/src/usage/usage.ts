/**
 * Turn usage accounting for Digger matching `TurnUsage` (`packages/agent-runtime/src/contract.ts`).
 *
 * Every model call inside a turn resends the system prompt, tools, and history, so:
 * - `inputTokens` is the sum of total input tokens (uncached + cache read + cache write) across all calls;
 * - `cacheReadTokens` and `cacheWriteTokens` track how much of `inputTokens` hit or populated the prompt cache;
 * - `largestCallInputTokens` is the maximum single call's total input (how full the context window got).
 */

export interface DiggerTurnUsage {
  /** All input tokens of the turn's calls: uncached, written to the cache and read from it. */
  inputTokens: number;
  outputTokens: number;
  /** Of `inputTokens`, read from the prompt cache. Absent when the provider didn't report cache reads. */
  cacheReadTokens?: number;
  /** Of `inputTokens`, written to the prompt cache. Absent when the provider didn't report cache writes. */
  cacheWriteTokens?: number;
  /** Largest single call's total input tokens (for context fullness, rotation, and compaction decisions). */
  largestCallInputTokens?: number;
  /** Optional provider-reported USD cost summed across calls. */
  costUsd?: number;
}

export interface ModelCallUsage {
  /** Total input tokens for this single model call (uncached + cache read + cache write). */
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  costUsd?: number | null;
}

/** Raw usage payload as returned by Anthropic's Messages API, Claude Code stream JSON, or camelCase adapters. */
export interface AnthropicRawUsage {
  input_tokens?: number | null;
  output_tokens?: number | null;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
  total_cost_usd?: number | null;
  cost_usd?: number | null;
  inputTokens?: number | null;
  outputTokens?: number | null;
  cacheReadTokens?: number | null;
  cacheWriteTokens?: number | null;
  costUsd?: number | null;
  /**
   * Anthropic's `input_tokens` counts only uncached tokens, so by default (`false`) total input is
   * `input_tokens + cache_read_input_tokens + cache_creation_input_tokens`. Set `true` for providers
   * whose `inputTokens` already includes cached tokens.
   */
  inputTokensIncludesCache?: boolean;
}

function nonNegativeInt(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return Math.max(0, Math.trunc(value));
}

function nonNegativeFloat(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return undefined;
  return value;
}

function roundUsd(value: number): number {
  return Math.round(value * 1e10) / 1e10;
}

/** Zero-initialized turn usage when a turn ends before completing any model call. */
export function emptyTurnUsage(): DiggerTurnUsage {
  return {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
  };
}

/**
 * Normalizes a single model call's raw usage (Anthropic/DirectSDK snake_case or camelCase) into `ModelCallUsage`,
 * ensuring `inputTokens` includes uncached + cache read + cache write tokens and preserving explicit zeros.
 */
export function normalizeAnthropicUsage(raw: AnthropicRawUsage): ModelCallUsage {
  const rawInput = nonNegativeInt(raw.input_tokens ?? raw.inputTokens) ?? 0;
  const outputTokens = nonNegativeInt(raw.output_tokens ?? raw.outputTokens) ?? 0;
  const cacheReadTokens = nonNegativeInt(raw.cache_read_input_tokens ?? raw.cacheReadTokens);
  const cacheWriteTokens = nonNegativeInt(raw.cache_creation_input_tokens ?? raw.cacheWriteTokens);
  const costUsd = nonNegativeFloat(raw.total_cost_usd ?? raw.cost_usd ?? raw.costUsd);

  const cacheTotal = (cacheReadTokens ?? 0) + (cacheWriteTokens ?? 0);
  const inputTokens = raw.inputTokensIncludesCache ? Math.max(rawInput, cacheTotal) : rawInput + cacheTotal;

  return {
    inputTokens,
    outputTokens,
    ...(cacheReadTokens !== undefined ? { cacheReadTokens } : {}),
    ...(cacheWriteTokens !== undefined ? { cacheWriteTokens } : {}),
    ...(costUsd !== undefined ? { costUsd } : {}),
  };
}

/**
 * Folds a turn's sequence of single-call usages into a `DiggerTurnUsage` summary.
 * Returns `null` when `calls` is empty.
 */
export function foldTurnUsage(calls: readonly ModelCallUsage[]): DiggerTurnUsage | null {
  if (calls.length === 0) return null;

  let inputTokens = 0;
  let outputTokens = 0;
  let cacheReadTokens: number | undefined;
  let cacheWriteTokens: number | undefined;
  let largestCallInputTokens = 0;
  let costUsd: number | undefined;

  for (const call of calls) {
    const inp = nonNegativeInt(call.inputTokens) ?? 0;
    const out = nonNegativeInt(call.outputTokens) ?? 0;
    inputTokens += inp;
    outputTokens += out;
    if (inp > largestCallInputTokens) largestCallInputTokens = inp;

    const read = nonNegativeInt(call.cacheReadTokens);
    if (read !== undefined) cacheReadTokens = (cacheReadTokens ?? 0) + read;

    const write = nonNegativeInt(call.cacheWriteTokens);
    if (write !== undefined) cacheWriteTokens = (cacheWriteTokens ?? 0) + write;

    const cost = nonNegativeFloat(call.costUsd);
    if (cost !== undefined) costUsd = (costUsd ?? 0) + cost;
  }

  return {
    inputTokens,
    outputTokens,
    ...(cacheReadTokens !== undefined ? { cacheReadTokens } : {}),
    ...(cacheWriteTokens !== undefined ? { cacheWriteTokens } : {}),
    largestCallInputTokens,
    ...(costUsd !== undefined ? { costUsd: roundUsd(costUsd) } : {}),
  };
}

/** Combines two turn usage totals (summing counts and taking the max `largestCallInputTokens`). */
export function addTurnUsage(
  a: DiggerTurnUsage | null | undefined,
  b: DiggerTurnUsage | null | undefined,
): DiggerTurnUsage | null {
  if (!a && !b) return null;
  if (!a && b) return { ...b };
  if (!b && a) return { ...a };
  if (!a || !b) return null;

  const cacheReadTokens =
    a.cacheReadTokens !== undefined || b.cacheReadTokens !== undefined
      ? (a.cacheReadTokens ?? 0) + (b.cacheReadTokens ?? 0)
      : undefined;
  const cacheWriteTokens =
    a.cacheWriteTokens !== undefined || b.cacheWriteTokens !== undefined
      ? (a.cacheWriteTokens ?? 0) + (b.cacheWriteTokens ?? 0)
      : undefined;
  const largest =
    a.largestCallInputTokens !== undefined || b.largestCallInputTokens !== undefined
      ? Math.max(a.largestCallInputTokens ?? 0, b.largestCallInputTokens ?? 0)
      : undefined;
  const costUsd =
    a.costUsd !== undefined || b.costUsd !== undefined
      ? roundUsd((a.costUsd ?? 0) + (b.costUsd ?? 0))
      : undefined;

  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    ...(cacheReadTokens !== undefined ? { cacheReadTokens } : {}),
    ...(cacheWriteTokens !== undefined ? { cacheWriteTokens } : {}),
    ...(largest !== undefined ? { largestCallInputTokens: largest } : {}),
    ...(costUsd !== undefined ? { costUsd } : {}),
  };
}

/** Fraction of total input tokens read from the prompt cache (`[0, 1]`), or `null` when unavailable. */
export function cacheHitRate(usage: Pick<DiggerTurnUsage, 'inputTokens' | 'cacheReadTokens'>): number | null {
  if (usage.cacheReadTokens === undefined || usage.inputTokens <= 0) return null;
  return Math.min(1, Math.max(0, usage.cacheReadTokens / usage.inputTokens));
}

/** Per-turn accumulator recording each model call and producing the turn's `DiggerTurnUsage`. */
export class TurnUsageAccumulator {
  readonly #calls: ModelCallUsage[] = [];
  readonly #subRuns: DiggerTurnUsage[] = [];

  recordCall(call: ModelCallUsage): ModelCallUsage {
    const normalized: ModelCallUsage = {
      inputTokens: nonNegativeInt(call.inputTokens) ?? 0,
      outputTokens: nonNegativeInt(call.outputTokens) ?? 0,
      ...(nonNegativeInt(call.cacheReadTokens) !== undefined
        ? { cacheReadTokens: nonNegativeInt(call.cacheReadTokens) }
        : {}),
      ...(nonNegativeInt(call.cacheWriteTokens) !== undefined
        ? { cacheWriteTokens: nonNegativeInt(call.cacheWriteTokens) }
        : {}),
      ...(nonNegativeFloat(call.costUsd) !== undefined ? { costUsd: nonNegativeFloat(call.costUsd) } : {}),
    };
    this.#calls.push(normalized);
    return normalized;
  }

  recordAnthropicRaw(raw: AnthropicRawUsage): ModelCallUsage {
    const call = normalizeAnthropicUsage(raw);
    this.#calls.push(call);
    return call;
  }

  get callCount(): number {
    return this.#calls.length;
  }

  get calls(): readonly ModelCallUsage[] {
    return this.#calls;
  }

  /**
   * Adds a nested run's total (a delegated child's turn). It isn't one of this turn's calls, so its input doesn't
   * count as one large call.
   */
  recordSubRun(usage: DiggerTurnUsage): void {
    this.#subRuns.push({ ...usage });
  }

  get hasSubRuns(): boolean {
    return this.#subRuns.length > 0;
  }

  snapshot(): DiggerTurnUsage | null {
    let total = foldTurnUsage(this.#calls);
    // A nested run's tokens are paid for, but its context isn't this chat's: the largest call stays this turn's own,
    // which is what the chat's context and cache figures are judged on.
    for (const { largestCallInputTokens: _nested, ...sub } of this.#subRuns) total = addTurnUsage(total, sub);
    return total;
  }

  /** Returns the folded turn usage, or zeroed counts when no model call completed. */
  snapshotOrZero(): DiggerTurnUsage {
    return this.snapshot() ?? emptyTurnUsage();
  }

  reset(): void {
    this.#calls.length = 0;
    this.#subRuns.length = 0;
  }
}
