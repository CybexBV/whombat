import { describe, expect, it } from 'vitest';
import {
  announcesActionWithoutDoingIt,
  boostedOutputLimit,
  isSilentReply,
  joinAnswerTexts,
  SILENT_REPLY,
} from './answers.js';
import { nextRetryDelayMs, resolveRetryPolicy, retryKindOf } from './retry.js';

describe('half-done answers', () => {
  it('spots a short reply that ends on an action it says it takes right now', () => {
    for (const text of [
      "Good. I'll now run the linter",
      'Let me now check the logs.',
      'Next, I run the tests.',
      'Step one complete. Next: I run the tests',
      'I found the config. Now I’ll update the port.',
      'The tests pass. I will now push the branch.',
      'Ik ga nu de logs bekijken.',
      'Prima. Nu ga ik de tests draaien.',
      'Klaar met stap één. Vervolgens ga ik de logs bekijken.',
    ]) {
      expect(announcesActionWithoutDoingIt(text), text).toBe(true);
    }
  });

  it('leaves real answers, later plans, questions and offers alone', () => {
    for (const text of [
      'Your backup finished fine. I’ll check again tomorrow.',
      'All set. I’ll look at the logs again later tonight.',
      "I'll send it tomorrow morning.",
      'Klaar. Ik ga morgen de logs nog een keer bekijken.',
      'Ik ga dat morgen regelen.',
      'The server is up and the backup ran at 03:00.',
      'Let me check the logs.',
      'Shall I restart it?',
      'I’ll now update it if you want.',
      'Let me know if you need anything else.',
      'Done: the port is 8080 now.',
      'I feel ill now.',
      'I will now explain the tradeoffs. First, caching: the prefix stays stable. Second, roles alternate.',
      `${'The report lists every change in detail. '.repeat(12)}Let me now check the logs.`,
      '',
    ]) {
      expect(announcesActionWithoutDoingIt(text), text).toBe(false);
    }
  });

  it('reads Dutch “als” as “if” only when it says what the plan waits on', () => {
    expect(announcesActionWithoutDoingIt('Ik ga nu de logs bekijken, net als gisteren.')).toBe(true);
    expect(announcesActionWithoutDoingIt('Nu ga ik de back-up draaien, als altijd.')).toBe(true);
    for (const text of [
      'Ik ga nu de logs bekijken als je wilt.',
      'Ik ga nu de server herstarten als dat mag.',
      'Nu ga ik de tests draaien als er tijd is.',
      'Ik ga nu de mail sturen als u akkoord bent.',
    ]) {
      expect(announcesActionWithoutDoingIt(text), text).toBe(false);
    }
  });

  it('knows an answer that is only the silent marker, with or without end lines', () => {
    expect(SILENT_REPLY).toBe('NO_REPLY');
    expect(isSilentReply('NO_REPLY')).toBe(true);
    expect(isSilentReply(' NO_REPLY\n\nREPLIES: Yes | No')).toBe(true);
    expect(isSilentReply('Done. NO_REPLY')).toBe(false);
    expect(isSilentReply('')).toBe(false);
  });

  it('joins every text of an answer with blank lines, skipping empty ones', () => {
    expect(joinAnswerTexts(['First part.', '  ', 'Second part. '])).toBe('First part.\n\nSecond part.');
    expect(joinAnswerTexts([])).toBe('');
  });

  it('doubles a cut-off output limit up to 32k or twice the limit', () => {
    expect(boostedOutputLimit(4096, 1)).toBe(8192);
    expect(boostedOutputLimit(4096, 3)).toBe(32_768);
    expect(boostedOutputLimit(4096, 4)).toBe(32_768);
    expect(boostedOutputLimit(16_384, 1)).toBe(32_768);
    expect(boostedOutputLimit(64_000, 1)).toBe(128_000);
    expect(boostedOutputLimit(64_000, 2)).toBe(128_000);
  });
});

describe('model call retries', () => {
  const policy = resolveRetryPolicy();
  const now = Date.parse('2026-12-01T10:00:00Z');

  it('retries passing failures and never credential, usage or overflow problems', () => {
    expect(retryKindOf({ message: 'Overloaded', code: 'overloaded', retryable: true }, now, policy)).toBe(
      'outage',
    );
    expect(retryKindOf({ message: 'timed out', code: 'timeout', retryable: true }, now, policy)).toBe(
      'outage',
    );
    expect(
      retryKindOf({ message: 'stream ended', code: 'upstream_incomplete', retryable: true }, now, policy),
    ).toBe('outage');
    expect(
      retryKindOf({ message: '429', code: 'rate_limit', retryable: true, retryAfterMs: 5000 }, now, policy),
    ).toBe('quick');
    // A limit that lifts in an hour is reported, not waited out.
    expect(
      retryKindOf(
        { message: '429', code: 'rate_limit', retryable: true, credentialUntil: '2026-12-01T11:00:00Z' },
        now,
        policy,
      ),
    ).toBe('none');
    expect(
      retryKindOf({ message: 'expired', code: 'authentication_failed', retryable: true }, now, policy),
    ).toBe('none');
    expect(
      retryKindOf(
        { message: 'limit', code: 'rate_limit', retryable: true, credentialState: 'quota_exhausted' },
        now,
        policy,
      ),
    ).toBe('none');
    expect(
      retryKindOf(
        { message: 'prompt is too long', code: 'native_error', retryable: true, statusCode: 400 },
        now,
        policy,
      ),
    ).toBe('none');
  });

  it('backs off twice, then waits out an outage in rounds of 15, 30 and 60 seconds', () => {
    const error = { message: 'Overloaded', code: 'overloaded' as const, retryable: true };
    const delays: number[] = [];
    const progress = { quick: 0, outageRounds: 0 };
    for (;;) {
      const next = nextRetryDelayMs(error, progress, policy, now);
      if (!next) break;
      delays.push(next.ms);
      if (next.kind === 'quick') progress.quick += 1;
      else progress.outageRounds += 1;
    }
    expect(delays).toEqual([2000, 4000, 15_000, 30_000, 60_000, 60_000, 60_000]);
  });

  it('keeps an explicit retry budget to quick retries only', () => {
    const tight = resolveRetryPolicy({ maxRetries: 1 });
    const error = { message: 'Overloaded', code: 'overloaded' as const, retryable: true };
    expect(nextRetryDelayMs(error, { quick: 0, outageRounds: 0 }, tight, now)).not.toBeNull();
    expect(nextRetryDelayMs(error, { quick: 1, outageRounds: 0 }, tight, now)).toBeNull();
  });
});
