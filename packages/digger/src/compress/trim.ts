/**
 * Shortens tool output kept after a compaction when the conversation still doesn't fit.
 *
 * A summary replaces the older messages, but the recent ones are kept as they are; when one of them is a huge
 * tool output (a whole file, a long log) the request can still be too long. Each oversized output is then cut
 * to its start and end, the older ones first and the newest tool round only when that isn't enough, in steps
 * until the estimate fits. The full output stays in the session log.
 */
import type { ModelContentBlock, ModelMessage, ModelRequest, ModelToolDefinition } from '../model/types.js';
import { hasToolResultBlocks } from './cut.js';
import { estimateRequestTokens } from './tokens.js';

/** Per-output sizes tried in turn, in characters. */
export const TOOL_OUTPUT_TRIM_STEPS = [16_000, 4_000, 1_000] as const;

function trimText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const head = Math.ceil(maxChars * 0.6);
  const tail = maxChars - head;
  const cut = text.length - head - tail;
  return `${text.slice(0, head)}\n[... ${cut} characters of this tool output were cut to fit the context window ...]\n${text.slice(text.length - tail)}`;
}

function trimBlocks(
  blocks: readonly ModelContentBlock[],
  maxChars: number,
): { blocks: readonly ModelContentBlock[]; changed: boolean } {
  let changed = false;
  const out = blocks.map((block): ModelContentBlock => {
    if (block.type === 'text' && block.text.length > maxChars) {
      changed = true;
      return { ...block, text: trimText(block.text, maxChars) };
    }
    if (block.type === 'tool_result') {
      if (typeof block.content === 'string') {
        if (block.content.length <= maxChars) return block;
        changed = true;
        return { ...block, content: trimText(block.content, maxChars) };
      }
      const inner = trimBlocks(block.content, maxChars);
      if (!inner.changed) return block;
      changed = true;
      return { ...block, content: inner.blocks };
    }
    return block;
  });
  return { blocks: changed ? out : blocks, changed };
}

/** Returns `message` with each tool output over `maxChars` cut, or the same object when nothing was cut. */
export function trimToolOutput(message: ModelMessage, maxChars: number): ModelMessage {
  if (message.role === 'tool') {
    if (typeof message.content === 'string') {
      return message.content.length > maxChars
        ? { ...message, content: trimText(message.content, maxChars) }
        : message;
    }
    const { blocks, changed } = trimBlocks(message.content, maxChars);
    return changed ? { ...message, content: blocks } : message;
  }
  if (message.role === 'user' && Array.isArray(message.content) && hasToolResultBlocks(message)) {
    let changed = false;
    const blocks = message.content.map((block): ModelContentBlock => {
      if (block.type !== 'tool_result') return block;
      const result = trimBlocks([block], maxChars);
      if (!result.changed) return block;
      changed = true;
      return result.blocks[0] as ModelContentBlock;
    });
    return changed ? { ...message, content: blocks } : message;
  }
  return message;
}

/** Index where the newest run of tool results begins (the round the model hasn't answered yet), or -1. */
function newestToolRoundStart(messages: readonly ModelMessage[]): number {
  let start = -1;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i] as ModelMessage;
    if (message.role === 'tool' || (message.role === 'user' && hasToolResultBlocks(message))) {
      start = i;
    } else {
      break;
    }
  }
  return start;
}

export interface FitToolOutputParams {
  messages: readonly ModelMessage[];
  system?: ModelRequest['system'];
  tools?: readonly ModelToolDefinition[];
  targetTokens: number;
  includeThinking?: boolean;
}

export interface FitToolOutputResult {
  messages: ModelMessage[];
  /** Tool outputs that were cut. */
  trimmed: number;
  /** Estimated request size after cutting. */
  totalTokens: number;
}

/**
 * Cuts oversized tool output, older outputs before the newest round, in steps of `TOOL_OUTPUT_TRIM_STEPS`, until
 * the estimated request fits `targetTokens` or nothing more can be cut.
 */
export function fitToolOutput(params: FitToolOutputParams): FitToolOutputResult {
  const estimate = (messages: readonly ModelMessage[]) =>
    estimateRequestTokens({
      system: params.system,
      messages,
      tools: params.tools,
      ...(params.includeThinking !== undefined ? { includeThinking: params.includeThinking } : {}),
    }).totalTokens;

  let messages = [...params.messages];
  let total = estimate(messages);
  const trimmedAt = new Set<number>();
  if (total <= params.targetTokens) return { messages, trimmed: 0, totalTokens: total };

  const newestRound = newestToolRoundStart(messages);
  const ranges: Array<[number, number]> =
    newestRound > 0
      ? [
          [0, newestRound],
          [newestRound, messages.length],
        ]
      : [[0, messages.length]];

  for (const maxChars of TOOL_OUTPUT_TRIM_STEPS) {
    for (const [from, to] of ranges) {
      let changed = false;
      const next = messages.map((message, idx) => {
        if (idx < from || idx >= to) return message;
        const cut = trimToolOutput(message, maxChars);
        if (cut !== message) {
          changed = true;
          trimmedAt.add(idx);
        }
        return cut;
      });
      if (!changed) continue;
      messages = next;
      total = estimate(messages);
      if (total <= params.targetTokens) return { messages, trimmed: trimmedAt.size, totalTokens: total };
    }
  }
  return { messages, trimmed: trimmedAt.size, totalTokens: total };
}
