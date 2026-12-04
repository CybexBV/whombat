/**
 * Contract and backward-compatibility decode tests for the VAT return filed, settled and paid, and *Set aside*
 * (`FINANCE_VAT_FILED_MINOR`): answers shaped for the previous minor (no payment-reference reading, no *Set aside*)
 * decode in today's schemas unchanged; today's new answers, the list for the accountant's new items and the filed
 * return in the period package's manifest decode; the new acts are the owner's alone. What a box sends an app of the
 * previous minor is decoded with that app's own contracts in the server's test (`vat-filing-review.int.test.ts`).
 */
import {
  AccountantReportItem,
  FinanceBankAnswers,
  FinanceBusinessFigures,
  FinanceVatFileBody,
  FinanceVatFilingView,
  newId,
} from '@whombat/core';
import { api, FinancePackageManifest } from '@whombat/core/contracts';
import {
  API_OPERATIONS,
  assistantSetting,
  FINANCE_PERIOD_PACKAGE_MINOR,
  FINANCE_VAT_FILED_MINOR,
  SESSION_PROTOCOL,
} from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import { decodeForUi } from '../tolerant';

describe('VAT return filed: contracts', () => {
  it('comes after the period package and is the owner’s alone', () => {
    expect(FINANCE_VAT_FILED_MINOR).toBeGreaterThan(FINANCE_PERIOD_PACKAGE_MINOR);
    expect(SESSION_PROTOCOL.minor).toBeGreaterThanOrEqual(FINANCE_VAT_FILED_MINOR);
    for (const ep of [
      api.finance.vatFile,
      api.finance.vatFilingUndo,
      api.finance.taxAssessmentSet,
      api.finance.dossierArrivalSet,
    ]) {
      expect(API_OPERATIONS.get(ep.id)?.mutating, ep.id).toBe(true);
      expect(assistantSetting(ep.id).access, ep.id).toBe('none');
    }
    for (const ep of [api.finance.vatFiling, api.finance.taxAssessments, api.finance.dossierArrival])
      expect(API_OPERATIONS.get(ep.id)?.mutating, ep.id).toBe(false);
  });

  it('reads an answer of the previous minor unchanged: the reading and *Set aside* are optional', () => {
    expect(FinanceBankAnswers.shape.reference.safeParse(undefined).success).toBe(true);
    expect(FinanceBusinessFigures.shape.setAside.safeParse(undefined).success).toBe(true);
    expect(FinanceBankAnswers.shape.reference.parse({ tax: 'vat', period: '2027-Q1', year: null })).toEqual({
      tax: 'vat',
      period: '2027-Q1',
      year: null,
    });
    expect(
      FinanceBusinessFigures.shape.setAside.parse({
        amount: 302_100,
        vat: 2_100,
        vatRefund: 0,
        assessments: [
          {
            kind: 'vpb',
            from: '2027-01-01',
            to: '2027-12-31',
            amount: 500_000,
            paid: 200_000,
            open: 300_000,
          },
        ],
      }),
    ).toMatchObject({ amount: 302_100 });
  });

  it('decodes the filing view, and a filed 5g only in whole euros', () => {
    const view = {
      administrationId: newId('financeAdministration'),
      period: '2027-Q1',
      from: '2027-01-01',
      to: '2027-03-31',
      unavailable: null,
      periods: ['2027-Q1', '2026-Q4'],
      blocks: [
        {
          kind: 'statements',
          bankAccountId: newId('financeBankAccount'),
          bankAccountName: 'Bank',
          gap: 'after',
          after: '2027-02-28',
          before: null,
          confirmable: true,
        },
      ],
      fiveG: 1_932,
      fiveGWhole: 1_800,
      reference5g: null,
      figuresKey: 'a'.repeat(32),
      checkYourself: ['1e'],
      accountantItems: 2,
      openingBalance: null,
      handSettlements: [],
      settlementDay: '2027-03-31',
      preview: {
        kind: 'lines',
        lines: [
          { accountCode: '1500', accountName: 'VAT payable', debit: 2_142, credit: 0, part: 'vat' },
          { accountCode: '1540', accountName: 'VAT to pay', debit: 0, credit: 1_800, part: 'settlement' },
        ],
        rounding: -132,
        difference: 0,
      },
      lateDocuments: [],
      filing: null,
      correction: null,
    };
    expect(FinanceVatFilingView.parse(view)).toEqual(view);
    const body = {
      administrationId: view.administrationId,
      period: '2027-Q1',
      filedOn: '2027-04-20',
      filedBy: 'owner',
      fiveG: 1_800,
      manual: [],
      figuresKey: view.figuresKey,
    };
    expect(FinanceVatFileBody.safeParse(body).success).toBe(true);
    expect(FinanceVatFileBody.safeParse({ ...body, fiveG: 1_850 }).success).toBe(false);
    expect(
      FinanceVatFileBody.safeParse({
        ...body,
        manual: [
          { rubric: '5d', amount: 100 },
          { rubric: '5d', amount: 200 },
        ],
      }).success,
    ).toBe(false);
  });

  it('decodes the accountant’s new items', () => {
    const items = [
      {
        kind: 'vat_opening_balance',
        accountCodes: ['1500', '1520'],
        asOf: '2027-01-01',
        balance: 0,
        accounts: [
          { accountCode: '1500', balance: -50_000 },
          { accountCode: '1520', balance: 50_000 },
        ],
      },
      {
        kind: 'vat_settlement_difference',
        period: '2027-Q1',
        filedOn: '2027-04-20',
        entryId: null,
        entryNumber: null,
        entryDate: '2027-03-31',
        accountCode: '1990',
        difference: 200,
      },
      {
        kind: 'vat_correction',
        period: '2027-Q1',
        filedOn: '2027-04-20',
        filedFiveG: 1_800,
        liveFiveG: 211_800,
        difference: 210_000,
        foundOn: '2027-06-01',
        rule: 'suppletie',
        deadline: '2027-07-27',
        lastDay: '2032-12-31',
      },
      {
        kind: 'vat_correction',
        period: '2026-Q4',
        filedOn: '2027-01-20',
        filedFiveG: 1_800,
        liveFiveG: 101_800,
        difference: 100_000,
        foundOn: null,
        rule: 'next_return',
        deadline: null,
        lastDay: '2031-12-31',
      },
      {
        kind: 'vat_late_document',
        period: '2027-Q1',
        dossierId: newId('financeDossier'),
        counterpartyName: 'Voorbeeld Leverancier',
        invoiceNumber: 'VF-1',
        issueDate: '2027-03-20',
        arrivedOn: '2027-04-25',
        asked: true,
        status: 'ready',
        entryDate: null,
      },
    ];
    for (const item of items) expect(AccountantReportItem.parse(item), item.kind).toEqual(item);
  });

  it('carries a filed return in the period package', () => {
    const file = {
      path: 'vat-filing/2027-Q1.json',
      section: 'vat_filing',
      mediaType: 'application/json',
      size: 10,
      sha256: 'c'.repeat(64),
      source: { kind: 'vat_filing', period: '2027-Q1' },
    };
    const parsed = decodeForUi(FinancePackageManifest.shape.files.element, file);
    expect(parsed.ok).toBe(true);
  });
});
