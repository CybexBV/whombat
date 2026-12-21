import { formatLocaleOf } from '@whombat/core/i18n';
import {
  type EnergyProviderSelection,
  type EnergyTaxPeriod,
  energyProviderCharges,
} from '@whombat/home-api/v2';
import { homeEnergyPriceDate, homeEnergyPricesWords } from './energyPrices';
import {
  type HomeEnergyProviderDraft,
  homeEnergyProviderCheck,
  homeEnergyProviderFields,
} from './energyProviderForm';
import {
  homeEnergyPlanRow,
  homeEnergyProviderAmounts,
  homeEnergyProviderPeriod,
  homeEnergyProviderWords,
} from './energyProviders';
import { fillWords } from './words';

interface Line {
  label: string;
  value: string;
}

// Sum the quoted decimals before converting to a display number. A binary remainder after
// 0.1 − 0.3 + 0.2 would look like a real tiny charge. A genuinely tiny fee must still show.
function exampleRate(net: number[][], vatPercent: number, grossFee = 0) {
  const vat = net.map((part) => [...part, vatPercent, 0.01]);
  const terms = [...net, ...vat, [grossFee]].map((part) => {
    let units = 1n;
    let places = 0;
    for (const factor of part) {
      const [digits = '', power = '0'] = String(factor).split('e');
      const [whole = '', decimals = ''] = digits.split('.');
      units *= BigInt(whole + decimals);
      places += decimals.length - Number(power);
    }
    return { units, places };
  });
  const scale = Math.max(...terms.map((part) => part.places));
  const total = terms.reduce((sum, part) => sum + part.units * 10n ** BigInt(scale - part.places), 0n);
  return Number(`${total}e${-scale}`);
}

/** A hypothetical market interval. Never use these numbers for cost history or control. */
export function homeEnergyProviderExample(selection: EnergyProviderSelection, locale?: string | null) {
  const { effectiveFrom, tax } = selection;
  const charges = energyProviderCharges(selection, effectiveFrom, [tax]);
  if (!charges) return null;
  const w = homeEnergyProviderWords(locale);
  const decimal = new Intl.NumberFormat(formatLocaleOf(locale), {
    minimumFractionDigits: 4,
    maximumFractionDigits: 6,
    useGrouping: false,
  });
  const price = (amount: number) => {
    const absolute = Math.abs(amount);
    const digits =
      absolute > 0 && absolute < 0.000001
        ? new Intl.NumberFormat(formatLocaleOf(locale), { maximumSignificantDigits: 3 }).format(absolute)
        : decimal.format(absolute);
    return `${amount < 0 ? '−' : ''}€${digits}`;
  };
  const market = 0.1;
  const { importFee, importVatIncluded, energyTaxPerKwh, vatPercent } = charges;
  const buy = exampleRate(
    [[market], [energyTaxPerKwh], [importVatIncluded ? 0 : importFee]],
    vatPercent,
    importVatIncluded ? importFee : 0,
  );
  const rows: Line[] = [
    { label: w.market, value: price(market) },
    { label: w.buy, value: price(buy) },
  ];
  if (charges.exportRule === 'linear') {
    const sell = exampleRate(
      [[market, charges.exportMarketFactor], [charges.exportMarkupPerKwh], [-charges.exportFeePerKwh]],
      charges.exportVat === 'apply' ? vatPercent : 0,
    );
    rows.push({
      label: `${w.sell} · ${charges.exportVat === 'apply' ? w.included : w.noVat}`,
      value: price(sell),
    });
  } else {
    // At night the markup is returned separately until 2027. The temporary per-quarter minimum
    // uses the supply price before tax. Only illustrate a full daylight kWh if it fits under the cap.
    const supply = market + (importVatIncluded ? importFee / (1 + vatPercent / 100) : importFee);
    const ordinary =
      effectiveFrom < '2027-01-01'
        ? supply
        : effectiveFrom < '2030-01-01'
          ? Math.max(market, supply / 2)
          : market;
    const { solar, battery, exportedKwhBeforeStart } = charges.zonneplan;
    const allDay = !solar || (exportedKwhBeforeStart !== null && exportedKwhBeforeStart >= 7500);
    rows.push({ label: `${allDay ? w.sellBase : w.sellNight} · ${w.noVat}`, value: price(ordinary) });
    if (solar && !battery && exportedKwhBeforeStart !== null && exportedKwhBeforeStart + 1 <= 7500) {
      rows.push({ label: `${w.sellSun} · ${w.noVat}`, value: price(supply * 1.1) });
    }
  }
  return {
    title: w.example,
    rows,
    note: fillWords(w.estimate, { date: homeEnergyPriceDate(effectiveFrom, locale) }),
  };
}

function rateDetails(
  terms: Pick<EnergyProviderSelection, 'plan' | 'tax' | 'autoTax' | 'overrides' | 'zonneplan'>,
  locale?: string | null,
  exportMode?: HomeEnergyProviderDraft['form']['exportMode'],
  nextTax?: EnergyTaxPeriod,
) {
  const { plan, tax, autoTax, overrides: edits, zonneplan: z } = terms;
  const w = homeEnergyProviderWords(locale);
  const c = homeEnergyPricesWords(locale).contract;
  const { decimal, amount } = homeEnergyProviderAmounts(locale);
  const details: Line[] = [];
  function rate(key: keyof NonNullable<EnergyProviderSelection['overrides']>, value: string) {
    details.push({ label: edits?.[key] === undefined ? c[key] : `${c[key]} · ${w.override}`, value });
  }
  rate(
    'importMarkupPerKwh',
    amount(
      edits?.importMarkupPerKwh ?? plan.importFee,
      edits?.importMarkupPerKwh === undefined && plan.importVatIncluded,
    ),
  );
  rate('energyTaxPerKwh', amount(edits?.energyTaxPerKwh ?? tax.energyTaxPerKwh));
  rate('vatPercent', `${decimal.format(edits?.vatPercent ?? tax.vatPercent)}%`);
  details.push({ label: w.taxes, value: autoTax ? w.taxFollows : w.taxFixed });
  if (nextTax) {
    details.push({
      label: fillWords(w.nextTax, { period: homeEnergyProviderPeriod(nextTax, locale) }),
      value: fillWords(w.withVat, {
        amount: amount(nextTax.energyTaxPerKwh),
        vat: decimal.format(nextTax.vatPercent),
      }),
    });
  }
  const notes = [fillWords(w.through, { amount: decimal.format(tax.throughKwh) })];
  if (plan.exportRule === 'zonneplan') {
    notes.push(w.zonneplan, w.transition, w.minimum);
    if (z) {
      details.push(
        { label: w.solar, value: z.solar ? w.yes : w.no },
        { label: w.battery, value: z.battery ? w.yes : w.no },
        {
          label: w.history,
          value:
            z.exportedKwhBeforeStart === null ? w.unknownHistory : decimal.format(z.exportedKwhBeforeStart),
        },
      );
      if (z.solar && !z.battery) {
        details.push({
          label: w.maxExportKw,
          value: z.maxExportKw === undefined ? w.unknownHistory : decimal.format(z.maxExportKw),
        });
        notes.push(w.daylight);
      }
    }
  } else if (plan.exportRule === 'manual' && exportMode === 'zero') {
    notes.push(w.noExport);
  } else {
    const factor = edits?.exportMarketFactor ?? plan.exportMarketFactor;
    const exportVat = edits?.exportVat ?? plan.exportVat;
    rate('exportMarketFactor', factor === null ? w.missing : decimal.format(factor));
    rate('exportMarkupPerKwh', amount(edits?.exportMarkupPerKwh ?? plan.exportMarkup));
    rate('exportFeePerKwh', amount(edits?.exportFeePerKwh ?? plan.exportFee));
    rate('exportVat', exportVat === null ? w.missing : exportVat === 'apply' ? w.yes : w.no);
    if (plan.exportRule === 'linear' || exportMode === 'enter') notes.push(c.exportNote);
  }
  return { details, notes };
}

/** When the catalogue really changed, show the saved answers without prefilling a different offer. */
export function homeEnergySavedRates(selection: EnergyProviderSelection, locale?: string | null) {
  return rateDetails(selection, locale)
    .details.map(({ label, value }) => `${label} ${value}`)
    .join(' · ');
}

export function homeEnergyProviderView(
  draft: HomeEnergyProviderDraft,
  advanced: boolean,
  locale?: string | null,
  reviewing = false,
) {
  const { plan, tax, form, effectiveFrom } = draft;
  const w = homeEnergyProviderWords(locale);
  const c = homeEnergyPricesWords(locale).contract;
  const check = homeEnergyProviderCheck(draft, locale);
  const selection = check.ok ? check.selection : null;
  const preview = check.ok ? check.selection : check.preview;
  // During editing, show the next tax amount before asking for consent. Confirm only applicable rates.
  const nextTax =
    reviewing && !form.autoTax
      ? undefined
      : draft.taxes.find(
          (t) =>
            t.from > tax.from &&
            (!plan.until || plan.until >= t.from) &&
            (!draft.scheduled || draft.scheduled > t.from),
        );
  const { details, notes } = rateDetails(
    preview ?? { plan, tax, autoTax: form.autoTax },
    locale,
    form.exportMode,
    nextTax,
  );
  const source = (record: typeof plan | EnergyTaxPeriod, label: string) => ({
    label,
    url: record.source,
    detail: [
      homeEnergyProviderPeriod(record, locale),
      fillWords(w.checked, {
        date: homeEnergyPriceDate(record.checked, locale),
      }),
    ].join(' · '),
  });
  const sources = [source(plan, w.source), source(tax, w.taxSource)];
  if (nextTax) sources.push(source(nextTax, w.nextTaxSource));
  if (plan.offerDate && plan.feeSource && plan.feeLicense) {
    const offer = fillWords(w.offerDate, { date: homeEnergyPriceDate(plan.offerDate, locale) });
    notes.unshift(offer);
    sources.push(
      { label: 'energieprijzen-nl', url: plan.feeSource, detail: w.feeCredit },
      { label: 'CC BY 4.0', url: plan.feeLicense, detail: 'energieprijzen-nl' },
    );
  }
  const { end, replacingTax, ...fields } = homeEnergyProviderFields(draft, check, advanced, locale);
  if (replacingTax) notes.push(w.autoReplaces);
  const summary = selection
    ? [
        fillWords(w.summary, {
          date: homeEnergyPriceDate(effectiveFrom, locale),
          settlement: c[selection.settlement],
        }),
        end,
      ]
        .filter(Boolean)
        .join(' · ')
    : '';
  return {
    ...fields,
    selection,
    selected: {
      ...homeEnergyPlanRow(plan, locale),
      subtitle: [
        form.settlement ? c[form.settlement] : w.needsPeriod,
        homeEnergyProviderPeriod(plan, locale),
      ].join(' · '),
    },
    summary,
    details,
    notes,
    sources,
    preview: preview ? homeEnergyProviderExample(preview, locale) : null,
  };
}
