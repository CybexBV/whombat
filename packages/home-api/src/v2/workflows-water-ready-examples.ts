/**
 * Examples of Home API 2.58 in the same made-up home (`workflows-examples.ts`): beds that close by themselves, a main
 * valve behind the well, a season, rain by amount, and the day before the first watering of the year.
 */
import { BEDS_ZONE, WELL_SUPPLY } from './workflows-examples.js';

const AT = '2026-12-17T07:30:00+01:00';

/* Water setup and status ------------------------------------------------------------------------------------------ */

export const BEDS_LIMITED = { ...BEDS_ZONE, deviceLimit: { how: 'with_open', slackS: 60 } } as const;
export const WELL_WITH_MAIN = {
  ...WELL_SUPPLY,
  mainValve: {
    output: { deviceId: 'garden-main', valueId: 'garden-main.on', operation: 'switch' },
    feedback: { valueId: 'garden-main.open', reading: 'open', maxAgeS: 60 },
  },
} as const;
export const WATER_READY_ITEMS = [
  { section: 'zone', item: BEDS_LIMITED },
  { section: 'supply', item: WELL_WITH_MAIN },
  { section: 'season', item: { from: '04-01', to: '10-15' } },
  {
    section: 'rain',
    item: {
      sensor: null,
      useWeather: true,
      whenUnknown: 'water',
      amount: { skipFromMm: 5, backHours: 24, aheadHours: 12 },
    },
  },
] as const;

const water = { kind: 'water', revision: 41, checked: AT, next: null } as const;
export const WATER_GARDEN = {
  part: 'garden',
  ...water,
  garden: [
    {
      zone: 'beds',
      name: 'Beds',
      supply: 'well',
      state: 'idle',
      leftS: null,
      todayS: 0,
      dayLimitS: 2_400,
      last: { at: '2026-10-14T05:41:00+02:00', ranS: 600, outcome: 'completed' },
      ownLimit: 'with_open',
      simulated: true,
    },
  ],
} as const;
export const WATER_PLAN = {
  part: 'plan',
  ...water,
  plan: [
    {
      program: 'dawn',
      name: 'Dawn',
      enabled: true,
      next: '2027-04-02T05:30:00+02:00',
      would: 'skips',
      why: 'rain_amount',
      rainMm: 7.5,
      totalS: 600,
    },
    {
      program: 'evening',
      name: 'Evening',
      enabled: false,
      next: null,
      would: null,
      why: null,
      rainMm: null,
      totalS: 300,
    },
  ],
} as const;
