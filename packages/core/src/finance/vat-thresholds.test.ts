import { describe, expect, it } from 'vitest';
import type { VatSchemePeriod } from '../domain/finance.js';
import {
  buildOverviewThresholdNotes,
  unaddressedExceededThresholdCount,
  unaddressedThresholdSince,
} from './threshold-notes.js';
import {
  computeKorTurnover,
  computeVatThresholds,
  distanceSaleClass,
  EU_DISTANCE_SALES_LIMIT_CENTS,
  EU_KOR_TURNOVER_LIMIT_CENTS,
  euKorQuarterDueDate,
  type RevenueThresholdLine,
  type VatThresholdSettings,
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

const settings = (over: Partial<VatThresholdSettings> = {}): VatThresholdSettings => ({
  chosenAbroadOn: () => false,
  foreignVatToday: false,
  optedToday: false,
  optedFrom: null,
  euKorToday: false,
  euKorStartsOn: null,
  euKorCountriesToday: [],
  euKorInQuarter: false,
  euKorCountriesInQuarter: [],
  ...over,
});

const thresholds = (
  thisYearLines: RevenueThresholdLine[],
  over: {
    quarter?: string;
    schemes?: VatSchemePeriod[];
    settings?: Partial<VatThresholdSettings>;
    previousYearLines?: RevenueThresholdLine[];
  } = {},
) =>
  computeVatThresholds({
    year: 2026,
    quarter: over.quarter ?? '2026-Q1',
    today: '2026-12-01',
    startDate: '2025-01-01',
    schemes: over.schemes ?? [{ scheme: 'standard', startsOn: '2025-01-01', endsOn: null }],
    vatFiling: 'returns',
    settings: settings(over.settings),
    thisYearLines,
    previousYearLines: over.previousYearLines ?? [],
  });

describe('computeKorTurnover: what counts as the tax office counts it', () => {
  it('counts Dutch, EU goods and export turnover and exempt sales (to check); leaves out what is taxed abroad', () => {
    const summary = computeKorTurnover({
      year: 2026,
      today: '2026-06-30',
      startDate: '2025-01-01',
      schemes: korAllYear,
      vatFiling: 'kor',
      thisYearLines: [
        revLine({ entryNumber: 1, vatCode: 'nl_high', amount: 500_000 }),
        revLine({ entryNumber: 2, vatCode: 'eu_goods', amount: 300_000 }),
        revLine({ entryNumber: 3, vatCode: 'none', amount: 200_000 }),
        revLine({ entryNumber: 4, vatCode: 'nl_exempt', amount: 150_000 }),
        revLine({ entryNumber: 5, vatCode: 'eu_services', amount: 400_000 }),
        revLine({ entryNumber: 6, vatCode: 'non_eu_services', amount: 100_000 }),
        revLine({ entryNumber: 7, vatCode: 'nl_private_use', amount: 50_000 }),
        revLine({ entryNumber: 8, vatCode: 'review', amount: 70_000 }),
      ],
      previousYearLines: [],
    });
    expect(summary.thisYear).toBe(1_150_000);
    expect(summary.exemptCounted).toMatchObject({ count: 1, amount: 150_000 });
    expect(summary.abroadExcluded).toBe(550_000);
    expect(summary.toReview).toMatchObject({ count: 1, amount: 70_000 });
    expect(summary.status).toBe('ok');
  });

  it('lists sales without VAT on or after the day KOR ended as needing VAT, counted', () => {
    const schemes: VatSchemePeriod[] = [
      { scheme: 'kor', startsOn: '2025-01-01', endsOn: '2026-09-15' },
      { scheme: 'standard', startsOn: '2026-09-16', endsOn: null },
    ];
    const summary = computeKorTurnover({
      year: 2026,
      today: '2026-10-01',
      startDate: '2025-01-01',
      schemes,
      vatFiling: 'returns',
      thisYearLines: [
        revLine({ entryNumber: 1, entryDate: '2026-09-10', vatCode: 'none', amount: 1_900_000 }),
        revLine({ entryNumber: 2, entryDate: '2026-09-20', vatCode: 'none', amount: 300_000 }),
      ],
      previousYearLines: [],
    });
    expect(summary.thisYear).toBe(2_200_000);
    expect(summary.needsVat).toMatchObject({ count: 1, amount: 300_000 });
    expect(summary.noneOnStandardExcluded).toBe(0);
    expect(summary.korEndedOn).toBe('2026-09-16');
    expect(summary.korActiveToday).toBe(false);
  });

  it('names the crossing sale in date order and shows none when credit notes bring the year back under', () => {
    const lines = [
      revLine({ entryNumber: 2, entryDate: '2026-05-01', vatCode: 'none', amount: 1_975_000 }),
      revLine({ entryNumber: 1, entryDate: '2026-06-01', vatCode: 'none', amount: 50_000 }),
    ];
    const base = {
      year: 2026,
      today: '2026-06-30',
      startDate: '2025-01-01',
      schemes: korAllYear,
      vatFiling: 'kor' as const,
      previousYearLines: [],
    };
    expect(computeKorTurnover({ ...base, thisYearLines: lines }).crossingSale).toMatchObject({
      entryNumber: 1,
      entryDate: '2026-06-01',
    });
    const credited = [
      ...lines,
      revLine({ entryNumber: 3, entryDate: '2026-06-10', vatCode: 'none', amount: -100_000 }),
    ];
    const none = computeKorTurnover({ ...base, thisYearLines: credited });
    expect(none.thisYear).toBe(1_925_000);
    expect(none.crossingSale).toBeNull();
  });
});

describe('the €10,000 for goods sent to private customers elsewhere in the EU', () => {
  it('counts only EU goods to a customer without a VAT id; other foreign sales are to check, business sales neither', () => {
    expect(
      distanceSaleClass(revLine({ entryNumber: 1, vatCode: 'eu_goods', amount: 1, customerCountry: 'BE' })),
    ).toBe('qualifying');
    expect(
      distanceSaleClass(revLine({ entryNumber: 1, vatCode: 'nl_high', amount: 1, customerCountry: 'BE' })),
    ).toBe('to_check');
    expect(
      distanceSaleClass(
        revLine({
          entryNumber: 1,
          vatCode: 'eu_goods',
          amount: 1,
          customerCountry: 'BE',
          customerVatId: 'BE12',
        }),
      ),
    ).toBe('to_check');
    expect(
      distanceSaleClass(
        revLine({
          entryNumber: 1,
          vatCode: 'eu_goods',
          amount: 1,
          customerCountry: 'DE',
          customerVatId: 'DE123456789',
        }),
      ),
    ).toBeNull();
    expect(
      distanceSaleClass(
        revLine({ entryNumber: 1, vatCode: 'nl_reverse_charge', amount: 1, customerCountry: 'BE' }),
      ),
    ).toBeNull();
    expect(
      distanceSaleClass(revLine({ entryNumber: 1, vatCode: 'eu_goods', amount: 1, customerCountry: 'NL' })),
    ).toBeNull();
  });

  it('keeps consulting for a private customer abroad out of the counter and the Inbox, listed to check', () => {
    const res = thresholds([
      revLine({
        entryNumber: 1,
        entryDate: '2026-02-01',
        vatCode: 'nl_high',
        amount: 1_200_000,
        customerCountry: 'BE',
        entryChargesVat: true,
      }),
    ]);
    expect(res.distanceSales.thisYear).toBe(0);
    expect(res.distanceSales.status).toBe('ok');
    expect(res.distanceSales.toCheck).toMatchObject({ count: 1, amount: 1_200_000 });
  });

  it('places each sale by its own place of supply: NL before the crossing sale, the customer’s country from it on (Sol’s case)', () => {
    const lines = [
      revLine({
        entryNumber: 1,
        entryDate: '2026-02-10',
        vatCode: 'eu_goods',
        amount: 600_000,
        customerCountry: 'BE',
      }),
      revLine({
        entryNumber: 2,
        entryDate: '2026-05-10',
        vatCode: 'eu_goods',
        amount: 500_000,
        customerCountry: 'DE',
      }),
    ];
    const euKor = { euKorToday: true, euKorInQuarter: true, euKorCountriesInQuarter: ['BE', 'DE'] };
    const q1 = thresholds(lines, { quarter: '2026-Q1', settings: euKor });
    expect(q1.distanceSales).toMatchObject({ thisYear: 1_100_000, thisYearExceeded: true });
    expect(q1.distanceSales.crossingSale).toMatchObject({ entryNumber: 2, entryDate: '2026-05-10' });
    const rows = (r: typeof q1) =>
      Object.fromEntries(r.euKor.quarterReport.rows.map((x) => [x.country, x.amount]));
    expect(rows(q1)).toEqual({ NL: 600_000, BE: 0, DE: 0 });
    const q2 = thresholds(lines, { quarter: '2026-Q2', settings: euKor });
    expect(rows(q2)).toEqual({ NL: 0, BE: 0, DE: 500_000 });
    // The national KOR counter leaves out the sale taxed in Germany.
    expect(q2.kor.thisYear).toBe(600_000);
    expect(q2.kor.abroadExcluded).toBe(500_000);
  });

  it('places every sale abroad when last year passed €10,000, and from its start day for a choice', () => {
    const prev = [
      revLine({
        entryNumber: 1,
        entryDate: '2025-06-01',
        vatCode: 'eu_goods',
        amount: 1_100_000,
        customerCountry: 'BE',
      }),
    ];
    const lines = [
      revLine({
        entryNumber: 2,
        entryDate: '2026-02-01',
        vatCode: 'eu_goods',
        amount: 100_000,
        customerCountry: 'BE',
      }),
      revLine({
        entryNumber: 3,
        entryDate: '2026-08-01',
        vatCode: 'eu_goods',
        amount: 100_000,
        customerCountry: 'DE',
      }),
    ];
    const lastYear = thresholds(lines, { previousYearLines: prev, settings: { euKorInQuarter: true } });
    expect(lastYear.distanceSales.previousYearExceeded).toBe(true);
    expect(lastYear.euKor.quarterReport.rows.find((r) => r.country === 'BE')?.amount).toBe(100_000);

    const chosen = thresholds(lines, {
      quarter: '2026-Q3',
      settings: { chosenAbroadOn: (day) => day >= '2026-07-01', optedToday: true, optedFrom: '2026-07-01' },
    });
    expect(chosen.kor.abroadExcluded).toBe(100_000);
    expect(chosen.euKor.quarterReport.rows.find((r) => r.country === 'DE')?.amount).toBe(100_000);
    expect(chosen.distanceSales).toMatchObject({ optedForeign: true, optedFrom: '2026-07-01', status: 'ok' });
  });
});

describe('EU-KOR', () => {
  it('reports each quarter, keeps nil rows, and says when it isn’t required', () => {
    expect(euKorQuarterDueDate('2026-Q4')).toBe('2027-01-31');
    const res = thresholds(
      [
        revLine({
          entryNumber: 1,
          entryDate: '2026-02-01',
          vatCode: 'eu_services',
          amount: 300_000,
          customerVatId: 'DE123456789',
        }),
      ],
      {
        settings: {
          euKorToday: true,
          euKorStartsOn: '2026-04-01',
          euKorInQuarter: false,
          euKorCountriesInQuarter: [],
        },
      },
    );
    expect(res.euKor.quarterReport.required).toBe(false);
    expect(res.euKor.startsOn).toBe('2026-04-01');
    expect(res.euKor.quarterReport.rows).toEqual([
      expect.objectContaining({ country: 'NL', amount: 0 }),
      expect.objectContaining({ country: 'DE', amount: 300_000 }),
    ]);
  });

  it('can’t place a service to an EU customer without a valid VAT id', () => {
    const res = thresholds([
      revLine({
        entryNumber: 1,
        entryDate: '2026-02-01',
        vatCode: 'eu_services',
        amount: 300_000,
        customerCountry: 'FR',
      }),
    ]);
    expect(res.euKor.quarterReport).toMatchObject({ unknownCountryAmount: 300_000, unknownCountryLines: 1 });
  });

  it('tracks the €100,000 across the EU this year and last', () => {
    const res = thresholds(
      [
        revLine({
          entryNumber: 2,
          entryDate: '2026-03-01',
          vatCode: 'nl_high',
          amount: EU_KOR_TURNOVER_LIMIT_CENTS + 1,
        }),
      ],
      {
        previousYearLines: [
          revLine({ entryNumber: 1, entryDate: '2025-03-01', vatCode: 'nl_high', amount: 50_000 }),
        ],
      },
    );
    expect(res.euKor).toMatchObject({ thisYearExceeded: true, previousYear: 50_000, status: 'exceeded' });
    expect(res.passedOn.euKor).toBe('2026-03-01');
  });
});

describe('buildOverviewThresholdNotes', () => {
  const korLines = [revLine({ entryNumber: 1, entryDate: '2026-09-16', vatCode: 'none', amount: 2_100_000 })];

  it('shows near and passed thresholds, counts only the unaddressed passed ones, and dates them when passed', () => {
    const res = thresholds(
      [
        ...korLines,
        revLine({
          entryNumber: 2,
          entryDate: '2026-04-01',
          vatCode: 'eu_goods',
          amount: EU_DISTANCE_SALES_LIMIT_CENTS + 1,
          customerCountry: 'DE',
        }),
      ],
      { schemes: korAllYear, quarter: '2026-Q3' },
    );
    const notes = buildOverviewThresholdNotes({
      ...res,
      icpGoods: {
        currentQuarter: '2026-Q3',
        currentQuarterTotal: 4_500_000,
        monthlyRequired: false,
        chosenCadence: 'quarter',
        previousQuarters: [],
        passedOn: null,
      },
    });
    expect(notes.map((n) => [n.kind, n.status])).toEqual([
      ['kor', 'exceeded'],
      ['distance_sales', 'exceeded'],
      ['icp_goods', 'near'],
    ]);
    expect(notes[0]).toMatchObject({ needsSchemeEnd: true, passedOn: '2026-09-16' });
    expect(unaddressedExceededThresholdCount(notes)).toBe(2);
    expect(unaddressedThresholdSince(notes)).toBe('2026-04-01');
  });

  it('stops the KOR note once KOR has ended', () => {
    const ended: VatSchemePeriod[] = [
      { scheme: 'kor', startsOn: '2025-01-01', endsOn: '2026-09-15' },
      { scheme: 'standard', startsOn: '2026-09-16', endsOn: null },
    ];
    const res = thresholds(korLines, { schemes: ended });
    const notes = buildOverviewThresholdNotes({
      ...res,
      icpGoods: {
        currentQuarter: '2026-Q4',
        currentQuarterTotal: 0,
        monthlyRequired: false,
        chosenCadence: 'quarter',
        previousQuarters: [],
        passedOn: null,
      },
    });
    expect(notes).toEqual([]);
  });

  it('says which earlier quarter set off the ICP goods note', () => {
    const res = thresholds([]);
    const notes = buildOverviewThresholdNotes({
      ...res,
      icpGoods: {
        currentQuarter: '2026-Q3',
        currentQuarterTotal: 0,
        monthlyRequired: true,
        chosenCadence: 'quarter',
        previousQuarters: [
          { quarter: '2025-Q3', total: 0, exceeded: false },
          { quarter: '2025-Q4', total: 0, exceeded: false },
          { quarter: '2026-Q1', total: 0, exceeded: false },
          { quarter: '2026-Q2', total: 6_000_000, exceeded: true },
        ],
        passedOn: '2026-05-20',
      },
    });
    expect(notes).toEqual([
      expect.objectContaining({
        kind: 'icp_goods',
        status: 'exceeded',
        exceededQuarter: '2026-Q2',
        passedOn: '2026-05-20',
      }),
    ]);
  });
});
