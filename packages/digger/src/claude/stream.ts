/**
 * Stream-JSON event helpers: incremental tool-call streaming, truncated refusal JSON repair,
 * rate-limit observation parsing, transport-failure phrasing, and error classification compatible
 * with Whombat's failure classifier (`packages/agent-runtime/src/failures.ts`).
 */
import {
  type ProbeUsage,
  USAGE_WINDOW_LABELS,
  USAGE_WINDOWS_MAX,
  type UsageStatus,
  type UsageWindow,
  usagePct,
  usageStatus,
} from '@whombat/core';
import type {
  ModelCredentialState,
  ModelErrorCode,
  ModelErrorInfo,
  ModelEvent,
  ModelRateLimitReading,
} from '../model/types.js';
import { type ClaudeExtraUsageError, formatResetIso } from './extra-usage.js';
import { TOOL_PREFIX } from './request.js';

type Obj = Record<string, unknown>;

const REQUEST_ID_PATTERN = /^req_[A-Za-z0-9_-]{1,124}$/;
const THIRD_PARTY_EXTRA_USAGE = /\bthird[- ]party apps (?:now )?draw from (?:your )?extra usage\b/i;
const GATEWAY_NO_ROOM = /all accounts for \S+ are rate limited(?:; next available in (\d+)s)?/i;

const LIMIT_WINDOW_MINUTES: Readonly<
  Record<'five_hour' | 'seven_day' | 'seven_day_opus' | 'seven_day_sonnet', number>
> = {
  five_hour: 300,
  seven_day: 10_080,
  seven_day_opus: 10_080,
  seven_day_sonnet: 10_080,
};

/** Native error codes mapped to HTTP equivalents when Claude Code answers without an upstream status. */
export const NATIVE_ERROR_STATUS: Readonly<Record<string, number>> = {
  rate_limit: 429,
  billing_error: 402,
  authentication_failed: 401,
  overloaded: 529,
  server_error: 503,
};

const TRANSPORT_PHRASES: Readonly<Record<string, string>> = {
  UpstreamIdle: 'response ended prematurely',
  ConnectionResetError: 'connection reset',
  ConnectionAbortedError: 'connection reset',
  BrokenPipeError: 'connection reset',
  RemoteProtocolError: 'response ended prematurely',
  LocalProtocolError: 'response ended prematurely',
  IncompleteRead: 'response ended prematurely',
  ConnectionRefusedError: 'connection refused',
  TimeoutError: 'timed out',
  'socket.timeout': 'timed out',
};

function isObj(value: unknown): value is Obj {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Validates an opaque Anthropic request ID so arbitrary header values never enter diagnostics. */
export function sanitizeRequestId(value: unknown): string | null {
  return typeof value === 'string' && REQUEST_ID_PATTERN.test(value) ? value : null;
}

/** Maps a relay exception label to a canonical transport phrase, or `''` if unknown. */
export function transportPhrase(failure: string | null | undefined): string {
  if (typeof failure !== 'string' || !failure) return '';
  const tail = failure.includes('.') ? (failure.split('.').pop() ?? '') : failure;
  return TRANSPORT_PHRASES[failure] ?? TRANSPORT_PHRASES[tail] ?? '';
}

/**
 * Repairs a dropped `mcp__digger__` or `mcp__` prefix on an offered tool name and returns
 * `[wireNameForHistory, callerToolName]`.
 */
export function offeredToolName(
  nativeName: string,
  reverseNames: ReadonlyMap<string, string>,
): [string, string] {
  let wire = nativeName;
  if (reverseNames.has(wire)) {
    wire = TOOL_PREFIX + wire;
  } else if (wire.startsWith('mcp__') && !wire.startsWith(TOOL_PREFIX) && reverseNames.has(wire.slice(5))) {
    wire = TOOL_PREFIX + wire.slice(5);
  }
  const bare = wire.startsWith(TOOL_PREFIX) ? wire.slice(TOOL_PREFIX.length) : wire;
  return [wire, reverseNames.get(bare) ?? bare];
}

/**
 * Computes a short suffix that makes a truncated JSON prefix parseable, or null.
 * Used only to cleanly close streamed fragments of a refused tool call (never executed).
 */
export function repairJsonSuffix(prefix: string): string | null {
  const stack: string[] = [];
  let inString = false;
  let escaped = false;
  let unicode = 0;

  for (const ch of prefix) {
    if (unicode > 0) {
      unicode = /[0-9a-fA-F]/.test(ch) ? unicode - 1 : 0;
    } else if (inString) {
      if (escaped) {
        escaped = false;
        unicode = ch === 'u' ? 4 : 0;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
    } else if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      stack.push('}');
    } else if (ch === '[') {
      stack.push(']');
    } else if ((ch === '}' || ch === ']') && stack.length > 0) {
      stack.pop();
    }
  }

  const head = `${'0'.repeat(unicode)}${escaped ? '\\' : ''}${inString ? '"' : ''}`;
  const closers = stack.reverse().join('');
  const fillers = [
    '',
    'null',
    ':null',
    '"":null',
    '0',
    'e',
    'ue',
    'rue',
    'l',
    'll',
    'ull',
    'se',
    'lse',
    'alse',
  ];
  for (const filler of fillers) {
    try {
      JSON.parse(prefix + head + filler + closers);
      return head + filler + closers;
    } catch {
      // Try next filler.
    }
  }
  return null;
}

/** Tracks streamed tool-call headers and argument fragments across Anthropic SSE events. */
export class ToolStreamTracker {
  readonly #reverseNames: ReadonlyMap<string, string>;
  readonly #slots = new Map<number, { slotIndex: number; id: string; name: string }>();
  readonly #raw = new Map<number, string>();

  constructor(reverseNames: ReadonlyMap<string, string>) {
    this.#reverseNames = reverseNames;
  }

  get slotCount(): number {
    return this.#slots.size;
  }

  /** Converts one Anthropic stream event into zero or more `ModelEvent` tool deltas, or null if not a tool event. */
  eventsFor(nativeEvent: Obj): ModelEvent[] | null {
    const index = typeof nativeEvent.index === 'number' ? nativeEvent.index : -1;
    const block = isObj(nativeEvent.content_block) ? nativeEvent.content_block : null;

    if (nativeEvent.type === 'content_block_start' && block?.type === 'tool_use') {
      const slotIndex = this.#slots.size;
      const id = typeof block.id === 'string' ? block.id : '';
      const [, callerName] = offeredToolName(
        typeof block.name === 'string' ? block.name : '',
        this.#reverseNames,
      );
      this.#slots.set(index, { slotIndex, id, name: callerName });
      this.#raw.set(index, '');
      return [{ type: 'tool_call_start', index: slotIndex, id, name: callerName }];
    }

    const slot = this.#slots.get(index);
    if (!slot) return null;

    const delta = isObj(nativeEvent.delta) ? nativeEvent.delta : null;
    if (delta?.type === 'input_json_delta') {
      const fragment = typeof delta.partial_json === 'string' ? delta.partial_json : '';
      this.#raw.set(index, (this.#raw.get(index) ?? '') + fragment);
      return fragment
        ? [{ type: 'tool_call_delta', index: slot.slotIndex, id: slot.id, argumentsDelta: fragment }]
        : [];
    }

    if (nativeEvent.type === 'content_block_stop') {
      const raw = this.#raw.get(index) ?? '';
      if (!raw.trim()) {
        this.#raw.set(index, '{}');
        return [{ type: 'tool_call_delta', index: slot.slotIndex, id: slot.id, argumentsDelta: '{}' }];
      }
      return [];
    }

    return null;
  }

  hasStreamed(callId: string): boolean {
    for (const slot of this.#slots.values()) {
      if (slot.id === callId) return true;
    }
    return false;
  }

  /** Returns repairing `tool_call_delta` events for any refused tool calls cut mid-JSON. */
  closeRefused(): ModelEvent[] {
    const out: ModelEvent[] = [];
    for (const [index, slot] of this.#slots) {
      const raw = this.#raw.get(index) ?? '';
      try {
        JSON.parse(raw);
      } catch {
        const suffix = raw.trim() ? repairJsonSuffix(raw) : '{}';
        if (suffix) {
          out.push({ type: 'tool_call_delta', index: slot.slotIndex, id: slot.id, argumentsDelta: suffix });
        }
      }
    }
    return out;
  }
}

function epochToIso(value: unknown): string | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null;
  const ms = value > 1e11 ? value : value * 1000;
  return formatResetIso(ms);
}

function windowStatus(usedPct: number | null, said: UsageStatus | null): UsageStatus {
  const derived = usageStatus(usedPct, said === 'limited');
  return derived === 'ok' && said === 'warning' ? 'warning' : derived;
}

/**
 * Parses a native `rate_limit_event` into a secret-free `ModelRateLimitReading` (including a
 * normalized `ProbeUsage` observation compatible with Whombat's `TurnEvent` `rate_limits`).
 */
export function parseRateLimitEvent(
  event: unknown,
  observedAt: string = new Date().toISOString(),
): { reading: ModelRateLimitReading; resetsAtEpochSec: number | null } | null {
  if (!isObj(event) || !isObj(event.rate_limit_info)) return null;
  const info = event.rate_limit_info;
  const window = typeof info.rateLimitType === 'string' ? info.rateLimitType : '';
  const overageStatus = typeof info.overageStatus === 'string' ? info.overageStatus : '';
  const usingOverage = Boolean(info.isUsingOverage) || window === 'overage';
  const status = typeof info.status === 'string' ? info.status : undefined;

  const resetsAtEpochSec =
    typeof info.resetsAt === 'number' && Number.isFinite(info.resetsAt) && info.resetsAt > 0
      ? info.resetsAt
      : null;
  const resetsAt = epochToIso(info.resetsAt);
  const overageResetsAt = epochToIso(info.overageResetsAt);

  const unified = isObj(info.unifiedWindows) ? info.unifiedWindows : {};
  const utilizations: number[] = [];
  const byKind = new Map<string, UsageWindow>();

  for (const kind of ['five_hour', 'seven_day'] as const) {
    const rawWin = unified[kind];
    if (!isObj(rawWin)) continue;
    if (typeof rawWin.utilization === 'number' && Number.isFinite(rawWin.utilization)) {
      utilizations.push(rawWin.utilization);
    }
    const pct = typeof rawWin.utilization === 'number' ? usagePct(rawWin.utilization, 'fraction') : null;
    byKind.set(kind, {
      kind,
      label: USAGE_WINDOW_LABELS[kind],
      usedPct: pct,
      resetsAt: epochToIso(rawWin.resetsAt),
      status: windowStatus(pct, null),
      windowMinutes: LIMIT_WINDOW_MINUTES[kind],
    });
  }

  if (
    window === 'five_hour' ||
    window === 'seven_day' ||
    window === 'seven_day_opus' ||
    window === 'seven_day_sonnet'
  ) {
    const said: UsageStatus | null =
      status === 'rejected' ? 'limited' : status === 'allowed_warning' ? 'warning' : null;
    const known = byKind.get(window);
    // An account-wide window's own figure counts for the extra-usage guard as well as the unified ones: a window shown
    // as full must also stop paid usage.
    if (
      (window === 'five_hour' || window === 'seven_day') &&
      typeof info.utilization === 'number' &&
      Number.isFinite(info.utilization)
    ) {
      utilizations.push(info.utilization);
    }
    const pct =
      (typeof info.utilization === 'number' ? usagePct(info.utilization, 'fraction') : null) ??
      known?.usedPct ??
      (said === 'limited' ? 100 : null);
    byKind.set(window, {
      kind: window,
      label: USAGE_WINDOW_LABELS[window],
      usedPct: pct,
      resetsAt: resetsAt ?? known?.resetsAt ?? null,
      status: windowStatus(pct, said),
      windowMinutes: LIMIT_WINDOW_MINUTES[window],
    });
  }

  const observation: ProbeUsage | null =
    byKind.size > 0
      ? {
          provider: 'claude',
          kind: 'subscription',
          plan: null,
          windows: [...byKind.values()].slice(0, USAGE_WINDOWS_MAX),
          observedAt,
          error: null,
        }
      : null;

  return {
    reading: {
      window,
      ...(status !== undefined ? { status } : {}),
      overageStatus,
      usingOverage,
      resetsAt,
      overageResetsAt,
      utilization: utilizations.length > 0 ? Math.max(...utilizations) : null,
      observation,
    },
    resetsAtEpochSec,
  };
}

/** Classifies a `ClaudeExtraUsageError` into a `ModelErrorInfo` compatible with Whombat's `failures.ts`. */
export function classifyExtraUsageError(error: ClaudeExtraUsageError): ModelErrorInfo {
  if (error.reason === 'signed_out') {
    return {
      message: error.message,
      code: 'logged_out',
      statusCode: null,
      retryable: false,
      credentialState: 'auth_expired',
      credentialUntil: null,
    };
  }
  if (error.reason === 'unknown') {
    return {
      message: error.message,
      code: 'extra_usage_unknown',
      statusCode: null,
      retryable: true,
      credentialState: null,
      credentialUntil: null,
    };
  }
  return {
    message: error.message,
    code: 'extra_usage_blocked',
    statusCode: 429,
    retryable: false,
    credentialState: 'quota_exhausted',
    credentialUntil: error.resetsAtIso,
  };
}

/** Maps an HTTP status and optional rejected-window reset to a `ModelErrorInfo`. */
export function classifyUpstreamError(options: {
  message: string;
  statusCode: number | null;
  requestId?: string | null;
  resetAtEpochSec?: number | null;
  retryAfterMs?: number | null;
  failure?: string | null;
  nowMs?: number;
}): ModelErrorInfo {
  const reqId = sanitizeRequestId(options.requestId);
  let message = options.message;
  const phrase = transportPhrase(options.failure);
  if (phrase && !message.toLowerCase().includes(phrase)) {
    message += ` [${phrase}]`;
  }
  if (reqId) {
    message += ` (request_id=${reqId})`;
  }

  if (THIRD_PARTY_EXTRA_USAGE.test(message)) {
    return {
      message,
      code: 'extra_usage_blocked',
      statusCode: options.statusCode,
      retryable: false,
      credentialState: 'quota_exhausted',
      credentialUntil: null,
      requestId: reqId,
    };
  }

  const gwNoRoom = GATEWAY_NO_ROOM.exec(message);
  if (gwNoRoom) {
    const waitSec = gwNoRoom[1] ? Number.parseInt(gwNoRoom[1], 10) : null;
    const nowMs = options.nowMs ?? Date.now();
    const until =
      waitSec !== null && Number.isFinite(waitSec) && waitSec >= 0
        ? formatResetIso(nowMs + waitSec * 1000)
        : options.resetAtEpochSec
          ? formatResetIso(options.resetAtEpochSec * 1000)
          : null;
    return {
      message,
      code: 'rate_limit',
      statusCode: options.statusCode ?? 429,
      retryable: false,
      credentialState: 'quota_exhausted',
      credentialUntil: until,
      requestId: reqId,
    };
  }

  const status = options.statusCode;
  let code: ModelErrorCode = 'upstream_incomplete';
  let retryable = true;
  let credentialState: ModelCredentialState | null = null;
  let credentialUntil: string | null = null;

  if (status === 401 || status === 403) {
    code = 'authentication_failed';
    retryable = false;
    credentialState = 'auth_revoked';
  } else if (status === 402) {
    code = 'billing_error';
    retryable = false;
    credentialState = 'quota_exhausted';
  } else if (status === 429) {
    code = 'rate_limit';
    if (options.resetAtEpochSec) {
      retryable = false;
      credentialState = 'quota_exhausted';
      credentialUntil = formatResetIso(options.resetAtEpochSec * 1000);
    } else {
      retryable = true;
    }
  } else if (status === 529) {
    code = 'overloaded';
    retryable = true;
    credentialState = 'outage';
  } else if (status !== null && status >= 500) {
    code = 'server_error';
    retryable = true;
    credentialState = 'outage';
  } else if (status !== null && status >= 400) {
    code = 'native_error';
    retryable = false;
  }

  return {
    message,
    code,
    statusCode: status,
    retryable,
    credentialState,
    credentialUntil,
    ...(typeof options.retryAfterMs === 'number' && options.retryAfterMs > 0
      ? { retryAfterMs: options.retryAfterMs }
      : {}),
    requestId: reqId,
  };
}

/** Classifies a native CLI error (reported via an `assistant` event without a relayed HTTP status). */
export function classifyNativeError(
  nativeError: string,
  nativeErrorCode: string | null,
  nowMs: number = Date.now(),
): ModelErrorInfo {
  const status = nativeErrorCode ? (NATIVE_ERROR_STATUS[nativeErrorCode] ?? null) : null;
  const fullMessage = `Native API error: ${nativeError}`;
  if (THIRD_PARTY_EXTRA_USAGE.test(nativeError)) {
    return {
      message: fullMessage,
      code: 'extra_usage_blocked',
      statusCode: status,
      retryable: false,
      credentialState: 'quota_exhausted',
      credentialUntil: null,
    };
  }
  const gwNoRoom = GATEWAY_NO_ROOM.exec(nativeError);
  if (gwNoRoom) {
    const waitSec = gwNoRoom[1] ? Number.parseInt(gwNoRoom[1], 10) : null;
    const until =
      waitSec !== null && Number.isFinite(waitSec) && waitSec >= 0
        ? formatResetIso(nowMs + waitSec * 1000)
        : null;
    return {
      message: fullMessage,
      code: 'rate_limit',
      statusCode: 429,
      retryable: false,
      credentialState: 'quota_exhausted',
      credentialUntil: until,
    };
  }
  if (nativeErrorCode === 'rate_limit') {
    return {
      message: fullMessage,
      code: 'rate_limit',
      statusCode: 429,
      retryable: false,
      credentialState: 'quota_exhausted',
      credentialUntil: null,
    };
  }
  if (nativeErrorCode === 'billing_error') {
    return {
      message: fullMessage,
      code: 'billing_error',
      statusCode: 402,
      retryable: false,
      credentialState: 'quota_exhausted',
      credentialUntil: null,
    };
  }
  if (nativeErrorCode === 'authentication_failed') {
    return {
      message: fullMessage,
      code: 'authentication_failed',
      statusCode: 401,
      retryable: false,
      credentialState: 'auth_revoked',
      credentialUntil: null,
    };
  }
  if (nativeErrorCode === 'overloaded') {
    return {
      message: fullMessage,
      code: 'overloaded',
      statusCode: 529,
      retryable: true,
      credentialState: 'outage',
      credentialUntil: null,
    };
  }
  if (nativeErrorCode === 'server_error') {
    return {
      message: fullMessage,
      code: 'server_error',
      statusCode: 503,
      retryable: true,
      credentialState: 'outage',
      credentialUntil: null,
    };
  }
  return {
    message: fullMessage,
    code: 'native_error',
    statusCode: status,
    retryable: false,
    credentialState: null,
    credentialUntil: null,
  };
}
