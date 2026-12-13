/**
 * ChatGPT subscription `ModelTransport` against OpenAI's Codex backend
 * (`https://chatgpt.com/backend-api/codex/responses`), using the person's login stored in
 * Hermes's `auth.json` under the shared `auth.lock`, identifying itself with Whombat's own
 * `originator` (`whombat`) rather than pretending to be another CLI.
 */
import type { ModelEvent, ModelRequest, ModelTransport } from '../../model/types.js';
import { createReplyTimeout } from '../openai/reply-timeout.js';
import { buildResponsesRequestBody, processResponsesStreamEvents } from '../openai/responses-shared.js';
import { classifyRouteException, classifyRouteHttpError, extractRequestId } from '../shared/errors.js';
import { parseCodexRateLimitHeaders } from '../shared/rate-limits.js';
import { parseSseJsonEvents } from '../shared/sse.js';
import { trimTrailingSlashes } from '../shared/transforms.js';
import { ChatGptAuthStore, DEFAULT_CODEX_BASE_URL, extractCodexAccountHeaders } from './auth-store.js';

export const WHOMBAT_CODEX_ORIGINATOR = 'whombat';
export const WHOMBAT_CODEX_USER_AGENT = 'Whombat/0.2.0';
export const DEFAULT_CHATGPT_TIMEOUT_MS = 180_000;

export interface ChatGptCodexTransportOptions {
  /** Person's Hermes profile directory containing `auth.json` and `auth.lock`. */
  profileDir: string;
  /** Optional shared `ChatGptAuthStore` instance (defaults to one created for `profileDir`). */
  authStore?: ChatGptAuthStore;
  /** Codex backend base URL (default `https://chatgpt.com/backend-api/codex`). */
  baseUrl?: string;
  /** OAuth token endpoint override (tests). */
  tokenUrl?: string;
  /** Whombat's own originator header value (default `'whombat'`). */
  originator?: string;
  /** User-Agent header value (default `'Whombat/0.2.0'`). */
  userAgent?: string;
  /** Fast replies (`service_tier: 'priority'`), matching Whombat's ChatGPT fast setting. */
  fast?: boolean;
  /** Optional session ID for prompt caching (`prompt_cache_key` & `session-id` header). */
  sessionId?: string;
  /** Text verbosity (`low` | `medium` | `high`; default `'medium'`). */
  textVerbosity?: 'low' | 'medium' | 'high';
  /** Extra HTTP headers merged before required identity/account headers. */
  headers?: Readonly<Record<string, string>>;
  /** Custom `fetch` implementation (tests). */
  fetch?: typeof globalThis.fetch;
  /** Default request timeout in milliseconds (default `180000`). */
  timeoutMs?: number;
  /** Maximum milliseconds to wait for `auth.lock` (default `30000`). */
  lockWaitMs?: number;
  /** Refresh skew in seconds (default `120`). */
  refreshSkewSeconds?: number;
  /** Optional clock override for deterministic tests. */
  now?: () => number;
  /** Optional override for the `flock` binary path. */
  flockBin?: string;
}

/** Resolves the Codex `/responses` URL from a base URL (official or loopback fake). */
export function resolveCodexResponsesUrl(baseUrl?: string): string {
  const raw = trimTrailingSlashes((baseUrl ?? DEFAULT_CODEX_BASE_URL).trim());
  if (!raw) return `${DEFAULT_CODEX_BASE_URL}/responses`;
  if (raw.endsWith('/responses')) return raw;
  if (raw.endsWith('/codex')) return `${raw}/responses`;
  if (raw.endsWith('/backend-api')) return `${raw}/codex/responses`;
  return `${raw}/responses`;
}

/** Builds request headers for `chatgpt.com/backend-api/codex/responses` with Whombat's originator. */
export function buildCodexRequestHeaders(options: {
  accessToken: string;
  originator: string;
  userAgent: string;
  sessionId?: string;
  extraHeaders?: Readonly<Record<string, string>>;
}): Headers {
  const headers = new Headers(options.extraHeaders ?? {});
  headers.set('authorization', `Bearer ${options.accessToken}`);
  headers.set('originator', options.originator);
  headers.set('user-agent', options.userAgent);
  headers.set('openai-beta', 'responses=experimental');
  headers.set('accept', 'text/event-stream');
  headers.set('content-type', 'application/json');

  const accountHeaders = extractCodexAccountHeaders(options.accessToken);
  for (const [k, v] of Object.entries(accountHeaders)) {
    headers.set(k, v);
  }
  if (options.sessionId) {
    headers.set('session-id', options.sessionId);
    headers.set('x-client-request-id', options.sessionId);
  }
  return headers;
}

export class ChatGptCodexModelTransport implements ModelTransport {
  readonly name = 'chatgpt-subscription-codex';
  readonly #options: ChatGptCodexTransportOptions;
  readonly #authStore: ChatGptAuthStore;
  readonly #originator: string;
  readonly #userAgent: string;

  constructor(options: ChatGptCodexTransportOptions) {
    this.#options = options;
    this.#originator = options.originator?.trim() || WHOMBAT_CODEX_ORIGINATOR;
    this.#userAgent = options.userAgent?.trim() || WHOMBAT_CODEX_USER_AGENT;
    this.#authStore =
      options.authStore ??
      new ChatGptAuthStore({
        profileDir: options.profileDir,
        tokenUrl: options.tokenUrl,
        lockWaitMs: options.lockWaitMs,
        refreshSkewSeconds: options.refreshSkewSeconds,
        userAgent: this.#userAgent,
        fetch: options.fetch,
        now: options.now,
        flockBin: options.flockBin,
      });
  }

  close(): void {
    return;
  }

  async *stream(request: ModelRequest): AsyncIterable<ModelEvent> {
    const nowMs = this.#options.now ? this.#options.now() : Date.now();
    const timeoutMs = request.timeoutMs ?? this.#options.timeoutMs ?? DEFAULT_CHATGPT_TIMEOUT_MS;
    const abort = createReplyTimeout(request.signal, timeoutMs);

    try {
      if (abort.signal.aborted) {
        yield {
          type: 'error',
          error: classifyRouteException(new Error('Request cancelled'), {
            providerLabel: 'ChatGPT',
            routeKind: 'chatgpt-subscription',
            signal: request.signal,
            timedOut: abort.isTimedOut(),
            nowMs,
          }),
        };
        return;
      }

      const body = buildResponsesRequestBody(request, {
        requireInstructions: true,
        textVerbosity: this.#options.textVerbosity ?? 'medium',
        serviceTier: this.#options.fast ? 'priority' : undefined,
        promptCacheKey: this.#options.sessionId,
        allowCacheRetention: false,
        // The ChatGPT Codex backend rejects `max_output_tokens`, so omit it even when a request sets a cap.
        allowMaxOutputTokens: false,
      });
      const bodyJson = JSON.stringify(body);
      const fetchImpl = this.#options.fetch ?? globalThis.fetch;

      let cred = await this.#authStore.resolve({ signal: abort.signal });
      let endpoint = resolveCodexResponsesUrl(this.#options.baseUrl ?? cred.baseUrl);

      const post = (accessToken: string, url: string) =>
        fetchImpl(url, {
          method: 'POST',
          headers: buildCodexRequestHeaders({
            accessToken,
            originator: this.#originator,
            userAgent: this.#userAgent,
            sessionId: this.#options.sessionId,
            extraHeaders: this.#options.headers,
          }),
          body: bodyJson,
          signal: abort.signal,
        });

      let response = await post(cred.accessToken, endpoint);

      // Reactive 401 refresh: re-check under auth.lock (adopts peer refresh or refreshes once).
      if (response.status === 401 && cred.refreshable) {
        await response.body?.cancel().catch(() => undefined);
        cred = await this.#authStore.resolve({
          forceRefresh: true,
          failedAccessToken: cred.accessToken,
          signal: abort.signal,
        });
        endpoint = resolveCodexResponsesUrl(this.#options.baseUrl ?? cred.baseUrl);
        response = await post(cred.accessToken, endpoint);
      }

      const requestId = extractRequestId(response.headers);
      const headerRateLimit = parseCodexRateLimitHeaders(response.headers, {
        nowMs: this.#options.now ? this.#options.now() : Date.now(),
      });
      if (headerRateLimit) {
        yield { type: 'rate_limit', reading: headerRateLimit };
      }

      if (!response.ok) {
        const bodyText = await response.text().catch(() => '');
        yield {
          type: 'error',
          error: classifyRouteHttpError({
            providerLabel: 'ChatGPT',
            routeKind: 'chatgpt-subscription',
            status: response.status,
            headers: response.headers,
            bodyText,
            requestId,
            nowMs: this.#options.now ? this.#options.now() : Date.now(),
          }),
        };
        return;
      }

      yield* processResponsesStreamEvents(
        abort.watch(parseSseJsonEvents(response, abort.signal, { onBytes: abort.touch })),
        {
          providerLabel: 'ChatGPT',
          routeKind: 'chatgpt-subscription',
          headers: response.headers,
          requestId,
          signal: abort.signal,
          emitCodexRateLimits: true,
          now: this.#options.now,
        },
      );
    } catch (err) {
      yield {
        type: 'error',
        error: classifyRouteException(err, {
          providerLabel: 'ChatGPT',
          routeKind: 'chatgpt-subscription',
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
