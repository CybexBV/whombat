/**
 * Fast, zero-dependency token estimation for Digger's model history, system prompts, and tool schemas.
 *
 * Uses O(1) native UTF-8 byte length for ASCII (chars/4), adjusts for non-Latin scripts via UTF-8
 * byte width (Cyrillic/Greek/Arabic ≈ 2 chars/token) and CJK/Hangul/Kana (~1 token/codepoint),
 * prices images and binary documents safely without counting base64 blobs, and ignores opaque
 * cryptographic thinking signatures.
 */
import type { ModelContentBlock, ModelMessage, ModelRequest, ModelToolDefinition } from '../model/types.js';

/** Baseline ASCII characters per token. */
export const CHARS_PER_TOKEN = 4;

/** Conservative token estimate per image block (never measures base64 payload bytes). */
export const IMAGE_TOKENS = 1500;

/** Fallback token estimate for binary/opaque document blocks. */
export const DOCUMENT_BASE_TOKENS = 1500;

/** Upper cap for estimated tokens of a single base64 document attachment. */
export const DOCUMENT_MAX_ESTIMATED_TOKENS = 50_000;

/** Role and framing overhead per conversation message. */
export const MESSAGE_OVERHEAD_TOKENS = 4;

/** Structural framing overhead per tool call block. */
export const TOOL_CALL_OVERHEAD_TOKENS = 8;

/** Structural framing overhead per advertised tool schema. */
export const TOOL_DEF_OVERHEAD_TOKENS = 16;

/**
 * Matches BMP CJK, Hangul, Kana, and fullwidth/halfwidth compatibility characters (~1 token each).
 * Every code point in these ranges is 3 bytes in UTF-8, so adding 1 byte per match before dividing
 * by 4 produces exact `cjkCount + ceil(nonCjkUtf8Bytes / 4)` without double-counting.
 */
const CJK_TOKEN_DENSE_RE =
  /[\u1100-\u11ff\u2e80-\u9fff\ua960-\ua97f\uac00-\ud7af\uf900-\ufaff\uff00-\uffef]/g;

/**
 * Provider-reported token usage from an earlier call in the same session, used to anchor
 * context-size estimates and only locally estimate messages appended since that call.
 */
export interface ContextUsageAnchor {
  /** Total input tokens billed by the provider for that call (uncached + cacheRead + cacheWrite). */
  inputTokens: number;
  /** Output tokens produced by that call (already included when its assistant reply is in `messages`). */
  outputTokens?: number;
  /** Number of leading messages in `messages` already covered by `inputTokens` (+ `outputTokens`). */
  measuredMessageCount: number;
}

/** Breakdown of estimated tokens for an upcoming model request. */
export interface RequestTokenEstimate {
  totalTokens: number;
  systemTokens: number;
  toolsTokens: number;
  messagesTokens: number;
  /** `'anchored'` when built from a valid `ContextUsageAnchor`, `'estimated'` when computed locally. */
  source: 'anchored' | 'estimated';
}

export interface EstimateMessageOptions {
  /** Whether to count visible thinking text (default true; opaque signatures are never counted). */
  includeThinking?: boolean;
}

/**
 * Cheap token estimate for arbitrary UTF-16 text.
 * Never throws, even on strings containing unpaired surrogates from tool output.
 */
export function estimateTextTokens(text: string): number {
  if (!text) return 0;
  const utf8Bytes = Buffer.byteLength(text, 'utf8');
  if (utf8Bytes === text.length) {
    // Pure ASCII fast path: native byteLength verified every code unit is < 0x80.
    return Math.ceil(utf8Bytes / CHARS_PER_TOKEN);
  }
  let denseCount = 0;
  CJK_TOKEN_DENSE_RE.lastIndex = 0;
  while (CJK_TOKEN_DENSE_RE.exec(text) !== null) {
    denseCount += 1;
  }
  return Math.ceil((utf8Bytes + denseCount) / CHARS_PER_TOKEN);
}

/**
 * Estimates tokens for a JSON-serializable object (tool schemas, tool inputs).
 * Compact JSON punctuation tokenizes slightly denser than prose (~3.5 chars/token).
 */
export function estimateJsonTokens(value: unknown): number {
  if (value === undefined || value === null) return 0;
  let serialized: string;
  try {
    serialized = JSON.stringify(value);
  } catch {
    return 0;
  }
  if (!serialized) return 0;
  const utf8Bytes = Buffer.byteLength(serialized, 'utf8');
  if (utf8Bytes === serialized.length) {
    return Math.ceil(utf8Bytes / 3.5);
  }
  let denseCount = 0;
  CJK_TOKEN_DENSE_RE.lastIndex = 0;
  while (CJK_TOKEN_DENSE_RE.exec(serialized) !== null) {
    denseCount += 1;
  }
  return denseCount + Math.ceil((utf8Bytes - denseCount * 3) / 3.5);
}

/** Estimates tokens for one `ModelContentBlock`. */
export function estimateContentBlockTokens(
  block: ModelContentBlock,
  options: EstimateMessageOptions = {},
): number {
  switch (block.type) {
    case 'text':
      return estimateTextTokens(block.text);
    case 'image':
      return IMAGE_TOKENS;
    case 'image_url': {
      const lower = block.url.slice(0, 8).toLowerCase();
      if (lower.startsWith('http://') || lower.startsWith('https://')) {
        // Remote URLs are converted to a short text placeholder by the Claude transport.
        return estimateTextTokens(block.url) + 16;
      }
      return IMAGE_TOKENS;
    }
    case 'document': {
      const src = block.source;
      if (src && typeof src === 'object') {
        if (src.type === 'text' && typeof src.data === 'string') {
          return estimateTextTokens(src.data);
        }
        if (src.type === 'base64' && typeof src.data === 'string') {
          const decodedBytes = Math.floor((src.data.length * 3) / 4);
          return Math.min(
            DOCUMENT_MAX_ESTIMATED_TOKENS,
            Math.max(DOCUMENT_BASE_TOKENS, Math.ceil(decodedBytes / 40)),
          );
        }
      }
      return DOCUMENT_BASE_TOKENS;
    }
    case 'thinking':
      return options.includeThinking === false ? 0 : estimateTextTokens(block.thinking);
    case 'redacted_thinking':
      // Opaque encrypted blob; never price raw ciphertext bytes.
      return 0;
    case 'tool_use':
      return TOOL_CALL_OVERHEAD_TOKENS + estimateTextTokens(block.name) + estimateJsonTokens(block.input);
    case 'tool_result': {
      const body =
        typeof block.content === 'string'
          ? estimateTextTokens(block.content)
          : block.content.reduce((sum, child) => sum + estimateContentBlockTokens(child, options), 0);
      return 4 + body;
    }
  }
}

function estimateContentTokens(
  content: string | readonly ModelContentBlock[] | null | undefined,
  options: EstimateMessageOptions = {},
): number {
  if (content === null || content === undefined) return 0;
  if (typeof content === 'string') return estimateTextTokens(content);
  let total = 0;
  for (const block of content) {
    total += estimateContentBlockTokens(block, options);
  }
  return total;
}

/** Estimates tokens for one `ModelMessage` (user, assistant, or tool result). */
export function estimateMessageTokens(message: ModelMessage, options: EstimateMessageOptions = {}): number {
  switch (message.role) {
    case 'user':
      return MESSAGE_OVERHEAD_TOKENS + estimateContentTokens(message.content, options);
    case 'tool':
      return (
        MESSAGE_OVERHEAD_TOKENS +
        estimateContentTokens(message.content, options) +
        (message.toolCallId ? 4 : 0)
      );
    case 'assistant': {
      let total = MESSAGE_OVERHEAD_TOKENS + estimateContentTokens(message.content, options);

      const contentBlockToolIds = new Set<string>();
      let contentHasThinking = false;
      if (Array.isArray(message.content)) {
        for (const block of message.content) {
          if (block.type === 'tool_use') contentBlockToolIds.add(block.id);
          else if (block.type === 'thinking') contentHasThinking = true;
        }
      }

      for (const call of message.toolCalls ?? []) {
        if (contentBlockToolIds.has(call.id)) continue;
        const argsTokens =
          call.rawArguments !== undefined
            ? estimateTextTokens(call.rawArguments)
            : estimateJsonTokens(call.input);
        total += TOOL_CALL_OVERHEAD_TOKENS + estimateTextTokens(call.name) + argsTokens;
      }

      if (options.includeThinking !== false && message.thinking && !contentHasThinking) {
        total += estimateTextTokens(message.thinking);
      }

      if (message.refusal) {
        total += estimateTextTokens(message.refusal);
      }

      // Never charge `replayCarrier` bytes on top of visible content/toolCalls.
      return total;
    }
  }
}

/** Estimates total tokens across an array of `ModelMessage` entries. */
export function estimateMessagesTokens(
  messages: readonly ModelMessage[],
  options: EstimateMessageOptions = {},
): number {
  let total = 0;
  for (const message of messages) {
    total += estimateMessageTokens(message, options);
  }
  return total;
}

/** Estimates tokens for `ModelRequest.system` (string or block list). */
export function estimateSystemTokens(system: ModelRequest['system']): number {
  if (!system) return 0;
  if (typeof system === 'string') return estimateTextTokens(system);
  let total = 0;
  for (const block of system) {
    total += estimateTextTokens(block.text);
  }
  return total;
}

/** Estimates tokens for advertised tool definitions sent with a request. */
export function estimateToolsTokens(tools: readonly ModelToolDefinition[] | undefined): number {
  if (!tools || tools.length === 0) return 0;
  let total = 0;
  for (const tool of tools) {
    total +=
      TOOL_DEF_OVERHEAD_TOKENS +
      estimateTextTokens(tool.name) +
      estimateTextTokens(tool.description) +
      estimateJsonTokens(tool.inputSchema);
  }
  return total;
}

/**
 * Estimates total input tokens for an upcoming model request.
 *
 * When a valid `lastUsage` anchor from the previous call in the session is provided, uses the
 * provider's measured input + output tokens for the already-priced prefix and estimates only the
 * trailing messages appended since that call. Otherwise estimates system + tools + messages locally.
 */
export function estimateRequestTokens(params: {
  system?: ModelRequest['system'];
  messages: readonly ModelMessage[];
  tools?: readonly ModelToolDefinition[];
  lastUsage?: ContextUsageAnchor | null;
  includeThinking?: boolean;
}): RequestTokenEstimate {
  const systemTokens = estimateSystemTokens(params.system);
  const toolsTokens = estimateToolsTokens(params.tools);
  const msgOpts: EstimateMessageOptions =
    params.includeThinking !== undefined ? { includeThinking: params.includeThinking } : {};

  const anchor = params.lastUsage;
  if (
    anchor &&
    Number.isFinite(anchor.inputTokens) &&
    anchor.inputTokens > 0 &&
    Number.isInteger(anchor.measuredMessageCount) &&
    anchor.measuredMessageCount >= 0 &&
    anchor.measuredMessageCount <= params.messages.length
  ) {
    const anchoredBase = Math.round(anchor.inputTokens + Math.max(0, anchor.outputTokens ?? 0));
    let trailingTokens = 0;
    for (let i = anchor.measuredMessageCount; i < params.messages.length; i += 1) {
      trailingTokens += estimateMessageTokens(params.messages[i] as ModelMessage, msgOpts);
    }
    const totalTokens = anchoredBase + trailingTokens;
    const messagesTokens = Math.max(0, totalTokens - systemTokens - toolsTokens);
    return {
      totalTokens,
      systemTokens,
      toolsTokens,
      messagesTokens,
      source: 'anchored',
    };
  }

  const messagesTokens = estimateMessagesTokens(params.messages, msgOpts);
  return {
    totalTokens: systemTokens + toolsTokens + messagesTokens,
    systemTokens,
    toolsTokens,
    messagesTokens,
    source: 'estimated',
  };
}
