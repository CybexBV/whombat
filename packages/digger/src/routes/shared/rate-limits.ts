/**
 * Provider rate-limit header and SSE event parsers converting Anthropic, OpenAI, and ChatGPT
 * Codex responses into Digger's `ModelRateLimitReading` and Whombat's `ProbeUsage`.
 */
import {
  type ProbeUsage,
  USAGE_WINDOW_LABELS,
  USAGE_WINDOWS_MAX,
  type UsageStatus,
  type UsageWindow,
  usagePct,
  usageStatus,
  usageWindowKindForMinutes,
} from '@whombat/core';
import type { ModelRateLimitReading } from '../../model/types.js';

export type HeaderLookup = Headers | Readonly<Record<string, string | string[] | undefined>>;

/** Case-insensitive header getter supporting `Headers` and plain Node header objects. */
export function getHeader(headers: HeaderLookup | null | undefined, name: string): string | null {
  if (!headers) return null;
  if (headers instanceof Headers) {
    const val = headers.get(name);
    return val?.trim() ? val.trim() : null;
  }
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() !== lower) continue;
    const raw = Array.isArray(v) ? v[0] : v;
    return typeof raw === 'string' && raw.trim() ? raw.trim() : null;
  }
  return null;
}

/** Formats an epoch millisecond timestamp as ISO-8601 UTC without fractional seconds. */
export function toIsoUtc(epochMs: number): string {
  return new Date(epochMs).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/**
 * Parses a reset header value into an ISO-8601 UTC string:
 * - Epoch seconds (`1764522000`) or milliseconds (`1764522000000`)
 * - Relative duration strings (`6s`, `1m30s`, `250ms`, `2h5m`)
 * - RFC 3339 / ISO timestamps or HTTP-date strings
 * - Plain numeric seconds offset when `numericIsDelta` is true (e.g. `Retry-After: 45`).
 */
export function parseResetValue(
  raw: string | number | null | undefined,
  options: { nowMs?: number; numericIsDelta?: boolean } = {},
): string | null {
  if (raw === null || raw === undefined) return null;
  const nowMs = options.nowMs ?? Date.now();

  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw < 0) return null;
    if (options.numericIsDelta) return toIsoUtc(nowMs + raw * 1000);
    if (raw === 0) return null;
    const ms = raw > 1e11 ? raw : raw * 1000;
    return toIsoUtc(ms);
  }

  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const num = Number(trimmed);
    if (!Number.isFinite(num) || num < 0) return null;
    if (options.numericIsDelta) return toIsoUtc(nowMs + num * 1000);
    if (num === 0) return null;
    // Values above 1e9 are Unix epoch seconds/ms; small values are relative seconds.
    if (num > 1e11) return toIsoUtc(num);
    if (num > 1e9) return toIsoUtc(num * 1000);
    return toIsoUtc(nowMs + num * 1000);
  }

  // OpenAI duration strings such as `1h2m3s`, `6m0s`, `250ms`, `12.5s`.
  const durationRe = /^(\d+(?:\.\d+)?)(ms|s|m|h|d)/;
  if (durationRe.test(trimmed)) {
    let rest = trimmed;
    let totalMs = 0;
    let matched = false;
    while (rest.length > 0) {
      const m = durationRe.exec(rest);
      if (!m) {
        matched = false;
        break;
      }
      matched = true;
      const val = Number(m[1]);
      const unit = m[2];
      if (unit === 'ms') totalMs += val;
      else if (unit === 's') totalMs += val * 1000;
      else if (unit === 'm') totalMs += val * 60_000;
      else if (unit === 'h') totalMs += val * 3_600_000;
      else if (unit === 'd') totalMs += val * 86_400_000;
      rest = rest.slice(m[0].length);
    }
    if (matched && Number.isFinite(totalMs)) {
      return toIsoUtc(nowMs + totalMs);
    }
  }

  const parsedMs = Date.parse(trimmed);
  if (!Number.isNaN(parsedMs)) {
    return toIsoUtc(parsedMs);
  }

  return null;
}

function parseFiniteNumber(raw: string | null): number | null {
  if (raw === null) return null;
  const num = Number(raw);
  return Number.isFinite(num) ? num : null;
}

function parseRatioUtilization(limit: number | null, remaining: number | null): number | null {
  if (limit === null || remaining === null || limit <= 0) return null;
  return Math.min(1, Math.max(0, (limit - remaining) / limit));
}

function makeWindowStatus(usedPct: number | null, limited: boolean, warning: boolean): UsageStatus {
  const derived = usageStatus(usedPct, limited);
  return derived === 'ok' && warning ? 'warning' : derived;
}

/**
 * Parses `x-codex-*` subscription rate-limit headers from `chatgpt.com/backend-api/codex/responses`
 * into a `ModelRateLimitReading` carrying a normalized `ProbeUsage` snapshot.
 */
export function parseCodexRateLimitHeaders(
  headers: HeaderLookup | null | undefined,
  options: { nowMs?: number } = {},
): ModelRateLimitReading | null {
  if (!headers) return null;
  const nowMs = options.nowMs ?? Date.now();
  const observedAt = new Date(nowMs).toISOString();

  const windows: UsageWindow[] = [];
  const utilizations: number[] = [];
  let primaryWindowKind = 'five_hour';
  let primaryResetsAt: string | null = null;
  let anyLimited = false;
  let anyWarning = false;

  const reachedType = getHeader(headers, 'x-codex-rate-limit-reached-type');

  for (const prefix of ['primary', 'secondary'] as const) {
    const usedRaw = parseFiniteNumber(getHeader(headers, `x-codex-${prefix}-used-percent`));
    const minutesRaw = parseFiniteNumber(getHeader(headers, `x-codex-${prefix}-window-minutes`));
    const resetIso = parseResetValue(getHeader(headers, `x-codex-${prefix}-reset-at`), { nowMs });

    if (usedRaw === null && minutesRaw === null && resetIso === null) continue;
    const pct = usagePct(usedRaw, 'percent');
    const windowMinutes = minutesRaw !== null && minutesRaw > 0 ? Math.round(minutesRaw) : null;
    const kind = usageWindowKindForMinutes(windowMinutes);
    const limited = (pct !== null && pct >= 100) || (prefix === 'primary' && reachedType !== null);
    const status = makeWindowStatus(pct, limited, false);
    if (status === 'limited') anyLimited = true;
    if (status === 'warning') anyWarning = true;
    if (pct !== null) utilizations.push(pct / 100);
    if (prefix === 'primary') {
      primaryWindowKind = kind;
      primaryResetsAt = resetIso;
    } else if (primaryResetsAt === null) {
      primaryResetsAt = resetIso;
    }

    windows.push({
      kind,
      label: USAGE_WINDOW_LABELS[kind],
      usedPct: pct,
      resetsAt: resetIso,
      status,
      ...(windowMinutes !== null ? { windowMinutes } : {}),
    });
  }

  if (windows.length === 0) return null;

  const observation: ProbeUsage = {
    provider: 'codex',
    kind: 'subscription',
    plan: null,
    windows: windows.slice(0, USAGE_WINDOWS_MAX),
    observedAt,
    error: null,
  };

  return {
    window: primaryWindowKind,
    status: anyLimited ? 'rejected' : anyWarning ? 'allowed_warning' : 'allowed',
    overageStatus: '',
    usingOverage: false,
    resetsAt: primaryResetsAt,
    overageResetsAt: null,
    utilization: utilizations.length > 0 ? Math.max(...utilizations) : null,
    observation,
  };
}

/**
 * Parses an in-stream `codex.rate_limits` SSE event into a `ModelRateLimitReading`.
 */
export function parseCodexRateLimitEvent(
  event: Readonly<Record<string, unknown>>,
  options: { nowMs?: number } = {},
): ModelRateLimitReading | null {
  if (event.type !== 'codex.rate_limits') return null;
  const details =
    typeof event.rate_limits === 'object' && event.rate_limits !== null
      ? (event.rate_limits as Record<string, unknown>)
      : null;
  if (!details) return null;

  const nowMs = options.nowMs ?? Date.now();
  const observedAt = new Date(nowMs).toISOString();
  const plan = typeof event.plan_type === 'string' && event.plan_type.trim() ? event.plan_type.trim() : null;

  const windows: UsageWindow[] = [];
  const utilizations: number[] = [];
  let primaryKind = 'five_hour';
  let primaryResetsAt: string | null = null;
  let anyLimited = false;
  let anyWarning = false;

  for (const key of ['primary', 'secondary'] as const) {
    const raw = details[key];
    if (typeof raw !== 'object' || raw === null) continue;
    const win = raw as Record<string, unknown>;
    const used =
      typeof win.used_percent === 'number' && Number.isFinite(win.used_percent) ? win.used_percent : null;
    const mins =
      typeof win.window_minutes === 'number' && Number.isFinite(win.window_minutes) && win.window_minutes > 0
        ? Math.round(win.window_minutes)
        : null;
    const resetVal =
      typeof win.reset_at === 'number' || typeof win.reset_at === 'string' ? win.reset_at : null;
    const resetsAt = parseResetValue(resetVal, { nowMs });
    const pct = usagePct(used, 'percent');
    const kind = usageWindowKindForMinutes(mins);
    const status = makeWindowStatus(pct, pct !== null && pct >= 100, false);
    if (status === 'limited') anyLimited = true;
    if (status === 'warning') anyWarning = true;
    if (pct !== null) utilizations.push(pct / 100);
    if (key === 'primary') {
      primaryKind = kind;
      primaryResetsAt = resetsAt;
    } else if (!primaryResetsAt) {
      primaryResetsAt = resetsAt;
    }
    windows.push({
      kind,
      label: USAGE_WINDOW_LABELS[kind],
      usedPct: pct,
      resetsAt,
      status,
      ...(mins !== null ? { windowMinutes: mins } : {}),
    });
  }

  if (windows.length === 0) return null;

  return {
    window: primaryKind,
    status: anyLimited ? 'rejected' : anyWarning ? 'allowed_warning' : 'allowed',
    overageStatus: '',
    usingOverage: false,
    resetsAt: primaryResetsAt,
    overageResetsAt: null,
    utilization: utilizations.length > 0 ? Math.max(...utilizations) : null,
    observation: {
      provider: 'codex',
      kind: 'subscription',
      plan,
      windows: windows.slice(0, USAGE_WINDOWS_MAX),
      observedAt,
      error: null,
    },
  };
}

/**
 * Parses Anthropic API `anthropic-ratelimit-*` headers (both standard RPM/TPM headers and unified
 * window headers when present) into a `ModelRateLimitReading`.
 */
export function parseAnthropicRateLimitHeaders(
  headers: HeaderLookup | null | undefined,
  options: { nowMs?: number } = {},
): ModelRateLimitReading | null {
  if (!headers) return null;
  const nowMs = options.nowMs ?? Date.now();
  const observedAt = new Date(nowMs).toISOString();

  // Check unified headers first if present.
  const unifiedStatus = getHeader(headers, 'anthropic-ratelimit-unified-status');
  const unifiedClaim = getHeader(headers, 'anthropic-ratelimit-unified-representative-claim');
  const unifiedReset = parseResetValue(getHeader(headers, 'anthropic-ratelimit-unified-reset'), { nowMs });
  const unifiedUtil = parseFiniteNumber(getHeader(headers, 'anthropic-ratelimit-unified-5h-utilization'));

  if (unifiedStatus || unifiedClaim || unifiedReset) {
    const windowName = unifiedClaim || 'five_hour';
    const limited = unifiedStatus?.toLowerCase() === 'rejected';
    const warning = unifiedStatus?.toLowerCase() === 'allowed_warning';
    const pct = unifiedUtil !== null ? usagePct(unifiedUtil, 'fraction') : limited ? 100 : null;
    const kind =
      windowName === 'seven_day' ? 'seven_day' : windowName === 'five_hour' ? 'five_hour' : 'other';
    return {
      window: windowName,
      status: unifiedStatus ?? undefined,
      overageStatus: getHeader(headers, 'anthropic-ratelimit-unified-overage-status') ?? '',
      usingOverage: false,
      resetsAt: unifiedReset,
      overageResetsAt: null,
      utilization: unifiedUtil,
      observation: {
        provider: 'claude',
        kind: 'api_key',
        plan: null,
        windows: [
          {
            kind,
            label: USAGE_WINDOW_LABELS[kind],
            usedPct: pct,
            resetsAt: unifiedReset,
            status: makeWindowStatus(pct, limited, warning),
          },
        ],
        observedAt,
        error: null,
      },
    };
  }

  // Standard Anthropic API key RPM/TPM headers.
  const reqLimit = parseFiniteNumber(getHeader(headers, 'anthropic-ratelimit-requests-limit'));
  const reqRem = parseFiniteNumber(getHeader(headers, 'anthropic-ratelimit-requests-remaining'));
  const reqReset = parseResetValue(getHeader(headers, 'anthropic-ratelimit-requests-reset'), { nowMs });

  const tokLimit = parseFiniteNumber(
    getHeader(headers, 'anthropic-ratelimit-tokens-limit') ??
      getHeader(headers, 'anthropic-ratelimit-input-tokens-limit'),
  );
  const tokRem = parseFiniteNumber(
    getHeader(headers, 'anthropic-ratelimit-tokens-remaining') ??
      getHeader(headers, 'anthropic-ratelimit-input-tokens-remaining'),
  );
  const tokReset = parseResetValue(
    getHeader(headers, 'anthropic-ratelimit-tokens-reset') ??
      getHeader(headers, 'anthropic-ratelimit-input-tokens-reset'),
    { nowMs },
  );

  const reqUtil = parseRatioUtilization(reqLimit, reqRem);
  const tokUtil = parseRatioUtilization(tokLimit, tokRem);
  if (reqUtil === null && tokUtil === null && !reqReset && !tokReset) return null;

  const pickTokens = tokUtil !== null && (reqUtil === null || tokUtil >= reqUtil);
  const utilization = pickTokens ? tokUtil : reqUtil;
  const resetsAt = (pickTokens ? tokReset : reqReset) ?? tokReset ?? reqReset;
  const limited = (reqRem !== null && reqRem <= 0) || (tokRem !== null && tokRem <= 0);

  return {
    window: pickTokens ? 'tokens' : 'requests',
    status: limited ? 'rejected' : utilization !== null && utilization >= 0.8 ? 'allowed_warning' : 'allowed',
    overageStatus: '',
    usingOverage: false,
    resetsAt,
    overageResetsAt: null,
    utilization,
    observation: null,
  };
}

/**
 * Parses standard OpenAI API `x-ratelimit-*` headers into a `ModelRateLimitReading`.
 */
export function parseOpenAiRateLimitHeaders(
  headers: HeaderLookup | null | undefined,
  options: { nowMs?: number } = {},
): ModelRateLimitReading | null {
  if (!headers) return null;
  const nowMs = options.nowMs ?? Date.now();

  const reqLimit = parseFiniteNumber(getHeader(headers, 'x-ratelimit-limit-requests'));
  const reqRem = parseFiniteNumber(getHeader(headers, 'x-ratelimit-remaining-requests'));
  const reqReset = parseResetValue(getHeader(headers, 'x-ratelimit-reset-requests'), { nowMs });

  const tokLimit = parseFiniteNumber(getHeader(headers, 'x-ratelimit-limit-tokens'));
  const tokRem = parseFiniteNumber(getHeader(headers, 'x-ratelimit-remaining-tokens'));
  const tokReset = parseResetValue(getHeader(headers, 'x-ratelimit-reset-tokens'), { nowMs });

  const reqUtil = parseRatioUtilization(reqLimit, reqRem);
  const tokUtil = parseRatioUtilization(tokLimit, tokRem);
  if (reqUtil === null && tokUtil === null && !reqReset && !tokReset) return null;

  const pickTokens = tokUtil !== null && (reqUtil === null || tokUtil >= reqUtil);
  const utilization = pickTokens ? tokUtil : reqUtil;
  const resetsAt = (pickTokens ? tokReset : reqReset) ?? tokReset ?? reqReset;
  const limited = (reqRem !== null && reqRem <= 0) || (tokRem !== null && tokRem <= 0);

  return {
    window: pickTokens ? 'tokens' : 'requests',
    status: limited ? 'rejected' : utilization !== null && utilization >= 0.8 ? 'allowed_warning' : 'allowed',
    overageStatus: '',
    usingOverage: false,
    resetsAt,
    overageResetsAt: null,
    utilization,
    observation: null,
  };
}
