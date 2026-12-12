import { describe, expect, it } from 'vitest';
import {
  atJsonPointer,
  coerceBoolean,
  coloursMatch,
  convertDeviceUnit,
  DEVICE_FAMILY_METADATA,
  DEVICE_UNITS,
  decodeUtf8Bytes,
  HOME_CANONICAL_UNITS,
  hsToMatterHs,
  hsToRgb,
  hsToRgbw,
  hsToXy,
  invertPercent,
  isDeviceUnit,
  isHomeCanonicalUnit,
  isValidDeviceKey,
  isValidHttpPath,
  isValidJsonPointer,
  isValidStateWord,
  kelvinToMired,
  kelvinToPercent,
  kwToW,
  matterHsToHs,
  miredToKelvin,
  normalizeDeviceUnit,
  normalizeHs,
  percentToKelvin,
  rgbToHs,
  rgbwToHs,
  roundTo,
  SHARED_DEVICE_FAMILIES,
  setJsonPointer,
  tidyNumber,
  validateChoiceValue,
  validateDeviceModelDescriptor,
  validateNumberBounds,
  validateReadingSpec,
  wattMinutesToKwh,
  whToKwh,
  wToKw,
  xyToHs,
} from './index.js';

describe('shared device family registry', () => {
  it('registers metadata for all shared device families', () => {
    expect(SHARED_DEVICE_FAMILIES).toEqual(['victron', 'modbus', 'shelly', 'homewizard']);
    expect(DEVICE_FAMILY_METADATA.victron.defaultPort).toBe(502);
    expect(DEVICE_FAMILY_METADATA.modbus.readOnlyModbusFcs).toEqual([1, 2, 3, 4]);
    expect(DEVICE_FAMILY_METADATA.shelly.readOnlyPaths).toEqual(['/status', '/rpc/Shelly.GetStatus']);
    expect(DEVICE_FAMILY_METADATA.homewizard.readOnlyPaths).toEqual([
      '/api',
      '/api/v1/data',
      '/api/v1/state',
    ]);
  });
});

describe('units and pure conversions', () => {
  it('recognizes canonical Home and extended device units', () => {
    for (const u of HOME_CANONICAL_UNITS) {
      expect(isHomeCanonicalUnit(u)).toBe(true);
      expect(isDeviceUnit(u)).toBe(true);
    }
    expect(isHomeCanonicalUnit('kW')).toBe(false);
    expect(isDeviceUnit('kW')).toBe(true);
    expect(DEVICE_UNITS.length).toBeGreaterThan(HOME_CANONICAL_UNITS.length);
  });

  it('normalizes vendor unit strings cleanly', () => {
    expect(normalizeDeviceUnit('V DC')).toBe('V');
    expect(normalizeDeviceUnit('A AC')).toBe('A');
    expect(normalizeDeviceUnit('Degrees celsius')).toBe('°C');
    expect(normalizeDeviceUnit('℃')).toBe('°C');
    expect(normalizeDeviceUnit('W/m2')).toBe('W/m²');
    expect(normalizeDeviceUnit('m3')).toBe('m³');
    expect(normalizeDeviceUnit('m3/h')).toBe('m³/h');
    expect(normalizeDeviceUnit('lux')).toBe('lx');
    expect(normalizeDeviceUnit('count')).toBeNull();
    expect(normalizeDeviceUnit('0=Off;1=On')).toBeNull();
    expect(normalizeDeviceUnit('')).toBeNull();
    expect(normalizeDeviceUnit('very long description')).toBeNull();
  });

  it('performs energy, power, temperature, cover, and light conversions accurately', () => {
    expect(roundTo(-0.0001, 2)).toBe(0);
    expect(Object.is(roundTo(-0.0001, 2), -0)).toBe(false);
    expect(tidyNumber(215 * 0.1)).toBe(21.5);
    expect(whToKwh(12_345)).toBe(12.345);
    expect(wattMinutesToKwh(60_000)).toBe(1);
    expect(kwToW(2.345)).toBe(2345);
    expect(wToKw(2345)).toBe(2.345);
    expect(invertPercent(75)).toBe(25);
    expect(invertPercent(150)).toBe(0);
    expect(invertPercent(-10)).toBe(100);
    expect(kelvinToPercent(2700, 2700, 6500)).toBe(0);
    expect(kelvinToPercent(6500, 2700, 6500)).toBe(100);
    expect(percentToKelvin(50, 2700, 6500)).toBe(4600);
    expect(miredToKelvin(250)).toBe(4000);
    expect(kelvinToMired(4000)).toBe(250);
    expect(miredToKelvin(0)).toBeNull();
    expect(convertDeviceUnit(1.5, 'kW', 'W')).toBe(1500);
    expect(convertDeviceUnit(1500, 'Wh', 'kWh')).toBe(1.5);
    expect(convertDeviceUnit(30_000, 'Wmin', 'kWh')).toBe(0.5);
    expect(convertDeviceUnit(20, '°C', 'K', 2)).toBe(293.15);
    expect(convertDeviceUnit(3600, 's', 'h')).toBe(1);
    expect(convertDeviceUnit(Number.NaN, 'W', 'kW')).toBeNull();
  });

  it('converts colour spaces consistently across RGB, RGBW, CIE xy, and Matter HS', () => {
    expect(normalizeHs(-30, 120)).toEqual({ hue: 330, saturation: 100 });
    expect(hsToRgb(0, 100)).toEqual({ r: 255, g: 0, b: 0 });
    expect(rgbToHs(0, 255, 0)).toEqual({ hue: 120, saturation: 100 });
    expect(hsToRgbw(240, 50)).toEqual({ r: 0, g: 0, b: 127, w: 128 });
    expect(rgbwToHs(0, 0, 127, 128)).toEqual({ hue: 240, saturation: 50 });

    const xy = hsToXy(120, 100);
    const backFromXy = xyToHs(xy.x, xy.y);
    expect(coloursMatch(backFromXy, { hue: 120, saturation: 100 }, 3)).toBe(true);

    const matter = hsToMatterHs(210, 75);
    const backFromMatter = matterHsToHs(matter.currentHue, matter.currentSaturation);
    expect(coloursMatch(backFromMatter, { hue: 210, saturation: 75 }, 3)).toBe(true);
    expect(coloursMatch({ hue: 359, saturation: 80 }, { hue: 1, saturation: 80 }, 3)).toBe(true);
  });
});

describe('validation and RFC 6901 JSON pointers', () => {
  it('validates keys, paths, pointers, number bounds, choices, and model descriptors', () => {
    expect(isValidDeviceKey('grid-import-t1')).toBe(true);
    expect(isValidDeviceKey('room_temp')).toBe(true);
    expect(isValidDeviceKey('BadKey')).toBe(false);
    expect(isValidStateWord('on_grid')).toBe(true);
    expect(isValidStateWord('1bad')).toBe(false);
    expect(isValidHttpPath('/api/v1/data')).toBe(true);
    expect(isValidHttpPath('/api/../secret')).toBe(false);
    expect(isValidJsonPointer('')).toBe(true);
    expect(isValidJsonPointer('/a/b~1c/0')).toBe(true);
    expect(isValidJsonPointer('no-slash')).toBe(false);

    expect(validateNumberBounds(21.5, { min: 12, max: 28, step: 0.5 })).toEqual({ ok: true, value: 21.5 });
    expect(validateNumberBounds(21.2, { min: 12, max: 28, step: 0.5 })).toMatchObject({
      ok: false,
      reason: 'off_step',
    });
    expect(validateNumberBounds(10, { min: 12, max: 28 })).toMatchObject({
      ok: false,
      reason: 'below_min',
    });
    expect(validateNumberBounds(10.5, { integer: true })).toMatchObject({
      ok: false,
      reason: 'not_integer',
    });

    expect(
      validateChoiceValue(2, [
        { value: 1, label: 'Heating' },
        { value: 2, label: 'Cooling' },
      ]),
    ).toEqual({ ok: true, choice: { value: 2, label: 'Cooling' } });
    expect(validateChoiceValue(3, [{ value: 1, label: 'Heating' }])).toMatchObject({
      ok: false,
      reason: 'unknown_choice',
    });

    expect(
      validateReadingSpec({
        key: 'room',
        kind: 'number',
        unit: '°C',
        bounds: { min: 5, max: 35, step: 0.5 },
      }),
    ).toEqual([]);
    expect(
      validateReadingSpec({
        key: 'mode',
        kind: 'on',
        unit: '°C',
        bounds: { min: 30, max: 10, step: 0 },
      }).map((i) => i.code),
    ).toEqual(['unit_on_non_number', 'bound_order', 'invalid_step']);

    expect(
      validateDeviceModelDescriptor({
        family: 'shelly',
        model: 'Shelly Plus 1PM',
        capabilities: [
          { kind: 'switch', channel: 0, controllableHardware: true },
          { kind: 'power_meter', controllableHardware: false },
        ],
        readings: [
          { key: 'on', kind: 'on' },
          { key: 'power', kind: 'number', unit: 'W' },
        ],
      }),
    ).toEqual([]);
  });

  it('traverses and updates JSON pointers safely while blocking prototype pollution', () => {
    const doc = { a: { 'b/c': [1, { d: 2 }] }, 'x~y': 3 };
    expect(atJsonPointer(doc, '/a/b~1c/1/d')).toBe(2);
    expect(atJsonPointer(doc, '/x~0y')).toBe(3);
    expect(atJsonPointer(doc, '/a/b~1c/01')).toBeUndefined();
    expect(atJsonPointer(doc, '')).toBe(doc);

    expect(setJsonPointer({ mode: 'eco' }, '/settings/temp', 21)).toEqual({
      ok: true,
      value: { mode: 'eco', settings: { temp: 21 } },
    });
    expect(setJsonPointer([10, 20], '/1', 99)).toEqual({ ok: true, value: [10, 99] });
    expect(setJsonPointer({}, '/__proto__/polluted', true)).toMatchObject({
      ok: false,
      reason: 'forbidden_key',
    });
    expect(setJsonPointer({}, '/constructor/prototype', 1)).toMatchObject({
      ok: false,
      reason: 'forbidden_key',
    });
    expect(setJsonPointer([1, 2], '/bad', 3)).toMatchObject({
      ok: false,
      reason: 'invalid_index',
    });
  });

  it('coerces booleans and decodes UTF-8 bytes without Buffer', () => {
    expect(coerceBoolean(true)).toBe(true);
    expect(coerceBoolean(0)).toBe(false);
    expect(coerceBoolean('open')).toBe(true);
    expect(coerceBoolean('closed')).toBe(false);
    expect(coerceBoolean('maybe')).toBeNull();
    expect(decodeUtf8Bytes([0x68, 0x69, 0x20, 0xc3, 0xa9, 0x20, 0xf0, 0x9f, 0x94, 0x8b])).toBe('hi é 🔋');
    expect(decodeUtf8Bytes([0x80, 0x41])).toBe('\ufffdA');
  });
});
