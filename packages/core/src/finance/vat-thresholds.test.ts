import { describe, expect, it } from 'vitest';
import type { VatCode, VatSchemePeriod } from '../domain/finance.js';
import type { VatAccountFacts } from './vat-nl.js';
import {
  buildEuKorQuarterReport,
  buildOverviewThresholdNotes,
  classifyKorCrossingDraft,
  computeDistanceSalesSummary,
  computeEuKorSummary,
  computeKorTurnover,
  EU_DISTANCE_SALES_LIMIT_CENTS,
  EU_KOR_TURNOVER_LIMIT_CENTS,
  euKorQuarterDueDate,
  type RevenueThresholdLine,
  unaddressedExceededThresholdCount,
} from './vat-thresholds.js';

const eid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function revLine(
  overrides: Partial<RevenueThresholdLine> & { entryNumber: number; amount: number },
): RevenueThresholdLine {
  return {
    entryId: eid(overrides.entryNumber),
    entryNumber: overrides.entryNumber,
    entryDate: overrides.entryDate ?? '2026-06-01',
    reversesEntryId: overrides.reversesEntryId ?? null,
    vatCode: overrides.vatCode === undefined ? 'none' : overrides.vatCode,
    amount: overrides.amount,
    entryChargesVat: overrides.entryChargesVat ?? false,
    customerCountry: overrides.customerCountry ?? 'NL',
    customerVatId: overrides.customerVatId ?? null,
  };
}

const korAllYear: VatSchemePeriod[] = [{ scheme: 'kor', startsOn: '2025-01-01', endsOn: null }];
const standardAllYear: VatSchemePeriod[] = [{ scheme: 'standard', startsOn: '2025-01-01', endsOn: null }];

describe('computeKorTurnover', () => {
  it('counts Dutch & EU-goods/export turnover, excludes exempt/EU-services/non-EU-services/private-use, and handles exact €20,000 boundary', () => {
    const lines: RevenueThresholdLine[] = [
      revLine({ entryNumber: 1, entryDate: '2026-01-15', vatCode: 'none', amount: 1_500_000 }),
      revLine({ entryNumber: 2, entryDate: '2026-02-15', vatCode: 'eu_goods', amount: 300_000 }),
      revLine({ entryNumber: 3, entryDate: '2026-03-15', vatCode: 'nl_reverse_charge', amount: 200_000 }),
      // Excluded from KOR turnover:
      revLine({ entryNumber: 4, entryDate: '2026-04-01', vatCode: 'nl_exempt', amount: 500_000 }),
      revLine({
        entryNumber: 5,
        entryDate: '2026-04-05',
        vatCode: 'eu_services',
        amount: 400_000,
        customerCountry: 'DE',
      }),
      revLine({
        entryNumber: 6,
        entryDate: '2026-04-10',
        vatCode: 'non_eu_services',
        amount: 300_000,
        customerCountry: 'US',
      }),
      revLine({ entryNumber: 7, entryDate: '2026-04-15', vatCode: 'nl_private_use', amount: 100_000 }),
      revLine({ entryNumber: 8, entryDate: '2026-04-20', vatCode: 'review', amount: 50_000 }),
    ];

    const summary = computeKorTurnover({
      year: 2026,
      today: '2026-05-01',
      startDate: '2025-01-01',
      schemes: korAllYear,
      vatFiling: 'kor',
      thisYearLines: lines,
      previousYearLines: [
        revLine({ entryNumber: 90, entryDate: '2025-11-01', vatCode: 'none', amount: 1_200_000 }),
      ],
    });

    expect(summary.thisYear).toBe(2_000_000);
    expect(summary.thisYearExceeded).toBe(false);
    expect(summary.previousYear).toBe(1_200_000);
    expect(summary.previousYearComplete).toBe(true);
    expect(summary.previousYearExceeded).toBe(false);
    expect(summary.status).toBe('near'); // 20,000 / 20,000 >= 80%, not > 20,000
    expect(summary.exemptExcluded).toBe(500_000);
    expect(summary.foreignEuExcluded).toBe(400_000);
    expect(summary.outsideEuExcluded).toBe(300_000);
    expect(summary.toReviewCount).toBe(1);
    expect(summary.crossingSale).toBeNull();
  });

  it('identifies the exact crossing sale (Belastingdienst €19,750 + €500 example) and ignores reversed pairs', () => {
    const lines: RevenueThresholdLine[] = [
      // Reversed entry should not trigger crossing
      revLine({ entryNumber: 1, entryDate: '2026-02-01', vatCode: 'none', amount: 2_500_000 }),
      revLine({
        entryNumber: 2,
        entryDate: '2026-02-02',
        vatCode: 'none',
        amount: -2_500_000,
        reversesEntryId: eid(1),
      }),
      // Actual running sales: €19,750 on 15 Sep, €500 on 16 Sep
      revLine({ entryNumber: 3, entryDate: '2026-09-15', vatCode: 'none', amount: 1_975_000 }),
      revLine({
        entryNumber: 4,
        entryDate: '2026-09-16',
        vatCode: 'nl_high',
        amount: 50_000,
        entryChargesVat: true,
      }),
    ];

    const stillKor = computeKorTurnover({
      year: 2026,
      today: '2026-09-20',
      startDate: '2026-01-01',
      schemes: korAllYear,
      vatFiling: 'kor',
      thisYearLines: lines,
      previousYearLines: [],
    });

    expect(stillKor.thisYear).toBe(2_025_000);
    expect(stillKor.thisYearExceeded).toBe(true);
    expect(stillKor.previousYear).toBeNull();
    expect(stillKor.status).toBe('exceeded');
    expect(stillKor.crossingSale).toEqual({
      entryId: eid(4),
      entryNumber: 4,
      entryDate: '2026-09-16',
      amount: 50_000,
      taxed: true,
    });
    expect(stillKor.korActiveOnCrossing).toBe(true);
    expect(stillKor.korActiveToday).toBe(true);

    // Once the owner ends KOR on 2026-09-15 (standard from 2026-09-16), korActiveOnCrossing & korActiveToday clear.
    const endedKor = computeKorTurnover({
      year: 2026,
      today: '2026-09-20',
      startDate: '2026-01-01',
      schemes: [
        { scheme: 'kor', startsOn: '2026-01-01', endsOn: '2026-09-15' },
        { scheme: 'standard', startsOn: '2026-09-16', endsOn: null },
      ],
      vatFiling: 'returns',
      thisYearLines: lines,
      previousYearLines: [],
    });
    expect(endedKor.korActiveOnCrossing).toBe(false);
    expect(endedKor.korActiveToday).toBe(false);
  });

  it('excludes `none` revenue on standard-VAT days from KOR turnover', () => {
    const lines: RevenueThresholdLine[] = [
      revLine({ entryNumber: 1, entryDate: '2026-03-01', vatCode: 'none', amount: 800_000 }),
      revLine({
        entryNumber: 2,
        entryDate: '2026-03-05',
        vatCode: 'nl_high',
        amount: 500_000,
        entryChargesVat: true,
      }),
    ];
    const res = computeKorTurnover({
      year: 2026,
      today: '2026-04-01',
      startDate: '2026-01-01',
      schemes: standardAllYear,
      vatFiling: 'returns',
      thisYearLines: lines,
      previousYearLines: [],
    });
    expect(res.thisYear).toBe(500_000);
    expect(res.noneOnStandardExcluded).toBe(800_000);
  });
});

describe('classifyKorCrossingDraft', () => {
  const accounts: Record<string, VatAccountFacts> = {
    rev: { type: 'revenue', role: null },
    vat: { type: 'liability', role: 'vat_payable' },
    bank: { type: 'asset', role: 'bank' },
  };
  const accountOf = (l: { acc: string }) => accounts[l.acc];

  it('flags an untaxed KOR draft that pushes turnover over €20,000', () => {
    const reason = classifyKorCrossingDraft({
      entryDate: '2026-09-16',
      turnoverBefore: 1_975_000,
      lines: [
        { acc: 'bank', vatCode: null as VatCode | null, debit: 50_000, credit: 0 },
        { acc: 'rev', vatCode: 'none' as VatCode | null, debit: 0, credit: 50_000 },
      ],
      accountOf,
    });
    expect(reason).toEqual({
      code: 'kor_threshold_crossed',
      turnoverBefore: 1_975_000,
      saleAmount: 50_000,
      limit: 2_000_000,
      effectiveFrom: '2026-09-16',
      taxed: false,
    });
  });

  it('marks taxed: true when the crossing sale already charges Dutch VAT, and ignores credit notes / under-limit drafts', () => {
    const taxedReason = classifyKorCrossingDraft({
      entryDate: '2026-09-16',
      turnoverBefore: 1_975_000,
      lines: [
        { acc: 'bank', vatCode: null as VatCode | null, debit: 60_500, credit: 0 },
        { acc: 'rev', vatCode: 'nl_high' as VatCode | null, debit: 0, credit: 50_000 },
        { acc: 'vat', vatCode: 'nl_high' as VatCode | null, debit: 0, credit: 10_500 },
      ],
      accountOf,
    });
    expect(taxedReason?.taxed).toBe(true);

    // Exact boundary (€19,500 + €500 = €20,000) does not cross
    expect(
      classifyKorCrossingDraft({
        entryDate: '2026-09-16',
        turnoverBefore: 1_950_000,
        lines: [{ acc: 'rev', vatCode: 'none' as VatCode | null, debit: 0, credit: 50_000 }],
        accountOf,
      }),
    ).toBeNull();

    // Credit note does not cross
    expect(
      classifyKorCrossingDraft({
        entryDate: '2026-09-16',
        turnoverBefore: 2_100_000,
        lines: [{ acc: 'rev', vatCode: 'none' as VatCode | null, debit: 50_000, credit: 0 }],
        accountOf,
      }),
    ).toBeNull();
  });
});

describe('computeDistanceSalesSummary', () => {
  it('counts combined EU B2C distance sales & digital services across EU states, excluding B2B with EU VAT id and non-EU', () => {
    const lines: RevenueThresholdLine[] = [
      // B2C Germany
      revLine({
        entryNumber: 1,
        entryDate: '2026-02-01',
        vatCode: 'nl_high',
        amount: 600_000,
        customerCountry: 'DE',
      }),
      // B2C Belgium -> crosses €10,000 combined
      revLine({
        entryNumber: 2,
        entryDate: '2026-05-01',
        vatCode: 'nl_high',
        amount: 500_000,
        customerCountry: 'BE',
      }),
      // B2B Germany with EU VAT id -> excluded
      revLine({
        entryNumber: 3,
        entryDate: '2026-06-01',
        vatCode: 'nl_high',
        amount: 900_000,
        customerCountry: 'DE',
        customerVatId: 'DE123456789',
      }),
      // Non-EU consumer (US) -> excluded
      revLine({
        entryNumber: 4,
        entryDate: '2026-06-05',
        vatCode: 'nl_high',
        amount: 400_000,
        customerCountry: 'US',
      }),
      // Domestic NL -> excluded
      revLine({
        entryNumber: 5,
        entryDate: '2026-06-10',
        vatCode: 'nl_high',
        amount: 800_000,
        customerCountry: 'NL',
      }),
    ];

    const summary = computeDistanceSalesSummary({
      year: 2026,
      startDate: '2025-01-01',
      optedForeign: false,
      thisYearLines: lines,
      previousYearLines: [],
    });

    expect(summary.limit).toBe(EU_DISTANCE_SALES_LIMIT_CENTS);
    expect(summary.thisYear).toBe(1_100_000);
    expect(summary.thisYearExceeded).toBe(true);
    expect(summary.status).toBe('exceeded');
    expect(summary.crossingSale?.entryNumber).toBe(2);
    expect(summary.byCountry).toEqual([
      { country: 'BE', amount: 500_000, lineCount: 1 },
      { country: 'DE', amount: 600_000, lineCount: 1 },
    ]);

    // When voluntarily opted into foreign VAT / OSS, status stays ok.
    const opted = computeDistanceSalesSummary({
      year: 2026,
      startDate: '2025-01-01',
      optedForeign: true,
      thisYearLines: lines,
      previousYearLines: [],
    });
    expect(opted.status).toBe('ok');
  });
});

describe('EU-KOR summary and quarterly report', () => {
  it('computes due dates, keeps nil €0 rows for NL and configured EU-KOR countries, and attributes distance sales by €10k rule', () => {
    expect(euKorQuarterDueDate('2026-Q1')).toBe('2026-04-30');
    expect(euKorQuarterDueDate('2026-Q4')).toBe('2027-01-31');

    const quarterLines: RevenueThresholdLine[] = [
      revLine({
        entryNumber: 1,
        entryDate: '2026-01-15',
        vatCode: 'nl_high',
        amount: 400_000,
        customerCountry: 'NL',
      }),
      // Distance sale to BE consumer
      revLine({
        entryNumber: 2,
        entryDate: '2026-02-01',
        vatCode: 'nl_high',
        amount: 150_000,
        customerCountry: 'BE',
      }),
      // EU service to FR without known country -> unknownCountryAmount
      revLine({
        entryNumber: 3,
        entryDate: '2026-03-01',
        vatCode: 'eu_services',
        amount: 50_000,
        customerCountry: null,
      }),
    ];

    // Under €10k distance sales -> BE consumer sale counts in NL; DE configured country still shown at €0.
    const under10k = buildEuKorQuarterReport({
      quarter: '2026-Q1',
      lines: quarterLines,
      schemes: standardAllYear,
      vatFiling: 'returns',
      euKorEnabled: true,
      euKorCountries: ['BE', 'DE'],
      distanceSalesForeign: false,
    });
    expect(under10k.due).toBe('2026-04-30');
    expect(under10k.rows).toEqual([
      { country: 'NL', inEuKor: false, amount: 550_000, amountWhole: 5500, lineCount: 2 },
      { country: 'BE', inEuKor: true, amount: 0, amountWhole: 0, lineCount: 0 },
      { country: 'DE', inEuKor: true, amount: 0, amountWhole: 0, lineCount: 0 },
    ]);
    expect(under10k.unknownCountryAmount).toBe(50_000);
    expect(under10k.total).toBe(600_000);

    // Above €10k distance sales -> BE consumer sale counts in BE.
    const over10k = buildEuKorQuarterReport({
      quarter: '2026-Q1',
      lines: quarterLines,
      schemes: standardAllYear,
      vatFiling: 'returns',
      euKorEnabled: true,
      euKorCountries: ['BE', 'DE'],
      distanceSalesForeign: true,
    });
    expect(over10k.rows).toEqual([
      { country: 'NL', inEuKor: false, amount: 400_000, amountWhole: 4000, lineCount: 1 },
      { country: 'BE', inEuKor: true, amount: 150_000, amountWhole: 1500, lineCount: 1 },
      { country: 'DE', inEuKor: true, amount: 0, amountWhole: 0, lineCount: 0 },
    ]);
  });

  it('tracks the €100,000 EU-wide limit across this year and last year', () => {
    const thisYearLines = [
      revLine({
        entryNumber: 1,
        entryDate: '2026-02-01',
        vatCode: 'nl_high',
        amount: 6_000_000,
        customerCountry: 'NL',
      }),
      revLine({
        entryNumber: 2,
        entryDate: '2026-05-01',
        vatCode: 'eu_services',
        amount: 4_500_000,
        customerCountry: 'DE',
        customerVatId: 'DE123456789',
      }),
    ];
    const summary = computeEuKorSummary({
      enabled: true,
      countries: ['DE', 'BE'],
      year: 2026,
      quarter: '2026-Q2',
      startDate: '2025-01-01',
      schemes: standardAllYear,
      vatFiling: 'returns',
      distanceSalesForeignThisYear: false,
      distanceSalesForeignPrevYear: false,
      thisYearLines,
      previousYearLines: [],
      quarterLines: [thisYearLines[1] as RevenueThresholdLine],
    });
    expect(summary.limit).toBe(EU_KOR_TURNOVER_LIMIT_CENTS);
    expect(summary.thisYear).toBe(10_500_000);
    expect(summary.thisYearExceeded).toBe(true);
    expect(summary.status).toBe('exceeded');
    expect(summary.crossingSale?.entryNumber).toBe(2);
    expect(summary.countries).toEqual(['BE', 'DE']);
  });
});

describe('buildOverviewThresholdNotes and unaddressedExceededThresholdCount', () => {
  it('shows only relevant near/exceeded notes and counts only unaddressed exceeded thresholds for Inbox', () => {
    const kor = computeKorTurnover({
      year: 2026,
      today: '2026-09-20',
      startDate: '2026-01-01',
      schemes: korAllYear,
      vatFiling: 'kor',
      thisYearLines: [
        revLine({ entryNumber: 1, entryDate: '2026-09-16', vatCode: 'none', amount: 2_100_000 }),
      ],
      previousYearLines: [],
    });
    const euKor = computeEuKorSummary({
      enabled: true,
      countries: ['DE'],
      year: 2026,
      quarter: '2026-Q3',
      startDate: '2026-01-01',
      schemes: korAllYear,
      vatFiling: 'kor',
      distanceSalesForeignThisYear: false,
      distanceSalesForeignPrevYear: false,
      thisYearLines: [
        revLine({ entryNumber: 2, entryDate: '2026-05-01', vatCode: 'nl_high', amount: 8_500_000 }),
      ],
      previousYearLines: [],
      quarterLines: [],
    });
    const distanceSales = computeDistanceSalesSummary({
      year: 2026,
      startDate: '2026-01-01',
      optedForeign: false,
      thisYearLines: [
        revLine({
          entryNumber: 3,
          entryDate: '2026-04-01',
          vatCode: 'nl_high',
          amount: 1_200_000,
          customerCountry: 'DE',
        }),
      ],
      previousYearLines: [],
    });

    const notes = buildOverviewThresholdNotes({
      kor,
      korRelevant: true,
      euKor,
      distanceSales,
      icpGoods: {
        currentQuarter: '2026-Q3',
        currentQuarterTotal: 4_500_000, // 90% -> near
        monthlyRequired: false,
        chosenCadence: 'quarter',
        crossingQuarter: null,
      },
    });

    expect(notes.map((n) => [n.kind, n.status])).toEqual([
      ['kor', 'exceeded'],
      ['eu_kor', 'near'],
      ['distance_sales', 'exceeded'],
      ['icp_goods', 'near'],
    ]);
    expect(notes[0]?.needsSchemeEnd).toBe(true);
    // Only exceeded unaddressed thresholds count for Inbox (KOR + distance_sales = 2; near thresholds excluded).
    expect(unaddressedExceededThresholdCount(notes)).toBe(2);

    // Once KOR is ended (korActiveOnCrossing=false, korActiveToday=false), KOR clears from Inbox count.
    const endedKor = { ...kor, korActiveOnCrossing: false, korActiveToday: false };
    const notesAfterKorEnd = buildOverviewThresholdNotes({
      kor: endedKor,
      korRelevant: true,
      euKor,
      distanceSales,
      icpGoods: {
        currentQuarter: '2026-Q3',
        currentQuarterTotal: 4_500_000,
        monthlyRequired: false,
        chosenCadence: 'quarter',
        crossingQuarter: null,
      },
    });
    expect(unaddressedExceededThresholdCount(notesAfterKorEnd)).toBe(1);
  });
});
