/**
 * When the loop tries a failed model call again, and how long it waits first. Ported from Hermes: three tries with a
 * short backoff, then, while the provider has an outage, up to five waiting rounds of about 15, 30 and 60 seconds.
 * Credential problems, usage limits that reset later and requests the provider rejected are never retried here: the
 * runner tells the person about those.
 */
import type { ModelErrorInfo } from '../model/types.js';
import { contextOverflowOf } from '../usage/index.js';
import type { LoopRetryOptions } from './types.js';

export const DEFAULT_QUICK_RETRIES = 2;
export const DEFAULT_RETRY_BASE_MS = 2000;
export const DEFAULT_RETRY_MAX_MS = 60_000;
export const DEFAULT_OUTAGE_WAITS_MS: readonly number[] = [15_000, 30_000, 60_000, 60_000, 60_000];
/** A provider that names its own wait during an outage knows better than the schedule, within reason. */
const OUTAGE_RETRY_AFTER_CAP_MS = 120_000;

export interface RetryPolicy {
  quickRetries: number;
  baseDelayMs: number;
  maxDelayMs: number;
  outageWaitsMs: readonly number[];
}

export function resolveRetryPolicy(options?: LoopRetryOptions): RetryPolicy {
  const explicitBudget = options?.maxRetries !== undefined;
  const quickRetries = Math.max(0, Math.floor(options?.maxRetries ?? DEFAULT_QUICK_RETRIES));
  const baseDelayMs = Math.max(0, Math.floor(options?.baseDelayMs ?? DEFAULT_RETRY_BASE_MS));
  const maxDelayMs = Math.max(baseDelayMs, Math.floor(options?.maxDelayMs ?? DEFAULT_RETRY_MAX_MS));
  const outageWaitsMs = (options?.outageWaitsMs ?? (explicitBudget ? [] : DEFAULT_OUTAGE_WAITS_MS)).map(
    (ms) => Math.max(0, Math.floor(ms)),
  );
  return { quickRetries, baseDelayMs, maxDelayMs, outageWaitsMs };
}

/** Codes that a retry of the same request can never fix. */
const NEVER_RETRIED: ReadonlySet<string> = new Set([
  'authentication_failed',
  'logged_out',
  'billing_error',
  'extra_usage_blocked',
  'extra_usage_unknown',
  'request_rejected',
  'context_overflow',
  'cli_missing',
  'gateway_config',
  'cancelled',
]);

/** The wait the provider named (`Retry-After`, or a reset time), in milliseconds, when it named one. */
function namedWaitMs(error: ModelErrorInfo, nowMs: number): number | null {
  if (
    typeof error.retryAfterMs === 'number' &&
    Number.isFinite(error.retryAfterMs) &&
    error.retryAfterMs > 0
  ) {
    return Math.round(error.retryAfterMs);
  }
  if (error.credentialUntil) {
    const until = Date.parse(error.credentialUntil);
    if (!Number.isNaN(until) && until > nowMs) return Math.round(until - nowMs);
  }
  return null;
}

function isRateLimit(error: ModelErrorInfo): boolean {
  return error.code === 'rate_limit' || error.statusCode === 429;
}

/**
 * `quick` for a passing failure worth a short backoff, `outage` when the provider itself is away (overloaded, 5xx,
 * timeouts, network, a stream that ended early) and longer waits may help, `none` when retrying here can't help.
 */
export function retryKindOf(
  error: ModelErrorInfo,
  nowMs: number,
  policy: RetryPolicy,
): 'none' | 'quick' | 'outage' {
  if (!error.retryable || NEVER_RETRIED.has(error.code)) return 'none';
  if (
    error.credentialState === 'quota_exhausted' ||
    error.credentialState === 'auth_expired' ||
    error.credentialState === 'auth_revoked'
  ) {
    return 'none';
  }
  if (contextOverflowOf(error)) return 'none';
  if (isRateLimit(error)) {
    // A limit that lifts only later is the runner's to report (and to carry the turn on after it), not a retry here.
    const wait = namedWaitMs(error, nowMs);
    return wait !== null && wait > policy.maxDelayMs ? 'none' : 'quick';
  }
  return 'outage';
}

export interface RetryProgress {
  quick: number;
  outageRounds: number;
}

/** How long to wait before the next try, or null when this error has had all the tries it gets. */
export function nextRetryDelayMs(
  error: ModelErrorInfo,
  progress: RetryProgress,
  policy: RetryPolicy,
  nowMs: number,
): { ms: number; kind: 'quick' | 'outage' } | null {
  const kind = retryKindOf(error, nowMs, policy);
  if (kind === 'none') return null;
  const named = namedWaitMs(error, nowMs);
  if (progress.quick < policy.quickRetries) {
    const backoff = Math.min(policy.maxDelayMs, Math.round(policy.baseDelayMs * 2 ** progress.quick));
    const ms = named !== null ? Math.min(policy.maxDelayMs, Math.max(backoff, named)) : backoff;
    return { ms, kind: 'quick' };
  }
  if (kind === 'outage' && progress.outageRounds < policy.outageWaitsMs.length) {
    const scheduled = policy.outageWaitsMs[progress.outageRounds] ?? 0;
    const ms = named !== null ? Math.min(OUTAGE_RETRY_AFTER_CAP_MS, named) : scheduled;
    return { ms, kind: 'outage' };
  }
  return null;
}
