import {
  ChargingSetupItem,
  ClimateSetupItem,
  fitsHomePage,
  type WaterFaultRow,
  type WaterHistoryRow,
  type WaterQueueRow,
  type WaterRunRow,
  type WaterScope,
  WaterSetupItem,
  type WorkflowHoldRow,
  type WorkflowInputRow,
  type WorkflowItemRef,
  type WorkflowKind,
  type WorkflowLive,
  type WorkflowRehearsalRow,
  type WorkflowsSetupInput,
} from '@whombat/home-api/v2';
import {
  BEDS_ZONE,
  DRIVE_CHARGER,
  HOUSE_SUPPLY,
  LIVING_VALVE,
  LIVING_ZONE,
  WELL_SUPPLY,
} from '@whombat/home-api/v2/examples';

import type { ReadyState } from './ready';

export type Item = Extract<WorkflowsSetupInput, { action: 'put' }>['put'];
export const live: WorkflowLive = {
  effects: 'simulated',
  outstanding: ['independent_safety_review', 'physical_validation'],
};
export const iso = (ms: number) => new Date(ms).toISOString();
export const system: WorkflowItemRef = { item: 'system', id: null };
export const scopeRef = (s: WaterScope): WorkflowItemRef =>
  s.kind === 'system' ? system : { item: s.kind, id: s.id };
export const same = (a: WorkflowItemRef, b: WorkflowItemRef) => a.item === b.item && a.id === b.id;
export function page<T>(all: readonly T[], after: string | undefined, max: number) {
  const start = after && /^p[0-9]+$/.test(after) ? Number(after.slice(1)) : 0;
  const rows = all.slice(start, start + max);
  while (rows.length && !fitsHomePage({ rows, reserve: ' '.repeat(256) })) rows.pop();
  return { rows, next: start + rows.length < all.length ? `p${start + rows.length}` : null };
}

// Only these invented devices and their independent measurements exist on the rehearsal bench.
export const valve = (id: string) => ({
  ...LIVING_VALVE,
  id,
  deviceId: id,
  valueId: `${id}.position`,
  feedbackValueId: `${id}.measured`,
});
const source = (id: string) => ({
  role: 'source',
  id,
  deviceId: id,
  valueId: `${id}.on`,
  feedbackValueId: `${id}.running`,
  feedbackTimeoutS: 90,
  minRunS: 120,
  minOffS: 180,
  maxStartsPerHour: 4,
});
// Each bed's feedback is a flow switch on the well's pump. A Home box at 2.43 or later says so (`measures: 'flow'`);
// an older one can only hold it as the valve's position.
export const bed = (id: string, name: string, flow: boolean) => ({
  ...BEDS_ZONE,
  id,
  name,
  output: { ...BEDS_ZONE.output, deviceId: `${id}-valve`, valueId: `${id}-valve.on` },
  feedback: {
    ...BEDS_ZONE.feedback,
    valueId: `${id}-flow.on`,
    ...(flow ? { measures: 'flow' as const } : {}),
  },
});
export function fixtures(nl: boolean, o: { flow?: boolean } = {}): Record<WorkflowKind, Item[]> {
  const flow = o.flow === true;
  const equipment = [
    LIVING_VALVE,
    valve('bedroom-valve'),
    valve('cool-valve'),
    source('heat-pump'),
    source('chiller'),
    {
      id: 'extract',
      role: 'fan',
      deviceId: 'extract',
      valueId: 'extract.level',
      feedbackValueId: 'extract.speed',
      feedbackTimeoutS: 60,
      tolerancePercent: 5,
    },
  ];
  return {
    climate: [
      ...equipment.map((item) => ({ section: 'equipment', item })),
      {
        section: 'circuit',
        item: { id: 'floor', mode: 'heating', source: 'heat-pump', circulator: null, maxValvesMoving: 2 },
      },
      {
        section: 'circuit',
        item: { id: 'summer', mode: 'cooling', source: 'chiller', circulator: null, maxValvesMoving: 1 },
      },
      { section: 'zone', item: LIVING_ZONE },
      {
        section: 'zone',
        item: {
          ...LIVING_ZONE,
          id: 'bedroom',
          temperatures: ['bedroom-air.temperature'],
          humidity: 'bedroom-air.humidity',
          surface: 'ceiling.temperature',
          heating: { ...LIVING_ZONE.heating, valves: ['bedroom-valve'], comfortC: 18 },
          cooling: {
            circuit: 'summer',
            valves: ['cool-valve'],
            comfortC: 24,
            hysteresisC: 0.6,
            dewMarginC: 3,
          },
        },
      },
      {
        section: 'interlock',
        item: {
          id: 'balcony',
          valueId: 'balcony.open',
          when: { kind: 'open', open: true },
          maxAgeS: 120,
          appliesTo: ['bedroom-valve'],
          effect: 'block',
        },
      },
      {
        section: 'ventilation',
        item: {
          fan: 'extract',
          humidity: ['bedroom-air.humidity'],
          stages: [
            { levelPercent: 25, upPct: 40, downPct: 30 },
            { levelPercent: 70, upPct: 65, downPct: 54 },
          ],
          baseStage: 0,
          stageDwellS: 180,
          outdoor: 'garden-air.temperature',
          frostOutdoorC: 0,
          frostMaxStage: 0,
        },
      },
      {
        section: 'exercise',
        item: { everyDays: 7, at: '12:00', timeZone: 'Europe/Amsterdam', durationS: 120 },
      },
      {
        section: 'settings',
        item: { useWeather: true, sensorMaxAgeS: 300, overrideHoldS: 1800, commandsPerTick: 6 },
      },
    ].map((i) => ClimateSetupItem.parse(i)),
    water: [
      { section: 'supply', item: { ...WELL_SUPPLY, name: nl ? 'Waterput' : 'Well' } },
      ...[
        bed('beds', nl ? 'Bloembedden' : 'Flower beds', flow),
        bed('lawn', nl ? 'Gazon' : 'Lawn', flow),
        bed('herbs', nl ? 'Kruidentuin' : 'Herbs', flow),
      ].map((item) => ({ section: 'zone', item })),
      {
        section: 'program',
        item: {
          id: 'morning',
          name: nl ? 'Vroege ochtend' : 'Early morning',
          enabled: true,
          days: ['mon', 'wed', 'sat'],
          startAt: '06:30',
          catchUpMinutes: 20,
          skipWhenRain: true,
          steps: [
            { zoneId: 'lawn', seconds: 480 },
            { zoneId: 'beds', seconds: 300 },
          ],
        },
      },
      {
        section: 'interlock',
        item: {
          id: 'barrel',
          name: nl ? 'Laag waterpeil' : 'Low water',
          valueId: 'well.low',
          when: { kind: 'on', on: true },
          maxAgeS: 120,
          scope: { zones: [], supplies: ['well'] },
          effect: 'stop',
        },
      },
      {
        section: 'settings',
        item: {
          id: 'garden',
          name: nl ? 'Tuin' : 'Garden',
          timeZone: 'Europe/Amsterdam',
          feedbackTimeoutS: 30,
          stopConfirmS: 60,
          maxActiveZones: 1,
          queueTtlMinutes: 60,
        },
      },
      { section: 'rain', item: { sensor: null, useWeather: true, whenUnknown: 'skip' } },
      {
        section: 'frost',
        item: {
          minOutdoorC: 3,
          localValueId: 'garden-air.temperature',
          localMaxAgeS: 180,
          maxDisagreementC: 4,
          forecastHours: 0,
        },
      },
      { section: 'alerts', item: { minRole: 'admin', breakThroughQuiet: false, rehearsal: 'record' } },
    ].map((i) => WaterSetupItem.parse(i)),
    charging: [
      { section: 'charger', item: DRIVE_CHARGER },
      {
        section: 'charger',
        item: {
          ...DRIVE_CHARGER,
          id: 'garage',
          deviceId: 'garage-socket',
          words: { ...DRIVE_CHARGER.words, current: null, mode: null, state: null },
          limits: {
            ...DRIVE_CHARGER.limits,
            minCurrentA: null,
            maxCurrentA: null,
            nominalCurrentA: 10,
            maxPowerW: 2300,
          },
          payment: null,
          meter: null,
        },
      },
      { section: 'supply', item: HOUSE_SUPPLY },
      {
        section: 'interlock',
        item: {
          id: 'garage-trip',
          chargers: ['garage'],
          valueId: 'garage-breaker.trip',
          blockWhen: { kind: 'on', on: true },
          maxAgeS: 60,
        },
      },
    ].map((i) => ChargingSetupItem.parse(i)),
  };
}

export type Reading = NonNullable<WorkflowInputRow['reading']>;
const temp = (value: number): Reading => ({ kind: 'number', value, unit: '°C' });
const percent = (value: number): Reading => ({ kind: 'number', value, unit: '%' });
export const sensors = new Map<string, Reading>([
  ['living-sensor.temperature', temp(18.5)],
  ['hall-sensor.temperature', temp(19)],
  ['floor-probe.temperature', temp(21)],
  ['living-sensor.humidity', percent(47)],
  ['bedroom-air.temperature', temp(25)],
  ['bedroom-air.humidity', percent(79)],
  ['ceiling.temperature', temp(20)],
  ['garden-air.temperature', temp(6.5)],
  ['balcony.open', { kind: 'open', open: true }],
  ['well.low', { kind: 'on', on: false }],
  ['garage-breaker.trip', { kind: 'on', on: true }],
  ['garden-meter.volume', { kind: 'number', value: 8.21, unit: 'm³' }],
  ['grid.l1-current', { kind: 'number', value: 14, unit: 'A' }],
  ['grid.l2-current', { kind: 'number', value: 9, unit: 'A' }],
  ['grid.l3-current', { kind: 'number', value: 15, unit: 'A' }],
]);

export interface Family {
  kind: WorkflowKind;
  revision: number;
  enabled: boolean;
  items: Item[];
  digest: string;
  holds: WorkflowHoldRow[];
  queue: WaterQueueRow[];
  runs: WaterRunRow[];
  watering?: { seconds: number; program: string | null };
  pumpReady?: number;
  faults: WaterFaultRow[];
  history: WaterHistoryRow[];
  records: WorkflowRehearsalRow[];
  started: number;
  /** What 2.57's circuits and rooms do in the rehearsal. */
  ready: ReadyState;
}
