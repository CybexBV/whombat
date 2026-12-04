import { classifyCapability, HouseNameKey, matchesDoorWords } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { parseHostInput } from './client.js';
import {
  batteryModeOptions,
  buildBatteryModePatch,
  buildHomeWizardSnapshot,
  ENERGY_IDLE_THRESHOLD_W,
  energyDirection,
} from './mapper.js';
import {
  normalizeV1Measurement,
  normalizeV1State,
  normalizeV2Batteries,
  normalizeV2Measurement,
  normalizeV2System,
  parseV2ApiSemver,
  resolveBatteryMode,
} from './protocol.js';

const NOW = Date.UTC(2026, 0, 15, 12, 0, 0);

function must<T>(value: T | undefined, label: string): T {
  if (value === undefined) throw new Error(`Expected ${label} to be defined`);
  return value;
}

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

  it('uses a ±15 W idle band for energy direction', () => {
    expect(ENERGY_IDLE_THRESHOLD_W).toBe(15);
    expect(energyDirection(16)).toBe('import');
    expect(energyDirection(15)).toBe('idle');
    expect(energyDirection(0)).toBe('idle');
    expect(energyDirection(-15)).toBe('idle');
    expect(energyDirection(-16)).toBe('export');
  });

  it('supports all six battery modes on API 2.3+, five on 2.2, and three legacy modes on 2.1', () => {
    const v21 = parseV2ApiSemver('2.1.0');
    const v22 = parseV2ApiSemver('2.2.0');
    const v23 = parseV2ApiSemver('2.3.0');

    expect(batteryModeOptions(v21)).toEqual(['zero', 'standby', 'to_full']);
    expect(batteryModeOptions(v22)).toEqual([
      'zero',
      'zero_charge_only',
      'zero_discharge_only',
      'standby',
      'to_full',
    ]);
    expect(batteryModeOptions(v23)).toEqual([
      'zero',
      'zero_charge_only',
      'zero_discharge_only',
      'standby',
      'to_full',
      'predictive',
    ]);

    // Reading back effective mode from permissions and charge_to_full.
    expect(resolveBatteryMode({ mode: 'zero', permissions: ['charge_allowed', 'discharge_allowed'] })).toBe(
      'zero',
    );
    expect(resolveBatteryMode({ mode: 'zero', permissions: ['charge_allowed'] })).toBe('zero_charge_only');
    expect(resolveBatteryMode({ mode: 'zero', permissions: ['discharge_allowed'] })).toBe(
      'zero_discharge_only',
    );
    expect(resolveBatteryMode({ mode: 'zero', permissions: [] })).toBe('standby');
    expect(resolveBatteryMode({ mode: 'zero', charge_to_full: true, permissions: [] })).toBe('to_full');
    expect(resolveBatteryMode({ mode: 'predictive', charge_to_full: false })).toBe('predictive');

    // Writing patches per API version.
    const bat23 = { mode: 'zero', permissions: ['charge_allowed', 'discharge_allowed'], chargeToFull: false };
    expect(buildBatteryModePatch('zero', v23, bat23)).toEqual({
      mode: 'zero',
      permissions: ['charge_allowed', 'discharge_allowed'],
      charge_to_full: false,
    });
    expect(buildBatteryModePatch('zero_charge_only', v23, bat23)).toEqual({
      mode: 'zero',
      permissions: ['charge_allowed'],
      charge_to_full: false,
    });
    expect(buildBatteryModePatch('zero_discharge_only', v23, bat23)).toEqual({
      mode: 'zero',
      permissions: ['discharge_allowed'],
      charge_to_full: false,
    });
    expect(buildBatteryModePatch('standby', v23, bat23)).toEqual({
      mode: 'zero',
      permissions: [],
      charge_to_full: false,
    });
    expect(buildBatteryModePatch('to_full', v23, bat23)).toEqual({ charge_to_full: true });
    expect(buildBatteryModePatch('predictive', v23, bat23)).toEqual({
      mode: 'predictive',
      charge_to_full: false,
    });

    const bat22 = { mode: 'zero', permissions: ['charge_allowed', 'discharge_allowed'] };
    expect(buildBatteryModePatch('standby', v22, bat22)).toEqual({ mode: 'zero', permissions: [] });
    expect(buildBatteryModePatch('zero_charge_only', v22, bat22)).toEqual({
      mode: 'zero',
      permissions: ['charge_allowed'],
    });
    expect(buildBatteryModePatch('to_full', v22, bat22)).toEqual({ mode: 'to_full' });

    const bat21 = { mode: 'zero' };
    expect(buildBatteryModePatch('standby', v21, bat21)).toEqual({ mode: 'standby' });
    expect(buildBatteryModePatch('to_full', v21, bat21)).toEqual({ mode: 'to_full' });
    expect(buildBatteryModePatch('zero', v21, bat21)).toEqual({ mode: 'zero' });
  });

  it('maps P1 Meter lifetime totals and splits external gas, water, and heat meters into separate devices', () => {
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
          unique_id: 'GAS01',
          type: 'gas_meter',
          timestamp: '2026-01-15T12:00:00',
          value: 2569.646,
          unit: 'm3',
        },
        {
          unique_id: 'WAT01',
          type: 'water_meter',
          timestamp: '2026-01-15T12:00:00',
          value: 123.456,
          unit: 'm3',
        },
        {
          unique_id: 'HEAT01',
          type: 'heat_meter',
          timestamp: '2026-01-15T12:00:00',
          value: 14.2,
          unit: 'GJ',
        },
      ],
    });
    const batteries = normalizeV2Batteries({
      mode: 'zero',
      permissions: ['charge_allowed'],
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
      hasSocketExport: false,
      suggestedRoom: 'Utility room',
      nowMs: NOW,
      stale: false,
      previousStates: new Map(),
      lastIdentifyAt: null,
    });

    // Primary P1 meter plus 3 separate external devices keyed by their unique_id.
    expect(snap.devices.map((d) => d.key)).toEqual(['5c2fafaabbcc', 'gas01', 'wat01', 'heat01']);

    const p1 = must(snap.devices[0], 'p1 device');
    expect(p1.manufacturer).toBe('HomeWizard');
    expect(p1.model).toBe('HWE-P1');
    const primaryKeys = p1.capabilities.filter((c) => c.meta.matter === true).map((c) => c.key);
    expect(primaryKeys).toEqual(['power', 'energy_import', 'energy_export']);

    const p1States = must(snap.states.get('5c2fafaabbcc'), 'p1 states');
    expect(p1States.get('power')).toMatchObject({ powerW: -543, direction: 'export', unit: 'W' });
    expect(p1States.get('energy_import')).toMatchObject({ energyKwh: 13779.338, direction: 'import' });
    expect(p1States.get('energy_export')).toMatchObject({ energyKwh: 4162.461, direction: 'export' });
    expect(p1States.get('energy_import_t1')).toMatchObject({ energyKwh: 10830.511 });
    expect(p1States.get('energy_import_t2')).toMatchObject({ energyKwh: 2948.827 });
    expect(p1States.get('power_l1')).toMatchObject({ powerW: -676, direction: 'export' });
    expect(p1States.get('voltage_l2')).toMatchObject({ value: 231.1, unit: 'V' });
    expect(p1States.get('current_l1')).toMatchObject({ value: -4, unit: 'A' });
    expect(p1States.get('battery_mode')?.value).toBe('zero_charge_only');
    expect(p1States.get('battery_power')).toMatchObject({ powerW: -404, direction: 'export' });
    expect(p1States.get('battery_count')?.value).toBe(2);

    // External devices inherit the P1's suggestedRoom and expose their reading with `matter: true`.
    const gasDev = must(
      snap.devices.find((d) => d.key === 'gas01'),
      'gas device',
    );
    expect(gasDev.suggestedRoom).toBe('Utility room');
    expect(gasDev.capabilities).toEqual([
      {
        key: 'gas',
        kind: 'sensor',
        name: 'Gas',
        readOnly: true,
        meta: { deviceClass: 'gas', unit: 'm³', matter: true, nameKey: 'gas' },
        haUniqueIds: ['homewizard_gas_meter_GAS01'],
      },
    ]);
    expect(snap.states.get('gas01')?.get('gas')).toMatchObject({ value: 2569.646, unit: 'm³' });

    const waterDev = must(
      snap.devices.find((d) => d.key === 'wat01'),
      'water device',
    );
    expect(waterDev.suggestedRoom).toBe('Utility room');
    expect(waterDev.capabilities[0]?.meta).toMatchObject({
      deviceClass: 'water',
      unit: 'm³',
      matter: true,
      nameKey: 'water',
    });
    expect(snap.states.get('wat01')?.get('water')).toMatchObject({ value: 123.456, unit: 'm³' });

    const heatDev = must(
      snap.devices.find((d) => d.key === 'heat01'),
      'heat device',
    );
    expect(heatDev.suggestedRoom).toBe('Utility room');
    expect(snap.states.get('heat01')?.get('heat')).toMatchObject({ value: 14.2, unit: 'GJ' });

    // v1 legacy gas fields (without external[]) also produce an external gas device keyed by gas_unique_id.
    const v1Gas = normalizeV1Measurement(
      {
        total_power_import_t1_kwh: 100.5,
        total_power_import_t2_kwh: 50.25,
        active_power_w: 320,
        montly_power_peak_w: 2500,
        total_gas_m3: 88.4,
        gas_unique_id: 'FFEEDDCC0011',
      },
      '5c2fafaabbcc',
    );
    expect(v1Gas.energyImportKwh).toBe(150.75);
    expect(v1Gas.monthlyPowerPeakW).toBe(2500);
    expect(v1Gas.externalMeters).toEqual([
      { uniqueId: 'FFEEDDCC0011', type: 'gas_meter', value: 88.4, unit: 'm³' },
    ]);
  });

  it('classifies battery_mode, led_brightness, and keep_on as owner-only settings and socket switch as everyday', () => {
    const p1Snap = buildHomeWizardSnapshot({
      serial: '5c2fafaabbcc',
      productType: 'HWE-P1',
      productName: 'P1 Meter',
      apiSemver: parseV2ApiSemver('2.3.0'),
      measurement: normalizeV2Measurement({ power_w: 100, energy_import_kwh: 10 }),
      control: normalizeV2System({ status_led_brightness_pct: 60 }),
      batteries: normalizeV2Batteries({
        mode: 'zero',
        permissions: ['charge_allowed', 'discharge_allowed'],
        battery_count: 1,
        max_consumption_w: 800,
      }),
      hasSocketExport: false,
      nowMs: NOW,
      stale: false,
      previousStates: new Map(),
      lastIdentifyAt: null,
    });

    const sktSnap = buildHomeWizardSnapshot({
      serial: '112233aabbcc',
      productType: 'HWE-SKT',
      productName: 'Energy Socket',
      apiSemver: null,
      measurement: normalizeV1Measurement({
        active_power_w: 120,
        total_power_import_kwh: 30.5,
        total_power_export_kwh: 0,
      }),
      control: normalizeV1State({ power_on: true, switch_lock: false, brightness: 128 }),
      batteries: null,
      hasSocketExport: false,
      nowMs: NOW,
      stale: false,
      previousStates: new Map(),
      lastIdentifyAt: null,
    });

    const p1Dev = must(p1Snap.devices[0], 'p1 device');
    const sktDev = must(sktSnap.devices[0], 'socket device');
    const batMode = must(
      p1Dev.capabilities.find((c) => c.key === 'battery_mode'),
      'battery_mode cap',
    );
    const ledBright = must(
      p1Dev.capabilities.find((c) => c.key === 'led_brightness'),
      'led_brightness cap',
    );
    const keepOn = must(
      sktDev.capabilities.find((c) => c.key === 'keep_on'),
      'keep_on cap',
    );
    const identify = must(
      sktDev.capabilities.find((c) => c.key === 'identify'),
      'identify cap',
    );
    const outlet = must(
      sktDev.capabilities.find((c) => c.key === 'switch'),
      'switch cap',
    );

    expect(batMode.meta.haDomain).toBe('select');
    expect(batMode.meta.nameKey).toBe('battery_mode');
    expect(batMode.name).toBe('Battery mode');
    expect(ledBright.meta.haDomain).toBe('number');
    expect(ledBright.name).toBe('Status light brightness');
    expect(keepOn.meta.haDomain).toBe('input_boolean');
    expect(keepOn.kind).toBe('switch');
    expect(sktSnap.states.get('112233aabbcc')?.get('keep_on')).toMatchObject({ available: true, on: false });
    expect(identify.meta.haDomain).toBe('input_button');
    expect(outlet.meta.haDomain).toBeUndefined();

    // Every setting and diagnostic stays strictly owner-only with `needsClass: false`, even when the device is everyday.
    for (const cap of [batMode, ledBright, keepOn, identify]) {
      for (const ownerSetClass of [false, true]) {
        const cls = classifyCapability({
          kind: cap.kind,
          engine: 'native',
          placement: 'room',
          deviceClass: 'everyday',
          ownerSetClass,
          entityDeviceClass: cap.meta.deviceClass ?? null,
          haDomain: cap.meta.haDomain ?? null,
          name: cap.name,
          readOnly: cap.readOnly,
        });
        expect(cls).toMatchObject({
          seenWith: 'owner',
          actedWith: 'owner',
          needsClass: false,
          doorKind: null,
        });
      }
    }

    // The socket outlet itself stays an everyday control for members with `use`.
    const outletCls = classifyCapability({
      kind: outlet.kind,
      engine: 'native',
      placement: 'room',
      deviceClass: 'everyday',
      ownerSetClass: false,
      entityDeviceClass: outlet.meta.deviceClass ?? null,
      haDomain: outlet.meta.haDomain ?? null,
      name: outlet.name,
      readOnly: outlet.readOnly,
    });
    expect(outletCls).toMatchObject({ seenWith: 'see', actedWith: 'use', needsClass: false });
  });

  it('hides socket export while always 0 and exposes it once non-zero export is observed', () => {
    const zeroExport = buildHomeWizardSnapshot({
      serial: '112233aabbcc',
      productType: 'HWE-SKT',
      productName: 'Energy Socket',
      apiSemver: null,
      measurement: normalizeV1Measurement({
        active_power_w: 80,
        total_power_import_kwh: 30.5,
        total_power_export_kwh: 0,
      }),
      control: normalizeV1State({ power_on: true, switch_lock: false, brightness: 255 }),
      batteries: null,
      hasSocketExport: false,
      nowMs: NOW,
      stale: false,
      previousStates: new Map(),
      lastIdentifyAt: null,
    });
    expect(zeroExport.devices[0]?.capabilities.some((c) => c.key === 'energy_export')).toBe(false);

    const withExport = buildHomeWizardSnapshot({
      serial: '112233aabbcc',
      productType: 'HWE-SKT',
      productName: 'Energy Socket',
      apiSemver: null,
      measurement: normalizeV1Measurement({
        active_power_w: -250,
        total_power_import_kwh: 30.5,
        total_power_export_kwh: 12.4,
      }),
      control: normalizeV1State({ power_on: true, switch_lock: false, brightness: 255 }),
      batteries: null,
      hasSocketExport: true,
      nowMs: NOW,
      stale: false,
      previousStates: new Map(),
      lastIdentifyAt: null,
    });
    const exportCap = withExport.devices[0]?.capabilities.find((c) => c.key === 'energy_export');
    expect(exportCap?.meta.matter).toBe(true);
    expect(withExport.states.get('112233aabbcc')?.get('energy_export')?.energyKwh).toBe(12.4);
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
      hasSocketExport: false,
      nowMs: NOW,
      stale: false,
      previousStates: new Map(),
      lastIdentifyAt: null,
    });

    const kwh1Dev = must(kwh1.devices[0], 'kwh1 device');
    const kwh1Keys = kwh1Dev.capabilities.map((c) => c.key);
    expect(kwh1Keys).not.toContain('power_l1');
    expect(kwh1Keys).not.toContain('energy_import_t1');
    expect(kwh1Dev.capabilities.filter((c) => c.meta.matter === true).map((c) => c.key)).toEqual([
      'power',
      'energy_import',
      'energy_export',
    ]);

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
      hasSocketExport: false,
      nowMs: NOW,
      stale: false,
      previousStates: new Map(),
      lastIdentifyAt: null,
    });

    const kwh3Dev = must(kwh3.devices[0], 'kwh3 device');
    const kwh3Keys = kwh3Dev.capabilities.map((c) => c.key);
    expect(kwh3Keys).toEqual(
      expect.arrayContaining([
        'power',
        'energy_import',
        'energy_export',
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
    expect(kwh3Dev.capabilities.find((c) => c.key === 'voltage_l2')?.meta.phase).toBe('L2');
  });

  it('maps Watermeter (`volume_flow_rate`) and Plug-In Battery, sets valid nameKey on every capability, and avoids door words', () => {
    const water = buildHomeWizardSnapshot({
      serial: '445566778899',
      productType: 'HWE-WTR',
      productName: 'Watermeter',
      apiSemver: null,
      measurement: normalizeV1Measurement({ total_liter_m3: 123.456, active_liter_lpm: 7.2 }),
      control: null,
      batteries: null,
      hasSocketExport: false,
      nowMs: NOW,
      stale: false,
      previousStates: new Map(),
      lastIdentifyAt: null,
    });

    const waterDev = must(water.devices[0], 'watermeter device');
    expect(waterDev.capabilities.filter((c) => c.meta.matter === true).map((c) => c.key)).toEqual([
      'water_flow',
      'water_total',
    ]);
    expect(waterDev.capabilities.find((c) => c.key === 'water_flow')?.meta).toMatchObject({
      deviceClass: 'volume_flow_rate',
      unit: 'l/min',
      nameKey: 'flow',
    });
    expect(water.states.get('445566778899')?.get('water_total')).toMatchObject({
      value: 123.456,
      unit: 'm³',
    });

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
      hasSocketExport: false,
      nowMs: NOW,
      stale: false,
      previousStates: new Map(),
      lastIdentifyAt: null,
    });

    const batteryDev = must(battery.devices[0], 'battery device');
    expect(batteryDev.capabilities.filter((c) => c.meta.matter === true).map((c) => c.key)).toEqual([
      'power',
      'state_of_charge',
      'energy_import',
      'energy_export',
    ]);
    expect(battery.states.get('998877665544')?.get('power')).toMatchObject({
      powerW: 800,
      direction: 'import',
    });
    expect(battery.states.get('998877665544')?.get('state_of_charge')).toMatchObject({
      value: 64,
      unit: '%',
    });
    expect(battery.states.get('998877665544')?.get('cycles')?.value).toBe(42);

    const socket = buildHomeWizardSnapshot({
      serial: '112233aabbcc',
      productType: 'HWE-SKT',
      productName: 'Energy Socket',
      apiSemver: null,
      measurement: normalizeV1Measurement({
        active_power_w: 25,
        total_power_import_kwh: 1,
        total_power_export_kwh: 0.5,
        active_voltage_v: 230,
        active_current_a: 0.2,
        active_frequency_hz: 50,
        active_power_factor: 0.9,
        active_apparent_power_va: 28,
        active_reactive_power_var: 5,
      }),
      control: normalizeV1State({ power_on: true, switch_lock: true, brightness: 255 }),
      batteries: null,
      hasSocketExport: true,
      nowMs: NOW,
      stale: false,
      previousStates: new Map(),
      lastIdentifyAt: null,
    });

    // Every emitted capability carries a valid `HouseNameKey`, and no name/key triggers door words.
    for (const snap of [water, battery, socket]) {
      for (const dev of snap.devices) {
        expect(matchesDoorWords(dev.name)).toBe(false);
        for (const cap of dev.capabilities) {
          expect(matchesDoorWords(cap.key, cap.name)).toBe(false);
          expect(HouseNameKey.safeParse(cap.meta.nameKey).success).toBe(true);
        }
      }
    }
  });

  it('keeps previously seen capabilities and external meters (marked unavailable) when briefly omitted', () => {
    const snap1 = buildHomeWizardSnapshot({
      serial: '5c2fafaabbcc',
      productType: 'HWE-P1',
      productName: 'P1 Meter',
      apiSemver: parseV2ApiSemver('2.3.0'),
      measurement: normalizeV2Measurement({
        power_w: 350,
        energy_import_kwh: 100,
        voltage_l1_v: 230.5,
        external: [
          { unique_id: 'GAS01', type: 'gas_meter', value: 400.2, unit: 'm3' },
          { unique_id: 'WAT01', type: 'water_meter', value: 55.1, unit: 'm3' },
        ],
      }),
      control: normalizeV2System({ status_led_brightness_pct: 70 }),
      batteries: normalizeV2Batteries({
        mode: 'zero',
        permissions: ['charge_allowed', 'discharge_allowed'],
        battery_count: 1,
        power_w: -250,
        max_consumption_w: 800,
      }),
      hasSocketExport: false,
      suggestedRoom: 'Hallway',
      nowMs: NOW,
      stale: false,
      previousStates: new Map(),
      lastIdentifyAt: null,
    });

    expect(snap1.devices.map((d) => d.key)).toEqual(['5c2fafaabbcc', 'gas01', 'wat01']);

    // Next reading omits voltage_l1_v, battery_power, led_brightness, and both external meters.
    const snap2 = buildHomeWizardSnapshot({
      serial: '5c2fafaabbcc',
      productType: 'HWE-P1',
      productName: 'P1 Meter',
      apiSemver: parseV2ApiSemver('2.3.0'),
      measurement: normalizeV2Measurement({
        power_w: 380,
        energy_import_kwh: 100.1,
        external: [],
      }),
      control: {},
      batteries: normalizeV2Batteries({
        mode: 'zero',
        permissions: ['charge_allowed', 'discharge_allowed'],
        battery_count: 1,
        max_consumption_w: 800,
      }),
      hasSocketExport: false,
      suggestedRoom: 'Hallway',
      nowMs: NOW + 5_000,
      stale: false,
      previousDevices: snap1.devices,
      previousStates: snap1.states,
      lastIdentifyAt: null,
    });

    // Exact same device list & signature (no drops, no reordering).
    expect(snap2.devices.map((d) => d.key)).toEqual(['5c2fafaabbcc', 'gas01', 'wat01']);
    expect(snap2.signature).toBe(snap1.signature);
    expect(snap2.states.get('5c2fafaabbcc')?.get('power')).toMatchObject({ available: true, powerW: 380 });
    expect(snap2.states.get('5c2fafaabbcc')?.get('voltage_l1')).toMatchObject({
      available: false,
      stale: false,
    });
    expect(snap2.states.get('5c2fafaabbcc')?.get('battery_power')).toMatchObject({ available: false });
    expect(snap2.states.get('5c2fafaabbcc')?.get('led_brightness')).toMatchObject({ available: false });
    expect(snap2.states.get('gas01')?.get('gas')).toMatchObject({ available: false, stale: false });
    expect(snap2.states.get('wat01')?.get('water')).toMatchObject({ available: false, stale: false });

    // When fields and gas01 return, they flip back to available without changing device order/signature.
    const snap3 = buildHomeWizardSnapshot({
      serial: '5c2fafaabbcc',
      productType: 'HWE-P1',
      productName: 'P1 Meter',
      apiSemver: parseV2ApiSemver('2.3.0'),
      measurement: normalizeV2Measurement({
        power_w: 390,
        energy_import_kwh: 100.2,
        voltage_l1_v: 231.0,
        external: [{ unique_id: 'GAS01', type: 'gas_meter', value: 400.5, unit: 'm3' }],
      }),
      control: normalizeV2System({ status_led_brightness_pct: 70 }),
      batteries: normalizeV2Batteries({
        mode: 'zero',
        permissions: ['charge_allowed', 'discharge_allowed'],
        battery_count: 1,
        power_w: -200,
        max_consumption_w: 800,
      }),
      hasSocketExport: false,
      suggestedRoom: 'Hallway',
      nowMs: NOW + 10_000,
      stale: false,
      previousDevices: snap2.devices,
      previousStates: snap2.states,
      lastIdentifyAt: null,
    });

    expect(snap3.signature).toBe(snap1.signature);
    expect(snap3.states.get('5c2fafaabbcc')?.get('voltage_l1')).toMatchObject({
      available: true,
      value: 231,
    });
    expect(snap3.states.get('gas01')?.get('gas')).toMatchObject({ available: true, value: 400.5 });
    expect(snap3.states.get('wat01')?.get('water')).toMatchObject({ available: false });
  });
});
