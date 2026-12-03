import { describe, expect, it } from 'vitest';
import {
  clampHumidity,
  clampLux,
  colorTempBoundsMired,
  coPpmToDetected,
  formatAccessoryName,
  formatBridgeName,
  fromHapCelsiusToHouseUnit,
  hapAngleToTilt,
  hsToRgb,
  kelvinToMired,
  miredToKelvin,
  rgbToHs,
  tiltToHapAngle,
  toHapCelsius,
} from './convert.js';
import {
  computeSetupUri,
  generateMacAddress,
  generatePincode,
  generateSetupId,
  isValidPincode,
} from './storage.js';

describe('homekit pure conversions', () => {
  it('prefixes accessory names with room name without duplicating existing prefixes', () => {
    expect(formatAccessoryName('Ceiling light', 'Kitchen')).toBe('Kitchen Ceiling light');
    expect(formatAccessoryName('Kitchen island', 'Kitchen')).toBe('Kitchen island');
    expect(formatAccessoryName('kitchen-pendant', 'Kitchen')).toBe('kitchen-pendant');
    expect(formatAccessoryName('Kitchenette spot', 'Kitchen')).toBe('Kitchen Kitchenette spot');
    expect(formatAccessoryName('Hallway lamp', null)).toBe('Hallway lamp');
    expect(formatAccessoryName('A'.repeat(80), 'Living room')).toHaveLength(64);
  });

  it('bounds bridge names to mDNS 63 UTF-8 bytes', () => {
    expect(formatBridgeName(undefined)).toBe('Whombat House');
    expect(formatBridgeName('   ')).toBe('Whombat House');
    const longMultiByte = 'Huis van René '.repeat(10);
    expect(Buffer.byteLength(formatBridgeName(longMultiByte), 'utf8')).toBeLessThanOrEqual(63);
  });

  it('converts colour temperature between Kelvin and mireds with bounds', () => {
    const bounds = colorTempBoundsMired({ minColorTempK: 2000, maxColorTempK: 6500 });
    expect(bounds).toEqual({ minMired: 154, maxMired: 500 });
    expect(kelvinToMired(4000, bounds.minMired, bounds.maxMired)).toBe(250);
    expect(kelvinToMired(10000, bounds.minMired, bounds.maxMired)).toBe(154);
    expect(miredToKelvin(250, 2000, 6500)).toBe(4000);
    expect(miredToKelvin(500, 2000, 6500)).toBe(2000);
  });

  it('converts RGB and HSV hue/saturation in both directions', () => {
    expect(rgbToHs([255, 0, 0])).toEqual({ hue: 0, saturation: 100 });
    expect(rgbToHs([0, 255, 0])).toEqual({ hue: 120, saturation: 100 });
    expect(rgbToHs([0, 0, 255])).toEqual({ hue: 240, saturation: 100 });
    expect(rgbToHs([255, 255, 255])).toEqual({ hue: 0, saturation: 0 });

    expect(hsToRgb(0, 100)).toEqual([255, 0, 0]);
    expect(hsToRgb(120, 100)).toEqual([0, 255, 0]);
    expect(hsToRgb(240, 100)).toEqual([0, 0, 255]);
    expect(hsToRgb(0, 0)).toEqual([255, 255, 255]);
    expect(hsToRgb(360, 100)).toEqual([255, 0, 0]);
    expect(hsToRgb(0, 50)).toEqual([255, 128, 128]);
  });

  it('converts cover tilt percentage and HAP tilt degrees both ways', () => {
    expect(tiltToHapAngle(0)).toBe(-90);
    expect(tiltToHapAngle(50)).toBe(0);
    expect(tiltToHapAngle(100)).toBe(90);

    expect(hapAngleToTilt(-90)).toBe(0);
    expect(hapAngleToTilt(0)).toBe(50);
    expect(hapAngleToTilt(90)).toBe(100);
  });

  it('converts temperatures and clamps sensor values within HAP limits', () => {
    expect(toHapCelsius(68, 'F')).toBe(20);
    expect(fromHapCelsiusToHouseUnit(20, 'F')).toBe(68);
    expect(toHapCelsius(21.5, 'C')).toBe(21.5);

    expect(clampLux(0)).toBe(0.0001);
    expect(clampLux(-5)).toBe(0.0001);
    expect(clampLux(250_000)).toBe(100_000);
    expect(clampHumidity(120)).toBe(100);
    expect(clampHumidity(-2)).toBe(0);
    expect(coPpmToDetected(10)).toBe(0);
    expect(coPpmToDetected(35)).toBe(1);
  });

  it('generates valid locally administered MACs, HAP setup codes and X-HM:// URIs', () => {
    const mac = generateMacAddress();
    expect(mac).toMatch(/^([0-9A-F]{2}:){5}[0-9A-F]{2}$/);
    const firstOctet = Number.parseInt(mac.slice(0, 2), 16);
    expect(firstOctet & 0x02).toBe(0x02); // locally administered
    expect(firstOctet & 0x01).toBe(0); // unicast

    expect(isValidPincode('000-00-000')).toBe(false);
    expect(isValidPincode('111-11-111')).toBe(false);
    expect(isValidPincode('123-45-678')).toBe(false);
    expect(isValidPincode('876-54-321')).toBe(false);
    expect(isValidPincode('12-345-678')).toBe(false);
    expect(isValidPincode('482-19-307')).toBe(true);

    const pin = generatePincode();
    const setupId = generateSetupId();
    expect(isValidPincode(pin)).toBe(true);
    expect(setupId).toMatch(/^[0-9A-Z]{4}$/);

    const uri = computeSetupUri('482-19-307', 'ABCD');
    expect(uri).toMatch(/^X-HM:\/\/[0-9A-Z]{9}ABCD$/);
    expect(uri).toHaveLength(20);
  });
});
