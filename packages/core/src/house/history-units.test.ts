import { describe, expect, it } from 'vitest';
import type { HouseCapabilityMeta } from '../domain/house.js';
import {
  canonicalizeReading,
  capabilityKeepsHistory,
  classifyCapabilityStatKind,
  convertUnitDelta,
  convertUnitValue,
  displayUnitForHistory,
  extractNumericCapabilityReading,
  unitsCompatible,
} from './history-units.js';

const meta = (over: Partial<HouseCapabilityMeta> = {}): HouseCapabilityMeta => ({
  deviceClass: null,
  unit: null,
  min: null,
  max: null,
  step: null,
  ...over,
});

describe('house history units', () => {
  it('stores each family in one unit', () => {
    expect(canonicalizeReading(1500, 'Wh')).toMatchObject({ value: 1.5, unit: 'kWh', family: 'energy' });
    expect(canonicalizeReading(2, 'MWh')?.value).toBe(2000);
    expect(canonicalizeReading(1.2, 'kW')).toMatchObject({ value: 1200, unit: 'W' });
    expect(canonicalizeReading(68, '°F')?.value).toBeCloseTo(20, 6);
    expect(canonicalizeReading(250, 'L')).toMatchObject({ value: 0.25, unit: 'm³' });
    expect(canonicalizeReading(42, '%')).toMatchObject({ value: 42, unit: '%', family: 'other' });
    expect(canonicalizeReading(Number.NaN, 'W')).toBeNull();
    expect(canonicalizeReading(1, '  ')).toBeNull();
  });

  it('converts values with offsets and differences without', () => {
    expect(convertUnitValue(0, '°C', '°F')).toBeCloseTo(32, 6);
    expect(convertUnitDelta(10, '°C', '°F')).toBeCloseTo(18, 6);
    expect(convertUnitDelta(3600, 'Wh', 'kWh')).toBeCloseTo(3.6, 9);
    expect(convertUnitValue(1, 'kWh', 'W')).toBeNull();
    expect(unitsCompatible('Wh', 'kWh')).toBe(true);
    expect(unitsCompatible('lx', 'LX')).toBe(true);
    expect(unitsCompatible('W', '°C')).toBe(false);
  });

  it('shows stored temperatures in the house unit and other units as stored', () => {
    expect(displayUnitForHistory('°C', 'F')).toBe('°F');
    expect(displayUnitForHistory('kWh', 'F')).toBe('kWh');
    expect(displayUnitForHistory(null, 'C')).toBeNull();
  });

  it('tells counters from readings', () => {
    const energy = classifyCapabilityStatKind({
      kind: 'energy',
      meta: meta({ deviceClass: 'energy', unit: 'kWh' }),
    });
    expect(energy).toMatchObject({ statKind: 'total', canonicalUnit: 'kWh' });
    const power = classifyCapabilityStatKind({
      kind: 'energy',
      meta: meta({ deviceClass: 'power', unit: 'W' }),
    });
    expect(power).toMatchObject({ statKind: 'measurement', canonicalUnit: 'W' });
    const water = classifyCapabilityStatKind({
      kind: 'sensor',
      meta: meta({ deviceClass: 'water', unit: 'L' }),
    });
    expect(water).toMatchObject({ statKind: 'total', canonicalUnit: 'm³' });
    // What a battery holds goes up and down: a reading, never a counter.
    const stored = classifyCapabilityStatKind({
      kind: 'sensor',
      meta: meta({ deviceClass: 'energy_storage', unit: 'kWh' }),
    });
    expect(stored?.statKind).toBe('measurement');
    const climate = classifyCapabilityStatKind({ kind: 'climate', meta: meta(), sourceTempUnit: 'F' });
    expect(climate).toMatchObject({ statKind: 'measurement', canonicalUnit: '°C' });
    expect(classifyCapabilityStatKind({ kind: 'sensor', meta: meta({ unit: null }) })).toBeNull();
    expect(classifyCapabilityStatKind({ kind: 'light', meta: meta({ unit: 'W' }) })).toBeNull();
  });

  it('reads a number with a unit from a live state, and nothing from a gone or stale one', () => {
    const plug = extractNumericCapabilityReading({
      kind: 'energy',
      meta: meta({ deviceClass: 'energy', unit: 'Wh' }),
      state: { available: true, stale: false, lastChanged: null, value: 12_500, unit: 'Wh' },
    });
    expect(plug).toMatchObject({ canonicalValue: 12.5, canonicalUnit: 'kWh', statKind: 'total' });

    const climate = extractNumericCapabilityReading({
      kind: 'climate',
      meta: meta(),
      state: { available: true, stale: false, lastChanged: null, temperature: 70 },
      sourceTempUnit: 'F',
    });
    expect(climate?.canonicalValue).toBeCloseTo(21.111, 3);

    const text = extractNumericCapabilityReading({
      kind: 'sensor',
      meta: meta({ unit: 'W' }),
      state: { available: true, stale: false, lastChanged: null, value: 'unknown' },
    });
    expect(text).toBeNull();
    const stale = extractNumericCapabilityReading({
      kind: 'sensor',
      meta: meta({ unit: 'W' }),
      state: { available: true, stale: true, lastChanged: null, value: 4 },
    });
    expect(stale).toBeNull();
    const gone = extractNumericCapabilityReading({
      kind: 'sensor',
      meta: meta({ unit: 'W' }),
      state: { available: false, stale: false, lastChanged: null, value: 4 },
    });
    expect(gone).toBeNull();
  });

  it('keeps the history Home Assistant keeps, and never of a diagnostic reading', () => {
    const ha = (meta: Partial<HouseCapabilityMeta>, kind: 'sensor' | 'energy' | 'climate' = 'sensor') =>
      capabilityKeepsHistory({ kind, meta, engine: 'homeassistant' });
    expect(ha({ stateClass: 'measurement' })).toBe(true);
    expect(ha({ stateClass: 'total_increasing' }, 'energy')).toBe(true);
    // No state class: Home Assistant keeps no statistics of it either (a firmware version, a forecast).
    expect(ha({ stateClass: null })).toBe(false);
    // Battery level, signal strength, link quality: diagnostics.
    expect(ha({ stateClass: 'measurement', diagnostic: true })).toBe(false);
    // A thermostat's room temperature has no state class but is the reading people look back at.
    expect(ha({}, 'climate')).toBe(true);
    expect(capabilityKeepsHistory({ kind: 'sensor', meta: {}, engine: 'native' })).toBe(true);
    expect(capabilityKeepsHistory({ kind: 'sensor', meta: { diagnostic: true }, engine: 'native' })).toBe(
      false,
    );
  });
});
