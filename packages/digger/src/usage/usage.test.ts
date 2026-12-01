import { describe, expect, it } from 'vitest';
import {
  classifyTurnFailure,
  claudeExtraUsageRequired,
  claudePlanResetAt,
  gatewayRoomAt,
  providerDeclinedContent,
} from '../../../agent-runtime/src/failures.ts';
import {
  addTurnUsage,
  CONTEXT_OVERFLOW_ERROR_CODE,
  CONTEXT_OVERFLOW_MESSAGE,
  cacheHitRate,
  contextOverflowOf,
  foldTurnUsage,
  formatResetTimestampUtc,
  mapModelErrorInfo,
  mapModelFailure,
  normalizeAnthropicUsage,
  parseContextLimitTokens,
  TurnUsageAccumulator,
  toTurnErrorEvent,
} from './index.ts';

describe('TurnUsage accounting', () => {
  it('counts a delegated child’s or a summary’s tokens in the totals but not as this chat’s largest call', () => {
    const acc = new TurnUsageAccumulator();
    acc.recordCall({ inputTokens: 20_000, outputTokens: 300 });
    acc.recordSubRun({ inputTokens: 180_000, outputTokens: 900, largestCallInputTokens: 150_000 });
    expect(acc.snapshot()).toMatchObject({
      inputTokens: 200_000,
      outputTokens: 1_200,
      largestCallInputTokens: 20_000,
    });
  });

  it('sums uncached, cache read, and cache write tokens per call and tracks largest single call', () => {
    const acc = new TurnUsageAccumulator();
    expect(acc.snapshot()).toBeNull();

    // Call 1: cold write (500 uncached + 0 cache read + 8000 cache write = 8500 total input)
    const call1 = acc.recordAnthropicRaw({
      input_tokens: 500,
      output_tokens: 120,
      cache_read_input_tokens: 0,
      cache_creation_input_tokens: 8000,
      cost_usd: 0.03,
    });
    expect(call1).toEqual({
      inputTokens: 8500,
      outputTokens: 120,
      cacheReadTokens: 0,
      cacheWriteTokens: 8000,
      costUsd: 0.03,
    });

    // Call 2: warm hit (300 uncached + 8500 cache read + 400 cache write = 9200 total input)
    acc.recordAnthropicRaw({
      input_tokens: 300,
      output_tokens: 240,
      cache_read_input_tokens: 8500,
      cache_creation_input_tokens: 400,
      cost_usd: 0.01,
    });

    const summary = acc.snapshot();
    expect(acc.callCount).toBe(2);
    expect(summary).toEqual({
      inputTokens: 17_700,
      outputTokens: 360,
      cacheReadTokens: 8500,
      cacheWriteTokens: 8400,
      largestCallInputTokens: 9200,
      costUsd: 0.04,
    });
    expect(summary).not.toBeNull();
    if (summary) expect(cacheHitRate(summary)).toBeCloseTo(8500 / 17_700, 6);
  });

  it('omits cache fields when provider reports none and supports inputTokensIncludesCache', () => {
    const plain = normalizeAnthropicUsage({ input_tokens: 1200, output_tokens: 300 });
    expect(plain).toEqual({ inputTokens: 1200, outputTokens: 300 });
    expect('cacheReadTokens' in plain).toBe(false);
    expect('cacheWriteTokens' in plain).toBe(false);
    expect(cacheHitRate(plain)).toBeNull();

    const openaiStyle = normalizeAnthropicUsage({
      inputTokens: 5000,
      outputTokens: 100,
      cacheReadTokens: 4000,
      inputTokensIncludesCache: true,
    });
    expect(openaiStyle.inputTokens).toBe(5000);
    expect(openaiStyle.cacheReadTokens).toBe(4000);

    const folded = foldTurnUsage([plain, openaiStyle]);
    expect(folded).toEqual({
      inputTokens: 6200,
      outputTokens: 400,
      cacheReadTokens: 4000,
      largestCallInputTokens: 5000,
    });

    const merged = addTurnUsage(folded, {
      inputTokens: 8000,
      outputTokens: 50,
      cacheReadTokens: 7000,
      largestCallInputTokens: 8000,
    });
    expect(merged?.inputTokens).toBe(14_200);
    expect(merged?.cacheReadTokens).toBe(11_000);
    expect(merged?.largestCallInputTokens).toBe(8000);
  });
});

describe('Model failure mapping compatibility with classifyTurnFailure', () => {
  it('formats Claude plan limit with reset timestamp parsed identically by claudePlanResetAt and classifyTurnFailure', () => {
    const reset = new Date('2026-11-30T15:00:00.000Z');
    expect(formatResetTimestampUtc(reset)).toBe('2026-11-30T15:00:00Z');

    const ev = mapModelFailure({
      kind: 'plan_limit',
      resetsAt: reset,
      detail: '5-hour window is at 100%',
      code: 'rate_limit',
    });

    expect(ev.type).toBe('error');
    expect(ev.retryable).toBe(false);
    expect(ev.credentialState).toBe('quota_exhausted');
    expect(ev.credentialUntil).toBe('2026-11-30T15:00:00.000Z');
    expect(claudePlanResetAt(ev.message)).toBe('2026-11-30T15:00:00.000Z');

    const classified = classifyTurnFailure({
      error: ev.message,
      credentialState: ev.credentialState,
      credentialUntil: ev.credentialUntil,
    });
    expect(classified).toEqual({ code: 'usage_limit', resetsAt: '2026-11-30T15:00:00.000Z' });
  });

  it('maps extra-usage billing refusal to usage_limit with resetsAt: null', () => {
    const ev = mapModelFailure({ kind: 'extra_usage_required', code: 'billing_error' });
    expect(ev.retryable).toBe(false);
    expect(ev.credentialState).toBe('quota_exhausted');
    expect(ev.credentialUntil).toBeUndefined();
    expect(claudeExtraUsageRequired(ev.message)).toBe(true);

    const classified = classifyTurnFailure({
      error: ev.message,
      credentialState: ev.credentialState,
      credentialUntil: ev.credentialUntil,
    });
    expect(classified).toEqual({ code: 'usage_limit', resetsAt: null });

    // Even when coming through raw HTTP 400 error text:
    const fromRaw = toTurnErrorEvent({
      status: 400,
      message: 'Third-party apps now draw from your extra usage.',
    });
    expect(claudeExtraUsageRequired(fromRaw.message)).toBe(true);
    expect(classifyTurnFailure({ error: fromRaw.message, credentialState: fromRaw.credentialState })).toEqual(
      { code: 'usage_limit', resetsAt: null },
    );
  });

  it('maps fail-closed extra-usage probe error to retryable provider hiccup', () => {
    const ev = mapModelFailure({ kind: 'extra_usage_check_failed', detail: 'timeout' });
    expect(ev.retryable).toBe(true);
    expect(ev.credentialState).toBeUndefined();
    expect(classifyTurnFailure({ error: ev.message })).toEqual({ code: 'provider' });
  });

  it('maps AI gateway pool exhaustion so gatewayRoomAt and classifyTurnFailure agree', () => {
    const now = new Date('2026-11-30T12:00:00.000Z');
    const ev = mapModelFailure({
      kind: 'gateway_no_room',
      model: 'claude-sonnet-4-6',
      retryAfterSeconds: 600,
      now,
    });

    expect(ev.credentialState).toBe('quota_exhausted');
    expect(ev.credentialUntil).toBe('2026-11-30T12:10:00.000Z');
    expect(gatewayRoomAt(ev.message, now)).toBe('2026-11-30T12:10:00.000Z');
    expect(
      classifyTurnFailure({
        error: ev.message,
        credentialState: ev.credentialState,
        credentialUntil: ev.credentialUntil,
      }),
    ).toEqual({ code: 'usage_limit', resetsAt: '2026-11-30T12:10:00.000Z' });
  });

  it('maps sign-in (expired and revoked), content refusal, outage, transient 429, Fusebox restart, and missing CLI', () => {
    const expired = mapModelFailure({ kind: 'signin', revoked: false });
    expect(expired.retryable).toBe(false);
    expect(expired.credentialState).toBe('auth_expired');
    expect(classifyTurnFailure({ error: expired.message, credentialState: expired.credentialState })).toEqual(
      {
        code: 'signin',
      },
    );
    // Also classifies as signin from message alone (even without credentialState).
    expect(classifyTurnFailure({ error: expired.message })).toEqual({ code: 'signin' });

    const revoked = mapModelFailure({ kind: 'signin', revoked: true });
    expect(revoked.credentialState).toBe('auth_revoked');
    expect(classifyTurnFailure({ error: revoked.message, credentialState: revoked.credentialState })).toEqual(
      {
        code: 'signin',
      },
    );

    const refused = mapModelFailure({ kind: 'refused', detail: 'Blocked by output classifier' });
    expect(refused.retryable).toBe(false);
    expect(refused.credentialState).toBeUndefined();
    expect(providerDeclinedContent(refused.message)).toBe(true);
    expect(classifyTurnFailure({ error: refused.message })).toEqual({ code: 'refused' });

    const outage = mapModelFailure({ kind: 'outage', status: 529 });
    expect(outage.retryable).toBe(true);
    expect(outage.credentialState).toBe('outage');
    expect(classifyTurnFailure({ error: outage.message, credentialState: outage.credentialState })).toEqual({
      code: 'provider',
    });

    const blip = mapModelFailure({ kind: 'rate_limit', retryAfterSeconds: 15 });
    expect(blip.retryable).toBe(true);
    expect(blip.credentialState).toBeUndefined();
    expect(classifyTurnFailure({ error: blip.message })).toEqual({ code: 'provider' });

    const restarting = mapModelFailure({ kind: 'gateway_restarting', cutShort: true });
    expect(restarting.retryable).toBe(true);
    expect(classifyTurnFailure({ error: restarting.message })).toEqual({ code: 'provider' });

    const missingBin = mapModelFailure({ kind: 'client_missing', binary: '/opt/claude/bin/claude' });
    expect(missingBin.retryable).toBe(false);
    expect(classifyTurnFailure({ error: missingBin.message })).toEqual({ code: 'provider' });

    const wall = mapModelFailure({ kind: 'wall_time' });
    expect(wall.retryable).toBe(false);
    expect(classifyTurnFailure({ error: wall.message })).toEqual({ code: 'timeout' });
  });

  it('normalizes raw model/CLI errors through toTurnErrorEvent', () => {
    const auth401 = toTurnErrorEvent({
      status: 401,
      code: 'authentication_failed',
      message: 'Invalid token',
    });
    expect(auth401.credentialState).toBe('auth_expired');
    expect(classifyTurnFailure({ error: auth401.message, credentialState: auth401.credentialState })).toEqual(
      {
        code: 'signin',
      },
    );

    const overload529 = toTurnErrorEvent({ status: 529, message: 'Overloaded' });
    expect(overload529.credentialState).toBe('outage');
    expect(overload529.retryable).toBe(true);
    expect(
      classifyTurnFailure({ error: overload529.message, credentialState: overload529.credentialState }),
    ).toEqual({
      code: 'provider',
    });

    const safety = toTurnErrorEvent({ status: 400, message: 'Output blocked by content policy' });
    expect(safety.retryable).toBe(false);
    expect(classifyTurnFailure({ error: safety.message })).toEqual({ code: 'refused' });

    const planWithReset = toTurnErrorEvent({
      message: 'Claude plan limit reached: weekly cap. The plan limit resets at 2026-12-01T08:00:00Z.',
    });
    expect(planWithReset.credentialState).toBe('quota_exhausted');
    expect(planWithReset.credentialUntil).toBe('2026-12-01T08:00:00.000Z');
    expect(claudePlanResetAt(planWithReset.message)).toBe('2026-12-01T08:00:00.000Z');
    expect(
      classifyTurnFailure({
        error: planWithReset.message,
        credentialState: planWithReset.credentialState,
        credentialUntil: planWithReset.credentialUntil,
      }),
    ).toEqual({ code: 'usage_limit', resetsAt: '2026-12-01T08:00:00.000Z' });
  });
});

describe('a conversation too long for the context window', () => {
  it('recognises each provider’s wording and the limit it names', () => {
    const cases: [string, number | undefined][] = [
      ['prompt is too long: 212345 tokens > 200000 maximum', 200_000],
      [
        "This model's maximum context length is 128,000 tokens. However, you requested 130,512 tokens",
        128_000,
      ],
      ['Your input exceeds the context window of this model.', undefined],
      ['context_length_exceeded', undefined],
      ['the request exceeds the available context size (n_ctx_slot = 8192)', 8192],
      ['Prompt is too long', undefined],
      [
        'input length and `max_tokens` exceed context limit: 197000 + 21333 > 200000, decrease input length or `max_tokens` and try again',
        200_000,
      ],
      ['request_too_large: Request exceeds the maximum size', undefined],
      [
        'API Error: 413 {"type":"error","error":{"type":"request_too_large","message":"Request exceeds the maximum size"}}',
        undefined,
      ],
    ];
    for (const [message, limit] of cases) {
      expect(contextOverflowOf({ message, code: 'native_error', retryable: false }), message).toEqual(
        limit === undefined ? {} : { limitTokens: limit },
      );
      expect(parseContextLimitTokens(message), message).toBe(limit);
    }
  });

  it('never takes a rate limit, an outage or a sign-in problem for an overflow', () => {
    const tooLong = 'prompt is too long';
    expect(
      contextOverflowOf({ message: tooLong, code: 'rate_limit', statusCode: 429, retryable: true }),
    ).toBeNull();
    expect(
      contextOverflowOf({ message: tooLong, code: 'server_error', statusCode: 500, retryable: true }),
    ).toBeNull();
    expect(
      contextOverflowOf({
        message: tooLong,
        code: 'native_error',
        retryable: false,
        credentialState: 'auth_expired',
      }),
    ).toBeNull();
    expect(contextOverflowOf({ message: 'Overloaded', code: 'overloaded', retryable: true })).toBeNull();
    // OpenAI's tokens-per-minute limit says "Request too large" too, but it is a rate limit.
    expect(
      contextOverflowOf({
        message: 'Request too large for gpt-4o on tokens per min (TPM): Limit 30000, Requested 41000.',
        code: 'rate_limit',
        statusCode: 429,
        retryable: true,
      }),
    ).toBeNull();
  });

  it('takes a request too large to send (HTTP 413) for an overflow, whatever its words', () => {
    expect(
      contextOverflowOf({
        message: 'The request is larger than the AI gateway takes (64 MiB).',
        code: 'request_rejected',
        statusCode: 413,
        retryable: false,
      }),
    ).toEqual({});
    expect(toTurnErrorEvent({ message: 'Payload Too Large', status: 413 }).code).toBe(
      CONTEXT_OVERFLOW_ERROR_CODE,
    );
    expect(
      toTurnErrorEvent({
        message: 'input length and `max_tokens` exceed context limit: 197000 + 21333 > 200000',
        status: 400,
      }).code,
    ).toBe(CONTEXT_OVERFLOW_ERROR_CODE);
    expect(
      mapModelErrorInfo({
        message:
          'API Error: 413 {"type":"error","error":{"type":"request_too_large","message":"Request exceeds the maximum size"}}',
        code: 'native_error',
        retryable: false,
      }).code,
    ).toBe(CONTEXT_OVERFLOW_ERROR_CODE);
  });

  it('keeps a short rate limit that outlasted the retries a rate limit, not the plan’s limit', () => {
    // OpenAI's wording for a per-minute limit says “limit reached”, but the provider named a wait of a second.
    const mapped = mapModelErrorInfo({
      message:
        'ChatGPT rate limit (429): Rate limit reached for gpt-5 in organization org-example on tokens per min. Please try again in 1.2s.',
      code: 'rate_limit',
      retryable: true,
      retryAfterMs: 1_200,
    });
    expect(mapped.retryable).toBe(true);
    expect(mapped.message).toMatch(/^Rate limit \(HTTP 429\)/);
    expect(mapped).not.toHaveProperty('credentialState', 'quota_exhausted');

    // The route already told it apart from the plan's limit, also when the provider named no wait.
    const unnamed = mapModelErrorInfo({
      message: 'ChatGPT rate limit (429): Rate limit reached for gpt-5 on tokens per min.',
      code: 'rate_limit',
      retryable: true,
    });
    expect(unnamed.retryable).toBe(true);
    expect(unnamed.message).toMatch(/^Rate limit \(HTTP 429\)/);
  });

  it('still reads Claude Code’s usage-limit 429 without a reset time as the plan’s limit', () => {
    const mapped = mapModelErrorInfo({
      message: 'API Error: 429 You have hit your usage limit.',
      code: 'rate_limit',
      retryable: true,
    });
    expect(mapped.retryable).toBe(false);
    expect(mapped.message).not.toMatch(/^Rate limit \(HTTP 429\)/);
  });

  it('tells the person in plain words that a fresh chat helps', () => {
    const mapped = mapModelErrorInfo({
      message: 'prompt is too long',
      code: 'request_rejected',
      retryable: false,
    });
    expect(mapped).toMatchObject({
      code: CONTEXT_OVERFLOW_ERROR_CODE,
      message: CONTEXT_OVERFLOW_MESSAGE,
      retryable: false,
    });
    expect(toTurnErrorEvent({ message: 'maximum context length is 8192 tokens', status: 400 })).toMatchObject(
      {
        code: CONTEXT_OVERFLOW_ERROR_CODE,
      },
    );
    expect(toTurnErrorEvent({ message: 'Too many requests', status: 429 }).code).not.toBe(
      CONTEXT_OVERFLOW_ERROR_CODE,
    );
  });

  it('ends every route with the same final refusal, whichever mapper saw the overflow', () => {
    const seen = [
      mapModelErrorInfo({ message: 'prompt is too long', code: 'native_error', retryable: false }),
      mapModelErrorInfo({ message: 'too long', code: 'context_overflow', retryable: false }),
      toTurnErrorEvent({ message: 'maximum context length is 8192 tokens', status: 400 }),
      toTurnErrorEvent({ message: 'whatever', code: 'context_overflow' }),
      mapModelFailure({ kind: 'context_overflow' }),
    ];
    for (const event of seen) {
      expect(event.code).toBe(CONTEXT_OVERFLOW_ERROR_CODE);
      expect(classifyTurnFailure({ refusalCode: event.code })).toEqual({ code: 'refused' });
    }
  });
});
