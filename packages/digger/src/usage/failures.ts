/**
 * Model failure mapping for Digger producing `TurnEvent` error events worded and signalled so
 * `packages/agent-runtime/src/failures.ts` (`classifyTurnFailure`, `claudePlanResetAt`,
 * `claudeExtraUsageRequired`, `gatewayRoomAt`, `providerDeclinedContent`) classifies every failure
 * identically to Hermes and DirectSDK.
 */

import type { ModelErrorInfo } from '../model/types.js';

/** Matches `RunSignalState` from `@whombat/agent-runtime`. */
export type DiggerCredentialState = 'quota_exhausted' | 'auth_expired' | 'auth_revoked' | 'outage';

/** Matches the `type: 'error'` variant of `TurnEvent` (`packages/agent-runtime/src/contract.ts`). */
export interface DiggerTurnErrorEvent {
  type: 'error';
  message: string;
  retryable: boolean;
  credentialState?: DiggerCredentialState;
  credentialUntil?: string;
  code?: string;
}

/** Structured failure reasons raised by Digger's model client or Claude Code driver. */
export type ModelFailure =
  | {
      kind: 'plan_limit';
      /** When the plan window resets (ISO string, Date, or epoch ms). */
      resetsAt?: string | Date | number | null;
      detail?: string;
      code?: string;
    }
  | {
      kind: 'extra_usage_required';
      detail?: string;
      code?: string;
    }
  | {
      kind: 'extra_usage_check_failed';
      detail?: string;
      code?: string;
    }
  | {
      kind: 'gateway_no_room';
      model: string;
      retryAfterSeconds?: number | null;
      detail?: string;
      code?: string;
      now?: Date;
    }
  | {
      kind: 'signin';
      revoked?: boolean;
      detail?: string;
      code?: string;
    }
  | {
      kind: 'refused';
      detail?: string;
      code?: string;
    }
  | {
      kind: 'outage';
      status?: number;
      detail?: string;
      code?: string;
    }
  | {
      kind: 'rate_limit';
      retryAfterSeconds?: number | null;
      detail?: string;
      code?: string;
    }
  | {
      kind: 'gateway_restarting';
      cutShort?: boolean;
      detail?: string;
      code?: string;
    }
  | {
      kind: 'network';
      detail?: string;
      code?: string;
    }
  | {
      kind: 'client_missing';
      binary?: string;
      detail?: string;
      code?: string;
    }
  | {
      kind: 'wall_time';
      detail?: string;
      code?: string;
    }
  | {
      kind: 'context_overflow';
      code?: string;
    }
  | {
      kind: 'unknown';
      detail: string;
      retryable?: boolean;
      code?: string;
    };

/** Unstructured error from a model HTTP response, Claude Code CLI stream, or subprocess failure. */
export interface RawModelError {
  message?: string | null;
  status?: number | null;
  code?: string | null;
  resetsAt?: string | Date | number | null;
  retryAfterSeconds?: number | null;
  model?: string | null;
}

const MAX_ERROR_CHARS = 500;

const EXTRA_USAGE_RE = /\bthird[- ]party apps (?:now )?draw from (?:your )?extra usage\b/i;
const EXTRA_USAGE_PROBE_RE = /could not check whether this Claude account is drawing paid extra usage/i;
const PLAN_RESET_RE = /\bplan limit resets at (\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z)/i;
const GATEWAY_NO_ROOM_RE = /all accounts for (\S+) are rate limited(?:; next available in (\d+)s)?/i;
const REFUSED_RE =
  /safety filter refused|content[_ ]polic(?:y|ies)|safeguards? flagged|flagged (?:this|your) (?:message|request|prompt)|refused (?:this|the|your) (?:request|prompt)|declined to (?:answer|respond)|won['’]t answer this/i;
const SIGNIN_RE =
  /not logged in|please run \/login|log ?in again|sign in again|oauth token (?:has )?(?:expired|been revoked)|token[_ ]expired|invalid[_ ]grant|refresh token|could not be refreshed|token refresh failed|re-?authenticate|invalid (?:api|x-api-)key|authentication[_ ](?:error|failed)|\b401\b|unauthori[sz]ed|not signed in/i;
// "Rate limit reached" is OpenAI's wording for a short limit, not the plan's: only other limits "reached" count.
const QUOTA_RE =
  /plan limit|usage[_ ]limit|hit your (?:usage )?limit|(?<!rate )limit (?:has been )?reached|insufficient[_ ]quota|quota (?:exceeded|exhausted)|credit balance is too low|usageLimitExceeded/i;
/** The longest wait a rate limit may name and still be a short limit: as long as a retry waits, no longer. */
export const SHORT_LIMIT_WAIT_MAX_MS = 60_000;
const OUTAGE_RE =
  /overloaded|\b5\d\d\b|internal server error|bad gateway|service unavailable|gateway time-?out/i;
const RATE_LIMIT_RE = /rate[_ ]limit|\b429\b|too many requests|flex capacity/i;
const FUSEBOX_CUT_SHORT_RE = /Fusebox stopped before the answer was complete/i;
const FUSEBOX_RESTARTING_RE = /Fusebox is restarting/i;
const NETWORK_RE =
  /ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|socket hang up|fetch failed|connection (?:error|refused|reset)|stream disconnected|error sending request|timed out/i;
const MISSING_BIN_RE = /\bENOENT\b|executable not found|command not found/i;
const WALL_TIME_RE = /wall[_ ]time|ran longer than a turn may/i;

/**
 * How providers say a request no longer fits the model's context window: Anthropic ("prompt is too long: 210000
 * tokens > 200000 maximum", "input length and `max_tokens` exceed context limit: 197000 + 21333 > 200000"), OpenAI
 * (`context_length_exceeded`, "maximum context length is 128000 tokens", "exceeds the context window"), vLLM
 * (`max_model_len`), Together ("maximum allowed input length of …") and llama.cpp ("exceeds the available context
 * size"); and a request body too large to take (Anthropic's and the AI gateway's `request_too_large`, "Request exceeds
 * the maximum size"), which a shorter history fixes the same way. Kept narrow on purpose: a rate limit that mentions
 * tokens per minute ("Request too large for … tokens per min") is not one.
 */
const CONTEXT_OVERFLOW_RE =
  /prompt is too long|context[_ ]length[_ ]exceeded|maximum context length|exceeds? the (?:model'?s? )?(?:maximum )?context (?:window|length)|input exceeds the context window|max_model_len|maximum allowed input length|exceeds the available context size|input is too long for (?:the|this) model|exceeds? (?:the )?context limit|request_too_large|request exceeds the maximum size/i;

/** The HTTP status a server answers a request body too large to take with; a model route's means "shorten it". */
export const REQUEST_TOO_LARGE_STATUS = 413;

/** Where a provider names the window it refused against, so compaction can aim below it. */
const CONTEXT_LIMIT_RES: readonly RegExp[] = [
  /\d[\d,]*\s*tokens?\s*>\s*(\d[\d,]*)\s*maximum/i,
  // Anthropic's input plus output limit: "exceed context limit: <input> + <max_tokens> > <limit>".
  /context limit:\s*\d[\d,]*\s*\+\s*\d[\d,]*\s*>\s*(\d[\d,]*)/i,
  /maximum context length is (\d[\d,]*)/i,
  /maximum allowed input length of (\d[\d,]*)/i,
  /\bn_ctx(?:_slot)?\s*[:=]\s*(\d+)/i,
];

/** The smallest context window a real model has; a smaller number parsed from an error is not a window. */
const MIN_CONTEXT_LIMIT_TOKENS = 1000;

/** Error codes that can never mean "the conversation is too long", whatever their text says. */
const NOT_OVERFLOW_CODES: ReadonlySet<string> = new Set([
  'rate_limit',
  'overloaded',
  'server_error',
  'authentication_failed',
  'logged_out',
  'billing_error',
  'extra_usage_blocked',
  'extra_usage_unknown',
  'cancelled',
  'cli_missing',
  'gateway_config',
]);

/** True when an error's text says the request no longer fits the model's context window. */
export function isContextOverflowText(text: string): boolean {
  return CONTEXT_OVERFLOW_RE.test(text);
}

/** The context window a provider named in an overflow error, in tokens, when it named one. */
export function parseContextLimitTokens(text: string): number | undefined {
  for (const re of CONTEXT_LIMIT_RES) {
    const raw = re.exec(text)?.[1];
    if (!raw) continue;
    const value = Number.parseInt(raw.replace(/,/g, ''), 10);
    if (Number.isFinite(value) && value >= MIN_CONTEXT_LIMIT_TOKENS) return value;
  }
  return undefined;
}

/**
 * Whether a model error means the conversation no longer fits the model's context window, from any route: the API
 * routes already say `context_overflow`, while Claude Code reports it only in its result or assistant error text.
 * Returns the limit the provider named when it named one.
 */
export function contextOverflowOf(error: ModelErrorInfo): { limitTokens?: number } | null {
  if (error.code !== 'context_overflow') {
    if (NOT_OVERFLOW_CODES.has(error.code) || error.credentialState) return null;
    if (error.statusCode === 429 || (typeof error.statusCode === 'number' && error.statusCode >= 500))
      return null;
    if (error.statusCode !== REQUEST_TOO_LARGE_STATUS && !isContextOverflowText(error.message)) return null;
  }
  const limitTokens = parseContextLimitTokens(error.message);
  return limitTokens !== undefined ? { limitTokens } : {};
}

/**
 * The turn's error code when the conversation stays too long even after Digger shortened it: a final refusal, since
 * trying the same thread again would only overflow again.
 */
export const CONTEXT_OVERFLOW_ERROR_CODE = 'provider.context_overflow';

/** What the person reads when the conversation stays too long even after Digger shortened it. */
export const CONTEXT_OVERFLOW_MESSAGE =
  'This conversation has grown too long for me to take in, even after I shortened it. Start a fresh chat and I can carry on from there.';

function trimMessage(text: string): string {
  const collapsed = text.replace(/\s+/g, ' ').trim();
  if (collapsed.length <= MAX_ERROR_CHARS) return collapsed;
  return `${collapsed.slice(0, MAX_ERROR_CHARS - 1)}…`;
}

function parseTimestamp(value: string | Date | number | null | undefined): Date | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    // Accept epoch seconds (< 1e12) or epoch milliseconds.
    const ms = value < 1e12 ? value * 1000 : value;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : new Date(ms);
}

/**
 * Formats a UTC reset timestamp without fractional milliseconds (`YYYY-MM-DDTHH:MM:SSZ`),
 * matching DirectSDK's message format parsed by `claudePlanResetAt`.
 */
export function formatResetTimestampUtc(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function positiveSeconds(value: number | null | undefined): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null;
  return Math.ceil(value);
}

/**
 * Turns a structured `ModelFailure` into a `TurnEvent` error event whose message and credential signal
 * match Whombat's failure classifier (`packages/agent-runtime/src/failures.ts`).
 */
export function mapModelFailure(failure: ModelFailure): DiggerTurnErrorEvent {
  const withCode = (base: DiggerTurnErrorEvent, code?: string): DiggerTurnErrorEvent =>
    code ? { ...base, code } : base;

  switch (failure.kind) {
    case 'plan_limit': {
      const reset = parseTimestamp(failure.resetsAt);
      const detail = failure.detail?.trim();
      const resetClause = reset ? ` The plan limit resets at ${formatResetTimestampUtc(reset)}.` : '';
      const head = detail ? `Claude plan limit reached: ${detail}.` : 'Claude plan limit reached.';
      return withCode(
        {
          type: 'error',
          message: trimMessage(`${head}${resetClause}`),
          retryable: false,
          credentialState: 'quota_exhausted',
          ...(reset ? { credentialUntil: reset.toISOString() } : {}),
        },
        failure.code,
      );
    }

    case 'extra_usage_required': {
      const detail = failure.detail?.trim();
      const msg =
        detail && EXTRA_USAGE_RE.test(detail)
          ? detail
          : `Third-party apps draw from your extra usage on this Claude plan.${detail ? ` ${detail}` : ''}`;
      return withCode(
        {
          type: 'error',
          message: trimMessage(msg),
          retryable: false,
          credentialState: 'quota_exhausted',
        },
        failure.code,
      );
    }

    case 'extra_usage_check_failed': {
      const detail = failure.detail?.trim();
      const msg =
        detail && EXTRA_USAGE_PROBE_RE.test(detail)
          ? detail
          : `Could not check whether this Claude account is drawing paid extra usage.${detail ? ` ${detail}` : ''}`;
      return withCode(
        {
          type: 'error',
          message: trimMessage(msg),
          retryable: true,
        },
        failure.code,
      );
    }

    case 'gateway_no_room': {
      const secs = positiveSeconds(failure.retryAfterSeconds);
      const modelName = failure.model.trim() || 'claude';
      const now = failure.now ?? new Date();
      const waitClause = secs !== null ? `; next available in ${secs}s` : '';
      const until = secs !== null ? new Date(now.getTime() + secs * 1000).toISOString() : undefined;
      return withCode(
        {
          type: 'error',
          message: trimMessage(`All accounts for ${modelName} are rate limited${waitClause}.`),
          retryable: false,
          credentialState: 'quota_exhausted',
          ...(until ? { credentialUntil: until } : {}),
        },
        failure.code,
      );
    }

    case 'signin': {
      const detail = failure.detail?.trim();
      const defaultMsg = failure.revoked
        ? 'Claude OAuth token has been revoked; sign in again.'
        : 'Claude account is not signed in or the session expired; sign in again.';
      const msg = detail && SIGNIN_RE.test(detail) ? detail : `${defaultMsg}${detail ? ` (${detail})` : ''}`;
      return withCode(
        {
          type: 'error',
          message: trimMessage(msg),
          retryable: false,
          credentialState: failure.revoked ? 'auth_revoked' : 'auth_expired',
        },
        failure.code,
      );
    }

    case 'refused': {
      const detail = failure.detail?.trim();
      const msg =
        detail && REFUSED_RE.test(detail)
          ? detail
          : `Safety filter refused this request.${detail ? ` ${detail}` : ''}`;
      return withCode(
        {
          type: 'error',
          message: trimMessage(msg),
          retryable: false,
        },
        failure.code,
      );
    }

    case 'outage': {
      const status = failure.status;
      const detail = failure.detail?.trim();
      const statusLabel =
        status === 529 ? 'HTTP 529 (overloaded)' : status ? `HTTP ${status}` : 'service unavailable';
      const msg = detail
        ? `Provider outage (${statusLabel}): ${detail}`
        : `Provider outage (${statusLabel}).`;
      return withCode(
        {
          type: 'error',
          message: trimMessage(msg),
          retryable: true,
          credentialState: 'outage',
        },
        failure.code,
      );
    }

    case 'rate_limit': {
      const secs = positiveSeconds(failure.retryAfterSeconds);
      const detail = failure.detail?.trim();
      const wait = secs !== null ? ` (retry after ${secs}s)` : '';
      const msg = `Rate limit (HTTP 429)${wait}${detail ? `: ${detail}` : '.'}`;
      return withCode(
        {
          type: 'error',
          message: trimMessage(msg),
          retryable: true,
        },
        failure.code,
      );
    }

    case 'gateway_restarting': {
      const base = failure.cutShort
        ? 'Fusebox stopped before the answer was complete.'
        : 'Fusebox is restarting.';
      const detail = failure.detail?.trim();
      return withCode(
        {
          type: 'error',
          message: trimMessage(detail ? `${base} ${detail}` : base),
          retryable: true,
        },
        failure.code,
      );
    }

    case 'network': {
      const detail = failure.detail?.trim();
      const msg =
        detail && NETWORK_RE.test(detail) ? detail : `Connection error${detail ? `: ${detail}` : '.'}`;
      return withCode(
        {
          type: 'error',
          message: trimMessage(msg),
          retryable: true,
        },
        failure.code,
      );
    }

    case 'client_missing': {
      const target = failure.binary?.trim() ? ` (${failure.binary.trim()})` : '';
      const detail = failure.detail?.trim();
      return withCode(
        {
          type: 'error',
          message: trimMessage(
            `Claude executable not found (ENOENT)${target}${detail ? `: ${detail}` : '.'}`,
          ),
          retryable: false,
        },
        failure.code,
      );
    }

    case 'wall_time': {
      const detail = failure.detail?.trim();
      return withCode(
        {
          type: 'error',
          message: trimMessage(
            detail && WALL_TIME_RE.test(detail)
              ? detail
              : `Turn ran longer than a turn may.${detail ? ` ${detail}` : ''}`,
          ),
          retryable: false,
        },
        failure.code,
      );
    }

    case 'context_overflow': {
      // Trying the same conversation again can't fit it either, so the runner must not retry it on its own: every
      // route ends with the same final-refusal code.
      return withCode(
        { type: 'error', message: CONTEXT_OVERFLOW_MESSAGE, retryable: false },
        failure.code ?? CONTEXT_OVERFLOW_ERROR_CODE,
      );
    }

    case 'unknown': {
      return withCode(
        {
          type: 'error',
          message: trimMessage(failure.detail || 'Model call failed.'),
          retryable: Boolean(failure.retryable),
        },
        failure.code,
      );
    }
  }
}

/**
 * Classifies a raw model/HTTP/CLI error into a normalized `TurnEvent` error event so downstream
 * `classifyTurnFailure` sees the same codes, reset timestamps, and credential states as Hermes.
 */
export function toTurnErrorEvent(raw: RawModelError, options: { now?: Date } = {}): DiggerTurnErrorEvent {
  const text = (raw.message ?? '').trim();
  const code = raw.code?.trim() || undefined;
  const codeLower = (code ?? '').toLowerCase();
  const status = typeof raw.status === 'number' && Number.isFinite(raw.status) ? raw.status : undefined;

  if (EXTRA_USAGE_RE.test(text)) {
    return mapModelFailure({ kind: 'extra_usage_required', detail: text, code });
  }

  if (EXTRA_USAGE_PROBE_RE.test(text)) {
    return mapModelFailure({ kind: 'extra_usage_check_failed', detail: text, code });
  }

  const gwMatch = GATEWAY_NO_ROOM_RE.exec(text);
  if (gwMatch) {
    const model = gwMatch[1] || raw.model || 'claude';
    const secs = gwMatch[2] ? Number.parseInt(gwMatch[2], 10) : (raw.retryAfterSeconds ?? null);
    return mapModelFailure({
      kind: 'gateway_no_room',
      model,
      retryAfterSeconds: secs,
      code,
      now: options.now,
    });
  }

  if (REFUSED_RE.test(text) || codeLower === 'content_filter' || codeLower === 'refused') {
    return mapModelFailure({ kind: 'refused', detail: text, code });
  }

  if (
    status === 401 ||
    codeLower === 'authentication_failed' ||
    codeLower === 'authentication_error' ||
    SIGNIN_RE.test(text)
  ) {
    const revoked = /\brevoked\b/i.test(text);
    return mapModelFailure({ kind: 'signin', revoked, detail: text || undefined, code });
  }

  const embeddedReset = PLAN_RESET_RE.exec(text)?.[1];
  const resetsAt = raw.resetsAt ?? embeddedReset ?? null;
  if (
    codeLower === 'billing_error' ||
    codeLower === 'quota_exhausted' ||
    QUOTA_RE.test(text) ||
    resetsAt !== null
  ) {
    // Strip any embedded reset sentence before formatting so we don't duplicate it.
    const cleanDetail = text
      .replace(/\s*The plan limit resets at \S+\.?/i, '')
      .replace(/^Claude plan limit reached:?\s*/i, '')
      .replace(/\.$/, '')
      .trim();
    return mapModelFailure({
      kind: 'plan_limit',
      resetsAt,
      detail: cleanDetail || undefined,
      code,
    });
  }

  if (
    codeLower === 'context_overflow' ||
    status === REQUEST_TOO_LARGE_STATUS ||
    (status !== 429 && (status === undefined || status < 500) && isContextOverflowText(text))
  ) {
    return mapModelFailure({ kind: 'context_overflow', code: CONTEXT_OVERFLOW_ERROR_CODE });
  }

  if (MISSING_BIN_RE.test(text) || codeLower === 'enoent') {
    return mapModelFailure({ kind: 'client_missing', detail: text || undefined, code });
  }

  if (FUSEBOX_CUT_SHORT_RE.test(text)) {
    return mapModelFailure({ kind: 'gateway_restarting', cutShort: true, code });
  }

  if (FUSEBOX_RESTARTING_RE.test(text)) {
    return mapModelFailure({ kind: 'gateway_restarting', cutShort: false, code });
  }

  if (
    (status !== undefined && status >= 500) ||
    codeLower === 'server_error' ||
    codeLower === 'overloaded_error' ||
    OUTAGE_RE.test(text)
  ) {
    return mapModelFailure({ kind: 'outage', status, detail: text || undefined, code });
  }

  if (
    status === 429 ||
    codeLower === 'rate_limit' ||
    codeLower === 'rate_limit_error' ||
    RATE_LIMIT_RE.test(text)
  ) {
    return mapModelFailure({
      kind: 'rate_limit',
      retryAfterSeconds: raw.retryAfterSeconds,
      detail: text || undefined,
      code,
    });
  }

  if (WALL_TIME_RE.test(text)) {
    return mapModelFailure({ kind: 'wall_time', detail: text || undefined, code });
  }

  if (NETWORK_RE.test(text)) {
    return mapModelFailure({ kind: 'network', detail: text || undefined, code });
  }

  return mapModelFailure({
    kind: 'unknown',
    detail: text || (status ? `Model request failed with HTTP ${status}.` : 'Model request failed.'),
    retryable: false,
    code,
  });
}

/**
 * Maps a structured `ModelErrorInfo` emitted by `ModelTransport` through `mapModelFailure` /
 * `toTurnErrorEvent` so every Digger model error carries the exact wording, retryability, and
 * credential signals expected by `@whombat/agent-runtime`'s failure classifier.
 */
export function mapModelErrorInfo(
  error: ModelErrorInfo,
  options: { model?: string; now?: Date } = {},
): DiggerTurnErrorEvent {
  const detail = error.message.trim() || undefined;
  const code = error.code;

  // Claude Code reports an overflow only in its error text, under whatever code its exit gets.
  if (contextOverflowOf(error)) {
    return mapModelFailure({ kind: 'context_overflow', code: CONTEXT_OVERFLOW_ERROR_CODE });
  }

  switch (error.code) {
    case 'extra_usage_blocked':
      return mapModelFailure({ kind: 'extra_usage_required', detail, code });

    case 'extra_usage_unknown':
      return mapModelFailure({ kind: 'extra_usage_check_failed', detail, code });

    case 'billing_error':
      return mapModelFailure({
        kind: 'plan_limit',
        resetsAt: error.credentialUntil ?? null,
        detail,
        code,
      });

    case 'authentication_failed':
    case 'logged_out':
      return mapModelFailure({
        kind: 'signin',
        revoked: error.credentialState === 'auth_revoked' || (detail ? /\brevoked\b/i.test(detail) : false),
        detail,
        code,
      });

    case 'overloaded':
    case 'server_error':
      return mapModelFailure({
        kind: 'outage',
        status: error.statusCode ?? undefined,
        detail,
        code,
      });

    case 'cli_missing':
      return mapModelFailure({ kind: 'client_missing', detail, code });

    case 'timeout':
      return mapModelFailure({ kind: 'network', detail, code });

    case 'rate_limit': {
      // Check Fusebox pool exhaustion before plan_limit so gateway 429s keep their exact wording and reset.
      const gwMatch = detail ? GATEWAY_NO_ROOM_RE.exec(detail) : null;
      if (gwMatch) {
        const model = gwMatch[1] || options.model || 'claude';
        const secs = gwMatch[2] ? Number.parseInt(gwMatch[2], 10) : null;
        return mapModelFailure({
          kind: 'gateway_no_room',
          model,
          retryAfterSeconds: secs,
          code,
          now: options.now,
        });
      }
      // A wait of a minute or less the provider named is a short limit whatever its words say. Without one, a usage
      // limit in the words (Claude Code's 429 without a reset time) is still the plan's.
      const namedShortWait =
        typeof error.retryAfterMs === 'number' &&
        error.retryAfterMs > 0 &&
        error.retryAfterMs <= SHORT_LIMIT_WAIT_MAX_MS;
      const isQuotaLimit =
        error.credentialState === 'quota_exhausted' ||
        !error.retryable ||
        Boolean(detail && !namedShortWait && QUOTA_RE.test(detail));
      if (isQuotaLimit) {
        return mapModelFailure({
          kind: 'plan_limit',
          resetsAt: error.credentialUntil ?? null,
          detail,
          code,
        });
      }
      // Transient retryable 429 (e.g. burst throttle with Retry-After): preserve retryable rate_limit.
      let retryAfterSeconds: number | null =
        typeof error.retryAfterMs === 'number' && error.retryAfterMs > 0
          ? Math.ceil(error.retryAfterMs / 1000)
          : null;
      if (retryAfterSeconds === null && error.credentialUntil) {
        const untilMs = Date.parse(error.credentialUntil);
        const nowMs = (options.now ?? new Date()).getTime();
        if (!Number.isNaN(untilMs) && untilMs > nowMs) {
          retryAfterSeconds = Math.ceil((untilMs - nowMs) / 1000);
        }
      }
      return mapModelFailure({
        kind: 'rate_limit',
        retryAfterSeconds,
        detail,
        code,
      });
    }

    default: {
      const mapped = toTurnErrorEvent(
        {
          message: error.message,
          status: error.statusCode ?? null,
          code,
          resetsAt: error.credentialUntil ?? null,
          model: options.model ?? null,
        },
        options,
      );
      const retryable = mapped.credentialState ? mapped.retryable : mapped.retryable || error.retryable;
      const credentialState = mapped.credentialState ?? error.credentialState ?? undefined;
      const credentialUntil = mapped.credentialUntil ?? error.credentialUntil ?? undefined;
      return {
        ...mapped,
        retryable,
        ...(credentialState ? { credentialState } : {}),
        ...(credentialUntil ? { credentialUntil } : {}),
      };
    }
  }
}
