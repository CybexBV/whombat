import { describe, expect, it } from 'vitest';
import {
  customerPaidSplit,
  type GroupableLine,
  invoiceAsksOn,
  paymentGroupKey,
  paymentGroups,
  paymentPartyKey,
  type RuleFacts,
  ruleAmountFits,
  ruleFor,
  ruleWaits,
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
    expect(paymentPartyKey(line({ counterpartyName: 'Stichting Mollie Payments', counterpartyIban: null }))).toBe(
      null,
    );
    expect(paymentPartyKey(line({ counterpartyName: null, counterpartyIban: null, description: 'x' }))).toBe(null);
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
    const fine = { blocked: null, documentFits: false, amountFits: true, answerReads: true } as const;
    expect(ruleWaits(fine)).toBe(null);
    expect(ruleWaits({ ...fine, blocked: 'closed_period', documentFits: true })).toBe('closed_period');
    expect(ruleWaits({ ...fine, documentFits: true, amountFits: false })).toBe('document');
    expect(ruleWaits({ ...fine, amountFits: false })).toBe('amount');
    expect(ruleWaits({ ...fine, answerReads: false })).toBe('answer');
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
