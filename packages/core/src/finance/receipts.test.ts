import { describe, expect, it } from 'vitest';
import type { FinanceReceiptTyped } from '../domain/finance.js';
import { ReceiptVat } from '../domain/finance.js';
import { checkFields, emptyInvoiceFields } from './fields.js';
import {
  coveredFrom,
  hotelRoomRate,
  itemAskDay,
  itemAsksNow,
  itemLaterUntil,
  itemPayments,
  itemPaymentWindow,
  openReceiptDay,
  receiptAccount,
  receiptDecision,
  receiptFields,
  receiptParts,
  receiptVatFiling,
  receiptVatGroups,
  statementsCover,
} from './receipts.js';

const typed = (over: Partial<FinanceReceiptTyped> = {}): FinanceReceiptTyped => ({
  shop: 'Corner Shop',
  date: '2027-03-04',
  total: 1210,
  vat: { kind: 'amounts', parts: [{ rate: '21', vat: 210 }] },
  bought: 'office',
  shopAddress: true,
  abroad: false,
  typingSeconds: 20,
  ...over,
});

describe('receiptParts', () => {
  it('works the base out from the printed VAT', () => {
    expect(receiptParts(typed())).toEqual({ ok: true, parts: [{ rate: '21', base: 1000, vat: 210 }] });
  });

  it('puts rounding on the largest part and a larger rest on a part without VAT', () => {
    const rounding = receiptParts(typed({ total: 1212 }));
    expect(rounding).toEqual({ ok: true, parts: [{ rate: '21', base: 1002, vat: 210 }] });
    const deposit = receiptParts(typed({ total: 1260 }));
    expect(deposit).toEqual({
      ok: true,
      parts: [
        { rate: '21', base: 1000, vat: 210 },
        { rate: null, base: 50, vat: 0 },
      ],
    });
  });

  it('splits two rates and refuses VAT the total can’t hold', () => {
    const two = receiptParts(
      typed({
        total: 1210 + 545,
        vat: {
          kind: 'amounts',
          parts: [
            { rate: '21', vat: 210 },
            { rate: '9', vat: 45 },
          ],
        },
      }),
    );
    expect(two).toEqual({
      ok: true,
      parts: [
        { rate: '21', base: 1000, vat: 210 },
        { rate: '9', base: 500, vat: 45 },
      ],
    });
    expect(receiptParts(typed({ total: 1000 }))).toEqual({ ok: false, reason: 'vat_over_total' });
  });

  it('works VAT out from a rate alone, half up', () => {
    expect(receiptParts(typed({ total: 1000, vat: { kind: 'rate', rate: '21' } }))).toEqual({
      ok: true,
      parts: [{ rate: '21', base: 826, vat: 174 }],
    });
  });

  it('keeps a hotel’s food apart without VAT', () => {
    const out = receiptParts(
      typed({ bought: 'hotel', total: 13_100, hotelFood: 1_000, vat: { kind: 'rate', rate: '21' } }),
    );
    expect(out).toEqual({
      ok: true,
      parts: [
        { rate: '21', base: 10_000, vat: 2_100 },
        { rate: null, base: 1_000, vat: 0 },
      ],
    });
    expect(receiptParts(typed({ bought: 'hotel', total: 500, hotelFood: 600 }))).toEqual({
      ok: false,
      reason: 'food_over_total',
    });
  });

  it('refuses a hotel bill whose food and drink wasn’t said, and takes zero as none', () => {
    const bill = typed({
      bought: 'hotel',
      total: 8_340,
      vat: { kind: 'amounts', parts: [{ rate: '21', vat: 1_050 }] },
    });
    expect(receiptParts(bill)).toEqual({ ok: false, reason: 'food_needed' });
    const room = receiptParts({ ...bill, hotelFood: 1_090 });
    // The room's VAT alone: €10.50, with the city tax a part without VAT and the breakfast apart.
    expect(room).toEqual({
      ok: true,
      parts: [
        { rate: '21', base: 5_000, vat: 1_050 },
        { rate: null, base: 1_200, vat: 0 },
        { rate: null, base: 1_090, vat: 0 },
      ],
    });
    expect(receiptParts({ ...bill, total: 6_050, hotelFood: 0 })).toMatchObject({ ok: true });
  });

  it('refuses a second VAT rate on a hotel bill: the room has one, the meals go in food and drink', () => {
    // The €83.40 bill: room €10.50 at 21%, breakfast's €0.90 at 9% typed as a second rate, food €10.90.
    const bill = typed({
      bought: 'hotel',
      total: 8_340,
      hotelFood: 1_090,
      vat: {
        kind: 'amounts',
        parts: [
          { rate: '21', vat: 1_050 },
          { rate: '9', vat: 90 },
        ],
      },
    });
    expect(receiptParts(bill)).toEqual({ ok: false, reason: 'hotel_one_rate' });
    // The same two rates on anything else stay two parts.
    expect(receiptParts({ ...bill, bought: 'other' })).toMatchObject({ ok: true });
  });

  it('books no empty part for a hotel bill that is all food and drink', () => {
    const kinds: FinanceReceiptTyped['vat'][] = [
      { kind: 'rate', rate: '21' },
      { kind: 'amounts', parts: [{ rate: '21', vat: 0 }] },
      { kind: 'none' },
    ];
    for (const vat of kinds)
      expect(receiptParts(typed({ bought: 'hotel', total: 2_000, hotelFood: 2_000, vat }))).toEqual({
        ok: true,
        parts: [{ rate: null, base: 2_000, vat: 0 }],
      });
  });

  it('takes each printed rate once', () => {
    const twice = {
      kind: 'amounts',
      parts: [
        { rate: '9', vat: 10 },
        { rate: '9', vat: 20 },
      ],
    };
    expect(ReceiptVat.safeParse(twice).success).toBe(false);
    expect(ReceiptVat.safeParse({ ...twice, parts: [twice.parts[0], { rate: '21', vat: 20 }] }).success).toBe(
      true,
    );
  });
});

describe('receiptDecision', () => {
  it('deducts a small Dutch receipt with the shop’s address', () => {
    expect(receiptDecision(typed(), 'returns')).toMatchObject({ deductible: true, checks: [] });
    expect(receiptDecision(typed(), null).deductible).toBe(true);
  });

  it('never deducts under the KOR, abroad, in another currency, over €100, without an address or in horeca', () => {
    expect(receiptDecision(typed(), 'kor').why).toBe('no_returns');
    expect(receiptDecision(typed({ abroad: true }), 'returns').why).toBe('abroad');
    expect(receiptDecision(typed(), 'returns', true).why).toBe('abroad');
    const big = receiptDecision(typed({ total: 12_100, vat: { kind: 'rate', rate: '21' } }), 'returns');
    expect(big).toMatchObject({ deductible: false, why: 'over_100', checks: ['over_100'] });
    expect(receiptDecision(typed({ shopAddress: false }), 'returns').why).toBe('no_address');
    expect(receiptDecision(typed({ bought: 'food_drink', horeca: true, deduct: true }), 'returns').why).toBe(
      'horeca',
    );
  });

  it('lists what the accountant checks whatever the owner deducted', () => {
    // A €120 ticket typed as *No deductible VAT* may still have a full invoice behind it.
    expect(receiptDecision(typed({ total: 12_000, vat: { kind: 'none' } }), 'returns').checks).toEqual([
      'over_100',
    ]);
    expect(receiptDecision(typed({ bought: 'gift', giftFor: 'relation' }), 'returns')).toMatchObject({
      why: 'by_choice',
      checks: ['gift_threshold'],
    });
    expect(receiptDecision(typed({ bought: 'gift', giftFor: 'staff' }), 'returns').checks).toEqual([
      'staff_provision',
    ]);
  });

  it('lists nothing where VAT is never deducted', () => {
    const big = typed({ total: 12_100, bought: 'gift', giftFor: 'relation' });
    expect(receiptDecision(big, 'kor').checks).toEqual([]);
    expect(receiptDecision(big, 'exempt').checks).toEqual([]);
    expect(receiptDecision({ ...big, abroad: true }, 'returns').checks).toEqual([]);
    expect(
      receiptDecision(typed({ total: 12_100, bought: 'food_drink', horeca: true }), 'returns').checks,
    ).toEqual([]);
  });

  it('leaves gifts and food elsewhere undeducted unless the owner deducts, and lists them', () => {
    expect(receiptDecision(typed({ bought: 'gift', giftFor: 'relation' }), 'returns').why).toBe('by_choice');
    expect(
      receiptDecision(typed({ bought: 'gift', giftFor: 'relation', deduct: true }), 'returns'),
    ).toMatchObject({
      deductible: true,
      checks: ['gift_threshold'],
    });
    expect(receiptDecision(typed({ bought: 'food_drink', deduct: true }), 'mixed').checks).toEqual([
      'staff_provision',
      'mixed_split',
    ]);
  });

  it('lists a mixed business’s split only when VAT was deducted', () => {
    expect(receiptDecision(typed({ vat: { kind: 'none' } }), 'mixed').checks).toEqual([]);
    const allFood = typed({
      bought: 'hotel',
      total: 2_000,
      hotelFood: 2_000,
      vat: { kind: 'rate', rate: '21' },
    });
    expect(receiptDecision(allFood, 'mixed').checks).toEqual([]);
    expect(receiptDecision(typed(), 'mixed').checks).toEqual(['mixed_split']);
  });

  it('lists a staff member’s hotel stay, only where its VAT could be deducted', () => {
    const stay = typed({ bought: 'hotel', stay: 'staff' });
    expect(receiptDecision(stay, 'returns').checks).toContain('staff_stay');
    expect(receiptDecision(stay, 'kor').checks).not.toContain('staff_stay');
    expect(receiptDecision(stay, 'exempt').checks).not.toContain('staff_stay');
    expect(receiptDecision({ ...stay, abroad: true }, 'returns').checks).not.toContain('staff_stay');
  });
});

describe('receiptVatFiling', () => {
  const korSpring = [
    { startsOn: '2027-01-01', endsOn: '2027-03-31', scheme: 'kor' as const },
    { startsOn: '2027-04-01', endsOn: null, scheme: 'standard' as const },
  ];

  it('takes the scheme of the receipt’s own day, keeping a mixed filing on standard days', () => {
    expect(receiptVatFiling(korSpring, '2027-03-04', 'mixed')).toBe('kor');
    expect(receiptVatFiling(korSpring, '2027-04-02', 'mixed')).toBe('mixed');
    expect(receiptVatFiling(korSpring, '2027-04-02', 'returns')).toBe('returns');
    // Today on the KOR, a day before it began still deducts.
    expect(
      receiptVatFiling([{ startsOn: '2027-03-01', endsOn: null, scheme: 'kor' }], '2027-02-10', 'kor'),
    ).toBe('returns');
    expect(receiptDecision(typed(), receiptVatFiling(korSpring, typed().date, 'returns')).why).toBe(
      'no_returns',
    );
  });

  it('falls back on the filing without dated schemes, and stays unconfirmed without one', () => {
    expect(receiptVatFiling([], '2027-03-04', 'exempt')).toBe('exempt');
    expect(receiptVatFiling(undefined, '2027-03-04', 'unity')).toBe('unity');
    expect(receiptVatFiling([], '2027-03-04', null)).toBeNull();
  });
});

describe('receiptFields', () => {
  it('gives fields whose checks pass, booked with or without VAT', () => {
    const parts = receiptParts(typed({ total: 1260 }));
    if (!parts.ok) throw new Error('parts');
    for (const deductible of [true, false]) {
      const fields = receiptFields(
        emptyInvoiceFields(),
        typed({ total: 1260 }),
        receiptVatGroups(parts.parts, deductible),
        'EUR',
      );
      expect(fields.totalGross).toBe(1260);
      const failing = checkFields(fields).filter((c) => !c.ok && c.id !== 'required');
      expect(failing).toEqual([]);
    }
  });
});

describe('accounts, days and the own-money question', () => {
  it('picks the template account per choice', () => {
    expect(receiptAccount({ bought: 'fuel' })?.code).toBe('4310');
    expect(receiptAccount({ bought: 'gift', giftFor: 'staff' })?.code).toBe('4030');
    expect(receiptAccount({ bought: 'other' })).toBeNull();
  });

  it('starts a hotel room at 21% from 2026', () => {
    expect(hotelRoomRate('2025-12-31')).toBe('9');
    expect(hotelRoomRate('2026-01-01')).toBe('21');
  });

  it('drafts a receipt of a closed month on the next open month’s first day', () => {
    expect(openReceiptDay('2027-03-04', new Set())).toBe('2027-03-04');
    expect(openReceiptDay('2027-03-04', new Set(['2027-03', '2027-04']))).toBe('2027-05-01');
  });

  it('counts a day covered only without a gap, on every account it could be paid from', () => {
    const jan = { from: '2027-01-01', to: '2027-01-31' };
    const feb = { from: '2027-02-01', to: '2027-02-28' };
    const mar = { from: '2027-03-01', to: '2027-03-31' };
    expect(coveredFrom([mar, jan, feb], '2027-01-10')).toBe('2027-03-31');
    // February is missing: a February receipt isn't covered, a January one only to the end of January.
    expect(coveredFrom([jan, mar], '2027-02-10')).toBeNull();
    expect(coveredFrom([jan, mar], '2027-01-10')).toBe('2027-01-31');
    const open = (ranges: (typeof jan)[], openedFrom: string | null = null) => ({
      ranges,
      openedFrom,
      closedAfter: null,
    });
    const upTo = (through: string) => ({ through, unbounded: false });
    expect(statementsCover([open([jan, feb, mar]), open([jan, feb])], '2027-01-10')).toEqual(
      upTo('2027-02-28'),
    );
    expect(statementsCover([open([jan, feb, mar]), open([mar])], '2027-01-10')).toBeNull();
    expect(statementsCover([open([])], '2027-01-10')).toBeNull();
    // An account closed at the end of January holds nothing back after it.
    const closed = { ranges: [jan], openedFrom: null, closedAfter: '2027-01-31' };
    expect(statementsCover([open([jan, feb, mar]), closed], '2027-01-10')).toEqual(upTo('2027-03-31'));
    expect(statementsCover([open([jan, feb, mar]), closed], '2027-02-10')).toEqual(upTo('2027-03-31'));
  });

  it('counts an account only from the day it opened', () => {
    const aug = { from: '2027-08-01', to: '2027-08-31' };
    const sep = { from: '2027-09-01', to: '2027-09-30' };
    const oct = { from: '2027-10-01', to: '2027-10-31' };
    const first = { ranges: [aug, sep, oct], openedFrom: null, closedAfter: null };
    // A second account opened in September holds nothing back for an August receipt, and counts from its first day.
    const second = { ranges: [sep], openedFrom: '2027-09-01', closedAfter: null };
    expect(statementsCover([first, second], '2027-08-10')).toEqual({
      through: '2027-09-30',
      unbounded: false,
    });
    // One whose statements don't reach its first day covers nothing from then on.
    const late = { ranges: [oct], openedFrom: '2027-09-01', closedAfter: null };
    expect(statementsCover([first, late], '2027-08-10')).toEqual({ through: '2027-08-31', unbounded: false });
    // An account whose opening day isn't known holds the day back as before.
    expect(statementsCover([first, { ...second, openedFrom: null }], '2027-08-10')).toBeNull();
  });

  it('covers every later day once every account closed with its statements, with a real day to put off from', () => {
    const jan = { from: '2027-01-01', to: '2027-01-31' };
    const closed = { ranges: [jan], openedFrom: null, closedAfter: '2027-01-31' };
    const coverage = statementsCover([closed], '2027-01-28');
    expect(coverage).toEqual({ through: '2027-01-31', unbounded: true });
    const receipt = { documentKind: 'receipt' as const, documentDate: '2027-01-28', dueDate: null };
    expect(itemAsksNow(receipt, coverage, null, '2027-02-10')).toBe(true);
    // *Later* puts it off to a real day past what the statements reach; no statement comes any more, so that day
    // brings it back.
    const closedOn = { covered: coverage?.through ?? '', unbounded: true };
    const until = itemLaterUntil({ ...receipt, ...closedOn, today: '2027-02-10' });
    expect(until).toBe('2027-03-03');
    expect(itemAsksNow(receipt, coverage, until, '2027-03-02')).toBe(false);
    expect(itemAsksNow(receipt, coverage, until, '2027-03-03')).toBe(true);
    const invoice = {
      documentKind: 'purchase_invoice' as const,
      documentDate: '2027-01-10',
      dueDate: '2027-02-09',
    };
    expect(itemLaterUntil({ ...invoice, ...closedOn, today: '2027-02-10' })).toBe('2027-02-14');
    // Pressed after that day, it counts from today: the row goes, and comes back on a day still to come.
    const late = itemLaterUntil({ ...receipt, ...closedOn, today: '2027-07-04' });
    expect(late).toBe('2027-09-03');
    expect(itemAsksNow(receipt, coverage, late, '2027-07-04')).toBe(false);
    expect(itemAsksNow(receipt, coverage, late, '2027-09-03')).toBe(true);
    expect(itemLaterUntil({ ...invoice, ...closedOn, today: '2027-07-04' })).toBe('2027-07-18');
    const newAccount = {
      ranges: [{ from: '2027-02-01', to: '2027-03-31' }],
      openedFrom: '2027-02-01',
      closedAfter: null,
    };
    expect(statementsCover([closed, newAccount], '2027-01-28')).toEqual({
      through: '2027-03-31',
      unbounded: false,
    });
  });

  it('asks once statements cover the day, and again after a put-off', () => {
    const receipt = { documentKind: 'receipt' as const, documentDate: '2027-03-04', dueDate: null };
    const cover = (through: string) => ({ through, unbounded: false });
    expect(itemAskDay(receipt)).toBe('2027-03-07');
    expect(itemAsksNow(receipt, cover('2027-03-06'), null, '2027-12-31')).toBe(false);
    expect(itemAsksNow(receipt, cover('2027-03-07'), null, '2027-12-31')).toBe(true);
    expect(itemAsksNow(receipt, null, null, '2027-12-31')).toBe(false);
    const open = { unbounded: false, today: '2027-12-31' };
    const until = itemLaterUntil({ ...receipt, ...open, covered: '2027-03-10' });
    expect(until).toBe('2027-05-03');
    expect(itemAsksNow(receipt, cover('2027-04-30'), until, '2027-12-31')).toBe(false);
    expect(itemAsksNow(receipt, cover('2027-05-03'), until, '2027-12-31')).toBe(true);
    // Statements imported per quarter already reach past the card's month: *Later* still puts it off.
    const quarterly = itemLaterUntil({
      ...receipt,
      ...open,
      documentDate: '2027-01-10',
      covered: '2027-03-31',
    });
    expect(quarterly).toBe('2027-04-01');
    expect(
      itemAsksNow({ ...receipt, documentDate: '2027-01-10' }, cover('2027-03-31'), quarterly, '2027-12-31'),
    ).toBe(false);
    const invoice = { documentKind: 'purchase_invoice' as const, documentDate: '2027-03-04', dueDate: null };
    expect(itemAskDay(invoice)).toBe('2027-04-03');
    expect(itemLaterUntil({ ...invoice, ...open, covered: '2027-04-05' })).toBe('2027-04-19');
  });
});

describe('itemPaymentWindow', () => {
  it('looks from a receipt’s day to three days after it', () => {
    expect(
      itemPaymentWindow({
        documentKind: 'receipt',
        documentDate: '2027-03-10',
        dueDate: null,
        covered: '2027-04-30',
      }),
    ).toEqual({ from: '2027-03-10', to: '2027-03-13' });
  });

  it('looks from two weeks before an invoice, paid in advance, to what the statements cover', () => {
    expect(
      itemPaymentWindow({
        documentKind: 'purchase_invoice',
        documentDate: '2027-03-10',
        dueDate: '2027-04-09',
        covered: '2027-04-30',
      }),
    ).toEqual({ from: '2027-02-24', to: '2027-04-30' });
  });
});

describe('itemPayments', () => {
  const fit = (item: string, line: string, days: number, agrees = false) => ({ item, line, days, agrees });

  it('gives each line to one item, the closest first', () => {
    // Two invoices of one amount, two payments: each takes the one nearest its day.
    expect(
      Object.fromEntries(
        itemPayments([
          fit('march', 'l1', 1),
          fit('march', 'l2', 30),
          fit('april', 'l1', 29),
          fit('april', 'l2', 2),
        ]),
      ),
    ).toEqual({ march: 'l1', april: 'l2' });
  });

  it('leaves the second of two equal items without the one line', () => {
    // Two equal-amount items on one day both fit one line: neither is guessed.
    expect(itemPayments([fit('a', 'l1', 0), fit('b', 'l1', 0)]).size).toBe(0);
    // One nearer takes it; the other doesn't take it as well.
    expect(Object.fromEntries(itemPayments([fit('a', 'l1', 0), fit('b', 'l1', 3)]))).toEqual({ a: 'l1' });
  });

  it('leaves an item with two equally good lines without either, also for a worse one after', () => {
    expect(itemPayments([fit('a', 'l1', 2), fit('a', 'l2', 2), fit('a', 'l3', 9)]).size).toBe(0);
  });

  it('puts a line naming the item’s party before a closer one that doesn’t', () => {
    expect(Object.fromEntries(itemPayments([fit('a', 'near', 0), fit('a', 'named', 6, true)]))).toEqual({
      a: 'named',
    });
  });
});
