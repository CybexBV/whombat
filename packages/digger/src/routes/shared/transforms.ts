/**
 * Shared message, tool-call, and credential transforms for Digger parity routes.
 *
 * Message normalization (`sanitizeSurrogates`, tool-call ID mapping, orphaned tool-call synthetic
 * results, and error tool-result image splitting) is adapted from `pi-ai`
 * (<https://github.com/earendil-works/pi>, MIT License, Copyright (c) 2026 Earendil Inc.).
 */
import { readFile } from 'node:fs/promises';
import {
  type ModelAssistantMessage,
  type ModelContentBlock,
  type ModelImageBlock,
  type ModelMessage,
  type ModelTextBlock,
  type ModelToolCall,
  type ModelToolResultMessage,
  ModelTransportError,
} from '../../model/types.js';

const ERROR_TOOL_IMAGE_PLACEHOLDER = '(image attached after the tool results)';
const MAX_ANTHROPIC_TOOL_ID = 64;
const MAX_COMPLETIONS_TOOL_ID = 40;

/** Removes unpaired UTF-16 surrogate code units that cause JSON parsers on model APIs to reject requests. */
export function sanitizeSurrogates(text: string): string {
  return text.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '');
}

/** Normalizes any tool call ID to Anthropic's required `^[a-zA-Z0-9_-]{1,64}$` pattern. */
export function normalizeAnthropicToolCallId(id: string): string {
  const sanitized = id.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, MAX_ANTHROPIC_TOOL_ID);
  return sanitized || 'tool_call';
}

/**
 * Normalizes a tool call ID for OpenAI Chat Completions: strips any Responses `|item_id` suffix
 * and caps the call ID at 40 characters.
 */
export function normalizeCompletionsToolCallId(id: string): string {
  const raw = id.includes('|') ? id.slice(0, id.indexOf('|')) : id;
  const sanitized = raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, MAX_COMPLETIONS_TOOL_ID);
  return sanitized || 'tool_call';
}

/** Splits a possibly composite `call_id|fc_item_id` Responses tool-call ID into its normalized parts. */
export function splitResponsesToolCallId(id: string): { callId: string; itemId?: string } {
  const sanitizePart = (part: string): string => {
    const cleaned = part.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, MAX_ANTHROPIC_TOOL_ID);
    return cleaned.replace(/_+$/, '') || 'call';
  };
  if (!id.includes('|')) {
    return { callId: sanitizePart(id) };
  }
  const [rawCallId, rawItemId] = id.split('|');
  const callId = sanitizePart(rawCallId ?? '');
  const itemPart = rawItemId ? sanitizePart(rawItemId) : '';
  const itemId = itemPart?.startsWith('fc_') ? itemPart : undefined;
  return itemId ? { callId, itemId } : { callId };
}

/** Extracts system prompt text blocks as a normalized non-empty array of `ModelTextBlock`s. */
export function normalizeSystemBlocks(
  system: string | readonly ModelTextBlock[] | undefined,
): ModelTextBlock[] {
  if (!system) return [];
  if (typeof system === 'string') {
    const cleaned = sanitizeSurrogates(system);
    return cleaned.length > 0 ? [{ type: 'text', text: cleaned }] : [];
  }
  const out: ModelTextBlock[] = [];
  for (const block of system) {
    const cleaned = sanitizeSurrogates(block.text);
    if (cleaned.length > 0) {
      out.push({
        type: 'text',
        text: cleaned,
        ...(block.cacheControl ? { cacheControl: block.cacheControl } : {}),
      });
    }
  }
  return out;
}

/** Flattens a system prompt string or block list into a single plain string. */
export function systemPromptToText(system: string | readonly ModelTextBlock[] | undefined): string {
  return normalizeSystemBlocks(system)
    .map((block) => block.text)
    .join('\n\n');
}

/** Collects all tool calls present on an assistant message (preferring `toolCalls`, else `tool_use` content blocks). */
export function assistantToolCallsOf(msg: ModelAssistantMessage): ModelToolCall[] {
  if (msg.toolCalls && msg.toolCalls.length > 0) {
    return [...msg.toolCalls];
  }
  if (!Array.isArray(msg.content)) return [];
  const out: ModelToolCall[] = [];
  for (const block of msg.content) {
    if (block.type === 'tool_use') {
      out.push({ id: block.id, name: block.name, input: block.input });
    }
  }
  return out;
}

/** Result of splitting images out of an error tool result for APIs that forbid images in error tool_result blocks. */
export interface SplitErrorToolResult {
  textBlocks: ModelTextBlock[];
  caption: string;
  images: ModelImageBlock[];
}

/**
 * Splits image blocks out of an error tool result (`isError: true`) so they can follow all
 * `tool_result` blocks in the same user turn (Anthropic rejects images inside error tool_results).
 */
export function splitErrorToolResultImages(msg: ModelToolResultMessage): SplitErrorToolResult | undefined {
  if (!msg.isError || !Array.isArray(msg.content)) return undefined;
  const images = msg.content.filter((b): b is ModelImageBlock => b.type === 'image');
  if (images.length === 0) return undefined;

  const textBlocks: ModelTextBlock[] = [];
  let prevPlaceholder = false;
  for (const block of msg.content) {
    if (block.type === 'image') {
      if (!prevPlaceholder) {
        textBlocks.push({ type: 'text', text: ERROR_TOOL_IMAGE_PLACEHOLDER });
        prevPlaceholder = true;
      }
      continue;
    }
    if (block.type === 'text') {
      const cleaned = sanitizeSurrogates(block.text);
      textBlocks.push({ type: 'text', text: cleaned });
      prevPlaceholder = cleaned === ERROR_TOOL_IMAGE_PLACEHOLDER;
    }
  }
  return {
    textBlocks,
    caption: `Images from the error result of tool call ${msg.toolCallId}:`,
    images,
  };
}

/**
 * Normalizes a conversation for cross-provider replay:
 * - Maps tool-call IDs through `normalizeToolCallId` consistently across assistant calls and tool results.
 * - Inserts synthetic error `tool` messages for orphaned tool calls that lack results before the next
 *   user or assistant turn (preventing HTTP 400 pairing errors on strict APIs).
 */
export function normalizeConversationMessages(
  messages: readonly ModelMessage[],
  normalizeToolCallId?: (id: string) => string,
): ModelMessage[] {
  const idMap = new Map<string, string>();
  const mapId = (id: string): string => {
    if (!normalizeToolCallId) return id;
    const existing = idMap.get(id);
    if (existing !== undefined) return existing;
    const mapped = normalizeToolCallId(id);
    idMap.set(id, mapped);
    return mapped;
  };

  // First pass: normalize IDs on assistant tool calls and tool result messages.
  const normalized: ModelMessage[] = messages.map((msg) => {
    if (msg.role === 'assistant') {
      const nextToolCalls = msg.toolCalls?.map((tc) => ({
        ...tc,
        id: mapId(tc.id),
      }));
      const nextContent = Array.isArray(msg.content)
        ? msg.content.map((block): ModelContentBlock => {
            if (block.type === 'tool_use') {
              return { ...block, id: mapId(block.id) };
            }
            return block;
          })
        : msg.content;
      return {
        ...msg,
        content: nextContent,
        ...(nextToolCalls ? { toolCalls: nextToolCalls } : {}),
      };
    }
    if (msg.role === 'tool') {
      const mapped =
        idMap.get(msg.toolCallId) ??
        (normalizeToolCallId ? normalizeToolCallId(msg.toolCallId) : msg.toolCallId);
      if (mapped !== msg.toolCallId) {
        return { ...msg, toolCallId: mapped };
      }
      return msg;
    }
    return msg;
  });

  // Second pass: close any orphaned tool calls with synthetic error tool results.
  const result: ModelMessage[] = [];
  let pendingCalls: ModelToolCall[] = [];
  let seenResultIds = new Set<string>();

  const flushOrphans = (): void => {
    if (pendingCalls.length === 0) return;
    for (const tc of pendingCalls) {
      if (!seenResultIds.has(tc.id)) {
        result.push({
          role: 'tool',
          toolCallId: tc.id,
          content: 'No result provided',
          isError: true,
        });
      }
    }
    pendingCalls = [];
    seenResultIds = new Set<string>();
  };

  for (const msg of normalized) {
    if (msg.role === 'assistant') {
      flushOrphans();
      const calls = assistantToolCallsOf(msg);
      if (calls.length > 0) {
        pendingCalls = calls;
        seenResultIds = new Set<string>();
      }
      result.push(msg);
    } else if (msg.role === 'tool') {
      seenResultIds.add(msg.toolCallId);
      result.push(msg);
    } else {
      flushOrphans();
      result.push(msg);
    }
  }
  flushOrphans();

  return result;
}

/**
 * Parses a streamed tool call's raw JSON argument string safely.
 * Empty/whitespace strings become `{}` (`unparsed: false`); malformed or non-object JSON sets
 * `unparsed: true` so the agent loop never executes a truncated call.
 */
export function parseToolArguments(raw: string): {
  input: Record<string, unknown>;
  rawArguments?: string;
  unparsed?: boolean;
} {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { input: {} };
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return { input: parsed as Record<string, unknown> };
    }
    return { input: {}, rawArguments: raw, unparsed: true };
  } catch {
    return { input: {}, rawArguments: raw, unparsed: true };
  }
}

/** Trims trailing slashes from an HTTP base URL. */
export function trimTrailingSlashes(url: string): string {
  return url.replace(/\/+$/, '');
}

/**
 * Resolves an API key from either an inline string or a key file on disk (read per request so
 * rotated keys take effect without restarting Digger, matching Hermes's `key_cmd`).
 */
export async function resolveApiKey(options: {
  apiKey?: string | null;
  apiKeyFile?: string | null;
  required?: boolean;
  providerLabel: string;
}): Promise<string | null> {
  if (typeof options.apiKey === 'string' && options.apiKey.trim()) {
    return options.apiKey.trim();
  }
  if (typeof options.apiKeyFile === 'string' && options.apiKeyFile.trim()) {
    let text: string;
    try {
      text = await readFile(options.apiKeyFile, 'utf8');
    } catch {
      throw new ModelTransportError({
        message: `${options.providerLabel} authentication failed: API key file could not be read. Sign in again.`,
        code: 'authentication_failed',
        statusCode: 401,
        retryable: false,
        credentialState: 'auth_revoked',
        credentialUntil: null,
      });
    }
    const trimmed = text.trim();
    if (trimmed) return trimmed;
  }
  if (options.required) {
    throw new ModelTransportError({
      message: `${options.providerLabel} authentication failed: API key is missing or empty. Sign in again.`,
      code: 'authentication_failed',
      statusCode: 401,
      retryable: false,
      credentialState: 'auth_revoked',
      credentialUntil: null,
    });
  }
  return null;
}

/** Extracts text concatenated from a string or content block list. */
export function extractTextContent(
  content: string | readonly ModelContentBlock[] | null | undefined,
): string {
  if (!content) return '';
  if (typeof content === 'string') return sanitizeSurrogates(content);
  return content
    .filter((b): b is ModelTextBlock => b.type === 'text')
    .map((b) => sanitizeSurrogates(b.text))
    .join('\n');
}
