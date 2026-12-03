import { describe, expect, it } from 'vitest';
import { utf8ByteLength } from '../text/utf8.js';
import {
  aggregateHouseEnergy,
  buildEnergyPeriodSpec,
  classifyEnergyCapability,
  detectVictronFlowPowerFallback,
  type EnergyCapabilityCandidate,
  type EnergyRow,
  energyGroupFormat,
  selectEnergyCapabilities,
} from './history-energy.js';

const AMS = 'Europe/Amsterdam';

function cand(
  over: Partial<EnergyCapabilityCandidate> & { capabilityId: string },
): EnergyCapabilityCandidate {
  return {
    deviceId: `dev_${over.capabilityId}`,
    deviceName: 'Plug',
    devicePlacement: 'room',
    roomId: null,
    roomName: null,
    capName: 'Energy',
    externalId: over.capabilityId,
    entityId: null,
    deviceClass: 'energy',
    statKind: 'total',
    canonicalUnit: 'kWh',
    visibleToViewer: true,
    ...over,
  };
}

const row = (capabilityId: string, at: number | string, change: number): EnergyRow => ({
  capabilityId,
  bucketStartMs: typeof at === 'number' ? at : null,
  labelKey: typeof at === 'string' ? at : null,
  change,
  positiveMeanSum: null,
  negativeMeanSum: null,
});

describe('energy periods in the house’s time zone', () => {
  it('cuts a day into its local hours, also on the days the clocks change', () => {
    const day = buildEnergyPeriodSpec('day', '2026-11-02', AMS);
    expect(day?.buckets).toHaveLength(24);
    expect(day && new Date(day.rangeStartMs).toISOString()).toBe('2026-11-01T23:00:00.000Z');
    expect(day?.buckets[0]?.labelKey).toBe('2026-11-02T00');
    expect(buildEnergyPeriodSpec('day', '2026-03-29', AMS)?.buckets).toHaveLength(23);
    expect(buildEnergyPeriodSpec('day', '2026-10-25', AMS)?.buckets).toHaveLength(25);
  });

  it('makes a week Monday to Sunday, a month its days and a year its months', () => {
    const week = buildEnergyPeriodSpec('week', '2026-11-05', AMS);
    expect(week?.buckets.map((b) => b.labelKey)).toEqual([
      '2026-11-02',
      '2026-11-03',
      '2026-11-04',
      '2026-11-05',
      '2026-11-06',
      '2026-11-07',
      '2026-11-08',
    ]);
    expect(buildEnergyPeriodSpec('month', '2028-02-10', AMS)?.buckets).toHaveLength(29);
    const year = buildEnergyPeriodSpec('year', '2026-06-01', AMS);
    expect(year?.buckets.map((b) => b.labelKey).at(-1)).toBe('2026-12');
    expect(year?.bucketResolution).toBe('month');
    expect(energyGroupFormat('month')).toBe('YYYY-MM');
    expect(energyGroupFormat('hour')).toBeNull();
  });

  it('defaults to today in the house’s zone and refuses a date that doesn’t exist', () => {
    const lateUtc = new Date('2026-11-02T23:30:00Z'); // already 3 November in Amsterdam
    expect(buildEnergyPeriodSpec('day', undefined, AMS, lateUtc)?.date).toBe('2026-11-03');
    expect(buildEnergyPeriodSpec('day', '2026-02-30', AMS)).toBeNull();
    expect(buildEnergyPeriodSpec('day', '2026-11-02', 'Not/AZone')?.timeZone).toBe('UTC');
  });
});

describe('what each energy counter is', () => {
  it('knows grid, solar, battery and devices', () => {
    expect(
      classifyEnergyCapability(cand({ capabilityId: 'a', deviceName: 'P1 meter', capName: 'Energy import' })),
    ).toBe('grid_in');
    expect(
      classifyEnergyCapability(cand({ capabilityId: 'b', deviceName: 'P1 meter', capName: 'Energy export' })),
    ).toBe('grid_out');
    expect(
      classifyEnergyCapability(cand({ capabilityId: 'c', deviceNameKey: 'solar_charger', capName: 'Yield' })),
    ).toBe('solar');
    expect(
      classifyEnergyCapability(
        cand({ capabilityId: 'd', deviceNameKey: 'battery', capNameKey: 'energy_out' }),
      ),
    ).toBe('battery_out');
    expect(classifyEnergyCapability(cand({ capabilityId: 'e', deviceName: 'Washing machine' }))).toBe(
      'device',
    );
    expect(
      classifyEnergyCapability(cand({ capabilityId: 'f', statKind: 'measurement', canonicalUnit: 'W' })),
    ).toBeNull();
  });

  it('never counts one meter twice: the total wins over its phases and tariffs', () => {
    const p1 = { deviceId: 'dev_p1', deviceName: 'P1 meter' };
    const selected = selectEnergyCapabilities([
      cand({ ...p1, capabilityId: 'tot', capName: 'Energy import' }),
      cand({ ...p1, capabilityId: 't1', capName: 'Energy import tariff 1' }),
      cand({ ...p1, capabilityId: 't2', capName: 'Energy import tariff 2' }),
      cand({ ...p1, capabilityId: 'l1', capName: 'Energy import', capPhase: 'L1' }),
      cand({ deviceId: 'dev_plug', capabilityId: 'plug_total', deviceName: 'Dryer', capName: 'Energy' }),
      cand({
        deviceId: 'dev_plug',
        capabilityId: 'plug_today',
        deviceName: 'Dryer',
        capName: 'Energy today',
      }),
    ]);
    expect(selected.map((c) => c.capabilityId).sort()).toEqual(['plug_total', 'tot']);
  });

  it('finds Victron’s power flows for houses without counters', () => {
    const found = detectVictronFlowPowerFallback([
      cand({
        capabilityId: 'g',
        externalId: 'victron:flow:grid',
        statKind: 'measurement',
        canonicalUnit: 'W',
      }),
      cand({
        capabilityId: 'h',
        externalId: 'victron:flow:home',
        statKind: 'measurement',
        canonicalUnit: 'W',
      }),
    ]);
    expect(found).toEqual([{ capabilityId: 'g', flowKind: 'grid' }]);
  });
});

describe('the house’s energy figures', () => {
  const spec = buildEnergyPeriodSpec('day', '2026-11-02', 'UTC');
  if (!spec) throw new Error('spec');
  const h = (i: number) => spec.rangeStartMs + i * 3_600_000;
  const selected = selectEnergyCapabilities([
    cand({ capabilityId: 'gin', deviceId: 'p1', deviceName: 'P1 meter', capName: 'Energy import' }),
    cand({ capabilityId: 'gout', deviceId: 'p1', deviceName: 'P1 meter', capName: 'Energy export' }),
    cand({ capabilityId: 'pv', deviceId: 'inv', deviceName: 'Solar inverter', capName: 'Energy' }),
    cand({
      capabilityId: 'dryer',
      deviceId: 'dryer',
      deviceName: 'Dryer',
      roomId: 'hrm_a',
      roomName: 'Utility',
    }),
    cand({ capabilityId: 'secret', deviceId: 'safe', deviceName: 'Server rack', visibleToViewer: false }),
  ]);
  const rows = [
    row('gin', h(7), 1.2),
    row('gin', h(19), 2.8),
    row('gout', h(12), 1.5),
    row('pv', h(11), 2),
    row('pv', h(12), 2.5),
    row('dryer', h(19), 1.8),
    row('secret', h(19), 0.6),
  ];

  it('adds up grid, solar and what the house used', () => {
    const res = aggregateHouseEnergy({
      houseId: 'hse_a',
      spec,
      hasHouseFlow: true,
      selected,
      rows,
      offset: 0,
      limit: 25,
    });
    expect(res.totals).toMatchObject({ gridInKwh: 4, gridOutKwh: 1.5, solarKwh: 4.5, homeKwh: 7 });
    expect(res.totals.selfSufficiencyPct).toBeCloseTo((3 / 7) * 100, 1);
    expect(res.buckets[19]?.gridInKwh).toBe(2.8);
    expect(res.buckets[3]?.gridInKwh).toBeNull();
    expect(res.devices.map((d) => d.capabilityId)).toEqual(['dryer']);
    expect(res.devices[0]?.sharePct).toBeCloseTo((1.8 / 7) * 100, 1);
  });

  it('hides the house’s flows from a member without technical, and devices they can’t see', () => {
    const res = aggregateHouseEnergy({
      houseId: 'hse_a',
      spec,
      hasHouseFlow: false,
      selected,
      rows,
      offset: 0,
      limit: 25,
    });
    expect(res.hasHouseFlow).toBe(false);
    expect(res.totals).toEqual({
      gridInKwh: null,
      gridOutKwh: null,
      solarKwh: null,
      batteryInKwh: null,
      batteryOutKwh: null,
      homeKwh: null,
      selfSufficiencyPct: null,
    });
    expect(res.buckets.every((b) => b.gridInKwh === null && b.solarKwh === null)).toBe(true);
    expect(res.devices.map((d) => d.deviceId)).toEqual(['dryer']);
  });

  it('places grouped rows by their local day', () => {
    const week = buildEnergyPeriodSpec('week', '2026-11-04', AMS);
    if (!week) throw new Error('week');
    const res = aggregateHouseEnergy({
      houseId: 'hse_a',
      spec: week,
      hasHouseFlow: true,
      selected,
      rows: [row('gin', '2026-11-03', 9), row('gin', '2026-10-01', 99)],
      offset: 0,
      limit: 25,
    });
    expect(res.buckets.map((b) => b.gridInKwh)).toEqual([null, 9, null, null, null, null, null]);
    expect(res.totals.gridInKwh).toBe(9);
  });

  it('falls back to Victron’s hourly mean power for a flow without a counter', () => {
    const fallbacks = [{ capabilityId: 'vgrid', flowKind: 'grid' as const }];
    const res = aggregateHouseEnergy({
      houseId: 'hse_a',
      spec,
      hasHouseFlow: true,
      selected: [],
      powerFallbacks: fallbacks,
      rows: [{ ...row('vgrid', h(8), 0), change: null, positiveMeanSum: 3000, negativeMeanSum: -500 }],
      offset: 0,
      limit: 25,
    });
    expect(res.totals.gridInKwh).toBe(3);
    expect(res.totals.gridOutKwh).toBe(0.5);
  });

  it('pages devices and keeps every page under its byte budget', () => {
    const many = Array.from({ length: 60 }, (_, i) =>
      cand({ capabilityId: `plug${i}`, deviceId: `plug${i}`, deviceName: `Plug ${'x'.repeat(100)} ${i}` }),
    );
    const sel = selectEnergyCapabilities(many);
    const devRows = many.map((c, i) => row(c.capabilityId, h(i % 24), 1 + i / 100));
    const first = aggregateHouseEnergy({
      houseId: 'hse_a',
      spec,
      hasHouseFlow: true,
      selected: sel,
      rows: devRows,
      offset: 0,
      limit: 25,
    });
    expect(first.totalDevices).toBe(60);
    expect(first.devices).toHaveLength(25);
    expect(first.nextCursor).toBe('25');
    const small = aggregateHouseEnergy({
      houseId: 'hse_a',
      spec,
      hasHouseFlow: true,
      selected: sel,
      rows: devRows,
      offset: 0,
      limit: 50,
      maxBytes: 6_000,
    });
    expect(utf8ByteLength(JSON.stringify(small))).toBeLessThanOrEqual(6_000);
    expect(small.nextCursor).toBe(String(small.devices.length));
  });
});
