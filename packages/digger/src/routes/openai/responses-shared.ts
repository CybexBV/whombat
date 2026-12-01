/**
 * Shared OpenAI Responses API request conversion and SSE stream processing used by:
 * - OpenAI API key (`openai` SDK)
 * - ChatGPT subscription (`chatgpt.com/backend-api/codex`)
 * - AI gateway ChatGPT form (`/ai-gateway/codex/v1/responses`)
 *
 * Message, tool, and Responses stream transforms are adapted from `pi-ai`
 * (`packages/ai/src/api/openai-responses-shared.ts`, <https://github.com/earendil-works/pi>,
 * MIT License, Copyright (c) 2026 Earendil Inc.).
 */
import type {
  ResponseCreateParamsStreaming,
  ResponseInput,
  ResponseInputContent,
  ResponseInputItem,
  ResponseOutputItem,
  ResponseReasoningItem,
  Tool as ResponsesTool,
} from 'openai/resources/responses/responses.js';
import { answeredModelName } from '../../claude/catalog.js';
import type {
  ModelAssistantMessage,
  ModelContentBlock,
  ModelEffort,
  ModelEvent,
  ModelRequest,
  ModelStopReason,
  ModelToolCall,
  ModelToolDefinition,
  ModelUsage,
} from '../../model/types.js';
import { classifyRouteHttpError, inferStreamErrorStatus, type RouteErrorKind } from '../shared/errors.js';
import { type HeaderLookup, parseCodexRateLimitEvent } from '../shared/rate-limits.js';
import {
  assistantToolCallsOf,
  normalizeConversationMessages,
  parseToolArguments,
  sanitizeSurrogates,
  splitResponsesToolCallId,
  systemPromptToText,
} from '../shared/transforms.js';

const MIN_OUTPUT_TOKENS = 16;
const MAX_CACHE_KEY_LEN = 64;

export interface BuildResponsesBodyOptions {
  /** Always send `instructions` (required by the ChatGPT Codex backend). */
  requireInstructions?: boolean;
  /** Default text verbosity for Codex (`low` | `medium` | `high`). */
  textVerbosity?: 'low' | 'medium' | 'high';
  /** Optional `service_tier` (e.g. `'priority'` for ChatGPT fast replies). */
  serviceTier?: ResponseCreateParamsStreaming['service_tier'];
  /** Optional prompt cache key (clamped to 64 chars). */
  promptCacheKey?: string;
  /** Allow sending `prompt_cache_retention: '24h'` when `cache.ttl === '1h'` (OpenAI API only). */
  allowCacheRetention?: boolean;
  /** Allow sending `max_output_tokens` when `request.maxTokens` is set (default true). */
  allowMaxOutputTokens?: boolean;
  /** Reasoning summary setting when effort is active (default `'auto'`). */
  reasoningSummary?: 'auto' | 'concise' | 'detailed' | null;
}

type ResponsesReasoningEffort = 'none' | 'low' | 'medium' | 'high' | 'xhigh';

function mapResponsesEffort(effort: ModelEffort | undefined): ResponsesReasoningEffort | undefined {
  if (!effort) return undefined;
  if (effort === 'max') return 'xhigh';
  return effort;
}

function clampPromptCacheKey(key: string | undefined): string | undefined {
  if (!key) return undefined;
  const trimmed = key.trim();
  if (!trimmed) return undefined;
  return trimmed.length <= MAX_CACHE_KEY_LEN ? trimmed : trimmed.slice(0, MAX_CACHE_KEY_LEN);
}

function convertUserContent(content: string | readonly ModelContentBlock[]): ResponseInputContent[] {
  if (typeof content === 'string') {
    return [{ type: 'input_text', text: sanitizeSurrogates(content) }];
  }
  const out: ResponseInputContent[] = [];
  for (const block of content) {
    if (block.type === 'text') {
      out.push({ type: 'input_text', text: sanitizeSurrogates(block.text) });
    } else if (block.type === 'image') {
      out.push({
        type: 'input_image',
        detail: 'auto',
        image_url: `data:${block.mediaType};base64,${block.data}`,
      });
    } else if (block.type === 'image_url') {
      out.push({
        type: 'input_image',
        detail: 'auto',
        image_url: block.url,
      });
    }
  }
  return out;
}

function convertToolOutput(
  content: string | readonly ModelContentBlock[],
): string | Array<Extract<ResponseInputContent, { type: 'input_text' | 'input_image' }>> {
  if (typeof content === 'string') {
    const cleaned = sanitizeSurrogates(content);
    return cleaned.length > 0 ? cleaned : '(no tool output)';
  }
  const images = content.filter((b) => b.type === 'image' || b.type === 'image_url');
  const text = content
    .filter((b): b is Extract<ModelContentBlock, { type: 'text' }> => b.type === 'text')
    .map((b) => sanitizeSurrogates(b.text))
    .join('\n');

  if (images.length === 0) {
    return text.trim().length > 0 ? text : '(no tool output)';
  }
  const parts: Array<Extract<ResponseInputContent, { type: 'input_text' | 'input_image' }>> = [];
  if (text.trim().length > 0) {
    parts.push({ type: 'input_text', text });
  }
  for (const img of images) {
    if (img.type === 'image') {
      parts.push({
        type: 'input_image',
        detail: 'auto',
        image_url: `data:${img.mediaType};base64,${img.data}`,
      });
    } else if (img.type === 'image_url') {
      parts.push({
        type: 'input_image',
        detail: 'auto',
        image_url: img.url,
      });
    }
  }
  return parts;
}

/** Converts Digger's `ModelMessage[]` into OpenAI Responses `input` items. */
export function convertResponsesInput(messages: readonly ModelRequest['messages'][number][]): ResponseInput {
  const normalized = normalizeConversationMessages(messages);
  const input: ResponseInput = [];

  let msgIndex = 0;
  for (const msg of normalized) {
    if (msg.role === 'user') {
      const content = convertUserContent(msg.content);
      if (content.length > 0) {
        input.push({ role: 'user', content });
      }
    } else if (msg.role === 'assistant') {
      const seenToolIds = new Set<string>();
      // Text is sent where the model wrote it, between its reasoning and tool calls; back-to-back text is one message.
      let textSegments: string[] = [];
      let textRuns = 0;
      const flushText = () => {
        if (textSegments.length === 0) return;
        input.push({
          type: 'message',
          id: textRuns === 0 ? `msg_digger_${msgIndex}` : `msg_digger_${msgIndex}_${textRuns}`,
          role: 'assistant',
          status: 'completed',
          content: [{ type: 'output_text', text: textSegments.join('\n'), annotations: [] }],
        });
        textRuns += 1;
        textSegments = [];
      };

      if (typeof msg.content === 'string') {
        if (msg.content.length > 0) textSegments.push(sanitizeSurrogates(msg.content));
      } else if (Array.isArray(msg.content)) {
        for (const block of msg.content) {
          if (block.type === 'thinking' && block.signature) {
            try {
              const reasoningItem = JSON.parse(block.signature) as ResponseReasoningItem;
              if (reasoningItem && reasoningItem.type === 'reasoning') {
                flushText();
                input.push(reasoningItem);
              }
            } catch {
              // Non-Responses thinking signature (e.g. from Anthropic): drop on cross-provider replay.
            }
          } else if (block.type === 'text' && block.text.length > 0) {
            textSegments.push(sanitizeSurrogates(block.text));
          } else if (block.type === 'tool_use') {
            flushText();
            seenToolIds.add(block.id);
            const { callId, itemId } = splitResponsesToolCallId(block.id);
            input.push({
              type: 'function_call',
              ...(itemId ? { id: itemId } : {}),
              call_id: callId,
              name: block.name,
              arguments: JSON.stringify(block.input ?? {}),
              status: 'completed',
            } satisfies ResponseInputItem);
          }
        }
      }
      flushText();

      for (const tc of assistantToolCallsOf(msg)) {
        if (seenToolIds.has(tc.id)) continue;
        seenToolIds.add(tc.id);
        const { callId, itemId } = splitResponsesToolCallId(tc.id);
        input.push({
          type: 'function_call',
          ...(itemId ? { id: itemId } : {}),
          call_id: callId,
          name: tc.name,
          arguments: JSON.stringify(tc.input ?? {}),
          status: 'completed',
        } satisfies ResponseInputItem);
      }
    } else if (msg.role === 'tool') {
      const { callId } = splitResponsesToolCallId(msg.toolCallId);
      input.push({
        type: 'function_call_output',
        call_id: callId,
        output: convertToolOutput(msg.content),
      } satisfies ResponseInputItem);
    }
    msgIndex++;
  }

  return input;
}

/** Converts Digger `ModelToolDefinition[]` into OpenAI Responses function tool definitions. */
export function convertResponsesTools(tools: readonly ModelToolDefinition[]): ResponsesTool[] {
  return tools.map((tool) => ({
    type: 'function',
    name: tool.name,
    description: sanitizeSurrogates(tool.description),
    parameters: tool.inputSchema,
    strict: tool.strict ?? false,
  }));
}

/** Builds a streaming OpenAI Responses API payload from Digger's `ModelRequest`. */
export function buildResponsesRequestBody(
  request: ModelRequest,
  options: BuildResponsesBodyOptions = {},
): ResponseCreateParamsStreaming {
  if (typeof request.model !== 'string' || !request.model.trim()) {
    throw new Error('OpenAI Responses request requires a non-empty model id.');
  }

  const instructionsText = systemPromptToText(request.system);
  const input = convertResponsesInput(request.messages);

  const rawEffort = request.reasoning?.effort ?? request.effort;
  const mappedEffort = request.reasoning?.enabled === false ? 'none' : mapResponsesEffort(rawEffort);

  const reasoningActive = mappedEffort !== undefined && mappedEffort !== 'none';
  const summarySetting = options.reasoningSummary === undefined ? 'auto' : options.reasoningSummary;
  const reasoning =
    mappedEffort !== undefined
      ? {
          effort: mappedEffort,
          ...(reasoningActive && summarySetting ? { summary: summarySetting } : {}),
        }
      : request.reasoning?.enabled === true
        ? { effort: 'medium' as const, ...(summarySetting ? { summary: summarySetting } : {}) }
        : undefined;

  const textConfig: NonNullable<ResponseCreateParamsStreaming['text']> = {};
  if (options.textVerbosity) {
    textConfig.verbosity = options.textVerbosity;
  }
  if (request.responseFormat && request.responseFormat.type === 'json_schema') {
    textConfig.format = {
      type: 'json_schema',
      name: request.responseFormat.name ?? 'response',
      schema: request.responseFormat.schema,
      strict: request.responseFormat.strict ?? true,
    };
  }

  const tools = request.tools && request.tools.length > 0 ? convertResponsesTools(request.tools) : undefined;
  const cacheKey = clampPromptCacheKey(options.promptCacheKey);
  const cacheRetention =
    options.allowCacheRetention && request.cache?.ttl === '1h' ? ('24h' as const) : undefined;

  const body: ResponseCreateParamsStreaming = {
    model: request.model.trim(),
    stream: true,
    store: false,
    input,
    include: ['reasoning.encrypted_content'],
    ...(instructionsText
      ? { instructions: instructionsText }
      : options.requireInstructions
        ? { instructions: 'You are a helpful assistant.' }
        : {}),
    ...(tools ? { tools, tool_choice: 'auto', parallel_tool_calls: true } : {}),
    ...(reasoning ? { reasoning } : {}),
    ...(Object.keys(textConfig).length > 0 ? { text: textConfig } : {}),
    ...(options.allowMaxOutputTokens !== false && request.maxTokens !== undefined
      ? { max_output_tokens: Math.max(MIN_OUTPUT_TOKENS, request.maxTokens) }
      : {}),
    ...(!reasoningActive && request.temperature !== undefined ? { temperature: request.temperature } : {}),
    ...(!reasoningActive && request.topP !== undefined ? { top_p: request.topP } : {}),
    ...(options.serviceTier !== undefined ? { service_tier: options.serviceTier } : {}),
    ...(cacheKey ? { prompt_cache_key: cacheKey } : {}),
    ...(cacheRetention ? { prompt_cache_retention: cacheRetention } : {}),
  };

  return body;
}

export interface ProcessResponsesStreamOptions {
  providerLabel: string;
  routeKind: RouteErrorKind;
  headers?: HeaderLookup | null;
  requestId?: string | null;
  signal?: AbortSignal;
  emitCodexRateLimits?: boolean;
  now?: () => number;
}

interface ResponsesToolSlot {
  slotIndex: number;
  id: string;
  name: string;
  rawArgs: string;
  streamedArgs: boolean;
  finished: boolean;
}

interface ResponsesThinkingSlot {
  text: string;
  id: string;
  signature?: string;
}

function isObj(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Consumes an async iterable of OpenAI Responses SSE events (from either the `openai` SDK or
 * `parseSseJsonEvents`) and translates them into Digger `ModelEvent`s.
 */
export async function* processResponsesStreamEvents(
  events: AsyncIterable<Record<string, unknown>>,
  options: ProcessResponsesStreamOptions,
): AsyncGenerator<ModelEvent> {
  let sawTerminal = false;
  let responseId: string | null = null;
  // The model the provider says answered (`response.model`), which can differ from the one asked for.
  let answeredModel: string | null = null;
  let fullText = '';
  let fullThinking = '';
  let refusalText = '';
  let sawRefusal = false;

  const contentBlocks: ModelContentBlock[] = [];
  const toolSlots = new Map<number, ResponsesToolSlot>();
  const thinkingSlots = new Map<number, ResponsesThinkingSlot>();
  const reasoningBlockIndexById = new Map<string, number>();
  const finalizedCalls: ModelToolCall[] = [];
  let nextToolSlot = 0;

  let uncachedInputTokens = 0;
  let outputTokens = 0;
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;
  let reasoningTokens: number | undefined;
  let finalStatus: string | undefined;
  let incompleteReason: string | undefined;

  const finishToolSlot = (
    outputIndex: number,
    slot: ResponsesToolSlot,
    overrideArgs?: string,
  ): ModelToolCall => {
    const raw = overrideArgs !== undefined && overrideArgs.length > 0 ? overrideArgs : slot.rawArgs;
    const parsed = parseToolArguments(raw);
    const call: ModelToolCall = {
      id: slot.id,
      name: slot.name,
      input: parsed.input,
      ...(parsed.rawArguments !== undefined ? { rawArguments: parsed.rawArguments } : {}),
      ...(parsed.unparsed ? { unparsed: true } : {}),
    };
    slot.finished = true;
    toolSlots.delete(outputIndex);
    finalizedCalls.push(call);
    if (!call.unparsed) {
      contentBlocks.push({ type: 'tool_use', id: call.id, name: call.name, input: call.input });
    }
    return call;
  };

  for await (const event of events) {
    if (options.signal?.aborted) {
      throw new Error('Request cancelled');
    }

    const type = typeof event.type === 'string' ? event.type : '';

    if (type === 'codex.rate_limits' && options.emitCodexRateLimits) {
      const reading = parseCodexRateLimitEvent(event, {
        nowMs: options.now ? options.now() : Date.now(),
      });
      if (reading) yield { type: 'rate_limit', reading };
      continue;
    }

    if (type === 'response.created') {
      const resp = isObj(event.response) ? event.response : null;
      if (typeof resp?.id === 'string') responseId = resp.id;
      answeredModel = answeredModelName(resp?.model) ?? answeredModel;
      continue;
    }

    if (type === 'response.output_item.added') {
      const outputIndex = typeof event.output_index === 'number' ? event.output_index : 0;
      const item = isObj(event.item) ? event.item : null;
      if (!item) continue;

      if (item.type === 'reasoning') {
        thinkingSlots.set(outputIndex, {
          text: '',
          id: typeof item.id === 'string' ? item.id : '',
        });
      } else if (item.type === 'function_call') {
        const callId = typeof item.call_id === 'string' ? item.call_id : '';
        const itemId = typeof item.id === 'string' ? item.id : '';
        const compositeId = itemId ? `${callId}|${itemId}` : callId;
        const name = typeof item.name === 'string' ? item.name : '';
        const initialArgs = typeof item.arguments === 'string' ? item.arguments : '';
        const slotIndex = nextToolSlot++;
        toolSlots.set(outputIndex, {
          slotIndex,
          id: compositeId,
          name,
          rawArgs: initialArgs,
          streamedArgs: initialArgs.length > 0,
          finished: false,
        });
        yield { type: 'tool_call_start', index: slotIndex, id: compositeId, name };
        if (initialArgs) {
          yield { type: 'tool_call_delta', index: slotIndex, id: compositeId, argumentsDelta: initialArgs };
        }
      }
      continue;
    }

    if (type === 'response.reasoning_summary_text.delta' || type === 'response.reasoning_text.delta') {
      const outputIndex = typeof event.output_index === 'number' ? event.output_index : 0;
      const delta = typeof event.delta === 'string' ? event.delta : '';
      const slot = thinkingSlots.get(outputIndex);
      if (slot) slot.text += delta;
      if (delta) {
        fullThinking += delta;
        yield { type: 'thinking_delta', text: delta };
      }
      continue;
    }

    if (type === 'response.reasoning_summary_part.done') {
      const outputIndex = typeof event.output_index === 'number' ? event.output_index : 0;
      const slot = thinkingSlots.get(outputIndex);
      if (slot?.text) {
        slot.text += '\n\n';
        fullThinking += '\n\n';
        yield { type: 'thinking_delta', text: '\n\n' };
      }
      continue;
    }

    if (type === 'response.output_text.delta') {
      const delta = typeof event.delta === 'string' ? event.delta : '';
      if (delta) {
        fullText += delta;
        yield { type: 'text_delta', text: delta };
      }
      continue;
    }

    if (type === 'response.refusal.delta') {
      const delta = typeof event.delta === 'string' ? event.delta : '';
      sawRefusal = true;
      refusalText += delta;
      continue;
    }

    if (type === 'response.refusal.done') {
      const refusal = typeof event.refusal === 'string' ? event.refusal : '';
      sawRefusal = true;
      if (refusal && !refusalText) refusalText = refusal;
      continue;
    }

    if (type === 'response.function_call_arguments.delta') {
      const outputIndex = typeof event.output_index === 'number' ? event.output_index : 0;
      const delta = typeof event.delta === 'string' ? event.delta : '';
      const slot = toolSlots.get(outputIndex);
      if (slot && delta) {
        slot.rawArgs += delta;
        slot.streamedArgs = true;
        yield { type: 'tool_call_delta', index: slot.slotIndex, id: slot.id, argumentsDelta: delta };
      }
      continue;
    }

    if (type === 'response.function_call_arguments.done') {
      const outputIndex = typeof event.output_index === 'number' ? event.output_index : 0;
      const args = typeof event.arguments === 'string' ? event.arguments : '';
      const slot = toolSlots.get(outputIndex);
      if (slot && args && !slot.streamedArgs) {
        slot.rawArgs = args;
        slot.streamedArgs = true;
        yield { type: 'tool_call_delta', index: slot.slotIndex, id: slot.id, argumentsDelta: args };
      } else if (slot && args && slot.rawArgs !== args) {
        slot.rawArgs = args;
      }
      continue;
    }

    if (type === 'response.output_item.done') {
      const outputIndex = typeof event.output_index === 'number' ? event.output_index : 0;
      const item = isObj(event.item) ? event.item : null;
      if (!item) continue;

      if (item.type === 'reasoning') {
        const slot = thinkingSlots.get(outputIndex);
        thinkingSlots.delete(outputIndex);
        const summaryArr = Array.isArray(item.summary) ? item.summary : [];
        const summaryText = summaryArr
          .map((s) => (isObj(s) && typeof s.text === 'string' ? s.text : ''))
          .filter(Boolean)
          .join('\n\n');
        const text = summaryText || slot?.text || '';
        const signature = JSON.stringify(item);
        const blockIdx = contentBlocks.length;
        contentBlocks.push({ type: 'thinking', thinking: text, signature });
        if (typeof item.id === 'string' && item.id) {
          reasoningBlockIndexById.set(item.id, blockIdx);
        }
      } else if (item.type === 'message') {
        const contentArr = Array.isArray(item.content) ? item.content : [];
        let itemText = '';
        for (const part of contentArr) {
          if (!isObj(part)) continue;
          if (part.type === 'output_text' && typeof part.text === 'string') {
            itemText += part.text;
          } else if (part.type === 'refusal' && typeof part.refusal === 'string') {
            sawRefusal = true;
            if (!refusalText) refusalText = part.refusal;
          }
        }
        if (itemText) {
          if (!fullText) {
            fullText = itemText;
            yield { type: 'text_delta', text: itemText };
          }
          contentBlocks.push({ type: 'text', text: itemText });
        }
      } else if (item.type === 'function_call') {
        let slot = toolSlots.get(outputIndex);
        if (!slot) {
          const callId = typeof item.call_id === 'string' ? item.call_id : '';
          const itemId = typeof item.id === 'string' ? item.id : '';
          const compositeId = itemId ? `${callId}|${itemId}` : callId;
          const name = typeof item.name === 'string' ? item.name : '';
          const args = typeof item.arguments === 'string' ? item.arguments : '';
          const slotIndex = nextToolSlot++;
          slot = {
            slotIndex,
            id: compositeId,
            name,
            rawArgs: args,
            streamedArgs: true,
            finished: false,
          };
          toolSlots.set(outputIndex, slot);
          yield { type: 'tool_call_start', index: slotIndex, id: compositeId, name };
          if (args) {
            yield { type: 'tool_call_delta', index: slotIndex, id: compositeId, argumentsDelta: args };
          }
        }
        const finalArgs = typeof item.arguments === 'string' ? item.arguments : undefined;
        const call = finishToolSlot(outputIndex, slot, finalArgs);
        yield { type: 'tool_call', call };
      }
      continue;
    }

    if (type === 'response.completed' || type === 'response.done' || type === 'response.incomplete') {
      sawTerminal = true;
      const resp = isObj(event.response) ? event.response : {};
      if (typeof resp.id === 'string') responseId = resp.id;
      answeredModel = answeredModelName(resp.model) ?? answeredModel;
      finalStatus =
        typeof resp.status === 'string'
          ? resp.status
          : type === 'response.incomplete'
            ? 'incomplete'
            : 'completed';
      const details = isObj(resp.incomplete_details) ? resp.incomplete_details : null;
      incompleteReason = typeof details?.reason === 'string' ? details.reason : undefined;

      // Backfill encrypted_content on reasoning blocks if only delivered in the terminal response.
      const outputItems = Array.isArray(resp.output) ? (resp.output as ResponseOutputItem[]) : [];
      for (const outItem of outputItems) {
        if (outItem.type === 'reasoning' && outItem.encrypted_content && outItem.id) {
          const idx = reasoningBlockIndexById.get(outItem.id);
          if (idx !== undefined) {
            const block = contentBlocks[idx];
            if (block && block.type === 'thinking') {
              block.signature = JSON.stringify(outItem);
            }
          }
        }
      }

      if (isObj(resp.usage)) {
        const rawInput = typeof resp.usage.input_tokens === 'number' ? resp.usage.input_tokens : 0;
        const rawOutput = typeof resp.usage.output_tokens === 'number' ? resp.usage.output_tokens : 0;
        const inDetails = isObj(resp.usage.input_tokens_details) ? resp.usage.input_tokens_details : null;
        const outDetails = isObj(resp.usage.output_tokens_details) ? resp.usage.output_tokens_details : null;
        cacheReadTokens = typeof inDetails?.cached_tokens === 'number' ? inDetails.cached_tokens : 0;
        cacheWriteTokens =
          typeof inDetails?.cache_write_tokens === 'number' ? inDetails.cache_write_tokens : 0;
        // OpenAI includes cached tokens inside `input_tokens`, so subtract them for uncached input.
        uncachedInputTokens = Math.max(0, rawInput - cacheReadTokens - cacheWriteTokens);
        outputTokens = rawOutput;
        if (typeof outDetails?.reasoning_tokens === 'number') {
          reasoningTokens = outDetails.reasoning_tokens;
        }
      }
      continue;
    }

    if (type === 'response.failed' || type === 'error') {
      const resp = isObj(event.response) ? event.response : null;
      const errObj =
        type === 'response.failed'
          ? isObj(resp?.error)
            ? resp.error
            : {}
          : isObj(event.error)
            ? event.error
            : event;
      const errCode =
        typeof errObj.code === 'string' ? errObj.code : typeof event.code === 'string' ? event.code : '';
      const errMsg =
        typeof errObj.message === 'string'
          ? errObj.message
          : typeof event.message === 'string'
            ? event.message
            : 'Responses stream error';
      const inferredStatus = inferStreamErrorStatus(errCode, errMsg);
      yield {
        type: 'error',
        error: classifyRouteHttpError({
          providerLabel: options.providerLabel,
          routeKind: options.routeKind,
          status: inferredStatus,
          headers: options.headers,
          parsedBody: { error: errObj },
          bodyText: errMsg,
          requestId: options.requestId ?? responseId,
          nowMs: options.now ? options.now() : Date.now(),
        }),
      };
      return;
    }
  }

  if (options.signal?.aborted) {
    throw new Error('Request cancelled');
  }

  if (!sawTerminal) {
    yield {
      type: 'error',
      error: {
        message: `${options.providerLabel} Responses stream disconnected before completion.`,
        code: 'upstream_incomplete',
        retryable: true,
        statusCode: null,
        credentialState: 'outage',
        requestId: options.requestId ?? responseId,
      },
    };
    return;
  }

  // Any tool call that started without `output_item.done` is malformed/truncated — never execute it.
  for (const [idx, slot] of [...toolSlots.entries()]) {
    const call = finishToolSlot(idx, slot);
    if (!call.unparsed) {
      call.unparsed = true;
      call.rawArguments = slot.rawArgs;
      call.input = {};
    }
    yield { type: 'tool_call', call };
  }

  const contentFiltered = finalStatus === 'incomplete' && incompleteReason === 'content_filter';
  const refused = sawRefusal || contentFiltered;
  const effectiveRefusal = refused
    ? refusalText.trim() || 'The model declined to answer this request.'
    : null;
  const visibleCalls = refused ? [] : finalizedCalls;

  let stopReason: ModelStopReason;
  if (refused) {
    stopReason = 'refusal';
  } else if (finalStatus === 'incomplete' && incompleteReason === 'max_output_tokens') {
    stopReason = 'max_tokens';
  } else if (visibleCalls.length > 0) {
    stopReason = 'tool_use';
  } else {
    stopReason = 'end_turn';
  }

  const hasRichBlocks = contentBlocks.some((b) => b.type === 'thinking');
  const message: ModelAssistantMessage = {
    role: 'assistant',
    content: hasRichBlocks ? contentBlocks : fullText || null,
    ...(visibleCalls.length > 0 ? { toolCalls: visibleCalls } : {}),
    ...(fullThinking ? { thinking: fullThinking } : {}),
    ...(effectiveRefusal ? { refusal: effectiveRefusal } : {}),
  };

  const usage: ModelUsage = {
    inputTokens: uncachedInputTokens + cacheReadTokens + cacheWriteTokens,
    uncachedInputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
  };

  yield {
    type: 'message_complete',
    message,
    stopReason,
    usage,
    ...(effectiveRefusal ? { refusal: effectiveRefusal } : {}),
    requestId: options.requestId ?? responseId,
    ...(answeredModel ? { model: answeredModel } : {}),
  };
}
