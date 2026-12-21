/** Invented figures. The household opts into display only, with hourly settlement from 1 October. */
import { ENERGY_PRICE_SOURCE } from './energy-prices.js';

const version = {
  effectiveFrom: '2026-10-01',
  contract: {
    supplier: 'Linden Power',
    settlement: 'hour',
    importMarkupPerKwh: 0.01,
    energyTaxPerKwh: 0.1,
    vatPercent: 21,
    exportMarketFactor: 1,
    exportMarkupPerKwh: 0.005,
    exportFeePerKwh: 0.01,
    exportVat: 'none',
  },
} as const;
const display = { enabled: true, useForControl: false } as const;
const feed = {
  zone: 'NL',
  timeZone: 'Europe/Amsterdam',
  unit: 'EUR/kWh',
  source: ENERGY_PRICE_SOURCE,
  asOf: '2026-10-25T00:00:00Z',
} as const;
// The first 02:00 on the long Sunday. The mean is -0.16 EUR/kWh. The next 02:00 is a different hour.
const intervals = [-0.13, -0.15, -0.17, -0.19].map((marketPerKwh, i) => ({
  start: new Date(Date.parse(feed.asOf) + i * 900_000).toISOString(),
  end: new Date(Date.parse(feed.asOf) + (i + 1) * 900_000).toISOString(),
  marketPerKwh,
  importPerKwh: -0.0605,
  exportPerKwh: -0.165,
}));

export const ENERGY_PRICE_CALL_EXAMPLES = {
  'energy.contract': {
    input: {},
    output: { enabled: false, useForControl: false, versions: [] },
  },
  'energy.contract.set': {
    input: { ...display, version },
    output: { ...display, versions: [version] },
  },
  'energy.prices': {
    input: {},
    output: {
      ...feed,
      days: [
        {
          day: '2026-10-25',
          status: 'partial',
          expected: 100,
          fetchedAt: '2026-10-24T13:02:00Z',
          settlement: 'hour',
          intervals,
        },
        {
          day: '2026-10-26',
          status: 'unpublished',
          expected: 96,
          fetchedAt: '2026-10-25T00:00:00Z',
          settlement: 'hour',
          intervals: [],
        },
      ],
      current: intervals[0],
      next: intervals[1],
      cheapest: [
        {
          hours: 1,
          start: '2026-10-25T00:00:00.000Z',
          end: '2026-10-25T01:00:00.000Z',
          averageImportPerKwh: -0.0605,
        },
      ],
    },
  },
} as const;

/** Before the first contract. This short Sunday has 92 quarters, one published here. */
export const ENERGY_PRICE_HISTORY_EXAMPLE = {
  input: { day: '2026-03-29' },
  output: {
    ...feed,
    days: [
      {
        day: '2026-03-29',
        status: 'partial',
        expected: 92,
        fetchedAt: '2026-03-28T13:00:00Z',
        settlement: null,
        intervals: [
          {
            start: '2026-03-28T23:00:00Z',
            end: '2026-03-28T23:15:00Z',
            marketPerKwh: -0.024,
            importPerKwh: null,
            exportPerKwh: null,
          },
        ],
      },
    ],
    current: null,
    next: null,
    cheapest: [],
  },
} as const;

export const ENERGY_PRICE_REFUSED = [
  { call: 'energy.prices', input: { day: '2026-02-29' }, why: 'the date must exist' },
  { call: 'energy.prices', input: { zone: 'DE' }, why: 'only the Dutch bidding zone is available' },
  {
    call: 'energy.contract.set',
    input: { enabled: false, useForControl: true },
    why: 'control requires an enabled price feed',
  },
  {
    call: 'energy.contract.set',
    input: { ...display, version: { ...version, contract: { ...version.contract, exportVat: 'automatic' } } },
    why: 'the admin chooses the VAT treatment of exports',
  },
] as const;
