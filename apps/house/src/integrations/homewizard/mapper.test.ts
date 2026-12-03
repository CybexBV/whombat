import { matchesDoorWords } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { parseHostInput } from './client.js';
import { buildHomeWizardSnapshot, DayTotalsTracker, energyDirection } from './mapper.js';
import {
  normalizeV1Measurement,
  normalizeV1State,
  normalizeV2Batteries,
  normalizeV2Measurement,
  normalizeV2System,
  parseV2ApiSemver,
} from './protocol.js';

const NOW = Date.UTC(2026, 0, 15, 12, 0, 0);

describe('HomeWizard mapping and helpers', () => {
  it('parses IPv4, IPv6, hostnames, schemes, and ports while rejecting invalid inputs', () => {
    expect(parseHostInput('192.0.2.10')).toEqual({ host: '192.0.2.10', port: null, scheme: null });
    expect(parseHostInput('192.0.2.10:8443')).toEqual({ host: '192.0.2.10', port: 8443, scheme: null });
    expect(parseHostInput('http://192.0.2.10/')).toEqual({ host: '192.0.2.10', port: null, scheme: 'http' });
    expect(parseHostInput('https://p1meter.local:443')).toEqual({
      host: 'p1meter.local',
      port: 443,
      scheme: 'https',
    });
    expect(parseHostInput('[2001:db8::10]:8080')).toEqual({
      host: '2001:db8::10',
      port: 8080,
      scheme: null,
    });
    expect(parseHostInput('2001:db8::10')).toEqual({ host: '2001:db8::10', port: null, scheme: null });
    expect(parseHostInput('')).toBeNull();
    expect(parseHostInput('ftp://192.0.2.10')).toBeNull();
    expect(parseHostInput('http://192.0.2.10/api/v1/data')).toBeNull();
    expect(parseHostInput('192.0.2.10:99999')).toBeNull();
  });

  it('tracks today totals across increments, midnight rollover, multi-day gaps, and meter resets', () => {
    const tracker = new DayTotalsTracker();
    const day1Start = new Date(2026, 0, 15, 9, 0, 0).getTime();
    const day1Evening = new Date(2026, 0, 15, 23, 59, 0).getTime();
    const day2Morning = new Date(2026, 0, 16, 0, 5, 0).getTime();
    const day5Morning = new Date(2026, 0, 19, 8, 0, 0).getTime();

    expect(tracker.record('energy_import', 100.0, day1Start)).toBe(0);
    expect(tracker.record('energy_import', 104.325, day1Evening)).toBe(4.325);
    // Across one midnight boundary, the last reading of day 1 is day 2's baseline.
    expect(tracker.record('energy_import', 104.5, day2Morning)).toBe(0.175);
    // Multi-day gap resets baseline to the fresh reading.
    expect(tracker.record('energy_import', 130.0, day5Morning)).toBe(0);
    // Downward counter reset clamps safely to 0.
    expect(tracker.record('energy_import', 10.0, day5Morning + 60_000)).toBe(0);
    expect(tracker.record('energy_import', 10.75, day5Morning + 120_000)).toBe(0.75);
  });

  it('maps energy direction from power sign', () => {
    expect(energyDirection(420)).toBe('import');
    expect(energyDirection(-543)).toBe('export');
    expect(energyDirection(0)).toBe('idle');
  });

  it('maps P1 Meter (3-phase, tariffs, gas, external water/heat, and battery group)', () => {
    const tracker = new DayTotalsTracker();
    const measurement = normalizeV2Measurement({
      protocol_version: 50,
      meter_model: 'ISKRA 2M550T-101',
      tariff: 2,
      energy_import_kwh: 13779.338,
      energy_import_t1_kwh: 10830.511,
      energy_import_t2_kwh: 2948.827,
      energy_export_kwh: 4162.461,
      energy_export_t1_kwh: 1285.951,
      energy_export_t2_kwh: 2876.51,
      power_w: -543,
      power_l1_w: -676,
      power_l2_w: 133,
      power_l3_w: 0,
      voltage_l1_v: 230.5,
      voltage_l2_v: 231.1,
      voltage_l3_v: 229.8,
      current_a: 6,
      current_l1_a: -4,
      current_l2_a: 2,
      current_l3_a: 0,
      frequency_hz: 50.0,
      average_power_15m_w: 123,
      monthly_power_peak_w: 1111,
      external: [
        {
          unique_id: 'gas01',
          type: 'gas_meter',
          timestamp: '2026-01-15T12:00:00',
          value: 2569.646,
          unit: 'm3',
        },
        {
          unique_id: 'wat01',
          type: 'water_meter',
          timestamp: '2026-01-15T12:00:00',
          value: 123.456,
          unit: 'm3',
        },
        {
          unique_id: 'heat01',
          type: 'heat_meter',
          timestamp: '2026-01-15T12:00:00',
          value: 14.2,
          unit: 'GJ',
        },
      ],
    });
    const batteries = normalizeV2Batteries({
      mode: 'zero',
      permissions: ['charge_allowed', 'discharge_allowed'],
      charge_to_full: false,
      battery_count: 2,
      power_w: -404,
      target_power_w: -400,
      max_consumption_w: 1600,
      max_production_w: 800,
    });

    const snap = buildHomeWizardSnapshot({
      serial: '5c2fafaabbcc',
      productType: 'HWE-P1',
      productName: 'P1 Meter',
      apiSemver: parseV2ApiSemver('2.3.0'),
      measurement,
      control: normalizeV2System({ status_led_brightness_pct: 80 }),
      batteries,
      dayTotals: tracker,
      nowMs: NOW,
      stale: false,
      previousStates: new Map(),
      lastIdentifyAt: null,
    });

    expect(snap.device.key).toBe('5c2fafaabbcc');
    expect(snap.device.manufacturer).toBe('HomeWizard');
    expect(snap.device.model).toBe('HWE-P1');

    const primaryKeys = snap.device.capabilities.filter((c) => c.meta.matter === true).map((c) => c.key);
    expect(primaryKeys).toEqual(['power', 'energy_import_today', 'energy_export_today', 'gas_today']);

    expect(snap.states.get('power')).toMatchObject({ powerW: -543, direction: 'export', unit: 'W' });
    expect(snap.states.get('energy_import')).toMatchObject({ energyKwh: 13779.338, direction: 'import' });
    expect(snap.states.get('energy_import_t1')).toMatchObject({ energyKwh: 10830.511 });
    expect(snap.states.get('energy_import_t2')).toMatchObject({ energyKwh: 2948.827 });
    expect(snap.states.get('energy_export_t1')).toMatchObject({ energyKwh: 1285.951 });
    expect(snap.states.get('energy_export_t2')).toMatchObject({ energyKwh: 2876.51 });
    expect(snap.states.get('power_l1')).toMatchObject({ powerW: -676, direction: 'export' });
    expect(snap.states.get('voltage_l2')).toMatchObject({ value: 231.1, unit: 'V' });
    expect(snap.states.get('current_l1')).toMatchObject({ value: -4, unit: 'A' });
    expect(snap.states.get('gas_total')).toMatchObject({ value: 2569.646, unit: 'm³' });
    expect(snap.states.get('water_total')).toMatchObject({ value: 123.456, unit: 'm³' });
    expect(snap.states.get('external_heat01')).toMatchObject({ value: 14.2, unit: 'GJ' });

    const batteryModeCap = snap.device.capabilities.find((c) => c.key === 'battery_mode');
    expect(batteryModeCap).toMatchObject({
      kind: 'button',
      readOnly: false,
      meta: { options: ['zero', 'predictive', 'to_full', 'standby'], matter: false },
    });
    expect(snap.states.get('battery_mode')?.value).toBe('zero');
    expect(snap.states.get('battery_power')).toMatchObject({ powerW: -404, direction: 'export' });
    expect(snap.states.get('battery_count')?.value).toBe(2);

    // 1-phase P1 without explicit total derives sum from t1 + t2.
    const onePhase = normalizeV1Measurement({
      total_power_import_t1_kwh: 100.5,
      total_power_import_t2_kwh: 50.25,
      active_power_w: 320,
      montly_power_peak_w: 2500,
    });
    expect(onePhase.energyImportKwh).toBe(150.75);
    expect(onePhase.monthlyPowerPeakW).toBe(2500);
  });

  it('omits battery group capabilities when battery_count is zero', () => {
    expect(normalizeV2Batteries({ mode: 'zero', battery_count: 0, max_consumption_w: 0 })).toBeNull();
  });

  it('maps 1-phase and 3-phase kWh meters without duplicating single-phase v1 aliases', () => {
    const kwh1 = buildHomeWizardSnapshot({
      serial: 'aabbcc112233',
      productType: 'HWE-KWH1',
      productName: 'kWh Meter 1-Phase',
      apiSemver: null,
      measurement: normalizeV1Measurement({
        total_power_import_kwh: 122.376,
        total_power_import_t1_kwh: 122.376,
        total_power_export_kwh: 579.813,
        total_power_export_t1_kwh: 579.813,
        active_power_w: -45.252,
        active_power_l1_w: -45.252,
        active_voltage_v: 228.472,
        active_current_a: 0.273,
        active_frequency_hz: 50,
      }),
      control: null,
      batteries: null,
      dayTotals: new DayTotalsTracker(),
      nowMs: NOW,
      stale: false,
      previousStates: new Map(),
      lastIdentifyAt: null,
    });

    const kwh1Keys = kwh1.device.capabilities.map((c) => c.key);
    expect(kwh1Keys).not.toContain('power_l1');
    expect(kwh1Keys).not.toContain('energy_import_t1');
    expect(kwh1Keys).toContain('voltage');
    expect(kwh1Keys).toContain('current');

    const kwh3 = buildHomeWizardSnapshot({
      serial: 'aabbcc445566',
      productType: 'SDM630-wifi',
      productName: 'kWh Meter 3-Phase',
      apiSemver: parseV2ApiSemver('2.1.0'),
      measurement: normalizeV2Measurement({
        energy_import_kwh: 2940.101,
        energy_export_kwh: 0,
        power_w: 7100.278,
        power_l1_w: 0,
        power_l2_w: 3547.015,
        power_l3_w: 3553.263,
        voltage_l1_v: 230.751,
        voltage_l2_v: 228.391,
        voltage_l3_v: 229.612,
        current_a: 30.999,
        current_l1_a: 0,
        current_l2_a: 15.521,
        current_l3_a: 15.477,
        power_factor_l1: 1,
        power_factor_l2: 0.999,
        power_factor_l3: 0.997,
        frequency_hz: 49.926,
      }),
      control: null,
      batteries: null,
      dayTotals: new DayTotalsTracker(),
      nowMs: NOW,
      stale: false,
      previousStates: new Map(),
      lastIdentifyAt: null,
    });

    const kwh3Keys = kwh3.device.capabilities.map((c) => c.key);
    expect(kwh3Keys).toEqual(
      expect.arrayContaining([
        'power',
        'energy_import_today',
        'energy_export_today',
        'power_l1',
        'power_l2',
        'power_l3',
        'voltage_l1',
        'voltage_l2',
        'voltage_l3',
        'current_l1',
        'current_l2',
        'current_l3',
      ]),
    );
    expect(kwh3.device.capabilities.find((c) => c.key === 'voltage_l2')?.meta.phase).toBe('L2');
  });

  it('maps Energy Socket with outlet deviceClass, keep_on guard, and scaled brightness', () => {
    const snap = buildHomeWizardSnapshot({
      serial: '112233aabbcc',
      productType: 'HWE-SKT',
      productName: 'Energy Socket',
      apiSemver: null,
      measurement: normalizeV1Measurement({
        total_power_import_kwh: 30.511,
        total_power_import_t1_kwh: 30.511,
        total_power_export_kwh: 0,
        active_power_w: 543.312,
        active_power_l1_w: 543.312,
        active_voltage_v: 231.5,
        active_current_a: 2.346,
        active_frequency_hz: 50,
      }),
      control: normalizeV1State({ power_on: true, switch_lock: false, brightness: 128 }),
      batteries: null,
      dayTotals: new DayTotalsTracker(),
      nowMs: NOW,
      stale: false,
      previousStates: new Map(),
      lastIdentifyAt: null,
    });

    const sw = snap.device.capabilities.find((c) => c.key === 'switch');
    expect(sw).toMatchObject({
      kind: 'switch',
      readOnly: false,
      meta: { deviceClass: 'outlet', matter: true },
    });
    expect(snap.states.get('switch')?.on).toBe(true);
    expect(snap.states.get('keep_on')?.on).toBe(false);
    expect(snap.states.get('led_brightness')?.value).toBe(50);
  });

  it('maps Watermeter and Plug-In Battery and keeps every capability free of door words', () => {
    const water = buildHomeWizardSnapshot({
      serial: '445566778899',
      productType: 'HWE-WTR',
      productName: 'Watermeter',
      apiSemver: null,
      measurement: normalizeV1Measurement({ total_liter_m3: 123.456, active_liter_lpm: 7.2 }),
      control: null,
      batteries: null,
      dayTotals: new DayTotalsTracker(),
      nowMs: NOW,
      stale: false,
      previousStates: new Map(),
      lastIdentifyAt: null,
    });

    expect(water.device.capabilities.filter((c) => c.meta.matter === true).map((c) => c.key)).toEqual([
      'water_flow',
      'water_today',
    ]);
    expect(water.states.get('water_flow')).toMatchObject({ value: 7.2, unit: 'l/min' });
    expect(water.states.get('water_total')).toMatchObject({ value: 123.456, unit: 'm³' });

    const battery = buildHomeWizardSnapshot({
      serial: '998877665544',
      productType: 'HWE-BAT',
      productName: 'Plug-In Battery',
      apiSemver: parseV2ApiSemver('2.0.1'),
      measurement: normalizeV2Measurement({
        energy_import_kwh: 120.5,
        energy_export_kwh: 110.25,
        power_w: 800,
        voltage_v: 230,
        current_a: 3.48,
        frequency_hz: 50,
        state_of_charge_pct: 64,
        cycles: 42,
      }),
      control: normalizeV2System({ status_led_brightness_pct: 50 }),
      batteries: null,
      dayTotals: new DayTotalsTracker(),
      nowMs: NOW,
      stale: false,
      previousStates: new Map(),
      lastIdentifyAt: null,
    });

    expect(battery.device.capabilities.filter((c) => c.meta.matter === true).map((c) => c.key)).toEqual([
      'power',
      'state_of_charge',
      'energy_import_today',
      'energy_export_today',
    ]);
    expect(battery.states.get('power')).toMatchObject({ powerW: 800, direction: 'import' });
    expect(battery.states.get('state_of_charge')).toMatchObject({ value: 64, unit: '%' });
    expect(battery.states.get('cycles')?.value).toBe(42);

    // None of the HomeWizard capabilities or device names may accidentally match House door words.
    const socket = buildHomeWizardSnapshot({
      serial: '112233aabbcc',
      productType: 'HWE-SKT',
      productName: 'Energy Socket',
      apiSemver: null,
      measurement: normalizeV1Measurement({ active_power_w: 10, total_power_import_kwh: 1 }),
      control: normalizeV1State({ power_on: true, switch_lock: true, brightness: 255 }),
      batteries: null,
      dayTotals: new DayTotalsTracker(),
      nowMs: NOW,
      stale: false,
      previousStates: new Map(),
      lastIdentifyAt: null,
    });

    for (const snap of [water, battery, socket]) {
      expect(matchesDoorWords(snap.device.name)).toBe(false);
      for (const cap of snap.device.capabilities) {
        expect(matchesDoorWords(cap.key, cap.name)).toBe(false);
      }
    }
  });
});
