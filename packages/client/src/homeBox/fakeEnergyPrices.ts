/** Made-up market data only. No demo price, contract or meter reading goes over the internet. */
import {
  ContractAdvisorInput,
  ContractAdvisorOutput,
  ENERGY_PRICE_SOURCE,
  ENERGY_PRICE_TIME_ZONE,
  ENERGY_PRICE_ZONE,
  type EnergyContract,
  EnergyContractOutput,
  EnergyContractSetInput,
  type EnergyPriceDay,
  type EnergyPricesOutput,
  EnergyProviderCatalogue,
  type EnergyProviderSelection,
  EnergyProviderSetInput,
  EnergyProviderSetOutput,
  EnergyProvidersInput,
  EnergyProvidersOutput,
  energyPriceHighlights,
  energyProviderCharges,
  energyProviderForDay,
  energyProviderManualWriteAllowed,
  energyProviderPage,
  energyProviderSelectionMatches,
  energyProviderTaxForDay,
  HOME_API,
  HOME_CONTRACT_ADVISOR_MINOR,
  HOME_ENERGY_PROVIDERS_MINOR,
  type HomeError,
} from '@whombat/home-api/v2';
import {
  CONTRACT_ADVISOR_CALL_EXAMPLES,
  ENERGY_PRICE_CALL_EXAMPLES,
  ENERGY_PROVIDER_CALL_EXAMPLES,
} from '@whombat/home-api/v2/examples';
import { homeShiftDay } from '../homeBoxApp/energy';
import { homeEnergyContractOn } from '../homeBoxApp/energyContract';
import {
  homeEnergyPriceDay,
  homeEnergyPriceMidnight,
  HOME_PRICE_QUARTER_MS as QUARTER,
} from '../homeBoxApp/energyPrices';

const HOUR = 4 * QUARTER;

export type FakePricePreset = 'off' | 'market' | 'contract';

const revision = 0;
const providers = ENERGY_PROVIDER_CALL_EXAMPLES['energy.providers'].output;
// Fictional offers and taxes alongside a Zonneplan example with its published pre-VAT import fee.
const manual = {
  id: 'havenstroom',
  supplier: 'Havenstroom',
  plan: 'Dynamisch',
  source: 'https://havenstroom.example/dynamisch',
  checked: '2026-12-01',
  from: '2026-01-01',
  until: null,
  settlement: 'choose',
  importFee: null,
  importVatIncluded: false,
  exportRule: 'manual',
  exportMarketFactor: null,
  exportMarkup: null,
  exportFee: null,
  exportVat: null,
} as const;
const catalogue = EnergyProviderCatalogue.parse({
  plans: [
    ...providers.plans,
    { ...manual, until: '2026-12-31' },
    { ...manual, id: 'havenstroom-2027', from: '2027-01-01', plan: 'Dynamisch 2027', importFee: 0.02 },
    {
      ...manual,
      id: 'zonneplan',
      supplier: 'Zonneplan',
      source: 'https://www.zonneplan.nl/energie/zonnebonus',
      checked: '2026-12-21',
      importFee: 0.0165,
      importVatIncluded: false,
      exportRule: 'zonneplan',
    },
  ],
  taxes: providers.taxes,
});

// A negative dip at midday and higher prices in the evening, in euros per kWh.
function market(at: number) {
  const hour = (at / HOUR) % 24;
  const dip = Math.exp(-(((hour - 11.5) / 1.6) ** 2));
  const peak = Math.exp(-(((hour - 17.5) / 2.8) ** 2));
  return Math.round((0.07 + 0.13 * peak - 0.22 * dip + Math.sin(at / HOUR) * 0.012) * 100_000) / 100_000;
}

type Charges = EnergyContract | NonNullable<ReturnType<typeof energyProviderCharges>>;

function rates(contract: Charges, day: string, at: number) {
  const hour = Math.floor(at / HOUR) * HOUR;
  const m =
    contract.settlement === 'quarter'
      ? market(at)
      : [0, 1, 2, 3].reduce((sum, i) => sum + market(hour + i * QUARTER), 0) / 4;
  const vat = 1 + contract.vatPercent / 100;
  const fee = 'importFee' in contract ? contract.importFee : contract.importMarkupPerKwh;
  const importPerKwh =
    'importVatIncluded' in contract && contract.importVatIncluded
      ? (m + contract.energyTaxPerKwh) * vat + fee
      : (m + fee + contract.energyTaxPerKwh) * vat;
  // No verified solar export history in the demo. Show the base credit only, before annual netting.
  // From 2027 the separate fee refund also requires eligibility (zonneplan.nl/energie/zonnebonus).
  const exportPerKwh =
    'exportRule' in contract && contract.exportRule === 'zonneplan'
      ? day < '2027-01-01'
        ? m + fee
        : day < '2030-01-01'
          ? Math.max(m, (m + fee) / 2)
          : m
      : (m * contract.exportMarketFactor + contract.exportMarkupPerKwh - contract.exportFeePerKwh) *
        (contract.exportVat === 'apply' ? vat : 1);
  return { importPerKwh, exportPerKwh };
}

function invalid(...paths: string[]) {
  return { ok: false, error: { code: 'invalid_input', paths } } as const;
}

export function createFakeEnergyPrices(now: () => Date, preset: FakePricePreset = 'off') {
  const example = ENERGY_PRICE_CALL_EXAMPLES['energy.contract.set'].input.version;
  let settings: EnergyContractOutput = {
    enabled: preset !== 'off',
    useForControl: false,
    versions:
      preset === 'contract'
        ? [
            {
              effectiveFrom: homeShiftDay(homeEnergyPriceDay(now().getTime()), -30),
              contract: { ...example.contract },
            },
          ]
        : [],
  };
  let selections: EnergyProviderSelection[] = [];
  const selected = (day: string) => energyProviderForDay(day, settings.versions, selections);

  // A missing price on a selected plan is different from a day on the fixed tariff.
  function contractOn(day: string) {
    const selection = selected(day);
    if (selection) return energyProviderCharges(selection, day, catalogue.taxes) ?? undefined;
    return homeEnergyContractOn(settings, day)?.contract ?? null;
  }

  function prices(input: Record<string, unknown>): EnergyPricesOutput {
    const at = now().getTime();
    const asOf = new Date(at).toISOString();
    const today = homeEnergyPriceDay(at);
    const tomorrow = homeShiftDay(today, 1);
    const dates = typeof input.day === 'string' ? [input.day] : [today, tomorrow];
    const days = dates.map((day): EnergyPriceDay => {
      const first = homeEnergyPriceMidnight(day);
      const end = homeEnergyPriceMidnight(homeShiftDay(day, 1));
      const expected = ((end - first) / QUARTER) as EnergyPriceDay['expected'];
      const contract = contractOn(day);
      const base = {
        day,
        expected,
        settlement: contract?.settlement ?? null,
        intervals: [],
        fetchedAt: null,
      };
      if (!settings.enabled) return { ...base, status: 'disabled' };
      if (day > tomorrow) return { ...base, status: 'missing' };
      const published = first - 11 * HOUR;
      if (day === tomorrow && at < published) return { ...base, status: 'unpublished', fetchedAt: asOf };
      const intervals = Array.from({ length: expected }, (_, i) => {
        const start = first + i * QUARTER;
        return {
          start: new Date(start).toISOString(),
          end: new Date(start + QUARTER).toISOString(),
          marketPerKwh: market(start),
          ...(contract ? rates(contract, day, start) : { importPerKwh: null, exportPerKwh: null }),
        };
      });
      return { ...base, status: 'complete', fetchedAt: new Date(published).toISOString(), intervals };
    });
    return {
      asOf,
      days,
      zone: ENERGY_PRICE_ZONE,
      timeZone: ENERGY_PRICE_TIME_ZONE,
      unit: 'EUR/kWh',
      source: ENERGY_PRICE_SOURCE,
      ...energyPriceHighlights(asOf, days),
    };
  }

  function save(
    { enabled, useForControl, version }: EnergyContractSetInput,
    selection?: EnergyProviderSelection,
  ) {
    const versions = settings.versions.filter((v) => v.effectiveFrom !== version?.effectiveFrom);
    if (version) versions.push(version);
    versions.sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));
    const result = EnergyContractOutput.safeParse({ enabled, useForControl, versions });
    if (!result.success) return false;
    if (version) selections = selections.filter((s) => s.effectiveFrom !== version.effectiveFrom);
    if (selection) selections.push(selection);
    settings = result.data;
    return true;
  }

  function answer(
    call: string,
    input: Record<string, unknown>,
    minor = HOME_API.minor,
  ):
    | {
        ok: true;
        output:
          | ContractAdvisorOutput
          | EnergyContractOutput
          | EnergyPricesOutput
          | EnergyProvidersOutput
          | EnergyProviderSetOutput;
      }
    | { ok: false; error: HomeError }
    | null {
    if (call === 'energy.advisor') {
      if (minor < HOME_CONTRACT_ADVISOR_MINOR) return { ok: false, error: { code: 'unknown_call', call } };
      const request = ContractAdvisorInput.safeParse(input);
      if (!request.success) return invalid();
      const { offers, from, until, battery, ev } = request.data;
      const example = CONTRACT_ADVISOR_CALL_EXAMPLES['energy.advisor'].output;
      const expected =
        (homeEnergyPriceMidnight(homeShiftDay(until, 1)) - homeEnergyPriceMidnight(from)) / QUARTER;
      const results = offers.map(({ terms }, index) => {
        const measured = example.results[index % 2 === 0 ? 0 : 1].measured;
        const name =
          terms.kind === 'fixed'
            ? terms.name
            : (catalogue.plans.find((p) => p.id === terms.id)?.supplier ?? terms.id);
        return {
          name,
          measured,
          ...(battery && { battery: measured, batteryGrid: measured }),
          ...(ev && { evImmediate: measured, evSmart: measured }),
        };
      });
      return {
        ok: true,
        output: ContractAdvisorOutput.parse({
          ...example,
          from,
          until,
          expected,
          measured: expected,
          unconfirmedBand: request.data.priorImport === undefined && !from.endsWith('-01-01'),
          results,
        }),
      };
    }
    if (call === 'energy.prices') return { ok: true, output: prices(input) };
    if (call === 'energy.contract') return { ok: true, output: EnergyContractOutput.parse(settings) };
    if (call === 'energy.contract.set') {
      const parsed = EnergyContractSetInput.safeParse(input);
      if (!parsed.success) return invalid();
      if (
        !energyProviderManualWriteAllowed(minor, parsed.data, settings.versions, selections) ||
        !save(parsed.data)
      )
        return invalid('version.effectiveFrom');
      return { ok: true, output: EnergyContractOutput.parse(settings) };
    }
    if (call !== 'energy.providers' && call !== 'energy.provider.set') return null;
    if (minor < HOME_ENERGY_PROVIDERS_MINOR) return { ok: false, error: { code: 'unknown_call', call } };
    if (call === 'energy.providers') {
      const parsed = EnergyProvidersInput.safeParse(input);
      if (!parsed.success) return invalid();
      const { day = homeEnergyPriceDay(now().getTime()), after } = parsed.data;
      const page = energyProviderPage(catalogue, revision, after);
      if (!page) return invalid('after');
      const selection = selected(day);
      const output = EnergyProvidersOutput.parse({
        ...page,
        day,
        status: settings.enabled ? 'ready' : 'disabled',
        revision,
        fetchedAt: null,
        selection,
        appliedTax: selection && energyProviderTaxForDay(selection, day, catalogue.taxes),
      });
      return { ok: true, output };
    }
    const parsed = EnergyProviderSetInput.safeParse(input);
    if (!parsed.success) return invalid();
    const { selection, requireEmptyDate } = parsed.data;
    if (requireEmptyDate && settings.versions.some((v) => v.effectiveFrom === selection.effectiveFrom))
      return invalid('selection.effectiveFrom');
    if (!energyProviderSelectionMatches(selection, catalogue, revision)) return invalid('selection');
    const version = { effectiveFrom: selection.effectiveFrom, contract: null };
    if (!save({ ...settings, version }, selection)) return invalid('selection.effectiveFrom');
    return { ok: true, output: EnergyProviderSetOutput.parse({ selection }) };
  }

  /** The demo meter draws at a steady rate within an hour. Charge only the part measured so far. */
  function cost(day: string, start: number, gridImport: number, gridExport: number, until: number) {
    const contract = contractOn(day);
    if (!contract) return contract;
    let cost = 0;
    for (let at = start; at < Math.min(start + HOUR, until); at += QUARTER) {
      const { importPerKwh, exportPerKwh } = rates(contract, day, at);
      const fraction = Math.min(QUARTER, until - at) / HOUR;
      cost += fraction * (gridImport * importPerKwh - gridExport * exportPerKwh);
    }
    return cost;
  }
  /** Every quarter with a price now, today's and tomorrow's. */
  const quarters = () => prices({}).days.flatMap((d) => d.intervals);
  return { answer, cost, quarters };
}
