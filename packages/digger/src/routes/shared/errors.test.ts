import { describe, expect, it } from 'vitest';
import { nextRetryDelayMs, resolveRetryPolicy } from '../../loop/retry.js';
import { ModelTransportError } from '../../model/types.js';
import {
  classifyRouteException,
  classifyRouteHttpError,
  inferStreamErrorStatus,
  type RouteErrorKind,
} from './errors.js';
import {
  parseAnthropicRateLimitHeaders,
  parseCodexRateLimitEvent,
  parseCodexRateLimitHeaders,
  parseOpenAiRateLimitHeaders,
  parseResetValue,
} from './rate-limits.js';
import { resolveApiKey } from './transforms.js';

const NOW_MS = Date.parse('2026-11-30T18:00:00Z');

// Mirrors the key classification patterns in `packages/agent-runtime/src/failures.ts` so every
// mapped route error is verified to classify the same way Hermes errors do.
const GATEWAY_NO_ROOM = /all accounts for \S+ are rate limited(?:; next available in (\d+)s)?/i;
const PROVIDER_DECLINED =
  /safety filter refused|content[_ ]polic(?:y|ies)|safeguards? flagged|flagged (?:this|your) (?:message|request|prompt)|refused (?:this|the|your) (?:request|prompt)|declined to (?:answer|respond)|won['’]t answer this/i;
const USAGE_LIMIT_TEXT =
  /usage[_ ]limit|hit your (usage )?limit|limit (has been )?reached|insufficient[_ ]quota|quota (exceeded|exhausted)|credit balance is too low|usageLimitExceeded/i;
const SIGNIN_TEXT =
  /not logged in|please run \/login|log ?in again|sign in again|oauth token (has )?(expired|been revoked)|token[_ ]expired|invalid[_ ]grant|refresh token|could not be refreshed|token refresh failed|no codex credentials|re-?authenticate|invalid (api|x-api-)key|authentication[_ ](error|failed)|\b401\b|unauthori[sz]ed|not signed in/i;
const PROVIDER_TEXT =
  /Fusebox is restarting|Fusebox stopped before the answer was complete|overloaded|\b5\d\d\b|internal server error|bad gateway|service unavailable|gateway time-?out|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|socket hang up|fetch failed|connection (error|refused|reset)|stream disconnected|error sending request|timed out|rate[_ ]limit|\b429\b|too many requests|flex capacity|upstream for \S+ stalled/i;

function classifyLikeWhombat(info: {
  message: string;
  credentialState?: string | null;
  credentialUntil?: string | null;
}): { code: string; resetsAt?: string | null } {
  if (info.credentialState === 'quota_exhausted') {
    return { code: 'usage_limit', resetsAt: info.credentialUntil ?? null };
  }
  if (info.credentialState === 'auth_revoked' || info.credentialState === 'auth_expired') {
    return { code: 'signin' };
  }
  if (info.credentialState === 'outage') {
    return { code: 'provider' };
  }
  if (PROVIDER_DECLINED.test(info.message)) return { code: 'refused' };
  if (GATEWAY_NO_ROOM.test(info.message)) {
    return { code: 'usage_limit', resetsAt: info.credentialUntil ?? null };
  }
  if (USAGE_LIMIT_TEXT.test(info.message)) {
    return { code: 'usage_limit', resetsAt: info.credentialUntil ?? null };
  }
  if (SIGNIN_TEXT.test(info.message)) return { code: 'signin' };
  if (PROVIDER_TEXT.test(info.message)) return { code: 'provider' };
  return { code: 'internal' };
}

describe('shared route error classification and rate-limit parsing', () => {
  it('maps 401, 402, 429 (quota vs transient), 529, Fusebox, and refusals to failures.ts parity', () => {
    const auth401 = classifyRouteHttpError({
      providerLabel: 'Anthropic API',
      routeKind: 'anthropic-api',
      status: 401,
      bodyText: JSON.stringify({ error: { type: 'authentication_error', message: 'invalid x-api-key' } }),
      nowMs: NOW_MS,
    });
    expect(auth401.code).toBe('authentication_failed');
    expect(auth401.credentialState).toBe('auth_revoked');
    expect(auth401.retryable).toBe(false);
    expect(classifyLikeWhombat(auth401)).toEqual({ code: 'signin' });

    const billing402 = classifyRouteHttpError({
      providerLabel: 'OpenAI API',
      routeKind: 'openai-api',
      status: 400,
      bodyText: JSON.stringify({ error: { code: 'billing', message: 'Your credit balance is too low.' } }),
      nowMs: NOW_MS,
    });
    expect(billing402.code).toBe('billing_error');
    expect(billing402.credentialState).toBe('quota_exhausted');
    expect(classifyLikeWhombat(billing402)).toEqual({ code: 'usage_limit', resetsAt: null });

    const transient429 = classifyRouteHttpError({
      providerLabel: 'Anthropic API',
      routeKind: 'anthropic-api',
      status: 429,
      headers: { 'retry-after': '30' },
      bodyText: JSON.stringify({
        error: { type: 'rate_limit_error', message: 'Number of requests exceeded' },
      }),
      nowMs: NOW_MS,
    });
    expect(transient429.code).toBe('rate_limit');
    expect(transient429.retryable).toBe(true);
    expect(transient429.credentialState).toBeNull();
    expect(transient429.credentialUntil).toBe('2026-11-30T18:00:30Z');
    expect(classifyLikeWhombat(transient429)).toEqual({ code: 'provider' });

    const codexQuota429 = classifyRouteHttpError({
      providerLabel: 'ChatGPT',
      routeKind: 'chatgpt-subscription',
      status: 429,
      bodyText: JSON.stringify({
        error: {
          code: 'usage_limit_reached',
          message: 'The usage limit has been reached',
          resets_at: Math.floor(Date.parse('2026-11-30T21:00:00Z') / 1000),
        },
      }),
      nowMs: NOW_MS,
    });
    expect(codexQuota429.code).toBe('rate_limit');
    expect(codexQuota429.retryable).toBe(false);
    expect(codexQuota429.credentialState).toBe('quota_exhausted');
    expect(codexQuota429.credentialUntil).toBe('2026-11-30T21:00:00Z');
    expect(classifyLikeWhombat(codexQuota429)).toEqual({
      code: 'usage_limit',
      resetsAt: '2026-11-30T21:00:00Z',
    });

    const fusebox429 = classifyRouteHttpError({
      providerLabel: 'Fusebox',
      routeKind: 'chatgpt-gateway',
      status: 429,
      bodyText: JSON.stringify({
        error: { message: 'all accounts for gpt-6-sol are rate limited; next available in 600s' },
      }),
      nowMs: NOW_MS,
    });
    expect(fusebox429.credentialState).toBe('quota_exhausted');
    expect(fusebox429.credentialUntil).toBe('2026-11-30T18:10:00Z');
    expect(classifyLikeWhombat(fusebox429)).toEqual({
      code: 'usage_limit',
      resetsAt: '2026-11-30T18:10:00Z',
    });

    const overloaded529 = classifyRouteHttpError({
      providerLabel: 'Anthropic API',
      routeKind: 'anthropic-api',
      status: 529,
      bodyText: JSON.stringify({ error: { type: 'overloaded_error', message: 'Overloaded' } }),
      nowMs: NOW_MS,
    });
    expect(overloaded529.code).toBe('overloaded');
    expect(overloaded529.retryable).toBe(true);
    expect(overloaded529.credentialState).toBe('outage');
    expect(classifyLikeWhombat(overloaded529)).toEqual({ code: 'provider' });

    const policyRefusal = classifyRouteHttpError({
      providerLabel: 'OpenAI API',
      routeKind: 'openai-api',
      status: 400,
      bodyText: JSON.stringify({
        error: {
          code: 'content_policy_violation',
          message: 'Your request was rejected by our safety system.',
        },
      }),
      nowMs: NOW_MS,
    });
    expect(policyRefusal.code).toBe('request_rejected');
    expect(policyRefusal.retryable).toBe(false);
    expect(classifyLikeWhombat(policyRefusal)).toEqual({ code: 'refused' });

    const fuseboxRestart = classifyRouteHttpError({
      providerLabel: 'Fusebox',
      routeKind: 'chatgpt-gateway',
      status: 503,
      bodyText: JSON.stringify({ error: { message: 'Fusebox is restarting; try again' } }),
      nowMs: NOW_MS,
    });
    expect(fuseboxRestart.code).toBe('server_error');
    expect(fuseboxRestart.retryable).toBe(true);
    expect(classifyLikeWhombat(fuseboxRestart)).toEqual({ code: 'provider' });
  });

  it('classifies aborts, timeouts, mid-stream SDK errors, and missing API keys cleanly', async () => {
    const ac = new AbortController();
    ac.abort();
    const cancelled = classifyRouteException(new Error('aborted'), {
      providerLabel: 'OpenAI API',
      routeKind: 'openai-api',
      signal: ac.signal,
    });
    expect(cancelled.code).toBe('cancelled');
    expect(cancelled.retryable).toBe(false);

    const timedOut = classifyRouteException(new Error('timeout'), {
      providerLabel: 'Anthropic API',
      routeKind: 'anthropic-api',
      timedOut: true,
    });
    expect(timedOut.code).toBe('timeout');
    expect(timedOut.retryable).toBe(true);
    expect(classifyLikeWhombat(timedOut)).toEqual({ code: 'provider' });

    const streamErr = classifyRouteException(
      Object.assign(new Error('Fusebox stopped before the answer was complete'), {
        name: 'APIError',
        error: { message: 'Fusebox stopped before the answer was complete' },
      }),
      { providerLabel: 'Fusebox', routeKind: 'chatgpt-gateway', nowMs: NOW_MS },
    );
    expect(streamErr.code).toBe('server_error');
    expect(streamErr.credentialState).toBe('outage');
    expect(streamErr.retryable).toBe(true);
    expect(classifyLikeWhombat(streamErr)).toEqual({ code: 'provider' });

    await expect(resolveApiKey({ required: true, providerLabel: 'Anthropic API' })).rejects.toSatisfy(
      (err: unknown) => {
        if (!(err instanceof ModelTransportError)) return false;
        expect(err.code).toBe('authentication_failed');
        expect(err.credentialState).toBe('auth_revoked');
        expect(classifyLikeWhombat(err.toErrorInfo())).toEqual({ code: 'signin' });
        return true;
      },
    );
  });

  it('parses duration, epoch, and ISO reset headers and provider rate-limit readings', () => {
    expect(parseResetValue('1m30s', { nowMs: NOW_MS })).toBe('2026-11-30T18:01:30Z');
    expect(parseResetValue('250ms', { nowMs: NOW_MS })).toBe('2026-11-30T18:00:00Z');
    expect(parseResetValue('45', { nowMs: NOW_MS, numericIsDelta: true })).toBe('2026-11-30T18:00:45Z');
    expect(parseResetValue('2026-11-30T19:00:00Z', { nowMs: NOW_MS })).toBe('2026-11-30T19:00:00Z');

    const codex = parseCodexRateLimitHeaders(
      {
        'x-codex-primary-used-percent': '42.5',
        'x-codex-primary-window-minutes': '300',
        'x-codex-primary-reset-at': String(Math.floor(Date.parse('2026-11-30T23:00:00Z') / 1000)),
        'x-codex-secondary-used-percent': '18',
        'x-codex-secondary-window-minutes': '10080',
        'x-codex-secondary-reset-at': String(Math.floor(Date.parse('2026-12-07T00:00:00Z') / 1000)),
      },
      { nowMs: NOW_MS },
    );
    expect(codex?.window).toBe('five_hour');
    expect(codex?.resetsAt).toBe('2026-11-30T23:00:00Z');
    expect(codex?.observation?.provider).toBe('codex');
    expect(codex?.observation?.windows).toHaveLength(2);
    expect(codex?.observation?.windows[0]).toMatchObject({ kind: 'five_hour', usedPct: 42.5 });
    expect(codex?.observation?.windows[1]).toMatchObject({ kind: 'seven_day', usedPct: 18 });

    const codexEvent = parseCodexRateLimitEvent(
      {
        type: 'codex.rate_limits',
        plan_type: 'plus',
        rate_limits: {
          primary: {
            used_percent: 85,
            window_minutes: 300,
            reset_at: Math.floor(Date.parse('2026-11-30T22:00:00Z') / 1000),
          },
        },
      },
      { nowMs: NOW_MS },
    );
    expect(codexEvent?.status).toBe('allowed_warning');
    expect(codexEvent?.observation?.plan).toBe('plus');

    const anthropic = parseAnthropicRateLimitHeaders(
      {
        'anthropic-ratelimit-requests-limit': '100',
        'anthropic-ratelimit-requests-remaining': '20',
        'anthropic-ratelimit-requests-reset': '2026-11-30T18:01:00Z',
      },
      { nowMs: NOW_MS },
    );
    expect(anthropic?.utilization).toBeCloseTo(0.8);
    expect(anthropic?.resetsAt).toBe('2026-11-30T18:01:00Z');

    const openai = parseOpenAiRateLimitHeaders(
      {
        'x-ratelimit-limit-tokens': '100000',
        'x-ratelimit-remaining-tokens': '90000',
        'x-ratelimit-reset-tokens': '12s',
      },
      { nowMs: NOW_MS },
    );
    expect(openai?.utilization).toBeCloseTo(0.1);
    expect(openai?.resetsAt).toBe('2026-11-30T18:00:12Z');
  });

  it('marks every route’s “too long for the context window” error as an overflow, not a retry or a refusal', () => {
    const anthropic = classifyRouteHttpError({
      providerLabel: 'Anthropic API',
      routeKind: 'anthropic-api',
      status: 400,
      bodyText: JSON.stringify({
        error: {
          type: 'invalid_request_error',
          message: 'prompt is too long: 212000 tokens > 200000 maximum',
        },
      }),
      nowMs: NOW_MS,
    });
    expect(anthropic).toMatchObject({ code: 'context_overflow', retryable: false, statusCode: 400 });

    const openai = classifyRouteHttpError({
      providerLabel: 'OpenAI API',
      routeKind: 'openai-api',
      status: 400,
      bodyText: JSON.stringify({
        error: {
          code: 'context_length_exceeded',
          message: 'Your input exceeds the context window of this model.',
        },
      }),
      nowMs: NOW_MS,
    });
    expect(openai.code).toBe('context_overflow');

    // A rate limit that happens to mention the context stays a rate limit.
    const limited = classifyRouteHttpError({
      providerLabel: 'OpenAI API',
      routeKind: 'openai-api',
      status: 429,
      bodyText: JSON.stringify({ error: { message: 'maximum context length is 8192 tokens; slow down' } }),
      nowMs: NOW_MS,
    });
    expect(limited.code).not.toBe('context_overflow');

    expect(inferStreamErrorStatus('invalid_request_error', 'prompt is too long')).toBe(400);
  });

  it('marks Anthropic’s input-plus-output limit and a request too large (413) as an overflow on every route', () => {
    const routes: readonly RouteErrorKind[] = [
      'anthropic-api',
      'openai-api',
      'chat-completions',
      'chatgpt-subscription',
      'chatgpt-gateway',
    ];
    const cases: readonly { status: number; bodyText: string }[] = [
      {
        status: 400,
        bodyText: JSON.stringify({
          type: 'error',
          error: {
            type: 'invalid_request_error',
            message:
              'input length and `max_tokens` exceed context limit: 197000 + 21333 > 200000, decrease input length or `max_tokens` and try again',
          },
        }),
      },
      {
        status: 413,
        bodyText: JSON.stringify({
          type: 'error',
          error: { type: 'request_too_large', message: 'Request exceeds the maximum size' },
        }),
      },
      // The AI gateway's own refusal, in OpenAI's shape, and a proxy's plain page.
      {
        status: 413,
        bodyText: JSON.stringify({
          error: {
            message: 'The request is larger than the AI gateway takes (64 MiB).',
            type: 'invalid_request_error',
            code: 'request_too_large',
            param: null,
          },
        }),
      },
      { status: 413, bodyText: '<html><title>413 Request Entity Too Large</title></html>' },
    ];
    for (const routeKind of routes) {
      for (const { status, bodyText } of cases) {
        const info = classifyRouteHttpError({
          providerLabel: 'Provider',
          routeKind,
          status,
          bodyText,
          nowMs: NOW_MS,
        });
        expect(info, `${routeKind} ${status} ${bodyText}`).toMatchObject({
          code: 'context_overflow',
          retryable: false,
          statusCode: status,
        });
      }
      // From an SDK error, and from an error event in the middle of a stream (no HTTP status of its own).
      const fromSdk = classifyRouteException(
        Object.assign(new Error('413 Request exceeds the maximum size'), {
          name: 'APIError',
          status: 413,
          error: {
            type: 'error',
            error: { type: 'request_too_large', message: 'Request exceeds the maximum size' },
          },
        }),
        { providerLabel: 'Provider', routeKind, nowMs: NOW_MS },
      );
      expect(fromSdk.code, routeKind).toBe('context_overflow');
      const midStream = classifyRouteException(
        Object.assign(new Error('stream error'), {
          name: 'APIError',
          error: {
            type: 'error',
            error: {
              type: 'invalid_request_error',
              message: 'input length and `max_tokens` exceed context limit: 197000 + 21333 > 200000',
            },
          },
        }),
        { providerLabel: 'Provider', routeKind, nowMs: NOW_MS },
      );
      expect(midStream.code, routeKind).toBe('context_overflow');
    }
    expect(inferStreamErrorStatus('request_too_large', 'Request exceeds the maximum size')).toBe(413);
  });

  describe('a ChatGPT 429', () => {
    const fiveHoursOn = String(Math.floor(Date.parse('2026-11-30T23:00:00Z') / 1000));
    // Codex sends its window headers on every reply, the short limit's too.
    const windowHeaders = {
      'x-codex-primary-used-percent': '41',
      'x-codex-primary-window-minutes': '300',
      'x-codex-primary-reset-at': fiveHoursOn,
      'x-codex-secondary-reset-at': String(Math.floor(Date.parse('2026-12-07T00:00:00Z') / 1000)),
    };
    const policy = resolveRetryPolicy();

    it('waits out a short rate_limit_exceeded for the time it names, not the plan window', () => {
      const info = classifyRouteHttpError({
        providerLabel: 'ChatGPT',
        routeKind: 'chatgpt-subscription',
        status: 429,
        headers: windowHeaders,
        bodyText: JSON.stringify({
          error: {
            code: 'rate_limit_exceeded',
            message: 'Rate limit reached for gpt-6-sol on tokens per min. Please try again in 1.2s.',
          },
        }),
        nowMs: NOW_MS,
      });
      expect(info).toMatchObject({ code: 'rate_limit', retryable: true, credentialState: null });
      expect(info.retryAfterMs).toBe(1200);
      expect(info.credentialUntil).not.toBe('2026-11-30T23:00:00Z');
      const next = nextRetryDelayMs(info, { quick: 0, outageRounds: 0 }, policy, NOW_MS);
      expect(next?.kind).toBe('quick');
      expect(next?.ms).toBeLessThanOrEqual(policy.baseDelayMs);
    });

    it('takes the wait from Retry-After when the text names none', () => {
      const info = classifyRouteHttpError({
        providerLabel: 'ChatGPT',
        routeKind: 'chatgpt-subscription',
        status: 429,
        headers: { ...windowHeaders, 'retry-after': '3' },
        bodyText: JSON.stringify({ error: { code: 'rate_limit_exceeded', message: 'Slow down.' } }),
        nowMs: NOW_MS,
      });
      expect(info).toMatchObject({ retryable: true, credentialState: null, retryAfterMs: 3000 });
      expect(info.credentialUntil).toBe('2026-11-30T18:00:03Z');
      expect(nextRetryDelayMs(info, { quick: 0, outageRounds: 0 }, policy, NOW_MS)).toEqual({
        ms: 3000,
        kind: 'quick',
      });
    });

    it('takes a bare 429 with only the window headers as a passing limit', () => {
      const info = classifyRouteHttpError({
        providerLabel: 'ChatGPT',
        routeKind: 'chatgpt-subscription',
        status: 429,
        headers: windowHeaders,
        bodyText: JSON.stringify({ error: { message: 'Too many requests' } }),
        nowMs: NOW_MS,
      });
      expect(info).toMatchObject({ retryable: true, credentialState: null, credentialUntil: null });
      expect(nextRetryDelayMs(info, { quick: 0, outageRounds: 0 }, policy, NOW_MS)?.kind).toBe('quick');
    });

    it('waits out a short limit that ends the stream (no headers, delay in the text)', () => {
      const info = classifyRouteHttpError({
        providerLabel: 'ChatGPT',
        routeKind: 'chatgpt-subscription',
        status: inferStreamErrorStatus(
          'rate_limit_exceeded',
          'Rate limit reached. Please try again in 28ms.',
        ),
        bodyText: 'Rate limit reached. Please try again in 28ms.',
        parsedBody: { code: 'rate_limit_exceeded', message: 'Rate limit reached. Please try again in 28ms.' },
        nowMs: NOW_MS,
      });
      expect(info).toMatchObject({ retryable: true, credentialState: null, retryAfterMs: 28 });
    });

    it('still reads usage_limit_reached as the plan’s usage limit, resetting with the window', () => {
      const info = classifyRouteHttpError({
        providerLabel: 'ChatGPT',
        routeKind: 'chatgpt-subscription',
        status: 429,
        headers: windowHeaders,
        bodyText: JSON.stringify({
          error: { type: 'usage_limit_reached', message: 'The usage limit has been reached' },
        }),
        nowMs: NOW_MS,
      });
      expect(info).toMatchObject({
        retryable: false,
        credentialState: 'quota_exhausted',
        credentialUntil: '2026-11-30T23:00:00Z',
      });
      expect(nextRetryDelayMs(info, { quick: 0, outageRounds: 0 }, policy, NOW_MS)).toBeNull();
    });

    it('still reads usage_not_included and the window-reached header as the plan’s usage limit', () => {
      const notIncluded = classifyRouteHttpError({
        providerLabel: 'ChatGPT',
        routeKind: 'chatgpt-subscription',
        status: 429,
        bodyText: JSON.stringify({ error: { code: 'usage_not_included', message: 'Not in your plan' } }),
        nowMs: NOW_MS,
      });
      expect(notIncluded).toMatchObject({ retryable: false, credentialState: 'quota_exhausted' });
      const reached = classifyRouteHttpError({
        providerLabel: 'ChatGPT',
        routeKind: 'chatgpt-subscription',
        status: 429,
        headers: { ...windowHeaders, 'x-codex-rate-limit-reached-type': 'primary' },
        bodyText: JSON.stringify({ error: { message: 'Too many requests' } }),
        nowMs: NOW_MS,
      });
      expect(reached).toMatchObject({
        retryable: false,
        credentialState: 'quota_exhausted',
        credentialUntil: '2026-11-30T23:00:00Z',
      });
    });
  });

  it('waits out an untagged 429 that names a short wait, whatever its words say', () => {
    // A compatible server sends OpenAI's wording without its error code.
    const info = classifyRouteHttpError({
      providerLabel: 'OpenAI',
      routeKind: 'openai-api',
      status: 429,
      bodyText: JSON.stringify({
        error: { message: 'Rate limit reached for gpt-6-sol on requests per min. Please try again in 1.2s.' },
      }),
      nowMs: NOW_MS,
    });
    expect(info).toMatchObject({
      code: 'rate_limit',
      retryable: true,
      credentialState: null,
      retryAfterMs: 1200,
    });
  });

  it('reads a usage limit as the limit when the wait it names is hours long', () => {
    const info = classifyRouteHttpError({
      providerLabel: 'Anthropic',
      routeKind: 'anthropic-api',
      status: 429,
      headers: { 'retry-after': '18000' },
      bodyText: JSON.stringify({
        error: { type: 'rate_limit_error', message: 'You have hit your usage limit' },
      }),
      nowMs: NOW_MS,
    });
    expect(info).toMatchObject({ retryable: false, credentialState: 'quota_exhausted' });
  });

  it('still reads a quota code as the limit when a wait is named beside it', () => {
    const info = classifyRouteHttpError({
      providerLabel: 'OpenAI',
      routeKind: 'openai-api',
      status: 429,
      headers: { 'retry-after': '20' },
      bodyText: JSON.stringify({
        error: { code: 'insufficient_quota', message: 'You exceeded your current quota.' },
      }),
      nowMs: NOW_MS,
    });
    expect(info).toMatchObject({ retryable: false, credentialState: 'quota_exhausted' });
  });
});
