/**
 * To do's digest names a payment's sure answer so the assistant can tell a salary the accountant books and money with
 * the business's own account from any other answer, within the contract's 40 characters, and without a period, so a
 * party's payments of other months read alike. Each payment group names the card that asks it: To do's own group, or a
 * payment on its own by its row; payments To do asks one by one have none.
 */
import {
  FinanceDigestPaymentGroup,
  type FinancePaymentGroup,
  type FinanceSureAnswer,
  type FinanceTodoItem,
  newId,
} from '@whombat/core';
import { paymentGroupEntryKey } from '@whombat/core/finance';
import { describe, expect, it } from 'vitest';
import { fromPaymentGroup, paymentGroups, sureWords } from './digest';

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

const BIZ = newId('financeAdministration');

/** A payment waiting on its own in To do's choices. */
function waiting(id: string, party: string, amount: number): FinanceTodoItem {
  return {
    key: `b:${id}`,
    group: 'choice',
    kind: 'bank_line',
    administrationId: BIZ,
    dossier: null,
    bankLine: {
      id,
      administrationId: BIZ,
      bookingDate: '2026-03-02',
      amount,
      currency: 'EUR',
      counterpartyName: party,
      counterpartyIban: null,
      description: `${party} subscription`,
    },
  } as unknown as FinanceTodoItem;
}

describe('the card a payment group names', () => {
  it('names a payment on its own by its row, and none for payments To do asks one by one', () => {
    const [a, b, c] = [newId('financeBankLine'), newId('financeBankLine'), newId('financeBankLine')];
    const groups = paymentGroups([
      waiting(a, 'Voorbeeld Telecom B.V.', -6000),
      waiting(b, 'Voorbeeld Telecom B.V.', -6500),
      waiting(c, 'Voorbeeld Kantoor B.V.', -2500),
    ]);
    const card = (party: string) => groups.find((g) => g.party === party)?.card;
    expect(card('Voorbeeld Telecom B.V.')).toBeNull();
    expect(card('Voorbeeld Kantoor B.V.')).toBe(`b:${c}`);
    for (const g of groups) expect(FinanceDigestPaymentGroup.safeParse(g).success).toBe(true);
  });

  it('names To do’s own group by its key', () => {
    const group = {
      key: 'fad_biz|out|EUR|name:voorbeeld energie',
      administrationId: 'fad_biz',
      name: 'Voorbeeld Energie B.V.',
      direction: 'out',
      currency: 'EUR',
      waiting: 2,
      total: -9000,
      from: '2026-03-01',
      to: '2026-04-01',
      line: { description: 'Voorbeeld Energie B.V. termijn' },
      lines: [
        { id: 'fbl_4', bookingDate: '2026-03-01', amount: -4500, description: 'termijn maart' },
        { id: 'fbl_5', bookingDate: '2026-04-01', amount: -4500, description: 'termijn april' },
      ],
    } as unknown as FinancePaymentGroup;
    const digested = fromPaymentGroup(group);
    expect(digested.card).toBe(paymentGroupEntryKey(group));
    expect(digested.bankLineIds).toEqual(['fbl_4', 'fbl_5']);
  });
});
