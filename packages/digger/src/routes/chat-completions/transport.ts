/**
 * Chat Completions `ModelTransport` directly over `fetch` for local models (Ollama, LM Studio,
 * vLLM, llama.cpp) and other OpenAI-compatible endpoints.
 */
import { randomUUID } from 'node:crypto';
import { answeredModelName } from '../../claude/catalog.js';
import type {
  ModelAssistantMessage,
  ModelEvent,
  ModelRequest,
  ModelStopReason,
  ModelToolCall,
  ModelTransport,
  ModelUsage,
} from '../../model/types.js';
import { createReplyTimeout } from '../openai/reply-timeout.js';
import {
  classifyRouteException,
  classifyRouteHttpError,
  extractRequestId,
  inferStreamErrorStatus,
} from '../shared/errors.js';
import { parseOpenAiRateLimitHeaders } from '../shared/rate-limits.js';
import { parseSseJsonEvents } from '../shared/sse.js';
import { parseToolArguments, resolveApiKey, trimTrailingSlashes } from '../shared/transforms.js';
import { buildChatCompletionsBody } from './convert.js';

export const DEFAULT_CHAT_COMPLETIONS_TIMEOUT_MS = 180_000;

export interface ChatCompletionsTransportOptions {
  /** OpenAI-compatible base URL (e.g. `http://10.100.0.20:11434/v1` or `https://openrouter.ai/api/v1`). */
  baseUrl: string;
  /** Optional API key (inline). Omit when the local model server needs no key. */
  apiKey?: string | null;
  /** Optional path to a 0600 file holding the API key (read per request). */
  apiKeyFile?: string | null;
  /** Extra HTTP headers forwarded with every request. */
  headers?: Readonly<Record<string, string>>;
  /** Custom `fetch` implementation (tests or proxies). */
  fetch?: typeof globalThis.fetch;
  /** Send `stream_options: { include_usage: true }` (default `true`). */
  includeUsage?: boolean;
  /** Forward `reasoning_effort` when requested (default `true`). */
  sendReasoningEffort?: boolean;
  /** Default request timeout in milliseconds (default `180000`). */
  timeoutMs?: number;
  /** Human-readable provider label used in error messages (default `'Chat Completions'`). */
  providerLabel?: string;
  /** Optional clock override for deterministic reset-time calculations in tests. */
  now?: () => number;
}

interface StreamingToolSlot {
  slotIndex: number;
  id: string;
  /** True while the id is one Digger made up because the server sent none yet. */
  madeUpId: boolean;
  name: string;
  rawArgs: string;
  started: boolean;
}

/**
 * An id for a tool call the server sent without one. It must differ from every other call of the turn: the write
 * records and the pairing of calls with their results go by it, and a server that never sends ids would otherwise
 * repeat the same few in every reply.
 */
function madeUpToolCallId(): string {
  return `call_${randomUUID().replace(/-/g, '').slice(0, 24)}`;
}

function isObj(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Resolves the `/chat/completions` endpoint URL from an OpenAI-compatible base URL. */
export function resolveChatCompletionsUrl(baseUrl: string): string {
  const trimmed = trimTrailingSlashes(baseUrl.trim());
  if (!trimmed) {
    throw new Error('Chat Completions transport requires a non-empty baseUrl.');
  }
  if (trimmed.endsWith('/chat/completions')) return trimmed;
  return `${trimmed}/chat/completions`;
}

function mapFinishReason(raw: string | null, hasToolCalls: boolean, sawRefusal: boolean): ModelStopReason {
  if (sawRefusal || raw === 'content_filter') return 'refusal';
  if (raw === 'length') return 'max_tokens';
  if (raw === 'tool_calls' || raw === 'function_call') return 'tool_use';
  if (raw === 'stop_sequence') return 'stop_sequence';
  return hasToolCalls ? 'tool_use' : 'end_turn';
}

function parseUsageObject(raw: unknown): ModelUsage | null {
  if (!isObj(raw)) return null;
  const promptTokens = typeof raw.prompt_tokens === 'number' ? raw.prompt_tokens : 0;
  const completionTokens = typeof raw.completion_tokens === 'number' ? raw.completion_tokens : 0;
  const promptDetails = isObj(raw.prompt_tokens_details) ? raw.prompt_tokens_details : null;
  const completionDetails = isObj(raw.completion_tokens_details) ? raw.completion_tokens_details : null;

  const cacheReadTokens =
    typeof promptDetails?.cached_tokens === 'number'
      ? promptDetails.cached_tokens
      : typeof raw.cache_read_input_tokens === 'number'
        ? raw.cache_read_input_tokens
        : 0;
  const cacheWriteTokens =
    typeof promptDetails?.cache_write_tokens === 'number'
      ? promptDetails.cache_write_tokens
      : typeof raw.cache_creation_input_tokens === 'number'
        ? raw.cache_creation_input_tokens
        : 0;
  const uncachedInputTokens = Math.max(0, promptTokens - cacheReadTokens - cacheWriteTokens);
  const reasoningTokens =
    typeof completionDetails?.reasoning_tokens === 'number' ? completionDetails.reasoning_tokens : undefined;

  return {
    inputTokens: uncachedInputTokens + cacheReadTokens + cacheWriteTokens,
    uncachedInputTokens,
    outputTokens: completionTokens,
    cacheReadTokens,
    cacheWriteTokens,
    ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
  };
}

export class ChatCompletionsModelTransport implements ModelTransport {
  readonly name = 'chat-completions';
  readonly #options: ChatCompletionsTransportOptions;
  readonly #providerLabel: string;
  #cachedApiKey: string | null | undefined = undefined;

  constructor(options: ChatCompletionsTransportOptions) {
    this.#options = options;
    this.#providerLabel = options.providerLabel ?? 'Chat Completions';
  }

  close(): void {
    return;
  }

  async *stream(request: ModelRequest): AsyncIterable<ModelEvent> {
    const nowMs = this.#options.now ? this.#options.now() : Date.now();
    const timeoutMs = request.timeoutMs ?? this.#options.timeoutMs ?? DEFAULT_CHAT_COMPLETIONS_TIMEOUT_MS;
    const abort = createReplyTimeout(request.signal, timeoutMs);

    try {
      if (abort.signal.aborted) {
        yield {
          type: 'error',
          error: classifyRouteException(new Error('Request cancelled'), {
            providerLabel: this.#providerLabel,
            routeKind: 'chat-completions',
            signal: request.signal,
            timedOut: abort.isTimedOut(),
            nowMs,
          }),
        };
        return;
      }

      const endpoint = resolveChatCompletionsUrl(this.#options.baseUrl);
      if (this.#cachedApiKey === undefined) {
        this.#cachedApiKey = await resolveApiKey({
          apiKey: this.#options.apiKey,
          apiKeyFile: this.#options.apiKeyFile,
          required: false,
          providerLabel: this.#providerLabel,
        });
      }
      const apiKey = this.#cachedApiKey;

      const body = buildChatCompletionsBody(request, {
        includeUsage: this.#options.includeUsage,
        sendReasoningEffort: this.#options.sendReasoningEffort,
      });

      const headers = new Headers({
        'content-type': 'application/json',
        accept: 'text/event-stream, application/json',
        ...(this.#options.headers ?? {}),
      });
      if (apiKey && !headers.has('authorization')) {
        headers.set('authorization', `Bearer ${apiKey}`);
      }

      const fetchImpl = this.#options.fetch ?? globalThis.fetch;
      const response = await fetchImpl(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: abort.signal,
      });

      const requestId = extractRequestId(response.headers);

      if (!response.ok) {
        const bodyText = await response.text().catch(() => '');
        yield {
          type: 'error',
          error: classifyRouteHttpError({
            providerLabel: this.#providerLabel,
            routeKind: 'chat-completions',
            status: response.status,
            headers: response.headers,
            bodyText,
            requestId,
            nowMs: this.#options.now ? this.#options.now() : Date.now(),
          }),
        };
        return;
      }

      const rateLimitReading = parseOpenAiRateLimitHeaders(response.headers, { nowMs });
      if (rateLimitReading) {
        yield { type: 'rate_limit', reading: rateLimitReading };
      }

      const contentType = (response.headers.get('content-type') ?? '').toLowerCase();

      // Handle endpoints that ignore `stream: true` and reply with a single JSON object.
      if (contentType.includes('application/json') && !contentType.includes('text/event-stream')) {
        const payload = (await response.json()) as Record<string, unknown>;
        yield* this.#emitNonStreamingJson(payload, requestId);
        return;
      }

      let fullText = '';
      let fullThinking = '';
      let refusalText = '';
      let sawRefusal = false;
      let finishReason: string | null = null;
      let usage: ModelUsage | null = null;
      let sawAnyChunk = false;
      // The model the server says answered (`model` on each chunk), which can differ from the one asked for.
      let answeredModel: string | null = null;

      const toolSlotsByStreamIndex = new Map<number, StreamingToolSlot>();
      const toolSlotsInOrder: StreamingToolSlot[] = [];

      for await (const chunk of abort.watch(
        parseSseJsonEvents(response, abort.signal, { onBytes: abort.touch }),
      )) {
        if (abort.signal.aborted) {
          throw new Error('Request cancelled');
        }
        sawAnyChunk = true;
        answeredModel = answeredModelName(chunk.model) ?? answeredModel;

        if (isObj(chunk.error)) {
          const errMsg = typeof chunk.error.message === 'string' ? chunk.error.message : 'Stream error';
          const errCode = typeof chunk.error.code === 'string' ? chunk.error.code : '';
          const errStatus =
            typeof chunk.error.status === 'number'
              ? chunk.error.status
              : inferStreamErrorStatus(errCode, errMsg);
          yield {
            type: 'error',
            error: classifyRouteHttpError({
              providerLabel: this.#providerLabel,
              routeKind: 'chat-completions',
              status: errStatus,
              headers: response.headers,
              parsedBody: chunk,
              bodyText: errMsg,
              requestId,
              nowMs: this.#options.now ? this.#options.now() : Date.now(),
            }),
          };
          return;
        }

        if (chunk.usage !== undefined && chunk.usage !== null) {
          const parsedUsage = parseUsageObject(chunk.usage);
          if (parsedUsage) usage = parsedUsage;
        }

        const choices = Array.isArray(chunk.choices) ? chunk.choices : [];
        const choice = isObj(choices[0]) ? choices[0] : null;
        if (!choice) continue;

        if (typeof choice.finish_reason === 'string' && choice.finish_reason) {
          finishReason = choice.finish_reason;
        }

        const delta = isObj(choice.delta) ? choice.delta : null;
        if (!delta) continue;

        // Reasoning / thinking deltas across common OpenAI-compatible server conventions.
        const reasoningDelta =
          typeof delta.reasoning_content === 'string'
            ? delta.reasoning_content
            : typeof delta.reasoning === 'string'
              ? delta.reasoning
              : typeof delta.reasoning_text === 'string'
                ? delta.reasoning_text
                : '';
        if (reasoningDelta) {
          fullThinking += reasoningDelta;
          yield { type: 'thinking_delta', text: reasoningDelta };
        }

        if (typeof delta.content === 'string' && delta.content) {
          fullText += delta.content;
          yield { type: 'text_delta', text: delta.content };
        }

        if (typeof delta.refusal === 'string' && delta.refusal) {
          sawRefusal = true;
          refusalText += delta.refusal;
        }

        if (Array.isArray(delta.tool_calls)) {
          for (const rawTc of delta.tool_calls) {
            if (!isObj(rawTc)) continue;
            const streamIdx = typeof rawTc.index === 'number' ? rawTc.index : toolSlotsInOrder.length;
            const fn = isObj(rawTc.function) ? rawTc.function : null;
            const idChunk = typeof rawTc.id === 'string' ? rawTc.id : '';
            const nameChunk = typeof fn?.name === 'string' ? fn.name : '';
            const argsChunk = typeof fn?.arguments === 'string' ? fn.arguments : '';

            let slot = toolSlotsByStreamIndex.get(streamIdx);
            if (!slot) {
              slot = {
                slotIndex: toolSlotsInOrder.length,
                id: idChunk || madeUpToolCallId(),
                madeUpId: !idChunk,
                name: nameChunk,
                rawArgs: '',
                started: false,
              };
              toolSlotsByStreamIndex.set(streamIdx, slot);
              toolSlotsInOrder.push(slot);
            } else {
              if (idChunk && slot.madeUpId) {
                slot.id = idChunk;
                slot.madeUpId = false;
              }
              if (nameChunk && !slot.name) slot.name = nameChunk;
            }

            if (!slot.started && slot.name) {
              slot.started = true;
              yield { type: 'tool_call_start', index: slot.slotIndex, id: slot.id, name: slot.name };
            }

            if (argsChunk) {
              slot.rawArgs += argsChunk;
              if (slot.started) {
                yield {
                  type: 'tool_call_delta',
                  index: slot.slotIndex,
                  id: slot.id,
                  argumentsDelta: argsChunk,
                };
              }
            }
          }
        }
      }

      if (abort.signal.aborted) {
        throw new Error('Request cancelled');
      }

      if (!sawAnyChunk) {
        yield {
          type: 'error',
          error: {
            message: `${this.#providerLabel} stream disconnected with no data.`,
            code: 'upstream_incomplete',
            retryable: true,
            statusCode: null,
            credentialState: 'outage',
            requestId,
          },
        };
        return;
      }

      const calls: ModelToolCall[] = [];
      for (const slot of toolSlotsInOrder) {
        if (!slot.started) {
          slot.started = true;
          yield { type: 'tool_call_start', index: slot.slotIndex, id: slot.id, name: slot.name };
          if (slot.rawArgs) {
            yield {
              type: 'tool_call_delta',
              index: slot.slotIndex,
              id: slot.id,
              argumentsDelta: slot.rawArgs,
            };
          }
        }
        const parsed = parseToolArguments(slot.rawArgs);
        const call: ModelToolCall = {
          id: slot.id,
          name: slot.name,
          input: parsed.input,
          ...(parsed.rawArguments !== undefined ? { rawArguments: parsed.rawArguments } : {}),
          ...(parsed.unparsed ? { unparsed: true } : {}),
        };
        calls.push(call);
        yield { type: 'tool_call', call };
      }

      const refused = sawRefusal || finishReason === 'content_filter';
      const visibleCalls = refused ? [] : calls;
      const effectiveRefusal = refused
        ? refusalText.trim() || 'The model declined to answer this request.'
        : null;
      const stopReason = mapFinishReason(finishReason, visibleCalls.length > 0, refused);

      const message: ModelAssistantMessage = {
        role: 'assistant',
        content: fullText || null,
        ...(visibleCalls.length > 0 ? { toolCalls: visibleCalls } : {}),
        ...(fullThinking ? { thinking: fullThinking } : {}),
        ...(effectiveRefusal ? { refusal: effectiveRefusal } : {}),
      };

      const finalUsage: ModelUsage = usage ?? {
        inputTokens: 0,
        uncachedInputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      };

      yield {
        type: 'message_complete',
        message,
        stopReason,
        usage: finalUsage,
        ...(effectiveRefusal ? { refusal: effectiveRefusal } : {}),
        requestId,
        ...(answeredModel ? { model: answeredModel } : {}),
      };
    } catch (err) {
      yield {
        type: 'error',
        error: classifyRouteException(err, {
          providerLabel: this.#providerLabel,
          routeKind: 'chat-completions',
          signal: request.signal,
          timedOut: abort.isTimedOut(),
          nowMs: this.#options.now ? this.#options.now() : Date.now(),
        }),
      };
    } finally {
      abort.cleanup();
    }
  }

  async *#emitNonStreamingJson(
    payload: Record<string, unknown>,
    requestId: string | null,
  ): AsyncIterable<ModelEvent> {
    const choices = Array.isArray(payload.choices) ? payload.choices : [];
    const choice = isObj(choices[0]) ? choices[0] : null;
    const msg = isObj(choice?.message) ? choice.message : {};
    const finishReason = typeof choice?.finish_reason === 'string' ? choice.finish_reason : null;

    const thinking =
      typeof msg.reasoning_content === 'string'
        ? msg.reasoning_content
        : typeof msg.reasoning === 'string'
          ? msg.reasoning
          : '';
    if (thinking) yield { type: 'thinking_delta', text: thinking };

    const text = typeof msg.content === 'string' ? msg.content : '';
    if (text) yield { type: 'text_delta', text };

    const refusal = typeof msg.refusal === 'string' ? msg.refusal : '';
    const calls: ModelToolCall[] = [];
    if (Array.isArray(msg.tool_calls)) {
      let slotIdx = 0;
      for (const rawTc of msg.tool_calls) {
        if (!isObj(rawTc)) continue;
        const fn = isObj(rawTc.function) ? rawTc.function : {};
        const id = typeof rawTc.id === 'string' && rawTc.id ? rawTc.id : madeUpToolCallId();
        const name = typeof fn.name === 'string' ? fn.name : '';
        const rawArgs = typeof fn.arguments === 'string' ? fn.arguments : '';
        const parsed = parseToolArguments(rawArgs);
        yield { type: 'tool_call_start', index: slotIdx, id, name };
        if (rawArgs) yield { type: 'tool_call_delta', index: slotIdx, id, argumentsDelta: rawArgs };
        const call: ModelToolCall = {
          id,
          name,
          input: parsed.input,
          ...(parsed.rawArguments !== undefined ? { rawArguments: parsed.rawArguments } : {}),
          ...(parsed.unparsed ? { unparsed: true } : {}),
        };
        calls.push(call);
        yield { type: 'tool_call', call };
        slotIdx++;
      }
    }

    const refused = Boolean(refusal) || finishReason === 'content_filter';
    const visibleCalls = refused ? [] : calls;
    const effectiveRefusal = refused ? refusal.trim() || 'The model declined to answer this request.' : null;
    const stopReason = mapFinishReason(finishReason, visibleCalls.length > 0, refused);
    const answeredModel = answeredModelName(payload.model);
    const usage = parseUsageObject(payload.usage) ?? {
      inputTokens: 0,
      uncachedInputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    };

    yield {
      type: 'message_complete',
      message: {
        role: 'assistant',
        content: text || null,
        ...(visibleCalls.length > 0 ? { toolCalls: visibleCalls } : {}),
        ...(thinking ? { thinking } : {}),
        ...(effectiveRefusal ? { refusal: effectiveRefusal } : {}),
      },
      stopReason,
      usage,
      ...(effectiveRefusal ? { refusal: effectiveRefusal } : {}),
      requestId,
      ...(answeredModel ? { model: answeredModel } : {}),
    };
  }
}
