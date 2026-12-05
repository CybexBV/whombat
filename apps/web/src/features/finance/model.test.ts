import type {
  ComparisonRow,
  FinanceAccount,
  FinanceCounts,
  FinancePeriod,
  FinanceQuestion,
  ProposalLine,
  QuestionReason,
  VatRubricRow,
} from '@whombat/core';
import {
  emptyInvoiceFields,
  reverseChargeMisfits,
  vatItemFromLedgerLine,
  vatReturn,
} from '@whombat/core/finance';
import { describe, expect, it } from 'vitest';
import {
  amountText,
  bankAccountLine,
  bookingTotals,
  checkLines,
  chooseVat,
  chooseVatLines,
  comparisonSources,
  comparisonState,
  type DraftRow,
  daysLate,
  documentQuery,
  dossierChip,
  draftRows,
  fieldsInCurrency,
  fiscalYearsSince,
  fxRateOf,
  groupQuestions,
  importSummaryParts,
  isToDo,
  lastClosed,
  newDraftRow,
  nextToClose,
  periodsSince,
  rateFor,
  refusalKey,
  retypedAmount,
  rowsToLines,
  rowsWithAccount,
  rowsWithAmount,
  rowsWithVat,
  sourceMark,
  typedAmount,
  VAT_CHOICES,
  vatCoverage,
  vatLines,
  waitingRows,
} from './model';

const counts = (over: Partial<FinanceCounts> = {}): FinanceCounts => ({
  openQuestions: 0,
  dossiersToReview: 0,
  bankLinesToBook: 0,
  draftProposals: 0,
  openDifferences: 0,
  ...over,
});

const question = (
  id: string,
  admin: string | null,
  reason: QuestionReason,
  dossier = `fds_${id}`,
): FinanceQuestion => ({
  id: `fqs_${id}`,
  dossierId: dossier,
  administrationId: admin,
  reason,
  status: 'open',
  dossierVersion: 1,
  createdAt: '2027-04-09T09:00:00Z',
  answeredAt: null,
});

const month = (period: string, status: FinancePeriod['status']): FinancePeriod => ({
  administrationId: 'fad_hold',
  period,
  startsOn: `${period}-01`,
  endsOn: `${period}-28`,
  status,
  closedAt: null,
  reopenedAt: null,
  reason: null,
});

describe('what waits in a business', () => {
  it('lists only what waits, each opening its page, questions in the warning colour', () => {
    const rows = waitingRows(
      counts({ openQuestions: 2, bankLinesToBook: 5, draftProposals: 3, openDifferences: 1 }),
    );
    expect(rows.map((r) => [r.tab, r.report, r.count])).toEqual([
      ['todo', undefined, 2],
      ['bank', undefined, 5],
      ['reports', 'bookings', 3],
      ['reports', 'compare', 1],
    ]);
    expect(rows.find((r) => r.tab === 'todo')?.warn).toBe(true);
    expect(rows.find((r) => r.tab === 'bank')?.warn).toBe(false);
  });

  it('has no rows when nothing waits (the card says so)', () => {
    expect(waitingRows(counts())).toEqual([]);
  });
});

describe('a document’s status', () => {
  it('says the open question first', () => {
    expect(dossierChip({ status: 'needs_review', administrationId: null }, 'choose_administration')).toEqual({
      tone: 'warn',
      key: 'fin.st.business',
    });
    expect(
      dossierChip({ status: 'needs_review', administrationId: 'fad_hold' }, 'amounts_mismatch').key,
    ).toBe('fin.st.sums');
  });

  it('is green once booked, an outline when set aside, amber to check', () => {
    expect(dossierChip({ status: 'booked', administrationId: 'fad_hold' }).tone).toBe('ok');
    expect(dossierChip({ status: 'not_invoice', administrationId: null }).tone).toBe('off');
    expect(dossierChip({ status: 'duplicate', administrationId: 'fad_hold' }).tone).toBe('off');
    expect(dossierChip({ status: 'needs_review', administrationId: 'fad_hold' })).toEqual({
      tone: 'warn',
      key: 'fin.st.check',
    });
    expect(dossierChip({ status: 'needs_review', administrationId: null }).key).toBe('fin.st.business');
    expect(dossierChip({ status: 'new', administrationId: null }).tone).toBe('plain');
  });

  it('says what Whombat put aside by itself apart from what the owner marked', () => {
    expect(dossierChip({ status: 'not_invoice', administrationId: null, setAside: true })).toEqual({
      tone: 'off',
      key: 'fin.st.aside',
    });
    expect(dossierChip({ status: 'not_invoice', administrationId: null }).key).toBe('fin.st.not');
  });

  it('counts what isn’t booked or set aside as to do', () => {
    expect(isToDo({ status: 'needs_review' })).toBe(true);
    expect(isToDo({ status: 'proposed' })).toBe(true);
    expect(isToDo({ status: 'booked' })).toBe(false);
    expect(isToDo({ status: 'not_invoice' })).toBe(false);
  });
});

describe('the Documents filter', () => {
  it('asks the box for each chip’s documents before it cuts the pages', () => {
    expect(documentQuery('todo')).toEqual({ todo: true });
    expect(documentQuery('booked')).toEqual({ status: 'booked' });
    expect(documentQuery('not')).toEqual({ status: 'not_invoice' });
    expect(documentQuery('aside')).toEqual({ aside: true });
    expect(documentQuery('all')).toEqual({});
  });
});

describe('period pickers', () => {
  it('offer every period from the business’s first day to today, newest first', () => {
    expect(periodsSince('quarter', '2027-05-10', '2025-11-15')).toEqual([
      '2027-Q2',
      '2027-Q1',
      '2026-Q4',
      '2026-Q3',
      '2026-Q2',
      '2026-Q1',
      '2025-Q4',
    ]);
    expect(periodsSince('month', '2027-02-01', '2025-12-31')).toEqual([
      '2027-02',
      '2027-01',
      '2026-12',
      '2026-11',
      '2026-10',
      '2026-09',
      '2026-08',
      '2026-07',
      '2026-06',
      '2026-05',
      '2026-04',
      '2026-03',
      '2026-02',
      '2026-01',
      '2025-12',
    ]);
    expect(periodsSince('month', '2027-02-01', '2027-02-01')).toEqual(['2027-02']);
    // Books that start later than today still offer today's period.
    expect(periodsSince('quarter', '2027-02-01', '2027-09-01')).toEqual(['2027-Q1']);
  });

  it('offer the fiscal years since the first day', () => {
    expect(fiscalYearsSince('2027-05-10', '2025-03-01', 1)).toEqual(['2027', '2026', '2025']);
    expect(fiscalYearsSince('2027-05-10', '2025-03-01', 7)).toEqual(['2026', '2025', '2024']);
    expect(fiscalYearsSince('2027-05-10', '2028-01-01', 1)).toEqual(['2027']);
  });
});

describe('questions', () => {
  const qs = [
    question('a', 'fad_trade', 'unreadable'),
    question('b', 'fad_hold', 'amounts_mismatch'),
    question('c', null, 'choose_administration'),
    question('d', 'fad_hold', 'check_fields'),
    question('e', null, 'choose_administration'),
  ];

  it('groups those waiting for a business first, then the businesses in order, reasons in their order', () => {
    const groups = groupQuestions(qs, ['fad_hold', 'fad_trade']);
    expect(groups.map((g) => [g.administrationId, g.count])).toEqual([
      [null, 2],
      ['fad_hold', 2],
      ['fad_trade', 1],
    ]);
    expect(groups[1]?.reasons.map((r) => r.reason)).toEqual(['amounts_mismatch', 'check_fields']);
  });

  it('counts each business as the box does, or not at all while some aren’t read', () => {
    const told = [
      { administrationId: null, count: 2 },
      { administrationId: 'fad_hold', count: 350 },
    ];
    const groups = groupQuestions(qs, ['fad_hold', 'fad_trade'], told, false);
    expect(groups.map((g) => [g.administrationId, g.count])).toEqual([
      [null, 2],
      ['fad_hold', 350],
      ['fad_trade', null],
    ]);
    // Without the box's counts, what was read counts once every page is.
    expect(groupQuestions(qs, ['fad_hold'], undefined, true).map((g) => g.count)).toEqual([2, 2, 1]);
    expect(groupQuestions(qs, ['fad_hold'], undefined, false).map((g) => g.count)).toEqual([
      null,
      null,
      null,
    ]);
  });
});

describe('a dossier', () => {
  it('marks where a field came from', () => {
    const at = { documentId: null, page: null, path: null, text: null };
    expect(sourceMark({ ...at, source: 'ubl' })).toBe('ubl');
    expect(sourceMark({ ...at, source: 'pdf_text' })).toBe('pdf');
    expect(sourceMark({ ...at, source: 'person' })).toBe('you');
    expect(sourceMark({ ...at, source: 'assistant' })).toBe('assistant');
    expect(sourceMark(undefined)).toBeNull();
  });

  it('reads its checks as lines with their amounts', () => {
    const lines = checkLines(
      {
        fields: {
          documentType: 'invoice',
          invoiceNumber: '2027-0412',
          issueDate: '2027-04-09',
          dueDate: '2027-05-09',
          currency: 'EUR',
          supplier: {
            name: 'Acme Supplies B.V.',
            vatId: null,
            registrationId: null,
            address: null,
            iban: null,
            email: null,
          },
          buyer: {
            name: 'Voorbeeld Holding B.V.',
            vatId: null,
            registrationId: null,
            address: null,
            iban: null,
            email: null,
          },
          totalNet: 115000,
          totalVat: 24150,
          totalGross: 139150,
          amountDue: 139150,
          vat: [{ vatCode: 'nl_high', rate: '21', base: 115000, vat: 24150 }],
          lines: [{ description: 'Paper', quantity: '1', net: 115000, rate: '21' }],
          paymentReference: null,
          creditedInvoiceNumber: null,
        },
        checks: [
          { id: 'sums', ok: true, fields: [] },
          { id: 'vat_per_rate', ok: true, fields: [] },
          { id: 'dates', ok: true, fields: [] },
          { id: 'iban', ok: false, fields: ['supplier.iban'] },
        ],
      },
      (c) => `€${c / 100}`,
    );
    expect(lines.map((l) => [l.key, l.ok])).toEqual([
      ['fin.ck.linesAdd', true],
      ['fin.ck.totalMatches', true],
      ['fin.ck.vatRate', true],
      ['fin.ck.due', true],
      ['fin.ck.ibanOff', false],
    ]);
    expect(lines[2]?.vars).toMatchObject({ rate: '21', vat: '€241.5' });
    expect(lines[3]?.vars).toEqual({ n: 30 });
  });

  it('balances a booking only when both sides are equal and not empty', () => {
    expect(
      bookingTotals([
        { debit: 139150, credit: 0 },
        { debit: 0, credit: 139150 },
      ]).balanced,
    ).toBe(true);
    expect(
      bookingTotals([
        { debit: 100, credit: 0 },
        { debit: 0, credit: 99 },
      ]).balanced,
    ).toBe(false);
    expect(bookingTotals([]).balanced).toBe(false);
  });

  const pl = (accountCode: string, debit: number, credit: number, over: Partial<ProposalLine> = {}) =>
    ({ accountCode, debit, credit, vatCode: null, vatRate: null, vatBase: null, ...over }) as ProposalLine;

  it('sets the VAT the owner chose on the line and its VAT line, not on other lines', () => {
    const lines = [
      pl('4120', 7438, 0, { vatCode: 'review', vatBase: 7438 }),
      pl('1520', 1562, 0, { vatCode: 'review', vatBase: 7438 }),
      pl('4500', 1000, 0, { vatCode: 'review', vatBase: 1000 }),
      pl('1600', 0, 10000),
    ];
    const chosen = chooseVat(lines, 0, 'nl_high');
    expect(chosen.map((l) => [l.vatCode, l.vatRate])).toEqual([
      ['nl_high', '21'],
      ['nl_high', '21'],
      ['review', null],
      [null, null],
    ]);
    expect(chooseVat(lines, 2, 'nl_exempt')[2]).toMatchObject({ vatCode: 'nl_exempt', vatRate: null });
    expect(VAT_CHOICES).not.toContain('review');
    expect(rateFor('eu_services', '21')).toBe('21');
    expect(rateFor('nl_low', null)).toBe('9');
  });
});

describe('a draft the owner changes', () => {
  const account = (code: string, type: FinanceAccount['type'], role: FinanceAccount['role'] = null) =>
    ({ code, type, role }) as FinanceAccount;
  const CHART = [
    account('1100', 'asset', 'bank'),
    account('1520', 'asset', 'vat_receivable'),
    account('1530', 'liability', 'vat_reverse_charge'),
    account('1600', 'liability', 'payables'),
    account('1990', 'asset', 'suspense'),
    account('4500', 'expense'),
  ];
  const full = (accountCode: string, debit: number, credit: number, over: Partial<ProposalLine> = {}) =>
    ({
      accountCode,
      debit,
      credit,
      description: 'Acme Supplies B.V. · 2027-001',
      vatCode: null,
      vatRate: null,
      vatBase: null,
      sourceCurrency: null,
      sourceAmount: null,
      fxRate: null,
      fxSource: null,
      counterpartyId: 'fcp_acme',
      itemRef: null,
      documentId: 'fdc_invoice',
      bankLineId: null,
      ...over,
    }) as ProposalLine;
  // An EU service at 0%: Whombat didn't know the account or the VAT.
  const draft = [
    full('1990', 10000, 0, { vatCode: 'review', vatRate: '0', vatBase: 10000, placeholder: true }),
    full('1600', 0, 10000, { itemRef: 'fcp_acme:2027001' }),
  ];
  const brief = (lines: readonly ProposalLine[] | null) =>
    lines?.map((l) => [l.accountCode, l.debit, l.credit, l.vatCode, !!l.placeholder]);

  it('starts a placeholder without an account, and keeps it a placeholder until one is chosen', () => {
    const rows = draftRows(draft, '1990', 'en-GB');
    expect(rows.map((r) => [r.account, r.debit, r.credit])).toEqual([
      ['', '100.00', ''],
      ['1600', '', '100.00'],
    ]);
    expect(amountText(123456, 'nl-NL')).toBe('1234,56');
    expect(brief(rowsToLines(rows, 'x'))).toEqual(brief(draft));
    // Suspense on purpose is the owner's choice: no longer a placeholder.
    const kept = rows.map((r) => (r.key === 1 ? { ...r, account: '1990' } : r));
    expect(rowsToLines(kept, 'x')?.[0]?.placeholder).toBeUndefined();
    const moved = rowsToLines(
      rows.map((r) => (r.key === 1 ? { ...r, account: '4500' } : r)),
      'x',
    );
    // Its document and item stay with each line.
    expect(moved?.[0]).toMatchObject({ accountCode: '4500', documentId: 'fdc_invoice', vatBase: 10000 });
    expect(moved?.[1]?.itemRef).toBe('fcp_acme:2027001');
  });

  it('keeps the line that books the statement line, also in a transfer between two bank accounts', () => {
    const transfer = {
      bankLineId: 'fbn_savings',
      lines: [full('1100', 0, 50000), full('1110', 50000, 0, { bankLineId: 'fbn_savings' })],
    };
    expect(bankAccountLine(transfer, ['1100', '1110'])).toBe(1);
    // A draft whose lines name no statement line: the first on a bank account, as Whombat makes it.
    const bare = { bankLineId: 'fbn_savings', lines: [full('4500', 50000, 0), full('1100', 0, 50000)] };
    expect(bankAccountLine(bare, ['1100', '1110'])).toBe(1);
    expect(bankAccountLine({ ...bare, bankLineId: null }, ['1100'])).toBeNull();
  });

  it('adds and removes lines, and refuses what it can’t read', () => {
    const rows = draftRows(draft, '1990', 'en-GB');
    const added: DraftRow = { ...newDraftRow(rows), account: '4500', debit: '12,50' };
    const lines = rowsToLines([...rows, added], 'Correction');
    expect(lines?.[2]).toMatchObject({
      accountCode: '4500',
      debit: 1250,
      credit: 0,
      description: 'Correction',
    });
    // A new line without an account, or an amount that isn't one, can't be saved.
    expect(rowsToLines([...rows, newDraftRow(rows)], 'x')).toBeNull();
    expect(rowsToLines([{ ...(rows[0] as DraftRow), debit: 'ten' }], 'x')).toBeNull();
    // A line taken to zero is left out.
    expect(rowsToLines([...rows, { ...added, debit: '' }], 'x')).toHaveLength(2);
    // A changed amount lets go of the foreign amount it came from.
    const foreign = [full('4500', 9000, 0, { sourceCurrency: 'USD', sourceAmount: 10000, fxRate: '0.9' })];
    const changed = rowsToLines(
      draftRows(foreign, null, 'en-GB').map((r) => ({ ...r, debit: '95.00' })),
      'x',
    );
    expect(changed?.[0]).toMatchObject({
      debit: 9500,
      sourceCurrency: null,
      sourceAmount: null,
      fxRate: null,
    });
  });

  it('adds the VAT under reverse charge beside the line, chosen in the editor or as the VAT', () => {
    const rows = draftRows(draft, '1990', 'en-GB').map((r) => (r.key === 1 ? { ...r, account: '4500' } : r));
    const withVat = rowsWithVat(rows, 1, 'eu_services', CHART, 'en-GB');
    expect(brief(rowsToLines(withVat, 'x'))).toEqual([
      ['4500', 10000, 0, 'eu_services', false],
      ['1520', 2100, 0, 'eu_services', false],
      ['1530', 0, 2100, 'eu_services', false],
      ['1600', 0, 10000, null, false],
    ]);
    expect(rowsToLines(withVat, 'x')?.[0]?.vatRate).toBe('21');
    // Another code adds nothing.
    expect(rowsWithVat(rows, 1, 'nl_exempt', CHART, 'en-GB')).toHaveLength(2);

    const chosen = chooseVatLines(draft, 0, 'non_eu_services', CHART, '9');
    if (!chosen.ok) throw new Error('not chosen');
    expect(brief(chosen.lines)).toEqual([
      ['1990', 10000, 0, 'non_eu_services', true],
      ['1520', 900, 0, 'non_eu_services', false],
      ['1530', 0, 900, 'non_eu_services', false],
      ['1600', 0, 10000, null, false],
    ]);
    expect(chooseVatLines(draft, 0, 'eu_services', CHART, null)).toEqual({ ok: false, missing: ['rate'] });
  });

  it('keeps a purchase’s reverse-charge pair in its own currency, so a new rate converts it too', () => {
    const dollars = { sourceCurrency: 'USD', sourceAmount: 10000, fxRate: '0.9', fxSource: 'ecb' } as const;
    const inUsd = [
      full('4500', 9000, 0, { vatCode: 'review', vatRate: '0', vatBase: 9000, ...dollars }),
      full('1600', 0, 9000, { itemRef: 'fcp_acme:2027001', ...dollars }),
    ];
    const chosen = chooseVatLines(inUsd, 0, 'non_eu_services', CHART, '21', false, 'EUR');
    if (!chosen.ok) throw new Error('not chosen');
    const pair = chosen.lines.filter((l) => l.accountCode === '1520' || l.accountCode === '1530');
    expect(pair.map((l) => [l.debit, l.credit, l.sourceCurrency, l.sourceAmount, l.fxRate])).toEqual([
      [1890, 0, 'USD', 2100, '0.9'],
      [0, 1890, 'USD', 2100, '0.9'],
    ]);
    const rows = draftRows(inUsd, null, 'en-GB');
    const withVat = rowsToLines(
      rowsWithVat(rows, 1, 'non_eu_services', CHART, 'en-GB', 2, false, 'EUR'),
      'x',
    );
    expect(withVat?.find((l) => l.accountCode === '1520')).toMatchObject({ debit: 1890, sourceAmount: 2100 });
  });

  it('puts a reverse-charge code chosen on the supplier’s VAT line on the purchase, at a Dutch rate', () => {
    // A German supplier charged 19% on a service: Whombat left the purchase and its VAT line for review.
    const german = [
      full('4500', 10000, 0, { vatCode: 'review', vatRate: '19', vatBase: 10000 }),
      full('1520', 1900, 0, { vatCode: 'review', vatRate: '19', vatBase: 10000 }),
      full('1600', 0, 11900, { itemRef: 'fcp_acme:2027001' }),
    ];
    // 19% isn't a rate the buyer charges themselves: the owner is asked 21% or 9%.
    expect(chooseVatLines(german, 1, 'eu_services', CHART, null)).toEqual({ ok: false, missing: ['rate'] });
    const chosen = chooseVatLines(german, 1, 'eu_services', CHART, '21');
    if (!chosen.ok) throw new Error('not chosen');
    expect(brief(chosen.lines)).toEqual([
      ['4500', 10000, 0, 'eu_services', false],
      ['1520', 2100, 0, 'eu_services', false],
      ['1530', 0, 2100, 'eu_services', false],
      ['1520', 1900, 0, 'review', false],
      ['1600', 0, 11900, null, false],
    ]);
    // The same chosen on the purchase line itself.
    expect(chooseVatLines(german, 0, 'eu_services', CHART, '21')).toEqual(chosen);
    // Any other code still goes onto both.
    const none = chooseVatLines(german, 1, 'none', CHART, null);
    expect(none.ok && none.lines.map((l) => l.vatCode)).toEqual(['none', 'none', null]);
  });

  /** The return's boxes the saved lines fill, in cents, as the report counts them. */
  const boxes = (rows: readonly DraftRow[]) => {
    const byCode = new Map(CHART.map((a) => [a.code, a]));
    const items = (rowsToLines(rows, 'x') ?? []).flatMap((l, i) => {
      const a = byCode.get(l.accountCode);
      const item = a ? vatItemFromLedgerLine({ ref: `l${i}`, ...l }, a) : null;
      return item ? [item] : [];
    });
    const out = vatReturn(items);
    const row = (r: string) => out.rubrics.find((x) => x.rubric === r);
    return {
      '4a': [row('4a')?.base, row('4a')?.vat],
      '4b': [row('4b')?.base, row('4b')?.vat],
      '5b': row('5b')?.vat,
      toReview: out.toReview.length,
    };
  };
  const onExpense = () =>
    draftRows(draft, '1990', 'en-GB').map((r) => (r.key === 1 ? { ...r, account: '4500' } : r));

  it('works the VAT out from the amount as typed, not the one the line came with', () => {
    const typed = onExpense().map((r) =>
      r.key === 1 ? { ...r, debit: '200.00' } : { ...r, credit: '200.00' },
    );
    expect(rowsToLines(typed, 'x')?.[0]?.vatBase).toBeNull();
    const withVat = rowsWithVat(typed, 1, 'eu_services', CHART, 'en-GB');
    expect(boxes(withVat)).toEqual({ '4a': [0, 0], '4b': [20000, 4200], '5b': 4200, toReview: 0 });
  });

  it('moves the VAT rows along to another reverse-charge code, and takes them out for any other', () => {
    const eu = rowsWithVat(onExpense(), 1, 'eu_services', CHART, 'en-GB');
    expect(boxes(eu)).toEqual({ '4a': [0, 0], '4b': [10000, 2100], '5b': 2100, toReview: 0 });
    const outside = rowsWithVat(eu, 1, 'non_eu_services', CHART, 'en-GB');
    expect(outside).toHaveLength(4);
    expect(boxes(outside)).toEqual({ '4a': [10000, 2100], '4b': [0, 0], '5b': 2100, toReview: 0 });
    const exempt = rowsWithVat(outside, 1, 'nl_exempt', CHART, 'en-GB');
    expect(brief(rowsToLines(exempt, 'x'))).toEqual([
      ['4500', 10000, 0, 'nl_exempt', false],
      ['1600', 0, 10000, null, false],
    ]);
    expect(boxes(exempt)).toEqual({ '4a': [0, 0], '4b': [0, 0], '5b': 0, toReview: 0 });
    // The same for a draft that came with its VAT rows already.
    const saved = draftRows(rowsToLines(eu, 'x') ?? [], '1990', 'en-GB');
    expect(rowsWithVat(saved, 1, '', CHART, 'en-GB')).toHaveLength(2);
  });

  it('works a reverse-charge line’s VAT rows out again when its amount changes', () => {
    // Saved with its VAT rows and opened again, as the editor gets it.
    const saved = draftRows(
      rowsToLines(rowsWithVat(onExpense(), 1, 'eu_services', CHART, 'en-GB'), 'x') ?? [],
      '1990',
      'en-GB',
    );
    const pay = (rows: DraftRow[], amount: string) =>
      rows.map((r) => (r.account === '1600' ? { ...r, credit: amount } : r));
    const typed = pay(rowsWithAmount(saved, 1, { debit: '200.00' }, CHART, 'en-GB'), '200.00');
    expect(typed).toHaveLength(4);
    expect(boxes(typed)).toEqual({ '4a': [0, 0], '4b': [20000, 4200], '5b': 4200, toReview: 0 });
    expect(reverseChargeMisfits(rowsToLines(typed, 'x') ?? [], CHART)).toEqual([]);
    // Typed again: still one pair, at the newest amount.
    const again = pay(rowsWithAmount(typed, 1, { debit: '150.00' }, CHART, 'en-GB'), '150.00');
    expect(boxes(again)).toEqual({ '4a': [0, 0], '4b': [15000, 3150], '5b': 3150, toReview: 0 });
    // Only the amount changed, the old VAT would stay: what posting holds back.
    const stale = pay(
      saved.map((r) => (r.key === 1 ? { ...r, debit: '200.00' } : r)),
      '200.00',
    );
    expect(reverseChargeMisfits(rowsToLines(stale, 'x') ?? [], CHART)).toEqual([0, 1, 2]);
    // A row under any other code only takes its amount.
    expect(rowsWithAmount(onExpense(), 1, { debit: '50.00' }, CHART, 'en-GB')).toHaveLength(2);
  });

  it('adds the VAT rows with a blank row elsewhere, and sends the supplier’s VAT to review', () => {
    const blank = [...onExpense(), newDraftRow(onExpense())];
    const withVat = rowsWithVat(blank, 1, 'eu_services', CHART, 'en-GB');
    expect(withVat).toHaveLength(5);
    expect(boxes(withVat.filter((r) => r.account))).toEqual({
      '4a': [0, 0],
      '4b': [10000, 2100],
      '5b': 2100,
      toReview: 0,
    });
    // A Dutch invoice at 21% changed to reverse charge: its own VAT line is no longer input VAT to deduct.
    const dutch = draftRows(
      [
        full('4500', 10000, 0, { vatCode: 'nl_high', vatRate: '21', vatBase: 10000 }),
        full('1520', 2100, 0, { vatCode: 'nl_high', vatRate: '21', vatBase: 10000 }),
        full('1600', 0, 12100, { itemRef: 'fcp_acme:2027001' }),
      ],
      '1990',
      'en-GB',
    );
    const shifted = rowsWithVat(dutch, 1, 'nl_reverse_charge', CHART, 'en-GB');
    expect(shifted.map((r) => r.vatCode)).toEqual([
      'nl_reverse_charge',
      'nl_reverse_charge',
      'nl_reverse_charge',
      'review',
      '',
    ]);
    expect(boxes(shifted)).toMatchObject({ '5b': 2100, toReview: 1 });
  });

  it('works a reverse-charge line’s VAT rows out again when its account changes', () => {
    const chart = [...CHART, account('8000', 'revenue')];
    const eu = rowsWithVat(onExpense(), 1, 'eu_services', chart, 'en-GB');
    expect(eu).toHaveLength(4);
    // Onto a revenue account it is no purchase: its VAT rows go.
    const sold = rowsWithAccount(eu, 1, '8000', chart, 'en-GB');
    expect(sold.map((r) => [r.account, r.vatCode])).toEqual([
      ['8000', 'eu_services'],
      ['1600', ''],
    ]);
    // Back on the expense, they come back, once.
    expect(boxes(rowsWithAccount(sold, 1, '4500', chart, 'en-GB'))).toEqual({
      '4a': [0, 0],
      '4b': [10000, 2100],
      '5b': 2100,
      toReview: 0,
    });
    // A code chosen on a new line before its account gets its VAT rows once the account is chosen.
    const fresh: DraftRow[] = [
      { key: 1, line: null, account: '', debit: '100.00', credit: '', vatCode: '' },
      { key: 2, line: null, account: '1600', debit: '', credit: '100.00', vatCode: '' },
    ];
    const coded = rowsWithVat(fresh, 1, 'eu_services', chart, 'en-GB');
    expect(coded).toHaveLength(2);
    const placed = rowsWithAccount(coded, 1, '4500', chart, 'en-GB');
    expect(placed).toHaveLength(4);
    expect(boxes(placed)).toMatchObject({ '4b': [10000, 2100], '5b': 2100 });
  });

  it('types amounts with the books’ own decimals', () => {
    const yen = [full('4500', 1500, 0), full('1600', 0, 1500)];
    const rows = draftRows(yen, null, 'en-GB', 0);
    expect(rows.map((r) => r.debit || r.credit)).toEqual(['1500', '1500']);
    expect(amountText(1234567, 'nl-NL', 3)).toBe('1234,567');
    // Typed in yen, it stays yen: 1500, not 150000.
    const typed = rows.map((r) => (r.key === 1 ? { ...r, debit: '2000' } : { ...r, credit: '2000' }));
    expect(rowsToLines(typed, 'x', 0)?.map((l) => l.debit + l.credit)).toEqual([2000, 2000]);
    expect(rowsToLines([{ ...(rows[0] as DraftRow), debit: '20.5' }], 'x', 0)).toBeNull();
  });

  it('reads three decimals back as the page shows them, in English and in Dutch', () => {
    const dinars = [full('4500', 12500, 0), full('1600', 0, 12500)];
    for (const [locale, shown] of [
      ['en-GB', '12.500'],
      ['nl-NL', '12,500'],
    ] as const) {
      const rows = draftRows(dinars, null, locale, 3);
      expect(rows.map((r) => r.debit || r.credit)).toEqual([shown, shown]);
      // Left as they were, the amounts save as they were: 12.500 dinars, never 12 500.
      expect(rowsToLines(rows, 'x', 3, locale)?.map((l) => l.debit + l.credit)).toEqual([12500, 12500]);
    }
    // Each language's own way of writing thousands still reads as thousands.
    expect(typedAmount('12,500', 'en-GB', 3)).toBe(12500000);
    expect(typedAmount('12.500', 'nl-NL', 3)).toBe(12500000);
    expect(typedAmount('1.234', 'nl-NL')).toBe(123400);
    // More decimals than the currency has are refused, not read as thousands.
    expect(typedAmount('1.234', 'en-GB')).toBeNull();
  });

  it('keeps typed amounts and the invoice’s other amounts when its currency changes', () => {
    expect(retypedAmount('1500.00', 'en-GB', 2, 0)).toBe('1500');
    expect(retypedAmount('12,5', 'nl-NL', 2, 3)).toBe('12,500');
    // An amount the new currency can't hold stays as typed, for the owner to fix.
    expect(retypedAmount('12.34', 'en-GB', 2, 0)).toBe('12.34');
    const fields = {
      ...emptyInvoiceFields(),
      currency: 'EUR',
      amountDue: 150000,
      vat: [{ vatCode: null, rate: '0', base: 150000, vat: 0 }],
      lines: [{ description: 'Paper', quantity: null, net: 150000, rate: '0' }],
    };
    expect(fieldsInCurrency(fields, 'JPY')).toMatchObject({
      currency: 'JPY',
      amountDue: 1500,
      vat: [{ base: 1500, vat: 0 }],
      lines: [{ net: 1500 }],
    });
    expect(fieldsInCurrency({ ...fields, amountDue: 150050 }, 'JPY')).toBeNull();
    expect(fieldsInCurrency(fields, 'USD')).toMatchObject({ currency: 'USD', amountDue: 150000 });
  });

  it('says a VAT choice changes nothing when no purchase here waits for its VAT', () => {
    // The purchase has its code already; only the supplier's VAT line waits.
    const lines = [
      full('4500', 10000, 0, { vatCode: 'nl_high', vatRate: '21', vatBase: 10000 }),
      full('1520', 2100, 0, { vatCode: 'review', vatRate: '21', vatBase: 10000 }),
      full('1600', 0, 12100, { itemRef: 'fcp_acme:2027001' }),
    ];
    expect(chooseVatLines(lines, 1, 'eu_services', CHART, '21')).toEqual({
      ok: false,
      missing: ['unchanged'],
    });
    // A choice that does change something is saved as before.
    expect(chooseVatLines(lines, 1, 'nl_high', CHART, null).ok).toBe(true);
  });
  it('drops a line’s open-item link when its account moves off receivables or payables', () => {
    const chart = [...CHART, account('1300', 'asset', 'receivables')];
    const payLine = full('1600', 12100, 0, { itemRef: 'fcp_acme:2027001' });
    const rows = draftRows([payLine, full('1100', 0, 12100)], null, 'en-GB');
    // Still on payables: keeps itemRef.
    expect(rowsToLines(rows, 'Payment', 2, 'en-GB', chart)?.[0]?.itemRef).toBe('fcp_acme:2027001');
    // Moved to receivables: keeps itemRef.
    const onAr = rows.map((r) => (r.key === 1 ? { ...r, account: '1300' } : r));
    expect(rowsToLines(onAr, 'Payment', 2, 'en-GB', chart)?.[0]?.itemRef).toBe('fcp_acme:2027001');
    // Moved to an expense account: drops itemRef.
    const onCost = rows.map((r) => (r.key === 1 ? { ...r, account: '4500' } : r));
    expect(rowsToLines(onCost, 'Payment', 2, 'en-GB', chart)?.[0]?.itemRef).toBeNull();
  });
});

describe('an exchange rate the owner types', () => {
  it('reads either decimal mark, and nothing that isn’t a rate above zero', () => {
    expect(fxRateOf('0,92')).toBe('0.92');
    expect(fxRateOf(' 1.0850 ')).toBe('1.0850');
    expect(fxRateOf('0')).toBeNull();
    expect(fxRateOf('1,2,3')).toBeNull();
    expect(fxRateOf('')).toBeNull();
  });
});

describe('reports', () => {
  it('lists every box of the return in order, totals even at zero, “to pay” strong', () => {
    const rows: VatRubricRow[] = [
      { rubric: '1a', base: 1260000, vat: 264600, baseWhole: 12600, vatWhole: 2646, lineCount: 3 },
      { rubric: '5g', base: null, vat: 136100, baseWhole: null, vatWhole: 1361, lineCount: 0 },
    ];
    const lines = vatLines(rows);
    expect(lines[0]).toMatchObject({ rubric: '1a', base: 12600, vat: 2646, zero: false });
    expect(lines.find((l) => l.rubric === '1b')?.zero).toBe(true);
    expect(lines.find((l) => l.rubric === '5a')?.zero).toBe(false);
    expect(lines.find((l) => l.rubric === '5g')).toMatchObject({ strong: true, vat: 1361 });
    expect(lines.map((l) => l.rubric).slice(-1)).toEqual(['5g']);
  });

  it('names the boxes Whombat fills only partly, and those it leaves to the owner', () => {
    const lines = vatLines([
      { rubric: '1d', base: 0, vat: 0, baseWhole: 0, vatWhole: 0, lineCount: 0, coverage: 'partial' },
      {
        rubric: '3c',
        base: 0,
        vat: null,
        baseWhole: 0,
        vatWhole: null,
        lineCount: 0,
        coverage: 'not_covered',
      },
      {
        rubric: '5d',
        base: null,
        vat: 0,
        baseWhole: null,
        vatWhole: 0,
        lineCount: 0,
        coverage: 'not_covered',
      },
    ]);
    expect(vatCoverage(lines)).toEqual({ partial: ['1d'], notCovered: ['3c', '5d'] });
  });

  it('counts the days an invoice is past its due date', () => {
    expect(daysLate('2027-04-05', '2027-04-14')).toBe(9);
    expect(daysLate('2027-04-14', '2027-04-14')).toBe(0);
    expect(daysLate('2027-05-09', '2027-04-14')).toBe(0);
  });

  it('says the comparison matches only when everything was compared, nothing differs and VAT waits on nothing', () => {
    const row = (status: ComparisonRow['status']): ComparisonRow => ({
      scope: 'account',
      key: '1100',
      name: 'Bank',
      ours: 1000,
      theirs: status === 'same' ? 1000 : 0,
      difference: status === 'same' ? 0 : 1000,
      differenceId: null,
      status,
    });
    const both = { vat: true, balances: true };
    expect(comparisonState({ rows: [row('same')], hasReference: both, vatToReview: 0 })).toEqual({
      open: 0,
      explained: 0,
      missing: [],
      notCompared: [],
      vatToReview: 0,
      allSame: true,
    });
    // An explained €10 is still a difference.
    expect(comparisonState({ rows: [row('explained')], hasReference: both, vatToReview: 0 })).toMatchObject({
      open: 0,
      explained: 1,
      allSame: false,
    });
    expect(comparisonState({ rows: [row('open'), row('explained')], hasReference: both })).toMatchObject({
      open: 1,
      explained: 1,
      allSame: false,
    });
    // Only one side of the accountant's figures supplied.
    expect(
      comparisonState({ rows: [row('same')], hasReference: { vat: false, balances: true }, vatToReview: 4 }),
    ).toMatchObject({ missing: ['vat'], vatToReview: 0, allSame: false });
    // Matching VAT figures while the return still waits on lines.
    expect(comparisonState({ rows: [row('same')], hasReference: both, vatToReview: 2 })).toMatchObject({
      vatToReview: 2,
      allSame: false,
    });
  });

  it('counts a figure the accountant’s leave out as not compared, never as a match', () => {
    // A €100 sale with €21 VAT, the accountant's balances alike, and a return of the VAT only.
    const vatRow = (column: 'base' | 'vat', ours: number, theirs: number | null): ComparisonRow => ({
      scope: 'vat_rubric',
      key: column === 'base' ? '1a.base' : '1a',
      column,
      name: null,
      ours,
      theirs,
      difference: theirs === null ? ours : ours - theirs,
      differenceId: null,
      status: theirs === null ? 'no_reference' : ours === theirs ? 'same' : 'open',
    });
    const account = (key: string, ours: number): ComparisonRow => ({
      scope: 'account',
      key,
      name: null,
      ours,
      theirs: ours,
      difference: 0,
      differenceId: null,
      status: 'same',
    });
    const rows = [
      vatRow('vat', 2100, 2100),
      vatRow('base', 10000, null),
      account('1300', 12100),
      account('8000', -10000),
      account('1500', -2100),
    ];
    const state = comparisonState({ rows, hasReference: { vat: true, balances: true }, vatToReview: 0 });
    expect(state).toMatchObject({ open: 0, explained: 0, missing: [], allSame: false });
    expect(state.notCompared.map((r) => r.key)).toEqual(['1a.base']);
    // A side not supplied at all is said once as missing, not row by row.
    const noBalances = comparisonState({
      rows: rows.map((r) => (r.scope === 'account' ? { ...r, theirs: null, status: 'no_reference' } : r)),
      hasReference: { vat: true, balances: false },
      vatToReview: 0,
    });
    expect(noBalances.missing).toEqual(['balances']);
    expect(noBalances.notCompared.map((r) => r.key)).toEqual(['1a.base']);
  });

  it('names the files the accountant’s figures came from only when an import stored every side compared', () => {
    const vatFile = {
      importId: 'fim_vatq1',
      documentId: 'fdc_vatq1',
      importedAt: '2027-04-02T09:00:00.000Z',
    };
    const xafFile = { importId: 'fim_xaf', documentId: 'fdc_xaf', importedAt: '2027-04-03T09:00:00.000Z' };
    const both = { vat: true, balances: true };
    expect(comparisonSources({ hasReference: both, sources: { vat: vatFile, balances: xafFile } })).toEqual([
      vatFile,
      xafFile,
    ]);
    expect(
      comparisonSources({
        hasReference: { vat: true, balances: false },
        sources: { vat: vatFile, balances: null },
      }),
    ).toEqual([vatFile]);
    // The balances typed in, or stored by more than one import: no file speaks for them.
    expect(comparisonSources({ hasReference: both, sources: { vat: vatFile, balances: null } })).toBeNull();
    // An older box says nothing of where they came from.
    expect(comparisonSources({ hasReference: both })).toBeNull();
  });
});

describe('imports', () => {
  const summary = {
    entries: 0,
    entryIds: [],
    corrects: [],
    accountsAdded: 0,
    openItems: 0,
    statements: 0,
    statementsSkipped: 0,
    bankLines: 0,
    bankLinesSkipped: 0,
    payrollRuns: 0,
    payrollRunsSkipped: 0,
    proposals: 0,
    referenceRows: 0,
  };

  it('says a changed pay run apart from one that was there already', () => {
    expect(
      importSummaryParts({
        kind: 'payroll_csv',
        summary: { ...summary, payrollRuns: 1, payrollRunsSkipped: 1, payrollRunsChanged: 1 },
      }),
    ).toEqual([
      { key: 'fin.imp.sum.payrollRuns', n: 1 },
      { key: 'fin.imp.sum.skipped', n: 1 },
      { key: 'fin.imp.sum.changedRuns', n: 1 },
    ]);
  });

  it('says what a finished import brought, and nothing before it is done', () => {
    expect(importSummaryParts({ kind: 'xaf', summary: { ...summary, entries: 1, openItems: 5 } })).toEqual([
      { key: 'fin.imp.sum.opening' },
      { key: 'fin.imp.sum.openItems', n: 5 },
    ]);
    expect(
      importSummaryParts({ kind: 'camt053', summary: { ...summary, bankLines: 21, bankLinesSkipped: 2 } }),
    ).toEqual([
      { key: 'fin.imp.sum.lines', n: 21 },
      { key: 'fin.imp.sum.skipped', n: 2 },
    ]);
    expect(
      importSummaryParts({ kind: 'reference_vat_csv', summary: { ...summary, referenceRows: 18 } }),
    ).toEqual([{ key: 'fin.imp.sum.boxes', n: 18 }]);
    expect(importSummaryParts({ kind: 'camt053', summary })).toEqual([{ key: 'fin.imp.sum.nothing' }]);
    expect(importSummaryParts({ kind: 'camt053', summary: null })).toEqual([]);
  });
});

describe('months', () => {
  const months = [
    month('2027-01', 'reopened'),
    month('2027-02', 'closed'),
    month('2027-03', 'open'),
    month('2027-04', 'open'),
  ];

  it('offers the first open month that is over to close next', () => {
    expect(nextToClose(months, '2027-04-14')?.period).toBe('2027-03');
    expect(nextToClose(months, '2027-03-14')).toBeNull();
  });

  it('says the last closed month', () => {
    expect(lastClosed(months)?.period).toBe('2027-02');
    expect(lastClosed([month('2027-01', 'open')])).toBeNull();
  });
});

describe('refusals', () => {
  it('has words for each Finance code, then for the HTTP answer', () => {
    expect(refusalKey({ code: 'stale', status: 409 })).toBe('fin.err.stale');
    expect(refusalKey({ code: 'closed_period', status: 409 })).toBe('fin.err.closed_period');
    expect(refusalKey({ code: 'needs_look', status: 409 })).toBe('fin.err.needs_look');
    expect(refusalKey({ code: 'look_timeout', status: 503 })).toBe('fin.err.look_timeout');
    expect(refusalKey({ code: 'proposal_problems', status: 409, reason: 'before_start' })).toBe(
      'fin.err.before_start',
    );
    expect(refusalKey({ code: 'closed_period', status: 409, reason: 'closed_period' })).toBe(
      'fin.err.closed_month',
    );
    expect(refusalKey({ code: 'in_use', status: 409, reason: 'own_account_line' })).toBe(
      'fin.err.own_account_line_answer',
    );
    expect(refusalKey({ code: 'draft_outdated', status: 409, reason: 'own_account_line' })).toBe(
      'fin.err.own_account_line',
    );
    // Whombat's draft for an invoice dated after its business stopped.
    expect(refusalKey({ code: 'draft_outdated', status: 409, reason: 'business_stopped' })).toBe(
      'fin.err.business_stopped',
    );
    expect(refusalKey({ code: 'bad_request', status: 400, reason: 'vat_period_mismatch' })).toBe(
      'fin.err.vat_period_mismatch',
    );
    expect(refusalKey({ code: 'bad_request', status: 400, reason: 'obligation_not_applicable' })).toBe(
      'fin.err.obligation_not_applicable',
    );
    expect(refusalKey({ code: 'not_found', status: 404 })).toBe('fin.err.not_found');
    expect(refusalKey({ code: 'validation_failed', status: 400 })).toBe('fin.err.invalid');
    expect(refusalKey({ code: 'internal', status: 500 })).toBe('fin.err.failed');
    expect(refusalKey(null)).toBe('fin.err.failed');
  });

  it('has words for each receipt refusal by its reason, whatever its code', () => {
    expect(refusalKey({ code: 'validation_failed', status: 400, reason: 'receipt_typed' })).toBe(
      'fin.err.receipt_typed',
    );
    expect(refusalKey({ code: 'conflict', status: 409, reason: 'line_has_receipt' })).toBe(
      'fin.err.line_has_receipt',
    );
    expect(refusalKey({ code: 'conflict', status: 409, reason: 'already_in_finance' })).toBe(
      'fin.err.already_in_finance',
    );
    expect(refusalKey({ code: 'validation_failed', status: 400, reason: 'currency_needed' })).toBe(
      'fin.err.currency_needed',
    );
  });
});
