import { describe, expect, it } from 'vitest';
import {
  customerPaidAccount,
  customerPaidSplit,
  draftSameWayAnswer,
  type GroupableLine,
  invoiceAsksOn,
  paymentGroupKey,
  paymentGroups,
  paymentPartyKey,
  type RuleFacts,
  ruleAmountFits,
  ruleAnswerAllowed,
  ruleFor,
  ruleTax,
  ruleWaits,
  sameAnswer,
  waitsForInvoice,
} from './payment-rules.js';

const KPN = 'NL02ABNA0123456789';
const PRINT = 'NL69INGB0123456789';

let n = 0;
function line(over: Partial<GroupableLine> = {}): GroupableLine {
  n += 1;
  return {
    id: `fbn_${n}`,
    administrationId: 'fad_a',
    amount: -4_200,
    currency: 'EUR',
    bookingDate: '2026-11-04',
    counterpartyName: 'KPN B.V.',
    counterpartyIban: KPN,
    description: 'Abonnement',
    ...over,
  };
}

describe('paymentPartyKey', () => {
  it('is the account, else the name, else a card payment’s shop', () => {
    expect(paymentPartyKey(line())).toBe(`iban:${KPN}`);
    expect(paymentPartyKey(line({ counterpartyIban: null }))).toMatch(/^name:/);
    const card = line({
      counterpartyIban: null,
      counterpartyName: null,
      description: 'VOORBEELD PRINT UTRECHT NLD 04-11-2026 10:42 TERMINALID: Q1W2E3R4 CARD NO: 4000',
    });
    expect(paymentPartyKey(card)).toMatch(/^name:.*voorbeeld print/i);
  });

  it('has none for a provider’s payment or one that names no one', () => {
    expect(
      paymentPartyKey(line({ counterpartyName: 'Stichting Mollie Payments', counterpartyIban: null })),
    ).toBe(null);
    expect(paymentPartyKey(line({ counterpartyName: null, counterpartyIban: null, description: 'x' }))).toBe(
      null,
    );
  });
});

describe('paymentGroups', () => {
  it('groups a party’s payments by business, direction and currency, two or more, oldest first', () => {
    const a = line({ bookingDate: '2026-03-01' });
    const b = line({ bookingDate: '2026-01-01' });
    const c = line({ bookingDate: '2026-02-01' });
    const refund = line({ amount: 1_000 });
    const otherBiz = line({ administrationId: 'fad_b' });
    const lone = line({ counterpartyIban: PRINT, counterpartyName: 'Voorbeeld Print' });
    const groups = paymentGroups([a, b, c, refund, otherBiz, lone]);
    expect(groups).toHaveLength(1);
    const [g] = groups;
    expect(g?.lines.map((l) => l.id)).toEqual([b.id, c.id, a.id]);
    expect(g?.direction).toBe('out');
    expect(g?.total).toBe(-12_600);
    expect(g?.name).toBe('KPN B.V.');
    expect(g?.key).toBe(paymentGroupKey(a));
  });

  it('keeps a salary apart from other payments to the same person', () => {
    const salary = line({ description: 'Salaris oktober 2026', bookingDate: '2026-10-25' });
    expect(paymentGroupKey(salary)).not.toBe(paymentGroupKey(line()));
    expect(paymentGroupKey(salary)).toMatch(/\|salary$/);
  });

  it('puts the group with the most payments first', () => {
    const kpn = [line(), line()];
    const print = [1, 2, 3].map(() => line({ counterpartyIban: PRINT, counterpartyName: 'Voorbeeld Print' }));
    expect(paymentGroups([...kpn, ...print]).map((g) => g.lines.length)).toEqual([3, 2]);
  });
});

describe('rules', () => {
  const rule: RuleFacts & { id: string } = {
    id: 'frl_1',
    administrationId: 'fad_a',
    partyKey: `iban:${KPN}`,
    direction: 'out',
    currency: 'EUR',
    largest: 5_000,
    stopped: false,
  };

  it('fits the same business, party, direction and currency, only while active', () => {
    expect(ruleFor([rule], line())?.id).toBe('frl_1');
    expect(ruleFor([rule], line({ amount: 4_200 }))).toBe(null);
    expect(ruleFor([rule], line({ administrationId: 'fad_b' }))).toBe(null);
    expect(ruleFor([rule], line({ counterpartyIban: PRINT }))).toBe(null);
    expect(ruleFor([{ ...rule, stopped: true }], line())).toBe(null);
  });

  it('lets a payment up to twice the largest through, not more', () => {
    expect(ruleAmountFits(5_000, -10_000)).toBe(true);
    expect(ruleAmountFits(5_000, -10_001)).toBe(false);
    expect(ruleAmountFits(0, -1)).toBe(false);
  });

  it('says why a payment waits, the day first, then a document, then the amount', () => {
    const fine = {
      blocked: null,
      documentFits: false,
      amountFits: true,
      answerReads: true,
      earlier: false,
    } as const;
    expect(ruleWaits(fine)).toBe(null);
    expect(ruleWaits({ ...fine, blocked: 'closed_period', documentFits: true })).toBe('closed_period');
    expect(ruleWaits({ ...fine, documentFits: true, amountFits: false })).toBe('document');
    expect(ruleWaits({ ...fine, amountFits: false })).toBe('amount');
    expect(ruleWaits({ ...fine, answerReads: false })).toBe('answer');
    expect(ruleWaits({ ...fine, earlier: true })).toBe('earlier');
  });
});

describe('invoice waits', () => {
  it('waits two weeks, then asks', () => {
    expect(invoiceAsksOn('2026-11-04')).toBe('2026-11-18');
    expect(waitsForInvoice('2026-11-04', '2026-11-17')).toBe(true);
    expect(waitsForInvoice('2026-11-04', '2026-11-18')).toBe(false);
  });
});

describe('customerPaidSplit', () => {
  it('takes the VAT out of the total at the named rate', () => {
    expect(customerPaidSplit(12_100, '21')).toEqual({ base: 10_000, vat: 2_100 });
    expect(customerPaidSplit(10_900, '9')).toEqual({ base: 10_000, vat: 900 });
    expect(customerPaidSplit(10_000, '0')).toEqual({ base: 10_000, vat: 0 });
    const odd = customerPaidSplit(1_000, '21');
    expect(odd.base + odd.vat).toBe(1_000);
    expect(odd.base).toBe(826);
  });
});

describe('customerPaidAccount', () => {
  const acc = (code: string, defaultVatCode: string | null, over: Record<string, unknown> = {}) => ({
    code,
    type: 'revenue',
    role: null,
    defaultVatCode,
    activeFrom: null,
    activeUntil: null,
    ...over,
  });
  const chart = [acc('8000', 'nl_high'), acc('8010', 'nl_low'), acc('8020', 'nl_zero'), acc('8100', null)];

  it('takes the customer’s usual turnover account, else the one for the rate', () => {
    expect(customerPaidAccount(chart, '2026-11-04', '21', null)?.code).toBe('8000');
    expect(customerPaidAccount(chart, '2026-11-04', '9', null)?.code).toBe('8010');
    expect(customerPaidAccount(chart, '2026-11-04', '0', null)?.code).toBe('8020');
    expect(customerPaidAccount(chart, '2026-11-04', '21', '8100')?.code).toBe('8100');
  });

  it('never takes a closed account, a role’s or one that isn’t turnover', () => {
    const closed = [
      acc('8000', 'nl_high', { activeUntil: '2026-01-01' }),
      acc('4000', 'nl_high', { type: 'expense' }),
    ];
    expect(customerPaidAccount(closed, '2026-11-04', '21', '4000')).toBe(null);
  });
});

describe('draftSameWayAnswer', () => {
  const bank = { accountCode: '1100', bankLineId: 'fbn_1' };
  const cost = { accountCode: '4400', bankLineId: null };
  it('reads the answer a draft carries, as a rule takes it', () => {
    expect(draftSameWayAnswer({ kind: 'answer', answer: 'vat', vatPeriod: '2026-Q3' }, [bank])).toEqual({
      answer: 'vat',
    });
    expect(draftSameWayAnswer({ kind: 'answer', answer: 'receipt_lost' }, [bank, cost])).toEqual({
      answer: 'receipt_lost',
      accountCode: '4400',
    });
    expect(
      draftSameWayAnswer(
        { kind: 'answer', answer: 'payroll', payroll: { part: 'pension', period: '2026-03' } },
        [bank],
      ),
    ).toBe(null);
    expect(draftSameWayAnswer({ kind: 'answer', answer: 'customer_paid', vatRate: '21' }, [bank])).toBe(null);
    expect(draftSameWayAnswer({ kind: 'match' }, [bank])).toBe(null);
  });

  it('compares answers with their part and account', () => {
    expect(
      sameAnswer(
        { answer: 'receipt_lost', accountCode: '4400' },
        { answer: 'receipt_lost', accountCode: '4400' },
      ),
    ).toBe(true);
    expect(
      sameAnswer(
        { answer: 'receipt_lost', accountCode: '4400' },
        { answer: 'receipt_lost', accountCode: '4500' },
      ),
    ).toBe(false);
    expect(
      sameAnswer({ answer: 'payroll', part: 'net_salary' }, { answer: 'payroll', part: 'payroll_tax' }),
    ).toBe(false);
    expect(sameAnswer({ answer: 'for_accountant' }, { answer: 'for_accountant' })).toBe(true);
  });
});

describe('rule answers', () => {
  it('remembers every answer but putting it off, and reads a tax answer’s tax', () => {
    expect(ruleAnswerAllowed({ answer: 'decide_later' })).toBe(false);
    expect(ruleAnswerAllowed({ answer: 'for_accountant' })).toBe(true);
    expect(ruleTax({ answer: 'vat' })).toBe('vat');
    expect(ruleTax({ answer: 'payroll', part: 'payroll_tax' })).toBe('payroll_tax');
    expect(ruleTax({ answer: 'payroll', part: 'net_salary' })).toBe(null);
    expect(ruleTax({ answer: 'receipt_lost', accountCode: '4400' })).toBe(null);
  });
});
