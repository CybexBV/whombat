/**
 * Cumulative token and cost accounting across all model calls of a Digger turn.
 */
import type { ModelUsage } from '../model/types.js';
import type { LoopTurnUsage } from './types.js';

export interface UsageAccumulator {
  calls: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  largestCallInputTokens: number;
  hasCost: boolean;
  costUsd: number;
}

export function createUsageAccumulator(): UsageAccumulator {
  return {
    calls: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    largestCallInputTokens: 0,
    hasCost: false,
    costUsd: 0,
  };
}

/** Adds one completed model call's usage into the running turn total. */
export function addModelUsage(acc: UsageAccumulator, usage: ModelUsage): void {
  acc.calls += 1;
  acc.inputTokens += usage.inputTokens;
  acc.outputTokens += usage.outputTokens;
  acc.cacheReadTokens += usage.cacheReadTokens;
  acc.cacheWriteTokens += usage.cacheWriteTokens;
  if (usage.inputTokens > acc.largestCallInputTokens) {
    acc.largestCallInputTokens = usage.inputTokens;
  }
  if (typeof usage.costUsd === 'number' && Number.isFinite(usage.costUsd) && usage.costUsd >= 0) {
    acc.hasCost = true;
    acc.costUsd += usage.costUsd;
  }
}

/** Folds cumulative usage from a nested sub-run (such as a delegated child) into the parent turn total. */
export function addTurnUsage(acc: UsageAccumulator, usage: LoopTurnUsage): void {
  const hasUsage =
    usage.inputTokens > 0 ||
    usage.outputTokens > 0 ||
    (usage.cacheReadTokens ?? 0) > 0 ||
    (usage.cacheWriteTokens ?? 0) > 0 ||
    usage.largestCallInputTokens !== undefined;
  if (hasUsage) {
    acc.calls += 1;
  }
  acc.inputTokens += usage.inputTokens;
  acc.outputTokens += usage.outputTokens;
  acc.cacheReadTokens += usage.cacheReadTokens ?? 0;
  acc.cacheWriteTokens += usage.cacheWriteTokens ?? 0;
  if (
    typeof usage.largestCallInputTokens === 'number' &&
    usage.largestCallInputTokens > acc.largestCallInputTokens
  ) {
    acc.largestCallInputTokens = usage.largestCallInputTokens;
  }
  if (typeof usage.costUsd === 'number' && Number.isFinite(usage.costUsd) && usage.costUsd >= 0) {
    acc.hasCost = true;
    acc.costUsd += usage.costUsd;
  }
}

/** Returns an immutable `LoopTurnUsage` snapshot suitable for `final` TurnEvents and loop results. */
export function snapshotUsage(acc: UsageAccumulator): LoopTurnUsage {
  return {
    inputTokens: acc.inputTokens,
    outputTokens: acc.outputTokens,
    cacheReadTokens: acc.cacheReadTokens,
    cacheWriteTokens: acc.cacheWriteTokens,
    ...(acc.calls > 0 ? { largestCallInputTokens: acc.largestCallInputTokens } : {}),
    ...(acc.hasCost ? { costUsd: Math.round(acc.costUsd * 1e10) / 1e10 } : {}),
  };
}
