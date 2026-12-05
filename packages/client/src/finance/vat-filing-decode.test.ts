/**
 * Contract and backward-compatibility decode tests for the VAT return filed, settled and paid, and *Set aside*
 * (`FINANCE_VAT_FILED_MINOR`): answers shaped for the previous minor (no payment-reference reading, no *Set aside*)
 * decode in today's schemas unchanged; today's filing view decodes; the new acts are the owner's alone. What a box sends an app of the
 * previous minor is decoded with that app's own contracts in the server's test (`vat-filing-review.int.test.ts`).
 */
import {
  FinanceBankAnswers,
  FinanceBusinessFigures,
  FinanceVatFileBody,
  FinanceVatFilingView,
  newId,
} from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { API_OPERATIONS, assistantSetting } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';

describe('VAT return filed: contracts', () => {
  it('is the owner’s alone', () => {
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
});
