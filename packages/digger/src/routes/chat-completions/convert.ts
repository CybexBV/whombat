/**
 * Request conversion from Digger's `ModelRequest` to OpenAI-compatible Chat Completions JSON.
 *
 * Message, tool-result image attachment, and tool-call ID normalization transforms are adapted
 * from `@openclaw/ai` (`packages/ai/src/openai-completions-messages.ts`,
 * <https://github.com/openclaw/openclaw>, MIT License, Copyright (c) 2026 OpenClaw Foundation)
 * and `pi-ai` (`packages/ai/src/api/openai-completions.ts`,
 * <https://github.com/earendil-works/pi>, MIT License, Copyright (c) 2026 Earendil Inc.).
 */
import type {
  ModelContentBlock,
  ModelEffort,
  ModelMessage,
  ModelRequest,
  ModelToolDefinition,
  ModelToolResultMessage,
} from '../../model/types.js';
import {
  assistantToolCallsOf,
  extractTextContent,
  normalizeCompletionsToolCallId,
  normalizeConversationMessages,
  sanitizeSurrogates,
  systemPromptToText,
} from '../shared/transforms.js';

export type ChatCompletionsContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } };

export interface ChatCompletionsToolCallParam {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
}

export type ChatCompletionsMessageParam =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string | ChatCompletionsContentPart[] }
  | {
      role: 'assistant';
      content: string | null;
      tool_calls?: ChatCompletionsToolCallParam[];
      reasoning_content?: string;
    }
  | { role: 'tool'; tool_call_id: string; content: string };

export interface ChatCompletionsToolParam {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
    strict?: boolean;
  };
}

export interface ChatCompletionsRequestBody {
  model: string;
  messages: ChatCompletionsMessageParam[];
  stream: boolean;
  stream_options?: { include_usage: boolean };
  tools?: ChatCompletionsToolParam[];
  tool_choice?: 'auto';
  max_tokens?: number;
  temperature?: number;
  top_p?: number;
  stop?: string[];
  reasoning_effort?: string;
  response_format?:
    | { type: 'text' }
    | {
        type: 'json_schema';
        json_schema: {
          name: string;
          schema: Record<string, unknown>;
          strict?: boolean;
        };
      };
}

export interface BuildChatCompletionsOptions {
  /** Send `stream_options: { include_usage: true }` (default `true`). */
  includeUsage?: boolean;
  /** Whether to forward `reasoning_effort` when requested (default `true`). */
  sendReasoningEffort?: boolean;
}

function mapCompletionsEffort(effort: ModelEffort | undefined): string | undefined {
  if (!effort || effort === 'none') return undefined;
  if (effort === 'max') return 'high';
  return effort;
}

function convertUserMessage(
  content: string | readonly ModelContentBlock[],
): ChatCompletionsMessageParam | null {
  if (typeof content === 'string') {
    return { role: 'user', content: sanitizeSurrogates(content) };
  }
  const hasImages = content.some((b) => b.type === 'image' || b.type === 'image_url');
  if (!hasImages) {
    const text = extractTextContent(content);
    return { role: 'user', content: text };
  }
  const parts: ChatCompletionsContentPart[] = [];
  for (const block of content) {
    if (block.type === 'text') {
      parts.push({ type: 'text', text: sanitizeSurrogates(block.text) });
    } else if (block.type === 'image') {
      parts.push({
        type: 'image_url',
        image_url: { url: `data:${block.mediaType};base64,${block.data}` },
      });
    } else if (block.type === 'image_url') {
      parts.push({
        type: 'image_url',
        image_url: { url: block.url },
      });
    }
  }
  if (parts.length === 0) return null;
  return { role: 'user', content: parts };
}

/** Converts Digger `ModelMessage[]` (plus optional system prompt) into Chat Completions messages. */
export function convertChatCompletionsMessages(
  system: ModelRequest['system'],
  messages: readonly ModelMessage[],
): ChatCompletionsMessageParam[] {
  const params: ChatCompletionsMessageParam[] = [];
  const systemText = systemPromptToText(system);
  if (systemText.length > 0) {
    params.push({ role: 'system', content: systemText });
  }

  const normalized = normalizeConversationMessages(messages, normalizeCompletionsToolCallId);

  for (let i = 0; i < normalized.length; i++) {
    const msg = normalized[i];
    if (!msg) continue;

    if (msg.role === 'user') {
      const converted = convertUserMessage(msg.content);
      if (converted) params.push(converted);
      continue;
    }

    if (msg.role === 'assistant') {
      const textParts: string[] = [];
      const thinkingParts: string[] = [];
      const toolCalls: ChatCompletionsToolCallParam[] = [];
      const seenToolIds = new Set<string>();

      if (typeof msg.content === 'string') {
        if (msg.content.length > 0) textParts.push(sanitizeSurrogates(msg.content));
      } else if (Array.isArray(msg.content)) {
        for (const block of msg.content) {
          if (block.type === 'text' && block.text.length > 0) {
            textParts.push(sanitizeSurrogates(block.text));
          } else if (block.type === 'thinking' && block.thinking.trim().length > 0) {
            thinkingParts.push(sanitizeSurrogates(block.thinking));
          } else if (block.type === 'tool_use') {
            seenToolIds.add(block.id);
            toolCalls.push({
              id: block.id,
              type: 'function',
              function: {
                name: block.name,
                arguments: JSON.stringify(block.input ?? {}),
              },
            });
          }
        }
      }

      if (thinkingParts.length === 0 && msg.thinking && msg.thinking.trim().length > 0) {
        thinkingParts.push(sanitizeSurrogates(msg.thinking));
      }

      for (const tc of assistantToolCallsOf(msg)) {
        if (seenToolIds.has(tc.id)) continue;
        seenToolIds.add(tc.id);
        toolCalls.push({
          id: tc.id,
          type: 'function',
          function: {
            name: tc.name,
            arguments: JSON.stringify(tc.input ?? {}),
          },
        });
      }

      const contentText = textParts.join('\n');
      if (!contentText && toolCalls.length === 0) continue;

      const assistantParam: ChatCompletionsMessageParam = {
        role: 'assistant',
        content: contentText || null,
        ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
        ...(thinkingParts.length > 0 ? { reasoning_content: thinkingParts.join('\n') } : {}),
      };
      params.push(assistantParam);
      continue;
    }

    if (msg.role === 'tool') {
      const trailingImages: ChatCompletionsContentPart[] = [];
      let j = i;
      while (j < normalized.length && normalized[j]?.role === 'tool') {
        const toolMsg = normalized[j] as ModelToolResultMessage;
        let text = '';
        if (typeof toolMsg.content === 'string') {
          text = sanitizeSurrogates(toolMsg.content);
        } else {
          text = extractTextContent(toolMsg.content);
          const images = toolMsg.content.filter((b) => b.type === 'image' || b.type === 'image_url');
          if (images.length > 0) {
            trailingImages.push({ type: 'text', text: `Image(s) from tool result #${j - i + 1}:` });
            for (const img of images) {
              if (img.type === 'image') {
                trailingImages.push({
                  type: 'image_url',
                  image_url: { url: `data:${img.mediaType};base64,${img.data}` },
                });
              } else if (img.type === 'image_url') {
                trailingImages.push({ type: 'image_url', image_url: { url: img.url } });
              }
            }
          }
        }
        params.push({
          role: 'tool',
          tool_call_id: toolMsg.toolCallId,
          content:
            text.trim().length > 0
              ? text
              : trailingImages.length > 0
                ? '(see attached image)'
                : '(no output)',
        });
        j++;
      }
      i = j - 1;
      if (trailingImages.length > 0) {
        params.push({ role: 'user', content: trailingImages });
      }
    }
  }

  return params;
}

/** Converts Digger `ModelToolDefinition[]` into Chat Completions function tools. */
export function convertChatCompletionsTools(
  tools: readonly ModelToolDefinition[],
): ChatCompletionsToolParam[] {
  return tools.map((tool) => ({
    type: 'function',
    function: {
      name: tool.name,
      description: sanitizeSurrogates(tool.description),
      parameters: tool.inputSchema,
      ...(tool.strict ? { strict: true } : {}),
    },
  }));
}

/** Builds a streaming Chat Completions request body from Digger's `ModelRequest`. */
export function buildChatCompletionsBody(
  request: ModelRequest,
  options: BuildChatCompletionsOptions = {},
): ChatCompletionsRequestBody {
  if (typeof request.model !== 'string' || !request.model.trim()) {
    throw new Error('Chat Completions request requires a non-empty model id.');
  }

  const messages = convertChatCompletionsMessages(request.system, request.messages);
  const tools =
    request.tools && request.tools.length > 0 ? convertChatCompletionsTools(request.tools) : undefined;
  const rawEffort = request.reasoning?.effort ?? request.effort;
  const reasoningEffort =
    options.sendReasoningEffort !== false && request.reasoning?.enabled !== false
      ? mapCompletionsEffort(rawEffort)
      : undefined;

  const body: ChatCompletionsRequestBody = {
    model: request.model.trim(),
    messages,
    stream: true,
    ...(options.includeUsage !== false ? { stream_options: { include_usage: true } } : {}),
    ...(tools ? { tools, tool_choice: 'auto' } : {}),
    ...(request.maxTokens !== undefined ? { max_tokens: request.maxTokens } : {}),
    ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
    ...(request.topP !== undefined ? { top_p: request.topP } : {}),
    ...(request.stopSequences && request.stopSequences.length > 0
      ? { stop: [...request.stopSequences] }
      : {}),
    ...(reasoningEffort ? { reasoning_effort: reasoningEffort } : {}),
    ...(request.responseFormat
      ? request.responseFormat.type === 'json_schema'
        ? {
            response_format: {
              type: 'json_schema',
              json_schema: {
                name: request.responseFormat.name ?? 'response',
                schema: request.responseFormat.schema,
                ...(request.responseFormat.strict !== undefined
                  ? { strict: request.responseFormat.strict }
                  : {}),
              },
            },
          }
        : { response_format: { type: 'text' } }
      : {}),
  };

  return body;
}
