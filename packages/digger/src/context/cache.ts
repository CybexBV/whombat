/**
 * Pure Anthropic prompt-cache breakpoint planner for Digger.
 *
 * Places up to 4 `cache_control` breakpoints following Hermes's strategy and Goose's late-block design:
 * - Standard layout: BP1 on `stablePrefix`, BP2 on `sessionSuffix`, remaining 2 BPs on the last 2 cacheable
 *   messages (or 1 system BP + last 3 messages when there is no prefix/suffix split).
 * - Late block (`<turn-context>`): attached by default to the current turn's human user message (last non-tool-result
 *   user message) so `system` stays byte-identical across turns and across calls within a turn, and prior turns'
 *   messages stay untouched in the cached prefix. Also supports `lateBlockPlacement: 'system'` (Hermes 3-part split).
 * - Tool-cache layout (`cacheTools: true`): BP1 on `stablePrefix`, BP2 on the last tool, BP3–4 on the last 2
 *   completed transaction endpoints (never splitting an assistant `tool_use` from its `tool_result` turn).
 * - One-shot requests (no tools, no assistant/tool turns, <= 1 user turn) skip cache markers to avoid paying
 *   cache-write overhead that nothing will ever read back.
 */
import type {
  CacheControl,
  ModelCacheBreakpoint,
  ModelCacheBreakpoints,
  ModelContentBlock,
  ModelMessage,
  ModelTextBlock,
  ModelToolDefinition,
} from '../model/types.js';
import type { BuiltSystemPrompt } from './prompt.ts';

export const MAX_CACHE_BREAKPOINTS = 4;

export type CacheTtl = '5m' | '1h';

export interface AnthropicCacheControl {
  type: 'ephemeral';
  ttl?: '1h';
}

export interface AnthropicSystemBlock {
  type: 'text';
  text: string;
  cache_control?: AnthropicCacheControl;
}

export interface AnthropicContentBlock {
  type: string;
  text?: string;
  cache_control?: AnthropicCacheControl;
  [key: string]: unknown;
}

export interface AnthropicMessage {
  role: 'user' | 'assistant';
  content: string | AnthropicContentBlock[];
}

export interface AnthropicToolDefinition {
  name: string;
  cache_control?: AnthropicCacheControl;
  [key: string]: unknown;
}

export type SystemCacheInput =
  | string
  | Pick<BuiltSystemPrompt, 'stablePrefix' | 'sessionSuffix' | 'lateBlock'>
  | readonly AnthropicSystemBlock[];

export interface AnthropicCachePlanInput {
  system?: SystemCacheInput | null;
  messages: readonly AnthropicMessage[];
  tools?: readonly AnthropicToolDefinition[] | null;
  /** Prompt-cache retention tier (`'5m'` default, or `'1h'`). */
  ttl?: CacheTtl;
  /** When true and tools exist, spend BP2 on the last tool and BP3–4 on completed transaction endpoints. */
  cacheTools?: boolean;
  /**
   * Where to place `lateBlock` (`<turn-context>`):
   * - `'user'` (default, Goose style): attach to the current turn's human user message so `system` stays byte-stable.
   * - `'system'` (Hermes 3-part style): append as the final block in `system` after `sessionSuffix`.
   */
  lateBlockPlacement?: 'user' | 'system';
  /** Skip markers on one-shot requests that no follow-up call can read back (default true). */
  skipOneShot?: boolean;
}

export interface AnthropicCachePlan {
  system: AnthropicSystemBlock[];
  messages: AnthropicMessage[];
  tools: AnthropicToolDefinition[];
  breakpointsUsed: number;
  skippedOneShot: boolean;
}

/** Builds an Anthropic `cache_control` marker object for `'5m'` or `'1h'`. */
export function buildCacheMarker(ttl: CacheTtl = '5m'): AnthropicCacheControl {
  return ttl === '1h' ? { type: 'ephemeral', ttl: '1h' } : { type: 'ephemeral' };
}

function isCacheableContentBlock(block: AnthropicContentBlock): boolean {
  if (!block || typeof block !== 'object') return false;
  if (block.type === 'thinking' || block.type === 'redacted_thinking') return false;
  if (block.type === 'text') {
    return typeof block.text === 'string' && block.text.length > 0;
  }
  return true;
}

function lastCacheableBlockIndex(content: readonly AnthropicContentBlock[]): number {
  for (let i = content.length - 1; i >= 0; i -= 1) {
    const block = content[i];
    if (block && isCacheableContentBlock(block)) return i;
  }
  return -1;
}

function messageCanCarryMarker(msg: AnthropicMessage): boolean {
  if (typeof msg.content === 'string') return msg.content.length > 0;
  return Array.isArray(msg.content) && lastCacheableBlockIndex(msg.content) !== -1;
}

function isToolResultOnlyUserMessage(msg: AnthropicMessage): boolean {
  if (msg.role !== 'user' || !Array.isArray(msg.content) || msg.content.length === 0) return false;
  return msg.content.every((block) => block.type === 'tool_result');
}

function hasToolUseBlock(msg: AnthropicMessage): boolean {
  return (
    msg.role === 'assistant' && Array.isArray(msg.content) && msg.content.some((b) => b.type === 'tool_use')
  );
}

function hasToolResultBlock(msg: AnthropicMessage): boolean {
  return (
    msg.role === 'user' && Array.isArray(msg.content) && msg.content.some((b) => b.type === 'tool_result')
  );
}

function cloneSystemBlockWithoutCache(block: AnthropicSystemBlock): AnthropicSystemBlock {
  const { cache_control: _dropped, ...rest } = block;
  return { ...rest };
}

function cloneMessageWithoutCache(msg: AnthropicMessage): AnthropicMessage {
  if (typeof msg.content === 'string') return { role: msg.role, content: msg.content };
  return {
    role: msg.role,
    content: msg.content.map((block) => {
      if (!('cache_control' in block)) return { ...block };
      const { cache_control: _dropped, ...rest } = block;
      return rest;
    }),
  };
}

function cloneToolWithoutCache(tool: AnthropicToolDefinition): AnthropicToolDefinition {
  if (!('cache_control' in tool)) return { ...tool };
  const { cache_control: _dropped, ...rest } = tool;
  return rest;
}

function messageHasAnyCacheMarker(msg: AnthropicMessage): boolean {
  if (!Array.isArray(msg.content)) return false;
  return msg.content.some((block) => 'cache_control' in block && block.cache_control !== undefined);
}

/**
 * Returns a clean copy of `system`, `messages`, and `tools` with all `cache_control` markers removed.
 * Never mutates inputs.
 */
export function stripCacheControl(input: {
  system?: readonly AnthropicSystemBlock[];
  messages?: readonly AnthropicMessage[];
  tools?: readonly AnthropicToolDefinition[];
}): {
  system: AnthropicSystemBlock[];
  messages: AnthropicMessage[];
  tools: AnthropicToolDefinition[];
} {
  return {
    system: (input.system ?? []).map(cloneSystemBlockWithoutCache),
    messages: (input.messages ?? []).map(cloneMessageWithoutCache),
    tools: (input.tools ?? []).map(cloneToolWithoutCache),
  };
}

/** Counts total `cache_control` markers across `system`, `messages`, and `tools`. */
export function countCacheBreakpoints(plan: {
  system?: readonly AnthropicSystemBlock[];
  messages?: readonly AnthropicMessage[];
  tools?: readonly AnthropicToolDefinition[];
}): number {
  let count = 0;
  for (const block of plan.system ?? []) {
    if (block.cache_control) count += 1;
  }
  for (const msg of plan.messages ?? []) {
    if (Array.isArray(msg.content)) {
      for (const block of msg.content) {
        if (block.cache_control) count += 1;
      }
    }
  }
  for (const tool of plan.tools ?? []) {
    if (tool.cache_control) count += 1;
  }
  return count;
}

/**
 * True when a request has no later call that could read its cache back: no tools, no pre-existing markers,
 * no assistant messages or tool results, and at most one user message.
 */
export function isOneShotRequest(
  messages: readonly AnthropicMessage[],
  tools?: readonly AnthropicToolDefinition[] | null,
): boolean {
  if (tools && tools.length > 0) return false;
  if (messages.some(messageHasAnyCacheMarker)) return false;
  let userCount = 0;
  for (const msg of messages) {
    if (msg.role === 'assistant') return false;
    if (hasToolResultBlock(msg)) return false;
    if (msg.role === 'user') userCount += 1;
  }
  return userCount <= 1;
}

/**
 * Non-mutating helper attaching `lateBlock` as a dedicated text part on the current turn's human user message
 * (the latest `user` message that is not purely `tool_result` blocks). Idempotent if that message already
 * contains the same `lateBlock`.
 *
 * Targeting the turn's human user message (rather than a later `tool_result` message) ensures every follow-up
 * model call within the same turn keeps an identical message prefix and hits the prompt cache.
 */
export function attachLateBlockToMessages(
  messages: readonly AnthropicMessage[],
  lateBlock: string,
): AnthropicMessage[] {
  const trimmed = lateBlock.trim();
  if (!trimmed || messages.length === 0) return messages.map((m) => ({ ...m }));

  let targetIndex = -1;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (msg && msg.role === 'user' && !isToolResultOnlyUserMessage(msg)) {
      targetIndex = i;
      break;
    }
  }
  if (targetIndex === -1) return messages.map((m) => ({ ...m }));

  return messages.map((msg, idx) => {
    if (idx !== targetIndex) return msg;
    if (typeof msg.content === 'string') {
      if (msg.content.includes(trimmed)) return msg;
      const parts: AnthropicContentBlock[] = [];
      if (msg.content.length > 0) parts.push({ type: 'text', text: msg.content });
      parts.push({ type: 'text', text: trimmed });
      return { role: msg.role, content: parts };
    }
    const alreadyAttached = msg.content.some(
      (block) => block.type === 'text' && typeof block.text === 'string' && block.text.trim() === trimmed,
    );
    if (alreadyAttached) return msg;
    return {
      role: msg.role,
      content: [...msg.content, { type: 'text', text: trimmed }],
    };
  });
}

function applyMarkerToMessage(msg: AnthropicMessage, marker: AnthropicCacheControl): AnthropicMessage {
  if (typeof msg.content === 'string') {
    if (!msg.content) return msg;
    return {
      role: msg.role,
      content: [{ type: 'text', text: msg.content, cache_control: { ...marker } }],
    };
  }
  const idx = lastCacheableBlockIndex(msg.content);
  if (idx === -1) return msg;
  const nextContent = msg.content.map((block, i) =>
    i === idx ? { ...block, cache_control: { ...marker } } : block,
  );
  return { role: msg.role, content: nextContent };
}

/**
 * Selects legal completed transaction endpoints (never placing a breakpoint on an assistant `tool_use` turn
 * without its following `tool_result` user message, matching Hermes's tool-cache layout).
 */
function completedTransactionEndpoints(messages: readonly AnthropicMessage[]): number[] {
  const endpoints: number[] = [];
  let i = 0;
  while (i < messages.length) {
    const msg = messages[i];
    if (!msg) {
      i += 1;
      continue;
    }
    if (hasToolUseBlock(msg)) {
      const next = messages[i + 1];
      if (next && hasToolResultBlock(next) && messageCanCarryMarker(next)) {
        endpoints.push(i + 1);
        i += 2;
        continue;
      }
      // Open tool call without a result yet — cannot close transaction here.
      i += 1;
      continue;
    }
    if (isToolResultOnlyUserMessage(msg)) {
      i += 1;
      continue;
    }
    const openUserTurn = msg.role === 'user' && i + 1 < messages.length;
    if (!openUserTurn && messageCanCarryMarker(msg)) {
      endpoints.push(i);
    }
    i += 1;
  }
  return endpoints;
}

interface NormalizedSystem {
  blocks: AnthropicSystemBlock[];
  hasStaticSplit: boolean;
  lateBlock: string;
}

function normalizeSystemInput(
  system: SystemCacheInput | null | undefined,
  lateBlockPlacement: 'user' | 'system',
): NormalizedSystem {
  if (!system) return { blocks: [], hasStaticSplit: false, lateBlock: '' };

  if (typeof system === 'string') {
    const trimmed = system.trim();
    return {
      blocks: trimmed ? [{ type: 'text', text: trimmed }] : [],
      hasStaticSplit: false,
      lateBlock: '',
    };
  }

  if (Array.isArray(system)) {
    const blocks = system
      .filter((b) => b && typeof b.text === 'string' && b.text.length > 0)
      .map(cloneSystemBlockWithoutCache);
    return {
      blocks,
      hasStaticSplit: blocks.length >= 2,
      lateBlock: '',
    };
  }

  const structured = system as Pick<BuiltSystemPrompt, 'stablePrefix' | 'sessionSuffix' | 'lateBlock'>;
  const stable = structured.stablePrefix?.trim() ?? '';
  const suffix = structured.sessionSuffix?.trim() ?? '';
  const late = structured.lateBlock?.trim() ?? '';
  const blocks: AnthropicSystemBlock[] = [];
  if (stable) blocks.push({ type: 'text', text: stable });
  if (suffix) blocks.push({ type: 'text', text: suffix });
  if (late && lateBlockPlacement === 'system') {
    blocks.push({ type: 'text', text: late });
  }
  return {
    blocks,
    hasStaticSplit: Boolean(stable && suffix),
    lateBlock: lateBlockPlacement === 'user' ? late : '',
  };
}

/**
 * Pure Anthropic prompt-cache breakpoint planner.
 * Never mutates inputs; always respects `MAX_CACHE_BREAKPOINTS` (4); idempotent across repeated calls.
 */
export function planAnthropicCache(input: AnthropicCachePlanInput): AnthropicCachePlan {
  const ttl = input.ttl ?? '5m';
  const lateBlockPlacement = input.lateBlockPlacement ?? 'user';
  const skipOneShot = input.skipOneShot ?? true;
  const cacheTools = input.cacheTools ?? false;

  const rawTools = (input.tools ?? []).map(cloneToolWithoutCache);
  const oneShot = skipOneShot && isOneShotRequest(input.messages, rawTools);

  const normalizedSystem = normalizeSystemInput(input.system, lateBlockPlacement);
  let messages = input.messages.map(cloneMessageWithoutCache);
  if (normalizedSystem.lateBlock) {
    messages = attachLateBlockToMessages(messages, normalizedSystem.lateBlock);
  }

  if (oneShot) {
    return {
      system: normalizedSystem.blocks,
      messages,
      tools: rawTools,
      breakpointsUsed: 0,
      skippedOneShot: true,
    };
  }

  const marker = buildCacheMarker(ttl);
  const systemBlocks = normalizedSystem.blocks.map((b) => ({ ...b }));
  const tools = rawTools.map((t) => ({ ...t }));
  let used = 0;

  if (cacheTools && tools.length > 0) {
    // Tool-cache layout: BP1 on static prefix (if present), BP2 on last tool, BP3–4 on completed endpoints.
    if (systemBlocks.length > 0 && systemBlocks[0]) {
      systemBlocks[0] = { ...systemBlocks[0], cache_control: { ...marker } };
      used += 1;
    }
    const lastToolIdx = tools.length - 1;
    const lastTool = tools[lastToolIdx];
    if (lastTool && used < MAX_CACHE_BREAKPOINTS) {
      tools[lastToolIdx] = { ...lastTool, cache_control: { ...marker } };
      used += 1;
    }
    const remaining = Math.min(2, MAX_CACHE_BREAKPOINTS - used);
    if (remaining > 0) {
      const endpoints = completedTransactionEndpoints(messages).slice(-remaining);
      for (const idx of endpoints) {
        const msg = messages[idx];
        if (msg) {
          messages[idx] = applyMarkerToMessage(msg, marker);
          used += 1;
        }
      }
    }
    return { system: systemBlocks, messages, tools, breakpointsUsed: used, skippedOneShot: false };
  }

  // Standard Hermes layout: up to 2 system breakpoints + last 2 cacheable messages
  // (or 3 system breakpoints on a 3-part system split when fewer than 2 messages exist;
  // or 1 system breakpoint + last 3 cacheable messages when there is no prefix/suffix split).
  const cacheableMsgIndexes: number[] = [];
  for (let i = 0; i < messages.length; i += 1) {
    const msg = messages[i];
    if (msg && messageCanCarryMarker(msg)) cacheableMsgIndexes.push(i);
  }

  if (systemBlocks.length === 1 && systemBlocks[0]) {
    systemBlocks[0] = { ...systemBlocks[0], cache_control: { ...marker } };
    used += 1;
  } else if (systemBlocks.length === 2 && systemBlocks[0] && systemBlocks[1]) {
    systemBlocks[0] = { ...systemBlocks[0], cache_control: { ...marker } };
    systemBlocks[1] = { ...systemBlocks[1], cache_control: { ...marker } };
    used += 2;
  } else if (systemBlocks.length >= 3 && systemBlocks[0] && systemBlocks[1]) {
    // 3-part system split (`[stablePrefix, sessionSuffix, lateBlock]`):
    // Always mark static prefix (0) and session suffix (1) so cross-turn cache hits survive changing lateBlock.
    // On the first call of a turn (< 2 messages), spend the spare BP on the lateBlock too so intra-turn calls
    // hit it immediately; once >= 2 messages exist, message breakpoints cover the whole prefix.
    systemBlocks[0] = { ...systemBlocks[0], cache_control: { ...marker } };
    systemBlocks[1] = { ...systemBlocks[1], cache_control: { ...marker } };
    used += 2;
    if (cacheableMsgIndexes.length < 2 && used < MAX_CACHE_BREAKPOINTS) {
      const lastSysIdx = systemBlocks.length - 1;
      const lastSys = systemBlocks[lastSysIdx];
      if (lastSys) {
        systemBlocks[lastSysIdx] = { ...lastSys, cache_control: { ...marker } };
        used += 1;
      }
    }
  }

  const msgBudget = Math.max(0, MAX_CACHE_BREAKPOINTS - used);
  if (msgBudget > 0 && cacheableMsgIndexes.length > 0) {
    for (const idx of cacheableMsgIndexes.slice(-msgBudget)) {
      const msg = messages[idx];
      if (msg) {
        messages[idx] = applyMarkerToMessage(msg, marker);
        used += 1;
      }
    }
  }

  return {
    system: systemBlocks,
    messages,
    tools,
    breakpointsUsed: used,
    skippedOneShot: false,
  };
}

/* Unified ModelRequest cache planning ----------------------------------------------------------- */

export interface ModelRequestCacheInput {
  system?: string | readonly ModelTextBlock[];
  tools?: readonly ModelToolDefinition[];
  messages: readonly ModelMessage[];
  ttl?: CacheTtl;
  oneShot?: boolean;
  /** Optional late `<turn-context>` block attached to the current turn's human user message. */
  lateBlock?: string;
}

export interface PlannedModelRequestCache {
  messages: readonly ModelMessage[];
  cache: ModelCacheBreakpoints;
}

function isModelToolResultOnlyUserMessage(msg: ModelMessage): boolean {
  if (msg.role !== 'user' || !Array.isArray(msg.content) || msg.content.length === 0) return false;
  return msg.content.every((block) => block.type === 'tool_result');
}

/**
 * Non-mutating helper attaching `lateBlock` to the latest human user message in `ModelMessage[]`
 * so `system` stays byte-identical across turns and follow-up calls within a turn. Idempotent.
 */
export function attachLateBlockToModelMessages(
  messages: readonly ModelMessage[],
  lateBlock: string,
): ModelMessage[] {
  const trimmed = lateBlock.trim();
  if (!trimmed || messages.length === 0) return [...messages];

  let targetIndex = -1;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (msg && msg.role === 'user' && !isModelToolResultOnlyUserMessage(msg)) {
      targetIndex = i;
      break;
    }
  }
  if (targetIndex === -1) return [...messages];

  return messages.map((msg, idx) => {
    if (idx !== targetIndex || msg.role !== 'user') return msg;
    if (typeof msg.content === 'string') {
      if (msg.content.includes(trimmed)) return msg;
      const parts: ModelContentBlock[] = [];
      if (msg.content.length > 0) parts.push({ type: 'text', text: msg.content });
      parts.push({ type: 'text', text: trimmed });
      return { role: 'user', content: parts };
    }
    const alreadyAttached = msg.content.some(
      (block) => block.type === 'text' && block.text.trim() === trimmed,
    );
    if (alreadyAttached) return msg;
    return {
      role: 'user',
      content: [...msg.content, { type: 'text', text: trimmed }],
    };
  });
}

function makeModelCacheControl(ttl?: CacheTtl): CacheControl {
  return ttl ? { type: 'ephemeral', ttl } : { type: 'ephemeral' };
}

/**
 * Plans prompt-cache breakpoints (`ModelCacheBreakpoints`, max 4) for a transport-agnostic
 * `ModelRequest`, optionally attaching a late `<turn-context>` block to the current turn's user
 * message without mutating caller inputs.
 *
 * Layout (max 4 breakpoints):
 * 1. Static system prefix (`system` index 0, or single string; honours up to 2 explicit caller marks).
 * 2. The session-stable end of a multi-block system prompt, else the tool definitions (`tools`) when present.
 * 3. Remaining budget (up to 2) on the trailing messages in history, skipped when `oneShot` is true.
 */
export function planModelRequestCache(input: ModelRequestCacheInput): PlannedModelRequestCache {
  const messages = input.lateBlock?.trim()
    ? attachLateBlockToModelMessages(input.messages, input.lateBlock)
    : input.messages;
  const cacheControl = makeModelCacheControl(input.ttl);
  const positions: ModelCacheBreakpoint[] = [];

  const hasSystem =
    typeof input.system === 'string'
      ? input.system.length > 0
      : Array.isArray(input.system) && input.system.length > 0;
  const hasTools = Boolean(input.tools && input.tools.length > 0);

  if (hasSystem) {
    if (Array.isArray(input.system)) {
      const explicitIndices: number[] = [];
      for (let i = 0; i < input.system.length; i += 1) {
        if (input.system[i]?.cacheControl) explicitIndices.push(i);
      }
      if (explicitIndices.length > 0) {
        for (const index of explicitIndices.slice(0, 2)) {
          const block = input.system[index];
          positions.push({ target: 'system', index, cacheControl: block?.cacheControl });
        }
      } else {
        positions.push({ target: 'system', index: 0, cacheControl });
      }
    } else {
      positions.push({ target: 'system', cacheControl });
    }
  }

  // The model server caches tools, then system, then messages, so the mark on the system's first part already keeps
  // the tools. A split system prompt's session part (skills, memory, persona) gets the second mark: it stays cached
  // when the history under it changes, as after a compaction. The tools get one only when the prompt isn't split.
  const sessionIndex =
    Array.isArray(input.system) &&
    input.system.length > 1 &&
    positions.length < 2 &&
    !input.system[input.system.length - 1]?.cacheControl
      ? input.system.length > 2
        ? input.system.length - 2
        : input.system.length - 1
      : 0;
  if (sessionIndex > 0 && !positions.some((p) => p.target === 'system' && p.index === sessionIndex)) {
    positions.push({ target: 'system', index: sessionIndex, cacheControl });
  } else if (hasTools && positions.length < MAX_CACHE_BREAKPOINTS) {
    positions.push({ target: 'tools', cacheControl });
  }

  if (!input.oneShot && messages.length > 0) {
    const remaining = MAX_CACHE_BREAKPOINTS - positions.length;
    const msgBreakpoints = Math.min(remaining, 2, messages.length);
    const startIdx = messages.length - msgBreakpoints;
    for (let i = startIdx; i < messages.length; i += 1) {
      positions.push({ target: 'message', messageIndex: i, cacheControl });
    }
  }

  return {
    messages,
    cache: {
      ...(input.ttl !== undefined ? { ttl: input.ttl } : {}),
      ...(input.oneShot !== undefined ? { oneShot: input.oneShot } : {}),
      positions,
    },
  };
}

/** Convenience wrapper returning only `ModelCacheBreakpoints` from `planModelRequestCache`. */
export function buildCacheBreakpoints(input: ModelRequestCacheInput): ModelCacheBreakpoints {
  return planModelRequestCache(input).cache;
}
