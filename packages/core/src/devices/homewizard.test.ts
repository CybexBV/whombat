import { describe, expect, it } from 'vitest';
import { validateDeviceModelDescriptor } from './framework.js';
import {
  classifyHomeWizardProduct,
  decodeHomeWizardPayload,
  describeHomeWizardModel,
  isHomeWizardKwhMeterProduct,
  isHomeWizardP1Product,
  isHomeWizardReadOnlyPath,
  isHomeWizardSocketProduct,
  parseHomeWizardApiInfo,
  parseHomeWizardData,
  parseHomeWizardGasTimestamp,
  parseHomeWizardGasTimestampInTimeZone,
  parseHomeWizardSocketState,
} from './homewizard.js';

describe('HomeWizard shared hardware definitions, classification, and decoders', () => {
  it('enforces read-only paths and classifies product types', () => {
    expect(isHomeWizardReadOnlyPath('/api')).toBe(true);
    expect(isHomeWizardReadOnlyPath('/api/v1/data')).toBe(true);
    expect(isHomeWizardReadOnlyPath('/api/v1/state')).toBe(true);
    expect(isHomeWizardReadOnlyPath('/api/v1/identify')).toBe(false);

    expect(isHomeWizardP1Product('HWE-P1')).toBe(true);
    expect(isHomeWizardSocketProduct('hwe-skt')).toBe(true);
    expect(isHomeWizardKwhMeterProduct('SDM630-wifi')).toBe(true);

    expect(classifyHomeWizardProduct('HWE-P1')).toEqual({
      role: 'p1_meter',
      phases: 3,
      deviceKind: 'energy',
      hasSwitchHardware: false,
      supportsGas: true,
    });
    expect(classifyHomeWizardProduct('HWE-SKT')).toEqual({
      role: 'energy_socket',
      phases: 1,
      deviceKind: 'power',
      hasSwitchHardware: true,
      supportsGas: false,
    });
    expect(classifyHomeWizardProduct('HWE-KWH1').phases).toBe(1);
    expect(classifyHomeWizardProduct('HWE-KWH3').phases).toBe(3);
  });

  it('validates /api metadata and builds a valid DeviceModelDescriptor', () => {
    const info = parseHomeWizardApiInfo({
      product_type: 'HWE-P1',
      product_name: 'P1 Meter',
      serial: '3C39E72A1234',
      firmware_version: '5.18',
      api_version: 'v1',
    });
    expect(info).toEqual({
      productType: 'HWE-P1',
      productName: 'P1 Meter',
      serial: '3c39e72a1234',
      firmwareVersion: '5.18',
      apiVersion: 'v1',
    });
    if (!info) throw new Error('expected HomeWizard API info');
    const model = describeHomeWizardModel(info);
    expect(validateDeviceModelDescriptor(model)).toEqual([]);
    expect(model.capabilities).toEqual([
      { kind: 'energy_meter', phases: 3, controllableHardware: false },
      { kind: 'gas_meter', controllableHardware: false },
    ]);

    expect(parseHomeWizardApiInfo({ product_name: 'No type' })).toBeNull();
    expect(parseHomeWizardSocketState({ power_on: true, switch_lock: false, brightness: 128 })).toEqual({
      powerOn: true,
      switchLock: false,
      brightness: 128,
    });
    expect(parseHomeWizardSocketState({ power_on: 'yes' })).toBeNull();
  });

  it('parses HomeWizard gas timestamps with explicit offset and DST-aware IANA time zones', () => {
    expect(parseHomeWizardGasTimestamp(261210190000, '+01:00')).toBe('2026-12-10T19:00:00+01:00');
    expect(parseHomeWizardGasTimestamp(260230120000, 'Z')).toBeNull(); // Feb 30 invalid
    expect(parseHomeWizardGasTimestamp(0, 'Z')).toBeNull();

    // Winter (CET +01:00) and summer (CEST +02:00) in Europe/Amsterdam
    expect(parseHomeWizardGasTimestampInTimeZone(261210190000, 'Europe/Amsterdam')).toBe(
      '2026-12-10T19:00:00+01:00',
    );
    expect(parseHomeWizardGasTimestampInTimeZone(260715140000, 'Europe/Amsterdam')).toBe(
      '2026-07-15T14:00:00+02:00',
    );
    // Fall-back repeated hour (2026-10-25 02:30): disambiguated via notAfterMs
    const firstPassMs = Date.parse('2026-10-25T02:45:00+02:00');
    expect(parseHomeWizardGasTimestampInTimeZone(261025023000, 'Europe/Amsterdam', firstPassMs)).toBe(
      '2026-10-25T02:30:00+02:00',
    );
    const secondPassMs = Date.parse('2026-10-25T02:45:00+01:00');
    expect(parseHomeWizardGasTimestampInTimeZone(261025023000, 'Europe/Amsterdam', secondPassMs)).toBe(
      '2026-10-25T02:30:00+01:00',
    );
  });

  it('decodes P1 meter data including external gas fallback, typo peak key, and negative-counter rejection', () => {
    const data = parseHomeWizardData({
      smr_version: 50,
      meter_model: 'ISKRA 2M550T-101',
      active_tariff: 2,
      total_power_import_t1_kwh: 1000.123,
      total_power_import_t2_kwh: 2000.456,
      total_power_export_kwh: -5, // invalid negative counter -> must be ignored
      active_power_w: -420.66,
      active_power_l1_w: -420.66,
      active_voltage_l1_v: 233.44,
      active_current_l1_a: 1.812,
      active_power_average_w: 350.2,
      montly_power_peak_w: 4120.0,
      external: [
        { unique_id: 'g1', type: 'gas_meter', timestamp: 261210190000, value: 1234.5678, unit: 'm3' },
      ],
    });
    if (!data) throw new Error('expected parsed HomeWizard data');
    const decoded = decodeHomeWizardPayload('HWE-P1', data, {
      observedAt: '2026-12-10T19:05:00+01:00',
      timeZone: 'Europe/Amsterdam',
    });

    expect(decoded.fast).toEqual([
      { key: 'grid', reading: { kind: 'number', value: -420.7, unit: 'W' } },
      { key: 'grid-l1', reading: { kind: 'number', value: -420.7, unit: 'W' } },
    ]);
    expect(decoded.slow).toContainEqual({
      key: 'grid-import',
      reading: { kind: 'number', value: 3000.579, unit: 'kWh' },
    });
    expect(decoded.slow.find((o) => o.key === 'grid-export')).toBeUndefined();
    expect(decoded.slow).toContainEqual({
      key: 'tariff',
      reading: { kind: 'state', state: 't2' },
    });
    expect(decoded.slow).toContainEqual({
      key: 'power-peak',
      reading: { kind: 'number', value: 4120, unit: 'W' },
    });
    expect(decoded.gas).toEqual({
      value: 1234.568,
      unit: 'm³',
      observedAt: '2026-12-10T19:00:00+01:00',
    });
    expect(decoded.slow).toContainEqual({
      key: 'gas',
      reading: { kind: 'number', value: 1234.568, unit: 'm³' },
      observedAt: '2026-12-10T19:00:00+01:00',
    });
  });

  it('decodes Energy Socket switch state and single-phase metrics', () => {
    const data = parseHomeWizardData({
      active_power_w: 18.24,
      total_power_import_kwh: 12.5,
      active_voltage_v: 231.2,
      active_current_a: 0.084,
    });
    const state = parseHomeWizardSocketState({ power_on: true, switch_lock: false, brightness: 200 });
    if (!data) throw new Error('expected parsed socket data');
    const decoded = decodeHomeWizardPayload('HWE-SKT', data, { socketState: state });

    expect(decoded.fast).toEqual([
      { key: 'on', reading: { kind: 'on', on: true } },
      { key: 'power', reading: { kind: 'number', value: 18.2, unit: 'W' } },
    ]);
    expect(decoded.slow).toEqual([
      { key: 'energy-import', reading: { kind: 'number', value: 12.5, unit: 'kWh' } },
      { key: 'voltage', reading: { kind: 'number', value: 231.2, unit: 'V' } },
      { key: 'current', reading: { kind: 'number', value: 0.08, unit: 'A' } },
    ]);
  });
});
