/** A draft pins the plan, published VAT basis and tax period the person actually saw. */
import { formatLocaleOf } from '@whombat/core/i18n';
import {
  EnergyContract,
  type EnergyProviderOverrides,
  EnergyProviderSelection,
  EnergyZonneplanInputs,
  energyProviderCovers,
  KilowattHours,
} from '@whombat/home-api/v2';
import { homeShiftDay } from './energy';
import {
  HOME_ENERGY_EXPORT_FIELDS,
  type HomeEnergyContractField,
  homeEnergyContractNumber,
} from './energyContract';
import { homeEnergyPriceDate, homeEnergyPricesWords } from './energyPrices';
import {
  type HomeEnergyProviderList,
  homeEnergyProviderAmounts,
  homeEnergyProviderEnd,
  homeEnergyProviderWords,
  homeEnergySavedPlan,
} from './energyProviders';
import { fillWords } from './words';

type Answer = 'yes' | 'no' | '';
type Form = Record<HomeEnergyContractField, string> & {
  settlement: EnergyContract['settlement'] | '';
  customImport: boolean;
  checkedOffer: boolean;
  autoTax: boolean;
  exportMode: 'enter' | 'zero' | '';
  exportVat: EnergyContract['exportVat'] | '';
  solar: Answer;
  battery: Answer;
  exportedKwhBeforeStart: string;
  maxExportKw: string;
};

export type HomeEnergyProviderDraft = Pick<
  EnergyProviderSelection,
  'effectiveFrom' | 'plan' | 'tax' | 'revision'
> & {
  form: Form;
  today: string;
  taxes: HomeEnergyProviderList['taxes'];
  scheduled: string | null;
};

export function homeEnergyProviderDraft(
  list: HomeEnergyProviderList,
  id: string,
  locale?: string | null,
  today = list.day,
  scheduled: string | null = null,
): HomeEnergyProviderDraft | null {
  const { day, revision } = list;
  const plan = list.plans.find((p) => p.id === id && energyProviderCovers(p, day));
  const tax = list.taxes.find((t) => energyProviderCovers(t, day));
  if (!plan || !tax || revision === null) return null;
  const previous = homeEnergySavedPlan(list);
  const saved = previous?.plan.id === id ? previous : null;
  const edits = saved?.overrides;
  const formatter = new Intl.NumberFormat(formatLocaleOf(locale), {
    useGrouping: false,
    maximumSignificantDigits: 17,
  });
  const decimal = (n: number | null | undefined) => (n == null ? '' : formatter.format(n));
  const answer = (value?: boolean) => (value === undefined ? '' : value ? 'yes' : 'no');
  return {
    today,
    taxes: list.taxes,
    scheduled,
    effectiveFrom: day,
    revision,
    plan,
    tax,
    form: {
      settlement: saved?.settlement ?? (plan.settlement === 'choose' ? '' : plan.settlement),
      autoTax: saved?.autoTax ?? false,
      checkedOffer: false,
      // Never convert a published VAT-inclusive fee into a rounded before-VAT edit.
      customImport: edits?.importMarkupPerKwh !== undefined,
      importMarkupPerKwh: decimal(
        edits?.importMarkupPerKwh ?? (plan.importVatIncluded ? null : plan.importFee),
      ),
      energyTaxPerKwh: decimal(edits?.energyTaxPerKwh ?? tax.energyTaxPerKwh),
      vatPercent: decimal(edits?.vatPercent ?? tax.vatPercent),
      exportMode: saved && plan.exportRule === 'manual' ? 'enter' : '',
      exportMarketFactor: decimal(edits?.exportMarketFactor ?? plan.exportMarketFactor),
      exportMarkupPerKwh: decimal(edits?.exportMarkupPerKwh ?? plan.exportMarkup),
      exportFeePerKwh: decimal(edits?.exportFeePerKwh ?? plan.exportFee),
      exportVat: edits?.exportVat ?? plan.exportVat ?? '',
      solar: answer(saved?.zonneplan?.solar),
      battery: answer(saved?.zonneplan?.battery),
      maxExportKw: decimal(saved?.zonneplan?.maxExportKw),
      exportedKwhBeforeStart: day.endsWith('-01-01')
        ? '0'
        : decimal(saved?.zonneplan?.exportedKwhBeforeStart),
    },
  };
}

type Check =
  | { ok: true; selection: EnergyProviderSelection }
  | {
      ok: false;
      key: keyof Form;
      problem: string;
      preview?: EnergyProviderSelection;
    };

function needsImport({ form, plan }: HomeEnergyProviderDraft) {
  return plan.importFee === null || !plan.importVatIncluded || form.customImport;
}

function needsOfferCheck({ plan, today }: HomeEnergyProviderDraft) {
  return !!plan.offerDate && plan.offerDate < homeShiftDay(today, -60);
}

function solarOnly(form: Form) {
  return form.solar === 'yes' && form.battery === 'no';
}

export function homeEnergyProviderCheck(draft: HomeEnergyProviderDraft, locale?: string | null): Check {
  const { form, plan, tax, revision, effectiveFrom } = draft;
  const w = homeEnergyProviderWords(locale);
  const c = homeEnergyPricesWords(locale).contract;
  const choose = (key: keyof Form): Check => ({ ok: false, key, problem: w.chooseOption });
  if (!form.settlement) return choose('settlement');
  const overrides: EnergyProviderOverrides = {};
  const numbers: Partial<Record<HomeEnergyContractField, number | null>> = {};
  if (needsImport(draft)) numbers.importMarkupPerKwh = plan.importVatIncluded ? null : plan.importFee;
  if (!form.autoTax) {
    numbers.energyTaxPerKwh = tax.energyTaxPerKwh;
    numbers.vatPercent = tax.vatPercent;
  }
  let zonneplan: EnergyProviderSelection['zonneplan'];
  if (plan.exportRule === 'zonneplan') {
    if (!form.solar) return choose('solar');
    if (!form.battery) return choose('battery');
    const history = form.exportedKwhBeforeStart.trim();
    const before = history ? homeEnergyContractNumber(history) : null;
    if (before !== null && !KilowattHours.safeParse(before).success) {
      return {
        ok: false,
        key: 'exportedKwhBeforeStart',
        problem: fillWords(c.badNumber, { min: '0', max: String(KilowattHours.maxValue) }),
      };
    }
    const limit = solarOnly(form) && form.maxExportKw.trim();
    const maxExportKw = limit ? homeEnergyContractNumber(limit) : undefined;
    if (!EnergyZonneplanInputs.shape.maxExportKw.safeParse(maxExportKw).success) {
      return { ok: false, key: 'maxExportKw', problem: w.badExportLimit };
    }
    zonneplan = {
      solar: form.solar === 'yes',
      battery: form.battery === 'yes',
      exportedKwhBeforeStart: before,
      ...(maxExportKw === undefined ? {} : { maxExportKw }),
    };
  } else if (plan.exportRule === 'manual' && form.exportMode === 'zero') {
    // Only this explicit choice creates zeroes. A blank manual field never does.
    overrides.exportMarketFactor = 0;
    overrides.exportMarkupPerKwh = 0;
    overrides.exportFeePerKwh = 0;
    overrides.exportVat = 'none';
  } else {
    const manual = plan.exportRule === 'manual';
    if (manual && !form.exportMode) return choose('exportMode');
    numbers.exportMarketFactor = manual ? null : plan.exportMarketFactor;
    numbers.exportMarkupPerKwh = manual ? null : plan.exportMarkup;
    numbers.exportFeePerKwh = manual ? null : plan.exportFee;
    if (!form.exportVat) return choose('exportVat');
    if (manual || form.exportVat !== plan.exportVat) overrides.exportVat = form.exportVat;
  }
  for (const key of Object.keys(numbers) as HomeEnergyContractField[]) {
    const value = homeEnergyContractNumber(form[key]);
    const schema = EnergyContract.shape[key];
    const nonnegative = key === 'importMarkupPerKwh' && plan.exportRule === 'zonneplan';
    if (!schema.safeParse(value).success || (nonnegative && value < 0)) {
      return {
        ok: false,
        key,
        problem: fillWords(c.badNumber, {
          min: nonnegative ? '0' : String(schema.minValue).replace('-', '−'),
          max: String(schema.maxValue),
        }),
      };
    }
    if (value !== numbers[key]) overrides[key] = value;
  }
  const parsed = EnergyProviderSelection.safeParse({
    effectiveFrom,
    revision,
    plan,
    tax,
    settlement: form.settlement,
    autoTax: form.autoTax,
    ...(Object.keys(overrides).length ? { overrides } : {}),
    ...(zonneplan ? { zonneplan } : {}),
  });
  if (!parsed.success) return { ok: false, key: 'settlement', problem: w.changed };
  if (needsOfferCheck(draft) && !form.checkedOffer) {
    return { ok: false, key: 'checkedOffer', problem: w.checkOffer, preview: parsed.data };
  }
  return { ok: true, selection: parsed.data };
}

export type HomeEnergyProviderField = {
  key: keyof Form;
  label: string;
  note: string | null;
  error: string | null;
} & (
  | { kind: 'number'; value: string; signed: boolean }
  | { kind: 'switch'; value: boolean }
  | { kind: 'choice'; value: string; options: { value: string; label: string }[] }
);

/** Both apps render exactly these fields. A required answer is never hidden in the optional adjustments. */
export function homeEnergyProviderFields(
  draft: HomeEnergyProviderDraft,
  check: Check,
  advanced: boolean,
  locale?: string | null,
) {
  const { plan, form, effectiveFrom } = draft;
  const w = homeEnergyProviderWords(locale);
  const c = homeEnergyPricesWords(locale).contract;
  const fields: HomeEnergyProviderField[] = [];
  const info = (key: keyof Form, label: string, note: string | null) => ({
    key,
    label,
    note,
    error: !check.ok && check.key === key ? check.problem : null,
  });
  const amount = (
    key: HomeEnergyContractField | 'exportedKwhBeforeStart' | 'maxExportKw',
    note: string | null = null,
  ) => {
    fields.push({
      ...info(
        key,
        key === 'exportedKwhBeforeStart' ? w.history : key === 'maxExportKw' ? w.maxExportKw : c[key],
        note,
      ),
      kind: 'number',
      value: form[key],
      signed:
        (key === 'importMarkupPerKwh' && plan.exportRule !== 'zonneplan') || key === 'exportMarkupPerKwh',
    });
  };
  const yesNo = (key: 'solar' | 'battery') => {
    fields.push({
      ...info(key, w[key], null),
      kind: 'choice',
      value: form[key],
      options: [
        { value: 'yes', label: w.yes },
        { value: 'no', label: w.no },
      ],
    });
  };
  if (plan.settlement === 'choose') {
    fields.push({
      ...info('settlement', c.settlement, null),
      kind: 'choice',
      value: form.settlement,
      options: [
        { value: 'quarter', label: c.quarter },
        { value: 'hour', label: c.hour },
      ],
    });
  }
  if (plan.importFee === null) amount('importMarkupPerKwh', w.importNote);
  if (plan.exportRule === 'zonneplan') {
    yesNo('solar');
    yesNo('battery');
    if (!effectiveFrom.endsWith('-01-01')) amount('exportedKwhBeforeStart', w.historyNote);
    if (solarOnly(form)) {
      amount('maxExportKw', fillWords(w.maxExportNote, { date: homeEnergyPriceDate(effectiveFrom, locale) }));
    }
  } else if (plan.exportRule === 'manual') {
    fields.push({
      ...info('exportMode', w.manualExport, w.manualNote),
      kind: 'choice',
      value: form.exportMode,
      options: [
        { value: 'enter', label: w.enterExport },
        { value: 'zero', label: w.noExport },
      ],
    });
  }
  const exportFields = () => {
    for (const key of HOME_ENERGY_EXPORT_FIELDS)
      amount(key, key === 'exportMarketFactor' ? c.factorNote : null);
    fields.push({
      ...info('exportVat', c.exportVat, w.exportBasis),
      kind: 'choice',
      value: form.exportVat,
      options: [
        { value: 'apply', label: w.yes },
        { value: 'none', label: w.no },
      ],
    });
  };
  if (plan.exportRule === 'manual' && form.exportMode === 'enter') exportFields();
  if (plan.offerDate && needsOfferCheck(draft)) {
    fields.push({
      ...info(
        'checkedOffer',
        w.checkedOffer,
        fillWords(w.oldOffer, {
          date: homeEnergyPriceDate(plan.offerDate, locale),
          amount: homeEnergyProviderAmounts(locale).amount(plan.importFee, plan.importVatIncluded),
        }),
      ),
      kind: 'switch',
      value: form.checkedOffer,
    });
  }
  const end = homeEnergyProviderEnd(draft, form.autoTax, draft.taxes, draft.scheduled, locale);
  const replacingTax =
    form.autoTax &&
    (homeEnergyContractNumber(form.energyTaxPerKwh) !== draft.tax.energyTaxPerKwh ||
      homeEnergyContractNumber(form.vatPercent) !== draft.tax.vatPercent);
  const continues = !plan.until || (draft.tax.until && plan.until > draft.tax.until);
  const note = [end, continues && w.autoNote, replacingTax && w.autoReplaces].filter(Boolean).join(' ');
  fields.push({ ...info('autoTax', w.autoTax, note), kind: 'switch', value: form.autoTax });
  const hasAdvanced = plan.importFee !== null || !form.autoTax || plan.exportRule === 'linear';
  if (advanced) {
    if (plan.importFee !== null) {
      if (plan.importVatIncluded) {
        fields.push({
          ...info('customImport', w.customImport, null),
          kind: 'switch',
          value: form.customImport,
        });
      }
      if (needsImport(draft)) amount('importMarkupPerKwh', w.importNote);
    }
    if (!form.autoTax) {
      amount('energyTaxPerKwh', c.beforeVat);
      amount('vatPercent');
    }
    if (plan.exportRule === 'linear') exportFields();
  }
  const problem = check.ok
    ? null
    : [fields.find((field) => field.key === check.key)?.label ?? w.advanced, check.problem].join(' · ');
  return { fields, hasAdvanced, problem, end, replacingTax };
}
