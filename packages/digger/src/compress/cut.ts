/**
 * Pi-style compaction cut-point selection on `ModelMessage[]`.
 *
 * Walks backwards from the newest message accumulating estimated tokens until `keepRecentTokens`
 * is reached, then picks a valid cut point that NEVER splits a tool call from its tool result.
 * Supports an optional immutable prefix (`protectedPrefixMessages`) and iterative compaction over
 * an earlier compaction summary.
 */
import type { ModelMessage } from '../model/types.js';
import { estimateMessageTokens } from './tokens.js';

/** Default recent token budget kept verbatim (matching Pi's default). */
export const DEFAULT_KEEP_RECENT_TOKENS = 20_000;

/** Extracts all tool call IDs emitted by an assistant message (`toolCalls` and `tool_use` blocks). */
export function extractToolUseIds(message: ModelMessage): string[] {
  if (message.role !== 'assistant') return [];
  const ids = new Set<string>();
  for (const call of message.toolCalls ?? []) {
    if (call.id) ids.add(call.id);
  }
  if (Array.isArray(message.content)) {
    for (const block of message.content) {
      if (block.type === 'tool_use' && block.id) ids.add(block.id);
    }
  }
  return [...ids];
}

/** Extracts all tool call IDs answered by a tool result message (or a user message carrying `tool_result` blocks). */
export function extractToolResultIds(message: ModelMessage): string[] {
  if (message.role === 'tool') {
    return message.toolCallId ? [message.toolCallId] : [];
  }
  if (message.role === 'user' && Array.isArray(message.content)) {
    const ids = new Set<string>();
    for (const block of message.content) {
      if (block.type === 'tool_result' && block.toolUseId) ids.add(block.toolUseId);
    }
    return [...ids];
  }
  return [];
}

/** True when a message carries one or more tool results (either `role: 'tool'` or `tool_result` blocks). */
export function hasToolResultBlocks(message: ModelMessage): boolean {
  if (message.role === 'tool') return true;
  if (message.role === 'user' && Array.isArray(message.content)) {
    return message.content.some((block) => block.type === 'tool_result');
  }
  return false;
}

/** True when a message starts a user turn (a regular `user` message without `tool_result` blocks). */
export function isTurnStartMessage(message: ModelMessage): boolean {
  return message.role === 'user' && !hasToolResultBlocks(message);
}

/**
 * Finds every index in `[startIndex, endIndex)` where history can safely be split into
 * `older = messages[startIndex..cut-1]` and `kept = messages[cut..end-1]` without ever
 * separating a tool call from its tool result.
 *
 * Valid cut points are:
 * - regular `user` messages (without `tool_result` blocks), or
 * - `assistant` messages,
 * PROVIDED no `tool_use` ID appearing in `messages[0..i-1]` has a matching `tool_result`
 * appearing in `messages[i..n-1]`.
 */
export function findValidCutPoints(
  messages: readonly ModelMessage[],
  startIndex = 0,
  endIndex = messages.length,
): number[] {
  const n = messages.length;
  const clampedStart = Math.max(0, Math.min(startIndex, n));
  const clampedEnd = Math.max(clampedStart, Math.min(endIndex, n));
  if (clampedStart >= clampedEnd) return [];

  // Where each toolCallId is answered, in order. A call's result is the first one after it: some model servers number
  // calls per reply, so an id can come back later, and pairing a call with the id's last result would forbid every
  // cut between the two uses.
  const resultIndexes = new Map<string, number[]>();
  for (let i = 0; i < n; i += 1) {
    for (const id of extractToolResultIds(messages[i] as ModelMessage)) {
      const at = resultIndexes.get(id);
      if (at) at.push(i);
      else resultIndexes.set(id, [i]);
    }
  }
  const resultAfter = (id: string, callIndex: number): number | undefined =>
    resultIndexes.get(id)?.find((at) => at > callIndex);

  // Track the furthest result index required by any tool_use seen strictly before `i`.
  let requiredThrough = -1;
  for (let i = 0; i < clampedStart; i += 1) {
    for (const id of extractToolUseIds(messages[i] as ModelMessage)) {
      const resIdx = resultAfter(id, i);
      if (resIdx !== undefined && resIdx > requiredThrough) {
        requiredThrough = resIdx;
      }
    }
  }

  const cutPoints: number[] = [];
  for (let i = clampedStart; i < clampedEnd; i += 1) {
    const message = messages[i] as ModelMessage;
    const isRoleCuttable =
      (message.role === 'user' && !hasToolResultBlocks(message)) || message.role === 'assistant';
    if (isRoleCuttable && requiredThrough < i) {
      cutPoints.push(i);
    }
    for (const id of extractToolUseIds(message)) {
      const resIdx = resultAfter(id, i);
      if (resIdx !== undefined && resIdx > requiredThrough) {
        requiredThrough = resIdx;
      }
    }
  }

  return cutPoints;
}

/**
 * Aligns a requested protected head prefix length forward so it never splits a tool call
 * from its tool result.
 */
export function alignPrefixEnd(messages: readonly ModelMessage[], requestedCount: number): number {
  const n = messages.length;
  const count = Math.max(0, Math.min(Math.floor(requestedCount), n));
  if (count === 0) return 0;
  const valid = findValidCutPoints(messages, count, n);
  return valid[0] ?? n;
}

export interface FindCutPointOptions {
  /** Recent token budget to preserve verbatim from the end of history (default 20,000). */
  keepRecentTokens?: number;
  /** Optional number of leading messages to keep untouched before the summary (default 0). */
  protectedPrefixCount?: number;
  /** Optional predicate identifying an existing compaction summary message. */
  isSummaryMessage?: (message: ModelMessage) => boolean;
}

export interface CutPlan {
  /** Number of leading messages kept verbatim before the summary (0 unless `protectedPrefixCount` > 0). */
  prefixEnd: number;
  /** Index of the first recent message kept verbatim after the summary. */
  cutIndex: number;
  /** All valid tool-safe cut points considered in `[prefixEnd, messages.length)`. */
  validCutPoints: number[];
  /** Leading protected messages (verbatim). */
  protectedPrefix: ModelMessage[];
  /** Messages to summarize (`messages.slice(prefixEnd, cutIndex)`). */
  olderMessages: ModelMessage[];
  /** Recent messages kept verbatim (`messages.slice(cutIndex)`). */
  keptMessages: ModelMessage[];
  /** True when the cut lands on an `assistant` message inside a user turn rather than a user turn start. */
  isSplitTurn: boolean;
  /** Index of the `user` message that started the split turn, or -1 if not splitting a turn. */
  turnStartIndex: number;
  /** True when `olderMessages` contains at least one non-summary message worth summarizing. */
  hasCompactableMessages: boolean;
}

/**
 * Plans a Pi-style compaction cut on `messages`:
 * - walks backwards from the end accumulating estimated tokens until `keepRecentTokens` is reached;
 * - selects the closest valid cut point at or after the budget crossing (or the last valid cut
 *   point if trailing tool results alone exceed `keepRecentTokens`);
 * - guarantees no tool call is ever separated from its matching tool result.
 */
export function findCutPoint(messages: readonly ModelMessage[], options: FindCutPointOptions = {}): CutPlan {
  const n = messages.length;
  const keepRecentTokens = Math.max(0, options.keepRecentTokens ?? DEFAULT_KEEP_RECENT_TOKENS);
  const prefixEnd = alignPrefixEnd(messages, options.protectedPrefixCount ?? 0);
  const validCutPoints = findValidCutPoints(messages, prefixEnd, n);

  if (validCutPoints.length === 0) {
    return {
      prefixEnd,
      cutIndex: prefixEnd,
      validCutPoints: [],
      protectedPrefix: messages.slice(0, prefixEnd),
      olderMessages: [],
      keptMessages: messages.slice(prefixEnd),
      isSplitTurn: false,
      turnStartIndex: -1,
      hasCompactableMessages: false,
    };
  }

  let accumulatedTokens = 0;
  let cutIndex = validCutPoints[0] as number;

  for (let i = n - 1; i >= prefixEnd; i -= 1) {
    const tokens = estimateMessageTokens(messages[i] as ModelMessage);
    if (tokens === 0) continue;
    accumulatedTokens += tokens;
    if (accumulatedTokens >= keepRecentTokens) {
      cutIndex =
        validCutPoints.find((candidate) => candidate >= i) ??
        (validCutPoints[validCutPoints.length - 1] as number);
      break;
    }
  }

  const cutMessage = messages[cutIndex] as ModelMessage;
  const startsTurn = isTurnStartMessage(cutMessage);
  let turnStartIndex = -1;
  if (!startsTurn) {
    for (let i = cutIndex - 1; i >= prefixEnd; i -= 1) {
      if (isTurnStartMessage(messages[i] as ModelMessage)) {
        turnStartIndex = i;
        break;
      }
    }
  }

  const protectedPrefix = messages.slice(0, prefixEnd);
  const olderMessages = messages.slice(prefixEnd, cutIndex);
  const keptMessages = messages.slice(cutIndex);
  const isSummary = options.isSummaryMessage;
  let hasCompactableMessages = olderMessages.length > 0;
  if (isSummary && olderMessages.length > 0) {
    let lastSummaryIdx = -1;
    for (let i = olderMessages.length - 1; i >= 0; i -= 1) {
      if (isSummary(olderMessages[i] as ModelMessage)) {
        lastSummaryIdx = i;
        break;
      }
    }
    hasCompactableMessages = lastSummaryIdx < olderMessages.length - 1;
  }

  return {
    prefixEnd,
    cutIndex,
    validCutPoints,
    protectedPrefix,
    olderMessages,
    keptMessages,
    isSplitTurn: !startsTurn && turnStartIndex !== -1,
    turnStartIndex,
    hasCompactableMessages,
  };
}
