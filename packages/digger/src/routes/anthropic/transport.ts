/**
 * Anthropic API key `ModelTransport` built on `@anthropic-ai/sdk`.
 * Supports streaming text, thinking/effort, prompt-cache breakpoints, tool calls, rate-limit
 * headers, abort/timeouts, and error classification compatible with Whombat's failure classifier.
 */
import Anthropic from '@anthropic-ai/sdk';
import type { RawMessageStreamEvent } from '@anthropic-ai/sdk/resources/messages/messages.js';
import { answeredModelName } from '../../claude/catalog.js';
import type {
  ModelAssistantMessage,
  ModelContentBlock,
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
import { parseAnthropicRateLimitHeaders } from '../shared/rate-limits.js';
import { parseToolArguments, resolveApiKey, trimTrailingSlashes } from '../shared/transforms.js';
import { buildAnthropicParams, DEFAULT_ANTHROPIC_MAX_TOKENS } from './convert.js';

export const DEFAULT_ANTHROPIC_BASE_URL = 'https://api.anthropic.com';
export const DEFAULT_ANTHROPIC_TIMEOUT_MS = 180_000;

export interface AnthropicApiTransportOptions {
  /** Anthropic API key (inline). Provide either `apiKey` or `apiKeyFile`. */
  apiKey?: string;
  /** Path to a 0600 file containing the Anthropic API key (read per request). */
  apiKeyFile?: string;
  /** API base URL (default `https://api.anthropic.com`). */
  baseUrl?: string;
  /** Extra HTTP headers forwarded with every request. */
  headers?: Readonly<Record<string, string>>;
  /** Custom `fetch` implementation (tests or proxies). */
  fetch?: typeof globalThis.fetch;
  /** Default `max_tokens` when `request.maxTokens` is omitted (default `16384`). */
  defaultMaxTokens?: number;
  /** Default request timeout in milliseconds (default `180000`). */
  timeoutMs?: number;
  /** Optional explicit thinking budget for budget-mode models. */
  thinkingBudgetTokens?: number;
  /** Disable automatic prompt-cache breakpoints. */
  disablePromptCaching?: boolean;
  /** Optional clock override for deterministic reset-time calculations in tests. */
  now?: () => number;
}

interface ActiveToolSlot {
  slotIndex: number;
  id: string;
  name: string;
  rawJson: string;
  initialInput?: Record<string, unknown>;
}

interface ActiveThinkingSlot {
  text: string;
  signature: string;
  redacted?: boolean;
  redactedData?: string;
}

function mapStopReason(raw: string | null | undefined, hasToolCalls: boolean): ModelStopReason {
  switch (raw) {
    case 'refusal':
    case 'sensitive':
      return 'refusal';
    case 'max_tokens':
    case 'model_context_window_exceeded':
      return 'max_tokens';
    case 'stop_sequence':
      return 'stop_sequence';
    case 'tool_use':
      return 'tool_use';
    case 'end_turn':
    case 'pause_turn':
      return hasToolCalls ? 'tool_use' : 'end_turn';
    default:
      return hasToolCalls ? 'tool_use' : 'end_turn';
  }
}

export class AnthropicApiModelTransport implements ModelTransport {
  readonly name = 'anthropic-api';
  readonly #options: AnthropicApiTransportOptions;

  constructor(options: AnthropicApiTransportOptions) {
    this.#options = options;
  }

  close(): void {
    return;
  }

  async *stream(request: ModelRequest): AsyncIterable<ModelEvent> {
    const nowMs = this.#options.now ? this.#options.now() : Date.now();
    const timeoutMs = request.timeoutMs ?? this.#options.timeoutMs ?? DEFAULT_ANTHROPIC_TIMEOUT_MS;
    const abort = createReplyTimeout(request.signal, timeoutMs);

    try {
      if (abort.signal.aborted) {
        yield {
          type: 'error',
          error: classifyRouteException(new Error('Request cancelled'), {
            providerLabel: 'Anthropic API',
            routeKind: 'anthropic-api',
            signal: request.signal,
            timedOut: abort.isTimedOut(),
            nowMs,
          }),
        };
        return;
      }

      const apiKey = await resolveApiKey({
        apiKey: this.#options.apiKey,
        apiKeyFile: this.#options.apiKeyFile,
        required: true,
        providerLabel: 'Anthropic',
      });

      const params = buildAnthropicParams(request, {
        defaultMaxTokens: this.#options.defaultMaxTokens ?? DEFAULT_ANTHROPIC_MAX_TOKENS,
        thinkingBudgetTokens: this.#options.thinkingBudgetTokens,
        disablePromptCaching: this.#options.disablePromptCaching,
      });

      const client = new Anthropic({
        apiKey: apiKey as string,
        baseURL: trimTrailingSlashes(this.#options.baseUrl ?? DEFAULT_ANTHROPIC_BASE_URL),
        maxRetries: 0,
        ...(this.#options.headers ? { defaultHeaders: { ...this.#options.headers } } : {}),
        ...(this.#options.fetch ? { fetch: this.#options.fetch } : {}),
      });

      const { data: sdkStream, response } = await client.messages
        .create(params, {
          signal: abort.signal,
          timeout: timeoutMs,
          maxRetries: 0,
        })
        .withResponse();

      const requestId = extractRequestId(response.headers);
      const headerRateLimit = parseAnthropicRateLimitHeaders(response.headers, { nowMs });
      if (headerRateLimit) {
        yield { type: 'rate_limit', reading: headerRateLimit };
      }

      let fullText = '';
      let fullThinking = '';
      let rawStopReason: string | null = null;
      let refusalText: string | null = null;
      let sawTerminal = false;
      // The model the API says answered, which can differ from the one asked for (an alias, a gateway's choice).
      let answeredModel: string | null = null;

      let uncachedInputTokens = 0;
      let outputTokens = 0;
      let cacheReadTokens = 0;
      let cacheWriteTokens = 0;
      let reasoningTokens: number | undefined;

      const contentBlocks: ModelContentBlock[] = [];
      const textBlockByIndex = new Map<number, { blockIndex: number }>();
      const thinkingByIndex = new Map<number, ActiveThinkingSlot>();
      const toolByIndex = new Map<number, ActiveToolSlot>();
      const finalizedCalls: ModelToolCall[] = [];
      let nextToolSlot = 0;

      type StreamItem = RawMessageStreamEvent | { type: 'error'; error?: unknown };
      for await (const event of abort.watch(sdkStream as unknown as AsyncIterable<StreamItem>)) {
        if (abort.signal.aborted) {
          throw new Error('Request cancelled');
        }

        if (event.type === 'error') {
          const errObj =
            typeof event.error === 'object' && event.error !== null
              ? (event.error as { type?: string; message?: string })
              : {};
          const status = inferStreamErrorStatus(errObj.type ?? '', errObj.message ?? '');
          yield {
            type: 'error',
            error: classifyRouteHttpError({
              providerLabel: 'Anthropic API',
              routeKind: 'anthropic-api',
              status,
              headers: response.headers,
              parsedBody: { error: errObj },
              bodyText: errObj.message ?? 'Anthropic stream error',
              requestId,
              nowMs: this.#options.now ? this.#options.now() : Date.now(),
            }),
          };
          return;
        }

        if (event.type === 'message_start') {
          answeredModel = answeredModelName(event.message.model) ?? answeredModel;
          const msgUsage = event.message.usage;
          uncachedInputTokens = msgUsage.input_tokens ?? 0;
          outputTokens = msgUsage.output_tokens ?? 0;
          cacheReadTokens = msgUsage.cache_read_input_tokens ?? 0;
          cacheWriteTokens = msgUsage.cache_creation_input_tokens ?? 0;
        } else if (event.type === 'content_block_start') {
          const block = event.content_block;
          if (block.type === 'text') {
            const initial = block.text ?? '';
            contentBlocks.push({ type: 'text', text: initial });
            textBlockByIndex.set(event.index, { blockIndex: contentBlocks.length - 1 });
            if (initial) {
              fullText += initial;
              yield { type: 'text_delta', text: initial };
            }
          } else if (block.type === 'thinking') {
            const initial = block.thinking ?? '';
            thinkingByIndex.set(event.index, { text: initial, signature: block.signature ?? '' });
            if (initial) {
              fullThinking += initial;
              yield { type: 'thinking_delta', text: initial };
            }
          } else if (block.type === 'redacted_thinking') {
            thinkingByIndex.set(event.index, {
              text: '',
              signature: '',
              redacted: true,
              redactedData: block.data,
            });
          } else if (block.type === 'tool_use') {
            const slotIndex = nextToolSlot++;
            const initialInput =
              typeof block.input === 'object' && block.input !== null && !Array.isArray(block.input)
                ? (block.input as Record<string, unknown>)
                : undefined;
            toolByIndex.set(event.index, {
              slotIndex,
              id: block.id,
              name: block.name,
              rawJson: '',
              ...(initialInput && Object.keys(initialInput).length > 0 ? { initialInput } : {}),
            });
            yield { type: 'tool_call_start', index: slotIndex, id: block.id, name: block.name };
          }
        } else if (event.type === 'content_block_delta') {
          const delta = event.delta;
          if (delta.type === 'text_delta') {
            const ref = textBlockByIndex.get(event.index);
            if (ref) {
              const target = contentBlocks[ref.blockIndex];
              if (target && target.type === 'text') {
                target.text += delta.text;
              }
            }
            fullText += delta.text;
            if (delta.text) {
              yield { type: 'text_delta', text: delta.text };
            }
          } else if (delta.type === 'thinking_delta') {
            const slot = thinkingByIndex.get(event.index);
            if (slot) slot.text += delta.thinking;
            fullThinking += delta.thinking;
            if (delta.thinking) {
              yield { type: 'thinking_delta', text: delta.thinking };
            }
          } else if (delta.type === 'signature_delta') {
            const slot = thinkingByIndex.get(event.index);
            if (slot) slot.signature += delta.signature;
          } else if (delta.type === 'input_json_delta') {
            const slot = toolByIndex.get(event.index);
            if (slot) {
              slot.rawJson += delta.partial_json;
              if (delta.partial_json) {
                yield {
                  type: 'tool_call_delta',
                  index: slot.slotIndex,
                  id: slot.id,
                  argumentsDelta: delta.partial_json,
                };
              }
            }
          }
        } else if (event.type === 'content_block_stop') {
          const thinkingSlot = thinkingByIndex.get(event.index);
          if (thinkingSlot) {
            thinkingByIndex.delete(event.index);
            if (thinkingSlot.redacted && thinkingSlot.redactedData) {
              contentBlocks.push({ type: 'redacted_thinking', data: thinkingSlot.redactedData });
            } else if (thinkingSlot.text || thinkingSlot.signature) {
              contentBlocks.push({
                type: 'thinking',
                thinking: thinkingSlot.text,
                ...(thinkingSlot.signature ? { signature: thinkingSlot.signature } : {}),
              });
            }
          }
          const toolSlot = toolByIndex.get(event.index);
          if (toolSlot) {
            toolByIndex.delete(event.index);
            const parsed =
              !toolSlot.rawJson.trim() && toolSlot.initialInput
                ? { input: toolSlot.initialInput }
                : parseToolArguments(toolSlot.rawJson);
            const call: ModelToolCall = {
              id: toolSlot.id,
              name: toolSlot.name,
              input: parsed.input,
              ...(parsed.rawArguments !== undefined ? { rawArguments: parsed.rawArguments } : {}),
              ...(parsed.unparsed ? { unparsed: true } : {}),
            };
            finalizedCalls.push(call);
            if (!call.unparsed) {
              contentBlocks.push({
                type: 'tool_use',
                id: call.id,
                name: call.name,
                input: call.input,
              });
            }
            yield { type: 'tool_call', call };
          }
        } else if (event.type === 'message_delta') {
          if (event.delta.stop_reason) {
            rawStopReason = event.delta.stop_reason;
          }
          const stopDetails = (
            event.delta as { stop_details?: { explanation?: string; category?: string } | null }
          ).stop_details;
          if (rawStopReason === 'refusal' || rawStopReason === 'sensitive') {
            const detail =
              typeof stopDetails?.explanation === 'string' && stopDetails.explanation.trim()
                ? stopDetails.explanation.trim()
                : typeof stopDetails?.category === 'string' && stopDetails.category
                  ? `Safety filter refused this request (${stopDetails.category}).`
                  : 'The model declined to answer this request.';
            refusalText = detail;
          }
          if (event.usage) {
            if (event.usage.input_tokens != null) uncachedInputTokens = event.usage.input_tokens;
            if (event.usage.output_tokens != null) outputTokens = event.usage.output_tokens;
            if (event.usage.cache_read_input_tokens != null)
              cacheReadTokens = event.usage.cache_read_input_tokens;
            if (event.usage.cache_creation_input_tokens != null) {
              cacheWriteTokens = event.usage.cache_creation_input_tokens;
            }
            const thinkingTokens = (
              event.usage as { output_tokens_details?: { thinking_tokens?: number } | null }
            ).output_tokens_details?.thinking_tokens;
            if (typeof thinkingTokens === 'number') {
              reasoningTokens = thinkingTokens;
            }
          }
        } else if (event.type === 'message_stop') {
          sawTerminal = true;
        }
      }

      if (abort.signal.aborted) {
        throw new Error('Request cancelled');
      }

      if (!sawTerminal && rawStopReason === null) {
        yield {
          type: 'error',
          error: {
            message: 'Anthropic API stream disconnected before a stop reason.',
            code: 'upstream_incomplete',
            retryable: true,
            statusCode: null,
            credentialState: 'outage',
            requestId,
          },
        };
        return;
      }

      // Close any unclosed tool calls (e.g. cut off at max_tokens) as unparsed calls.
      for (const slot of toolByIndex.values()) {
        const parsed = parseToolArguments(slot.rawJson);
        const call: ModelToolCall = {
          id: slot.id,
          name: slot.name,
          input: parsed.input,
          ...(parsed.rawArguments !== undefined ? { rawArguments: parsed.rawArguments } : {}),
          ...(parsed.unparsed ? { unparsed: true } : {}),
        };
        finalizedCalls.push(call);
        yield { type: 'tool_call', call };
      }

      const refused = rawStopReason === 'refusal' || rawStopReason === 'sensitive';
      const visibleCalls = refused ? [] : finalizedCalls;
      const stopReason = mapStopReason(rawStopReason, visibleCalls.length > 0);
      const effectiveRefusal = refused
        ? (refusalText ?? (fullText.trim() || 'The model declined to answer this request.'))
        : null;

      const hasRichBlocks = contentBlocks.some(
        (b) => b.type === 'thinking' || b.type === 'redacted_thinking',
      );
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
        requestId,
        ...(answeredModel ? { model: answeredModel } : {}),
      };
    } catch (err) {
      yield {
        type: 'error',
        error: classifyRouteException(err, {
          providerLabel: 'Anthropic API',
          routeKind: 'anthropic-api',
          signal: request.signal,
          timedOut: abort.isTimedOut(),
          nowMs: this.#options.now ? this.#options.now() : Date.now(),
        }),
      };
    } finally {
      abort.cleanup();
    }
  }
}
