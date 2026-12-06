/**
 * The plain booking form's model (Whombat finance.md, “The document page”): a simple invoice's booking read as
 * category, VAT and amount, the lines made again as Whombat drafts them, and anything not simple left to the line
 * editor.
 */
import type { FinanceAccount, FinanceProposal, ProposalLine } from '@whombat/core';
import { proposalLine } from '@whombat/core/finance';
import { describe, expect, it } from 'vitest';
import { categoryAccounts, netOf, plainDraftLines, readPlainDraft, shiftedCode } from './plainDraft';

const acc = (
  code: string,
  type: FinanceAccount['type'],
  role: FinanceAccount['role'] = null,
): Pick<FinanceAccount, 'code' | 'type' | 'role'> => ({ code, type, role });

const CHART = [
  acc('4210', 'expense'),
  acc('4700', 'expense'),
  acc('8000', 'revenue'),
  acc('1300', 'asset', 'receivables'),
  acc('1500', 'liability', 'vat_payable'),
  acc('1520', 'asset', 'vat_receivable'),
  acc('1530', 'liability', 'vat_reverse_charge'),
  acc('1600', 'liability', 'payables'),
  acc('1990', 'asset', 'suspense'),
  acc('4000', 'expense', 'wages'),
];

const party = {
  description: 'Voorbeeld Telecom B.V. · 7781-04',
  counterpartyId: 'fcp_tel',
  documentId: 'fdc_tel',
};
const at21 = { vatCode: 'nl_high' as const, vatRate: '21', vatBase: 4500 };

function purchase(lines: ProposalLine[]): Pick<FinanceProposal, 'kind' | 'lines' | 'bankLineId'> {
  return { kind: 'purchase', bankLineId: null, lines };
}

const telecom = purchase([
  proposalLine('4210', 4500, { ...party, ...at21 }),
  proposalLine('1520', 945, { ...party, ...at21 }),
  proposalLine('1600', -5445, { ...party, itemRef: 'fcp_tel:7781-04' }),
]);

const total = (lines: readonly ProposalLine[]) => ({
  debit: lines.reduce((n, l) => n + l.debit, 0),
  credit: lines.reduce((n, l) => n + l.credit, 0),
});

describe('reading a booking plainly', () => {
  it('reads a purchase as its category, its VAT and its amount with VAT', () => {
    const draft = readPlainDraft(telecom, CHART, '1990');
    expect(draft).toMatchObject({ side: 'purchase', category: '4210', vat: '21', total: 5445 });
    expect(draft?.at).toEqual({ main: 0, item: 2, vat: [1] });
  });

  it('leaves the category to choose while Whombat’s guess waits on suspense, and the VAT while it waits', () => {
    const parked = purchase([
      proposalLine('1990', 4500, {
        ...party,
        vatCode: 'review',
        vatRate: '21',
        vatBase: 4500,
        placeholder: true,
      }),
      proposalLine('1520', 945, { ...party, vatCode: 'review', vatRate: '21', vatBase: 4500 }),
      proposalLine('1600', -5445, { ...party, itemRef: 'fcp_tel:7781-04' }),
    ]);
    expect(readPlainDraft(parked, CHART, '1990')).toMatchObject({ category: '', vat: null });
  });

  it('leaves a booking that isn’t simple to the line editor', () => {
    const twoCategories = purchase([
      proposalLine('4210', 2000, { ...party, ...at21 }),
      proposalLine('4700', 2500, { ...party, vatCode: 'nl_exempt' }),
      proposalLine('1520', 420, { ...party, ...at21 }),
      proposalLine('1600', -4920, { ...party, itemRef: 'fcp_tel:7781-04' }),
    ]);
    expect(readPlainDraft(twoCategories, CHART, '1990')).toBeNull();
    expect(readPlainDraft({ ...telecom, kind: 'credit_note' }, CHART, '1990')).toBeNull();
    expect(readPlainDraft({ ...telecom, bankLineId: 'fbl_1' }, CHART, '1990')).toBeNull();
    const foreign = purchase(
      telecom.lines.map((l) => ({ ...l, sourceCurrency: 'USD', sourceAmount: l.debit || l.credit })),
    );
    expect(readPlainDraft(foreign, CHART, '1990')).toBeNull();
  });

  it('offers only cost categories for a purchase and revenue for a sale, no role’s account', () => {
    expect(categoryAccounts(CHART, 'purchase').map((a) => a.code)).toEqual(['4210', '4700']);
    expect(categoryAccounts(CHART, 'sale').map((a) => a.code)).toEqual(['8000']);
  });
});

describe('booking it again from the plain form', () => {
  const draft = readPlainDraft(telecom, CHART, '1990');
  if (!draft) throw new Error('not plain');

  it('only moves the line to another category when the VAT and amount stay', () => {
    const lines = plainDraftLines(
      telecom,
      draft,
      { category: '4700', vat: '21', total: 5445 },
      CHART,
      'NL',
      'EUR',
    );
    expect(lines?.map((l) => [l.accountCode, l.debit, l.credit])).toEqual([
      ['4700', 4500, 0],
      ['1520', 945, 0],
      ['1600', 0, 5445],
    ]);
  });

  it('splits the amount with VAT again at another rate, keeping the open item', () => {
    const lines = plainDraftLines(
      telecom,
      draft,
      { category: '4210', vat: '9', total: 5445 },
      CHART,
      'NL',
      'EUR',
    );
    const net = netOf(5445, '9');
    expect(lines?.map((l) => [l.accountCode, l.debit, l.credit, l.vatCode])).toEqual([
      ['4210', net, 0, 'nl_low'],
      ['1520', 5445 - net, 0, 'nl_low'],
      ['1600', 0, 5445, null],
    ]);
    expect(lines?.[2]?.itemRef).toBe('fcp_tel:7781-04');
    expect(total(lines ?? [])).toEqual({ debit: 5445, credit: 5445 });
  });

  it('books the whole amount as cost without VAT, and drops the VAT line', () => {
    const lines = plainDraftLines(
      telecom,
      draft,
      { category: '4210', vat: 'none', total: 6000 },
      CHART,
      'NL',
      'EUR',
    );
    expect(lines?.map((l) => [l.accountCode, l.debit, l.credit, l.vatCode])).toEqual([
      ['4210', 6000, 0, 'none'],
      ['1600', 0, 6000, null],
    ]);
  });

  it('charges the VAT to the owner when it is shifted, with the code for where the supplier is', () => {
    const lines = plainDraftLines(
      telecom,
      draft,
      { category: '4210', vat: 'shifted', total: 5445 },
      CHART,
      'DE',
      'EUR',
    );
    expect(lines?.[0]).toMatchObject({ accountCode: '4210', debit: 5445, vatCode: 'eu_services' });
    // The VAT due and the VAT to claim back come in beside it, at 21 %, and balance each other.
    const pair = (lines ?? []).filter((l) => l.accountCode === '1520' || l.accountCode === '1530');
    expect(pair.map((l) => l.debit + l.credit)).toEqual([1143, 1143]);
    expect(lines?.at(-1)).toMatchObject({ accountCode: '1600', credit: 5445 });
    expect(total(lines ?? []).debit).toBe(total(lines ?? []).credit);
    expect(shiftedCode('NL')).toBe('nl_reverse_charge');
    expect(shiftedCode('US')).toBe('non_eu_services');
  });

  it('can’t save without a category, a VAT choice or an amount', () => {
    expect(
      plainDraftLines(telecom, draft, { category: '', vat: '21', total: 5445 }, CHART, 'NL', 'EUR'),
    ).toBeNull();
    expect(
      plainDraftLines(telecom, draft, { category: '4210', vat: null, total: 5445 }, CHART, 'NL', 'EUR'),
    ).toBeNull();
    expect(
      plainDraftLines(telecom, draft, { category: '4210', vat: '21', total: 0 }, CHART, 'NL', 'EUR'),
    ).toBeNull();
  });

  it('books a sale the other way round: revenue and VAT to pay credited, the customer’s amount debited', () => {
    const sale = {
      kind: 'sales' as const,
      bankLineId: null,
      lines: [
        proposalLine('1300', 12100, { ...party, itemRef: 'fcp_c:2027-01' }),
        proposalLine('8000', -10000, { ...party, vatCode: 'nl_high', vatRate: '21', vatBase: 10000 }),
        proposalLine('1500', -2100, { ...party, vatCode: 'nl_high', vatRate: '21', vatBase: 10000 }),
      ],
    };
    const read = readPlainDraft(sale, CHART, '1990');
    expect(read).toMatchObject({ side: 'sale', category: '8000', vat: '21', total: 12100 });
    if (!read) return;
    const lines = plainDraftLines(
      sale,
      read,
      { category: '8000', vat: '0', total: 12100 },
      CHART,
      null,
      'EUR',
    );
    expect(lines?.map((l) => [l.accountCode, l.debit, l.credit, l.vatCode])).toEqual([
      ['8000', 0, 12100, 'nl_zero'],
      ['1300', 12100, 0, null],
    ]);
  });
});
