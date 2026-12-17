import { describe, expect, it } from 'vitest';
import type { AccountantFactValue } from '../domain/finance-accountant';
import {
  type AccountantFindingFile,
  type AccountantFindingGroup,
  type AccountantVatBooks,
  accountantAnnualFindings,
  accountantCorporateTax,
  accountantCorporateTaxFindings,
  accountantDividend,
  accountantDividendBankFindings,
  accountantDividendFindings,
  accountantDividendTaxPeriod,
  accountantMarked,
  accountantMinutesAdopt,
  accountantVatBoxes,
  accountantVatFindings,
  DIVIDEND_TAX_GRACE_DAYS,
  dividendTaxBusinessRsins,
  dividendTaxDueDay,
  dividendTaxPaymentsByMonth,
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
    // The books' figure less the accountant's, as Finance's other comparisons with the accountant.
    expect(differs).toMatchObject({ ours: 231_000, theirs: 210_000, difference: 21_000, suggestion: null });
    expect(differs?.rows.find((r) => r.key === 'vat.1a.vat')?.difference).toBe(21_000);
    expect(differs?.rows.map((r) => r.key)).toEqual(['vat.1a.base', 'vat.1a.vat', 'vat.5g.vat']);
    expect(found.some((f) => f.kind === 'vat_reference_missing')).toBe(false);
  });

  it('counts a box a filed return leaves out as 0 when matching the kept figures', () => {
    const filedRet = { ...ret, readSource: 'xbrl' as const };
    const found = accountantVatFindings(
      'fad_a',
      group([filedRet]),
      books({
        reference: [
          { rubric: '1a', base: 1_000_000, vat: 210_000 },
          { rubric: '1b', base: 0, vat: null },
          { rubric: '5g', base: null, vat: 210_000 },
        ],
      }),
    );
    expect(found.some((f) => f.kind === 'vat_reference_missing')).toBe(false);
  });

  it('leaves out of a filed return’s comparison the boxes it has no concept for', () => {
    const filedRet = file(
      'filed',
      { readSource: 'xbrl' },
      {
        'vat.1a.base': eur(1_000_000),
        'vat.1a.vat': eur(210_000),
        'vat.5a.vat': eur(210_000),
        'vat.5b.vat': eur(50_000),
        'vat.5g.vat': eur(160_000),
      },
    );
    const matching = books({
      rubrics: [
        { rubric: '1a', base: 1_000_000, vat: 210_000, baseWhole: 10_000, vatWhole: 2_100 },
        { rubric: '5a', base: null, vat: 210_000, baseWhole: null, vatWhole: 2_100 },
        { rubric: '5b', base: null, vat: 50_000, baseWhole: null, vatWhole: 500 },
        { rubric: '5c', base: null, vat: 160_000, baseWhole: null, vatWhole: 1_600 },
        { rubric: '5g', base: null, vat: 160_000, baseWhole: null, vatWhole: 1_600 },
      ],
      reference: [
        { rubric: '1a', base: 1_000_000, vat: 210_000 },
        { rubric: '5a', base: null, vat: 210_000 },
        { rubric: '5b', base: null, vat: 50_000 },
        { rubric: '5c', base: null, vat: 160_000 },
        { rubric: '5g', base: null, vat: 160_000 },
      ],
    });
    const found = accountantVatFindings('fad_a', group([filedRet]), matching);
    expect(found.filter((f) => f.kind === 'vat_differs' || f.kind === 'vat_reference_missing')).toEqual([]);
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

  it('counts a box a filed return leaves out as nil, and a print’s missing box as unknown', () => {
    const withExport = books({
      rubrics: [
        { rubric: '1a', base: 1_000_000, vat: 210_000, baseWhole: 10_000, vatWhole: 2_100 },
        { rubric: '1e', base: 50_000, vat: null, baseWhole: 500, vatWhole: null },
        { rubric: '5g', base: null, vat: 210_000, baseWhole: null, vatWhole: 2_100 },
      ],
    });
    const filed = { ...ret, readSource: 'xbrl' as const };
    const differs = accountantVatFindings('fad_a', group([filed]), withExport).find(
      (f) => f.kind === 'vat_differs',
    );
    expect(differs?.rows.find((r) => r.key === 'vat.1e.base')).toMatchObject({
      ours: 50_000,
      theirs: 0,
      difference: 50_000,
    });
    const print = { ...ret, readSource: 'text' as const };
    expect(
      accountantVatFindings('fad_a', group([print]), withExport).some((f) => f.kind === 'vat_differs'),
    ).toBe(false);
  });

  it('takes a correction with its receipt as a filing with its receipt', () => {
    const corr = file(
      'corr',
      { kind: 'vat_correction' },
      { 'vatcorr.total_old': eur(210_000), 'vatcorr.total_new': eur(231_000) },
    );
    const rcpt = file(
      'rcpt',
      { kind: 'submission_receipt', role: 'evidence', readSource: 'digipoort' },
      { 'submission.status': text('accepted') },
    );
    const found = accountantVatFindings('fad_a', group([corr, rcpt], { mainFileId: null }), books());
    expect(found.map((f) => f.kind)).not.toContain('receipt_without_return');
    expect(found.find((f) => f.kind === 'vat_correction')?.rows.at(-1)?.theirs).toBe(21_000);
  });

  it('offers to mark a period filed the gateway accepted, and names a refusal with nothing accepted', () => {
    const accepted = file(
      'rcpt',
      { kind: 'submission_receipt', role: 'evidence', readSource: 'digipoort' },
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
    // A status read from a print or by AI says so, but marks nothing filed.
    for (const readSource of ['ai', 'text'] as const) {
      const read = { ...accepted, readSource };
      expect(accountantVatFindings('fad_a', group([ret, read]), same)[0]?.suggestion).toBeNull();
    }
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

  it('compares a return known only from its print, and not a print beside its filed return', () => {
    const print = { ...ret, id: 'print', role: 'copy' as const, readSource: 'text' as const };
    const accepted = file(
      'rcpt',
      { kind: 'submission_receipt', role: 'evidence', readSource: 'digipoort' },
      { 'submission.status': text('accepted'), 'submission.at': text('2026-10-20T09:00:00Z') },
    );
    const found = accountantVatFindings('fad_a', group([print, accepted]), books());
    expect(found.map((f) => f.kind)).toEqual(['vat_reference_missing', 'vat_not_marked_filed']);
    const otherPrint = file('other', { role: 'copy', readSource: 'text' }, { 'vat.5g.vat': eur(999_900) });
    const beside = accountantVatFindings('fad_a', group([ret, otherPrint]), books());
    expect(beside.find((f) => f.kind === 'vat_reference_missing')?.theirs).toBe(210_000);
  });

  it('names a correction’s refusal that came after the return was accepted', () => {
    const answer = (id: string, status: string, at: string) =>
      file(
        id,
        { kind: 'submission_receipt', role: 'evidence', readSource: 'digipoort' },
        { 'submission.status': text(status), 'submission.at': text(at) },
      );
    const corr = file('corr', { kind: 'vat_correction' }, { 'vatcorr.total_new': eur(231_000) });
    const accepted = answer('yes', 'accepted', '2026-10-20T09:00:00Z');
    const refused = answer('no', 'refused', '2026-11-02T09:00:00+01:00');
    const kinds = (files: AccountantFindingFile[]) =>
      accountantVatFindings('fad_a', group(files), books()).map((f) => f.kind);
    const found = accountantVatFindings('fad_a', group([ret, corr, accepted, refused]), books());
    expect(found.find((f) => f.kind === 'vat_rejected')?.fileIds).toEqual(['no']);
    // Without a correction the accepted return ends it; a refusal before the acceptance was answered by it.
    expect(kinds([ret, accepted, refused])).not.toContain('vat_rejected');
    const before = answer('no', 'refused', '2026-10-19T09:00:00Z');
    expect(kinds([ret, corr, accepted, before])).not.toContain('vat_rejected');
    // Only its own later time makes a refusal later, never being added later.
    const added = { addedAt: '2026-11-05T10:00:00.000Z' };
    const sameTime = { ...answer('no', 'refused', '2026-10-20T11:00:00+02:00'), ...added };
    expect(kinds([ret, corr, accepted, sameTime])).not.toContain('vat_rejected');
    const untimed = file(
      'no',
      { kind: 'submission_receipt', role: 'evidence', readSource: 'digipoort', ...added },
      { 'submission.status': text('refused') },
    );
    expect(kinds([ret, corr, accepted, untimed])).not.toContain('vat_rejected');
    // Nor is a refusal known to come after an acceptance that names no time.
    const acceptedUntimed = file(
      'yes',
      { kind: 'submission_receipt', role: 'evidence', readSource: 'text' },
      { 'submission.status': text('accepted') },
    );
    expect(kinds([ret, corr, acceptedUntimed, refused])).not.toContain('vat_rejected');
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
      difference: -100_000,
    });
    // Minutes are a filing of their own: the server says whether they adopt this year's accounts.
    expect(
      accountantAnnualFindings('fad_a', annual, {
        closing: close,
        opening: null,
        adoptedInMinutes: true,
        currency: 'EUR',
      }),
    ).toEqual([]);
    // A year that ended before the books start isn't asked for; its closing is still compared with the opening.
    const before = accountantAnnualFindings('fad_a', annual, {
      closing: null,
      opening: { ...close, equity: 1_900_000 },
      endedBeforeBooks: true,
      currency: 'EUR',
    });
    expect(before.map((f) => f.kind)).toEqual(['opening_differs']);
  });

  it('asks for the adoption of the full accounts when the published accounts’ filed version leads the year', () => {
    const published = file('pub', { kind: 'annual_accounts_public', readSource: 'xbrl' });
    const fullPrint = { ...accounts, role: 'copy' as const };
    const year = { ...annual, files: [published, fullPrint], mainFileId: 'pub' };
    const asked = accountantAnnualFindings('fad_a', year, { closing: null, opening: null, currency: 'EUR' });
    expect(asked.find((f) => f.kind === 'annual_not_adopted')?.fileIds).toEqual(['acc']);
    // Only the published accounts, or a full print replaced by a newer one: nothing to adopt here.
    const alone = { ...annual, files: [published], mainFileId: 'pub' };
    expect(
      accountantAnnualFindings('fad_a', alone, { closing: null, opening: null, currency: 'EUR' }),
    ).toEqual([]);
    const replaced = { ...year, files: [published, { ...fullPrint, supersededBy: 'other' }] };
    expect(
      accountantAnnualFindings('fad_a', replaced, { closing: null, opening: null, currency: 'EUR' }),
    ).toEqual([]);
    // A year that ended before the books start still isn't asked for.
    expect(
      accountantAnnualFindings('fad_a', year, {
        closing: null,
        opening: null,
        endedBeforeBooks: true,
        currency: 'EUR',
      }),
    ).toEqual([]);
  });

  it('finds the minutes that adopt a year’s accounts by what they say, else by their year', () => {
    const facts = (of?: string) => new Map(of ? [['minutes.adopts_accounts_of', text(of)]] : []);
    expect(accountantMinutesAdopt([{ fiscalYear: 2026, facts: facts('jaarrekening 2025') }], 2025)).toBe(
      true,
    );
    expect(accountantMinutesAdopt([{ fiscalYear: 2025, facts: facts('2024') }], 2025)).toBe(false);
    expect(accountantMinutesAdopt([{ fiscalYear: 2025, facts: facts() }], 2025)).toBe(true);
    expect(accountantMinutesAdopt([{ fiscalYear: 2026, facts: facts() }], 2025)).toBe(false);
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
    // A loss year owes nothing, so with no bill recorded nothing differs.
    const none = file('n', { kind: 'corporate_tax_return' }, { 'vpb.tax': eur(0) });
    expect(accountantCorporateTaxFindings('fad_a', { ...g, files: [none], mainFileId: 'n' }, books)).toEqual(
      [],
    );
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

  it('computes the dividend tax due day one month after made-available, clamping month ends', () => {
    expect(dividendTaxDueDay('2026-05-15')).toBe('2026-06-15');
    expect(dividendTaxDueDay('2026-12-15')).toBe('2027-01-15');
    expect(dividendTaxDueDay('2026-01-31')).toBe('2026-02-28');
    expect(dividendTaxDueDay('2024-01-31')).toBe('2024-02-29');
    expect(dividendTaxDueDay('2026-03-31')).toBe('2026-04-30');
  });

  it('extracts a business’s known RSINs from its Dutch VAT numbers, skipping sole traders and fiscal unity vatId', () => {
    expect(
      dividendTaxBusinessRsins({ formKind: 'bv', vatFiling: 'returns', vatId: 'NL123456782B01' }),
    ).toEqual(new Set(['123456782']));
    expect(
      dividendTaxBusinessRsins({
        formKind: 'bv',
        vatFiling: null,
        vatId: null,
        vatTaxNumber: '234567892B01',
      }),
    ).toEqual(new Set(['234567892']));
    // Under a VAT fiscal unity, vatId belongs to the unity; a distinct vatTaxNumber still names the entity.
    expect(
      dividendTaxBusinessRsins({
        formKind: 'bv',
        vatFiling: 'unity',
        vatId: 'NL800000018B01',
        vatTaxNumber: 'NL123456782B01',
      }),
    ).toEqual(new Set(['123456782']));
    expect(
      dividendTaxBusinessRsins({
        formKind: 'bv',
        vatFiling: 'unity',
        vatId: 'NL800000018B01',
        vatTaxNumber: 'NL800000018B01',
      }),
    ).toEqual(new Set());
    // Sole trader: never treat the VAT tax number (BSN) as an RSIN.
    expect(
      dividendTaxBusinessRsins({
        formKind: 'eenmanszaak',
        vatFiling: 'returns',
        vatId: 'NL123456782B01',
        vatTaxNumber: '123456782B01',
      }),
    ).toEqual(new Set());
    // Digits that fail the eleven check are not RSINs.
    expect(dividendTaxBusinessRsins({ formKind: 'bv', vatId: 'NL000077766B01' })).toEqual(new Set());
  });

  it('sums net dividend tax bank payments per month, subtracts returned lines, and checks RSIN when known', () => {
    const lines = [
      {
        id: 'fbn_1',
        bookingDate: '2026-05-20',
        amount: -200_000,
        currency: 'EUR',
        counterpartyIban: 'NL04 RABO 0200 1818 90',
        description: 'Aangifte 123456782DIB26051001',
      },
      {
        id: 'fbn_2',
        bookingDate: '2026-06-10',
        amount: -400_000,
        currency: 'EUR',
        counterpartyIban: 'nl26-ingb.0000 4412-90',
        description: 'Dividendbelasting',
        endToEndId: '123456782DIB20260502',
      },
      // Incoming (returned/bounced) line from a dividend tax account naming the same month subtracts from paid.
      {
        id: 'fbn_in',
        bookingDate: '2026-06-12',
        amount: 100_000,
        currency: 'EUR',
        counterpartyIban: 'NL04RABO0200181890',
        description: 'Terugboeking 123456782DIB26051001',
      },
      // Another business's RSIN: counted only when the business's RSIN is unknown.
      {
        id: 'fbn_other_rsin',
        bookingDate: '2026-06-05',
        amount: -75_000,
        currency: 'EUR',
        counterpartyIban: 'NL04RABO0200181890',
        description: '234567892DIB26051001',
      },
      // Incoming line naming another RSIN is also ignored when the business's RSIN is known.
      {
        id: 'fbn_other_rsin_in',
        bookingDate: '2026-06-06',
        amount: 25_000,
        currency: 'EUR',
        counterpartyIban: 'NL04RABO0200181890',
        description: '234567892DIB26051001',
      },
      // Wrong currency is ignored.
      {
        id: 'fbn_usd',
        bookingDate: '2026-06-05',
        amount: -50_000,
        currency: 'USD',
        counterpartyIban: 'NL04RABO0200181890',
        description: '123456782DIB26051003',
      },
      // Wrong IBAN (not a dividend tax account) is ignored.
      {
        id: 'fbn_other_iban',
        bookingDate: '2026-06-05',
        amount: -50_000,
        currency: 'EUR',
        counterpartyIban: 'NL86INGB0002445588',
        description: '123456782DIB26051004',
      },
      // No dividend return reference is ignored.
      {
        id: 'fbn_no_ref',
        bookingDate: '2026-06-05',
        amount: -50_000,
        currency: 'EUR',
        counterpartyIban: 'NL04RABO0200181890',
        description: 'Dividendbelasting mei',
      },
    ];

    // With known RSIN: other RSIN lines are excluded, and the returned €1,000 subtracts from €6,000 → €5,000.
    const checked = dividendTaxPaymentsByMonth(lines, 'EUR', ['123456782']);
    expect(checked.get('2026-05')).toEqual({ paid: 500_000, lineIds: ['fbn_1', 'fbn_2', 'fbn_in'] });
    expect(checked.size).toBe(1);

    // Without known RSIN: all valid dividend return references count (600k - 100k + 75k - 25k = 550k).
    const unchecked = dividendTaxPaymentsByMonth(lines, 'EUR');
    expect(unchecked.get('2026-05')).toEqual({
      paid: 550_000,
      lineIds: ['fbn_1', 'fbn_2', 'fbn_in', 'fbn_other_rsin', 'fbn_other_rsin_in'],
    });

    // Full bounce-back cancels to net 0.
    const bounced = dividendTaxPaymentsByMonth(
      [
        {
          id: 'fbn_out',
          bookingDate: '2026-05-20',
          amount: -600_000,
          currency: 'EUR',
          counterpartyIban: 'NL04RABO0200181890',
          description: '123456782DIB26051001',
        },
        {
          id: 'fbn_back',
          bookingDate: '2026-05-22',
          amount: 600_000,
          currency: 'EUR',
          counterpartyIban: 'NL04RABO0200181890',
          description: 'Retour 123456782DIB26051001',
        },
      ],
      'EUR',
      ['123456782'],
    );
    expect(bounced.get('2026-05')).toEqual({ paid: 0, lineIds: ['fbn_out', 'fbn_back'] });
  });

  it('compares dividend tax against the bank per month with grace, period, overpayment, and bounced payments', () => {
    const div = file(
      'div',
      { kind: 'dividend_tax_return' },
      {
        'div.dividend': eur(4_000_000),
        'div.tax': eur(600_000),
        'div.made_available_on': { type: 'date', date: '2026-05-15' },
      },
    );
    const g = group([div], {
      groupKey: 'dividend_tax:2026-05-15',
      topic: 'dividend_tax',
      period: { from: '2026-05-15', to: '2026-05-15' },
      periodKey: null,
      fiscalYear: 2026,
    });
    expect(accountantDividend(g, 'EUR')).toEqual({
      amount: 4_000_000,
      tax: 600_000,
      day: '2026-05-15',
    });
    expect(accountantDividendTaxPeriod(g)).toEqual({
      day: '2026-05-15',
      month: '2026-05',
      dueDay: '2026-06-15',
    });
    expect(DIVIDEND_TAX_GRACE_DAYS).toBe(5);

    const check = (
      groups: AccountantFindingGroup[],
      today: string,
      bank: { paid: number; lineIds: string[]; covered: boolean },
      fiscalYearStartMonth?: number,
    ) =>
      accountantDividendBankFindings('fad_a', groups, {
        currency: 'EUR',
        today,
        fiscalYearStartMonth,
        bankForMonth: () => bank,
      });

    // No payment on due day or during the 5-day grace period (through 2026-06-20): no finding yet.
    expect(check([g], '2026-06-15', { paid: 0, lineIds: [], covered: true })).toEqual([]);
    expect(check([g], '2026-06-16', { paid: 0, lineIds: [], covered: true })).toEqual([]);
    expect(check([g], '2026-06-20', { paid: 0, lineIds: [], covered: true })).toEqual([]);

    // Past grace without bank feed coverage: don't accuse.
    expect(check([g], '2026-06-21', { paid: 0, lineIds: [], covered: false })).toEqual([]);

    // Past grace with bank feed coverage: dividend_tax_unpaid keyed by month with the month's {from, to}.
    let seenWindow: { from: string; dueDay: string; graceUntil: string } | undefined;
    const unpaid = accountantDividendBankFindings('fad_a', [g], {
      currency: 'EUR',
      today: '2026-06-21',
      bankForMonth: (_month, win) => {
        seenWindow = win;
        return { paid: 0, lineIds: [], covered: true };
      },
    });
    expect(seenWindow).toEqual({ from: '2026-05-15', dueDay: '2026-06-15', graceUntil: '2026-06-20' });
    expect(unpaid).toHaveLength(1);
    expect(unpaid[0]).toMatchObject({
      key: 'dividend_tax_unpaid:2026-05',
      kind: 'dividend_tax_unpaid',
      period: { from: '2026-05-01', to: '2026-05-31' },
      periodKey: null,
      fiscalYear: 2026,
      ours: 0,
      theirs: 600_000,
      difference: -600_000,
      rows: [{ key: 'div.tax', ours: 0, theirs: 600_000, difference: -600_000 }],
      fileIds: ['div'],
      groupId: 'fag_one',
      suggestion: null,
    });
    expect(unpaid[0]?.bankLineIds).toBeUndefined();

    // A full bounce-back (paid = 0 with lines) behaves as unpaid: quiet before grace, unpaid once covered past grace.
    expect(check([g], '2026-06-20', { paid: 0, lineIds: ['fbn_out', 'fbn_back'], covered: true })).toEqual(
      [],
    );
    expect(check([g], '2026-06-21', { paid: 0, lineIds: ['fbn_out', 'fbn_back'], covered: false })).toEqual(
      [],
    );
    const bouncedUnpaid = check([g], '2026-06-21', {
      paid: 0,
      lineIds: ['fbn_out', 'fbn_back'],
      covered: true,
    });
    expect(bouncedUnpaid.map((f) => f.kind)).toEqual(['dividend_tax_unpaid']);
    expect(bouncedUnpaid[0]?.bankLineIds).toBeUndefined();

    // Paid exact amount in whole cents: no finding.
    expect(check([g], '2026-06-21', { paid: 600_000, lineIds: ['fbn_1'], covered: true })).toEqual([]);

    // Underpayment (first part payment) before due + grace: no finding yet.
    expect(check([g], '2026-05-20', { paid: 300_000, lineIds: ['fbn_1'], covered: false })).toEqual([]);
    expect(check([g], '2026-06-20', { paid: 599_999, lineIds: ['fbn_1'], covered: false })).toEqual([]);

    // Underpayment past due + grace (even 1 cent off): dividend_tax_paid_differs with bankLineIds.
    const short = check([g], '2026-06-21', {
      paid: 599_999,
      lineIds: ['fbn_1', 'fbn_2'],
      covered: false,
    });
    expect(short).toHaveLength(1);
    expect(short[0]).toMatchObject({
      key: 'dividend_tax_paid_differs:2026-05',
      kind: 'dividend_tax_paid_differs',
      period: { from: '2026-05-01', to: '2026-05-31' },
      ours: 599_999,
      theirs: 600_000,
      difference: -1,
      rows: [{ key: 'div.tax', ours: 599_999, theirs: 600_000, difference: -1 }],
      fileIds: ['div'],
      bankLineIds: ['fbn_1', 'fbn_2'],
      suggestion: null,
    });

    // Overpayment raises dividend_tax_paid_differs immediately, even before due day; digest moves with paid amount.
    const over = check([g], '2026-05-20', {
      paid: 610_000,
      lineIds: ['fbn_1', 'fbn_2'],
      covered: false,
    });
    expect(over).toHaveLength(1);
    expect(over[0]).toMatchObject({
      key: 'dividend_tax_paid_differs:2026-05',
      kind: 'dividend_tax_paid_differs',
      ours: 610_000,
      theirs: 600_000,
      difference: 10_000,
    });
    expect(over[0]?.digest).not.toBe(short[0]?.digest);

    // Exempt dividend (tax = 0): no payment expected, no finding.
    const exempt = file(
      'ex',
      { kind: 'dividend_tax_return' },
      {
        'div.dividend': eur(4_000_000),
        'div.exempt': eur(4_000_000),
        'div.tax': eur(0),
        'div.made_available_on': { type: 'date', date: '2026-05-15' },
      },
    );
    expect(
      check([{ ...g, files: [exempt], mainFileId: 'ex' }], '2026-06-21', {
        paid: 0,
        lineIds: [],
        covered: true,
      }),
    ).toEqual([]);

    // Tax-only return (no div.dividend) still compares with the bank.
    const taxOnly = file(
      'to',
      { kind: 'dividend_tax_return' },
      {
        'div.tax': eur(150_000),
        'div.made_available_on': { type: 'date', date: '2026-05-15' },
      },
    );
    expect(
      check([{ ...g, files: [taxOnly], mainFileId: 'to' }], '2026-06-21', {
        paid: 0,
        lineIds: [],
        covered: true,
      }).map((f) => f.kind),
    ).toEqual(['dividend_tax_unpaid']);

    // Null or multi-month group period still gives the finding the made-available month's {from, to}.
    const nullPeriod = { ...g, period: null };
    const multiMonth = { ...g, period: { from: '2026-01-01', to: '2026-12-31' } };
    for (const variant of [nullPeriod, multiMonth]) {
      const f = check([variant], '2026-06-21', { paid: 0, lineIds: [], covered: true });
      expect(f[0]?.period).toEqual({ from: '2026-05-01', to: '2026-05-31' });
    }
    // Broken fiscal year starting in July puts May 2026 in fiscal year 2025.
    expect(check([g], '2026-06-21', { paid: 0, lineIds: [], covered: true }, 7)[0]?.fiscalYear).toBe(2025);
  });

  it('combines several dividend tax returns in one month into a single finding waiting for the latest due day', () => {
    const fileA = file(
      'div_a',
      { kind: 'dividend_tax_return' },
      {
        'div.tax': eur(200_000),
        'div.made_available_on': { type: 'date', date: '2026-05-05' },
      },
    );
    const fileB = file(
      'div_b',
      { kind: 'dividend_tax_return' },
      {
        'div.tax': eur(400_000),
        'div.made_available_on': { type: 'date', date: '2026-05-25' },
      },
    );
    const groupA = group([fileA], {
      id: 'fag_a',
      groupKey: 'dividend_tax:2026-05-05',
      topic: 'dividend_tax',
      period: { from: '2026-05-05', to: '2026-05-05' },
      periodKey: null,
      fiscalYear: 2026,
    });
    const groupB = group([fileB], {
      id: 'fag_b',
      groupKey: 'dividend_tax:2026-05-25',
      topic: 'dividend_tax',
      period: { from: '2026-05-25', to: '2026-05-25' },
      periodKey: null,
      fiscalYear: 2026,
    });

    const run = (today: string, bank: { paid: number; lineIds: string[]; covered: boolean }) =>
      accountantDividendBankFindings('fad_a', [groupB, groupA], {
        currency: 'EUR',
        today,
        bankForMonth: () => bank,
      });

    // Return A paid in full (€2,000) before Return B's due day + grace (2026-06-30): no finding on either return.
    expect(run('2026-06-12', { paid: 200_000, lineIds: ['fbn_a'], covered: true })).toEqual([]);
    expect(run('2026-06-30', { paid: 200_000, lineIds: ['fbn_a'], covered: true })).toEqual([]);

    // Overpayment above the combined €6,000 raises ONE finding immediately carrying both fileIds.
    const over = run('2026-05-26', { paid: 650_000, lineIds: ['fbn_a', 'fbn_b'], covered: false });
    expect(over).toHaveLength(1);
    expect(over[0]).toMatchObject({
      key: 'dividend_tax_paid_differs:2026-05',
      kind: 'dividend_tax_paid_differs',
      period: { from: '2026-05-01', to: '2026-05-31' },
      ours: 650_000,
      theirs: 600_000,
      difference: 50_000,
      fileIds: ['div_a', 'div_b'],
      bankLineIds: ['fbn_a', 'fbn_b'],
      groupId: null,
    });

    // Past latest due day + grace with only Return A paid: ONE paid_differs finding with both fileIds.
    const short = run('2026-07-01', { paid: 200_000, lineIds: ['fbn_a'], covered: true });
    expect(short).toHaveLength(1);
    expect(short[0]).toMatchObject({
      key: 'dividend_tax_paid_differs:2026-05',
      ours: 200_000,
      theirs: 600_000,
      difference: -400_000,
      fileIds: ['div_a', 'div_b'],
      groupId: null,
    });

    // Past latest due day + grace with nothing paid: ONE unpaid finding spanning earliest day through latest grace.
    let seenWindow: { from: string; dueDay: string; graceUntil: string } | undefined;
    const unpaid = accountantDividendBankFindings('fad_a', [groupB, groupA], {
      currency: 'EUR',
      today: '2026-07-01',
      bankForMonth: (_month, win) => {
        seenWindow = win;
        return { paid: 0, lineIds: [], covered: true };
      },
    });
    expect(seenWindow).toEqual({ from: '2026-05-05', dueDay: '2026-06-25', graceUntil: '2026-06-30' });
    expect(unpaid).toHaveLength(1);
    expect(unpaid[0]).toMatchObject({
      key: 'dividend_tax_unpaid:2026-05',
      ours: 0,
      theirs: 600_000,
      difference: -600_000,
      fileIds: ['div_a', 'div_b'],
      groupId: null,
    });

    // Exact combined payment clears the month.
    expect(run('2026-07-01', { paid: 600_000, lineIds: ['fbn_a', 'fbn_b'], covered: true })).toEqual([]);
  });
});

describe('figures in another currency', () => {
  const usd = (amount: number): AccountantFactValue => ({ type: 'amount', amount, currency: 'USD' });

  it('never compares, shows or offers a VAT figure in another currency than the books’', () => {
    const dollars = file('usd', {}, { 'vat.1a.base': usd(1_000_000), 'vat.5g.vat': usd(210_000) });
    expect(accountantVatBoxes(group([dollars]), 'EUR').boxes.size).toBe(0);
    const found = accountantVatFindings('fad_a', group([dollars]), books());
    expect(found.map((f) => f.kind)).toEqual(['return_without_receipt']);
    expect(found.some((f) => f.suggestion === 'use_reference_vat')).toBe(false);
  });

  it('doesn’t count a filed return in another currency as nil, but does a filed return with no figures', () => {
    const dollars = file(
      'usd',
      { readSource: 'xbrl' },
      { 'vat.1a.base': usd(1_000_000), 'vat.1a.vat': usd(210_000), 'vat.5g.vat': usd(210_000) },
    );
    expect(accountantVatBoxes(group([dollars]), 'EUR').foreign).toBe(true);
    const found = accountantVatFindings('fad_a', group([dollars]), books());
    expect(found.map((f) => f.kind)).toEqual(['return_without_receipt']);
    // A nil return filed in its own format: every box it has a concept for is 0, so the books' figures differ.
    const nil = file('nil', { readSource: 'xbrl' });
    expect(accountantVatBoxes(group([nil]), 'EUR').foreign).toBe(false);
    expect(accountantVatFindings('fad_a', group([nil]), books()).map((f) => f.kind)).toContain('vat_differs');
  });

  it('leaves out an annual total, a corporate tax and a dividend in another currency', () => {
    const accounts = file('acc', { kind: 'annual_accounts' }, { 'annual.equity': usd(1_000_000) });
    const annual = group([accounts], {
      groupKey: 'annual_accounts:2025',
      topic: 'annual_accounts',
      fiscalYear: 2025,
    });
    const close = { assets: 0, liabilities: 0, equity: 2_000_000, result: null };
    const found = accountantAnnualFindings('fad_a', annual, {
      closing: close,
      opening: null,
      currency: 'EUR',
    });
    expect(found.map((f) => f.kind)).not.toContain('annual_differs');

    const vpb = file('vpb', { kind: 'corporate_tax_return' }, { 'vpb.tax': usd(450_000) });
    const tax = group([vpb], { groupKey: 'corporate_tax:2025', topic: 'corporate_tax', fiscalYear: 2025 });
    expect(accountantCorporateTax(tax, 'EUR')).toBeNull();
    expect(accountantCorporateTax(tax, 'USD')).toBe(450_000);
    const corporate = { assessment: null, result: null, canAssess: true, currency: 'EUR' };
    expect(accountantCorporateTaxFindings('fad_a', tax, corporate)).toEqual([]);

    const div = file(
      'div',
      { kind: 'dividend_tax_return' },
      {
        'div.dividend': usd(1_000_000),
        'div.tax': usd(150_000),
        'div.made_available_on': { type: 'date', date: '2026-05-15' },
      },
    );
    const dividend = group([div], { groupKey: 'dividend_tax:2026', topic: 'dividend_tax', fiscalYear: 2026 });
    expect(accountantDividend(dividend, 'EUR').amount).toBeNull();
    expect(accountantDividend(dividend, 'EUR').tax).toBeNull();
    expect(
      accountantDividendFindings('fad_a', dividend, {
        answer: null,
        canAnswer: true,
        currency: 'EUR',
      }),
    ).toEqual([]);
    expect(
      accountantDividendBankFindings('fad_a', [dividend], {
        currency: 'EUR',
        today: '2026-06-21',
        bankForMonth: () => ({ paid: 0, lineIds: [], covered: true }),
      }),
    ).toEqual([]);
  });

  it('rounds the accounts’ totals by the currency’s own minor unit', () => {
    const yen = (amount: number): AccountantFactValue => ({ type: 'amount', amount, currency: 'JPY' });
    const accounts = file('acc', { kind: 'annual_accounts' }, { 'annual.equity': yen(5_000_000) });
    const annual = group([accounts], {
      groupKey: 'annual_accounts:2025',
      topic: 'annual_accounts',
      fiscalYear: 2025,
    });
    const kinds = (equity: number) =>
      accountantAnnualFindings('fad_a', annual, {
        closing: { assets: 0, liabilities: 0, equity, result: null },
        opening: null,
        currency: 'JPY',
      }).map((f) => f.kind);
    // A yen has no cents: 50 yen off is a difference, one yen is the rounding's room.
    expect(kinds(5_000_050)).toContain('annual_differs');
    expect(kinds(5_000_001)).not.toContain('annual_differs');
  });
});

describe('the owner’s marks', () => {
  it('keeps a dismissal while the finding shows the same and opens it again when anything moved', () => {
    const [f] = accountantVatFindings('fad_a', group([ret]), books());
    if (!f) throw new Error('no finding');
    const mark = {
      key: f.key,
      state: 'dismissed' as const,
      ours: f.ours,
      theirs: f.theirs,
      digest: f.digest,
    };
    expect(accountantMarked([f], [mark])[0]?.state).toBe('dismissed');
    // A newer return with the same total but other boxes is another finding to the owner.
    const moved = file(
      'ret2',
      {},
      {
        'vat.1a.base': eur(900_000),
        'vat.1a.vat': eur(189_000),
        'vat.1b.vat': eur(21_000),
        'vat.5g.vat': eur(210_000),
      },
    );
    const again = accountantVatFindings('fad_a', group([moved]), books()).find((x) => x.key === f.key);
    expect(again).toMatchObject({ key: f.key, ours: f.ours, theirs: f.theirs });
    expect(again?.digest).not.toBe(f.digest);
    expect(accountantMarked(again ? [again] : [], [mark])[0]?.state).toBe('open');
  });
});
