/** Made-up market data only. No demo price, contract or meter reading goes over the internet. */
import {
  ENERGY_CONTRACT_VERSIONS_MAX,
  ENERGY_PRICE_SOURCE,
  ENERGY_PRICE_TIME_ZONE,
  ENERGY_PRICE_ZONE,
  type EnergyContract,
  type EnergyContractOutput,
  EnergyContractSetInput,
  type EnergyPriceDay,
  type EnergyPricesOutput,
  energyPriceHighlights,
  type HomeError,
} from '@whombat/home-api/v2';
import { ENERGY_PRICE_CALL_EXAMPLES } from '@whombat/home-api/v2/examples';
import { homeShiftDay } from '../homeBoxApp/energy';
import { homeEnergyContractOn } from '../homeBoxApp/energyContract';
import {
  homeEnergyPriceDay,
  homeEnergyPriceMidnight,
  HOME_PRICE_QUARTER_MS as QUARTER,
} from '../homeBoxApp/energyPrices';

const HOUR = 4 * QUARTER;

export type FakePricePreset = 'off' | 'market' | 'contract';

// A negative dip at midday and higher prices in the evening, in euros per kWh.
function market(at: number) {
  const hour = (at / HOUR) % 24;
  const dip = Math.exp(-(((hour - 11.5) / 1.6) ** 2));
  const peak = Math.exp(-(((hour - 17.5) / 2.8) ** 2));
  return Math.round((0.07 + 0.13 * peak - 0.22 * dip + Math.sin(at / HOUR) * 0.012) * 100_000) / 100_000;
}

function rates(contract: EnergyContract, at: number) {
  const hour = Math.floor(at / HOUR) * HOUR;
  const m =
    contract.settlement === 'quarter'
      ? market(at)
      : [0, 1, 2, 3].reduce((sum, i) => sum + market(hour + i * QUARTER), 0) / 4;
  const vat = 1 + contract.vatPercent / 100;
  return {
    importPerKwh: (m + contract.importMarkupPerKwh + contract.energyTaxPerKwh) * vat,
    exportPerKwh:
      (m * contract.exportMarketFactor + contract.exportMarkupPerKwh - contract.exportFeePerKwh) *
      (contract.exportVat === 'apply' ? vat : 1),
  };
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
  const contractOn = (day: string) =>
    settings.enabled ? (homeEnergyContractOn(settings, day)?.contract ?? null) : null;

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
          ...(contract ? rates(contract, start) : { importPerKwh: null, exportPerKwh: null }),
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

  function answer(
    call: string,
    input: Record<string, unknown>,
  ):
    | { ok: true; output: EnergyContractOutput | EnergyPricesOutput }
    | { ok: false; error: HomeError }
    | null {
    if (call === 'energy.prices') return { ok: true, output: prices(input) };
    if (call === 'energy.contract') return { ok: true, output: settings };
    if (call !== 'energy.contract.set') return null;
    const parsed = EnergyContractSetInput.safeParse(input);
    if (!parsed.success) return { ok: false, error: { code: 'invalid_input', paths: [] } };
    const { enabled, useForControl, version } = parsed.data;
    const versions = settings.versions.filter((v) => v.effectiveFrom !== version?.effectiveFrom);
    if (version) {
      if (versions.length >= ENERGY_CONTRACT_VERSIONS_MAX)
        return { ok: false, error: { code: 'invalid_input', paths: ['version.effectiveFrom'] } };
      versions.push(version);
      versions.sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));
    }
    settings = { enabled, useForControl, versions };
    return { ok: true, output: settings };
  }

  /** The demo meter draws at a steady rate within an hour. Charge only the part measured so far. */
  function cost(day: string, start: number, gridImport: number, gridExport: number, until: number) {
    const contract = contractOn(day);
    if (!contract) return null;
    let cost = 0;
    for (let at = start; at < Math.min(start + HOUR, until); at += QUARTER) {
      const { importPerKwh, exportPerKwh } = rates(contract, at);
      const fraction = Math.min(QUARTER, until - at) / HOUR;
      cost += fraction * (gridImport * importPerKwh - gridExport * exportPerKwh);
    }
    return cost;
  }
  return { answer, cost };
}
