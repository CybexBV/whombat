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
