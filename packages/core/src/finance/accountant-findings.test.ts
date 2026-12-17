import { describe, expect, it } from 'vitest';
import type { AccountantFactValue } from '../domain/finance-accountant';
import {
  type AccountantFindingFile,
  type AccountantFindingGroup,
  type AccountantVatBooks,
  accountantAnnualFindings,
  accountantCorporateTaxFindings,
  accountantDividendFindings,
  accountantMarked,
  accountantVatFindings,
} from './accountant-findings';

const eur = (amount: number): AccountantFactValue => ({ type: 'amount', amount, currency: 'EUR' });
const text = (t: string): AccountantFactValue => ({ type: 'text', text: t });

function file(
  id: string,
  over: Partial<AccountantFindingFile> = {},
  facts: Record<string, AccountantFactValue> = {},
) {
  return {
    id,
    kind: 'vat_return',
    role: 'main',
    supersededBy: null,
    reference: null,
    stampedAt: null,
    addedAt: '2026-11-01T10:00:00.000Z',
    facts: new Map(Object.entries(facts)),
    ...over,
  } satisfies AccountantFindingFile;
}

function group(
  files: AccountantFindingFile[],
  over: Partial<AccountantFindingGroup> = {},
): AccountantFindingGroup {
  return {
    id: 'fag_one',
    groupKey: 'vat:2026-Q3',
    topic: 'vat',
    period: { from: '2026-07-01', to: '2026-09-30' },
    periodKey: '2026-Q3',
    fiscalYear: 2026,
    mainFileId: files[0]?.id ?? null,
    files,
    ...over,
  };
}

const ret = file(
  'ret',
  {},
  { 'vat.1a.base': eur(1_000_000), 'vat.1a.vat': eur(210_000), 'vat.5g.vat': eur(210_000) },
);
const books = (over: Partial<AccountantVatBooks> = {}): AccountantVatBooks => ({
  rubrics: [
    { rubric: '1a', base: 1_000_050, vat: 210_010, baseWhole: 10_000, vatWhole: 2_100 },
    { rubric: '5g', base: null, vat: 210_010, baseWhole: null, vatWhole: 2_100 },
  ],
  reference: [],
  filed: false,
  currency: 'EUR',
  ...over,
});

describe('VAT', () => {
  it('compares the boxes in whole euros, and offers the return as the figures Reports compares with', () => {
    const found = accountantVatFindings('fad_a', group([ret]), books());
    expect(found.map((f) => f.kind)).toEqual(['vat_reference_missing', 'return_without_receipt']);
    const missing = found[0];
    expect(missing).toMatchObject({
      key: 'vat_reference_missing:2026-Q3',
      suggestion: 'use_reference_vat',
      theirs: 210_000,
    });
    expect(missing?.ours).toBeNull();
  });

  it('finds the boxes that differ', () => {
    const found = accountantVatFindings(
      'fad_a',
      group([ret]),
      books({
        rubrics: [
          { rubric: '1a', base: 1_100_000, vat: 231_000, baseWhole: 11_000, vatWhole: 2_310 },
          { rubric: '5g', base: null, vat: 231_000, baseWhole: null, vatWhole: 2_310 },
        ],
        reference: [
          { rubric: '1a', base: 1_000_000, vat: 210_000 },
          { rubric: '5g', base: null, vat: 210_000 },
        ],
      }),
    );
    const differs = found.find((f) => f.kind === 'vat_differs');
    expect(differs).toMatchObject({ ours: 231_000, theirs: 210_000, difference: -21_000, suggestion: null });
    expect(differs?.rows.map((r) => r.key)).toEqual(['vat.1a.base', 'vat.1a.vat', 'vat.5g.vat']);
    expect(found.some((f) => f.kind === 'vat_reference_missing')).toBe(false);
  });

  it('takes a correction’s boxes and new total over the return’s, and shows the correction', () => {
    const corr = file(
      'corr',
      { kind: 'vat_correction' },
      {
        'vat.1a.vat': eur(231_000),
        'vatcorr.total_old': eur(210_000),
        'vatcorr.total_new': eur(231_000),
        'vatcorr.difference': eur(21_000),
      },
    );
    const found = accountantVatFindings('fad_a', group([ret, corr]), books());
    expect(found.find((f) => f.kind === 'vat_differs')?.theirs).toBe(231_000);
    expect(found.find((f) => f.kind === 'vat_correction')).toMatchObject({
      theirs: 231_000,
      fileIds: ['corr'],
    });
  });

  it('offers to mark a period filed the gateway accepted, and names a refusal with nothing accepted', () => {
    const accepted = file(
      'rcpt',
      { kind: 'submission_receipt', role: 'evidence' },
      {
        'submission.status': text('accepted'),
        'submission.at': text('2026-10-20T09:00:00Z'),
      },
    );
    const same = books({
      reference: [
        { rubric: '1a', base: 1_000_000, vat: 210_000 },
        { rubric: '5g', base: null, vat: 210_000 },
      ],
    });
    const found = accountantVatFindings('fad_a', group([ret, accepted]), same);
    expect(found.map((f) => f.kind)).toEqual(['vat_not_marked_filed']);
    expect(found[0]?.suggestion).toBe('mark_vat_filed');
    expect(accountantVatFindings('fad_a', group([ret, accepted]), { ...same, filed: true })).toEqual([]);

    const refused = file(
      'no',
      { kind: 'submission_receipt', role: 'evidence' },
      { 'submission.status': text('refused') },
    );
    expect(accountantVatFindings('fad_a', group([ret, refused]), same).map((f) => f.kind)).toEqual([
      'vat_rejected',
    ]);
    // A receipt without its return.
    const lone = accountantVatFindings('fad_a', group([accepted], { mainFileId: null }), same);
    expect(lone.map((f) => f.kind)).toEqual(['receipt_without_return']);
  });
});

describe('annual accounts, corporate and dividend tax', () => {
  const accounts = file(
    'acc',
    { kind: 'annual_accounts' },
    {
      'annual.assets': eur(5_000_000),
      'annual.equity': eur(2_000_000),
      'annual.liabilities': eur(3_000_000),
    },
  );
  const annual = group([accounts], {
    groupKey: 'annual_accounts:2025',
    topic: 'annual_accounts',
    period: null,
    periodKey: null,
    fiscalYear: 2025,
  });

  it('compares the totals at the year’s end with a euro’s room, and asks for the day they were adopted', () => {
    const close = { assets: 5_000_040, liabilities: 3_000_000, equity: 2_000_040, result: 100 };
    const fine = accountantAnnualFindings('fad_a', annual, {
      closing: close,
      opening: null,
      currency: 'EUR',
    });
    expect(fine.map((f) => f.kind)).toEqual(['annual_not_adopted']);
    const off = accountantAnnualFindings('fad_a', annual, {
      closing: { ...close, equity: 1_900_000 },
      opening: null,
      currency: 'EUR',
    });
    expect(off.find((f) => f.kind === 'annual_differs')).toMatchObject({
      ours: 1_900_000,
      theirs: 2_000_000,
    });
  });

  it('offers the corporate tax as the year’s tax bill, not a refund', () => {
    const vpb = file('vpb', { kind: 'corporate_tax_return' }, { 'vpb.tax': eur(450_000) });
    const g = group([vpb], {
      groupKey: 'corporate_tax:2025',
      topic: 'corporate_tax',
      period: null,
      periodKey: null,
      fiscalYear: 2025,
    });
    const books = { assessment: null, result: 2_500_000, canAssess: true, currency: 'EUR' };
    expect(accountantCorporateTaxFindings('fad_a', g, books)[0]).toMatchObject({
      kind: 'corporate_tax_differs',
      suggestion: 'add_tax_assessment',
      theirs: 450_000,
    });
    expect(accountantCorporateTaxFindings('fad_a', g, { ...books, assessment: 450_000 })).toEqual([]);
    const refund = file('r', { kind: 'corporate_tax_return' }, { 'vpb.tax': eur(-1_000) });
    expect(
      accountantCorporateTaxFindings('fad_a', { ...g, files: [refund], mainFileId: 'r' }, books)[0]
        ?.suggestion,
    ).toBeNull();
  });

  it('compares a dividend with the year-end checklist', () => {
    const div = file(
      'div',
      { kind: 'dividend_tax_return' },
      {
        'div.dividend': eur(1_000_000),
        'div.made_available_on': { type: 'date', date: '2026-05-01' },
      },
    );
    const g = group([div], {
      groupKey: 'dividend_tax:2026-05-01',
      topic: 'dividend_tax',
      period: null,
      periodKey: null,
      fiscalYear: 2026,
    });
    const none = accountantDividendFindings('fad_a', g, { answer: null, canAnswer: true, currency: 'EUR' });
    expect(none[0]).toMatchObject({ kind: 'dividend_answer_missing', suggestion: 'save_dividend_answer' });
    const other = accountantDividendFindings('fad_a', g, {
      answer: { dividend: true, date: '2026-05-01', amount: 900_000 },
      canAnswer: true,
      currency: 'EUR',
    });
    expect(other[0]?.kind).toBe('dividend_differs');
    const same = { dividend: true, date: '2026-05-01', amount: 1_000_000 };
    expect(
      accountantDividendFindings('fad_a', g, { answer: same, canAnswer: true, currency: 'EUR' }),
    ).toEqual([]);
  });
});

describe('the owner’s marks', () => {
  it('keeps a dismissal while the figures hold and opens the finding again when they move', () => {
    const [f] = accountantVatFindings('fad_a', group([ret]), books());
    if (!f) throw new Error('no finding');
    const mark = { key: f.key, state: 'dismissed' as const, ours: f.ours, theirs: f.theirs };
    expect(accountantMarked([f], [mark])[0]?.state).toBe('dismissed');
    expect(accountantMarked([{ ...f, theirs: 1 }], [mark])[0]?.state).toBe('open');
  });
});
