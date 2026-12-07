import { describe, expect, it } from 'vitest';
import type { FinanceBusinessFigures } from '../domain/finance-figures.js';
import type { VatThresholdsReport } from '../domain/finance-icp-kor.js';
import { daysBetween } from './deadlines.js';
import {
  atThresholdShowLevel,
  businessMoneyPicture,
  combinedMoneyPicture,
  computeCompleteUpTo,
  estimateTax,
  packagePeriodForVatPeriod,
  visibleVatThresholds,
} from './money-picture.js';

const HOLD = 'fad_hold0001' as FinanceBusinessFigures['administrationId'];
const TRADE = 'fad_trad0001' as FinanceBusinessFigures['administrationId'];
const USD_BIZ = 'fad_usdb0001' as FinanceBusinessFigures['administrationId'];

function baseFigures(over: Partial<FinanceBusinessFigures> = {}): FinanceBusinessFigures {
  return {
    administrationId: HOLD,
    currency: 'EUR',
    bank: {
      amount: 500_000,
      at: '2026-12-04',
      accounts: 1,
      unexplained: null,
      withoutStatements: 0,
    },
    result: {
      from: '2026-01-01',
      to: '2026-12-06',
      amount: 1_000_000,
      lastYear: null,
      waitingPayments: 0,
      beforeCorporateTax: true,
    },
    vat: {
      period: '2026-Q4',
      amount: 100_000,
      due: '2027-01-31',
      toReview: 0,
    },
    receivable: { amount: 250_000, invoices: 2, counterparties: 2 },
    payable: { amount: 180_000, invoices: 3, counterparties: 2 },
    payableDueSoon: { amount: 120_000, invoices: 2, counterparties: 2 },
    overdueSalesCount: 1,
    setAside: {
      amount: 100_000,
      vat: 100_000,
      vatRefund: 0,
      assessments: [],
    },
    ...over,
  };
}

describe('estimateTax', () => {
  it('applies Dutch VPB brackets (19 % up to €200,000, 25.8 % above) for a BV without a tax bill', () => {
    const low = estimateTax({
      formKind: 'bv',
      currency: 'EUR',
      from: '2026-01-01',
      to: '2026-12-31',
      resultCents: 1_000_000, // €10,000 -> €1,900
      hasAssessmentForCurrentYear: false,
    });
    expect(low).toEqual({
      kind: 'vpb',
      from: '2026-01-01',
      to: '2026-12-31',
      profit: 1_000_000,
      amount: 190_000,
      paid: 0,
    });

    // €250,000 profit: €200,000 * 19% (€38,000) + €50,000 * 25.8% (€12,900) = €50,900
    const high = estimateTax({
      formKind: 'bv',
      currency: 'EUR',
      from: '2026-01-01',
      to: '2026-12-31',
      resultCents: 25_000_000,
      hasAssessmentForCurrentYear: false,
      paidCents: 1_000_000,
    });
    expect(high?.amount).toBe(4_090_000);
    expect(high?.paid).toBe(1_000_000);
  });

  it('uses 30 % rough estimate for an eenmanszaak and omits when a bill was entered or profit is not positive', () => {
    const ez = estimateTax({
      formKind: 'eenmanszaak',
      currency: 'EUR',
      from: '2026-01-01',
      to: '2026-12-31',
      resultCents: 600_000, // €6,000 -> €1,800
      hasAssessmentForCurrentYear: false,
    });
    expect(ez?.kind).toBe('income_tax');
    expect(ez?.amount).toBe(180_000);

    // Entered provisional tax bill wins over the rough estimate.
    expect(
      estimateTax({
        formKind: 'bv',
        currency: 'EUR',
        from: '2026-01-01',
        to: '2026-12-31',
        resultCents: 1_000_000,
        hasAssessmentForCurrentYear: true,
      }),
    ).toBeNull();

    // Loss, zero profit, non-EUR, VPB already booked, or unconfirmed legal form -> null.
    expect(
      estimateTax({
        formKind: 'bv',
        currency: 'EUR',
        from: '2026-01-01',
        to: '2026-12-31',
        resultCents: -50_000,
        hasAssessmentForCurrentYear: false,
      }),
    ).toBeNull();
    expect(
      estimateTax({
        formKind: 'bv',
        currency: 'EUR',
        from: '2026-01-01',
        to: '2026-12-31',
        resultCents: 1_000_000,
        beforeCorporateTax: false,
        hasAssessmentForCurrentYear: false,
      }),
    ).toBeNull();
    expect(
      estimateTax({
        formKind: 'bv',
        currency: 'USD',
        from: '2026-01-01',
        to: '2026-12-31',
        resultCents: 1_000_000,
        hasAssessmentForCurrentYear: false,
      }),
    ).toBeNull();
    expect(
      estimateTax({
        formKind: null,
        currency: 'EUR',
        from: '2026-01-01',
        to: '2026-12-31',
        resultCents: 1_000_000,
        hasAssessmentForCurrentYear: false,
      }),
    ).toBeNull();
  });
});

describe('businessMoneyPicture', () => {
  it('subtracts keep aside and bills due within 30 days, and never adds receivables or VAT refunds', () => {
    const pic = businessMoneyPicture(
      baseFigures({
        setAside: {
          amount: 290_000,
          vat: 100_000,
          vatRefund: 50_000,
          assessments: [],
          estimate: {
            kind: 'vpb',
            from: '2026-01-01',
            to: '2026-12-31',
            profit: 1_000_000,
            amount: 190_000,
            paid: 0,
          },
        },
      }),
      { today: '2026-12-06', name: 'Voorbeeld Holding' },
    );
    // Bank €5,000 - Keep aside (€1,000 VAT + €1,900 est) - Bills due soon (€1,200) = €900.
    // €2,500 receivable and €500 VAT refund are NOT added; €600 bills due later are NOT subtracted.
    expect(pic.keepAside).toBe(290_000);
    expect(pic.vatRefund).toBe(50_000);
    expect(pic.billsDueSoon).toBe(120_000);
    expect(pic.billsLater).toBe(60_000);
    expect(pic.spendable).toBe(90_000);
    expect(pic.comingIn).toBe(250_000);
    expect(pic.lateSalesCount).toBe(1);
    expect(pic.bankStatus).toBe('fresh');
    expect(pic.bankStale).toBe(false);
    expect(pic.caveats.some((c) => c.kind === 'tax_estimated')).toBe(true);
  });

  it('uses entered provisional tax bills instead of an estimate when present', () => {
    const pic = businessMoneyPicture(
      baseFigures({
        setAside: {
          amount: 220_000,
          vat: 100_000,
          vatRefund: 0,
          assessments: [
            {
              kind: 'vpb',
              from: '2026-01-01',
              to: '2026-12-31',
              amount: 300_000,
              paid: 180_000,
              open: 120_000,
            },
          ],
          estimate: null,
        },
      }),
      { today: '2026-12-06' },
    );
    expect(pic.taxBills).toBe(120_000);
    expect(pic.taxEstimate).toBeNull();
    expect(pic.keepAside).toBe(220_000);
    expect(pic.spendable).toBe(500_000 - 220_000 - 120_000);
  });

  it('flags a stale bank balance (> 7 days) while still showing what is known', () => {
    const pic = businessMoneyPicture(
      baseFigures({
        bank: { amount: 443_440, at: '2026-11-10', accounts: 1, unexplained: null, withoutStatements: 0 },
      }),
      { today: '2026-12-06' },
    );
    expect(pic.bankStatus).toBe('stale');
    expect(pic.bankStale).toBe(true);
    expect(pic.bankDaysOld).toBe(26);
    expect(pic.spendable).toBe(443_440 - 100_000 - 120_000);
    expect(pic.caveats).toContainEqual({ kind: 'stale_bank', at: '2026-11-10', daysOld: 26 });
  });

  it('handles no statement yet and partial statements honestly', () => {
    const none = businessMoneyPicture(
      baseFigures({
        bank: { amount: 7_700, at: null, accounts: 1, unexplained: null, withoutStatements: 1 },
      }),
      { today: '2026-12-06' },
    );
    expect(none.bankStatus).toBe('no_statements');
    expect(none.bankAmount).toBeNull();
    expect(none.spendable).toBeNull();
    expect(none.caveats).toContainEqual({ kind: 'no_statements' });

    const partial = businessMoneyPicture(
      baseFigures({
        bank: { amount: 300_000, at: '2026-12-04', accounts: 2, unexplained: null, withoutStatements: 1 },
      }),
      { today: '2026-12-06' },
    );
    expect(partial.bankStatus).toBe('partial_statements');
    expect(partial.bankAmount).toBe(300_000);
    expect(partial.spendable).toBe(300_000 - 100_000 - 120_000);
    expect(partial.caveats).toContainEqual({ kind: 'missing_statements', count: 1 });
  });

  it('counts only the statements’ balance when an account without statements has a balance in the books', () => {
    const partial = businessMoneyPicture(
      baseFigures({
        bank: {
          amount: 1_500_000,
          at: '2026-12-04',
          accounts: 2,
          unexplained: null,
          withoutStatements: 1,
          fromBooks: 500_000,
        },
      }),
      { today: '2026-12-06' },
    );
    expect(partial.bankStatus).toBe('partial_statements');
    expect(partial.bankAmount).toBe(1_000_000);
    expect(partial.spendable).toBe(1_000_000 - 100_000 - 120_000);
    expect(partial.caveats).toContainEqual({ kind: 'missing_statements', count: 1 });
  });

  it('handles a EUR business whose only bank account is in another currency', () => {
    const pic = businessMoneyPicture(
      baseFigures({
        bank: {
          amount: 0,
          at: null,
          accounts: 0,
          unexplained: null,
          withoutStatements: 0,
          otherCurrencies: [
            { currency: 'USD', amount: 125_000, at: '2026-12-01', accounts: 1, withoutStatements: 0 },
          ],
        },
      }),
      { today: '2026-12-06' },
    );
    expect(pic.bankStatus).toBe('foreign_only');
    expect(pic.bankAmount).toBeNull();
    expect(pic.spendable).toBeNull();
    expect(pic.otherCurrencies).toEqual([
      { currency: 'USD', amount: 125_000, at: '2026-12-01', accounts: 1, withoutStatements: 0 },
    ]);
    expect(pic.caveats[0]?.kind).toBe('foreign_only');
  });

  it('never allows negative payables (supplier refunds) to inflate spendable cash', () => {
    const pic = businessMoneyPicture(
      baseFigures({
        payable: { amount: -25_000, invoices: 1, counterparties: 1 },
        payableDueSoon: { amount: 0, invoices: 0, counterparties: 0 },
      }),
      { today: '2026-12-06' },
    );
    expect(pic.billsDueSoon).toBe(0);
    expect(pic.spendable).toBe(500_000 - 100_000);
  });
});

describe('combinedMoneyPicture', () => {
  it('combines businesses in the same currency and keeps other base currencies separate', () => {
    const hold = businessMoneyPicture(baseFigures({ administrationId: HOLD }), {
      today: '2026-12-06',
      name: 'Holding',
    });
    const trade = businessMoneyPicture(
      baseFigures({
        administrationId: TRADE,
        bank: { amount: 125_101, at: '2026-11-28', accounts: 1, unexplained: null, withoutStatements: 0 },
        setAside: { amount: 0, vat: 0, vatRefund: 21_400, assessments: [] },
        receivable: { amount: 0, invoices: 0, counterparties: 0 },
        payable: { amount: 0, invoices: 0, counterparties: 0 },
        payableDueSoon: { amount: 0, invoices: 0, counterparties: 0 },
        overdueSalesCount: 0,
      }),
      { today: '2026-12-06', name: 'Trading' },
    );
    const usd = businessMoneyPicture(baseFigures({ administrationId: USD_BIZ, currency: 'USD' }), {
      today: '2026-12-06',
      name: 'US Corp',
    });
    const combined = combinedMoneyPicture([hold, trade, usd]);
    expect(combined.currency).toBe('EUR');
    expect(combined.mixedCurrencies).toBe(true);
    expect(combined.otherCurrencyBusinesses).toHaveLength(1);
    expect(combined.bankAmount).toBe(625_101);
    expect(combined.bankAt).toBe('2026-11-28');
    expect(combined.bankStale).toBe(true);
    expect(combined.keepAside).toBe(100_000);
    expect(combined.vatRefund).toBe(21_400);
    expect(combined.billsDueSoon).toBe(120_000);
    expect(combined.spendable).toBe(625_101 - 100_000 - 120_000);
    expect(combined.comingIn).toBe(250_000);
    expect(combined.lateSalesCount).toBe(1);
    expect(combined.notCounted).toEqual([]);
    expect(combined.spendableFrom.businesses.map((b) => b.administrationId)).toEqual([HOLD, TRADE]);
  });

  it('works out what is yours to spend only from businesses whose bank is known, and names the others', () => {
    const hold = businessMoneyPicture(
      baseFigures({ administrationId: HOLD, setAside: { amount: 0, vat: 0, vatRefund: 0, assessments: [] } }),
      { today: '2026-12-06', name: 'Holding' },
    );
    // No statements yet, but VAT to keep aside and bills due soon.
    const trade = businessMoneyPicture(
      baseFigures({
        administrationId: TRADE,
        bank: { amount: 0, at: null, accounts: 1, unexplained: null, withoutStatements: 1 },
        setAside: { amount: 300_000, vat: 300_000, vatRefund: 0, assessments: [] },
        payableDueSoon: { amount: 200_000, invoices: 1, counterparties: 1 },
      }),
      { today: '2026-12-06', name: 'Trading' },
    );
    const combined = combinedMoneyPicture([hold, trade]);
    // Trading's tax and bills are not taken off Holding's bank.
    expect(combined.bankAmount).toBe(500_000);
    expect(combined.spendable).toBe(500_000 - 120_000);
    expect(combined.notCounted.map((b) => b.administrationId)).toEqual([TRADE]);
    expect(combined.spendableFrom).toMatchObject({ vatOwed: 0, taxBills: 0, billsDueSoon: 120_000 });
    // Keep aside still says everything to keep aside.
    expect(combined.keepAside).toBe(300_000);
    expect(combined.billsDueSoon).toBe(320_000);

    const neither = combinedMoneyPicture([trade]);
    expect(neither.spendable).toBeNull();
    expect(neither.notCounted).toHaveLength(1);
  });

  it('describes only the businesses in Yours to spend: a left-out business’s refund, later bills and waits stay out', () => {
    const hold = businessMoneyPicture(
      baseFigures({
        administrationId: HOLD,
        setAside: { amount: 0, vat: 0, vatRefund: 5_000, assessments: [] },
      }),
      { today: '2026-12-06', name: 'Holding' },
    );
    // No statements yet, with a VAT refund, bills due after 30 days and payments still to explain.
    const trade = businessMoneyPicture(
      baseFigures({
        administrationId: TRADE,
        bank: { amount: 0, at: null, accounts: 1, unexplained: null, withoutStatements: 1 },
        setAside: { amount: 0, vat: 0, vatRefund: 21_400, assessments: [] },
        payable: { amount: 400_000, invoices: 3, counterparties: 1 },
        payableDueSoon: { amount: 100_000, invoices: 1, counterparties: 1 },
        result: { ...baseFigures().result, waitingPayments: 2 },
      }),
      { today: '2026-12-06', name: 'Trading' },
    );
    const combined = combinedMoneyPicture([hold, trade]);
    expect(combined.vatRefund).toBe(26_400);
    expect(combined.billsLater).toBe(60_000 + 300_000);
    // Only Holding's refund and later bills describe the sum.
    expect(combined.spendableFrom.vatRefund).toBe(5_000);
    expect(combined.spendableFrom.billsLater).toBe(60_000);
    // Trading is named as left out, without its own waits.
    const kinds = combined.spendableFrom.caveats.map((c) => `${c.businessName}:${c.kind}`);
    expect(kinds).toContain('Trading:no_statements');
    expect(kinds).not.toContain('Trading:waiting_payments');
  });

  it('says there is no euro balance when one business has no bank account and the other only foreign ones', () => {
    const noBank = businessMoneyPicture(baseFigures({ administrationId: HOLD, bank: null }), {
      today: '2026-12-06',
      name: 'Holding',
    });
    const foreign = businessMoneyPicture(
      baseFigures({
        administrationId: TRADE,
        bank: {
          amount: 0,
          at: null,
          accounts: 0,
          unexplained: null,
          withoutStatements: 0,
          otherCurrencies: [
            { currency: 'USD', amount: 125_000, at: '2026-12-01', accounts: 1, withoutStatements: 0 },
          ],
        },
      }),
      { today: '2026-12-06', name: 'Trading' },
    );
    expect(noBank.bankStatus).toBe('no_bank');
    const combined = combinedMoneyPicture([noBank, foreign]);
    expect(combined.spendable).toBeNull();
    expect(combined.foreignOnly).toBe(true);
    expect(combined.noBankAccounts).toBe(false);
    // Neither has an account to add statements for: no business asks for them.
    expect(combinedMoneyPicture([noBank]).foreignOnly).toBe(false);
    expect(combinedMoneyPicture([noBank]).noBankAccounts).toBe(true);
  });

  it('counts the accounts left out of the bank balance for missing statements', () => {
    const hold = businessMoneyPicture(
      baseFigures({
        bank: {
          amount: 500_000,
          at: '2026-12-04',
          accounts: 3,
          unexplained: null,
          withoutStatements: 2,
          fromBooks: 0,
        },
      }),
      { today: '2026-12-06' },
    );
    const combined = combinedMoneyPicture([hold]);
    expect(combined.accountsNotCounted).toBe(2);
    expect(combined.spendable).toBe(500_000 - 100_000 - 120_000);
  });
});

describe('computeCompleteUpTo', () => {
  it('picks the earliest ceiling of statements, unexplained payments and waiting documents', () => {
    expect(
      computeCompleteUpTo({
        startDate: '2026-01-01',
        horizon: '2026-12-06',
        bankAccountCount: 1,
        statementCeiling: '2026-11-30',
        statementBlocker: { kind: 'statement_gap', accountName: 'Business account', day: '2026-11-30' },
        earliestUnexplainedPayment: '2026-11-05',
        unexplainedPaymentsCount: 4,
        earliestWaitingDocument: '2026-11-12',
        waitingDocumentsCount: 2,
      }),
    ).toEqual({
      upTo: '2026-11-04',
      blocker: { kind: 'unexplained_payments', count: 4, firstDay: '2026-11-05' },
    });
  });

  it('returns null with the exact blocker when nothing is complete yet', () => {
    expect(
      computeCompleteUpTo({
        startDate: '2026-01-01',
        horizon: '2026-12-06',
        bankAccountCount: 0,
        statementCeiling: null,
        statementBlocker: null,
        earliestUnexplainedPayment: null,
        unexplainedPaymentsCount: 0,
        earliestWaitingDocument: null,
        waitingDocumentsCount: 0,
      }),
    ).toEqual({ upTo: null, blocker: { kind: 'no_bank_account' } });

    expect(
      computeCompleteUpTo({
        startDate: '2026-01-01',
        horizon: '2026-12-06',
        bankAccountCount: 1,
        statementCeiling: '2026-12-06',
        statementBlocker: null,
        earliestUnexplainedPayment: null,
        unexplainedPaymentsCount: 0,
        earliestWaitingDocument: '2026-01-01',
        waitingDocumentsCount: 3,
      }),
    ).toEqual({
      upTo: null,
      blocker: { kind: 'waiting_documents', count: 3, firstDay: '2026-01-01' },
    });
  });

  it('returns horizon with null blocker when completely caught up', () => {
    expect(
      computeCompleteUpTo({
        startDate: '2026-01-01',
        horizon: '2026-12-06',
        bankAccountCount: 2,
        statementCeiling: '2026-12-06',
        statementBlocker: null,
        earliestUnexplainedPayment: null,
        unexplainedPaymentsCount: 0,
        earliestWaitingDocument: null,
        waitingDocumentsCount: 0,
      }),
    ).toEqual({ upTo: '2026-12-06', blocker: null });
  });

  it('stops at payments set aside for the accountant and documents asking which business', () => {
    const caughtUp = {
      startDate: '2026-01-01',
      horizon: '2026-12-06',
      bankAccountCount: 1,
      statementCeiling: '2026-12-06',
      statementBlocker: null,
      earliestUnexplainedPayment: null,
      unexplainedPaymentsCount: 0,
      earliestWaitingDocument: '2026-11-20',
      waitingDocumentsCount: 1,
    };
    expect(
      computeCompleteUpTo({ ...caughtUp, earliestSetAsidePayment: '2026-10-02', setAsidePaymentsCount: 2 }),
    ).toEqual({
      upTo: '2026-10-01',
      blocker: { kind: 'set_aside_payments', count: 2, firstDay: '2026-10-02' },
    });
    expect(
      computeCompleteUpTo({ ...caughtUp, earliestUnroutedDocument: '2026-01-01', unroutedDocumentsCount: 5 }),
    ).toEqual({ upTo: null, blocker: { kind: 'unrouted_documents', count: 5, firstDay: '2026-01-01' } });
  });
});

describe('visibleVatThresholds and helpers', () => {
  const none = { count: 0, amount: 0, entries: [] };
  const sampleReport = (over?: {
    korThisYear?: number;
    korExceeded?: boolean;
    euKorEnabled?: boolean;
    euKorThisYear?: number;
    distThisYear?: number;
    distToCheck?: number;
  }): Pick<VatThresholdsReport, 'kor' | 'euKor' | 'distanceSales'> => ({
    kor: {
      year: 2026,
      limit: 2_000_000,
      thisYear: over?.korThisYear ?? 500_000,
      previousYear: 400_000,
      previousYearComplete: true,
      thisYearExceeded: over?.korExceeded ?? false,
      previousYearExceeded: false,
      status: over?.korExceeded ? 'exceeded' : 'ok',
      exemptCounted: none,
      exemptToCheck: none,
      incomeToCheck: none,
      abroadExcluded: 0,
      noneOnStandardExcluded: 0,
      needsVat: none,
      toReview: none,
      crossingSale: null,
      korActiveOnCrossing: false,
      korActiveToday: false,
      korEndedOn: null,
    },
    euKor: {
      enabled: over?.euKorEnabled ?? false,
      countries: [],
      effectiveSince: '2025-01-01',
      startsOn: null,
      year: 2026,
      limit: 10_000_000,
      thisYear: over?.euKorThisYear ?? 1_000_000,
      previousYear: null,
      previousYearComplete: false,
      thisYearExceeded: false,
      previousYearExceeded: false,
      status: 'ok',
      crossingSale: null,
      appliedQuarters: [],
      quarterReport: {
        quarter: '2026-Q3',
        from: '2026-07-01',
        to: '2026-09-30',
        due: '2026-10-31',
        required: false,
        total: 0,
        totalWhole: 0,
        rows: [],
        unknownCountryAmount: 0,
        unknownCountryLines: 0,
      },
    },
    distanceSales: {
      foreignVat: false,
      optedForeign: false,
      optedFrom: null,
      year: 2026,
      limit: 1_000_000,
      thisYear: over?.distThisYear ?? 200_000,
      previousYear: null,
      previousYearComplete: false,
      thisYearExceeded: false,
      previousYearExceeded: false,
      status: 'ok',
      crossingSale: null,
      byCountry: [],
      toCheck: over?.distToCheck ? { count: over.distToCheck, amount: 10_000, entries: [] } : none,
    },
  });

  it('hides all threshold cards below 70 % and shows each from 70 % or once crossed', () => {
    expect(atThresholdShowLevel(1_399_999, 2_000_000)).toBe(false);
    expect(atThresholdShowLevel(1_400_000, 2_000_000)).toBe(true);
    expect(visibleVatThresholds(sampleReport())).toEqual({
      kor: false,
      euKor: false,
      distanceSales: false,
      any: false,
    });
    expect(visibleVatThresholds(sampleReport({ korThisYear: 1_400_000 }))).toEqual({
      kor: true,
      euKor: false,
      distanceSales: false,
      any: true,
    });
    expect(visibleVatThresholds(sampleReport({ distThisYear: 700_000 }))).toEqual({
      kor: false,
      euKor: false,
      distanceSales: true,
      any: true,
    });
    expect(visibleVatThresholds(sampleReport({ euKorEnabled: true }))).toEqual({
      kor: false,
      euKor: true,
      distanceSales: false,
      any: true,
    });
    expect(visibleVatThresholds(sampleReport({ distToCheck: 1 })).distanceSales).toBe(true);
  });

  it('computes calendar day differences and package period keys', () => {
    expect(daysBetween('2026-11-10', '2026-12-06')).toBe(26);
    expect(daysBetween('2026-12-06', '2026-12-06')).toBe(0);
    expect(packagePeriodForVatPeriod('2026-11')).toBe('2026-Q4');
    expect(packagePeriodForVatPeriod('2026-Q3')).toBe('2026-Q3');
    expect(packagePeriodForVatPeriod('2026')).toBe('2026');
  });
});
