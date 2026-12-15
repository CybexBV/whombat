/**
 * Takes Claude's signed thinking out of a history that a compaction or a cut has changed.
 *
 * Claude signs each thinking block against everything that came before it in the conversation. Once a summary
 * replaces older messages, or an older tool output is cut, the thinking kept after that point was written for a
 * history that no longer exists: Claude may refuse the request or read reasoning that is out of date. Anthropic's
 * advice for a history kept after a summary is to drop that thinking and keep the text and tool calls, which costs
 * the model little at a boundary like this. The stripped history is what the checkpoint stores, so every later
 * request and a cold resume send the same bytes.
 *
 * OpenAI's reasoning items travel as thinking blocks whose signature is the item's JSON; OpenAI doesn't tie them to
 * the history before them, so they stay.
 */
import type {
  ModelAssistantMessage,
  ModelContentBlock,
  ModelMessage,
  NativeReplayCarrier,
} from '../model/types.js';

/** Whether a block is Claude thinking (signed, redacted or unsigned) rather than an OpenAI reasoning item. */
function isClaudeThinking(block: { type?: unknown; signature?: unknown }): boolean {
  if (block.type === 'redacted_thinking') return true;
  if (block.type !== 'thinking') return false;
  return !(typeof block.signature === 'string' && block.signature.trim().startsWith('{'));
}

function stripContent(content: ModelAssistantMessage['content']): ModelAssistantMessage['content'] {
  if (!Array.isArray(content)) return content;
  const blocks = content as readonly ModelContentBlock[];
  if (!blocks.some(isClaudeThinking)) return content;
  return blocks.filter((block) => !isClaudeThinking(block));
}

function stripCarrier(carrier: NativeReplayCarrier): NativeReplayCarrier | null {
  let changed = false;
  const messages: Record<string, unknown>[] = [];
  for (const native of carrier.messages) {
    const content = native.content;
    if (!Array.isArray(content)) {
      messages.push(native);
      continue;
    }
    const kept = content.filter((block) => !(block && typeof block === 'object' && isClaudeThinking(block)));
    if (kept.length === content.length) {
      messages.push(native);
      continue;
    }
    changed = true;
    if (kept.length > 0) messages.push({ ...native, content: kept });
  }
  if (!changed) return carrier;
  return messages.length > 0 ? { ...carrier, messages } : null;
}

function hasVisibleContent(message: ModelAssistantMessage): boolean {
  const { content } = message;
  if (typeof content === 'string') return content.trim().length > 0;
  return Array.isArray(content) && content.length > 0;
}

/**
 * Returns `messages` without Claude thinking in any assistant message: content blocks and the native replay carrier
 * alike, keeping text, tool calls and OpenAI reasoning. An assistant message left with nothing to send (a turn that
 * only thought) is dropped. Returns the same array, and the same message objects, where nothing had to change.
 */
export function stripClaudeThinking(messages: readonly ModelMessage[]): readonly ModelMessage[] {
  let changed = false;
  const out: ModelMessage[] = [];
  for (const message of messages) {
    if (message.role !== 'assistant') {
      out.push(message);
      continue;
    }
    const content = stripContent(message.content);
    const carrier = message.replayCarrier ? stripCarrier(message.replayCarrier) : message.replayCarrier;
    if (content === message.content && carrier === message.replayCarrier) {
      out.push(message);
      continue;
    }
    changed = true;
    const { replayCarrier: _dropped, ...rest } = message;
    const next: ModelAssistantMessage = { ...rest, content, ...(carrier ? { replayCarrier: carrier } : {}) };
    if (!carrier && !hasVisibleContent(next) && (next.toolCalls?.length ?? 0) === 0) continue;
    out.push(next);
  }
  return changed ? out : messages;
}
