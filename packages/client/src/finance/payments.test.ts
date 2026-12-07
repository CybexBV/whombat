/**
 * What the web and the phone read the same way of a party's waiting payments (Whombat finance.md, “Payment groups and
 * rules”): which groups show, the answer offered first and whether one press gives it, what that press sends for the
 * payments still ticked, whether the owner's rule can go with it, the menu's order, a group's party and months.
 */
import type { FinanceBankLine, FinancePaymentGroup, FinancePaymentHint } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import {
  answerKey,
  answerName,
  cardShopName,
  groupAnswerTarget,
  groupMonths,
  groupName,
  groupOneTap,
  groupSuggestion,
  invoiceAsks,
  oneTapBody,
  paymentGroupsShown,
  rememberOffered,
  suggestedFirst,
} from './payments';

const LINE: FinanceBankLine = {
  id: 'fbn_1',
  administrationId: 'fad_1',
  bankAccountId: 'fba_1',
  statementId: 'fsm_1',
  bookingDate: '2026-11-14',
  valueDate: '2026-11-14',
  amount: -7_636,
  currency: 'EUR',
  counterpartyName: 'Voorbeeld Telecom B.V.',
  counterpartyIban: 'NL02ABNA0123456789',
  description: 'Abonnement',
  endToEndId: null,
  status: 'new',
  proposalId: null,
};
const CARD =
  'VOORBEELD PRINT        UTRECHT      NLD 04-11-2026 10:42 TERMINALID: Q1W2E3R4 CARD NO: 4000 12** **** 0001 TRANSACTION NO.: I1';
const COST = { answer: 'no_receipt_kind' as const, accountCode: '4400' };

const hint = (over: Partial<FinancePaymentHint> = {}): FinancePaymentHint => ({
  bankLineId: LINE.id,
  last: null,
  rule: null,
  invoice: null,
  ...over,
});

const group = (over: Partial<FinancePaymentGroup> = {}): FinancePaymentGroup => ({
  key: 'fad_1|out|EUR|iban:NL02ABNA0123456789',
  administrationId: 'fad_1',
  name: 'Voorbeeld Telecom B.V.',
  direction: 'out',
  currency: 'EUR',
  waiting: 3,
  total: -22_908,
  from: '2026-01-14',
  to: '2026-11-14',
  line: LINE,
  lines: [
    { id: 'fbn_a', bookingDate: '2026-01-14', amount: -7_636, description: 'Abonnement' },
    { id: 'fbn_b', bookingDate: '2026-06-14', amount: -7_636, description: 'Abonnement' },
    { id: 'fbn_1', bookingDate: '2026-11-14', amount: -7_636, description: 'Abonnement' },
  ],
  hint: hint({ last: { answer: COST, accountName: 'Phone and internet', on: '2026-10-14' } }),
  ...over,
});

describe('which groups show', () => {
  it('only beside everything or one business, on a box that sends them', () => {
    const first = [{}, { paymentGroups: [group()] }];
    expect(paymentGroupsShown(first, {}, true)).toHaveLength(1);
    expect(paymentGroupsShown(first, {}, false)).toEqual([]);
    expect(paymentGroupsShown(first, { reason: 'choose_administration' }, true)).toEqual([]);
    expect(paymentGroupsShown(first, { only: 'bank' }, true)).toEqual([]);
    expect(paymentGroupsShown(first, { needs: 'vat' }, true)).toEqual([]);
  });
});

describe('an answer by its name', () => {
  it('names a cost by its category and the rest by their own key', () => {
    const word = (key: string) => `w:${key}`;
    expect(answerName(COST, 'Phone and internet', word)).toBe('Phone and internet');
    expect(answerName(COST, null, word)).toBe('w:no_receipt_kind');
    expect(answerName({ answer: 'own_transfer' }, 'ignored', word)).toBe('w:own_transfer');
    expect(answerKey({ answer: 'payroll', part: 'net_salary' })).toBe('payroll.net_salary');
  });
});

describe('a party', () => {
  it('is a card payment’s shop and place, else the name the box gave', () => {
    expect(cardShopName({ counterpartyName: null, description: CARD })).toBe('Voorbeeld Print, Utrecht');
    expect(cardShopName({ counterpartyName: 'Voorbeeld Print B.V.', description: CARD })).toBeNull();
    const card = group({
      name: 'VOORBEELD PRINT UTRECHT',
      line: { ...LINE, counterpartyName: null, description: CARD },
    });
    expect(groupName(card)).toBe('Voorbeeld Print, Utrecht');
    expect(groupName(group())).toBe('Voorbeeld Telecom B.V.');
    expect(groupName(group({ name: null }))).toBeNull();
  });

  it('spans its months, across a year too', () => {
    const w = { monthShort: (m: string) => `m${m.slice(5, 7)}` };
    expect(groupMonths('2026-01-14', '2026-11-14', w)).toBe('m01–m11');
    expect(groupMonths('2026-11-02', '2026-11-30', w)).toBe('m11');
    expect(groupMonths('2025-11-02', '2026-02-01', w)).toBe('m11 2025–m02 2026');
  });

  it('waits two weeks for its invoice, then asks', () => {
    const invoice = { name: 'Voorbeeld Hosting B.V.', asksOn: '2026-12-01' };
    expect(invoiceAsks(invoice, '2026-11-30')).toBe(false);
    expect(invoiceAsks(invoice, '2026-12-01')).toBe(true);
  });
});

describe('the answer offered first', () => {
  it('is the rule’s before the last answer', () => {
    const last = { answer: COST, accountName: 'Phone', on: '2026-10-14' };
    const rule = {
      id: 'frl_1',
      answer: { answer: 'for_accountant' as const },
      accountName: null,
      waits: 'amount' as const,
    };
    expect(groupSuggestion(hint({ last, rule }))).toMatchObject({
      answer: { answer: 'for_accountant' },
      from: 'rule',
    });
    expect(groupSuggestion(hint({ last }))).toMatchObject({
      answer: COST,
      accountName: 'Phone',
      from: 'last',
    });
    expect(groupSuggestion(hint())).toBeNull();
  });

  it('goes in one press only when it needs nothing more', () => {
    expect(oneTapBody({ answer: 'receipt_lost', accountCode: '4400' })).toEqual({
      answer: 'receipt_lost',
      accountCode: '4400',
      expectedDraft: null,
    });
    expect(oneTapBody({ answer: 'for_accountant' })).toEqual({
      answer: 'for_accountant',
      expectedDraft: null,
    });
    expect(oneTapBody({ answer: 'vat' })).toBeNull();
    expect(oneTapBody({ answer: 'current_account' })).toBeNull();
  });

  it('comes first in the menu, the rest in the box’s order', () => {
    const choices = [{ answer: 'vat' }, { answer: 'for_accountant' }, { answer: 'no_receipt_kind' }];
    expect(suggestedFirst(choices, { answer: 'no_receipt_kind' }).map((c) => c.answer)).toEqual([
      'no_receipt_kind',
      'vat',
      'for_accountant',
    ]);
    expect(suggestedFirst(choices, null)).toEqual(choices);
  });
});

describe('a group’s answer', () => {
  it('goes to the newest payment still ticked, with the others ticked', () => {
    expect(groupAnswerTarget(group())).toMatchObject({
      line: { id: 'fbn_1' },
      bankLineIds: ['fbn_a', 'fbn_b', 'fbn_1'],
    });
    const left = groupAnswerTarget(group(), new Set(['fbn_1']));
    expect(left?.line).toMatchObject({ id: 'fbn_b', bookingDate: '2026-06-14' });
    expect(left?.bankLineIds).toEqual(['fbn_a', 'fbn_b']);
    expect(groupAnswerTarget(group(), new Set(['fbn_a', 'fbn_b', 'fbn_1']))).toBeNull();
  });

  it('sends the party’s answer for every payment in one press, and the rule only when ticked', () => {
    const tap = groupOneTap(group());
    expect(tap?.bankLineId).toBe('fbn_1');
    expect(tap?.body).toEqual({
      body: { answer: 'no_receipt_kind', accountCode: '4400', expectedDraft: null },
      bankLineIds: ['fbn_a', 'fbn_b', 'fbn_1'],
    });
    expect(tap?.remember).toBe(true);
    expect(groupOneTap(group(), new Set(), true)?.body.remember).toBe(true);
    expect(groupOneTap(group(), new Set(['fbn_1']))?.bankLineId).toBe('fbn_b');
  });

  it('has no one press without an answer that needs nothing more, or with nothing ticked', () => {
    expect(groupOneTap(group({ hint: hint() }))).toBeNull();
    const vat = hint({ last: { answer: { answer: 'vat' }, accountName: null, on: '2026-10-14' } });
    expect(groupOneTap(group({ hint: vat }))).toBeNull();
    expect(groupOneTap(group(), new Set(['fbn_a', 'fbn_b', 'fbn_1']))).toBeNull();
  });

  it('never keeps Decide later as a rule', () => {
    const later = hint({ last: { answer: { answer: 'decide_later' }, accountName: null, on: '2026-10-14' } });
    const tap = groupOneTap(group({ hint: later }), new Set(), true);
    expect(tap?.remember).toBe(false);
    expect(tap?.body.remember).toBeUndefined();
    expect(rememberOffered({ answer: 'decide_later' })).toBe(false);
    expect(rememberOffered({ answer: 'for_accountant' })).toBe(true);
  });
});
