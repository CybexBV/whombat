/**
 * To do's digest names a payment's sure answer so the assistant can tell a salary the accountant books and money with
 * the business's own account from any other answer, within the contract's 40 characters, and without a period, so a
 * party's payments of other months read alike.
 */
import { FinanceDigestPaymentGroup, type FinanceSureAnswer } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { sureWords } from './digest';

describe('a payment group’s sure answer in the digest', () => {
  it('names the answer and, for a salary, a tax or an own transfer, what it is', () => {
    const cases: [FinanceSureAnswer, string][] = [
      [{ answer: 'for_accountant', tax: 'net_salary', period: '2026-06' }, 'net salary'],
      [{ answer: 'decide_later', tax: 'net_salary', period: '2026-06' }, 'decide_later'],
      [{ answer: 'for_accountant', tax: 'payroll_tax', period: '2026-06' }, 'payroll tax'],
      [{ answer: 'payroll', part: 'net_salary', period: '2026-06' }, 'payroll'],
      [{ answer: 'own_transfer' }, 'own account'],
    ];
    for (const [sure, fact] of cases) {
      const words = sureWords(sure);
      expect(words).toContain(fact);
      expect(words).toContain(sure.answer);
      expect(words).not.toContain('2026');
      expect(FinanceDigestPaymentGroup.shape.sure.safeParse(words).success).toBe(true);
    }
    expect(sureWords(undefined)).toBeNull();
  });
});
