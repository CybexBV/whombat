import { describe, expect, it } from 'vitest';
import type { VatSchemePeriod } from '../domain/finance.js';
import { revenueAccountKind } from './revenue-accounts.js';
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
    ...(overrides.account ? { account: overrides.account } : {}),
    ...(overrides.creditsEntryId ? { creditsEntryId: overrides.creditsEntryId } : {}),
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
  euKorQuartersOfYear: [],
  ...over,
});

const thresholds = (
  thisYearLines: RevenueThresholdLine[],
  over: {
    quarter?: string;
    schemes?: VatSchemePeriod[];
    settings?: Partial<VatThresholdSettings>;
    previousYearLines?: RevenueThresholdLine[];
    twoYearsAgoLines?: RevenueThresholdLine[];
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
    twoYearsAgoLines: over.twoYearsAgoLines ?? [],
  });

const rent = revenueAccountKind({ code: '8200', name: 'Huurontvangsten', rgsCode: 'WOvbHuo' });
const interest = revenueAccountKind({ code: '8100', name: 'Rentebaten', rgsCode: null });
const services = revenueAccountKind({ code: '8001', name: 'Omzet diensten', rgsCode: 'WOmzNodNod' });
const goods = revenueAccountKind({
  code: '8000',
  name: 'Omzet webshop',
  rgsCode: null,
  revenueKind: 'goods',
});

describe('computeKorTurnover: what counts as the tax office counts it', () => {
  it('counts Dutch, EU goods and export turnover; lists exempt sales it can’t tell apart; leaves out what is taxed abroad', () => {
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
    expect(summary.thisYear).toBe(1_000_000);
    expect(summary.exemptCounted).toMatchObject({ count: 0, amount: 0 });
    expect(summary.exemptToCheck).toMatchObject({ count: 1, amount: 150_000 });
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

  it('counts €18,000 of exempt care beside €5,000 of taxed work as no crossing, and exempt rent as one', () => {
    const base = {
      year: 2026,
      today: '2026-06-30',
      startDate: '2025-01-01',
      schemes: korAllYear,
      vatFiling: 'kor' as const,
      previousYearLines: [],
    };
    const taxed = revLine({ entryNumber: 1, entryDate: '2026-02-01', vatCode: 'none', amount: 500_000 });
    const care = computeKorTurnover({
      ...base,
      thisYearLines: [taxed, revLine({ entryNumber: 2, vatCode: 'nl_exempt', amount: 1_800_000 })],
    });
    expect(care).toMatchObject({ thisYear: 500_000, crossingSale: null, status: 'ok' });
    expect(care.exemptToCheck).toMatchObject({ count: 1, amount: 1_800_000 });
    const rented = computeKorTurnover({
      ...base,
      thisYearLines: [
        taxed,
        revLine({ entryNumber: 2, vatCode: 'nl_exempt', amount: 1_800_000, account: rent }),
      ],
    });
    expect(rented).toMatchObject({ thisYear: 2_300_000, thisYearExceeded: true });
    expect(rented.crossingSale).toMatchObject({ entryNumber: 2, taxed: true });
    expect(rented.exemptCounted).toMatchObject({ count: 1, amount: 1_800_000 });
  });

  it('counts insurance brokerage like rent, lists care, and lists a grant on the template’s other income', () => {
    const brokerage = revenueAccountKind({
      code: '8040',
      name: 'Provisie verzekeringen',
      rgsCode: null,
      revenueKind: 'financial',
    });
    const care = revenueAccountKind({ code: '8030', name: 'Omzet vrijgesteld', rgsCode: null });
    const other = revenueAccountKind({ code: '8900', name: 'Overige opbrengsten', rgsCode: null });
    const summary = computeKorTurnover({
      year: 2026,
      today: '2026-10-01',
      startDate: '2025-01-01',
      schemes: [
        { scheme: 'kor', startsOn: '2025-01-01', endsOn: '2026-09-15' },
        { scheme: 'standard', startsOn: '2026-09-16', endsOn: null },
      ],
      vatFiling: 'returns',
      thisYearLines: [
        revLine({
          entryNumber: 1,
          entryDate: '2026-02-01',
          vatCode: 'nl_exempt',
          amount: 800_000,
          account: rent,
        }),
        revLine({
          entryNumber: 2,
          entryDate: '2026-03-01',
          vatCode: 'nl_exempt',
          amount: 700_000,
          account: brokerage,
        }),
        revLine({
          entryNumber: 3,
          entryDate: '2026-04-01',
          vatCode: 'nl_exempt',
          amount: 900_000,
          account: care,
        }),
        // A grant after KOR ended: maybe not a sale, so neither counted nor needing VAT, but listed.
        revLine({
          entryNumber: 4,
          entryDate: '2026-10-01',
          vatCode: 'none',
          amount: 300_000,
          account: other,
        }),
      ],
      previousYearLines: [],
    });
    expect(summary.thisYear).toBe(1_500_000);
    expect(summary.exemptCounted).toMatchObject({ count: 2, amount: 1_500_000 });
    expect(summary.exemptToCheck).toMatchObject({
      count: 1,
      amount: 900_000,
      accounts: [{ code: '8030', name: 'Omzet vrijgesteld' }],
    });
    expect(summary.incomeToCheck).toMatchObject({
      count: 1,
      amount: 300_000,
      accounts: [{ code: '8900', name: 'Overige opbrengsten' }],
    });
    expect(summary.needsVat.count).toBe(0);
    // The owner's choice wins over the template: 8900 said to hold no sales is left out, not listed.
    const told = revenueAccountKind({
      code: '8900',
      name: 'Overige opbrengsten',
      rgsCode: null,
      revenueKind: 'not_sale',
    });
    expect(told).toMatchObject({ sales: false, unclear: false });
  });

  it('leaves bank interest out on a KOR day and after KOR ended', () => {
    const summary = computeKorTurnover({
      year: 2026,
      today: '2026-10-01',
      startDate: '2025-01-01',
      schemes: [
        { scheme: 'kor', startsOn: '2025-01-01', endsOn: '2026-09-15' },
        { scheme: 'standard', startsOn: '2026-09-16', endsOn: null },
      ],
      vatFiling: 'returns',
      thisYearLines: [
        revLine({
          entryNumber: 1,
          entryDate: '2026-03-31',
          vatCode: 'none',
          amount: 2_500,
          account: interest,
        }),
        revLine({
          entryNumber: 2,
          entryDate: '2026-09-30',
          vatCode: 'none',
          amount: 2_500,
          account: interest,
        }),
      ],
      previousYearLines: [],
    });
    expect(summary.thisYear).toBe(0);
    expect(summary.needsVat.count).toBe(0);
    expect(summary.noneOnStandardExcluded).toBe(5_000);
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
  const consumer = (n: number, entryDate: string, amount: number, customerCountry = 'BE') =>
    revLine({ entryNumber: n, entryDate, vatCode: 'nl_high', amount, customerCountry, account: goods });

  it('counts a sale to a customer abroad without a VAT id by that evidence, whatever its VAT code', () => {
    expect(distanceSaleClass(consumer(1, '2026-02-01', 1))).toBe('qualifying');
    expect(
      distanceSaleClass(
        revLine({ entryNumber: 1, vatCode: 'none', amount: 1, customerCountry: 'BE', account: goods }),
      ),
    ).toBe('qualifying');
    // A business invoice coded as an EU supply whose VAT id is missing or malformed: to check, never counted.
    expect(
      distanceSaleClass(revLine({ entryNumber: 1, vatCode: 'eu_goods', amount: 1, customerCountry: 'BE' })),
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
    expect(distanceSaleClass(consumer(1, '2026-02-01', 1, 'NL'))).toBeNull();
    // A service counts only when digital, which the reference code doesn't tell: the account is to check.
    expect(distanceSaleClass({ ...consumer(1, '2026-02-01', 1), account: services })).toBe('account_check');
    expect(
      distanceSaleClass({ ...consumer(1, '2026-02-01', 1), vatCode: 'none', account: interest }),
    ).toBeNull();
  });

  it('counts a correctly booked 21% shipment to a Belgian consumer, and lists a missing VAT id apart', () => {
    const res = thresholds([
      consumer(1, '2026-02-01', 1_200_000),
      revLine({
        entryNumber: 2,
        entryDate: '2026-02-02',
        vatCode: 'eu_goods',
        amount: 300_000,
        customerCountry: 'FR',
      }),
    ]);
    expect(res.distanceSales).toMatchObject({ thisYear: 1_200_000, status: 'exceeded' });
    expect(res.distanceSales.toCheck).toMatchObject({ count: 1, amount: 300_000 });
    // The business invoice without its VAT id has no place in the EU-KOR report either: it is to check.
    expect(res.euKor.quarterReport).toMatchObject({ unknownCountryAmount: 300_000, unknownCountryLines: 1 });
  });

  it('places each sale by its own place of supply: NL before the crossing sale, the customer’s country from it on (Sol’s case)', () => {
    const lines = [consumer(1, '2026-02-10', 600_000), consumer(2, '2026-05-10', 500_000, 'DE')];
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

  it('places a credit where the sale it credits was (Sol’s Q3 credit for a Q1 Belgian shipment)', () => {
    const lines = [
      consumer(1, '2026-02-10', 600_000),
      consumer(2, '2026-05-10', 500_000),
      { ...consumer(3, '2026-08-10', -50_000), creditsEntryId: eid(1) },
    ];
    const euKor = { euKorToday: true, euKorInQuarter: true, euKorCountriesInQuarter: ['BE'] };
    const q3 = thresholds(lines, { quarter: '2026-Q3', settings: euKor });
    const nl = q3.euKor.quarterReport.rows.find((r) => r.country === 'NL');
    expect(nl?.amount).toBe(-50_000);
    expect(q3.euKor.quarterReport.rows.find((r) => r.country === 'BE')?.amount).toBe(0);
    expect(q3.kor.thisYear).toBe(550_000);
  });

  it('keeps a sale that passed €10,000 abroad when a later credit brings the year under it', () => {
    const lines = [
      consumer(1, '2026-02-10', 600_000),
      consumer(2, '2026-05-10', 500_000, 'DE'),
      { ...consumer(3, '2026-07-10', -200_000), creditsEntryId: eid(1) },
    ];
    const euKor = { euKorToday: true, euKorInQuarter: true, euKorCountriesInQuarter: ['BE', 'DE'] };
    const q2 = thresholds(lines, { quarter: '2026-Q2', settings: euKor });
    expect(q2.euKor.quarterReport.rows.find((r) => r.country === 'DE')?.amount).toBe(500_000);
    // The counter shows the year's net, under €10,000.
    expect(q2.distanceSales).toMatchObject({
      thisYear: 900_000,
      thisYearExceeded: false,
      crossingSale: null,
    });
  });

  it('places every sale abroad when last year passed €10,000, and from its start day for a choice', () => {
    const prev = [consumer(1, '2025-06-01', 1_100_000)];
    const lines = [consumer(2, '2026-02-01', 100_000), consumer(3, '2026-08-01', 100_000, 'DE')];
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

  it('counts a shipment on a goods account, keeps a photo shoot on a services account Dutch, and lists an account that doesn’t say', () => {
    const shoot = revenueAccountKind({
      code: '8010',
      name: 'Fotografie',
      rgsCode: null,
      revenueKind: 'services',
    });
    const untold = revenueAccountKind({ code: '8020', name: 'Omzet overig', rgsCode: null });
    const sale = (n: number, account: typeof goods) =>
      revLine({
        entryNumber: n,
        entryDate: `2026-0${n}-01`,
        vatCode: 'none',
        amount: 600_000,
        customerCountry: 'BE',
        account,
      });
    const res = thresholds([sale(1, goods), sale(2, shoot), sale(3, untold)], { schemes: korAllYear });
    // Only the shipment counts towards €10,000.
    expect(res.distanceSales).toMatchObject({ thisYear: 600_000, status: 'ok' });
    // The account that doesn't say is listed by name, and its sale stays Dutch KOR turnover meanwhile.
    expect(res.distanceSales.toCheck).toMatchObject({
      count: 1,
      amount: 600_000,
      accounts: [{ code: '8020', name: 'Omzet overig' }],
    });
    expect(res.kor.thisYear).toBe(1_800_000);
    expect(res.kor.abroadExcluded).toBe(0);
    // Once the shipments pass €10,000 abroad, only they leave KOR: the shoot and the untold sale stay Dutch.
    const big = thresholds(
      [sale(1, goods), { ...sale(2, goods), entryNumber: 4 }, sale(2, shoot), sale(3, untold)].map(
        (l, i) => ({
          ...l,
          entryNumber: i + 1,
          entryId: eid(i + 1),
        }),
      ),
      { schemes: korAllYear },
    );
    expect(big.distanceSales.thisYearExceeded).toBe(true);
    expect(big.kor.thisYear).toBe(1_800_000);
    expect(big.kor.abroadExcluded).toBe(600_000);
  });

  it('reads the year before last, so 2025’s sales after a 2024 over €10,000 aren’t called Dutch', () => {
    const twoYearsAgo = [consumer(1, '2024-03-01', 1_100_000)];
    const prev = [consumer(2, '2025-03-01', 400_000)];
    const res = thresholds([], { previousYearLines: prev, twoYearsAgoLines: twoYearsAgo });
    // 2025's €4,000 was taxed in Belgium, so it isn't Dutch KOR turnover for 2025.
    expect(res.kor.previousYear).toBe(0);
    expect(res.distanceSales.previousYearExceeded).toBe(false);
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
          vatCode: 'nl_high',
          amount: EU_DISTANCE_SALES_LIMIT_CENTS + 1,
          customerCountry: 'DE',
          account: goods,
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
