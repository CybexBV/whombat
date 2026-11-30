/**
 * Prompt-cache breakpoint planner: places up to four Anthropic cache breakpoints across
 * the static system prefix, tools/system end, and the last two messages, while keeping
 * changing per-turn context unmarked in a late block and skipping message marks on one-shot calls.
 */
import type {
  CacheControl,
  ModelCacheBreakpoint,
  ModelCacheBreakpoints,
  ModelMessage,
  ModelTextBlock,
  ModelToolDefinition,
} from '../model/types.js';

const MAX_ANTHROPIC_BREAKPOINTS = 4;

export interface BuildCacheBreakpointsInput {
  system?: string | readonly ModelTextBlock[];
  tools?: readonly ModelToolDefinition[];
  messages: readonly ModelMessage[];
  ttl?: '5m' | '1h';
  oneShot?: boolean;
}

function makeControl(ttl?: '5m' | '1h'): CacheControl {
  return ttl ? { type: 'ephemeral', ttl } : { type: 'ephemeral' };
}

/**
 * Computes `ModelCacheBreakpoints` for one model request without mutating caller inputs.
 * Layout (max 4 breakpoints):
 * 1. Static system prefix (`system` index 0, or the single string system prompt).
 * 2. Tool definitions (`tools`) when present, else the end of a multi-block system prompt.
 * 3. Last two messages in history (skipped when `oneShot` is true so single-use calls never pay write cost).
 */
export function buildCacheBreakpoints(input: BuildCacheBreakpointsInput): ModelCacheBreakpoints {
  const cacheControl = makeControl(input.ttl);
  const positions: ModelCacheBreakpoint[] = [];

  const hasSystem =
    typeof input.system === 'string'
      ? input.system.length > 0
      : Array.isArray(input.system) && input.system.length > 0;
  const hasTools = Boolean(input.tools && input.tools.length > 0);

  if (hasSystem) {
    if (Array.isArray(input.system)) {
      // Respect explicit caller cacheControl annotations if present on system blocks;
      // otherwise pin the static prefix (block 0) and leave late volatile blocks unmarked.
      const explicitIndices: number[] = [];
      for (let i = 0; i < input.system.length; i++) {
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

  if (hasTools && positions.length < MAX_ANTHROPIC_BREAKPOINTS) {
    positions.push({ target: 'tools', cacheControl });
  } else if (
    Array.isArray(input.system) &&
    input.system.length > 1 &&
    positions.length < 2 &&
    !input.system[input.system.length - 1]?.cacheControl
  ) {
    // When there are no tools, place a second breakpoint at the penultimate block (leaving the last block volatile)
    // or at the last block if there are only two blocks and no tools.
    const idx = input.system.length > 2 ? input.system.length - 2 : input.system.length - 1;
    if (idx > 0) {
      positions.push({ target: 'system', index: idx, cacheControl });
    }
  }

  if (!input.oneShot && input.messages.length > 0) {
    const remaining = MAX_ANTHROPIC_BREAKPOINTS - positions.length;
    const msgBreakpoints = Math.min(remaining, 2, input.messages.length);
    const startIdx = input.messages.length - msgBreakpoints;
    for (let i = startIdx; i < input.messages.length; i++) {
      positions.push({ target: 'message', messageIndex: i, cacheControl });
    }
  }

  return {
    ...(input.ttl !== undefined ? { ttl: input.ttl } : {}),
    ...(input.oneShot !== undefined ? { oneShot: input.oneShot } : {}),
    positions,
  };
}
