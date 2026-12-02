import type { ProposalLine } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { linesWithVat } from './set-vat';

const line = (accountCode: string, debit: number, credit: number, extra: Partial<ProposalLine> = {}) =>
  ({
    accountCode,
    debit,
    credit,
    description: '',
    vatCode: null,
    vatRate: null,
    vatBase: null,
    sourceCurrency: null,
    sourceAmount: null,
    fxRate: null,
    fxSource: null,
    counterpartyId: null,
    itemRef: null,
    documentId: 'fdc_1',
    bankLineId: null,
    ...extra,
  }) as ProposalLine;

const onVat = (l: ProposalLine) => l.accountCode === '1520' || l.accountCode === '1500';
const brief = (lines: readonly ProposalLine[]) =>
  lines.map((l) => [l.accountCode, l.debit, l.credit, l.vatCode]);

/** A purchase at 21%: the cost, its VAT, and what is owed to the supplier. */
const purchase = [
  line('4220', 10_000, 0, { vatCode: 'nl_high', vatRate: '21', vatBase: 10_000 }),
  line('1520', 2_100, 0, { vatCode: 'nl_high', vatRate: '21', vatBase: 10_000 }),
  line('1600', 0, 12_100, { itemRef: 'fcp_1:2027001' }),
];

describe('linesWithVat', () => {
  it('folds the VAT into the cost when the code charges none, so the entry still balances', () => {
    const out = linesWithVat(purchase, 0, 'none', onVat);
    expect(out.ok && brief(out.lines)).toEqual([
      ['4220', 12_100, 0, 'none'],
      ['1600', 0, 12_100, null],
    ]);
    // Everything else the line said stays: its document, its counterparty's item.
    expect(out.ok && out.lines[1]?.itemRef).toBe('fcp_1:2027001');
    expect(out.ok && out.lines[0]?.documentId).toBe('fdc_1');
  });

  it('takes only its own VAT line when another cost has the same base and rate', () => {
    const two = [
      line('4220', 10_000, 0, { vatCode: 'nl_high', vatRate: '21', vatBase: 10_000 }),
      line('4300', 10_000, 0, { vatCode: 'nl_high', vatRate: '21', vatBase: 10_000 }),
      line('1520', 2_100, 0, { vatCode: 'nl_high', vatRate: '21', vatBase: 10_000 }),
      line('1520', 2_100, 0, { vatCode: 'nl_high', vatRate: '21', vatBase: 10_000 }),
      line('1600', 0, 24_200),
    ];
    const out = linesWithVat(two, 1, 'none', onVat);
    expect(out.ok && brief(out.lines)).toEqual([
      ['4220', 10_000, 0, 'nl_high'],
      ['4300', 12_100, 0, 'none'],
      ['1520', 2_100, 0, 'nl_high'],
      ['1600', 0, 24_200, null],
    ]);
    // When the VAT lines don't pair up with the costs one to one, it can't tell which is whose.
    expect(linesWithVat(two.slice(0, 3), 0, 'none', onVat)).toEqual({ ok: false, refusal: 'ambiguous' });
  });

  it('folds a sale’s VAT into its turnover the same way', () => {
    const sale = [
      line('1300', 12_100, 0),
      line('8000', 0, 10_000, { vatCode: 'nl_high', vatRate: '21', vatBase: 10_000 }),
      line('1500', 0, 2_100, { vatCode: 'nl_high', vatRate: '21', vatBase: 10_000 }),
    ];
    const out = linesWithVat(sale, 1, 'nl_exempt', onVat);
    expect(out.ok && brief(out.lines)).toEqual([
      ['1300', 12_100, 0, null],
      ['8000', 0, 12_100, 'nl_exempt'],
    ]);
  });

  it('gives the VAT line the same code when the rate stays', () => {
    const review = purchase.map((l, i) => (i < 2 ? { ...l, vatCode: 'review' as const } : l));
    const out = linesWithVat(review, 0, 'nl_high', onVat);
    expect(out.ok && brief(out.lines)).toEqual([
      ['4220', 10_000, 0, 'nl_high'],
      ['1520', 2_100, 0, 'nl_high'],
      ['1600', 0, 12_100, null],
    ]);
  });

  it('sets the code on a line without VAT beside it', () => {
    const bank = [line('4900', 1_500, 0), line('1100', 0, 1_500)];
    const out = linesWithVat(bank, 0, 'none', onVat);
    expect(out.ok && brief(out.lines)).toEqual([
      ['4900', 1_500, 0, 'none'],
      ['1100', 0, 1_500, null],
    ]);
  });

  it('refuses another rate while VAT is booked beside the line, and a change that changes nothing', () => {
    expect(linesWithVat(purchase, 0, 'nl_low', onVat)).toEqual({ ok: false, refusal: 'rate' });
    expect(linesWithVat(purchase, 0, 'nl_high', onVat)).toEqual({ ok: false, refusal: 'unchanged' });
  });

  it('refuses to fold VAT when there is no line to fold it into', () => {
    const alone = [
      line('1520', 2_100, 0, { vatCode: 'nl_high', vatRate: '21', vatBase: 10_000 }),
      line('1100', 0, 2_100),
    ];
    const vatOnly = [...alone, line('1520', 0, 0, { vatCode: 'nl_high', vatRate: '21', vatBase: 10_000 })];
    expect(linesWithVat(vatOnly, 0, 'none', onVat)).toEqual({ ok: false, refusal: 'unbalanced' });
  });
});
