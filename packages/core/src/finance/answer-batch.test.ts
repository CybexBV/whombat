import { describe, expect, it } from 'vitest';
import { answerSubjectKey, repeatedSubjects } from './answer-batch.js';

describe('many answers at once', () => {
  it('tells each item apart by what it is about', () => {
    expect(answerSubjectKey({ kind: 'payment', bankLineId: 'fbl_1' })).not.toBe(
      answerSubjectKey({ kind: 'receipt', dossierId: 'fbl_1' }),
    );
    // A supplier is one card per business.
    expect(
      answerSubjectKey({ kind: 'supplier', administrationId: 'fad_a', counterpartyId: 'fcp_1' }),
    ).not.toBe(answerSubjectKey({ kind: 'supplier', administrationId: 'fad_b', counterpartyId: 'fcp_1' }));
  });

  it('names every answer to an item answered earlier in the same call', () => {
    expect(
      repeatedSubjects([
        { kind: 'payment', bankLineId: 'fbl_1' },
        { kind: 'payment', bankLineId: 'fbl_2' },
        { kind: 'payment', bankLineId: 'fbl_1' },
        { kind: 'setup_later', administrationId: 'fad_a', key: 'opening_balance' },
        { kind: 'setup_later', administrationId: 'fad_a', key: 'opening_balance' },
        { kind: 'setup_later', administrationId: 'fad_b', key: 'opening_balance' },
      ]),
    ).toEqual([2, 4]);
    expect(repeatedSubjects([])).toEqual([]);
  });
});
