/**
 * Home API 2.50. The Dutch supplier catalogue and statutory rates are public. Everyone downloads the same
 * signed documents. Only the box and an owner's or admin's sealed session see a choice or household inputs.
 * Reading this page and saving terms grant neither download nor control permission (energy.contract.set).
 * Dates are Amsterdam delivery dates. Both ends are inclusive. Money is in EUR/kWh.
 */
import { z } from 'zod';
import { Day, KilowattHours } from '../common.js';
import { homeJsonBytes } from '../sizes.js';
import { type HomeCallSpec, read } from './call-spec.js';
import { EnergyContract, type EnergyContractSetInput, type EnergyContractVersion } from './energy-prices.js';
import { fitsHomePage } from './targets.js';

export const HOME_ENERGY_PROVIDERS_MINOR = 50;
export const ENERGY_PROVIDER_PLANS_MAX = 256;
export const ENERGY_PROVIDER_PAGE_SIZE = 24;
export const ENERGY_TAX_PERIODS_MAX = 16;

const Title = z
  .string()
  .max(60)
  .regex(/^[^\s\p{Cc}](?:[^\p{Cc}\p{Zl}\p{Zp}]*[^\s\p{Cc}])?$/u);
// Bound encoded links too. All tax periods, a plan page and a saved choice share one answer.
const Source = z
  .string()
  .max(512)
  .regex(/^https:\/\/[^\s/@\\?#\p{Cc}]+(?:[/?#][^\s\\\p{Cc}]*)?$/u)
  .refine((value) => homeJsonBytes(value) <= 514)
  .pipe(z.url({ protocol: /^https$/, hostname: z.regexes.domain }));
const dated = {
  from: Day,
  until: Day.nullable(),
  source: Source,
  checked: Day,
};
type Period = { from: string; until: string | null };
function ordered(period: Period) {
  return period.until === null || period.from <= period.until;
}
export function energyProviderCovers(period: Period, day: Day): boolean {
  return period.from <= day && (period.until === null || day <= period.until);
}

const rate = EnergyContract.shape;

/**
 * One dated offer per id. Keep importFee as published, including VAT only when marked. Linear export components
 * have EnergyContract's meaning, before VAT. A null is unknown, never zero. 'manual' means the box cannot
 * infer a linear export tariff. 'zonneplan' names the local conditional calculation, never a downloaded formula.
 */
export const EnergyProviderPlan = z
  .strictObject({
    id: z
      .string()
      .max(48)
      .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
    supplier: Title,
    plan: Title,
    ...dated,
    settlement: z.enum(['quarter', 'hour', 'choose']),
    importFee: rate.importMarkupPerKwh.nullable(),
    importVatIncluded: z.boolean(),
    // An observed calculator offer can predate our review. Preserve its attribution and observation date.
    feeSource: z.literal('https://github.com/zhinees/energieprijzen-nl').optional(),
    feeLicense: z.literal('https://creativecommons.org/licenses/by/4.0/').optional(),
    offerDate: Day.optional(),
    exportRule: z.enum(['linear', 'zonneplan', 'manual']),
    exportMarketFactor: rate.exportMarketFactor.nullable(),
    exportMarkup: rate.exportMarkupPerKwh.nullable(),
    exportFee: rate.exportFeePerKwh.nullable(),
    exportVat: rate.exportVat.nullable(),
  })
  .refine(ordered, { path: ['until'] })
  .refine(
    (p) =>
      p.feeSource
        ? !!p.feeLicense && !!p.offerDate && p.offerDate <= p.checked && p.importFee !== null
        : !p.feeLicense && !p.offerDate,
    { path: ['offerDate'] },
  )
  .refine(
    (p) =>
      p.exportRule !== 'linear' ||
      (p.exportMarketFactor !== null &&
        p.exportMarkup !== null &&
        p.exportFee !== null &&
        p.exportVat !== null),
    'a linear export tariff needs every component',
  )
  .refine((p) => p.exportRule !== 'zonneplan' || /^Zonneplan(?: Energie)?$/i.test(p.supplier), {
    path: ['exportRule'],
  });
export type EnergyProviderPlan = z.infer<typeof EnergyProviderPlan>;

/** The Dutch household band up to and including throughKwh. Energy tax is before VAT. */
export const EnergyTaxPeriod = z
  .strictObject({
    ...dated,
    energyTaxPerKwh: rate.energyTaxPerKwh,
    vatPercent: rate.vatPercent,
    throughKwh: KilowattHours.positive(),
  })
  .refine(ordered, { path: ['until'] });
export type EnergyTaxPeriod = z.infer<typeof EnergyTaxPeriod>;

const Taxes = z
  .array(EnergyTaxPeriod)
  .max(ENERGY_TAX_PERIODS_MAX)
  .refine(
    (rows) =>
      rows.every((t, i) => {
        const previous = rows[i - 1];
        return !previous || (previous.until !== null && previous.until < t.from);
      }),
    'tax periods must be ordered and disjoint',
  );
const Plans = z
  .array(EnergyProviderPlan)
  .refine((rows) => new Set(rows.map((p) => p.id)).size === rows.length, 'duplicate plan id');

/** Signed content only. Keep the revision and download metadata outside it. Tax years and offers vary separately. */
export const EnergyProviderCatalogue = z.strictObject({
  plans: Plans.min(1).max(ENERGY_PROVIDER_PLANS_MAX),
  taxes: Taxes.min(1),
});
export type EnergyProviderCatalogue = z.infer<typeof EnergyProviderCatalogue>;

/** Individual edits use the same units as manual terms, including a before-VAT import markup. */
export const EnergyProviderOverrides = EnergyContract.omit({ supplier: true, settlement: true }).partial();
export type EnergyProviderOverrides = z.infer<typeof EnergyProviderOverrides>;

/**
 * Solar generation and possible Zonneplan battery exports. exportedKwhBeforeStart is grid export since
 * 1 January up to the start of effectiveFrom. Null means history is missing. Count measured exports from
 * then on and reset each calendar year. Never assume a bonus for unknown history or battery exports.
 */
export const EnergyZonneplanInputs = z.strictObject({
  solar: z.boolean(),
  battery: z.boolean(),
  exportedKwhBeforeStart: KilowattHours.nullable(),
  /** Confirmed hard upper bound in kW on all gross grid export from effectiveFrom, including batteries. */
  maxExportKw: z.number().positive().max(1_000).optional(),
});
export type EnergyZonneplanInputs = z.infer<typeof EnergyZonneplanInputs>;

const Revision = z.int().nonnegative();

/**
 * A snapshot of exactly what the person reviewed, including source, dates, VAT basis and chosen interval.
 * Recheck it against the box's own verified catalogue when saving. Never reselect an offer by name or id after
 * an update. A missing import fee requires an explicit before-VAT override.
 */
export const EnergyProviderSelection = z
  .strictObject({
    effectiveFrom: Day,
    revision: Revision,
    plan: EnergyProviderPlan,
    tax: EnergyTaxPeriod,
    settlement: rate.settlement,
    autoTax: z.boolean(),
    overrides: EnergyProviderOverrides.optional(),
    zonneplan: EnergyZonneplanInputs.optional(),
  })
  .refine(
    (s) => energyProviderCovers(s.plan, s.effectiveFrom) && energyProviderCovers(s.tax, s.effectiveFrom),
    { path: ['effectiveFrom'] },
  )
  .refine((s) => s.plan.settlement === 'choose' || s.plan.settlement === s.settlement, {
    path: ['settlement'],
  })
  .refine((s) => s.plan.importFee !== null || s.overrides?.importMarkupPerKwh !== undefined, {
    path: ['overrides', 'importMarkupPerKwh'],
  })
  .refine(
    (s) =>
      !s.autoTax || (s.overrides?.energyTaxPerKwh === undefined && s.overrides?.vatPercent === undefined),
    { path: ['autoTax'], message: 'tax overrides need a fixed tax period' },
  )
  .refine(
    ({ plan, overrides }) =>
      plan.exportRule !== 'zonneplan' || (overrides?.importMarkupPerKwh ?? plan.importFee ?? 0) >= 0,
    { path: ['overrides', 'importMarkupPerKwh'], message: 'Zonneplan requires a nonnegative fee' },
  )
  .refine((s) => (s.plan.exportRule === 'zonneplan') === (s.zonneplan !== undefined), { path: ['zonneplan'] })
  .refine(
    (s) => !s.zonneplan || !s.effectiveFrom.endsWith('-01-01') || s.zonneplan.exportedKwhBeforeStart === 0,
    { path: ['zonneplan', 'exportedKwhBeforeStart'] },
  )
  .refine(
    ({ plan, overrides }) => {
      const edits = [
        overrides?.exportMarketFactor,
        overrides?.exportMarkupPerKwh,
        overrides?.exportFeePerKwh,
        overrides?.exportVat,
      ];
      if (plan.exportRule === 'manual') return edits.every((edit) => edit !== undefined);
      if (plan.exportRule === 'zonneplan') return edits.every((edit) => edit === undefined);
      return true;
    },
    {
      path: ['overrides'],
      message: 'enter all four manual export terms or keep the conditional rule intact',
    },
  );
export type EnergyProviderSelection = z.infer<typeof EnergyProviderSelection>;

/** Both records are strict, flat, and parsed. Compare every field, including explicit nulls, in any key order. */
function sameRecord<T extends object>(left: T, right: T): boolean {
  return (
    Object.keys(left).length === Object.keys(right).length &&
    (Object.keys(left) as (keyof T)[]).every((key) => left[key] === right[key])
  );
}

/** A stale preview or a forged amount must fail before any change, including when the id still exists. */
export function energyProviderSelectionMatches(
  selection: EnergyProviderSelection,
  catalogue: EnergyProviderCatalogue,
  revision: number,
): boolean {
  return (
    selection.revision === revision &&
    catalogue.plans.some((p) => sameRecord(p, selection.plan)) &&
    catalogue.taxes.some((t) => sameRecord(t, selection.tax))
  );
}

/**
 * Use the pinned tax while it covers the day. A later publication can close an open-ended period.
 * Only explicit consent admits a later verified tax period.
 * Never extend the supplier's validity. Without applicable terms energy.prices still returns published market
 * prices, with settlement and both contract prices null. Never fill gaps for billing or control.
 */
export function energyProviderTaxForDay(
  selection: EnergyProviderSelection,
  day: Day,
  taxes: readonly EnergyTaxPeriod[],
): EnergyTaxPeriod | null {
  const { effectiveFrom, plan, tax, autoTax } = selection;
  if (day < effectiveFrom || !energyProviderCovers(plan, day)) return null;
  if (tax.until !== null && day <= tax.until) return tax;
  // A published successor can start before this plan was selected, after the pinned tax began.
  const boundary = tax.until ?? tax.from;
  const later = taxes.find((t) => t.from > boundary && energyProviderCovers(t, day));
  if (later) return autoTax ? later : null;
  // An expired successor or newly published end date leaves a gap. Do not revive the open-ended rate.
  if (tax.until !== null || taxes.some((t) => t.from >= tax.from && t.until !== null && t.until < day))
    return null;
  return tax;
}

/** Resolve confirmed inputs for a preview or calculation. Keep a VAT-inclusive amount exact until the final sum.
 * Never flatten a conditional bonus to a linear contract. A manual export needs every term entered explicitly. */
export function energyProviderCharges(
  selection: EnergyProviderSelection,
  day: Day,
  taxes: readonly EnergyTaxPeriod[],
) {
  const tax = energyProviderTaxForDay(selection, day, taxes);
  const { plan, overrides, settlement, zonneplan } = selection;
  const importFee = overrides?.importMarkupPerKwh ?? plan.importFee;
  if (!tax || importFee === null) return null;
  const common = {
    settlement,
    importFee,
    importVatIncluded: overrides?.importMarkupPerKwh === undefined && plan.importVatIncluded,
    energyTaxPerKwh: overrides?.energyTaxPerKwh ?? tax.energyTaxPerKwh,
    vatPercent: overrides?.vatPercent ?? tax.vatPercent,
    throughKwh: tax.throughKwh,
  };
  if (plan.exportRule === 'zonneplan') {
    return zonneplan ? { ...common, exportRule: 'zonneplan' as const, zonneplan } : null;
  }
  const exportMarketFactor = overrides?.exportMarketFactor ?? plan.exportMarketFactor;
  const exportMarkupPerKwh = overrides?.exportMarkupPerKwh ?? plan.exportMarkup;
  const exportFeePerKwh = overrides?.exportFeePerKwh ?? plan.exportFee;
  const exportVat = overrides?.exportVat ?? plan.exportVat;
  if (
    exportMarketFactor === null ||
    exportMarkupPerKwh === null ||
    exportFeePerKwh === null ||
    exportVat === null
  )
    return null;
  return {
    ...common,
    exportRule: 'linear' as const,
    exportMarketFactor,
    exportMarkupPerKwh,
    exportFeePerKwh,
    exportVat,
  };
}

const Cursor = z.strictObject({
  revision: Revision,
  offset: z.int().positive().lt(ENERGY_PROVIDER_PLANS_MAX).multipleOf(ENERGY_PROVIDER_PAGE_SIZE),
});

/** Omit day for today. Keep the same day and pass next as after, restarting if the catalogue changed. */
export const EnergyProvidersInput = z.strictObject({ day: Day.optional(), after: Cursor.optional() });
export type EnergyProvidersInput = z.infer<typeof EnergyProvidersInput>;

/**
 * Repeat all tax periods and the selection in force on day on every page, even if its plan is no longer listed.
 * Keep an expired selection visible with appliedTax null. Manual contracts stay in energy.contract.
 * status describes refresh permission and availability. While disabled or offline a local copy remains usable.
 * Revision zero denotes the bundled catalogue. A downloaded revision is positive. Null means no supplier offers. Independently current taxes can still apply.
 */
export const EnergyProvidersOutput = z
  .strictObject({
    day: Day,
    status: z.enum(['disabled', 'ready', 'offline']),
    revision: Revision.nullable(),
    fetchedAt: z.iso.datetime().max(24).nullable(),
    plans: Plans.max(ENERGY_PROVIDER_PAGE_SIZE),
    taxes: Taxes,
    next: Cursor.nullable(),
    selection: EnergyProviderSelection.nullable(),
    appliedTax: EnergyTaxPeriod.nullable(),
  })
  .refine((p) => {
    if (p.revision === null)
      return p.status !== 'ready' && !p.plans.length && !p.next && p.fetchedAt === null;
    const downloaded = p.revision > 0;
    return (
      downloaded === (p.fetchedAt !== null) &&
      p.plans.length > 0 &&
      p.taxes.length > 0 &&
      (!p.next || (p.next.revision === p.revision && p.plans.length === ENERGY_PROVIDER_PAGE_SIZE))
    );
  }, 'catalogue contents and cursor must match the revision')
  .refine(
    ({ selection, day, taxes, appliedTax }) => {
      if (!selection) return appliedTax === null;
      if (selection.effectiveFrom > day) return false;
      const tax = energyProviderTaxForDay(selection, day, taxes);
      return tax === null ? appliedTax === null : appliedTax !== null && sameRecord(tax, appliedTax);
    },
    { path: ['appliedTax'] },
  )
  .refine(fitsHomePage);
export type EnergyProvidersOutput = z.infer<typeof EnergyProvidersOutput>;

/** Check a parsed answer against the request before appending its plans. Never follow a repeated cursor. */
export function energyProvidersAnswer(input: EnergyProvidersInput, output: EnergyProvidersOutput): boolean {
  if (input.day !== undefined && output.day !== input.day) return false;
  if (input.after && input.after.revision !== output.revision) return false;
  const end = (input.after?.offset ?? 0) + output.plans.length;
  return end <= ENERGY_PROVIDER_PLANS_MAX && (!output.next || output.next.offset === end);
}

/** Slice one verified snapshot. Return null for an expired cursor or an offset past the last plan. */
export function energyProviderPage(
  catalogue: EnergyProviderCatalogue,
  revision: number,
  after?: EnergyProvidersInput['after'],
): Pick<EnergyProvidersOutput, 'plans' | 'taxes' | 'next'> | null {
  const start = after?.offset ?? 0;
  if ((after && after.revision !== revision) || start >= catalogue.plans.length) return null;
  const offset = start + ENERGY_PROVIDER_PAGE_SIZE;
  const plans = catalogue.plans.slice(start, offset);
  const next = offset < catalogue.plans.length ? { revision, offset } : null;
  return { plans, taxes: catalogue.taxes, next };
}

/**
 * Insert or replace only the confirmed date in the same 64-entry history as manual terms. Record a null
 * manual contract at that date so an older reader cannot apply earlier terms. Switch-only writes must leave
 * selections intact. A 2.48 or 2.49 version write that would replace a provider selection must fail with invalid_input.
 * A 2.50 app may explicitly replace it with a manual contract or end it via energy.contract.set.
 */
export const EnergyProviderSetInput = z.strictObject({
  confirmed: z.literal(true),
  // An insertion must fail if another administrator filled this date after the review opened.
  requireEmptyDate: z.literal(true).optional(),
  selection: EnergyProviderSelection,
});
export type EnergyProviderSetInput = z.infer<typeof EnergyProviderSetInput>;
export const EnergyProviderSetOutput = z
  .strictObject({ selection: EnergyProviderSelection })
  .refine(fitsHomePage);
export type EnergyProviderSetOutput = z.infer<typeof EnergyProviderSetOutput>;

/** Find the selected terms before checking validity. An expired plan must not revive an earlier contract. */
export function energyProviderForDay(
  day: Day,
  versions: readonly EnergyContractVersion[],
  selections: readonly EnergyProviderSelection[],
): EnergyProviderSelection | null {
  let version: EnergyContractVersion | undefined;
  for (const entry of versions) {
    if (entry.effectiveFrom > day) break;
    version = entry;
  }
  if (version?.contract !== null) return null;
  return selections.find((s) => s.effectiveFrom === version.effectiveFrom) ?? null;
}

/** Before a manual write, protect terms an earlier app cannot see, including a change partway into a plan. */
export function energyProviderManualWriteAllowed(
  minor: number,
  { version }: EnergyContractSetInput,
  versions: readonly EnergyContractVersion[],
  selections: readonly EnergyProviderSelection[],
): boolean {
  return (
    !version ||
    minor >= HOME_ENERGY_PROVIDERS_MINOR ||
    !energyProviderForDay(version.effectiveFrom, versions, selections)
  );
}

export const ENERGY_PROVIDER_CALL_SPECS = {
  'energy.providers': {
    ...read(EnergyProvidersInput, EnergyProvidersOutput),
    need: 'admin',
    since: HOME_ENERGY_PROVIDERS_MINOR,
  },
  'energy.provider.set': {
    ...read(EnergyProviderSetInput, EnergyProviderSetOutput),
    need: 'admin',
    changes: 'home_records',
    since: HOME_ENERGY_PROVIDERS_MINOR,
  },
} as const satisfies Record<string, HomeCallSpec>;
