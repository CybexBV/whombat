/**
 * Finance on the phone: when its place shows, the money at a glance per business, which business a snapped receipt
 * goes to, and how amounts, days and periods read in English and Dutch.
 */
import { todoCountsShown } from '@whombat/client/finance/review';
import type { FinanceBusinessFigures } from '@whombat/core';
import {
  FINANCE_DOCUMENT_GUESSES_MINOR,
  FINANCE_ONE_PAYMENT_ROW_MINOR,
  FINANCE_PAYMENT_RULES_MINOR,
  FINANCE_SAME_WAY_MINOR,
  SESSION_PROTOCOL,
} from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import { financeDay, financeMoney, financePeriod, financeWhole } from './financeFormat';
import {
  financeCardOn,
  financeMoneyCards,
  financePaymentRulesOn,
  financePhoneOn,
  financeShareFiles,
  financeWebPath,
  type PhoneBusiness,
  phoneToday,
  phoneTodoCountsOn,
  ruleBookedWords,
  snapChoice,
  snapDone,
} from './financePhone';

const holding: PhoneBusiness = {
  id: 'fad_h',
  name: 'Voorbeeld Holding',
  legalName: 'Voorbeeld Holding B.V.',
  baseCurrency: 'EUR',
};
const trading: PhoneBusiness = {
  id: 'fad_t',
  name: 'Example Trading',
  legalName: 'Example Trading B.V.',
  baseCurrency: 'EUR',
};
const stopped: PhoneBusiness = { ...trading, id: 'fad_s', name: 'Old Shop', endedOn: '2026-06-30' };

const figures = (
  administrationId: string,
  more: Partial<FinanceBusinessFigures> = {},
): FinanceBusinessFigures => ({
  administrationId,
  currency: 'EUR',
  bank: { amount: 818540, at: '2026-11-30', accounts: 1, unexplained: null, withoutStatements: 0 },
  result: { from: '2026-01-01', to: '2026-12-06', amount: 927000, lastYear: null },
  vat: { period: '2026-Q4', amount: 23100, due: '2027-01-31', toReview: 0 },
  receivable: { amount: 0, invoices: 0, counterparties: 0 },
  payable: { amount: 0, invoices: 0, counterparties: 0 },
  setAside: { amount: 23100, vat: 23100, vatRefund: 0, assessments: [] },
  ...more,
});

describe('Finance’s place on the phone', () => {
  it('shows for the owner with Finance on, on a box that answers every question the phone asks', () => {
    const at = (minor: number) => ({ major: SESSION_PROTOCOL.major, minor });
    expect(financePhoneOn({ protocol: at(FINANCE_SAME_WAY_MINOR), shown: true })).toBe(true);
    expect(financePhoneOn({ protocol: at(FINANCE_SAME_WAY_MINOR - 1), shown: true })).toBe(false);
    expect(financePhoneOn({ protocol: at(FINANCE_SAME_WAY_MINOR), shown: false })).toBe(false);
    expect(financePhoneOn({ protocol: null, shown: true })).toBe(false);
  });

  it('links to Finance on the web, for one business or all', () => {
    expect(financeWebPath()).toBe('/finance');
    expect(financeWebPath('fad_h')).toBe('/finance?admin=fad_h');
  });
});

describe('the money at a glance', () => {
  it('shows the bank with its day, the result, the VAT of this period and what to keep aside', () => {
    const [card] = financeMoneyCards({
      figures: [figures('fad_h')],
      businesses: [holding],
      today: '2026-12-06',
      locale: 'en',
    });
    expect(card?.tiles.map((t) => t.key)).toEqual(['bank', 'result', 'vat', 'aside']);
    expect(card?.tiles[0]).toMatchObject({ value: '€8,185', line: 'On 30 Nov' });
    expect(card?.tiles[1]).toMatchObject({ value: '+€9,270', tone: 'ok' });
    expect(card?.tiles[2]?.line).toContain('31 Jan');
    expect(card?.label).toContain('Voorbeeld Holding');
  });

  it('takes what is yours to spend from the caller, first', () => {
    const [card] = financeMoneyCards({
      figures: [figures('fad_h')],
      businesses: [holding],
      today: '2026-12-06',
      yoursToSpend: (f) => (f.bank?.amount ?? 0) - (f.setAside?.amount ?? 0),
    });
    expect(card?.tiles[0]).toMatchObject({ key: 'spend', value: '€7,954' });
  });

  it('asks for statements instead of showing the books’ balance as the bank’s', () => {
    const [card] = financeMoneyCards({
      figures: [
        figures('fad_t', {
          bank: { amount: 0, at: null, accounts: 1, unexplained: null, withoutStatements: 1 },
        }),
      ],
      businesses: [trading],
      today: '2026-12-06',
    });
    expect(card?.tiles[0]).toMatchObject({ value: '—', tone: 'warn' });
  });

  it('shows VAT to claim back, and no VAT under the small business scheme', () => {
    const [claim, kor] = financeMoneyCards({
      figures: [
        figures('fad_h', { vat: { period: '2026-Q4', amount: -12600, toReview: 0 } }),
        figures('fad_t', { vat: { period: '2026-Q4', amount: 0, toReview: 0, scheme: 'kor' } }),
      ],
      businesses: [holding, trading],
      today: '2026-12-06',
    });
    expect(claim?.tiles.find((t) => t.key === 'vat')).toMatchObject({
      value: '€126',
      line: 'To claim back so far',
    });
    expect(kor?.tiles.map((t) => t.key)).not.toContain('vat');
  });

  it('puts a business that stopped last, with its bank and result only', () => {
    const cards = financeMoneyCards({
      figures: [figures('fad_s'), figures('fad_h')],
      businesses: [stopped, holding],
      today: '2026-12-06',
    });
    expect(cards.map((c) => c.administrationId)).toEqual(['fad_h', 'fad_s']);
    expect(cards[1]?.tiles.map((t) => t.key)).toEqual(['bank', 'result']);
    expect(cards[1]?.stopped).toContain('30 Jun');
  });
});

describe('a snapped receipt’s business', () => {
  it('goes to the one business without asking, else the owner picks among those trading today', () => {
    expect(snapChoice([holding], '2026-12-06')).toEqual({ kind: 'one', business: holding });
    expect(snapChoice([holding, stopped], '2026-12-06')).toEqual({ kind: 'one', business: holding });
    expect(snapChoice([holding, trading, stopped], '2026-12-06')).toEqual({
      kind: 'pick',
      businesses: [holding, trading],
    });
    expect(snapChoice([stopped], '2026-12-06')).toEqual({ kind: 'none' });
    expect(snapChoice([], '2026-12-06')).toEqual({ kind: 'none' });
  });

  it('takes a share’s photos and PDFs, and says how many other files stay out', () => {
    const file = (type: string) => ({ type });
    const taken = financeShareFiles([
      file('image/heic'),
      file('application/pdf'),
      file('text/plain'),
      file('image/png'),
    ]);
    expect(taken.photos).toHaveLength(2);
    expect(taken.pdfs).toHaveLength(1);
    expect(taken.left).toBe(1);
  });

  it('knows today by the phone’s own calendar', () => {
    expect(phoneToday(new Date(2026, 0, 5, 23, 30))).toBe('2026-01-05');
  });

  it('says where it went', () => {
    expect(snapDone(trading, 1, 'en')).toContain('Example Trading');
    expect(snapDone(trading, 3, 'en')).toContain('3');
    expect(snapDone(null, 1, 'nl')).toContain('Finance');
  });
});

describe('Finance’s values on the phone', () => {
  it('writes amounts as the web does, in English and Dutch', () => {
    expect(financeMoney(139150, 'EUR', 'en')).toBe('€1,391.50');
    expect(financeMoney(139150, 'EUR', 'nl')).toBe('€1.391,50');
    expect(financeMoney(-2420, 'EUR', 'en')).toBe('−€24.20');
    expect(financeMoney(4000, 'GBP', 'en')).toBe('GBP\u00a040.00');
    expect(financeMoney(1500, 'JPY', 'en')).toBe('JPY\u00a01,500');
    expect(financeWhole(818540, 'EUR', 'en')).toBe('€8,185');
  });

  it('writes days and periods without a time zone', () => {
    expect(financeDay('2026-04-09', 'en')).toBe('9 Apr');
    expect(financePeriod('2026-Q4', 'en')).toBe('Q4 2026');
    expect(financePeriod('2026-Q4', 'nl')).toBe('K4 2026');
    expect(financePeriod('2026-10', 'en')).toBe('October 2026');
    expect(financePeriod('2026', 'en')).toBe('2026');
  });
});

describe('To do’s number on the phone', () => {
  const at = (minor: number) => ({ major: SESSION_PROTOCOL.major, minor });
  const list = {
    counts: { ready: 2, choice: 5, look: 1, reading: 0 },
    supplierCards: [{ chosen: null }, { chosen: { choice: 'hosting' } }],
    businessGroups: [{}],
    receiptGroups: [{}, {}],
    setup: [{}],
    beforeStart: [],
    bankLinks: [],
    yearEnd: [],
  } as never;

  it('counts each card once, switched on by the minors the web uses', () => {
    // Today's box: a waiting supplier, a group, two receipts' cards and a setup fact on top of the rows.
    expect(todoCountsShown(list, phoneTodoCountsOn(SESSION_PROTOCOL))).toMatchObject({
      ready: 2,
      choice: 10,
      look: 1,
    });
    // Before receipts' cards there are none to count, and before the one-payment-row minor a group's rows count.
    expect(phoneTodoCountsOn(at(FINANCE_DOCUMENT_GUESSES_MINOR - 1)).receiptGroups).toBe(false);
    expect(phoneTodoCountsOn(at(FINANCE_DOCUMENT_GUESSES_MINOR)).receiptGroups).toBe(true);
    expect(phoneTodoCountsOn(at(FINANCE_ONE_PAYMENT_ROW_MINOR - 1)).businessGroups).toBe(false);
    expect(todoCountsShown(list, phoneTodoCountsOn(at(FINANCE_SAME_WAY_MINOR)))).toMatchObject({ choice: 8 });
  });

  it('knows the business card from the same box', () => {
    expect(financeCardOn(at(FINANCE_DOCUMENT_GUESSES_MINOR - 1))).toBe(false);
    expect(financeCardOn(at(FINANCE_DOCUMENT_GUESSES_MINOR))).toBe(true);
    expect(financeCardOn(null)).toBe(false);
  });

  it('knows payment groups and the owner’s rules from the same box', () => {
    expect(financePaymentRulesOn(at(FINANCE_PAYMENT_RULES_MINOR - 1))).toBe(false);
    expect(financePaymentRulesOn(at(FINANCE_PAYMENT_RULES_MINOR))).toBe(true);
    expect(financePaymentRulesOn(null)).toBe(false);
  });
});

describe('what the owner’s rules booked, on the phone', () => {
  it('is a quiet line on a box that keeps rules, and nothing when they booked nothing', () => {
    const line = ruleBookedWords({ count: 3, since: '2026-11-11' }, true, 'en');
    expect(line).toContain('3');
    expect(line).toContain(financeDay('2026-11-11', 'en'));
    expect(ruleBookedWords({ count: 3, since: '2026-11-11' }, false, 'en')).toBeNull();
    expect(ruleBookedWords({ count: 0, since: '2026-11-11' }, true, 'en')).toBeNull();
    expect(ruleBookedWords(undefined, true, 'en')).toBeNull();
  });
});
