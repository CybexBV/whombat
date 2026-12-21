import { formatLocaleOf } from '@whombat/core/i18n';
import { type EnergyProviderSelection, energyProviderCharges } from '@whombat/home-api/v2';
import { homeEnergyPriceDate, homeEnergyPricesWords } from './energyPrices';
import {
  type HomeEnergyProviderDraft,
  homeEnergyProviderCheck,
  homeEnergyProviderFields,
} from './energyProviderForm';
import { homeEnergyPlanRow, homeEnergyProviderPeriod, homeEnergyProviderWords } from './energyProviders';
import { fillWords } from './words';

interface Line {
  label: string;
  value: string;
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
  const vat = 1 + charges.vatPercent / 100;
  const buy = charges.importVatIncluded
    ? (market + charges.energyTaxPerKwh) * vat + charges.importFee
    : (market + charges.importFee + charges.energyTaxPerKwh) * vat;
  const rows: Line[] = [
    { label: w.market, value: price(market) },
    { label: w.buy, value: price(buy) },
  ];
  if (charges.exportRule === 'linear') {
    const sell =
      (market * charges.exportMarketFactor + charges.exportMarkupPerKwh - charges.exportFeePerKwh) *
      (charges.exportVat === 'apply' ? vat : 1);
    rows.push({
      label: `${w.sell} · ${charges.exportVat === 'apply' ? w.included : w.noVat}`,
      value: price(sell),
    });
  } else {
    // At night the markup is returned separately until 2027. The temporary per-quarter minimum
    // uses the supply price before tax. Only illustrate a full daylight kWh if it fits under the cap.
    const supply = market + (charges.importVatIncluded ? charges.importFee / vat : charges.importFee);
    const ordinary =
      effectiveFrom < '2027-01-01'
        ? supply
        : effectiveFrom < '2030-01-01'
          ? Math.max(market, supply / 2)
          : market;
    rows.push({ label: `${w.sellNight} · ${w.excluded}`, value: price(ordinary) });
    const { solar, battery, exportedKwhBeforeStart } = charges.zonneplan;
    if (solar && !battery && exportedKwhBeforeStart !== null && exportedKwhBeforeStart + 1 <= 7500) {
      rows.push({ label: `${w.sellSun} · ${w.excluded}`, value: price(supply * 1.1) });
    }
  }
  return { title: w.example, rows, note: w.estimate };
}

export function homeEnergyProviderView(
  draft: HomeEnergyProviderDraft,
  advanced: boolean,
  locale?: string | null,
) {
  const { plan, tax, form, effectiveFrom } = draft;
  const w = homeEnergyProviderWords(locale);
  const c = homeEnergyPricesWords(locale).contract;
  const check = homeEnergyProviderCheck(draft, locale);
  const selection = check.ok ? check.selection : null;
  const edits = selection?.overrides;
  const decimal = new Intl.NumberFormat(formatLocaleOf(locale), { maximumSignificantDigits: 17 });
  const amount = (value: number | null, included = false) =>
    value === null
      ? w.missing
      : fillWords(w.amount, {
          price: `${value < 0 ? '−' : ''}€${decimal.format(Math.abs(value))}`,
          basis: included ? w.included : w.excluded,
        });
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
  details.push({ label: w.taxes, value: form.autoTax ? w.taxFollows : w.taxFixed });
  const notes = [fillWords(w.through, { amount: decimal.format(tax.throughKwh) })];
  if (plan.exportRule === 'zonneplan') {
    notes.push(w.zonneplan, w.transition, w.minimum);
    const z = selection?.zonneplan;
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
    }
  } else if (plan.exportRule === 'manual' && form.exportMode === 'zero') {
    notes.push(w.noExport);
  } else {
    const factor = edits?.exportMarketFactor ?? plan.exportMarketFactor;
    const exportVat = edits?.exportVat ?? plan.exportVat;
    rate('exportMarketFactor', factor === null ? w.missing : decimal.format(factor));
    rate('exportMarkupPerKwh', amount(edits?.exportMarkupPerKwh ?? plan.exportMarkup));
    rate('exportFeePerKwh', amount(edits?.exportFeePerKwh ?? plan.exportFee));
    rate('exportVat', exportVat === null ? w.missing : exportVat === 'apply' ? w.yes : w.no);
    if (plan.exportRule === 'linear' || form.exportMode === 'enter') notes.push(c.exportNote);
  }
  const sources = [plan, tax].map((record, index) => ({
    label: index === 0 ? w.source : w.taxSource,
    url: record.source,
    detail: [
      homeEnergyProviderPeriod(record, locale),
      fillWords(w.checked, {
        date: homeEnergyPriceDate(record.checked, locale),
      }),
    ].join(' · '),
  }));
  if (plan.offerDate && plan.feeSource && plan.feeLicense) {
    const offer = fillWords(w.offerDate, { date: homeEnergyPriceDate(plan.offerDate, locale) });
    notes.unshift(offer);
    sources.push(
      { label: 'energieprijzen-nl', url: plan.feeSource, detail: w.feeCredit },
      { label: 'CC BY 4.0', url: plan.feeLicense, detail: 'energieprijzen-nl' },
    );
  }
  const summary = selection
    ? fillWords(w.summary, {
        date: homeEnergyPriceDate(effectiveFrom, locale),
        settlement: c[selection.settlement],
      })
    : '';
  return {
    ...homeEnergyProviderFields(draft, check, advanced, locale),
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
    preview: selection ? homeEnergyProviderExample(selection, locale) : null,
  };
}
