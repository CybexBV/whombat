import { describe, expect, it } from 'vitest';
import type { InvoiceFields, ProposalLine, VatCode } from '../domain/finance.js';
import {
  type BookingAccount,
  booksReverseChargeWithoutInput,
  buildInvoiceProposal,
  proposalLine,
  proposalProblems,
  reverseChargeMisfits,
  reverseChargeRelatedLines,
  withReverseChargeVat,
} from './booking.js';
import { checkFields, emptyInvoiceFields } from './fields.js';
import { vatItemFromLedgerLine, vatReturn } from './vat-nl.js';
import {
  applyVatFilingRecords,
  applyVatSchemeChange,
  booksReverseChargeDue,
  classifyNoReturnsVatDraft,
  classifyPurchaseBooking,
  creditNoteBookingMisfit,
  draftBooksNoInputVat,
  isGrossDraftOfTaxedPurchase,
  NL_EU_GOODS_ACQUISITION_THRESHOLD_CENTS,
  NL_KOR_TURNOVER_LIMIT_CENTS,
  rangeFilesRegularReturn,
  rangeIncludesKor,
  reconstructVatSchemesFromChanges,
  resolveGrossPurchaseCode,
  standardVatSpans,
  validateVatSchemes,
  vatFilingForScheme,
  vatFilingFromSchemes,
  vatSchemeForRange,
  vatSchemeOn,
  vatSchemeRefDay,
} from './vat-scheme.js';

const ACCOUNTS: BookingAccount[] = [
  { code: '1100', type: 'asset', role: 'bank', activeFrom: null, activeUntil: null },
  { code: '1300', type: 'asset', role: 'receivables', activeFrom: null, activeUntil: null },
  { code: '1510', type: 'liability', role: 'vat_payable', activeFrom: null, activeUntil: null },
  { code: '1520', type: 'asset', role: 'vat_receivable', activeFrom: null, activeUntil: null },
  { code: '1530', type: 'liability', role: 'vat_reverse_charge', activeFrom: null, activeUntil: null },
  { code: '1600', type: 'liability', role: 'payables', activeFrom: null, activeUntil: null },
  { code: '1990', type: 'asset', role: 'suspense', activeFrom: null, activeUntil: null },
  { code: '4100', type: 'expense', role: null, activeFrom: null, activeUntil: null },
  { code: '8000', type: 'revenue', role: null, activeFrom: null, activeUntil: null },
  { code: '9990', type: 'expense', role: 'rounding', activeFrom: null, activeUntil: null },
];

const accountByCode = new Map(ACCOUNTS.map((a) => [a.code, a]));
const accountOf = (l: { accountCode: string }) => accountByCode.get(l.accountCode);

function purchaseFields(overrides: Partial<InvoiceFields> = {}): InvoiceFields {
  return {
    ...emptyInvoiceFields(),
    documentType: 'invoice',
    invoiceNumber: 'INV-100',
    issueDate: '2026-02-10',
    currency: 'EUR',
    supplier: {
      ...emptyInvoiceFields().supplier,
      name: 'Kantoorspullen B.V.',
      vatId: 'NL000099998B57',
    },
    totalNet: 10000,
    totalVat: 2100,
    totalGross: 12100,
    amountDue: 12100,
    vat: [{ vatCode: 'nl_high', rate: '21', base: 10000, vat: 2100 }],
    ...overrides,
  };
}

describe('dated VAT schemes: validation, resolution, transitions and reconstruction', () => {
  it('keeps Belastingdienst thresholds accurate', () => {
    expect(NL_KOR_TURNOVER_LIMIT_CENTS).toBe(2_000_000);
    expect(NL_EU_GOODS_ACQUISITION_THRESHOLD_CENTS).toBe(1_000_000);
  });

  it('validates dates, end-before-start and overlapping periods', () => {
    expect(validateVatSchemes([{ startsOn: '2026-02-30', endsOn: null, scheme: 'kor' }])).toEqual({
      ok: false,
      error: 'invalid_date',
    });
    expect(validateVatSchemes([{ startsOn: '2026-04-01', endsOn: '2026-03-31', scheme: 'kor' }])).toEqual({
      ok: false,
      error: 'end_before_start',
    });
    expect(
      validateVatSchemes([
        { startsOn: '2026-01-01', endsOn: '2026-06-30', scheme: 'kor' },
        { startsOn: '2026-06-30', endsOn: null, scheme: 'standard' },
      ]),
    ).toEqual({ ok: false, error: 'overlap' });
    expect(
      validateVatSchemes([
        { startsOn: '2026-07-01', endsOn: null, scheme: 'standard' },
        { startsOn: '2026-01-01', endsOn: '2026-06-30', scheme: 'kor' },
      ]),
    ).toEqual({
      ok: true,
      periods: [
        { startsOn: '2026-01-01', endsOn: '2026-06-30', scheme: 'kor' },
        { startsOn: '2026-07-01', endsOn: null, scheme: 'standard' },
      ],
    });
  });

  it('resolves scheme on a day and over multi-day ranges', () => {
    const schemes = [
      { startsOn: '2026-01-01', endsOn: '2026-03-31', scheme: 'kor' as const },
      { startsOn: '2026-04-01', endsOn: '2026-09-30', scheme: 'standard' as const },
      { startsOn: '2026-10-01', endsOn: null, scheme: 'exempt' as const },
    ];
    expect(vatSchemeOn(schemes, '2025-12-15', 'kor')).toBe('standard');
    expect(vatSchemeOn(schemes, '2026-02-15', 'returns')).toBe('kor');
    expect(vatSchemeOn(schemes, '2026-05-01', 'kor')).toBe('standard');
    expect(vatSchemeOn(schemes, '2026-10-01', 'returns')).toBe('exempt');
    expect(vatSchemeOn([], '2026-02-15', null)).toBeNull();
    expect(vatSchemeOn([], '2026-02-15', 'kor')).toBe('kor');

    expect(vatSchemeForRange(schemes, '2026-01-01', '2026-03-31')).toBe('kor');
    expect(vatSchemeForRange(schemes, '2026-04-01', '2026-06-30')).toBe('standard');
    expect(vatSchemeForRange(schemes, '2026-01-01', '2026-06-30')).toBe('changed');
    expect(vatSchemeForRange(schemes, '2026-10-01', '2026-12-31')).toBe('exempt');
    expect(rangeIncludesKor(schemes, '2026-01-01', '2026-06-30')).toBe(true);
    expect(rangeIncludesKor(schemes, '2026-04-01', '2026-12-31')).toBe(false);
  });

  it('applies scheme changes cleanly and reconstructs history from release-B vatFiling changes', () => {
    const confirmed = applyVatSchemeChange([], {
      startDate: '2026-01-01',
      nextScheme: 'kor',
      effectiveFrom: '2026-01-01',
    });
    expect(confirmed).toEqual([{ startsOn: '2026-01-01', endsOn: null, scheme: 'kor' }]);

    const left = applyVatSchemeChange(confirmed, {
      startDate: '2026-01-01',
      nextScheme: 'standard',
      effectiveFrom: '2026-04-01',
    });
    expect(left).toEqual([
      { startsOn: '2026-01-01', endsOn: '2026-03-31', scheme: 'kor' },
      { startsOn: '2026-04-01', endsOn: null, scheme: 'standard' },
    ]);

    // Switching returns -> mixed keeps the prior KOR boundary intact.
    const mixed = applyVatSchemeChange(left, {
      startDate: '2026-01-01',
      nextScheme: 'standard',
      effectiveFrom: '2026-06-01',
    });
    expect(mixed).toEqual(left);
    expect(vatFilingForScheme('standard', 'mixed')).toBe('mixed');
    expect(vatFilingForScheme('standard', 'unity')).toBe('unity');
    expect(vatFilingForScheme('standard', 'kor')).toBe('returns');

    // Release B dated the strip's first answer with the day it was pressed, and its KOR covered every day: with no
    // purchase posted before it, the rebuilt KOR starts on the books' first day.
    const reconstructed = reconstructVatSchemesFromChanges('2026-01-01', 'returns', [
      { effectiveFrom: '2026-03-10', oldFiling: null, newFiling: 'kor' },
      { effectiveFrom: '2026-04-01', oldFiling: 'kor', newFiling: 'returns' },
    ]);
    expect(reconstructed).toEqual(left);
  });

  it('dates a first KOR answer given after a posted purchase from that day', () => {
    expect(
      reconstructVatSchemesFromChanges('2026-01-01', 'kor', [
        { effectiveFrom: '2026-03-10', oldFiling: null, newFiling: 'kor', purchasePostedBefore: true },
      ]),
    ).toEqual([
      { startsOn: '2026-01-01', endsOn: '2026-03-09', scheme: 'standard' },
      { startsOn: '2026-03-10', endsOn: null, scheme: 'kor' },
    ]);
    expect(
      reconstructVatSchemesFromChanges('2026-01-01', 'exempt', [
        { effectiveFrom: '2026-03-10', oldFiling: null, newFiling: 'exempt', purchasePostedBefore: false },
      ]),
    ).toEqual([{ startsOn: '2026-01-01', endsOn: null, scheme: 'exempt' }]);
  });

  it('treats a cleared confirmation as a reset and keeps periods when only the way of filing changes', () => {
    const kor = [
      { startsOn: '2026-01-01', endsOn: '2026-03-31', scheme: 'kor' as const },
      { startsOn: '2026-04-01', endsOn: null, scheme: 'standard' as const },
    ];
    expect(
      applyVatFilingRecords(kor, '2026-01-01', [
        { effectiveFrom: '2026-05-01', oldFiling: 'returns', newFiling: null },
      ]),
    ).toEqual([]);
    expect(
      reconstructVatSchemesFromChanges('2026-01-01', null, [
        { effectiveFrom: '2026-02-01', oldFiling: null, newFiling: 'kor' },
        { effectiveFrom: '2026-05-01', oldFiling: 'kor', newFiling: null },
      ]),
    ).toEqual([]);
    // Cleared and confirmed again: nothing of the history before the clear comes back.
    expect(
      reconstructVatSchemesFromChanges('2026-01-01', 'returns', [
        { effectiveFrom: '2026-02-01', oldFiling: null, newFiling: 'kor' },
        { effectiveFrom: '2026-05-01', oldFiling: 'kor', newFiling: null },
        { effectiveFrom: '2026-05-02', oldFiling: null, newFiling: 'returns' },
      ]).some((p) => p.scheme === 'kor'),
    ).toBe(false);
    for (const next of ['mixed', 'unity', 'returns'] as const) {
      expect(
        applyVatFilingRecords(kor, '2026-01-01', [
          { effectiveFrom: '2026-06-01', oldFiling: 'returns', newFiling: next },
        ]),
      ).toEqual(kor);
    }
  });

  it('refuses scheme days after today, except a first period on the books’ own first day', () => {
    const bounds = { today: '2026-12-03', startDate: '2026-01-01' };
    expect(validateVatSchemes([{ startsOn: '2026-12-10', endsOn: null, scheme: 'kor' }], bounds)).toEqual({
      ok: false,
      error: 'future',
    });
    expect(
      validateVatSchemes(
        [
          { startsOn: '2026-01-01', endsOn: '2026-12-03', scheme: 'kor' },
          { startsOn: '2026-12-04', endsOn: null, scheme: 'standard' },
        ],
        bounds,
      ),
    ).toEqual({ ok: false, error: 'future' });
    expect(validateVatSchemes([{ startsOn: '2026-12-03', endsOn: null, scheme: 'kor' }], bounds).ok).toBe(
      true,
    );
    const ahead = { today: '2026-12-03', startDate: '2027-01-01' };
    expect(validateVatSchemes([{ startsOn: '2027-01-01', endsOn: null, scheme: 'kor' }], ahead).ok).toBe(
      true,
    );
    expect(validateVatSchemes([{ startsOn: '2027-02-01', endsOn: null, scheme: 'kor' }], ahead).ok).toBe(
      false,
    );
    expect(vatSchemeRefDay('2026-12-03', '2027-01-01')).toBe('2027-01-01');
    expect(vatSchemeRefDay('2026-12-03', '2026-01-01')).toBe('2026-12-03');
    // Today's `vatFiling` follows the last period.
    expect(vatFilingFromSchemes('returns', [{ startsOn: '2026-01-01', endsOn: null, scheme: 'kor' }])).toBe(
      'kor',
    );
    expect(
      vatFilingFromSchemes('kor', [
        { startsOn: '2026-01-01', endsOn: '2026-03-31', scheme: 'kor' },
        { startsOn: '2026-04-01', endsOn: null, scheme: 'standard' },
      ]),
    ).toBe('returns');
    expect(
      vatFilingFromSchemes('unity', [{ startsOn: '2026-01-01', endsOn: '2026-03-31', scheme: 'kor' }]),
    ).toBe('unity');
  });

  it('gives a quarter a regular return only when its books’ days hold standard days', () => {
    const korThenExempt = [
      { startsOn: '2026-01-01', endsOn: '2026-02-14', scheme: 'kor' as const },
      { startsOn: '2026-02-15', endsOn: null, scheme: 'exempt' as const },
    ];
    expect(vatSchemeForRange(korThenExempt, '2026-01-01', '2026-03-31')).toBe('exempt');
    expect(rangeFilesRegularReturn(vatSchemeForRange(korThenExempt, '2026-01-01', '2026-03-31'))).toBe(false);
    // Books that start mid-quarter on KOR: the days before they started are no part of it.
    const lateStart = [{ startsOn: '2026-02-15', endsOn: null, scheme: 'kor' as const }];
    expect(vatSchemeForRange(lateStart, '2026-01-01', '2026-03-31')).toBe('changed');
    expect(vatSchemeForRange(lateStart, '2026-01-01', '2026-03-31', null, '2026-02-15')).toBe('kor');
    expect(rangeFilesRegularReturn('changed')).toBe(true);
    expect(rangeFilesRegularReturn('standard')).toBe(true);
  });
});

describe('standardVatSpans', () => {
  it('gives the standard days of a range: standard periods and days outside every period', () => {
    const periods = [
      { startsOn: '2026-02-01', endsOn: '2026-04-30', scheme: 'kor' as const },
      { startsOn: '2026-05-01', endsOn: '2026-05-31', scheme: 'standard' as const },
      { startsOn: '2026-06-15', endsOn: null, scheme: 'exempt' as const },
    ];
    expect(standardVatSpans(periods, '2026-01-01', '2026-12-31')).toEqual([
      { from: '2026-01-01', to: '2026-01-31' },
      { from: '2026-05-01', to: '2026-05-31' },
      { from: '2026-06-01', to: '2026-06-14' },
    ]);
    expect(standardVatSpans(periods, '2026-04-01', '2026-04-30')).toEqual([]);
    expect(standardVatSpans(periods, '2026-05-10', '2026-06-20')).toEqual([
      { from: '2026-05-10', to: '2026-05-31' },
      { from: '2026-06-01', to: '2026-06-14' },
    ]);
    expect(standardVatSpans([], '2026-01-01', '2026-12-31')).toEqual([]);
  });
});

describe('gross purchase drafting, credit notes and no-input-VAT reverse charge', () => {
  it('drafts purchases gross in KOR/exempt periods even when rate differs from learned default or supplier is foreign', () => {
    // 9% invoice from supplier whose learned default is 21%.
    const built = buildInvoiceProposal({
      kind: 'purchase_invoice',
      fields: purchaseFields({
        totalNet: 10000,
        totalVat: 900,
        totalGross: 10900,
        amountDue: 10900,
        vat: [{ vatCode: null, rate: '9', base: 10000, vat: 900 }],
      }),
      accounts: ACCOUNTS,
      baseCurrency: 'EUR',
      counterparty: {
        id: 'fcp_sup',
        name: 'Kantoorspullen B.V.',
        defaultAccountCode: '4100',
        defaultVatCode: 'nl_high',
        vatId: 'NL000099998B57',
      },
      vatScheme: 'kor',
    });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.notes).not.toContain('vat_review');
    expect(built.lines).toHaveLength(2);
    expect(built.lines[0]).toMatchObject({
      accountCode: '4100',
      debit: 10900,
      credit: 0,
      vatCode: 'none',
      vatRate: null,
      vatBase: null,
    });
    expect(built.lines[1]).toMatchObject({ accountCode: '1600', debit: 0, credit: 10900 });
    expect(
      proposalProblems({
        lines: built.lines,
        entryDate: built.entryDate,
        accounts: ACCOUNTS,
        noInputVat: true,
      }),
    ).toEqual([]);

    // Foreign 19% supplier VAT also folds cleanly into gross cost with no `vat_receivable` required.
    const noVatRecChart = ACCOUNTS.filter((a) => a.role !== 'vat_receivable');
    const foreign = buildInvoiceProposal({
      kind: 'purchase_invoice',
      fields: purchaseFields({
        supplier: { ...emptyInvoiceFields().supplier, name: 'Berlin GmbH', vatId: 'DE123456789' },
        totalNet: 10000,
        totalVat: 1900,
        totalGross: 11900,
        amountDue: 11900,
        vat: [{ vatCode: null, rate: '19', base: 10000, vat: 1900 }],
      }),
      accounts: noVatRecChart,
      baseCurrency: 'EUR',
      counterparty: {
        id: 'fcp_de',
        name: 'Berlin GmbH',
        defaultAccountCode: '4100',
        defaultVatCode: null,
        vatId: 'DE123456789',
      },
      vatScheme: 'exempt',
    });
    expect(foreign.ok).toBe(true);
    if (!foreign.ok) return;
    expect(foreign.lines[0]).toMatchObject({ accountCode: '4100', debit: 11900, vatCode: 'none' });
  });

  it('books reverse-charged purchases in KOR/exempt with non-deductible VAT cost and VAT due, no input VAT', () => {
    const built = buildInvoiceProposal({
      kind: 'purchase_invoice',
      fields: purchaseFields({
        supplier: { ...emptyInvoiceFields().supplier, name: 'Dublin Cloud Ltd', vatId: 'IE1234567X' },
        totalNet: 10000,
        totalVat: 0,
        totalGross: 10000,
        amountDue: 10000,
        vat: [{ vatCode: 'eu_services', rate: '0', base: 10000, vat: 0 }],
      }),
      accounts: ACCOUNTS,
      baseCurrency: 'EUR',
      counterparty: {
        id: 'fcp_ie',
        name: 'Dublin Cloud Ltd',
        defaultAccountCode: '4100',
        defaultVatCode: 'eu_services',
        vatId: 'IE1234567X',
      },
      vatScheme: 'kor',
      reverseChargeRate: '21',
    });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.notes).not.toContain('vat_review');
    expect(built.lines.some((l) => l.accountCode === '1520')).toBe(false);
    expect(built.lines).toHaveLength(4);
    expect(built.lines[0]).toMatchObject({
      accountCode: '4100',
      debit: 10000,
      vatCode: 'eu_services',
      vatRate: '21',
      vatBase: 10000,
    });
    expect(built.lines[1]).toMatchObject({
      accountCode: '4100',
      debit: 2100,
      vatCode: 'none',
      vatRate: null,
      vatBase: null,
    });
    expect(built.lines[2]).toMatchObject({
      accountCode: '1530',
      credit: 2100,
      vatCode: 'eu_services',
      vatRate: '21',
      vatBase: 10000,
    });
    expect(built.lines[3]).toMatchObject({ accountCode: '1600', credit: 10000 });

    // Standard reverse-charge check refuses it, while `allowNoInputVat` accepts it.
    expect(reverseChargeMisfits(built.lines, ACCOUNTS, 'EUR')).toEqual([0, 2]);
    expect(reverseChargeMisfits(built.lines, ACCOUNTS, 'EUR', { allowNoInputVat: true })).toEqual([]);
    expect(
      proposalProblems({
        lines: built.lines,
        entryDate: built.entryDate,
        accounts: ACCOUNTS,
        noInputVat: true,
      }),
    ).toEqual([]);
    expect(reverseChargeRelatedLines(built.lines, 0, ACCOUNTS)).toEqual([1, 2]);

    // VAT return reports box 4b base=10000, vat=2100, 5a=2100, 5b=0, 5g=2100.
    const items = built.lines.flatMap((l, i) => {
      const acc = accountOf(l);
      if (!acc) return [];
      const item = vatItemFromLedgerLine(
        { ref: `l${i}`, vatCode: l.vatCode, debit: l.debit, credit: l.credit },
        acc,
      );
      return item ? [item] : [];
    });
    const ret = vatReturn(items);
    const box = (r: string) => ret.rubrics.find((x) => x.rubric === r);
    expect(box('4b')).toMatchObject({ base: 10000, vat: 2100 });
    expect(box('5a')?.vat).toBe(2100);
    expect(box('5b')?.vat).toBe(0);
    expect(box('5g')?.vat).toBe(2100);
    expect(ret.toReview).toEqual([]);
  });

  it('adds non-deductible cost + due lines via withReverseChargeVat when noInputVat is true', () => {
    const base: ProposalLine[] = [
      proposalLine('4100', 10000, { vatCode: 'eu_services', vatRate: null, vatBase: 10000 }),
      proposalLine('1600', -10000),
    ];
    const out = withReverseChargeVat(base, 0, { accounts: ACCOUNTS, rate: '21', noInputVat: true });
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.lines.some((l) => l.accountCode === '1520')).toBe(false);
    expect(out.lines).toHaveLength(4);
    expect(reverseChargeMisfits(out.lines, ACCOUNTS, 'EUR', { allowNoInputVat: true })).toEqual([]);
    expect(reverseChargeRelatedLines(out.lines, 0, ACCOUNTS)).toEqual([1, 2]);
  });

  it('drafts purchase credit notes gross only when purchaseMode is gross and classifies booked purchases', () => {
    const grossBooking = [proposalLine('4100', 12100, { vatCode: 'none' }), proposalLine('1600', -12100)];
    const stdBooking = [
      proposalLine('4100', 10000, { vatCode: 'nl_high', vatRate: '21', vatBase: 10000 }),
      proposalLine('1520', 2100, { vatCode: 'nl_high', vatRate: '21', vatBase: 10000 }),
      proposalLine('1600', -12100),
    ];
    const rcNoInputBooking = [
      proposalLine('4100', 10000, { vatCode: 'eu_services', vatRate: '21', vatBase: 10000 }),
      proposalLine('4100', 2100, { vatCode: 'none' }),
      proposalLine('1530', -2100, { vatCode: 'eu_services', vatRate: '21', vatBase: 10000 }),
      proposalLine('1600', -10000),
    ];
    expect(classifyPurchaseBooking(grossBooking, accountOf)).toBe('gross');
    expect(classifyPurchaseBooking(stdBooking, accountOf)).toBe('standard');
    expect(classifyPurchaseBooking(rcNoInputBooking, accountOf)).toBe('reverse_charge_no_input');
    // No input VAT is no split VAT.
    for (const code of ['nl_exempt', 'nl_zero'] as const) {
      expect(
        classifyPurchaseBooking(
          [proposalLine('4100', 10000, { vatCode: code }), proposalLine('1600', -10000)],
          accountOf,
        ),
      ).toBe('no_vat');
    }

    // Without explicit `purchaseMode: 'gross'`, a purchase credit note in KOR stays standard (never silently gross).
    const stdCredit = buildInvoiceProposal({
      kind: 'purchase_credit_note',
      fields: purchaseFields({
        documentType: 'credit_note',
        invoiceNumber: 'CN-1',
        creditedInvoiceNumber: 'INV-1',
      }),
      accounts: ACCOUNTS,
      baseCurrency: 'EUR',
      counterparty: {
        id: 'fcp_sup',
        name: 'Kantoorspullen B.V.',
        defaultAccountCode: '4100',
        defaultVatCode: null,
      },
      vatScheme: 'kor',
    });
    expect(stdCredit.ok).toBe(true);
    if (stdCredit.ok) {
      expect(stdCredit.lines.some((l) => l.accountCode === '1520')).toBe(true);
    }

    // With `purchaseMode: 'gross'`, the purchase credit note drafts gross even if dated in a standard period.
    const grossCredit = buildInvoiceProposal({
      kind: 'purchase_credit_note',
      fields: purchaseFields({
        documentType: 'credit_note',
        invoiceNumber: 'CN-2',
        creditedInvoiceNumber: 'INV-2',
      }),
      accounts: ACCOUNTS,
      baseCurrency: 'EUR',
      counterparty: {
        id: 'fcp_sup',
        name: 'Kantoorspullen B.V.',
        defaultAccountCode: '4100',
        defaultVatCode: null,
      },
      vatScheme: 'standard',
      purchaseMode: 'gross',
    });
    expect(grossCredit.ok).toBe(true);
    if (grossCredit.ok) {
      expect(grossCredit.lines).toHaveLength(2);
      expect(grossCredit.lines[0]).toMatchObject({ accountCode: '4100', credit: 12100, vatCode: 'none' });
    }
  });

  it('classifies KOR/exempt drafts into look reasons and ready notes accurately', () => {
    // Sales with VAT -> vat_sale_in_no_returns.
    expect(
      classifyNoReturnsVatDraft({
        scheme: 'kor',
        draftKind: 'sales',
        dossierKind: 'sales_invoice',
        lines: [
          proposalLine('1300', 12100),
          proposalLine('8000', -10000, { vatCode: 'nl_high', vatRate: '21' }),
          proposalLine('1510', -2100, { vatCode: 'nl_high', vatRate: '21', vatBase: 10000 }),
        ],
        accountOf,
      }),
    ).toEqual({ lookReasons: [{ code: 'vat_sale_in_no_returns', vatScheme: 'kor' }], readyNotes: [] });

    // EU goods purchase without input VAT -> vat_eu_goods_threshold look reason.
    expect(
      classifyNoReturnsVatDraft({
        scheme: 'kor',
        draftKind: 'purchase',
        dossierKind: 'purchase_invoice',
        lines: [
          proposalLine('4100', 10000, { vatCode: 'eu_goods', vatRate: '21', vatBase: 10000 }),
          proposalLine('4100', 2100, { vatCode: 'none' }),
          proposalLine('1530', -2100, { vatCode: 'eu_goods', vatRate: '21', vatBase: 10000 }),
          proposalLine('1600', -10000),
        ],
        accountOf,
      }),
    ).toEqual({ lookReasons: [{ code: 'vat_eu_goods_threshold', vatScheme: 'kor' }], readyNotes: [] });

    // EU services purchase without input VAT -> ready with incidental_vat_return note.
    expect(
      classifyNoReturnsVatDraft({
        scheme: 'exempt',
        draftKind: 'purchase',
        dossierKind: 'purchase_invoice',
        lines: [
          proposalLine('4100', 10000, { vatCode: 'eu_services', vatRate: '21', vatBase: 10000 }),
          proposalLine('4100', 2100, { vatCode: 'none' }),
          proposalLine('1530', -2100, { vatCode: 'eu_services', vatRate: '21', vatBase: 10000 }),
          proposalLine('1600', -10000),
        ],
        accountOf,
      }),
    ).toEqual({
      lookReasons: [],
      readyNotes: [{ code: 'incidental_vat_return', vatScheme: 'exempt', kind: 'reverse_charge' }],
    });

    // Purchase credit note crediting a VAT-booked invoice -> vat_credit_note_scheme.
    expect(
      classifyNoReturnsVatDraft({
        scheme: 'kor',
        draftKind: 'credit_note',
        dossierKind: 'purchase_credit_note',
        creditedBooking: 'standard',
        lines: [
          proposalLine('4100', -10000, { vatCode: 'nl_high', vatRate: '21', vatBase: -10000 }),
          proposalLine('1520', -2100, { vatCode: 'nl_high', vatRate: '21', vatBase: -10000 }),
          proposalLine('1600', 12100),
        ],
        accountOf,
      }),
    ).toEqual({
      lookReasons: [{ code: 'vat_credit_note_scheme', vatScheme: 'kor', why: 'booked_with_vat' }],
      readyNotes: [],
    });

    // A credit note on an invoice booked without VAT, which touches no return on either side: nothing to check.
    expect(
      classifyNoReturnsVatDraft({
        scheme: 'kor',
        draftKind: 'credit_note',
        dossierKind: 'purchase_credit_note',
        creditedBooking: 'no_vat',
        lines: [proposalLine('4100', -10000, { vatCode: 'none' }), proposalLine('1600', 10000)],
        accountOf,
      }),
    ).toEqual({ lookReasons: [], readyNotes: [] });
  });

  it('flags a KOR sale only when it charges VAT', () => {
    const freeSale = classifyNoReturnsVatDraft({
      scheme: 'kor',
      draftKind: 'sales',
      dossierKind: 'sales_invoice',
      lines: [
        proposalLine('1300', 10000),
        proposalLine('8000', -10000, { vatCode: 'nl_high', vatRate: '0' }),
      ],
      accountOf,
    });
    expect(freeSale.lookReasons.map((r) => r.code)).not.toContain('vat_sale_in_no_returns');
    const charged = classifyNoReturnsVatDraft({
      scheme: 'kor',
      draftKind: 'sales',
      dossierKind: 'sales_invoice',
      lines: [
        proposalLine('1300', 12100),
        proposalLine('8000', -12100, { vatCode: 'nl_high', vatRate: '21' }),
      ],
      accountOf,
    });
    expect(charged.lookReasons.map((r) => r.code)).toContain('vat_sale_in_no_returns');
  });
});

describe('VAT-free purchases Whombat can’t place', () => {
  const zero = { vatCode: null, rate: null, vat: 0 };
  it('drafts a zero-VAT group gross only with a learned or explicit no-VAT code', () => {
    const gross = { otherCountry: 'NL', learnedVatCode: null, purchaseMode: 'gross' as const };
    expect(resolveGrossPurchaseCode(zero, gross).mode).toBe('review');
    expect(resolveGrossPurchaseCode(zero, { ...gross, otherCountry: 'US' }).mode).toBe('review');
    expect(resolveGrossPurchaseCode(zero, { ...gross, otherCountry: null }).mode).toBe('review');
    for (const learned of ['none', 'nl_exempt', 'nl_zero'] as const)
      expect(resolveGrossPurchaseCode(zero, { ...gross, learnedVatCode: learned }).mode).toBe('gross');
    expect(resolveGrossPurchaseCode({ ...zero, vatCode: 'nl_exempt' }, gross).mode).toBe('gross');
    expect(resolveGrossPurchaseCode({ ...zero, vatCode: 'nl_exempt', vat: 900 }, gross).mode).toBe('review');
    expect(resolveGrossPurchaseCode({ ...zero, vatCode: 'nl_reverse_charge', rate: '0' }, gross)).toEqual({
      mode: 'reverse_charge',
      vatCode: 'nl_reverse_charge',
    });
  });

  for (const [label, supplier] of [
    [
      'a US supplier',
      { name: 'Example Tools Inc.', address: { street: null, postcode: null, city: null, country: 'US' } },
    ],
    ['a supplier with no country', { name: 'Example Supplies' }],
  ] as const) {
    it(`asks about ${label} with no VAT rows in a KOR period`, () => {
      const built = buildInvoiceProposal({
        kind: 'purchase_invoice',
        fields: purchaseFields({
          supplier: { ...emptyInvoiceFields().supplier, ...supplier },
          totalNet: 10000,
          totalVat: null,
          totalGross: 10000,
          amountDue: 10000,
          vat: [],
        }),
        accounts: ACCOUNTS,
        baseCurrency: 'EUR',
        counterparty: { id: 'fcp_x', name: supplier.name, defaultAccountCode: '4100', defaultVatCode: null },
        vatScheme: 'kor',
      });
      expect(built.ok).toBe(true);
      if (!built.ok) return;
      expect(built.notes).toContain('vat_review');
      expect(built.lines.some((l) => l.vatCode === 'review')).toBe(true);
      expect(built.lines.some((l) => l.vatCode === 'none')).toBe(false);
    });
  }

  it('holds a full-amount draft on a standard day when its document shows VAT', () => {
    const gross = [proposalLine('4100', 12100, { vatCode: 'none' }), proposalLine('1600', -12100)];
    const facts = { dossierKind: 'purchase_invoice' as const, documentVat: 2100, lines: gross, accountOf };
    expect(isGrossDraftOfTaxedPurchase(facts)).toBe(true);
    expect(isGrossDraftOfTaxedPurchase({ ...facts, documentVat: 0 })).toBe(false);
    expect(
      isGrossDraftOfTaxedPurchase({
        ...facts,
        dossierKind: 'purchase_credit_note',
        creditedBooking: 'gross',
      }),
    ).toBe(false);
  });

  it('tells a credit note drafted without input VAT, so editing it keeps that way', () => {
    const noInput = [
      proposalLine('4100', -10000, { vatCode: 'eu_services', vatRate: '21', vatBase: -10000 }),
      proposalLine('4100', -2100, { vatCode: 'none' }),
      proposalLine('1530', 2100, { vatCode: 'eu_services', vatRate: '21', vatBase: -10000 }),
      proposalLine('1600', 10000),
    ];
    expect(booksReverseChargeWithoutInput(noInput, ACCOUNTS)).toBe(true);
    const paired = [
      proposalLine('4100', -10000, { vatCode: 'eu_services', vatRate: '21', vatBase: -10000 }),
      proposalLine('1520', -2100, { vatCode: 'eu_services', vatRate: '21', vatBase: -10000 }),
      proposalLine('1530', 2100, { vatCode: 'eu_services', vatRate: '21', vatBase: -10000 }),
      proposalLine('1600', 10000),
    ];
    expect(booksReverseChargeWithoutInput(paired, ACCOUNTS)).toBe(false);
  });
});

describe('round-2 fixes: what a draft books and when', () => {
  it('reads a full-amount line before a VAT-free one, so a mixed purchase counts as booked gross', () => {
    const mixed = [
      proposalLine('4100', 12100, { vatCode: 'none' }),
      proposalLine('4100', 500, { vatCode: 'nl_exempt' }),
      proposalLine('1600', -12600),
    ];
    expect(classifyPurchaseBooking(mixed, accountOf)).toBe('gross');
  });

  it('drafts a zero-VAT group gross from a taught VAT-free code only when the invoice names no rate', () => {
    const gross = { otherCountry: 'NL', learnedVatCode: 'none' as const, purchaseMode: 'gross' as const };
    expect(resolveGrossPurchaseCode({ vatCode: null, rate: '21', vat: 0 }, gross).mode).toBe('review');
    expect(resolveGrossPurchaseCode({ vatCode: null, rate: '0', vat: 0 }, gross).mode).toBe('gross');
  });

  it('lets a group on review take a taught reverse-charge code, never a VAT-free one', () => {
    const onReview = { vatCode: 'review' as const, rate: null, vat: 0 };
    const gross = { otherCountry: 'DE', learnedVatCode: 'none' as const, purchaseMode: 'gross' as const };
    expect(resolveGrossPurchaseCode(onReview, gross).mode).toBe('review');
    expect(resolveGrossPurchaseCode(onReview, { ...gross, learnedVatCode: 'eu_services' })).toEqual({
      mode: 'reverse_charge',
      vatCode: 'eu_services',
    });
    const fields = purchaseFields({
      supplier: { ...emptyInvoiceFields().supplier, name: 'Example Software GmbH', vatId: 'DE123456789' },
      totalVat: 0,
      totalGross: 10000,
      amountDue: 10000,
      vat: [{ vatCode: 'review', rate: null, base: 10000, vat: 0 }],
    });
    const codeWith = (learned: 'none' | 'eu_services') => {
      const built = buildInvoiceProposal({
        kind: 'purchase_invoice',
        fields,
        accounts: ACCOUNTS,
        baseCurrency: 'EUR',
        counterparty: {
          id: 'fcp_de',
          name: 'Example Software GmbH',
          defaultAccountCode: '4100',
          defaultVatCode: learned,
        },
        reverseChargeRate: '21',
      });
      return built.ok ? built.lines[0]?.vatCode : null;
    };
    expect(codeWith('none')).toBe('review');
    expect(codeWith('eu_services')).toBe('eu_services');
  });

  it('drafts “btw 21% verlegd” on review: the sums agree, and only a taught reverse-charge code fills it', () => {
    const named = { vatCode: 'review' as const, rate: '21', vat: 0 };
    const gross = {
      otherCountry: 'DE',
      learnedVatCode: 'eu_services' as const,
      purchaseMode: 'gross' as const,
    };
    expect(resolveGrossPurchaseCode(named, gross)).toEqual({
      mode: 'reverse_charge',
      vatCode: 'eu_services',
    });
    expect(resolveGrossPurchaseCode({ ...named, rate: '19' }, gross).mode).toBe('review');
    expect(resolveGrossPurchaseCode(named, { ...gross, learnedVatCode: 'none' }).mode).toBe('review');
    expect(resolveGrossPurchaseCode(named, { ...gross, learnedVatCode: 'nl_zero' }).mode).toBe('review');
    const fields = purchaseFields({
      supplier: { ...emptyInvoiceFields().supplier, name: 'Voorbeeld Bouw B.V.', vatId: 'NL000099998B57' },
      totalVat: 0,
      totalGross: 10000,
      amountDue: 10000,
      vat: [{ vatCode: 'review', rate: '21', base: 10000, vat: 0 }],
    });
    expect(checkFields(fields).find((c) => c.id === 'vat_per_rate')?.ok).toBe(true);
    const linesWith = (learned: 'none' | 'nl_reverse_charge') => {
      const built = buildInvoiceProposal({
        kind: 'purchase_invoice',
        fields,
        accounts: ACCOUNTS,
        baseCurrency: 'EUR',
        counterparty: {
          id: 'fcp_nl',
          name: 'Voorbeeld Bouw B.V.',
          defaultAccountCode: '4100',
          defaultVatCode: learned,
        },
      });
      return built.ok ? built.lines : [];
    };
    expect(linesWith('none')[0]).toMatchObject({ vatCode: 'review', vatRate: '21' });
    const taught = linesWith('nl_reverse_charge');
    expect(taught[0]).toMatchObject({ vatCode: 'nl_reverse_charge', vatRate: '21' });
    expect(taught.some((l) => l.accountCode === '1530' && l.credit === 2100)).toBe(true);
  });

  it('tells a credit note whose VAT differs from how its invoice is booked now', () => {
    const split = [
      proposalLine('4100', -10000, { vatCode: 'nl_high', vatRate: '21', vatBase: -10000 }),
      proposalLine('1520', -2100, { vatCode: 'nl_high', vatRate: '21', vatBase: -10000 }),
      proposalLine('1600', 12100),
    ];
    const gross = [proposalLine('4100', -12100, { vatCode: 'none' }), proposalLine('1600', 12100)];
    const noInput = [
      proposalLine('4100', -10000, { vatCode: 'eu_services', vatRate: '21', vatBase: -10000 }),
      proposalLine('4100', -2100, { vatCode: 'none' }),
      proposalLine('1530', 2100, { vatCode: 'eu_services', vatRate: '21', vatBase: -10000 }),
      proposalLine('1600', 10000),
    ];
    const misfit = (
      creditedBooking: Parameters<typeof creditNoteBookingMisfit>[0]['creditedBooking'],
      lines: ProposalLine[],
      documentVat = 2100,
    ) => creditNoteBookingMisfit({ creditedBooking, documentVat, lines, accountOf });
    expect(misfit('gross', split)).toBe('booked_without_vat');
    expect(misfit('no_vat', split)).toBe('booked_without_vat');
    expect(misfit('gross', gross)).toBeNull();
    expect(misfit('standard', gross)).toBe('booked_with_vat');
    expect(misfit('standard', noInput, 0)).toBe('booked_with_vat');
    expect(misfit('standard', split)).toBeNull();
    expect(misfit('reverse_charge_no_input', noInput, 0)).toBeNull();
    // Reverse-charge VAT due follows the invoice both ways.
    expect(misfit('no_vat', noInput, 0)).toBe('vat_due');
    expect(misfit('gross', noInput, 0)).toBe('vat_due');
    expect(misfit('reverse_charge_no_input', gross)).toBe('vat_due');
    expect(misfit('reverse_charge_no_input', split)).toBe('booked_without_vat');
    expect(misfit('unknown', split)).toBeNull();
    expect(misfit(null, gross)).toBeNull();
  });

  it('compares reverse-charge VAT due when the invoice and its credit note both deduct input VAT', () => {
    const regular = [
      proposalLine('4100', -5000, { vatCode: 'nl_high', vatRate: '21', vatBase: -5000 }),
      proposalLine('1520', -1050, { vatCode: 'nl_high', vatRate: '21', vatBase: -5000 }),
      proposalLine('1600', 6050),
    ];
    const reverseCharged = [
      proposalLine('4100', -5000, { vatCode: 'nl_reverse_charge', vatRate: '21', vatBase: -5000 }),
      proposalLine('1520', -1050, { vatCode: 'nl_reverse_charge', vatRate: '21', vatBase: -5000 }),
      proposalLine('1530', 1050, { vatCode: 'nl_reverse_charge', vatRate: '21', vatBase: -5000 }),
      proposalLine('1600', 5000),
    ];
    const misfit = (creditedReverseChargeDue: boolean | undefined, lines: ProposalLine[]) =>
      creditNoteBookingMisfit({
        creditedBooking: 'standard',
        creditedReverseChargeDue,
        documentVat: 1050,
        lines,
        accountOf,
      });
    expect(booksReverseChargeDue(reverseCharged, accountOf)).toBe(true);
    expect(booksReverseChargeDue(regular, accountOf)).toBe(false);
    expect(misfit(true, regular)).toBe('vat_due');
    expect(misfit(false, reverseCharged)).toBe('vat_due');
    expect(misfit(true, reverseCharged)).toBeNull();
    expect(misfit(false, regular)).toBeNull();
    expect(misfit(undefined, regular)).toBeNull();
    expect(
      misfit(
        true,
        regular.map((l) => ({ ...l, vatCode: 'review' as const })),
      ),
    ).toBeNull();
  });

  it('knows when a draft books no input VAT from its kind and its own day', () => {
    expect(
      draftBooksNoInputVat({ creditedBooking: 'reverse_charge_no_input', schemeOnDay: 'standard' }),
    ).toBe(true);
    expect(draftBooksNoInputVat({ creditedBooking: 'standard', schemeOnDay: 'kor' })).toBe(false);
    expect(draftBooksNoInputVat({ creditedBooking: 'unknown', schemeOnDay: 'kor' })).toBe(true);
    expect(draftBooksNoInputVat({ schemeOnDay: 'kor' })).toBe(true);
    expect(draftBooksNoInputVat({ schemeOnDay: 'standard' })).toBe(false);
  });

  it('gives a range wholly before the books no scheme', () => {
    const kor = [{ startsOn: '2027-01-01', endsOn: null, scheme: 'kor' as const }];
    expect(vatSchemeForRange(kor, '2026-10-01', '2026-12-31', 'kor', '2027-01-01')).toBeNull();
    expect(vatSchemeForRange(kor, '2027-01-01', '2027-03-31', 'kor', '2027-01-01')).toBe('kor');
  });

  it('leaves no VAT line on suspense for a first reverse-charge purchase in a KOR period', () => {
    const built = buildInvoiceProposal({
      kind: 'purchase_invoice',
      fields: purchaseFields({
        supplier: { ...emptyInvoiceFields().supplier, name: 'Voorbeeld Bouw B.V.', vatId: 'NL000099998B57' },
        totalVat: 0,
        totalGross: 10000,
        amountDue: 10000,
        vat: [{ vatCode: 'nl_reverse_charge', rate: '21', base: 10000, vat: 0 }],
      }),
      accounts: ACCOUNTS,
      baseCurrency: 'EUR',
      counterparty: null,
      vatScheme: 'kor',
    });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.lines.map((l) => l.accountCode)).toEqual(['1990', '1600']);
    // Picking the account and the code makes the VAT's cost and the VAT owed on that account.
    const chosen = built.lines.map((l, i) =>
      i === 0 ? { ...l, accountCode: '4100', placeholder: false } : l,
    );
    const out = withReverseChargeVat(chosen, 0, { accounts: ACCOUNTS, rate: '21', noInputVat: true });
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.lines.filter((l) => l.accountCode === '1990')).toEqual([]);
    expect(out.lines.map((l) => l.accountCode).sort()).toEqual(['1530', '1600', '4100', '4100']);
  });
});

describe('a learned reverse charge in a KOR or exempt business', () => {
  it('fills a group only where the supplier is from where the code fits', () => {
    const gross = {
      otherCountry: 'BE',
      learnedVatCode: 'eu_services' as const,
      purchaseMode: 'gross' as const,
    };
    for (const group of [
      { vatCode: null, rate: null, vat: 0 },
      { vatCode: 'review' as const, rate: null, vat: 0 },
    ]) {
      const mode = (otherCountry: string | null, learnedVatCode: VatCode) =>
        resolveGrossPurchaseCode(group, { ...gross, otherCountry, learnedVatCode }).mode;
      // An EU code fits a supplier elsewhere in the EU, not one outside it, a Dutch one or one nothing places.
      expect(mode('BE', 'eu_services')).toBe('reverse_charge');
      expect(mode('DE', 'eu_goods')).toBe('reverse_charge');
      for (const country of ['CH', 'US', 'NL', null]) expect(mode(country, 'eu_services')).toBe('review');
      // A code for outside the EU fits only a supplier outside it; domestic reverse charge only a Dutch one.
      expect(mode('CH', 'non_eu_services')).toBe('reverse_charge');
      for (const country of ['DE', 'NL', null]) expect(mode(country, 'non_eu_services')).toBe('review');
      expect(mode('NL', 'nl_reverse_charge')).toBe('reverse_charge');
      for (const country of ['BE', 'CH', null]) expect(mode(country, 'nl_reverse_charge')).toBe('review');
    }
  });

  for (const vatScheme of ['kor', 'exempt'] as const)
    it(`asks about a Swiss invoice from a supplier that learned EU reverse charge (${vatScheme})`, () => {
      const codeOf = (supplier: Partial<InvoiceFields['supplier']>) => {
        const built = buildInvoiceProposal({
          kind: 'purchase_invoice',
          fields: purchaseFields({
            supplier: {
              ...emptyInvoiceFields().supplier,
              name: 'Example Cloud AG',
              vatId: null,
              ...supplier,
            },
            totalVat: 0,
            totalGross: 10000,
            amountDue: 10000,
            vat: [{ vatCode: null, rate: '0', base: 10000, vat: 0 }],
          }),
          accounts: ACCOUNTS,
          baseCurrency: 'EUR',
          // Saved with the Belgian VAT id of its earlier invoices, which taught `eu_services`.
          counterparty: {
            id: 'fcp_cloud',
            name: 'Example Cloud AG',
            defaultAccountCode: '4100',
            defaultVatCode: 'eu_services',
            vatId: 'BE0123456789',
          },
          reverseChargeRate: '21',
          vatScheme,
        });
        return built.ok ? built.lines[0]?.vatCode : null;
      };
      const at = (country: string) => ({ address: { street: null, postcode: null, city: null, country } });
      // The invoice's own Swiss address beats the saved Belgian VAT id: not 4b.
      expect(codeOf(at('CH'))).toBe('review');
      expect(codeOf({ vatId: 'CHE123456789' })).toBe('review');
      expect(codeOf(at('NL'))).toBe('review');
      // A Belgian invoice, or one that says nothing of where it is from, keeps the code it taught.
      expect(codeOf(at('BE'))).toBe('eu_services');
      expect(codeOf({})).toBe('eu_services');
    });
});
