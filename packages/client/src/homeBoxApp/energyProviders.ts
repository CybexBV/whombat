/** A single dated view of Home's supplier list, shared by both contract editors. */
import { formatLocaleOf } from '@whombat/core/i18n';
import {
  Day,
  type EnergyProviderPlan,
  type EnergyProvidersInput,
  EnergyProvidersOutput,
  type EnergyTaxPeriod,
  energyProviderCovers,
  energyProviderSelectionMatches,
  energyProvidersAnswer,
  HOME_ENERGY_PROVIDERS_MINOR,
  type HomeApiVersion,
} from '@whombat/home-api/v2';
import { type HomeAppApi, homeAppError } from './api';
import { homeShiftDay } from './energy';
import { homeEnergyPriceDate, homeEnergyPriceDay, homeEnergyPricesWords } from './energyPrices';
import { homeEnergyProviderWords } from './energyProviderWords';
import { fillWords } from './words';

export { homeEnergyProviderWords } from './energyProviderWords';

export function homeEnergyProvidersSpoken(version?: Pick<HomeApiVersion, 'major' | 'minor'> | null) {
  return version?.major === 2 && version.minor >= HOME_ENERGY_PROVIDERS_MINOR;
}

export type HomeEnergyProviderList = Omit<EnergyProvidersOutput, 'next'>;

class ListChanged extends Error {}

async function readPages(api: HomeAppApi, day: string, current: () => boolean) {
  let after: EnergyProvidersInput['after'];
  let header: string | undefined;
  const plans: EnergyProviderPlan[] = [];
  const ids = new Set<string>();
  for (;;) {
    if (!current()) throw new Error('Closed energy editor');
    const input = after ? { day, after } : { day };
    let page: EnergyProvidersOutput;
    try {
      page = EnergyProvidersOutput.parse(await api.call('energy.providers', input));
    } catch (error) {
      if (after && homeAppError(error)?.code === 'invalid_input') throw new ListChanged();
      throw error;
    }
    if (!current()) throw new Error('Closed energy editor');
    if (after && page.revision !== after.revision) throw new ListChanged();
    // The API check requires exact forward progress and caps the total number of plans.
    if (!energyProvidersAnswer(input, page)) throw new Error('Unexpected supplier page');
    const { plans: rows, next, ...shared } = page;
    // The schema puts keys in a stable order. Never mix two saved selections or tax tables in a single read.
    const snapshot = JSON.stringify(shared);
    if (header !== undefined && header !== snapshot) throw new ListChanged();
    header = snapshot;
    for (const plan of rows) {
      if (ids.has(plan.id)) throw new Error('Repeated supplier plan');
      ids.add(plan.id);
      plans.push(plan);
    }
    if (!next) return { ...shared, plans };
    after = next;
  }
}

/** Home can publish an update between pages. Start afresh once, never expose a partial list. */
export async function readHomeEnergyProviders(
  api: HomeAppApi,
  day: string,
  current: () => boolean = () => true,
): Promise<HomeEnergyProviderList> {
  Day.parse(day);
  try {
    return await readPages(api, day, current);
  } catch (error) {
    if (!(error instanceof ListChanged)) throw error;
    return readPages(api, day, current);
  }
}

export function homeEnergyProviderPeriod(
  period: Pick<EnergyProviderPlan, 'from' | 'until'>,
  locale?: string | null,
) {
  const from = homeEnergyPriceDate(period.from, locale);
  return period.until
    ? fillWords(homeEnergyProviderWords(locale).dates, {
        from,
        until: homeEnergyPriceDate(period.until, locale),
      })
    : fillWords(homeEnergyPricesWords(locale).contract.from, { date: from });
}

export function homeEnergyProviderAmounts(locale?: string | null) {
  const w = homeEnergyProviderWords(locale);
  const decimal = new Intl.NumberFormat(formatLocaleOf(locale), { maximumSignificantDigits: 17 });
  const amount = (value: number | null, included = false) =>
    value === null
      ? w.missing
      : fillWords(w.amount, {
          price: `${value < 0 ? '−' : ''}€${decimal.format(Math.abs(value))}`,
          basis: included ? w.included : w.excluded,
        });
  return { decimal, amount };
}

/** A supplier's end date, a tax gap or a scheduled change can each stop these rates.
 * The last day shown is included. Only count consecutive tax periods after consent. */
export function homeEnergyProviderEnd(
  terms: { plan: EnergyProviderPlan; tax: EnergyTaxPeriod },
  autoTax: boolean,
  taxes: readonly EnergyTaxPeriod[],
  scheduled: string | null,
  locale?: string | null,
) {
  const { tax, plan } = terms;
  const w = homeEnergyProviderWords(locale);
  let end = tax.until ?? taxes.find((row) => row.from === tax.from)?.until ?? null;
  for (const row of taxes) {
    if (row.from <= (tax.until ?? tax.from)) continue;
    const previous = homeShiftDay(row.from, -1);
    // A later publication may close a formerly open period.
    end ??= previous;
    if (!autoTax || end !== previous) break;
    end = row.until;
  }
  let message = autoTax ? w.publishedThrough : w.fixedEnds;
  if (plan.until && (!end || plan.until <= end)) {
    end = plan.until;
    message = w.planEnds;
  }
  if (scheduled && (!end || homeShiftDay(scheduled, -1) <= end)) {
    end = homeShiftDay(scheduled, -1);
    message = w.scheduled;
  }
  if (!end) return '';
  return fillWords(message, {
    date: homeEnergyPriceDate(end, locale),
    next: homeEnergyPriceDate(homeShiftDay(end, 1), locale),
  });
}

export function homeEnergyPlanRow(plan: EnergyProviderPlan, locale?: string | null) {
  const w = homeEnergyProviderWords(locale);
  const c = homeEnergyPricesWords(locale).contract;
  return {
    id: plan.id,
    title: `${plan.supplier} · ${plan.plan}`,
    subtitle: [
      plan.settlement === 'choose' ? w.needsPeriod : c[plan.settlement],
      homeEnergyProviderPeriod(plan, locale),
      plan.importFee === null || plan.exportRule === 'manual' ? w.needsRates : null,
    ]
      .filter(Boolean)
      .join(' · '),
  };
}

export function homeEnergySavedPlan(list: HomeEnergyProviderList) {
  const { selection, revision, day } = list;
  // Downloads can change only the catalogue revision. Reuse answers for identical records
  // when editing. A new review still pins the current revision, and a live change invalidates it.
  return selection &&
    selection.effectiveFrom === day &&
    revision !== null &&
    energyProviderSelectionMatches({ ...selection, revision }, list, revision)
    ? selection
    : null;
}

function searchText(text: string) {
  return text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
}

// Checking the source again does not by itself change an ongoing agreement.
const offerFields: readonly (keyof EnergyProviderPlan)[] = [
  'supplier',
  'plan',
  'from',
  'until',
  'settlement',
  'importFee',
  'importVatIncluded',
  'exportRule',
  'exportMarketFactor',
  'exportMarkup',
  'exportFee',
  'exportVat',
];

export function homeEnergyProviderListView(
  list: HomeEnergyProviderList,
  search: string,
  locale?: string | null,
  supplier?: string,
) {
  const w = homeEnergyProviderWords(locale);
  const c = homeEnergyPricesWords(locale).contract;
  const { selection, revision, day, fetchedAt } = list;
  const terms = searchText(search.trim()).split(/\s+/);
  const tax = list.taxes.find((t) => energyProviderCovers(t, day)) ?? null;
  const eligible = tax ? list.plans.filter((plan) => energyProviderCovers(plan, day)) : [];
  const collator = new Intl.Collator(formatLocaleOf(locale), { sensitivity: 'base', numeric: true });
  const results = eligible
    .filter((plan) => {
      if (supplier && plan.supplier !== supplier) return false;
      const name = searchText(`${plan.supplier} ${plan.plan}`);
      return terms.every((part) => name.includes(part));
    })
    .map((plan) => homeEnergyPlanRow(plan, locale))
    .sort((a, b) => collator.compare(a.title, b.title));
  const status = [
    w[list.status],
    revision === null ? null : w.checkRates,
    fetchedAt
      ? fillWords(w.downloaded, {
          date: homeEnergyPriceDate(homeEnergyPriceDay(Date.parse(fetchedAt)), locale),
        })
      : revision === 0
        ? w.bundled
        : null,
  ]
    .filter(Boolean)
    .join(' · ');
  const offer = selection && list.plans.find((row) => row.id === selection.plan.id);
  const changedOffer =
    selection &&
    revision !== null &&
    (!offer || offerFields.some((key) => offer[key] !== selection.plan[key]));
  const corrected =
    selection &&
    list.taxes.some(
      (row) =>
        row.from === selection.tax.from &&
        (row.energyTaxPerKwh !== selection.tax.energyTaxPerKwh ||
          row.vatPercent !== selection.tax.vatPercent),
    );
  const current = selection
    ? [
        fillWords(w.current, {
          name: homeEnergyPlanRow(selection.plan, locale).title,
          date: homeEnergyPriceDate(selection.effectiveFrom, locale),
        }),
        c[selection.settlement],
        !list.appliedTax ? w.expired : null,
        corrected
          ? fillWords(w.correctedTax, { period: homeEnergyProviderPeriod(selection.tax, locale) })
          : null,
        changedOffer ? w.oldPlan : null,
      ]
        .filter(Boolean)
        .join(' · ')
    : null;
  const empty =
    revision === null
      ? w.noList
      : !tax
        ? w.noTax
        : !eligible.length
          ? w.noPlans
          : !results.length
            ? w.noResults
            : null;
  return { status, current, results, empty, tax };
}
