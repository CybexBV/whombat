/**
 * The words of payment groups and the owner's rules (Whombat finance.md, “Payment groups and rules”): which hint a
 * waiting payment shows, a card payment's shop and moment, and a group's title. The choices the phone shares (one press,
 * the menu's order, the months, what a group's answer sends) are tested in `@whombat/client/finance/payments`. Catalog
 * keys and values, not sentences.
 */
import type { FinanceBankLine, FinancePaymentGroup, FinancePaymentHint } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import {
  answerName,
  cardMomentWords,
  cardShopWords,
  groupTitle,
  type PaymentWords,
  paymentHintWords,
  paymentRowWords,
  sureBookedWords,
} from './paymentRulesModel';

const w: PaymentWords = {
  t: (key, values) => (values ? `${key} ${JSON.stringify(values)}` : key),
  tp: (key, count, values) => `${key}#${count} ${JSON.stringify(values ?? {})}`,
  dayShort: (d) => `day:${d}`,
  monthShort: (m) => `m${m.slice(5, 7)}`,
  money: (c) => `€${c}`,
};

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
  hint: hint(),
  ...over,
});

describe('a waiting payment’s hints', () => {
  it('names a cost answer by its category, and the rule before the last answer', () => {
    const cost = { answer: 'no_receipt_kind' as const, accountCode: '4400' };
    expect(answerName(cost, 'Telephone and internet', w.t)).toBe('Telephone and internet');
    expect(answerName({ answer: 'payroll', part: 'net_salary' }, null, w.t)).toBe(
      'fin.ans.payroll.net_salary',
    );
    const both = hint({
      last: { answer: cost, accountName: 'Phone', on: '2026-10-14' },
      rule: { id: 'frl_1', answer: cost, accountName: 'Phone', waits: 'amount' },
    });
    expect(paymentHintWords(both, '2026-12-06', w)).toEqual(['fin.pr.ruleWaits.amount {"answer":"Phone"}']);
    expect(paymentHintWords(hint({ last: both.last }), '2026-12-06', w)[0]).toMatch(/^fin\.pr\.last /);
  });

  it('names money between the owner and the business by the business, as the phone does', () => {
    const current = { answer: 'current_account' as const };
    expect(answerName(current, null, w.t, undefined, 'Voorbeeld Holding')).toContain('Voorbeeld Holding');
    // A screen that doesn't know which business says “my business”.
    expect(answerName(current, null, w.t)).toContain('fin.ans.myBusiness');
    const last = hint({ last: { answer: current, accountName: null, on: '2026-10-14' } });
    expect(paymentHintWords(last, '2026-12-06', w, 'Voorbeeld Holding')[0]).toContain('Voorbeeld Holding');
  });

  it('names a category as every owner screen does: its plain name, or as the numbers switch says', () => {
    // The standard chart's own Dutch name gets the category's plain name, as To do's other rows say it.
    const phone = { answer: 'no_receipt_kind' as const, accountCode: '4210' };
    expect(answerName(phone, 'Telefoon en internet', w.t)).toBe('fin.cat.4210');
    const seen: { code: string; name: string }[] = [];
    const label = (a: { code: string; name: string }) => {
      seen.push(a);
      return `${a.code} ${a.name}`;
    };
    expect(answerName(phone, 'Telefoon en internet', w.t, label)).toBe('4210 Telefoon en internet');
    expect(seen).toEqual([{ code: '4210', name: 'Telefoon en internet' }]);
    const words = { ...w, accountName: label };
    const rule = hint({
      rule: { id: 'frl_1', answer: phone, accountName: 'Telefoon en internet', waits: 'amount' },
    });
    expect(paymentHintWords(rule, '2026-12-06', words)[0]).toContain('4210 Telefoon en internet');
  });

  it('says “probably” while the invoice may come, and asks from its day on', () => {
    const invoice = { name: 'Voorbeeld Hosting B.V.', asksOn: '2026-12-01' };
    expect(paymentHintWords(hint({ invoice }), '2026-11-30', w)[0]).toMatch(/^fin\.pr\.probablyInvoice /);
    expect(paymentHintWords(hint({ invoice }), '2026-12-01', w)[0]).toMatch(/^fin\.pr\.noInvoiceYet /);
  });

  it('shows the card’s shop, place and moment, only on a box that sends hints', () => {
    expect(cardShopWords(CARD, w)).toBe(
      'fin.pr.card {"shop":"Voorbeeld Print, Utrecht","day":"day:2026-11-04","time":"10:42"}',
    );
    expect(cardMomentWords(CARD, '2026-11-04', w)).toBe('fin.pr.cardMoment {"when":"10:42"}');
    expect(cardMomentWords(CARD, '2026-11-05', w)).toBe('fin.pr.cardMoment {"when":"day:2026-11-04 10:42"}');
    expect(cardMomentWords('Abonnement', '2026-11-04', w)).toBeNull();
    expect(paymentRowWords({ description: CARD }, undefined, '2026-12-06', w)).toEqual([]);
    expect(paymentRowWords({ description: CARD }, hint(), '2026-12-06', w)).toHaveLength(1);
  });
});

describe('a group', () => {
  it('is titled by its party, a card payment by its shop, and sums what moved', () => {
    expect(groupTitle(group(), w)).toContain('fin.pr.group#3');
    expect(groupTitle(group(), w)).toContain('"total":"€22908"');
    expect(groupTitle(group(), w)).toContain('"months":"m01–m11"');
    const card = group({
      name: 'VOORBEELD PRINT UTRECHT',
      line: { ...LINE, counterpartyName: null, description: CARD },
    });
    expect(groupTitle(card, w)).toContain('"name":"Voorbeeld Print, Utrecht"');
    expect(groupTitle(group({ name: null, line: { ...LINE, counterpartyName: null } }), w)).toContain(
      'fin.pr.groupNoName#3',
    );
  });
});

describe('what Whombat booked a tax payment as', () => {
  const words = { t: w.t, period: (key: string) => `p:${key}` };

  it('names the tax and its period, refund or for the accountant', () => {
    expect(sureBookedWords({ answer: 'vat', vatPeriod: '2026-Q3', refund: true }, words)).toBe(
      w.t('fin.pr.sure.vatRefund', { period: 'p:2026-Q3' }),
    );
    expect(sureBookedWords({ answer: 'vat', vatPeriod: '2026-Q3', refund: false }, words)).toBe(
      w.t('fin.pr.sure.vat', { period: 'p:2026-Q3' }),
    );
    expect(
      sureBookedWords({ answer: 'vpb', fiscalYear: { from: '2025-01-01', to: '2025-12-31' } }, words),
    ).toBe(w.t('fin.pr.sure.vpb', { period: '2025' }));
    expect(sureBookedWords({ answer: 'payroll', part: 'payroll_tax', period: '2026-06' }, words)).toBe(
      w.t('fin.pr.sure.payrollTax', { period: 'p:2026-06' }),
    );
    expect(sureBookedWords({ answer: 'for_accountant', tax: 'payroll_tax', period: '2026-06' }, words)).toBe(
      w.t('fin.pr.sure.payrollTaxAccountant', { period: 'p:2026-06' }),
    );
    expect(sureBookedWords({ answer: 'for_accountant', tax: 'dividend_tax', period: '2026-05' }, words)).toBe(
      w.t('fin.pr.sure.dividendAccountant', { period: 'p:2026-05' }),
    );
  });

  it('names a salary for the accountant by its month, and an own transfer as one', () => {
    expect(sureBookedWords({ answer: 'for_accountant', tax: 'net_salary', period: '2026-06' }, words)).toBe(
      w.t('fin.pr.sure.netSalaryAccountant', { period: 'p:2026-06' }),
    );
    expect(sureBookedWords({ answer: 'own_transfer' }, words)).toBe(w.t('fin.pr.sure.ownTransfer'));
  });

  it('names four weeks as a period of its year', () => {
    expect(sureBookedWords({ answer: 'for_accountant', tax: 'payroll_tax', period: '2026-P03' }, words)).toBe(
      w.t('fin.pr.sure.payrollTaxAccountant', { period: w.t('fin.sure.fourWeeks', { n: 3, year: '2026' }) }),
    );
  });
});
