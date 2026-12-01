/**
 * OpenAI API key `ModelTransport` built on the official `openai` SDK (Responses API).
 * Supports streaming text, reasoning effort, tool calls, cache usage fields, rate-limit headers,
 * abort/timeouts, and error classification compatible with Whombat's failure classifier.
 */
import OpenAI from 'openai';
import type { ResponseCreateParamsStreaming } from 'openai/resources/responses/responses.js';
import type { ModelEvent, ModelRequest, ModelTransport } from '../../model/types.js';
import { classifyRouteException, extractRequestId, type RouteErrorKind } from '../shared/errors.js';
import { parseOpenAiRateLimitHeaders } from '../shared/rate-limits.js';
import { resolveApiKey, trimTrailingSlashes } from '../shared/transforms.js';
import { createReplyTimeout } from './reply-timeout.js';
import { buildResponsesRequestBody, processResponsesStreamEvents } from './responses-shared.js';

export const DEFAULT_OPENAI_BASE_URL = 'https://api.openai.com/v1';
export const DEFAULT_OPENAI_TIMEOUT_MS = 180_000;

export interface OpenAiResponsesTransportOptions {
  /** OpenAI API key (inline). Provide either `apiKey` or `apiKeyFile`. */
  apiKey?: string;
  /** Path to a 0600 file containing the OpenAI API key (read per request). */
  apiKeyFile?: string;
  /** API base URL (default `https://api.openai.com/v1`). */
  baseUrl?: string;
  /** Extra HTTP headers forwarded with every request. */
  headers?: Readonly<Record<string, string>>;
  /** Custom `fetch` implementation (tests or proxies). */
  fetch?: typeof globalThis.fetch;
  /** Optional `service_tier` forwarded to the Responses API. */
  serviceTier?: ResponseCreateParamsStreaming['service_tier'];
  /** Optional prompt cache key (e.g. session ID) forwarded as `prompt_cache_key`. */
  promptCacheKey?: string;
  /** Default request timeout in milliseconds (default `180000`). */
  timeoutMs?: number;
  /** Transport name override (used by the gateway wrapper). */
  name?: string;
  /** Human-readable provider label used in error messages (default `'OpenAI API'`). */
  providerLabel?: string;
  /** Error classification kind (default `'openai-api'`). */
  routeKind?: RouteErrorKind;
  /** Suppress emitting `rate_limit` header readings (true on the AI gateway). */
  suppressRateLimits?: boolean;
  /** Optional clock override for deterministic reset-time calculations in tests. */
  now?: () => number;
}

export class OpenAiResponsesModelTransport implements ModelTransport {
  readonly name: string;
  readonly #options: OpenAiResponsesTransportOptions;
  readonly #providerLabel: string;
  readonly #routeKind: RouteErrorKind;

  constructor(options: OpenAiResponsesTransportOptions) {
    this.#options = options;
    this.name = options.name ?? 'openai-responses';
    this.#providerLabel = options.providerLabel ?? 'OpenAI API';
    this.#routeKind = options.routeKind ?? 'openai-api';
  }

  close(): void {
    return;
  }

  async *stream(request: ModelRequest): AsyncIterable<ModelEvent> {
    const nowMs = this.#options.now ? this.#options.now() : Date.now();
    const timeoutMs = request.timeoutMs ?? this.#options.timeoutMs ?? DEFAULT_OPENAI_TIMEOUT_MS;
    const abort = createReplyTimeout(request.signal, timeoutMs);

    try {
      if (abort.signal.aborted) {
        yield {
          type: 'error',
          error: classifyRouteException(new Error('Request cancelled'), {
            providerLabel: this.#providerLabel,
            routeKind: this.#routeKind,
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
        providerLabel: this.#providerLabel,
      });

      const body = buildResponsesRequestBody(request, {
        requireInstructions: false,
        serviceTier: this.#options.serviceTier,
        promptCacheKey: this.#options.promptCacheKey,
        allowCacheRetention: this.#routeKind === 'openai-api',
        allowMaxOutputTokens: true,
      });

      const client = new OpenAI({
        apiKey: apiKey as string,
        baseURL: trimTrailingSlashes(this.#options.baseUrl ?? DEFAULT_OPENAI_BASE_URL),
        maxRetries: 0,
        ...(this.#options.headers ? { defaultHeaders: { ...this.#options.headers } } : {}),
        ...(this.#options.fetch ? { fetch: this.#options.fetch } : {}),
      });

      const { data: sdkStream, response } = await client.responses
        .create(body, {
          signal: abort.signal,
          timeout: timeoutMs,
          maxRetries: 0,
        })
        .withResponse();

      const requestId = extractRequestId(response.headers);
      if (!this.#options.suppressRateLimits) {
        const headerRateLimit = parseOpenAiRateLimitHeaders(response.headers, { nowMs });
        if (headerRateLimit) {
          yield { type: 'rate_limit', reading: headerRateLimit };
        }
      }

      yield* processResponsesStreamEvents(
        abort.watch(sdkStream as unknown as AsyncIterable<Record<string, unknown>>),
        {
          providerLabel: this.#providerLabel,
          routeKind: this.#routeKind,
          headers: response.headers,
          requestId,
          signal: abort.signal,
          emitCodexRateLimits: false,
          now: this.#options.now,
        },
      );
    } catch (err) {
      yield {
        type: 'error',
        error: classifyRouteException(err, {
          providerLabel: this.#providerLabel,
          routeKind: this.#routeKind,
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
