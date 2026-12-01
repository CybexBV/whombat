/**
 * Shared HTTP, SDK, and transport error classification for Digger parity routes.
 * Produces `ModelErrorInfo` with credential state, reset times, and phrasing aligned with
 * Whombat's failure classifier (`packages/agent-runtime/src/failures.ts`).
 */
import {
  type ModelCredentialState,
  type ModelErrorCode,
  type ModelErrorInfo,
  ModelTransportError,
} from '../../model/types.js';
import {
  isContextOverflowText,
  REQUEST_TOO_LARGE_STATUS,
  SHORT_LIMIT_WAIT_MAX_MS,
} from '../../usage/failures.js';
import { getHeader, type HeaderLookup, parseResetValue, toIsoUtc } from './rate-limits.js';

export type RouteErrorKind =
  | 'anthropic-api'
  | 'openai-api'
  | 'chat-completions'
  | 'chatgpt-subscription'
  | 'chatgpt-gateway';

const THIRD_PARTY_EXTRA_USAGE = /\bthird[- ]party apps (?:now )?draw from (?:your )?extra usage\b/i;
const GATEWAY_NO_ROOM = /all accounts for \S+ are rate limited(?:; next available in (\d+)s)?/i;
const QUOTA_PATTERN =
  /usage[_ ]limit|usage_not_included|hit your (usage )?limit|(?<!rate )limit (has been )?reached|insufficient[_ ]quota|quota[_ ](exceeded|exhausted)|credit balance is too low|out of (credit|budget)|billing_hard_limit|usageLimitExceeded|FreeUsageLimitError|GoUsageLimitError/i;
const CONTENT_REFUSAL_PATTERN =
  /content[_ ]polic(?:y|ies)|content[_ ]filter|safety filter|safeguards? flagged|moderation|flagged (?:this|your) (?:message|request|prompt)|refused (?:this|the|your) (?:request|prompt)|declined to (?:answer|respond)/i;
const AUTH_EXPIRED_PATTERN =
  /token[_ ]expired|oauth token (has )?expired|session (has )?expired|please log ?in again|sign in again/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Extracts a provider error object (`{ code, type, message, ... }`) from a JSON error body if present. */
export function extractErrorPayload(parsed: unknown): {
  message: string | null;
  code: string | null;
  type: string | null;
  resetsAt: number | string | null;
  resetsInSeconds: number | null;
  planType: string | null;
} {
  if (!isRecord(parsed)) {
    return { message: null, code: null, type: null, resetsAt: null, resetsInSeconds: null, planType: null };
  }
  const errObj = isRecord(parsed.error) ? parsed.error : parsed;
  const message =
    typeof errObj.message === 'string' && errObj.message.trim()
      ? errObj.message.trim()
      : typeof parsed.detail === 'string' && parsed.detail.trim()
        ? parsed.detail.trim()
        : null;
  const code = typeof errObj.code === 'string' && errObj.code.trim() ? errObj.code.trim() : null;
  const type = typeof errObj.type === 'string' && errObj.type.trim() ? errObj.type.trim() : null;
  const resetsAt =
    typeof errObj.resets_at === 'number' || typeof errObj.resets_at === 'string'
      ? errObj.resets_at
      : typeof errObj.reset_at === 'number' || typeof errObj.reset_at === 'string'
        ? errObj.reset_at
        : null;
  const resetsInSeconds =
    typeof errObj.resets_in_seconds === 'number' && Number.isFinite(errObj.resets_in_seconds)
      ? errObj.resets_in_seconds
      : null;
  const planType =
    typeof errObj.plan_type === 'string' && errObj.plan_type.trim() ? errObj.plan_type.trim() : null;
  return { message, code, type, resetsAt, resetsInSeconds, planType };
}

/** Extracts a request ID from standard Anthropic / OpenAI response headers. */
export function extractRequestId(headers: HeaderLookup | null | undefined): string | null {
  const id =
    getHeader(headers, 'request-id') ??
    getHeader(headers, 'x-request-id') ??
    getHeader(headers, 'openai-request-id');
  if (!id || id.length > 128 || !/^[A-Za-z0-9_.-]+$/.test(id)) return null;
  return id;
}

/**
 * Headers naming when a plan's whole usage window (five hours, a week) starts over. Codex sends its window headers on
 * ordinary replies too, so on a short rate limit they say nothing about how long to wait.
 */
const PLAN_WINDOW_RESET_HEADERS: ReadonlySet<string> = new Set([
  'anthropic-ratelimit-unified-reset',
  'x-codex-primary-reset-at',
  'x-codex-secondary-reset-at',
]);

/**
 * Extracts the best available reset timestamp from response headers and error body, as ISO-8601 UTC. With
 * `planWindows: false` a plan window's reset is left out, for a short rate limit that lifts long before it.
 */
export function extractResetIso(options: {
  headers?: HeaderLookup | null;
  bodyText?: string;
  parsedBody?: unknown;
  nowMs?: number;
  planWindows?: boolean;
}): string | null {
  const nowMs = options.nowMs ?? Date.now();
  const planWindows = options.planWindows ?? true;
  const bodyText = options.bodyText ?? '';

  // 1. Fusebox pool exhaustion ("next available in 2949s").
  const gwMatch = GATEWAY_NO_ROOM.exec(bodyText);
  if (gwMatch?.[1]) {
    const secs = Number(gwMatch[1]);
    if (Number.isFinite(secs) && secs >= 0) return toIsoUtc(nowMs + secs * 1000);
  }

  // 2. Provider JSON body reset fields (ChatGPT Codex `resets_at` / `resets_in_seconds`).
  const payload = extractErrorPayload(options.parsedBody);
  if (payload.resetsAt !== null) {
    const iso = parseResetValue(payload.resetsAt, { nowMs });
    if (iso) return iso;
  }
  if (payload.resetsInSeconds !== null && payload.resetsInSeconds >= 0) {
    return toIsoUtc(nowMs + payload.resetsInSeconds * 1000);
  }

  // 3. Headers: provider-specific quota resets, then Retry-After, then bucket resets.
  const headers = options.headers;
  if (!headers) return null;

  const retryAfterMs = getHeader(headers, 'retry-after-ms');
  if (retryAfterMs !== null) {
    const ms = Number(retryAfterMs);
    if (Number.isFinite(ms) && ms >= 0) return toIsoUtc(nowMs + ms);
  }

  const orderedHeaders: readonly { name: string; numericIsDelta: boolean }[] = [
    { name: 'anthropic-ratelimit-unified-reset', numericIsDelta: false },
    { name: 'x-codex-primary-reset-at', numericIsDelta: false },
    { name: 'x-codex-secondary-reset-at', numericIsDelta: false },
    { name: 'retry-after', numericIsDelta: true },
    { name: 'x-ratelimit-reset', numericIsDelta: false },
    { name: 'anthropic-ratelimit-requests-reset', numericIsDelta: false },
    { name: 'anthropic-ratelimit-tokens-reset', numericIsDelta: false },
    { name: 'x-ratelimit-reset-requests', numericIsDelta: false },
    { name: 'x-ratelimit-reset-tokens', numericIsDelta: false },
  ];

  for (const spec of orderedHeaders) {
    if (!planWindows && PLAN_WINDOW_RESET_HEADERS.has(spec.name)) continue;
    const val = getHeader(headers, spec.name);
    if (!val) continue;
    const iso = parseResetValue(val, { nowMs, numericIsDelta: spec.numericIsDelta });
    if (iso) return iso;
  }

  return null;
}

/** OpenAI's and Codex's wording for a short wait inside the error text: "Please try again in 1.2s" (or 28ms). */
const TRY_AGAIN_IN = /try again in\s*(\d+(?:\.\d+)?)\s*(ms|milliseconds?|s|secs?|seconds?)\b/i;

/**
 * How long a short rate limit asks to wait, in milliseconds: `retry-after-ms`, `Retry-After` (seconds or an HTTP
 * date), else the "try again in …" the error text names. Null when none says.
 */
export function extractRetryAfterMs(options: {
  headers?: HeaderLookup | null;
  bodyText?: string;
  nowMs?: number;
}): number | null {
  const nowMs = options.nowMs ?? Date.now();
  const positive = (ms: number): number | null => (Number.isFinite(ms) && ms > 0 ? Math.ceil(ms) : null);

  const retryAfterMs = getHeader(options.headers, 'retry-after-ms');
  if (retryAfterMs !== null && /^\d+(?:\.\d+)?$/.test(retryAfterMs)) {
    const ms = positive(Number(retryAfterMs));
    if (ms !== null) return ms;
  }
  const retryAfter = getHeader(options.headers, 'retry-after');
  if (retryAfter !== null) {
    const ms = /^\d+(?:\.\d+)?$/.test(retryAfter)
      ? positive(Number(retryAfter) * 1000)
      : positive(Date.parse(retryAfter) - nowMs);
    if (ms !== null) return ms;
  }
  const said = TRY_AGAIN_IN.exec(options.bodyText ?? '');
  if (said?.[1] && said[2]) {
    const value = Number(said[1]);
    return positive(/^m/i.test(said[2]) ? value : value * 1000);
  }
  return null;
}

/** True when a status/code/message represents a safety or content-policy refusal rather than an API error. */
export function isContentRefusalError(message: string, errorCode?: string | null): boolean {
  const combined = `${errorCode ?? ''} ${message}`;
  return CONTENT_REFUSAL_PATTERN.test(combined);
}

/** Ensures refusal phrasing matches Whombat's failure classifier (`providerDeclinedContent`). */
function formatRefusalMessage(detail: string): string {
  return /safety filter refused|content[_ ]polic|safeguards? flagged|declined to/i.test(detail)
    ? detail
    : `Safety filter refused this request: ${detail}`;
}

/**
 * Infers an equivalent HTTP status code for mid-stream SSE errors (where the HTTP response itself
 * was 200 and SDK `APIError`s carry `status: undefined`).
 */
export function inferStreamErrorStatus(errorTag: string, message: string): number {
  const combined = `${errorTag} ${message}`;
  if (THIRD_PARTY_EXTRA_USAGE.test(combined)) return 400;
  if (GATEWAY_NO_ROOM.test(combined)) return 429;
  if (/request_too_large|request exceeds the maximum size/i.test(combined)) return REQUEST_TOO_LARGE_STATUS;
  if (isContextOverflowText(combined)) return 400;
  if (/overloaded/i.test(combined)) return 529;
  if (/rate[_ ]limit|usage[_ ]limit|insufficient[_ ]quota|quota/i.test(combined)) return 429;
  if (/credit balance is too low|billing_hard_limit|payment[_ ]required/i.test(combined)) return 402;
  if (/auth|unauthorized|invalid[_ ]api[_ ]key|invalid[_ ]grant|token[_ ]expired/i.test(combined)) return 401;
  if (isContentRefusalError(message, errorTag)) return 400;
  return 500;
}

/** Classifies an HTTP error response from any parity route into a `ModelErrorInfo`. */
export function classifyRouteHttpError(options: {
  providerLabel: string;
  routeKind: RouteErrorKind;
  status: number;
  headers?: HeaderLookup | null;
  bodyText?: string;
  parsedBody?: unknown;
  requestId?: string | null;
  nowMs?: number;
}): ModelErrorInfo {
  const nowMs = options.nowMs ?? Date.now();
  const status = options.status;
  const rawText = (options.bodyText ?? '').trim();
  let parsedBody = options.parsedBody;
  if (parsedBody === undefined && rawText.startsWith('{')) {
    try {
      parsedBody = JSON.parse(rawText);
    } catch {
      // Keep raw text as-is.
    }
  }

  const payload = extractErrorPayload(parsedBody);
  const upstreamDetail = payload.message || rawText || `HTTP ${status}`;
  const errorTag = payload.code || payload.type || '';
  const requestId = options.requestId ?? extractRequestId(options.headers);
  const resetIso = extractResetIso({
    headers: options.headers,
    bodyText: `${upstreamDetail} ${rawText}`,
    parsedBody,
    nowMs,
  });

  const withRequestId = (msg: string): string => (requestId ? `${msg} (request_id=${requestId})` : msg);

  // Claude third-party extra-usage rejection (HTTP 400).
  if (THIRD_PARTY_EXTRA_USAGE.test(upstreamDetail)) {
    return {
      message: withRequestId(upstreamDetail),
      code: 'extra_usage_blocked',
      statusCode: status,
      retryable: false,
      credentialState: 'quota_exhausted',
      credentialUntil: null,
      requestId,
    };
  }

  // Fusebox gateway pool exhaustion (HTTP 429).
  if (GATEWAY_NO_ROOM.test(upstreamDetail)) {
    return {
      message: withRequestId(upstreamDetail),
      code: 'rate_limit',
      statusCode: status,
      retryable: false,
      credentialState: 'quota_exhausted',
      credentialUntil: resetIso,
      requestId,
    };
  }

  // Authentication failures (401, or 403 without content policy).
  if (status === 401 || (status === 403 && !isContentRefusalError(upstreamDetail, errorTag))) {
    const expired = AUTH_EXPIRED_PATTERN.test(`${errorTag} ${upstreamDetail}`);
    const isGateway = options.routeKind === 'chatgpt-gateway';
    const baseMsg = isGateway
      ? `${options.providerLabel} authentication failed (${status}): ${upstreamDetail}`
      : `${options.providerLabel} authentication failed (${status}): ${upstreamDetail}`;
    return {
      message: withRequestId(baseMsg),
      code: 'authentication_failed',
      statusCode: status,
      retryable: false,
      credentialState: isGateway ? null : expired ? 'auth_expired' : 'auth_revoked',
      credentialUntil: null,
      requestId,
    };
  }

  // Payment / billing / credit exhaustion (402, or 400 mentioning credit balance / billing).
  if (
    status === 402 ||
    (status === 400 &&
      /credit balance is too low|insufficient[_ ]quota|billing/i.test(`${errorTag} ${upstreamDetail}`))
  ) {
    return {
      message: withRequestId(`${options.providerLabel} billing error (${status}): ${upstreamDetail}`),
      code: 'billing_error',
      statusCode: status,
      retryable: false,
      credentialState: 'quota_exhausted',
      credentialUntil: resetIso,
      requestId,
    };
  }

  // The conversation no longer fits the model's context window, or the request is too large to take (413, whatever
  // the body says): the loop compacts and tries again, so it keeps the provider's own words, which may name the limit.
  if (
    status === REQUEST_TOO_LARGE_STATUS ||
    (status !== 429 && status < 500 && isContextOverflowText(`${errorTag} ${upstreamDetail}`))
  ) {
    return {
      message: withRequestId(
        `${options.providerLabel} context window exceeded (${status}): ${upstreamDetail}`,
      ),
      code: 'context_overflow',
      statusCode: status,
      retryable: false,
      credentialState: null,
      credentialUntil: null,
      requestId,
    };
  }

  // Rate limits and subscription usage limits (429).
  if (status === 429) {
    const tags = [payload.code, payload.type].filter((tag): tag is string => Boolean(tag));
    const unifiedRejected =
      getHeader(options.headers, 'anthropic-ratelimit-unified-status')?.toLowerCase() === 'rejected';
    // As Codex reads it: only the two limit codes, a reset time in the error itself or the header naming the window
    // that ran out mean the plan's limit. `rate_limit_exceeded` and the window headers every reply carries don't;
    // Codex waits those out and tries again.
    const codexLimitReached =
      options.routeKind === 'chatgpt-subscription' &&
      (payload.resetsAt !== null ||
        payload.resetsInSeconds !== null ||
        getHeader(options.headers, 'x-codex-rate-limit-reached-type') !== null ||
        tags.some((tag) => /^(?:usage_limit_reached|usage_not_included)$/i.test(tag)));
    // How long the limit asks to wait: from the limit itself, never from a plan window's reset hours away, which
    // would end the turn instead of waiting a second or two.
    const retryAfterMs = extractRetryAfterMs({
      headers: options.headers,
      bodyText: `${upstreamDetail} ${rawText}`,
      nowMs,
    });
    // A short limit the provider names as one (`rate_limit_exceeded`) or gives a wait of a minute or less for isn't a
    // quota, whatever its words say; a quota code still is, and so is a usage limit that asks to wait for hours.
    const saysShortLimit =
      tags.some((tag) => /^rate_limit_exceeded$/i.test(tag)) ||
      (retryAfterMs !== null && retryAfterMs <= SHORT_LIMIT_WAIT_MAX_MS);
    const isQuota =
      unifiedRejected ||
      codexLimitReached ||
      tags.some((tag) => QUOTA_PATTERN.test(tag)) ||
      (!saysShortLimit && QUOTA_PATTERN.test(`${errorTag} ${upstreamDetail}`));

    if (isQuota) {
      const msg =
        options.routeKind === 'chatgpt-subscription' && !/usage limit|limit reached/i.test(upstreamDetail)
          ? `You have hit your ChatGPT usage limit: ${upstreamDetail}`
          : `${options.providerLabel} usage limit reached (429): ${upstreamDetail}`;
      return {
        message: withRequestId(msg),
        code: 'rate_limit',
        statusCode: 429,
        retryable: false,
        credentialState: 'quota_exhausted',
        credentialUntil: resetIso,
        requestId,
      };
    }

    const shortReset =
      retryAfterMs !== null
        ? toIsoUtc(nowMs + retryAfterMs)
        : extractResetIso({
            headers: options.headers,
            bodyText: `${upstreamDetail} ${rawText}`,
            parsedBody,
            nowMs,
            planWindows: false,
          });
    return {
      message: withRequestId(`${options.providerLabel} rate limit (429): ${upstreamDetail}`),
      code: 'rate_limit',
      statusCode: 429,
      retryable: true,
      credentialState: null,
      credentialUntil: shortReset,
      ...(retryAfterMs !== null ? { retryAfterMs } : {}),
      requestId,
    };
  }

  // Overloaded (Anthropic 529 or overloaded_error).
  if (status === 529 || /overloaded/i.test(errorTag)) {
    return {
      message: withRequestId(`${options.providerLabel} overloaded (${status}): ${upstreamDetail}`),
      code: 'overloaded',
      statusCode: status,
      retryable: true,
      credentialState: 'outage',
      credentialUntil: resetIso,
      requestId,
    };
  }

  // 5xx server / gateway errors (including Fusebox 503 restart & upstream stall).
  if (status >= 500) {
    return {
      message: withRequestId(`${options.providerLabel} server error (${status}): ${upstreamDetail}`),
      code: 'server_error',
      statusCode: status,
      retryable: true,
      credentialState: 'outage',
      credentialUntil: resetIso,
      requestId,
    };
  }

  // Content policy / safety filter rejections (400 / 403 / 422).
  if (isContentRefusalError(upstreamDetail, errorTag)) {
    return {
      message: withRequestId(formatRefusalMessage(upstreamDetail)),
      code: 'request_rejected',
      statusCode: status,
      retryable: false,
      credentialState: null,
      credentialUntil: null,
      requestId,
    };
  }

  // Other 4xx request rejections (model_not_found, malformed schema, 409 relay refusals).
  return {
    message: withRequestId(`${options.providerLabel} request rejected (${status}): ${upstreamDetail}`),
    code: 'request_rejected',
    statusCode: status,
    retryable: false,
    credentialState: null,
    credentialUntil: null,
    requestId,
  };
}

interface SdkErrorLike {
  status?: unknown;
  headers?: unknown;
  error?: unknown;
  requestID?: unknown;
  request_id?: unknown;
  message?: unknown;
  name?: unknown;
  code?: unknown;
  cause?: unknown;
}

/** Classifies a thrown SDK, fetch, timeout, abort, or mid-stream error into a `ModelErrorInfo`. */
export function classifyRouteException(
  err: unknown,
  options: {
    providerLabel: string;
    routeKind: RouteErrorKind;
    signal?: AbortSignal;
    timedOut?: boolean;
    nowMs?: number;
  },
): ModelErrorInfo {
  if (err instanceof ModelTransportError) {
    return err.toErrorInfo();
  }

  if (options.timedOut) {
    return {
      message: `${options.providerLabel} request timed out`,
      code: 'timeout',
      statusCode: null,
      retryable: true,
      credentialState: null,
      credentialUntil: null,
      requestId: null,
    };
  }

  const obj = (typeof err === 'object' && err !== null ? err : {}) as SdkErrorLike;
  const name = typeof obj.name === 'string' ? obj.name : '';

  if (options.signal?.aborted || name === 'AbortError' || name === 'APIUserAbortError') {
    return {
      message: `${options.providerLabel} request cancelled`,
      code: 'cancelled',
      statusCode: null,
      retryable: false,
      credentialState: null,
      credentialUntil: null,
      requestId: null,
    };
  }

  if (name === 'APIConnectionTimeoutError' || name === 'TimeoutError') {
    return {
      message: `${options.providerLabel} request timed out`,
      code: 'timeout',
      statusCode: null,
      retryable: true,
      credentialState: null,
      credentialUntil: null,
      requestId: null,
    };
  }

  // Official SDK APIError (`@anthropic-ai/sdk` and `openai` attach `.status`, `.headers`, `.error`,
  // `.requestID` on HTTP errors, and also throw `APIError(undefined, errorPayload, ..., headers)`
  // when an SSE `event: error` arrives mid-stream).
  const sdkStatus =
    typeof obj.status === 'number' && Number.isInteger(obj.status) && obj.status >= 400 ? obj.status : null;
  if (sdkStatus !== null || name === 'APIError' || obj.error !== undefined) {
    const headers =
      obj.headers instanceof Headers || (typeof obj.headers === 'object' && obj.headers !== null)
        ? (obj.headers as HeaderLookup)
        : null;
    const reqId =
      typeof obj.requestID === 'string'
        ? obj.requestID
        : typeof obj.request_id === 'string'
          ? obj.request_id
          : null;
    const bodyText = typeof obj.message === 'string' ? obj.message : '';
    const parsedPayload = extractErrorPayload(obj.error);
    const errorTag =
      parsedPayload.code || parsedPayload.type || (typeof obj.code === 'string' ? obj.code : '');
    const status = sdkStatus ?? inferStreamErrorStatus(errorTag, parsedPayload.message || bodyText);
    return classifyRouteHttpError({
      providerLabel: options.providerLabel,
      routeKind: options.routeKind,
      status,
      headers,
      bodyText: parsedPayload.message || bodyText,
      parsedBody: obj.error,
      requestId: reqId,
      nowMs: options.nowMs,
    });
  }

  // Mid-stream or network failure.
  const baseMessage = err instanceof Error ? err.message : String(err);
  const cause = obj.cause instanceof Error ? obj.cause.message : '';
  const causeCode =
    typeof obj.cause === 'object' && obj.cause !== null && 'code' in obj.cause
      ? String((obj.cause as { code?: unknown }).code ?? '')
      : typeof obj.code === 'string'
        ? obj.code
        : '';
  const fullMessage =
    [baseMessage, causeCode, cause].filter((part) => part && !baseMessage.includes(part)).join(': ') ||
    baseMessage;

  if (/overloaded/i.test(fullMessage)) {
    return {
      message: fullMessage,
      code: 'overloaded',
      statusCode: 529,
      retryable: true,
      credentialState: 'outage',
      credentialUntil: null,
      requestId: null,
    };
  }

  if (GATEWAY_NO_ROOM.test(fullMessage)) {
    return {
      message: fullMessage,
      code: 'rate_limit',
      statusCode: 429,
      retryable: false,
      credentialState: 'quota_exhausted',
      credentialUntil: extractResetIso({ bodyText: fullMessage, nowMs: options.nowMs }),
      requestId: null,
    };
  }

  if (isContentRefusalError(fullMessage)) {
    return {
      message: formatRefusalMessage(fullMessage),
      code: 'request_rejected',
      statusCode: null,
      retryable: false,
      credentialState: null,
      credentialUntil: null,
      requestId: null,
    };
  }

  if (/timed out|ETIMEDOUT/i.test(fullMessage)) {
    return {
      message: `${options.providerLabel} request timed out: ${fullMessage}`,
      code: 'timeout',
      statusCode: null,
      retryable: true,
      credentialState: null,
      credentialUntil: null,
      requestId: null,
    };
  }

  const code: ModelErrorCode = 'upstream_incomplete';
  const credentialState: ModelCredentialState | null =
    /ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|fetch failed|socket hang up|connection|Fusebox stopped/i.test(
      fullMessage,
    )
      ? 'outage'
      : null;

  return {
    message: fullMessage || `${options.providerLabel} stream ended unexpectedly`,
    code,
    statusCode: null,
    retryable: true,
    credentialState,
    credentialUntil: null,
    requestId: null,
  };
}

/** Combines an optional caller `AbortSignal` and an optional request timeout into one abort controller. */
export function createRequestAbort(
  callerSignal: AbortSignal | undefined,
  timeoutMs: number | undefined,
): {
  signal: AbortSignal;
  isTimedOut(): boolean;
  cleanup(): void;
} {
  const controller = new AbortController();
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const onCallerAbort = () => {
    controller.abort(callerSignal?.reason ?? new Error('Request cancelled'));
  };

  if (callerSignal) {
    if (callerSignal.aborted) {
      controller.abort(callerSignal.reason ?? new Error('Request cancelled'));
    } else {
      callerSignal.addEventListener('abort', onCallerAbort, { once: true });
    }
  }

  if (timeoutMs !== undefined && Number.isFinite(timeoutMs) && timeoutMs > 0 && !controller.signal.aborted) {
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort(new Error(`Request timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    timer.unref?.();
  }

  return {
    signal: controller.signal,
    isTimedOut: () => timedOut,
    cleanup: () => {
      if (timer) clearTimeout(timer);
      callerSignal?.removeEventListener('abort', onCallerAbort);
    },
  };
}
