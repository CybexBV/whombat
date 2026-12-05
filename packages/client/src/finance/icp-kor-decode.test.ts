/**
 * Tolerant decoding across session minor 72 → 73 (`FINANCE_ICP_MINOR`):
 * verifies that minor-73 responses for `FinanceAdministration` (with `distanceSalesForeignVat`), `FinanceAccount`
 * (with `revenueKind`), `FinanceOverview` (with `thresholds`), `FinanceProposal` (with `kor_threshold_crossed` and
 * `kor_ended_no_vat`) and a sales invoice's fields (with `supplyDate`) parse with minor-73 schemas and decode
 * cleanly through minor-72 schemas without breaking older apps.
 */
import {
  api,
  DraftLookReason,
  FinanceAccount,
  FinanceAdministration,
  FinanceBusinessFigures,
  FinanceProposal,
  InvoiceFields,
  newId,
} from '@whombat/core';
import { emptyInvoiceFields } from '@whombat/core/finance';
import { decodeTolerant } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { decodeForUi } from '../tolerant';

const F = api.finance;
const NOW = '2026-09-20T12:00:00.000Z';
const ADMIN_ID = newId('financeAdministration');
const PROP_ID = newId('financeProposal');

// Minor-72 schemas (before `FINANCE_ICP_MINOR`).
const FinanceAdministration49 = FinanceAdministration.omit({
  icpPeriod: true,
  icpYearlyPermit: true,
  icpYearlyPermitDue: true,
  euKor: true,
  euKorCountries: true,
  distanceSalesForeignVat: true,
  distanceSalesOptedForeign: true,
});
const FinanceAccount49 = FinanceAccount.omit({ revenueKind: true });
const InvoiceFields49 = InvoiceFields.omit({ supplyDate: true });
const FinanceBusinessFigures49 = FinanceBusinessFigures.omit({ thresholds: true });
const FinanceOverview49 = F.overview.response.extend({
  businesses: FinanceBusinessFigures49.array(),
});
const DraftLookReason49 = z.discriminatedUnion(
  'code',
  DraftLookReason.options.filter(
    (opt) => opt.shape.code.value !== 'kor_threshold_crossed' && opt.shape.code.value !== 'kor_ended_no_vat',
  ) as unknown as [(typeof DraftLookReason.options)[number], ...(typeof DraftLookReason.options)[number][]],
);
const FinanceProposal49 = FinanceProposal.extend({
  lookReasons: z.array(DraftLookReason49).optional(),
});

describe('Finance ICP & KOR/EU-KOR/distance-sales (minor 72 → 73) tolerant decoding', () => {
  it('decodes minor-73 administration, overview thresholds, and kor_threshold_crossed proposal through minor-72 schemas', () => {
    const admin50 = {
      id: ADMIN_ID,
      name: 'Studio',
      legalName: 'Studio Voorbeeld B.V.',
      legalForm: 'B.V.',
      formKind: 'bv' as const,
      country: 'NL',
      registrationId: '12345678',
      vatId: 'NL123456789B01',
      vatTaxNumber: '123456789B01',
      tradeNames: [],
      addresses: [],
      formerNames: [],
      baseCurrency: 'EUR',
      fiscalYearStartMonth: 1,
      startDate: '2025-01-01',
      vatPeriod: 'quarter' as const,
      vatFiling: 'kor' as const,
      vatSchemes: [{ startsOn: '2025-01-01', endsOn: null, scheme: 'kor' as const }],
      vatCashScheme: false,
      skippedRoles: [],
      icpPeriod: 'month' as const,
      icpYearlyPermit: false,
      icpYearlyPermitDue: null,
      euKor: true,
      euKorCountries: ['BE', 'DE'],
      distanceSalesForeignVat: true,
      distanceSalesOptedForeign: false,
      ledgerOfRecord: { kind: 'whombat' as const },
      chartTemplate: 'nl_small_business',
      officialFiler: 'accountant' as const,
      officialFilerNote: null,
      version: 3,
      createdAt: NOW,
      updatedAt: NOW,
    };

    expect(F.administrationsList.response.safeParse({ administrations: [admin50] }).success).toBe(true);
    const decAdmin = decodeTolerant(FinanceAdministration49, admin50);
    expect(decAdmin.ok).toBe(true);
    if (decAdmin.ok) expect(decAdmin.skipped).toEqual([]);

    const overview50 = {
      businesses: [
        {
          administrationId: ADMIN_ID,
          currency: 'EUR',
          bank: null,
          result: { from: '2026-01-01', to: '2026-09-20', amount: 1_900_000, lastYear: 1_200_000 },
          vat: { period: '2026-Q3', amount: 0, toReview: 0, scheme: 'kor' as const },
          receivable: { amount: 0, invoices: 0, counterparties: 0 },
          payable: { amount: 0, invoices: 0, counterparties: 0 },
          thresholds: [
            {
              kind: 'kor' as const,
              status: 'exceeded' as const,
              amount: 2_050_000,
              limit: 2_000_000,
              year: 2026,
              crossingDay: '2026-09-16',
              crossingEntryNumber: 12,
              crossingTaxed: true,
              needsSchemeEnd: true,
            },
          ],
        },
      ],
    };
    expect(F.overview.response.safeParse(overview50).success).toBe(true);
    const decOv = decodeTolerant(FinanceOverview49, overview50);
    expect(decOv.ok).toBe(true);
    if (decOv.ok) expect(decOv.skipped).toEqual([]);

    const proposal50 = {
      id: PROP_ID,
      administrationId: ADMIN_ID,
      dossierId: null,
      bankLineId: null,
      kind: 'sales' as const,
      status: 'draft' as const,
      version: 1,
      entryDate: '2026-09-16',
      description: 'Sale crossing KOR',
      counterpartyId: null,
      invoiceNumber: 'INV-12',
      lines: [
        {
          accountCode: '1300',
          debit: 60_500,
          credit: 0,
          description: 'Customer',
          vatCode: null,
          vatRate: null,
          vatBase: null,
          sourceCurrency: null,
          sourceAmount: null,
          fxRate: null,
          fxSource: null,
          counterpartyId: null,
          itemRef: null,
          documentId: null,
          bankLineId: null,
        },
        {
          accountCode: '8000',
          debit: 0,
          credit: 50_000,
          description: 'Sales',
          vatCode: 'nl_high' as const,
          vatRate: '21',
          vatBase: 50_000,
          sourceCurrency: null,
          sourceAmount: null,
          fxRate: null,
          fxSource: null,
          counterpartyId: null,
          itemRef: null,
          documentId: null,
          bankLineId: null,
        },
        {
          accountCode: '1500',
          debit: 0,
          credit: 10_500,
          description: 'VAT',
          vatCode: 'nl_high' as const,
          vatRate: '21',
          vatBase: 50_000,
          sourceCurrency: null,
          sourceAmount: null,
          fxRate: null,
          fxSource: null,
          counterpartyId: null,
          itemRef: null,
          documentId: null,
          bankLineId: null,
        },
      ],
      madeBy: 'person' as const,
      origin: { kind: 'manual' as const },
      edited: false,
      lookReasons: [
        {
          code: 'kor_threshold_crossed' as const,
          turnoverBefore: 1_975_000,
          saleAmount: 50_000,
          limit: 2_000_000,
          effectiveFrom: '2026-09-16',
          taxed: true,
          crossing: 'this' as const,
        },
        { code: 'kor_ended_no_vat' as const, endedOn: '2026-09-16' },
      ],
      refuses: false,
      problems: [],
      rejectReason: null,
      approvedAt: null,
      entryId: null,
      createdAt: NOW,
      updatedAt: NOW,
    };

    expect(FinanceProposal.safeParse(proposal50).success).toBe(true);
    const decProp = decodeForUi(FinanceProposal49, proposal50);
    expect(decProp.ok).toBe(true);
    if (decProp.ok) {
      expect(decProp.data.id).toBe(PROP_ID);
      expect(decProp.data.lookReasons).toEqual([]);
    }

    const account50 = {
      id: newId('financeAccount'),
      administrationId: ADMIN_ID,
      code: '8000',
      name: 'Omzet webshop',
      type: 'revenue' as const,
      rgsCode: null,
      revenueKind: 'goods' as const,
      defaultVatCode: 'nl_high' as const,
      role: null,
      activeFrom: null,
      activeUntil: null,
    };
    expect(FinanceAccount.safeParse(account50).success).toBe(true);
    const decAccount = decodeTolerant(FinanceAccount49, account50);
    expect(decAccount.ok).toBe(true);
    if (decAccount.ok) expect(decAccount.skipped).toEqual([]);

    const fields50 = { ...emptyInvoiceFields(), issueDate: '2026-04-02', supplyDate: '2026-03-29' };
    expect(InvoiceFields.safeParse(fields50).success).toBe(true);
    const decFields = decodeTolerant(InvoiceFields49, fields50);
    expect(decFields.ok).toBe(true);
    if (decFields.ok) expect(decFields.data).not.toHaveProperty('supplyDate');
  });
});
