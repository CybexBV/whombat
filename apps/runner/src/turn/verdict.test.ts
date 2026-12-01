import { describe, expect, it } from 'vitest';
import { TurnVerdict } from './verdict';

describe('TurnVerdict.providerFailed', () => {
  it('keeps the sentence of a final engine refusal: a possible write, or a chat too long to take in', () => {
    for (const code of ['provider.uncertain_write', 'provider.context_overflow']) {
      const verdict = new TurnVerdict();
      verdict.providerFailed({ type: 'error', message: 'Start a fresh chat.', code, retryable: false });
      expect(verdict.refusal).toBe('Start a fresh chat.');
      expect(verdict.refusalCode).toBe(code);
    }
  });

  it('leaves other failures, and refusals the engine may try again, as plain failures', () => {
    const other = new TurnVerdict();
    other.providerFailed({ type: 'error', message: 'Overloaded.', code: 'overloaded', retryable: true });
    expect(other.refusal).toBeNull();
    expect(other.failure).toBe('Overloaded.');

    const retryable = new TurnVerdict();
    retryable.providerFailed({
      type: 'error',
      message: 'Too long.',
      code: 'provider.context_overflow',
      retryable: true,
    });
    expect(retryable.refusal).toBeNull();
  });
});

describe('TurnVerdict.settle', () => {
  const settled = async (ev: Parameters<TurnVerdict['providerFailed']>[0]) => {
    const verdict = new TurnVerdict();
    verdict.providerFailed(ev);
    await verdict.settle(null, { viaGateway: false, provider: 'codex' });
    return verdict;
  };

  it.each([
    'Rate limit reached for gpt-6 in organization org-example on tokens per min (TPM): Limit 30000, Used 29800, Requested 900. Please try again in 1.4s.',
    'exceeded retry limit, last status: 429 Too Many Requests',
    'API Error: 429 {"type":"error","error":{"type":"rate_limit_error","message":"Number of request tokens has exceeded your per-minute rate limit"}}',
  ])('leaves a short rate limit a failure that may be tried again: %s', async (message) => {
    const verdict = await settled({ type: 'error', message, retryable: true });
    expect(verdict.managedOutcome).toBeNull();
    expect(verdict.refusal).toBeNull();
    expect(verdict.failureOf(message, null).code).toBe('provider');
  });

  it('ends the turn on a used-up plan, by its words or by the provider’s own signal', async () => {
    const byWords = await settled({
      type: 'error',
      message: 'You’ve hit your usage limit. Upgrade to Pro or try again in 3 hours.',
      retryable: false,
    });
    expect(byWords.managedOutcome).toBe('quota_exhausted');
    const bySignal = await settled({
      type: 'error',
      message: 'Rate limited',
      retryable: false,
      credentialState: 'quota_exhausted',
    });
    expect(bySignal.managedOutcome).toBe('quota_exhausted');
    expect(bySignal.refusal).toMatch(/usage limit/);
  });
});
