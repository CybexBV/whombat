/**
 * Fixture stand-ins for Finance ICP listing (`finance.reportsIcp`), VAT thresholds (`finance.reportsThresholds`),
 * Overview threshold notes, and `'icp'` / `'eu_kor'` CSV exports. All names and VAT ids are invented examples.
 */
import type {
  FinanceAdministration,
  IcpReport,
  OverviewThresholdNote,
  QuarterKey,
  VatThresholdsReport,
} from '@whombat/core';
import {
  euKorQuarterDueDate,
  icpDueDate,
  NL_ICP_GOODS_QUARTERLY_LIMIT_CENTS,
  periodRange,
  previousQuartersOf,
  quarterOfPeriod,
  vatPeriodOf,
  vatSchemeForRange,
} from '@whombat/core/finance';
import { HOLD, TRADE } from './financeFixtureWorld';

export function fixtureIcpReport(admin: FinanceAdministration, period: string): IcpReport {
  const { from, to } = periodRange(period);
  const q = quarterOfPeriod(period);
  const prev4 = previousQuartersOf(q);
  const isTrade = admin.id === TRADE;
  const dueInfo = icpDueDate(period, {
    yearlyPermit: admin.icpYearlyPermit ?? false,
    yearlyPermitDue: admin.icpYearlyPermitDue ?? null,
  });

  if (isTrade) {
    return {
      administrationId: admin.id,
      period,
      from,
      to,
      closed: false,
      hasSupplies: true,
      vatFiling: admin.vatFiling ?? 'returns',
      vatScheme: vatSchemeForRange(admin.vatSchemes, from, to, admin.vatFiling, admin.startDate),
      cadence: {
        chosen: admin.icpPeriod ?? 'quarter',
        effective: 'month',
        goodsMonthlyRequired: true,
        quartersUntilQuarterly: 4,
        quarterlyHistory: [
          ...prev4.map((pq) => ({ quarter: pq, total: 2_800_000, exceeded: false })),
          { quarter: q, total: 5_450_000, exceeded: true },
        ],
        crossingQuarter: {
          quarter: q,
          crossedInMonth: 2,
          goodsTotal: 5_450_000,
          filings: [
            {
              kind: 'two_months',
              months: [`${q.slice(0, 4)}-01`, `${q.slice(0, 4)}-02`],
              due: `${q.slice(0, 4)}-03-31`,
            },
            { kind: 'month', months: [`${q.slice(0, 4)}-03`], due: `${q.slice(0, 4)}-04-30` },
          ],
        },
        yearlyPermit: {
          hasPermit: admin.icpYearlyPermit ?? false,
          vatYearly: admin.vatPeriod === 'year',
          turnoverOk: false,
          euSuppliesOk: false,
          totalTurnover: 24_000_000,
          euSuppliesTotal: 5_450_000,
          eligible: false,
        },
        due: dueInfo.due,
        dueSource: dueInfo.dueSource,
      },
      goods: [
        {
          vatId: 'DE123456789',
          countryCode: 'DE',
          vatNumber: '123456789',
          counterpartyId: 'fcp_fxde1',
          counterpartyName: 'Beispiel Werk GmbH',
          kind: 'goods',
          amount: 3_650_000,
          amountWhole: 36_500,
          lineCount: 3,
        },
        {
          vatId: 'XI987654321',
          countryCode: 'XI',
          vatNumber: '987654321',
          counterpartyId: 'fcp_fxxi1',
          counterpartyName: 'Belfast Parts Ltd',
          kind: 'goods',
          amount: 1_800_000,
          amountWhole: 18_000,
          lineCount: 1,
        },
      ],
      services: [
        {
          vatId: 'BE0456789012',
          countryCode: 'BE',
          vatNumber: '0456789012',
          counterpartyId: 'fcp_fxbe1',
          counterpartyName: 'Antwerp Logistics NV',
          kind: 'services',
          amount: 420_000,
          amountWhole: 4200,
          lineCount: 2,
        },
      ],
      issues: [],
      box3b: {
        box3bBase: 5_870_000,
        box3bWhole: 58_700,
        icpGoodsBase: 5_450_000,
        icpServicesBase: 420_000,
        icpTotalBase: 5_870_000,
        icpTotalWhole: 58_700,
        unassignedBase: 0,
        differenceCents: 0,
        roundingDifferenceWhole: 0,
        matchesBox3b: true,
      },
      overPortalRowLimit: false,
    };
  }

  return {
    administrationId: admin.id,
    period,
    from,
    to,
    closed: false,
    hasSupplies: true,
    vatFiling: admin.vatFiling ?? 'returns',
    vatScheme: vatSchemeForRange(admin.vatSchemes, from, to, admin.vatFiling, admin.startDate),
    cadence: {
      chosen: admin.icpPeriod ?? 'quarter',
      effective:
        admin.icpPeriod === 'year' && admin.icpYearlyPermit ? 'year' : (admin.icpPeriod ?? 'quarter'),
      goodsMonthlyRequired: false,
      quartersUntilQuarterly: 0,
      quarterlyHistory: [
        ...prev4.map((pq) => ({ quarter: pq, total: 950_000, exceeded: false })),
        { quarter: q, total: 1_250_000, exceeded: false },
      ],
      crossingQuarter: null,
      yearlyPermit: {
        hasPermit: admin.icpYearlyPermit ?? false,
        vatYearly: admin.vatPeriod === 'year',
        turnoverOk: true,
        euSuppliesOk: true,
        totalTurnover: 8_500_000,
        euSuppliesTotal: 1_450_000,
        eligible: admin.vatPeriod === 'year',
      },
      due: dueInfo.due,
      dueSource: dueInfo.dueSource,
    },
    goods: [
      {
        vatId: 'DE123456789',
        countryCode: 'DE',
        vatNumber: '123456789',
        counterpartyId: 'fcp_fxde1',
        counterpartyName: 'Beispiel Werk GmbH',
        kind: 'goods',
        amount: 1_250_000,
        amountWhole: 12_500,
        lineCount: 2,
      },
    ],
    services: [
      {
        vatId: 'BE0456789012',
        countryCode: 'BE',
        vatNumber: '0456789012',
        counterpartyId: 'fcp_fxbe1',
        counterpartyName: 'Antwerp Logistics NV',
        kind: 'services',
        amount: 450_000,
        amountWhole: 4500,
        lineCount: 1,
      },
    ],
    issues: [],
    box3b: {
      box3bBase: 1_700_000,
      box3bWhole: 17_000,
      icpGoodsBase: 1_250_000,
      icpServicesBase: 450_000,
      icpTotalBase: 1_700_000,
      icpTotalWhole: 17_000,
      unassignedBase: 0,
      differenceCents: 0,
      roundingDifferenceWhole: 0,
      matchesBox3b: true,
    },
    overPortalRowLimit: false,
  };
}

export function fixtureThresholdsReport(
  admin: FinanceAdministration,
  year: number,
  quarter: QuarterKey,
  day: string,
): VatThresholdsReport {
  const qRange = periodRange(quarter);
  const prev4 = previousQuartersOf(quarter);
  const isHold = admin.id === HOLD;
  const euKorEnabled = admin.euKor ?? isHold;
  const euKorCountries = admin.euKorCountries?.length ? admin.euKorCountries : isHold ? ['BE', 'DE'] : [];

  return {
    administrationId: admin.id,
    year,
    quarter,
    asOf: day,
    kor: {
      year,
      limit: 2_000_000,
      thisYear: isHold ? 1_720_000 : 2_050_000,
      previousYear: 1_480_000,
      previousYearComplete: true,
      thisYearExceeded: !isHold,
      previousYearExceeded: false,
      status: isHold ? 'near' : 'exceeded',
      exemptExcluded: 0,
      foreignEuExcluded: 450_000,
      outsideEuExcluded: 0,
      noneOnStandardExcluded: 0,
      toReviewCount: 0,
      crossingSale: isHold
        ? null
        : {
            entryId: 'fen_fx99',
            entryNumber: 42,
            entryDate: `${year}-02-18`,
            amount: 120_000,
            taxed: true,
          },
      korActiveOnCrossing: !isHold && admin.vatFiling === 'kor',
      korActiveToday: admin.vatFiling === 'kor',
    },
    euKor: {
      enabled: euKorEnabled,
      countries: euKorCountries,
      effectiveSince: '2025-01-01',
      year,
      limit: 10_000_000,
      thisYear: 3_420_000,
      previousYear: 2_900_000,
      previousYearComplete: true,
      thisYearExceeded: false,
      previousYearExceeded: false,
      status: 'ok',
      crossingSale: null,
      quarterReport: {
        quarter,
        from: qRange.from,
        to: qRange.to,
        due: euKorQuarterDueDate(quarter),
        total: 1_120_000,
        totalWhole: 11_200,
        rows: [
          { country: 'NL', inEuKor: false, amount: 720_000, amountWhole: 7200, lineCount: 4 },
          { country: 'BE', inEuKor: true, amount: 400_000, amountWhole: 4000, lineCount: 2 },
          { country: 'DE', inEuKor: true, amount: 0, amountWhole: 0, lineCount: 0 },
        ],
        unknownCountryAmount: 0,
        unknownCountryLines: 0,
      },
    },
    distanceSales: {
      optedForeign: admin.distanceSalesOptedForeign ?? false,
      year,
      limit: 1_000_000,
      thisYear: isHold ? 840_000 : 320_000,
      previousYear: 410_000,
      previousYearComplete: true,
      thisYearExceeded: false,
      previousYearExceeded: false,
      status: isHold && !admin.distanceSalesOptedForeign ? 'near' : 'ok',
      crossingSale: null,
      byCountry: isHold
        ? [
            { country: 'BE', amount: 340_000, lineCount: 3 },
            { country: 'DE', amount: 500_000, lineCount: 4 },
          ]
        : [{ country: 'DE', amount: 320_000, lineCount: 2 }],
    },
    icpGoods: {
      limit: NL_ICP_GOODS_QUARTERLY_LIMIT_CENTS,
      currentQuarter: quarter,
      currentQuarterTotal: isHold ? 1_250_000 : 5_450_000,
      previousQuarters: prev4.map((pq) => ({ quarter: pq, total: 950_000, exceeded: false })),
      status: isHold ? 'ok' : 'exceeded',
      crossingQuarter: null,
    },
  };
}

export function fixtureOverviewThresholds(
  admin: FinanceAdministration,
  day: string,
): OverviewThresholdNote[] {
  const year = Number(day.slice(0, 4));
  const quarter = vatPeriodOf(day, 'quarter') as QuarterKey;
  if (admin.id === HOLD) {
    return [
      {
        kind: 'distance_sales',
        status: 'near',
        amount: 840_000,
        limit: 1_000_000,
        year,
      },
    ];
  }
  if (admin.id === TRADE) {
    return [
      {
        kind: 'icp_goods',
        status: 'exceeded',
        amount: 5_450_000,
        limit: NL_ICP_GOODS_QUARTERLY_LIMIT_CENTS,
        quarter,
      },
    ];
  }
  return [];
}

export function fixtureIcpCsv(admin: FinanceAdministration, period: string): string {
  const rep = fixtureIcpReport(admin, period);
  return `${[
    'section,country,vat id,vat number,counterparty,amount,whole euros,lines,entry,date,note',
    ...rep.goods.map(
      (r) =>
        `goods,${r.countryCode},${r.vatId},${r.vatNumber},"${r.counterpartyName ?? ''}",${(r.amount / 100).toFixed(2)},${r.amountWhole},${r.lineCount},,,`,
    ),
    ...rep.services.map(
      (r) =>
        `services,${r.countryCode},${r.vatId},${r.vatNumber},"${r.counterpartyName ?? ''}",${(r.amount / 100).toFixed(2)},${r.amountWhole},${r.lineCount},,,`,
    ),
  ].join('\r\n')}\r\n`;
}

export function fixtureEuKorCsv(admin: FinanceAdministration, quarter: QuarterKey, day: string): string {
  const rep = fixtureThresholdsReport(admin, Number(quarter.slice(0, 4)), quarter, day);
  const q = rep.euKor.quarterReport;
  return `${[
    'quarter,from,to,due,country,in eu-kor,amount,whole euros,lines,note',
    ...q.rows.map(
      (r) =>
        `${q.quarter},${q.from},${q.to},${q.due},${r.country},${r.inEuKor ? 'yes' : 'no'},${(r.amount / 100).toFixed(2)},${r.amountWhole},${r.lineCount},`,
    ),
  ].join('\r\n')}\r\n`;
}
