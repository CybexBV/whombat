/**
 * Finance on the phone: when its place shows, the money at a glance per business, which business a snapped receipt
 * goes to, and how amounts, days and periods read in English and Dutch.
 */
import { todoCountsShown } from '@whombat/client/finance/review';
import type { FinanceBusinessFigures } from '@whombat/core';
import {
  FINANCE_DOCUMENT_GUESSES_MINOR,
  FINANCE_INVOICE_GROUPS_MINOR,
  FINANCE_ONE_PAYMENT_ROW_MINOR,
  FINANCE_PAYMENT_RULES_MINOR,
  FINANCE_SAME_WAY_MINOR,
  SESSION_PROTOCOL,
} from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import { mobileTranslator } from '../i18n/translate';
import { financeDay, financeMoney, financePeriod, financeWhole } from './financeFormat';
import {
  financeCardOn,
  financeInvoiceGroupsOn,
  financeMoneyCards,
  financePaymentRulesOn,
  financePhoneOn,
  financeShareFiles,
  financeWebPath,
  type MoneyTile,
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
  const { t, tp } = mobileTranslator('en');
  const texts = (tile: MoneyTile | null | undefined) => tile?.lines.map((l) => l.text) ?? [];
  const warned = (tile: MoneyTile | null | undefined) =>
    tile?.lines.filter((l) => l.warn).map((l) => l.text) ?? [];

  it('shows the bank with its day, the result, the VAT of this period and what to keep aside', () => {
    const [card] = financeMoneyCards({
      figures: [figures('fad_h')],
      businesses: [holding],
      today: '2026-12-06',
      locale: 'en',
    });
    expect(card?.tiles.map((t) => t.key)).toEqual(['bank', 'result', 'vat', 'aside']);
    expect(card?.tiles[0]).toMatchObject({ value: '€8,185' });
    expect(texts(card?.tiles[0])).toEqual(['On 30 Nov']);
    expect(card?.tiles[1]).toMatchObject({ value: '+€9,270', tone: 'ok' });
    expect(texts(card?.tiles[2]).join(' ')).toContain('31 Jan');
    expect(card?.label).toContain('Voorbeeld Holding');
  });

  it('works out what is yours to spend as the Overview does, above the other figures', () => {
    const [card] = financeMoneyCards({
      figures: [figures('fad_h')],
      businesses: [holding],
      today: '2026-12-06',
    });
    expect(card?.spend).toMatchObject({ key: 'spend', value: '€7,954', tone: 'ink' });
    expect(warned(card?.spend)).toEqual([]);
    expect(card?.tiles.map((t) => t.key)).not.toContain('spend');
  });

  it('says right with what is yours to spend how old the bank balance is and what it leaves out', () => {
    const [card] = financeMoneyCards({
      figures: [
        figures('fad_h', {
          bank: {
            amount: 868540,
            at: '2026-11-10',
            accounts: 2,
            unexplained: null,
            withoutStatements: 1,
            fromBooks: 50000,
          },
        }),
      ],
      businesses: [holding],
      today: '2026-12-06',
    });
    // The books' €500 of the account without statements isn't counted: the statements' balance less the VAT.
    expect(card?.spend?.value).toBe('€7,954');
    expect(warned(card?.spend)).toEqual([
      t('finance.money.stale', { day: '10 Nov' }),
      tp('finance.money.notCounted', 1),
    ]);
    // The bank names the books' part of its figure.
    expect(card?.tiles[0]?.value).toBe('€8,685');
    expect(texts(card?.tiles[0])).toContain(t('finance.money.fromBooksPart', { amount: '€500' }));
  });

  it('rounds what is yours to spend down to the euro, as the web does, never up', () => {
    const [card] = financeMoneyCards({
      figures: [
        figures('fad_h', {
          bank: { amount: 818580, at: '2026-11-10', accounts: 1, unexplained: null, withoutStatements: 0 },
        }),
      ],
      businesses: [holding],
      today: '2026-12-06',
      locale: 'en',
    });
    // €8,185.80 in the bank less €231 VAT is €7,954.80: the phone says €7,954, not €7,955.
    expect(card?.spend?.value).toBe('€7,954');
  });

  it('says why the bank’s day would be a warning: an amount nothing explains, in the web’s words', () => {
    const [card] = financeMoneyCards({
      figures: [
        figures('fad_h', {
          bank: { amount: 818540, at: '2026-11-30', accounts: 1, unexplained: -4500, withoutStatements: 0 },
        }),
      ],
      businesses: [holding],
      today: '2026-12-06',
      locale: 'en',
    });
    const bank = card?.tiles.find((t) => t.key === 'bank');
    expect(texts(bank)).toEqual(['On 30 Nov', t('finance.money.unexplained', { amount: '€45.00' })]);
    // The day itself stays grey; only the reason is in the warning colour.
    expect(warned(bank)).toEqual([t('finance.money.unexplained', { amount: '€45.00' })]);
  });

  it('shows less than nothing to spend in the warning colour', () => {
    const [card] = financeMoneyCards({
      figures: [
        figures('fad_h', {
          bank: { amount: 10000, at: '2026-12-05', accounts: 1, unexplained: null, withoutStatements: 0 },
        }),
      ],
      businesses: [holding],
      today: '2026-12-06',
    });
    expect(card?.spend).toMatchObject({ value: '−€131', tone: 'warn' });
  });

  it('says a business with only foreign accounts has no euro balance', () => {
    const [card] = financeMoneyCards({
      figures: [
        figures('fad_t', {
          bank: {
            amount: 0,
            at: null,
            accounts: 0,
            unexplained: null,
            withoutStatements: 0,
            otherCurrencies: [
              { currency: 'USD', amount: 120000, at: '2026-12-03', accounts: 1, withoutStatements: 0 },
            ],
          },
        }),
      ],
      businesses: [trading],
      today: '2026-12-06',
    });
    expect(card?.spend).toBeNull();
    expect(card?.tiles[0]).toMatchObject({ key: 'bank', value: t('finance.money.foreignOnly') });
    expect(texts(card?.tiles[0]).join(' ')).toContain('3 Dec');
  });

  it('says how much of what to keep aside is a rough tax estimate', () => {
    const estimate = {
      kind: 'vpb' as const,
      from: '2026-01-01',
      to: '2026-12-31',
      profit: 927000,
      amount: 176000,
      paid: 0,
    };
    const [card] = financeMoneyCards({
      figures: [
        figures('fad_h', {
          setAside: { amount: 199100, vat: 23100, vatRefund: 0, assessments: [], estimate },
        }),
      ],
      businesses: [holding],
      today: '2026-12-06',
    });
    const aside = card?.tiles.find((tile) => tile.key === 'aside');
    expect(aside?.value).toBe('€1,991');
    expect(texts(aside)).toEqual([t('finance.money.asideEstimate', { amount: '€1,760' })]);
    // The spending figure leaves the estimate out too.
    expect(card?.spend?.value).toBe('€6,194');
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
    expect(card?.spend).toBeNull();
    expect(card?.tiles[0]).toMatchObject({ value: '—' });
    expect(warned(card?.tiles[0])).toEqual([t('finance.money.noStatements')]);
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
    const vat = claim?.tiles.find((t) => t.key === 'vat');
    expect(vat?.value).toBe('€126');
    expect(vat?.lines.map((l) => l.text)).toEqual(['To claim back so far']);
    expect(kor?.tiles.map((t) => t.key)).not.toContain('vat');
  });

  it('puts a business that stopped last, with its bank and result only', () => {
    const cards = financeMoneyCards({
      figures: [figures('fad_s'), figures('fad_h')],
      businesses: [stopped, holding],
      today: '2026-12-06',
    });
    expect(cards.map((c) => c.administrationId)).toEqual(['fad_h', 'fad_s']);
    expect(cards[1]?.spend).toBeNull();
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
    invoiceGroups: [{}],
    setup: [{}],
    beforeStart: [],
    bankLinks: [],
    yearEnd: [],
  } as never;

  it('counts each card once, switched on by the minors the web uses', () => {
    // Today's box: a waiting supplier, a group, two receipts' cards, a supplier's invoices and a setup fact on top of
    // the rows.
    expect(todoCountsShown(list, phoneTodoCountsOn(SESSION_PROTOCOL))).toMatchObject({
      ready: 2,
      choice: 11,
      look: 1,
    });
    expect(phoneTodoCountsOn(at(FINANCE_INVOICE_GROUPS_MINOR - 1)).invoiceGroups).toBe(false);
    expect(financeInvoiceGroupsOn(at(FINANCE_INVOICE_GROUPS_MINOR))).toBe(true);
    expect(financeInvoiceGroupsOn(null)).toBe(false);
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
    const words = ruleBookedWords({ count: 3, since: '2026-11-11' }, true, 'en');
    expect(words?.line).toContain('3');
    expect(words?.line).toContain(financeDay('2026-11-11', 'en'));
    // Its link says “them” for three, “it” for one.
    const { tp } = mobileTranslator('en');
    expect(words?.link).toBe(tp('finance.pg.seeOnWeb', 3));
    expect(ruleBookedWords({ count: 1, since: '2026-11-11' }, true, 'en')?.link).toBe(
      tp('finance.pg.seeOnWeb', 1),
    );
    expect(tp('finance.pg.seeOnWeb', 1)).not.toBe(tp('finance.pg.seeOnWeb', 3));
    expect(ruleBookedWords({ count: 3, since: '2026-11-11' }, false, 'en')).toBeNull();
    expect(ruleBookedWords({ count: 0, since: '2026-11-11' }, true, 'en')).toBeNull();
    expect(ruleBookedWords(undefined, true, 'en')).toBeNull();
  });

  it('says Whombat booked them by itself when it paired a payment with its invoice', () => {
    const { tp } = mobileTranslator('en');
    const day = financeDay('2026-11-11', 'en');
    expect(ruleBookedWords({ count: 4, since: '2026-11-11', paired: 1 }, true, 'en')?.line).toBe(
      tp('finance.pg.selfBooked', 4, { day }),
    );
    expect(ruleBookedWords({ count: 4, since: '2026-11-11', paired: 0 }, true, 'en')?.line).toBe(
      tp('finance.pg.ruleBooked', 4, { day }),
    );
  });

  it('says Whombat booked them by itself when it booked a tax payment on its sure answer', () => {
    const { tp } = mobileTranslator('en');
    const day = financeDay('2026-11-11', 'en');
    expect(ruleBookedWords({ count: 2, since: '2026-11-11', paired: 0, sure: 1 }, true, 'en')?.line).toBe(
      tp('finance.pg.selfBooked', 2, { day }),
    );
  });
});
