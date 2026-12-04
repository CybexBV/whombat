import { describe, expect, it } from 'vitest';
import { AccountRole, VatCode, type VatRubric } from '../domain/finance.js';
import { MoneyRangeError } from './money.js';
import {
  ALL_NON_PURCHASE_ROLES,
  draftTouchesVatReturn,
  dutchVatMisfits,
  FUTURE_NON_PURCHASE_ROLES,
  isEuCountry,
  isPurchaseBaseAccount,
  NON_PURCHASE_ACCOUNT_ROLES,
  partyCountry,
  RECEIPT_NON_PURCHASE_ROLES,
  rubricColumns,
  VAT_NL_MATRIX,
  VAT_NL_RUBRIC_COVERAGE,
  VAT_RUBRICS_IN_ORDER,
  type VatAccountFacts,
  type VatReturnItem,
  type VatSide,
  vatDueRubric,
  vatIdCountry,
  vatItemFromLedgerLine,
  vatItemsFromAmount,
  vatLineMisfits,
  vatReturn,
} from './vat-nl.js';

/** The rubrics a return fills, as `{ '1a': [base, vat] }`, leaving out what stays zero or empty. */
function filled(items: VatReturnItem[]): Record<string, [number | null, number | null]> {
  const out: Record<string, [number | null, number | null]> = {};
  for (const row of vatReturn(items).rubrics) {
    if ((row.base ?? 0) !== 0 || (row.vat ?? 0) !== 0) out[row.rubric] = [row.base, row.vat];
  }
  return out;
}

/**
 * The coverage, written out by hand from the return's rubrics (not from the matrix): a line of €100.00 with the VAT
 * its code carries, and the rubrics it must fill. `review` lines fill nothing and are listed.
 */
const COVERAGE: {
  code: VatCode;
  side: VatSide;
  vat: number;
  fills: Record<string, [number | null, number | null]> | 'review';
}[] = [
  {
    code: 'nl_high',
    side: 'sale',
    vat: 2100,
    fills: { '1a': [10000, 2100], '5a': [null, 2100], '5c': [null, 2100], '5g': [null, 2100] },
  },
  {
    code: 'nl_high',
    side: 'purchase',
    vat: 2100,
    fills: { '5b': [null, 2100], '5c': [null, -2100], '5g': [null, -2100] },
  },
  {
    code: 'nl_low',
    side: 'sale',
    vat: 900,
    fills: { '1b': [10000, 900], '5a': [null, 900], '5c': [null, 900], '5g': [null, 900] },
  },
  {
    code: 'nl_low',
    side: 'purchase',
    vat: 900,
    fills: { '5b': [null, 900], '5c': [null, -900], '5g': [null, -900] },
  },
  {
    code: 'nl_other',
    side: 'sale',
    vat: 500,
    fills: { '1c': [10000, 500], '5a': [null, 500], '5c': [null, 500], '5g': [null, 500] },
  },
  {
    code: 'nl_other',
    side: 'purchase',
    vat: 500,
    fills: { '5b': [null, 500], '5c': [null, -500], '5g': [null, -500] },
  },
  { code: 'nl_zero', side: 'sale', vat: 0, fills: { '1e': [10000, null] } },
  { code: 'nl_zero', side: 'purchase', vat: 0, fills: {} },
  { code: 'nl_exempt', side: 'sale', vat: 0, fills: {} },
  { code: 'nl_exempt', side: 'purchase', vat: 0, fills: {} },
  { code: 'nl_reverse_charge', side: 'sale', vat: 0, fills: { '1e': [10000, null] } },
  {
    code: 'nl_reverse_charge',
    side: 'purchase',
    vat: 2100,
    fills: { '2a': [10000, 2100], '5a': [null, 2100], '5b': [null, 2100] },
  },
  {
    code: 'nl_private_use',
    side: 'sale',
    vat: 2100,
    fills: { '1d': [10000, 2100], '5a': [null, 2100], '5c': [null, 2100], '5g': [null, 2100] },
  },
  { code: 'nl_private_use', side: 'purchase', vat: 2100, fills: 'review' },
  { code: 'eu_goods', side: 'sale', vat: 0, fills: { '3b': [10000, null] } },
  {
    code: 'eu_goods',
    side: 'purchase',
    vat: 2100,
    fills: { '4b': [10000, 2100], '5a': [null, 2100], '5b': [null, 2100] },
  },
  { code: 'eu_services', side: 'sale', vat: 0, fills: { '3b': [10000, null] } },
  {
    code: 'eu_services',
    side: 'purchase',
    vat: 2100,
    fills: { '4b': [10000, 2100], '5a': [null, 2100], '5b': [null, 2100] },
  },
  { code: 'non_eu_goods', side: 'sale', vat: 0, fills: { '3a': [10000, null] } },
  {
    code: 'non_eu_goods',
    side: 'purchase',
    vat: 2100,
    fills: { '4a': [10000, 2100], '5a': [null, 2100], '5b': [null, 2100] },
  },
  { code: 'non_eu_services', side: 'sale', vat: 0, fills: 'review' },
  {
    code: 'non_eu_services',
    side: 'purchase',
    vat: 2100,
    fills: { '4a': [10000, 2100], '5a': [null, 2100], '5b': [null, 2100] },
  },
  { code: 'none', side: 'sale', vat: 0, fills: {} },
  { code: 'none', side: 'purchase', vat: 0, fills: {} },
  { code: 'review', side: 'sale', vat: 2100, fills: 'review' },
  { code: 'review', side: 'purchase', vat: 2100, fills: 'review' },
];

describe('the coverage matrix', () => {
  it('has one entry per code and side, and this test one per entry', () => {
    const entries = Object.entries(VAT_NL_MATRIX).flatMap(([code, sides]) =>
      Object.keys(sides).map((side) => `${code}/${side}`),
    );
    expect(entries.sort()).toEqual(VatCode.options.flatMap((c) => [`${c}/purchase`, `${c}/sale`]).sort());
    expect(COVERAGE.map((c) => `${c.code}/${c.side}`).sort()).toEqual(entries.sort());
  });

  it.each(COVERAGE)('$code on a $side', ({ code, side, vat, fills }) => {
    const items = vatItemsFromAmount({ ref: 'line-1', vatCode: code, side, base: 10000, vat });
    const result = vatReturn(items);
    if (fills === 'review') {
      expect(result.toReview).toEqual([{ ref: 'line-1', reason: 'review_code' }]);
      expect(filled(items)).toEqual({});
    } else {
      expect(result.toReview).toEqual([]);
      expect(filled(items)).toEqual(fills);
    }
  });

  it('says per rubric how much the books fill, as the matrix does', () => {
    const filledByACode = new Set<string>();
    for (const { fills } of COVERAGE)
      if (fills !== 'review') for (const r of Object.keys(fills)) filledByACode.add(r);
    for (const rubric of VAT_RUBRICS_IN_ORDER) {
      const coverage = VAT_NL_RUBRIC_COVERAGE[rubric];
      if (filledByACode.has(rubric)) expect(coverage, rubric).not.toBe('not_covered');
      else expect(coverage, rubric).toBe('not_covered');
    }
    // Every row of a return carries its rubric's note.
    expect(vatReturn([]).rubrics.map((r) => r.coverage)).toEqual(
      VAT_RUBRICS_IN_ORDER.map((r) => VAT_NL_RUBRIC_COVERAGE[r]),
    );
  });

  it('puts a code’s VAT due on one side only', () => {
    for (const code of VatCode.options) {
      const sides = (['sale', 'purchase'] as const).filter((s) => VAT_NL_MATRIX[code][s].vatDue);
      expect(sides.length, code).toBeLessThanOrEqual(1);
    }
    expect(vatDueRubric('eu_services')).toEqual({ rubric: '4b', side: 'purchase' });
    expect(vatDueRubric('nl_high')).toEqual({ rubric: '1a', side: 'sale' });
    expect(vatDueRubric('nl_zero')).toBeNull();
  });
});

describe('the return', () => {
  it('adds a quarter’s lines per rubric, credit notes subtracting', () => {
    const items = [
      ...vatItemsFromAmount({ ref: 's1', vatCode: 'nl_high', side: 'sale', base: 100000, vat: 21000 }),
      ...vatItemsFromAmount({ ref: 's2', vatCode: 'nl_high', side: 'sale', base: 50050, vat: 10511 }),
      ...vatItemsFromAmount({ ref: 'c1', vatCode: 'nl_high', side: 'sale', base: -10000, vat: -2100 }),
      ...vatItemsFromAmount({ ref: 's3', vatCode: 'nl_low', side: 'sale', base: 20000, vat: 1800 }),
      ...vatItemsFromAmount({ ref: 'p1', vatCode: 'nl_high', side: 'purchase', base: 30000, vat: 6300 }),
      ...vatItemsFromAmount({ ref: 'p2', vatCode: 'eu_services', side: 'purchase', base: 5000, vat: 1050 }),
      ...vatItemsFromAmount({ ref: 'p3', vatCode: 'nl_low', side: 'purchase', base: 1111, vat: 100 }),
    ];
    const { rubrics, toReview } = vatReturn(items);
    const row = (r: VatRubric) => rubrics.find((x) => x.rubric === r);
    expect(toReview).toEqual([]);
    expect(row('1a')).toMatchObject({
      base: 140050,
      vat: 29411,
      baseWhole: 1400,
      vatWhole: 294,
      lineCount: 3,
    });
    expect(row('1b')).toMatchObject({ base: 20000, vat: 1800, baseWhole: 200, vatWhole: 18 });
    expect(row('4b')).toMatchObject({ base: 5000, vat: 1050, baseWhole: 50, vatWhole: 10 });
    // VAT due 294 + 18 + 10 in whole euros; input VAT 63.00 + 10.50 + 1.00 rounded up.
    expect(row('5a')).toMatchObject({ vat: 32261, vatWhole: 322 });
    expect(row('5b')).toMatchObject({ vat: 7450, vatWhole: 75 });
    expect(row('5c')).toMatchObject({ vat: 24811, vatWhole: 247 });
    expect(row('5d')).toMatchObject({ vat: null, vatWhole: null });
    expect(row('5g')).toMatchObject({ vat: 24811, vatWhole: 247 });
    expect(rubrics.map((r) => r.rubric)).toHaveLength(18);
    expect(row('1e')).toMatchObject({ vat: null, baseWhole: 0 });
  });

  it('rounds turnover and VAT due down and input VAT up, also below zero', () => {
    const items = [
      ...vatItemsFromAmount({ ref: 'c', vatCode: 'nl_high', side: 'sale', base: -1050, vat: -221 }),
      ...vatItemsFromAmount({ ref: 'p', vatCode: 'nl_high', side: 'purchase', base: -1050, vat: -221 }),
    ];
    const { rubrics } = vatReturn(items);
    expect(rubrics.find((r) => r.rubric === '1a')).toMatchObject({ baseWhole: -11, vatWhole: -3 });
    expect(rubrics.find((r) => r.rubric === '5b')).toMatchObject({ vat: -221, vatWhole: -2 });
  });

  it('lists what it can’t place, once per line, and leaves it out', () => {
    const items: VatReturnItem[] = [
      ...vatItemsFromAmount({ ref: 'r', vatCode: 'review', side: 'sale', base: 1000, vat: 210 }),
      { ref: 'n', vatCode: null, side: 'sale', part: 'base', amount: 1000 },
      ...vatItemsFromAmount({ ref: 'z', vatCode: 'nl_zero', side: 'sale', base: 1000, vat: 90 }),
    ];
    const { rubrics, toReview } = vatReturn(items);
    expect(toReview).toEqual([
      { ref: 'r', reason: 'review_code' },
      { ref: 'n', reason: 'no_code' },
      { ref: 'z', reason: 'unexpected_vat' },
    ]);
    expect(rubrics.find((r) => r.rubric === '5a')?.vat).toBe(0);
    expect(rubrics.find((r) => r.rubric === '1e')?.base).toBe(1000);
  });

  it('takes 5d off the total and leaves an estimate to the owner', () => {
    const items = vatItemsFromAmount({ ref: 's', vatCode: 'nl_high', side: 'sale', base: 10000, vat: 2100 });
    const reduced = vatReturn(items, { '5d': 550 });
    expect(reduced.rubrics.find((r) => r.rubric === '5d')).toMatchObject({ vat: 550, vatWhole: 6 });
    expect(reduced.rubrics.find((r) => r.rubric === '5g')).toMatchObject({ vat: 1550, vatWhole: 15 });
    const estimated = vatReturn(items, { '5e': 1000 });
    expect(estimated.rubrics.find((r) => r.rubric === '5g')).toMatchObject({ vat: null, vatWhole: null });
    expect(estimated.toReview).toEqual([{ ref: null, reason: 'estimate' }]);
  });

  it('refuses totals past what a number holds to the cent, rather than rounding them', () => {
    const due: VatReturnItem = {
      ref: 'sale',
      vatCode: 'nl_high',
      side: 'sale',
      part: 'vat_due',
      amount: Number.MAX_SAFE_INTEGER - 100,
    };
    // Input VAT below zero (a credit note's) adds to what is owed.
    const credited: VatReturnItem = {
      ref: 'credit',
      vatCode: 'nl_high',
      side: 'purchase',
      part: 'input_vat',
      amount: -10000,
    };
    expect(() => vatReturn([due, credited])).toThrow(MoneyRangeError);
    expect(() => vatReturn([due], { '5d': -10000 })).toThrow(MoneyRangeError);
  });

  it('reads booked lines by their account', () => {
    const accounts = {
      expense: { type: 'expense', role: null },
      revenue: { type: 'revenue', role: null },
      input: { type: 'asset', role: 'vat_receivable' },
      due: { type: 'liability', role: 'vat_reverse_charge' },
      payable: { type: 'liability', role: 'vat_payable' },
      payables: { type: 'liability', role: 'payables' },
    } as const;
    // An EU service bought for €100 with 21% reverse charge, and a sale of €200 at 21%.
    const lines = [
      { ref: 'l1', account: accounts.expense, vatCode: 'eu_services', debit: 10000, credit: 0 },
      { ref: 'l2', account: accounts.input, vatCode: 'eu_services', debit: 2100, credit: 0 },
      { ref: 'l3', account: accounts.due, vatCode: 'eu_services', debit: 0, credit: 2100 },
      { ref: 'l4', account: accounts.payables, vatCode: null, debit: 0, credit: 10000 },
      { ref: 'l5', account: accounts.revenue, vatCode: 'nl_high', debit: 0, credit: 20000 },
      { ref: 'l6', account: accounts.payable, vatCode: 'nl_high', debit: 0, credit: 4200 },
      { ref: 'l7', account: accounts.input, vatCode: null, debit: 50, credit: 0 },
      { ref: 'l8', account: accounts.expense, vatCode: null, debit: 999, credit: 0 },
    ] as const;
    const items = lines
      .map((l) =>
        vatItemFromLedgerLine<string | null>(
          { ref: l.ref, vatCode: l.vatCode, debit: l.debit, credit: l.credit },
          l.account,
        ),
      )
      .filter((i): i is VatReturnItem => i !== null);
    expect(items).toHaveLength(6);
    const result = vatReturn(items);
    expect(result.toReview).toEqual([]);
    expect(filled(items)).toEqual({
      '1a': [20000, 4200],
      '4b': [10000, 2100],
      '5a': [null, 6300],
      '5b': [null, 2150],
      '5c': [null, 4150],
      '5g': [null, 4150],
    });
  });

  it('leaves a settlement on the VAT accounts outside the return', () => {
    // Last quarter's €42 due and €21 input VAT cleared, the €21 rest paid from the bank.
    const settlement = [
      { vatCode: 'none', debit: 4200, credit: 0, account: { type: 'liability', role: 'vat_payable' } },
      { vatCode: 'none', debit: 0, credit: 2100, account: { type: 'asset', role: 'vat_receivable' } },
      { vatCode: 'none', debit: 2100, credit: 0, account: { type: 'liability', role: 'vat_reverse_charge' } },
      { vatCode: null, debit: 0, credit: 4200, account: { type: 'asset', role: 'bank' } },
    ] as const;
    const items = settlement.map((l, i) =>
      vatItemFromLedgerLine(
        { ref: `s${i}`, vatCode: l.vatCode, debit: l.debit, credit: l.credit },
        l.account,
      ),
    );
    expect(items).toEqual([null, null, null, null]);
    // Without the code the VAT accounts still count: input VAT booked by hand is input VAT.
    expect(
      vatItemFromLedgerLine(
        { ref: 'x', vatCode: null, debit: 0, credit: 2100 },
        { type: 'asset', role: 'vat_receivable' },
      ),
    ).toMatchObject({ part: 'input_vat', amount: -2100 });
  });

  it('lists turnover booked without a code', () => {
    const item = vatItemFromLedgerLine(
      { ref: 'r', vatCode: null, debit: 0, credit: 500 },
      { type: 'revenue', role: null },
    );
    expect(vatReturn(item ? [item] : []).toReview).toEqual([{ ref: 'r', reason: 'no_code' }]);
  });
});

describe('where a VAT code may stand', () => {
  const at = (
    type: 'asset' | 'liability' | 'equity' | 'revenue' | 'expense',
    role: string | null = null,
  ) => ({
    type,
    role: role as never,
  });
  const chart = {
    '1000': at('asset', 'bank'),
    '1300': at('asset', 'receivables'),
    '1600': at('liability', 'payables'),
    '1990': at('asset', 'suspense'),
    '0100': at('asset'),
    '0500': at('equity'),
    '1500': at('liability', 'vat_payable'),
    '1520': at('asset', 'vat_receivable'),
    '4200': at('expense'),
    '8000': at('revenue'),
  } as const;
  const misfits = (lines: [keyof typeof chart, number, number, VatCode | null][]) =>
    vatLineMisfits(
      lines.map(([code, debit, credit, vatCode]) => ({ code, debit, credit, vatCode })),
      (l) => chart[l.code],
    );

  it('takes a sale, a purchase, VAT paid at customs and private use as they are', () => {
    expect(
      misfits([
        ['1300', 12100, 0, null],
        ['8000', 0, 10000, 'nl_high'],
        ['1500', 0, 2100, 'nl_high'],
      ]),
    ).toEqual([]);
    expect(
      misfits([
        ['4200', 10000, 0, 'nl_high'],
        ['1520', 2100, 0, 'nl_high'],
        ['1600', 0, 12100, null],
      ]),
    ).toEqual([]);
    expect(
      misfits([
        ['0100', 50000, 0, 'nl_high'],
        ['1600', 0, 50000, null],
      ]),
    ).toEqual([]);
    expect(
      misfits([
        ['1520', 2100, 0, 'nl_high'],
        ['1000', 0, 2100, null],
      ]),
    ).toEqual([]);
    expect(
      misfits([
        ['0500', 2100, 0, null],
        ['1500', 0, 2100, 'nl_private_use'],
      ]),
    ).toEqual([]);
  });

  it('holds back a sale’s VAT without its turnover, and a code on the bank or a debt', () => {
    // A sale parked on suspense: VAT due in 1a, its turnover nowhere.
    expect(
      misfits([
        ['1300', 12100, 0, null],
        ['1990', 0, 10000, 'nl_high'],
        ['1500', 0, 2100, 'nl_high'],
      ]),
    ).toEqual([2]);
    // A purchase the owner keeps on suspense on purpose is a purchase like any other.
    expect(
      misfits([
        ['1990', 10000, 0, 'nl_high'],
        ['1520', 2100, 0, 'nl_high'],
        ['1600', 0, 12100, null],
      ]),
    ).toEqual([]);
    // On an asset of its own the base is a purchase's, so the sale's VAT still has no turnover.
    expect(
      misfits([
        ['1300', 12100, 0, null],
        ['0100', 0, 10000, 'nl_high'],
        ['1500', 0, 2100, 'nl_high'],
      ]),
    ).toEqual([2]);
    // A code on the bank or a receivable would count a payment as a purchase's base in 4b.
    expect(
      misfits([
        ['1000', 10000, 0, 'eu_services'],
        ['1300', 0, 10000, null],
      ]),
    ).toEqual([0]);
    expect(
      misfits([
        ['1600', 10000, 0, 'nl_zero'],
        ['1000', 0, 10000, 'none'],
      ]),
    ).toEqual([0]);
  });

  it('takes the bank for the bank whatever type the chart gives it, and counts it nowhere', () => {
    // A bank account's ledger account, whatever its type, is given the bank role by the caller.
    for (const type of ['asset', 'expense', 'revenue', 'liability'] as const) {
      const bank = at(type, 'bank');
      expect(
        vatLineMisfits([{ debit: 10000, credit: 0, vatCode: 'eu_services' as VatCode }], () => bank),
      ).toEqual([0]);
      expect(isPurchaseBaseAccount(bank)).toBe(false);
      for (const vatCode of [null, 'nl_high', 'eu_services'] as const)
        expect(vatItemFromLedgerLine({ ref: 'l1', vatCode, debit: 10000, credit: 0 }, bank)).toBeNull();
    }
    // The same asset without the role is a purchase's base.
    expect(isPurchaseBaseAccount(at('asset'))).toBe(true);
  });

  it('lists a misfit for review in the return and counts it nowhere', () => {
    const report = vatReturn([
      { ref: 'l1', vatCode: 'nl_high', side: 'sale', part: 'base', amount: 0, review: 'unexpected_vat' },
      { ref: 'l2', vatCode: 'nl_high', side: 'sale', part: 'vat_due', amount: 2100 },
    ]);
    expect(report.toReview).toEqual([{ ref: 'l1', reason: 'unexpected_vat' }]);
    expect(report.rubrics.find((r) => r.rubric === '1a')).toMatchObject({ base: 0, vat: 2100, lineCount: 1 });
  });
});

describe('VAT at 21% and 9% that fits what it is on', () => {
  const at = (
    type: 'asset' | 'liability' | 'equity' | 'revenue' | 'expense',
    role: string | null = null,
  ) => ({ type, role: role as never });
  const chart = {
    '1000': at('asset', 'bank'),
    '1300': at('asset', 'receivables'),
    '1600': at('liability', 'payables'),
    '1500': at('liability', 'vat_payable'),
    '1520': at('asset', 'vat_receivable'),
    '4200': at('expense'),
    '8000': at('revenue'),
    '8010': at('revenue'),
  } as const;
  type Row = [keyof typeof chart, number, number, VatCode | null, string?];
  const lines = (rows: Row[]) =>
    rows.map(([code, debit, credit, vatCode, sourceCurrency]) => ({
      code,
      debit,
      credit,
      vatCode,
      sourceCurrency: sourceCurrency ?? null,
    }));
  const sale = (rows: Row[], invoiceLines?: (code: VatCode) => number) =>
    dutchVatMisfits(lines(rows), (l) => chart[l.code], 'sale', invoiceLines);
  const purchase = (rows: Row[]) => dutchVatMisfits(lines(rows), (l) => chart[l.code], 'purchase');

  it('finds a sale at 21% booked without its VAT, or with VAT of another rate', () => {
    // €100 turnover at 21% and €100 receivable: 1a would show €100 and no VAT.
    expect(
      sale([
        ['1300', 10000, 0, null],
        ['8000', 0, 10000, 'nl_high'],
      ]),
    ).toEqual([1]);
    expect(
      sale([
        ['1300', 11050, 0, null],
        ['8000', 0, 10000, 'nl_high'],
        ['1500', 0, 1050, 'nl_high'],
      ]),
    ).toEqual([1]);
    // 9% booked as 21%, and VAT left without a code (the return counts none of it in 1a).
    expect(
      sale([
        ['1300', 12100, 0, null],
        ['8010', 0, 10000, 'nl_low'],
        ['1500', 0, 2100, 'nl_low'],
      ]),
    ).toEqual([1]);
    expect(
      sale([
        ['1300', 12100, 0, null],
        ['8000', 0, 10000, 'nl_high'],
        ['1500', 0, 2100, null],
      ]),
    ).toEqual([1]);
  });

  it('takes a sale whose VAT is its rate, a credit note, and the codes that carry no VAT', () => {
    expect(
      sale([
        ['1300', 12100, 0, null],
        ['8000', 0, 10000, 'nl_high'],
        ['1500', 0, 2100, 'nl_high'],
      ]),
    ).toEqual([]);
    expect(
      sale([
        ['1300', 10900, 0, null],
        ['8010', 0, 10000, 'nl_low'],
        ['1500', 0, 900, 'nl_low'],
      ]),
    ).toEqual([]);
    // A credit note books both the other way round; a cent's rounding fits (€49.99 at 21% is €10.4979).
    expect(
      sale([
        ['8000', 4999, 0, 'nl_high'],
        ['1500', 1050, 0, 'nl_high'],
        ['1300', 0, 6049, null],
      ]),
    ).toEqual([]);
    expect(
      sale([
        ['8000', 4999, 0, 'nl_high'],
        ['1500', 0, 1050, 'nl_high'],
        ['1300', 0, 6049, null],
      ]),
    ).toEqual([0]);
    for (const code of ['nl_zero', 'nl_exempt', 'nl_reverse_charge', 'eu_goods', 'none'] as const)
      expect(
        sale([
          ['1300', 10000, 0, null],
          ['8000', 0, 10000, code],
        ]),
      ).toEqual([]);
  });

  it('allows half a cent for each line rounded on its own, at least a cent', () => {
    // Ten lines of €123.40 at 21% are €25.91 each, €259.10 together; 21% of €1,234.00 is €259.14.
    const perLine: Row[] = [
      ['1300', 149310, 0, null],
      ...Array.from({ length: 10 }, (): Row => ['8000', 0, 12340, 'nl_high']),
      ...Array.from({ length: 10 }, (): Row => ['1500', 0, 2591, 'nl_high']),
    ];
    expect(sale(perLine)).toEqual([]);
    // Booked as one line, the same four cents fit only for an invoice of that many lines.
    const oneLine: Row[] = [
      ['1300', 149310, 0, null],
      ['8000', 0, 123400, 'nl_high'],
      ['1500', 0, 25910, 'nl_high'],
    ];
    expect(sale(oneLine)).toEqual([1]);
    expect(sale(oneLine, (code) => (code === 'nl_high' ? 10 : 0))).toEqual([]);
    expect(sale(oneLine, (code) => (code === 'nl_high' ? 7 : 0))).toEqual([1]);
    // A line converted from another currency adds a cent of its own.
    expect(
      sale([
        ['1300', 12102, 0, null, 'USD'],
        ['8000', 0, 10000, 'nl_high', 'USD'],
        ['1500', 0, 2102, 'nl_high', 'USD'],
      ]),
    ).toEqual([]);
    expect(
      sale([
        ['1300', 12104, 0, null, 'USD'],
        ['8000', 0, 10000, 'nl_high', 'USD'],
        ['1500', 0, 2104, 'nl_high', 'USD'],
      ]),
    ).toEqual([1]);
  });

  it('counts exactly however large the amounts', () => {
    const base = 4_000_000_000_000_000;
    const due = 840_000_000_000_000;
    const big = (vat: number): Row[] => [
      ['1300', base + vat, 0, null],
      ['8000', 0, base, 'nl_high'],
      ['1500', 0, vat, 'nl_high'],
    ];
    expect(sale(big(due))).toEqual([]);
    expect(sale(big(due + 2))).toEqual([1]);
  });

  it('checks a purchase’s input VAT against its base, with input VAT that has no code', () => {
    expect(
      purchase([
        ['4200', 10000, 0, 'nl_high'],
        ['1520', 2000, 0, 'nl_high'],
        ['1600', 0, 12000, null],
      ]),
    ).toEqual([0]);
    expect(
      purchase([
        ['4200', 10000, 0, 'nl_high'],
        ['1520', 2100, 0, null],
        ['1600', 0, 12100, null],
      ]),
    ).toEqual([]);
    expect(
      purchase([
        ['4200', 10000, 0, 'nl_high'],
        ['4200', 10000, 0, 'nl_low'],
        ['1520', 3000, 0, null],
        ['1600', 0, 23000, null],
      ]),
    ).toEqual([]);
    expect(
      purchase([
        ['4200', 10000, 0, 'nl_high'],
        ['4200', 10000, 0, 'nl_low'],
        ['1520', 2100, 0, null],
        ['1600', 0, 22100, null],
      ]),
    ).toEqual([0]);
    // Input VAT that another rate's purchase could hold is nobody's to judge; VAT paid at customs has no base here.
    expect(
      purchase([
        ['4200', 10000, 0, 'nl_high'],
        ['4200', 10000, 0, 'nl_other'],
        ['1520', 500, 0, null],
        ['1600', 0, 20500, null],
      ]),
    ).toEqual([]);
    expect(
      purchase([
        ['1520', 2100, 0, 'nl_high'],
        ['1000', 0, 2100, null],
      ]),
    ).toEqual([]);
    // A sale isn't a purchase, nor a purchase a sale.
    expect(
      purchase([
        ['1300', 10000, 0, null],
        ['8000', 0, 10000, 'nl_high'],
      ]),
    ).toEqual([]);
    expect(
      sale([
        ['4200', 10000, 0, 'nl_high'],
        ['1600', 0, 10000, null],
      ]),
    ).toEqual([]);
  });

  it('counts a line it looks at where its code says, and lists it', () => {
    const report = vatReturn([
      { ref: 'l1', vatCode: 'nl_high', side: 'sale', part: 'base', amount: 10000, look: 'vat_mismatch' },
      { ref: 'l2', vatCode: 'nl_high', side: 'sale', part: 'vat_due', amount: 1050 },
    ]);
    expect(report.toReview).toEqual([{ ref: 'l1', reason: 'vat_mismatch' }]);
    expect(report.rubrics.find((r) => r.rubric === '1a')).toMatchObject({ base: 10000, vat: 1050 });
  });
});

describe('helpers', () => {
  it('knows the EU and the rubric columns', () => {
    expect(isEuCountry('DE')).toBe(true);
    expect(isEuCountry('EL')).toBe(true);
    expect(isEuCountry('GB')).toBe(false);
    expect(isEuCountry(null)).toBe(false);
    expect(rubricColumns('1e')).toEqual({ base: true, vat: false });
    expect(rubricColumns('4a')).toEqual({ base: true, vat: true });
    expect(rubricColumns('5b')).toEqual({ base: false, vat: true });
  });

  it('places a party by its VAT id before its address', () => {
    expect(partyCountry({ vatId: 'BE0000099998', country: 'NL' })).toBe('BE');
    expect(partyCountry({ vatId: 'EL000099998', country: null })).toBe('GR');
    expect(partyCountry({ vatId: '000099991B11', country: 'BE' })).toBe('NL');
    expect(partyCountry({ vatId: '12345', country: 'nl' })).toBe('NL');
    expect(partyCountry({ vatId: null, country: null })).toBeNull();
    expect(vatIdCountry('nl 0000.99991.B11')).toBe('NL');
  });
});

describe('non-purchase roles in the VAT gates', () => {
  const TYPES = ['asset', 'liability', 'equity', 'revenue', 'expense'] as const;

  it('ships all five non-purchase roles in AccountRole (including private_withdrawals and private_deposits)', () => {
    expect([...NON_PURCHASE_ACCOUNT_ROLES]).toEqual([
      'transit',
      'vat_settlement',
      'vpb_payable',
      'private_withdrawals',
      'private_deposits',
    ]);
    for (const role of NON_PURCHASE_ACCOUNT_ROLES) {
      expect((AccountRole.options as readonly string[]).includes(role)).toBe(true);
    }
    expect([...FUTURE_NON_PURCHASE_ROLES]).toEqual([]);
    // The receipts' cash box is never a purchase base either.
    expect([...RECEIPT_NON_PURCHASE_ROLES]).toEqual(['cash']);
    expect([...ALL_NON_PURCHASE_ROLES]).toEqual([
      ...NON_PURCHASE_ACCOUNT_ROLES,
      ...RECEIPT_NON_PURCHASE_ROLES,
    ]);
  });

  it('isPurchaseBaseAccount excludes all five non-purchase roles on every type and keeps today’s rule for receivables, payables and current_account', () => {
    for (const role of ALL_NON_PURCHASE_ROLES) {
      for (const type of TYPES) {
        expect(isPurchaseBaseAccount({ type, role }), `${role} on ${type}`).toBe(false);
      }
    }
    for (const role of ['receivables', 'payables', 'current_account'] as const) {
      expect(isPurchaseBaseAccount({ type: 'asset', role })).toBe(true);
      expect(isPurchaseBaseAccount({ type: 'expense', role })).toBe(true);
      expect(isPurchaseBaseAccount({ type: 'liability', role })).toBe(false);
      expect(isPurchaseBaseAccount({ type: 'equity', role })).toBe(false);
      expect(isPurchaseBaseAccount({ type: 'revenue', role })).toBe(false);
    }
  });

  it('vatItemFromLedgerLine skips coded lines on all five non-purchase roles and keeps today’s rule for existing roles', () => {
    for (const role of ALL_NON_PURCHASE_ROLES) {
      for (const type of ['asset', 'expense', 'liability', 'equity'] as const) {
        expect(
          vatItemFromLedgerLine(
            { ref: 'l1', vatCode: 'eu_services', debit: 10000, credit: 0 },
            { type, role },
          ),
        ).toBeNull();
      }
    }
    for (const role of ['receivables', 'payables', 'current_account'] as const) {
      expect(
        vatItemFromLedgerLine(
          { ref: 'l1', vatCode: 'eu_services', debit: 10000, credit: 0 },
          { type: 'asset', role },
        ),
      ).toMatchObject({ side: 'purchase', part: 'base', amount: 10000 });
      expect(
        vatItemFromLedgerLine(
          { ref: 'l1', vatCode: 'eu_services', debit: 10000, credit: 0 },
          { type: 'expense', role },
        ),
      ).toMatchObject({ side: 'purchase', part: 'base', amount: 10000 });
      expect(
        vatItemFromLedgerLine(
          { ref: 'l1', vatCode: 'eu_services', debit: 10000, credit: 0 },
          { type: 'liability', role },
        ),
      ).toBeNull();
    }
  });

  it('dutchVatMisfits skips all five non-purchase roles as a purchase base and keeps today’s rule for existing roles', () => {
    for (const role of ALL_NON_PURCHASE_ROLES) {
      const acc = { type: 'asset' as const, role };
      expect(
        dutchVatMisfits(
          [
            { vatCode: 'nl_high', debit: 10000, credit: 0 },
            { vatCode: null, debit: 0, credit: 10000 },
          ],
          (l) => (l.debit > 0 ? acc : { type: 'liability', role: 'payables' }),
          'purchase',
        ),
      ).toEqual([]);
    }
    for (const role of ['receivables', 'payables', 'current_account'] as const) {
      expect(
        dutchVatMisfits(
          [
            { vatCode: 'nl_high', debit: 10000, credit: 0 },
            { vatCode: null, debit: 0, credit: 10000 },
          ],
          (l) => (l.debit > 0 ? { type: 'expense', role } : { type: 'asset', role: 'bank' }),
          'purchase',
        ),
      ).toEqual([0]);
    }
  });

  it('vatLineMisfits holds a coded line on every non-purchase role on assets, liabilities and equity', () => {
    const cases: { type: 'asset' | 'liability' | 'equity'; role: string }[] = [
      { type: 'asset', role: 'transit' },
      { type: 'asset', role: 'vat_settlement' },
      { type: 'liability', role: 'vat_settlement' },
      { type: 'liability', role: 'vpb_payable' },
      { type: 'equity', role: 'private_withdrawals' },
      { type: 'equity', role: 'private_deposits' },
    ];
    for (const account of cases) {
      expect(
        vatLineMisfits([{ vatCode: 'eu_services', debit: 10000, credit: 0 }], () => account),
        `${account.role} on ${account.type}`,
      ).toEqual([0]);
    }
    // Existing roles keep today's rule: coded line on asset receivables/current_account or liability payables is flagged,
    // while an expense current_account is allowed.
    expect(
      vatLineMisfits([{ vatCode: 'eu_services', debit: 10000, credit: 0 }], () => ({
        type: 'asset',
        role: 'receivables',
      })),
    ).toEqual([0]);
    expect(
      vatLineMisfits([{ vatCode: 'eu_services', debit: 10000, credit: 0 }], () => ({
        type: 'asset',
        role: 'current_account',
      })),
    ).toEqual([0]);
    expect(
      vatLineMisfits([{ vatCode: 'eu_services', debit: 10000, credit: 0 }], () => ({
        type: 'expense',
        role: 'current_account',
      })),
    ).toEqual([]);
  });
});

describe('draftTouchesVatReturn', () => {
  const accounts = new Map<string, VatAccountFacts>([
    ['1100', { type: 'asset', role: 'bank' }],
    ['1190', { type: 'asset', role: 'transit' }],
    ['1300', { type: 'asset', role: 'receivables' }],
    ['1500', { type: 'liability', role: 'vat_payable' }],
    ['1520', { type: 'asset', role: 'vat_receivable' }],
    ['1530', { type: 'liability', role: 'vat_reverse_charge' }],
    ['1540', { type: 'liability', role: 'vat_settlement' }],
    ['1600', { type: 'liability', role: 'payables' }],
    ['1750', { type: 'liability', role: 'payroll_payable' }],
    ['4000', { type: 'expense', role: 'wages' }],
    ['4220', { type: 'expense', role: null }],
    ['4700', { type: 'expense', role: null }],
    ['4900', { type: 'expense', role: 'bank_costs' }],
    ['8000', { type: 'revenue', role: null }],
    ['8030', { type: 'revenue', role: null }],
    ['8040', { type: 'revenue', role: null }],
  ]);
  const touches = (lines: { code: string; vatCode: VatCode | null }[]) =>
    draftTouchesVatReturn(lines, (l) => accounts.get(l.code));

  it('passes drafts that do not touch the VAT return', () => {
    // Bank fee (nl_exempt or none or uncoded).
    expect(
      touches([
        { code: '4900', vatCode: 'nl_exempt' },
        { code: '1100', vatCode: null },
      ]),
    ).toBe(false);
    expect(
      touches([
        { code: '4900', vatCode: 'none' },
        { code: '1100', vatCode: null },
      ]),
    ).toBe(false);
    expect(
      touches([
        { code: '4900', vatCode: null },
        { code: '1100', vatCode: null },
      ]),
    ).toBe(false);
    // Insurance bill (nl_exempt).
    expect(
      touches([
        { code: '4700', vatCode: 'nl_exempt' },
        { code: '1600', vatCode: null },
      ]),
    ).toBe(false);
    // Exempt business's sale (nl_exempt or none).
    expect(
      touches([
        { code: '8030', vatCode: 'nl_exempt' },
        { code: '1300', vatCode: null },
      ]),
    ).toBe(false);
    expect(
      touches([
        { code: '8030', vatCode: 'none' },
        { code: '1300', vatCode: null },
      ]),
    ).toBe(false);
    // 0% purchase.
    expect(
      touches([
        { code: '4220', vatCode: 'nl_zero' },
        { code: '1600', vatCode: null },
      ]),
    ).toBe(false);
    // Payment against open item.
    expect(
      touches([
        { code: '1600', vatCode: null },
        { code: '1100', vatCode: null },
      ]),
    ).toBe(false);
    // Payroll draft.
    expect(
      touches([
        { code: '4000', vatCode: null },
        { code: '1750', vatCode: null },
      ]),
    ).toBe(false);
    // Own transfer or VAT settlement (vatCode none).
    expect(
      touches([
        { code: '1190', vatCode: 'none' },
        { code: '1100', vatCode: 'none' },
      ]),
    ).toBe(false);
    expect(
      touches([
        { code: '1540', vatCode: 'none' },
        { code: '1100', vatCode: 'none' },
      ]),
    ).toBe(false);
    // Settling earlier VAT on 1500 with vatCode none.
    expect(
      touches([
        { code: '1500', vatCode: 'none' },
        { code: '1100', vatCode: 'none' },
      ]),
    ).toBe(false);
  });

  it('catches drafts that touch the VAT return', () => {
    // 21% purchase (with or without explicit VAT line).
    expect(
      touches([
        { code: '4220', vatCode: 'nl_high' },
        { code: '1520', vatCode: 'nl_high' },
        { code: '1600', vatCode: null },
      ]),
    ).toBe(true);
    // eu_services purchase.
    expect(
      touches([
        { code: '4220', vatCode: 'eu_services' },
        { code: '1520', vatCode: 'eu_services' },
        { code: '1530', vatCode: 'eu_services' },
        { code: '1600', vatCode: null },
      ]),
    ).toBe(true);
    // Learned non_eu_services purchase.
    expect(
      touches([
        { code: '4220', vatCode: 'non_eu_services' },
        { code: '1600', vatCode: null },
      ]),
    ).toBe(true);
    // EU supply, export, 0% sale, reverse-charged sale, sale showing VAT, uncoded revenue.
    expect(
      touches([
        { code: '8040', vatCode: 'eu_services' },
        { code: '1300', vatCode: null },
      ]),
    ).toBe(true);
    expect(
      touches([
        { code: '8000', vatCode: 'non_eu_goods' },
        { code: '1300', vatCode: null },
      ]),
    ).toBe(true);
    expect(
      touches([
        { code: '8000', vatCode: 'nl_zero' },
        { code: '1300', vatCode: null },
      ]),
    ).toBe(true);
    expect(
      touches([
        { code: '8000', vatCode: 'nl_reverse_charge' },
        { code: '1300', vatCode: null },
      ]),
    ).toBe(true);
    expect(
      touches([
        { code: '8000', vatCode: 'nl_high' },
        { code: '1500', vatCode: 'nl_high' },
        { code: '1300', vatCode: null },
      ]),
    ).toBe(true);
    expect(
      touches([
        { code: '8000', vatCode: null },
        { code: '1300', vatCode: null },
      ]),
    ).toBe(true);
    // Standalone input VAT line (e.g. customs import VAT).
    expect(
      touches([
        { code: '1520', vatCode: null },
        { code: '1100', vatCode: null },
      ]),
    ).toBe(true);
  });
});
