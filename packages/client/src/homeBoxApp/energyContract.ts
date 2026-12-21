/** One dated change at a time. Changing the two switches alone never sends a contract version. */
import { formatLocaleOf } from '@whombat/core/i18n';
import {
  Day,
  ENERGY_CONTRACT_VERSIONS_MAX,
  EnergyContract,
  type EnergyContractOutput,
  EnergyContractSetInput,
  type EnergyContractVersion,
  energyProviderCovers,
} from '@whombat/home-api/v2';
import { homeShiftDay } from './energy';
import { homeEnergyPriceDate, homeEnergyPricesWords } from './energyPrices';
import { type HomeEnergyProviderList, homeEnergyPlanRow, homeEnergyProviderWords } from './energyProviders';
import { fillWords } from './words';

export type {
  EnergyContract,
  EnergyContractOutput,
  EnergyContractSetInput,
  EnergyContractVersion,
} from '@whombat/home-api/v2';

export const HOME_ENERGY_IMPORT_FIELDS = ['importMarkupPerKwh', 'energyTaxPerKwh', 'vatPercent'] as const;
export const HOME_ENERGY_EXPORT_FIELDS = [
  'exportMarketFactor',
  'exportMarkupPerKwh',
  'exportFeePerKwh',
] as const;

export type HomeEnergyContractMode = 'switches' | 'set' | 'end';
export type HomeEnergyContractField =
  | (typeof HOME_ENERGY_IMPORT_FIELDS)[number]
  | (typeof HOME_ENERGY_EXPORT_FIELDS)[number];
export type HomeEnergyContractForm = Record<HomeEnergyContractField, string> & {
  mode: HomeEnergyContractMode;
  enabled: boolean;
  useForControl: boolean;
  effectiveFrom: string;
  supplier: string;
  settlement: EnergyContract['settlement'];
  exportVat: EnergyContract['exportVat'];
};

export function homeEnergyContractOn(settings: EnergyContractOutput, day: string) {
  return settings.versions.findLast((v) => v.effectiveFrom <= day) ?? null;
}

export const HOME_ENERGY_NEXT_PLAN_DAYS = 31;

/** Only offer a search. Even one matching plan may have different terms or require household inputs. */
export function homeEnergyNextPlan(
  settings: EnergyContractOutput,
  list: Pick<HomeEnergyProviderList, 'selection' | 'taxes' | 'plans'>,
  today: string,
  locale?: string | null,
) {
  const saved = list.selection;
  const until = saved?.plan.until;
  if (
    !saved ||
    !until ||
    until < homeShiftDay(today, -1) ||
    until > homeShiftDay(today, HOME_ENERGY_NEXT_PLAN_DAYS)
  )
    return null;
  const date = homeShiftDay(until, 1);
  const slot = homeEnergyContractOn(settings, date);
  const supplier = saved.plan.supplier;
  if (
    slot?.contract !== null ||
    slot.effectiveFrom !== saved.effectiveFrom ||
    settings.versions.length >= ENERGY_CONTRACT_VERSIONS_MAX ||
    !list.taxes.some((tax) => energyProviderCovers(tax, date)) ||
    !list.plans.some((plan) => plan.supplier === supplier && energyProviderCovers(plan, date))
  )
    return null;
  return {
    date,
    supplier,
    effectiveFrom: saved.effectiveFrom,
    label: fillWords(homeEnergyProviderWords(locale).nextPlan, {
      supplier,
      date: homeEnergyPriceDate(date, locale),
    }),
  };
}

export function homeEnergyContractRows(
  settings: EnergyContractOutput,
  today: string,
  locale?: string | null,
  /** Undefined on a manual-only box. With suppliers only a read for the date can disambiguate a null version. */
  providers?: HomeEnergyProviderList | null,
) {
  const w = homeEnergyPricesWords(locale).contract;
  const p = homeEnergyProviderWords(locale);
  const active = homeEnergyContractOn(settings, today);
  const known = providers && homeEnergyContractOn(settings, providers.day);
  return settings.versions.map((v) => {
    const choice = providers?.selection?.effectiveFrom === v.effectiveFrom ? providers.selection : null;
    const provider = providers !== undefined && !v.contract && (known !== v || choice !== null);
    const expired = !!choice && !providers?.appliedTax;
    return {
      ...v,
      provider,
      active: active === v && !expired && (!provider || !!choice),
      from: fillWords(w.from, { date: homeEnergyPriceDate(v.effectiveFrom, locale) }),
      label: v.contract
        ? `${v.contract.supplier} · ${w[v.contract.settlement]}`
        : choice
          ? [homeEnergyPlanRow(choice.plan, locale).title, w[choice.settlement], expired && p.expired]
              .filter(Boolean)
              .join(' · ')
          : provider
            ? p.otherDate
            : w.ended,
    };
  });
}

/** Preserve every decimal of a saved component when editing a different field. */
export function homeEnergyContractForm(
  settings: EnergyContractOutput,
  day: string,
  mode: HomeEnergyContractMode = 'switches',
  locale?: string | null,
): HomeEnergyContractForm {
  const c = homeEnergyContractOn(settings, day)?.contract;
  const decimal = new Intl.NumberFormat(formatLocaleOf(locale), {
    useGrouping: false,
    maximumSignificantDigits: 17,
  });
  const price = (value?: number) => (value === undefined ? '' : decimal.format(value));
  return {
    mode,
    enabled: settings.enabled,
    useForControl: settings.useForControl,
    effectiveFrom: day,
    supplier: c?.supplier ?? '',
    settlement: c?.settlement ?? 'quarter',
    importMarkupPerKwh: price(c?.importMarkupPerKwh),
    energyTaxPerKwh: price(c?.energyTaxPerKwh),
    vatPercent: price(c?.vatPercent),
    exportMarketFactor: price(c?.exportMarketFactor ?? 1),
    exportMarkupPerKwh: price(c?.exportMarkupPerKwh ?? 0),
    exportFeePerKwh: price(c?.exportFeePerKwh ?? 0),
    exportVat: c?.exportVat ?? 'none',
  };
}

export type HomeEnergyContractCheck =
  | { ok: true; input: EnergyContractSetInput }
  | { ok: false; field: keyof HomeEnergyContractForm; problem: string };

/** A dot or comma is a decimal separator. Never drop stray commas, spaces or text inside a number. */
export function homeEnergyContractNumber(input: string) {
  const text = input.trim().replace('−', '-').replace(',', '.');
  return /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(text) ? Number(text) : Number.NaN;
}

export function homeEnergyContractFromForm(
  form: HomeEnergyContractForm,
  versions: readonly EnergyContractVersion[],
  locale?: string | null,
): HomeEnergyContractCheck {
  const w = homeEnergyPricesWords(locale).contract;
  const switches = { enabled: form.enabled, useForControl: form.useForControl };
  if (!switches.enabled && switches.useForControl)
    return { ok: false, field: 'useForControl', problem: w.badControl };
  if (form.mode === 'switches') return { ok: true, input: switches };
  const effectiveFrom = form.effectiveFrom.trim();
  if (!Day.safeParse(effectiveFrom).success) return { ok: false, field: 'effectiveFrom', problem: w.badDate };
  if (
    versions.length >= ENERGY_CONTRACT_VERSIONS_MAX &&
    !versions.some((v) => v.effectiveFrom === effectiveFrom)
  ) {
    return { ok: false, field: 'effectiveFrom', problem: w.full };
  }
  if (form.mode === 'end')
    return { ok: true, input: { ...switches, version: { effectiveFrom, contract: null } } };
  const supplier = form.supplier.trim();
  if (!EnergyContract.shape.supplier.safeParse(supplier).success)
    return { ok: false, field: 'supplier', problem: w.badSupplier };
  const numbers: Partial<Record<HomeEnergyContractField, number>> = {};
  for (const field of [...HOME_ENERGY_IMPORT_FIELDS, ...HOME_ENERGY_EXPORT_FIELDS]) {
    const schema = EnergyContract.shape[field];
    const value = homeEnergyContractNumber(form[field]);
    if (!schema.safeParse(value).success) {
      return {
        ok: false,
        field,
        problem: fillWords(w.badNumber, {
          min: String(schema.minValue).replace('-', '−'),
          max: String(schema.maxValue),
        }),
      };
    }
    numbers[field] = value;
  }
  const contract = { supplier, settlement: form.settlement, exportVat: form.exportVat, ...numbers };
  const parsed = EnergyContractSetInput.safeParse({ ...switches, version: { effectiveFrom, contract } });
  if (!parsed.success) return { ok: false, field: 'effectiveFrom', problem: w.badDate };
  return { ok: true, input: parsed.data };
}
