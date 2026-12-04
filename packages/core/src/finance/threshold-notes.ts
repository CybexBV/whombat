/**
 * The Overview's calm threshold notes and the Inbox alert's count, from the thresholds of one business. Only
 * thresholds that are near (≥ 80%) or passed appear, and a KOR note only while KOR still applies. Pure.
 */
import type {
  DistanceSalesSummary,
  EuKorSummary,
  FinanceDate,
  IcpQuarterGoods,
  KorTurnoverSummary,
  OverviewThresholdNote,
  QuarterKey,
  VatPeriod,
} from '../domain/finance.js';
import { NL_ICP_GOODS_QUARTERLY_LIMIT_CENTS } from './icp.js';
import { thresholdStatus } from './vat-thresholds.js';

const crossingOf = (sale: { entryDate: FinanceDate; entryNumber: number; taxed: boolean } | null) =>
  sale
    ? { crossingDay: sale.entryDate, crossingEntryNumber: sale.entryNumber, crossingTaxed: sale.taxed }
    : {};

const passed = (day: FinanceDate | null | undefined) => (day ? { passedOn: day } : {});

/** Builds the notes for one EUR business. */
export function buildOverviewThresholdNotes(input: {
  kor: KorTurnoverSummary;
  euKor: EuKorSummary;
  distanceSales: DistanceSalesSummary;
  passedOn: { kor: FinanceDate | null; euKor: FinanceDate | null; distanceSales: FinanceDate | null };
  icpGoods: {
    currentQuarter: QuarterKey;
    currentQuarterTotal: number;
    monthlyRequired: boolean;
    chosenCadence: VatPeriod;
    /** The 4 quarters before the current one, oldest first. */
    previousQuarters: readonly IcpQuarterGoods[];
    /** When the goods total passed €50,000 in the quarter that set the note off. */
    passedOn: FinanceDate | null;
  };
}): OverviewThresholdNote[] {
  const notes: OverviewThresholdNote[] = [];

  // Once KOR has ended (today and on the crossing day), the KOR counter has nothing left to say.
  const kor = input.kor;
  if ((kor.korActiveToday || kor.korActiveOnCrossing) && kor.status !== 'ok') {
    notes.push({
      kind: 'kor',
      status: kor.status,
      amount: kor.thisYear,
      limit: kor.limit,
      year: kor.year,
      ...(kor.previousYearExceeded ? { previousYearExceeded: true } : {}),
      ...(kor.status === 'exceeded' ? passed(input.passedOn.kor) : {}),
      ...crossingOf(kor.crossingSale),
      ...(kor.korActiveOnCrossing ||
      (kor.korActiveToday && (kor.thisYearExceeded || kor.previousYearExceeded))
        ? { needsSchemeEnd: true }
        : {}),
    });
  }

  const eu = input.euKor;
  if (eu.enabled && eu.status !== 'ok') {
    notes.push({
      kind: 'eu_kor',
      status: eu.status,
      amount: eu.thisYear,
      limit: eu.limit,
      year: eu.year,
      ...(eu.previousYearExceeded ? { previousYearExceeded: true } : {}),
      ...(eu.status === 'exceeded' ? passed(input.passedOn.euKor) : {}),
      ...crossingOf(eu.crossingSale),
    });
  }

  const ds = input.distanceSales;
  if (!ds.foreignVat && !ds.optedForeign && ds.status !== 'ok') {
    notes.push({
      kind: 'distance_sales',
      status: ds.status,
      amount: ds.thisYear,
      limit: ds.limit,
      year: ds.year,
      ...(ds.previousYearExceeded ? { previousYearExceeded: true } : {}),
      ...(ds.status === 'exceeded' ? passed(input.passedOn.distanceSales) : {}),
      ...crossingOf(ds.crossingSale),
    });
  }

  const icp = input.icpGoods;
  if (icp.chosenCadence !== 'month') {
    const status = thresholdStatus(
      icp.currentQuarterTotal,
      icp.monthlyRequired,
      NL_ICP_GOODS_QUARTERLY_LIMIT_CENTS,
    );
    if (status !== 'ok') {
      const thisQuarterOver = icp.currentQuarterTotal > NL_ICP_GOODS_QUARTERLY_LIMIT_CENTS;
      const earlier = thisQuarterOver
        ? undefined
        : [...icp.previousQuarters].reverse().find((q) => q.exceeded)?.quarter;
      notes.push({
        kind: 'icp_goods',
        status,
        amount: icp.currentQuarterTotal,
        limit: NL_ICP_GOODS_QUARTERLY_LIMIT_CENTS,
        quarter: icp.currentQuarter,
        ...(earlier ? { exceededQuarter: earlier } : {}),
        ...(status === 'exceeded' ? passed(icp.passedOn) : {}),
      });
    }
  }

  return notes;
}

/**
 * How many thresholds are passed and still unaddressed in the business's settings (for Finance's Inbox alert: a
 * count only, never amounts).
 */
export function unaddressedExceededThresholdCount(notes: readonly OverviewThresholdNote[]): number {
  let count = 0;
  for (const n of notes) {
    if (n.status !== 'exceeded') continue;
    if (n.kind === 'kor' && !n.needsSchemeEnd) continue;
    count += 1;
  }
  return count;
}

/** When the earliest unaddressed passed threshold was passed (the Inbox item's time), or null. */
export function unaddressedThresholdSince(notes: readonly OverviewThresholdNote[]): FinanceDate | null {
  let out: FinanceDate | null = null;
  for (const n of notes) {
    if (n.status !== 'exceeded' || (n.kind === 'kor' && !n.needsSchemeEnd) || !n.passedOn) continue;
    if (out === null || n.passedOn < out) out = n.passedOn;
  }
  return out;
}
