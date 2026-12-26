/**
 * Examples of Home API 2.8's role-based energy sources, period bars, fixed tariff and multi-range history
 * (`energy.ts`), in the made-up home (Linden Lane).
 */
import { CALL_EXAMPLES as CALLS_1 } from '../examples.js';
import { CHARGER_CALL_EXAMPLES, CHARGER_REFUSED } from './charger-examples.js';
import { CONTRACT_ADVISOR_CALL_EXAMPLES } from './contract-advisor-examples.js';
import { ENERGY_PRICE_CALL_EXAMPLES, ENERGY_PRICE_REFUSED } from './energy-prices-examples.js';
import { ENERGY_PROVIDER_CALL_EXAMPLES, ENERGY_PROVIDER_REFUSED } from './energy-providers-examples.js';
import { ENERGY_SETUP_CALL_EXAMPLES, ENERGY_SETUP_REFUSED } from './energy-setup-examples.js';

export const ENERGY_SOURCES_EXAMPLE = {
  sources: [
    {
      role: 'grid',
      ref: { device: 'smart-meter', value: 'smart-meter.grid-import' },
      returnRef: { device: 'smart-meter', value: 'smart-meter.grid-export' },
      origin: 'auto',
      candidates: [
        {
          device: 'smart-meter',
          deviceName: 'Smart meter',
          value: 'smart-meter.grid-import',
          valueName: 'Grid import',
        },
        {
          device: 'victron',
          deviceName: 'Victron',
          value: 'victron.grid-power',
          valueName: 'Grid power',
        },
      ],
    },
    {
      role: 'solar',
      ref: { device: 'victron', value: 'victron.solar-energy' },
      returnRef: null,
      origin: 'auto',
      candidates: [
        {
          device: 'victron',
          deviceName: 'Victron',
          value: 'victron.solar-energy',
          valueName: 'Solar yield',
        },
      ],
    },
    {
      role: 'battery',
      ref: { device: 'victron', value: 'victron.battery-in' },
      returnRef: { device: 'victron', value: 'victron.battery-out' },
      origin: 'auto',
      candidates: [
        {
          device: 'victron',
          deviceName: 'Victron',
          value: 'victron.battery-in',
          valueName: 'Battery charge',
        },
      ],
    },
    {
      role: 'car',
      ref: { device: 'car-charger', value: 'car-charger.energy' },
      returnRef: null,
      origin: 'manual',
      candidates: [
        {
          device: 'car-charger',
          deviceName: 'Car charger',
          value: 'car-charger.energy',
          valueName: 'Session energy',
        },
      ],
    },
    {
      role: 'gas',
      ref: { device: 'smart-meter', value: 'smart-meter.gas' },
      returnRef: null,
      origin: 'auto',
      candidates: [
        {
          device: 'smart-meter',
          deviceName: 'Smart meter',
          value: 'smart-meter.gas',
          valueName: 'Gas meter',
        },
      ],
    },
  ],
} as const;

export const ENERGY_TARIFF_EXAMPLE = {
  currency: 'EUR',
  importPerKwh: 0.31,
  exportPerKwh: 0.07,
  gasPerM3: 1.38,
  low: {
    importPerKwh: 0.25,
    exportPerKwh: 0.07,
    start: '23:00',
    end: '07:00',
    weekends: true,
  },
} as const;

export const ENERGY_CALL_EXAMPLES = {
  'energy.sources': {
    input: {},
    output: ENERGY_SOURCES_EXAMPLE,
  },
  'energy.sources.set': {
    input: {
      grid: {
        device: 'smart-meter',
        value: 'smart-meter.grid-import',
        returnValue: 'smart-meter.grid-export',
      },
      solar: 'auto',
      gas: { device: 'smart-meter', value: 'smart-meter.gas' },
    },
    output: ENERGY_SOURCES_EXAMPLE,
  },
  'energy.tariff': {
    input: {},
    output: { tariff: ENERGY_TARIFF_EXAMPLE },
  },
  'energy.tariff.set': {
    input: { tariff: ENERGY_TARIFF_EXAMPLE },
    output: { tariff: ENERGY_TARIFF_EXAMPLE },
  },
} as const;

/** 2.8 `energy` and `history` answers carrying the new period/range fields, stripped by `answerForMinor` below 2.8. */
export const ENERGY_OLDER_CALLS = {
  energy: {
    input: { period: 'week', day: '2026-12-12' },
    output: {
      ...CALLS_1.energy.output,
      sources: {
        grid: {
          device: 'smart-meter',
          value: 'smart-meter.grid-import',
          returnValue: 'smart-meter.grid-export',
          origin: 'auto',
        },
        solar: { device: 'victron', value: 'victron.solar-energy', returnValue: null, origin: 'auto' },
        battery: {
          device: 'victron',
          value: 'victron.battery-in',
          returnValue: 'victron.battery-out',
          origin: 'auto',
        },
        car: { device: 'car-charger', value: 'car-charger.energy', returnValue: null, origin: 'manual' },
        gas: { device: 'smart-meter', value: 'smart-meter.gas', returnValue: null, origin: 'auto' },
      },
      period: {
        period: 'week',
        day: '2026-12-12',
        from: '2026-12-07',
        to: '2026-12-13',
        bucket: 'day',
        currency: 'EUR',
        bars: [
          {
            start: '2026-12-07T00:00:00+01:00',
            gridImport: 9.4,
            gridExport: 1.8,
            solar: 6.2,
            batteryIn: 3.1,
            batteryOut: 2.8,
            car: 0,
            gas: 3.4,
            cost: 7.48,
          },
          {
            start: '2026-12-08T00:00:00+01:00',
            gridImport: 14.2,
            gridExport: 0.4,
            solar: 3.5,
            batteryIn: 1.9,
            batteryOut: 1.7,
            car: 11.2,
            gas: 4.1,
            cost: 10.03,
          },
        ],
        totals: {
          gridImport: 23.6,
          gridExport: 2.2,
          solar: 9.7,
          batteryIn: 5.0,
          batteryOut: 4.5,
          car: 11.2,
          gas: 7.5,
          cost: 17.51,
        },
      },
    },
  },
  history: {
    input: { values: ['kitchen-thermostat.temperature'], day: '2026-12-12', range: 'week' },
    output: {
      day: '2026-12-06',
      start: '2026-12-06T00:00:00+01:00',
      step: 3600,
      range: 'week',
      tier: 'hourly',
      to: '2026-12-12',
      series: [
        {
          value: 'kitchen-thermostat.temperature',
          unit: '°C',
          home: [19.4, 19.2, 19.8, 21.1],
          homeAssistant: null,
          min: [19.1, 19.0, 19.5, 20.8],
          max: [19.6, 19.4, 20.1, 21.4],
        },
      ],
    },
  },
} as const;

export const ENERGY_REFUSED = [
  { call: 'energy.sources.set', input: {}, why: 'must set at least one energy role' },
  {
    call: 'energy.sources.set',
    input: { grid: { device: 'smart-meter', value: 'victron.grid-power' } },
    why: 'value must belong to the named device',
  },
  {
    call: 'energy.tariff.set',
    input: {
      tariff: {
        currency: 'USD',
        importPerKwh: 0.3,
        exportPerKwh: 0.05,
        gasPerM3: 1.2,
        low: null,
      },
    },
    why: 'tariff currency is EUR',
  },
  {
    call: 'energy.tariff.set',
    input: {
      tariff: {
        currency: 'EUR',
        importPerKwh: -0.1,
        exportPerKwh: 0.05,
        gasPerM3: 1.2,
        low: null,
      },
    },
    why: 'import price cannot be negative',
  },
] as const;

/** The common call table includes fixed tariffs, dynamic prices and dated supplier selection. */
export const ALL_ENERGY_CALLS = {
  ...ENERGY_CALL_EXAMPLES,
  ...ENERGY_PRICE_CALL_EXAMPLES,
  ...CONTRACT_ADVISOR_CALL_EXAMPLES,
  ...ENERGY_PROVIDER_CALL_EXAMPLES,
  ...CHARGER_CALL_EXAMPLES,
  ...ENERGY_SETUP_CALL_EXAMPLES,
} as const;
export const ALL_ENERGY_REFUSED = [
  ...ENERGY_REFUSED,
  ...ENERGY_PRICE_REFUSED,
  {
    call: 'energy.advisor',
    input: { offers: [] },
    why: 'A comparison needs at least two offers and a date range.',
  },
  ...ENERGY_PROVIDER_REFUSED,
  ...CHARGER_REFUSED,
  ...ENERGY_SETUP_REFUSED,
] as const;
