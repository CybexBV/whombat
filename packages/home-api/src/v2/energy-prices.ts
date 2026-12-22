/**
 * Home API 2.48. The Home box can fetch Dutch day-ahead electricity prices directly, without a Link subscription.
 * Both internet access for this feed and use for price-based control start off. Reading a page never enables either.
 * These calls leave the fixed tariff (including gas) and the existing energy and history shapes unchanged.
 */
import { z } from 'zod';
import { Day, Name, Percent } from '../common.js';
import { type HomeCallSpec, read } from './call-spec.js';
import { fitsHomePage } from './targets.js';

export const HOME_ENERGY_PRICES_MINOR = 48;
/**
 * The Home box's own device for the contract's price now, and its two values as a rule's condition reads them: `below`,
 * `equal` or `above` the limit the owner set for that rule (`events.setup`, 2.60). A condition only, never a start.
 */
export const ENERGY_PRICE_DEVICE = 'energy-input--nl-contract';
export const ENERGY_PRICE_RULE_VALUES = {
  import: `${ENERGY_PRICE_DEVICE}.import`,
  export: `${ENERGY_PRICE_DEVICE}.export`,
} as const;
export const ENERGY_PRICE_ZONE = 'NL';
export const ENERGY_PRICE_TIME_ZONE = 'Europe/Amsterdam';
export const ENERGY_PRICE_SOURCE = {
  attribution: 'SMARD via Energy-Charts',
  url: 'https://api.energy-charts.info/',
  license: 'CC BY 4.0',
  licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
} as const;

/** Contracts take effect at midnight in the bidding zone. All money here is in EUR per kWh. */
const Settlement = z.enum(['quarter', 'hour']);
const Adjustment = z.number().min(-100).max(100);
const Charge = z.number().min(0).max(100);

/**
 * Let m be the quarter's market price, or, for 'hour', the mean of all four prices in that clock hour.
 * The two autumn hours with the same local label settle separately. A missing quarter leaves its hour unpriced.
 * All components are before VAT. With v = 1 + vatPercent / 100, without intermediate rounding:
 *
 *   importPerKwh = (m + importMarkupPerKwh + energyTaxPerKwh) * v
 *   exportPerKwh = (m * exportMarketFactor + exportMarkupPerKwh - exportFeePerKwh)
 *                  * (exportVat === 'apply' ? v : 1)
 *
 * Export is a credit when positive and a cost when negative. Factor 1 follows the market and 0 pays a fixed
 * amount. Energy tax applies only to import. For the electricity part of energy.period.bars[].cost and
 * energy.period.totals.cost, sum import kWh times import price less export kWh times export price over the
 * measured quarters. Never count missing measurements or rates as zero. Gas keeps its fixed rate.
 */
export const EnergyContract = z.strictObject({
  supplier: Name,
  settlement: Settlement,
  importMarkupPerKwh: Adjustment,
  energyTaxPerKwh: Charge,
  vatPercent: Percent,
  exportMarketFactor: z.number().min(0).max(10),
  exportMarkupPerKwh: Adjustment,
  exportFeePerKwh: Charge,
  exportVat: z.enum(['none', 'apply']),
});
export type EnergyContract = z.infer<typeof EnergyContract>;

/** The last entry on or before the local day wins. A null contract ends dynamic settlement from that day. */
export const EnergyContractVersion = z.strictObject({
  effectiveFrom: Day,
  contract: EnergyContract.nullable(),
});
export type EnergyContractVersion = z.infer<typeof EnergyContractVersion>;

export const ENERGY_CONTRACT_VERSIONS_MAX = 64;
const switches = {
  /** Fetch and display NL prices. Works with no contract, in which case only market prices are available. */
  enabled: z.boolean(),
  /** Separate consent to use applicable contract prices for control. No consent is implied by displaying them. */
  useForControl: z.boolean(),
};
const controlAllowed = (s: { enabled: boolean; useForControl: boolean }) => s.enabled || !s.useForControl;

/**
 * Change the switches immediately. Optionally insert or replace one date, preserving all other versions.
 * Omit version to leave the full history alone, including when switching both off. Never discard an earlier
 * entry to make room. At capacity refuse a new date with invalid_input at version.effectiveFrom.
 */
export const EnergyContractSetInput = z
  .strictObject({ ...switches, version: EnergyContractVersion.optional() })
  .refine(controlAllowed, { path: ['useForControl'] });
export type EnergyContractSetInput = z.infer<typeof EnergyContractSetInput>;

/** Both admin calls answer the saved switches and versions, earliest first. A new box has no versions. */
export const EnergyContractOutput = z
  .strictObject({
    ...switches,
    versions: z.array(EnergyContractVersion).max(ENERGY_CONTRACT_VERSIONS_MAX),
  })
  .refine(controlAllowed)
  .refine(({ versions }) =>
    versions.every((v, i) => v.effectiveFrom > (versions[i - 1]?.effectiveFrom ?? '')),
  )
  .refine(fitsHomePage);
export type EnergyContractOutput = z.infer<typeof EnergyContractOutput>;

/** Omit day for today and tomorrow. Supply an ISO date for that local day alone, including in the past. */
export const EnergyPricesInput = z.strictObject({ day: Day.optional() });
export type EnergyPricesInput = z.infer<typeof EnergyPricesInput>;

const Utc = z.iso.datetime().max(24);
const QUARTER = 15 * 60_000;
const HOUR = 4 * QUARTER;
const Boundary = Utc.refine((time) => Date.parse(time) % QUARTER === 0);

/**
 * One published quarter [start, end) in UTC. Market is the raw day-ahead price converted from EUR/MWh by
 * dividing by 1000, even under hourly settlement. All three prices can be negative. A day and its
 * summaries check the contract prices in context, since only the day can mark export as conditional.
 */
const PublishedQuarter = z
  .strictObject({
    start: Boundary,
    end: Boundary,
    marketPerKwh: z.number(),
    importPerKwh: z.number().nullable(),
    exportPerKwh: z.number().nullable(),
  })
  .refine((p) => Date.parse(p.end) - Date.parse(p.start) === QUARTER)
  .refine((p) => p.importPerKwh !== null || p.exportPerKwh === null);

function pairedRates(p: z.infer<typeof PublishedQuarter>) {
  return (p.importPerKwh === null) === (p.exportPerKwh === null);
}

/** A standalone quarter keeps 2.48's rule that both contract prices are known or both are missing. */
export const EnergyPriceInterval = PublishedQuarter.refine(pairedRates);
export type EnergyPriceInterval = z.infer<typeof EnergyPriceInterval>;

// At 00:00 UTC Amsterdam is already on that date and still on the offset it had at local midnight.
// Check each midnight separately. The clock moves between them on a 23- or 25-hour delivery day.
let localHour: Intl.DateTimeFormat | undefined;
function midnight(day: Day, offsetDays = 0): number {
  const utc = Date.parse(day) + offsetDays * 24 * HOUR;
  if (!Number.isFinite(utc)) return Number.NaN;
  localHour ??= new Intl.DateTimeFormat('en', {
    timeZone: ENERGY_PRICE_TIME_ZONE,
    hour: 'numeric',
    hourCycle: 'h23',
  });
  return utc - Number(localHour.format(utc)) * HOUR;
}

/** Amsterdam delivery day boundaries in UTC milliseconds, including either clock change. */
export function energyPriceDayBounds(day: Day) {
  const start = midnight(day);
  const end = midnight(day, 1);
  const expected = (end - start) / QUARTER;
  if (expected !== 92 && expected !== 96 && expected !== 100) throw new RangeError('Invalid delivery day');
  return { start, end, expected } as const;
}

function settled(
  intervals: EnergyPriceInterval[],
  settlement: z.infer<typeof Settlement> | null,
  conditionalExport = false,
) {
  if (conditionalExport && settlement === null) return false;
  if (!conditionalExport && !intervals.every(pairedRates)) return false;
  if (settlement !== 'hour') {
    return intervals.every((p) => (p.importPerKwh === null) === (settlement === null));
  }
  const hours = new Map<number, EnergyPriceInterval[]>();
  for (const p of intervals) {
    const hour = Math.floor(Date.parse(p.start) / HOUR);
    const rows = hours.get(hour) ?? [];
    rows.push(p);
    hours.set(hour, rows);
  }
  for (const rows of hours.values()) {
    const [first] = rows;
    if (!first || (first.importPerKwh !== null) !== (rows.length === 4)) return false;
    for (const p of rows) {
      if (p.importPerKwh !== first.importPerKwh) return false;
      if (!conditionalExport && p.exportPerKwh !== first.exportPerKwh) return false;
    }
  }
  return true;
}

/**
 * Sorted published quarters only. Coverage is intervals.length out of expected. Gaps stay empty.
 * 'disabled' means the feed is off. 'missing' means no usable data. Only a successful check that found no
 * publication yet for tomorrow can report 'unpublished'. fetchedAt is the UTC time of the successful fetch
 * represented here, including an unpublished result. A failed refresh never advances it.
 * settlement is null without a contract on this day. Supplier details stay in the admin calls.
 */
export const EnergyPriceDay = z
  .strictObject({
    day: Day,
    status: z.enum(['disabled', 'missing', 'unpublished', 'partial', 'complete']),
    expected: z.literal([92, 96, 100]),
    fetchedAt: Utc.nullable(),
    settlement: Settlement.nullable(),
    /**
     * A supplier's export rate can vary by quarter or be unknown even when the import rate is known.
     * An incomplete settlement hour still has neither rate. Keep the conditions and meter history private.
     */
    conditionalExport: z.literal(true).optional(),
    intervals: z.array(PublishedQuarter).max(100),
  })
  .refine(({ day, expected, intervals }) => {
    const start = midnight(day);
    const end = midnight(day, 1);
    if (end - start !== expected * QUARTER) return false;
    let previousEnd = start;
    for (const p of intervals) {
      if (Date.parse(p.start) < previousEnd || Date.parse(p.end) > end) return false;
      previousEnd = Date.parse(p.end);
    }
    return true;
  }, 'quarters must be in order and belong to this Amsterdam day')
  .refine(({ status, intervals, expected, fetchedAt }) => {
    if (status === 'disabled' || status === 'missing') return !intervals.length && fetchedAt === null;
    if (fetchedAt === null) return false;
    if (status === 'unpublished') return !intervals.length;
    return status === 'complete'
      ? intervals.length === expected
      : intervals.length > 0 && intervals.length < expected;
  }, 'coverage must match the published quarters')
  .refine(
    ({ intervals, settlement, conditionalExport }) => settled(intervals, settlement, conditionalExport),
    'prices must match settlement coverage',
  );
export type EnergyPriceDay = z.infer<typeof EnergyPriceDay>;

export const EnergyPriceWindow = z
  .strictObject({
    hours: z.literal([1, 2, 4]),
    start: Boundary,
    end: Boundary,
    averageImportPerKwh: z.number(),
  })
  .refine((w) => Date.parse(w.end) - Date.parse(w.start) === w.hours * HOUR);
export type EnergyPriceWindow = z.infer<typeof EnergyPriceWindow>;

// Floating-point sums in different orders can represent the same price a few bits apart.
const TIE = 1e-12;

/**
 * Summaries for the returned days only. current contains asOf. next is the immediately following UTC quarter,
 * even if current is absent. Either is null in a gap. For each duration take the lowest mean import price for
 * a continuous run starting at or after asOf, earliest on ties within 1e-12. Runs can cross midnight or a clock change.
 * Omit a duration when no such run exists. Never substitute market prices or the fixed tariff.
 */
export function energyPriceHighlights(asOf: string, days: readonly EnergyPriceDay[]) {
  const now = Date.parse(asOf);
  const start = Math.floor(now / QUARTER) * QUARTER;
  const prices = days.flatMap((day) => day.intervals);
  const current = prices.find((p) => Date.parse(p.start) === start) ?? null;
  const next = prices.find((p) => Date.parse(p.start) === start + QUARTER) ?? null;
  const future = prices.filter(
    (p): p is EnergyPriceInterval & { importPerKwh: number } =>
      p.importPerKwh !== null && Date.parse(p.start) >= now,
  );
  const cheapest: EnergyPriceWindow[] = [];
  for (const hours of [1, 2, 4] as const) {
    const count = hours * 4;
    let best: EnergyPriceWindow | undefined;
    for (let i = 0; i + count <= future.length; i++) {
      const first = future[i];
      const last = future[i + count - 1];
      if (!first || !last) continue;
      // The quarters are ordered and disjoint, so any gap makes the elapsed time too long.
      if (Date.parse(last.end) - Date.parse(first.start) !== hours * HOUR) continue;
      const average = future.slice(i, i + count).reduce((sum, p) => sum + p.importPerKwh, 0) / count;
      if (!best || average < best.averageImportPerKwh - TIE) {
        best = { hours, start: first.start, end: last.end, averageImportPerKwh: average };
      }
    }
    if (best) cheapest.push(best);
  }
  return { current, next, cheapest };
}

function sameQuarter(a: EnergyPriceInterval | null, b: EnergyPriceInterval | null) {
  return (
    a?.start === b?.start &&
    a?.end === b?.end &&
    a?.marketPerKwh === b?.marketPerKwh &&
    a?.importPerKwh === b?.importPerKwh &&
    a?.exportPerKwh === b?.exportPerKwh
  );
}

/** Show the source and licence with the price chart. Label the unit conversion and contract rates as derived. */
export const EnergyPricesOutput = z
  .strictObject({
    zone: z.literal(ENERGY_PRICE_ZONE),
    timeZone: z.literal(ENERGY_PRICE_TIME_ZONE),
    unit: z.literal('EUR/kWh'),
    source: z.strictObject({
      attribution: z.literal(ENERGY_PRICE_SOURCE.attribution),
      url: z.literal(ENERGY_PRICE_SOURCE.url),
      license: z.literal(ENERGY_PRICE_SOURCE.license),
      licenseUrl: z.literal(ENERGY_PRICE_SOURCE.licenseUrl),
    }),
    /** The box's UTC clock when it made this answer, also the reference for today and tomorrow. */
    asOf: Utc,
    days: z.array(EnergyPriceDay).min(1).max(2),
    // Both must exactly match a validated quarter on their own day, including any unknown export rate.
    current: PublishedQuarter.nullable(),
    next: PublishedQuarter.nullable(),
    cheapest: z.array(EnergyPriceWindow).max(3),
  })
  .refine(({ days, asOf }) => {
    const now = Date.parse(asOf);
    const [today, tomorrow] = days;
    if (today && tomorrow) {
      if (now < midnight(today.day) || now >= midnight(today.day, 1)) return false;
      if (midnight(today.day, 1) !== midnight(tomorrow.day)) return false;
      if ((today.status === 'disabled') !== (tomorrow.status === 'disabled')) return false;
    }
    return days.every(({ day, status, fetchedAt }) => {
      if (fetchedAt !== null && Date.parse(fetchedAt) > now) return false;
      return status !== 'unpublished' || (midnight(day, -1) <= now && now < midnight(day));
    });
  }, 'only tomorrow can be unpublished and a pair must be today and tomorrow')
  .refine(({ asOf, days, current, next, cheapest }) => {
    const expected = energyPriceHighlights(asOf, days);
    return (
      sameQuarter(current, expected.current) &&
      sameQuarter(next, expected.next) &&
      cheapest.length === expected.cheapest.length &&
      cheapest.every((w, i) => {
        const best = expected.cheapest[i];
        return (
          best &&
          w.hours === best.hours &&
          w.start === best.start &&
          w.end === best.end &&
          Math.abs(w.averageImportPerKwh - best.averageImportPerKwh) <= TIE
        );
      })
    );
  }, 'summaries must match the published quarters')
  .refine(fitsHomePage);
export type EnergyPricesOutput = z.infer<typeof EnergyPricesOutput>;

/** Check the parsed answer against the request. A two-day output already checks both dates against asOf. */
export function energyPricesAnswer(input: EnergyPricesInput, output: EnergyPricesOutput): boolean {
  return input.day === undefined
    ? output.days.length === 2
    : output.days.length === 1 && output.days[0]?.day === input.day;
}

/** All three calls use the person's own Home session, including on the local network without Link. */
export const ENERGY_PRICE_CALL_SPECS = {
  'energy.prices': {
    ...read(EnergyPricesInput, EnergyPricesOutput),
    since: HOME_ENERGY_PRICES_MINOR,
  },
  'energy.contract': {
    ...read(z.strictObject({}), EnergyContractOutput),
    need: 'admin',
    since: HOME_ENERGY_PRICES_MINOR,
  },
  'energy.contract.set': {
    ...read(EnergyContractSetInput, EnergyContractOutput),
    need: 'admin',
    changes: 'home_records',
    since: HOME_ENERGY_PRICES_MINOR,
  },
} as const satisfies Record<string, HomeCallSpec>;
