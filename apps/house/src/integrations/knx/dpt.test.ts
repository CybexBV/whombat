import { describe, expect, it } from 'vitest';
import {
  decodeDpt,
  decodeDpt9,
  dptMainType,
  encodeDpt,
  encodeDpt9,
  isSupportedDpt,
  normalizeDpt,
} from './dpt.js';

describe('KNX DPT normalization and codecs', () => {
  it('normalizes ETS DPST, DPT, dotted, dashed, and multi-token strings', () => {
    expect(normalizeDpt('DPST-1-1')).toBe('1.001');
    expect(normalizeDpt('DPST-5-1')).toBe('5.001');
    expect(normalizeDpt('DPST-13-10')).toBe('13.010');
    expect(normalizeDpt('DPST-20-102')).toBe('20.102');
    expect(normalizeDpt('DPST-232-600')).toBe('232.600');
    expect(normalizeDpt('DPT-9')).toBe('9');
    expect(normalizeDpt('9')).toBe('9');
    expect(dptMainType('6')).toBe(6);
    expect(isSupportedDpt('6')).toBe(true);
    expect(normalizeDpt('9.001')).toBe('9.001');
    expect(normalizeDpt('DPT 14.056')).toBe('14.056');
    expect(normalizeDpt('DPST-1-1 DPST-1-2')).toBe('1.001');
    expect(normalizeDpt('')).toBeNull();
    expect(normalizeDpt('not-a-dpt')).toBeNull();
    expect(dptMainType('9.007')).toBe(9);
    expect(isSupportedDpt('20.102')).toBe(true);
    expect(isSupportedDpt('20.999')).toBe(false);
  });

  it('encodes and decodes DPT 1.xxx boolean types in 6-bit short APDU', () => {
    for (const dpt of ['1.001', '1.008', '1.009', '1.010', '1.017', '1.019']) {
      const on = encodeDpt(dpt, true);
      expect(on.shortData).toBe(1);
      expect(on.payload.length).toBe(0);
      expect(decodeDpt(dpt, on.shortData, on.payload)).toBe(true);

      const off = encodeDpt(dpt, false);
      expect(off.shortData).toBe(0);
      expect(decodeDpt(dpt, off.shortData, off.payload)).toBe(false);
    }
  });

  it('encodes and decodes DPT 3.007 relative dimming', () => {
    const brighter = encodeDpt('3.007', { control: 1, stepCode: 5 });
    expect(brighter.shortData).toBe(0b1101);
    expect(brighter.payload.length).toBe(0);
    expect(decodeDpt('3.007', brighter.shortData, brighter.payload)).toEqual({ control: 1, stepCode: 5 });

    const stop = encodeDpt('3.007', { control: 0, stepCode: 0 });
    expect(stop.shortData).toBe(0);
    expect(decodeDpt('3.007', stop.shortData, stop.payload)).toEqual({ control: 0, stepCode: 0 });
  });

  it('encodes and decodes DPT 5.001 scaling and 5.003 angle', () => {
    expect(encodeDpt('5.001', 0).payload).toEqual(new Uint8Array([0]));
    expect(encodeDpt('5.001', 100).payload).toEqual(new Uint8Array([255]));
    const half = encodeDpt('5.001', 50);
    expect(half.payload[0]).toBe(128);
    expect(decodeDpt('5.001', 0, half.payload)).toBe(50);

    expect(encodeDpt('5.003', 0).payload).toEqual(new Uint8Array([0]));
    expect(decodeDpt('5.003', 0, new Uint8Array([0]))).toBe(0);
    expect(encodeDpt('5.003', 360).payload).toEqual(new Uint8Array([255]));
    expect(decodeDpt('5.003', 0, new Uint8Array([255]))).toBe(360);
    const angle = encodeDpt('5.003', 180);
    const decodedAngle = decodeDpt('5.003', 0, angle.payload);
    expect(typeof decodedAngle).toBe('number');
    expect(Math.abs(Number(decodedAngle) - 180)).toBeLessThanOrEqual(1);
    expect(decodeDpt('5.001', 0, new Uint8Array(0))).toBeNull();
  });

  it('encodes and decodes DPT 6.xxx 1-byte signed counters (including 6.010 setpoint shift)', () => {
    expect(isSupportedDpt('6.010')).toBe(true);
    expect(encodeDpt('6.010', 0).payload).toEqual(new Uint8Array([0x00]));
    expect(encodeDpt('6.010', 15).payload).toEqual(new Uint8Array([0x0f]));
    expect(encodeDpt('6.010', -15).payload).toEqual(new Uint8Array([0xf1]));
    expect(encodeDpt('6.010', -128).payload).toEqual(new Uint8Array([0x80]));
    expect(encodeDpt('6.010', 127).payload).toEqual(new Uint8Array([0x7f]));
    expect(encodeDpt('6.010', 999).payload).toEqual(new Uint8Array([0x7f]));
    expect(encodeDpt('6.010', -999).payload).toEqual(new Uint8Array([0x80]));
    expect(decodeDpt('6.010', 0, new Uint8Array([0x0f]))).toBe(15);
    expect(decodeDpt('6.010', 0, new Uint8Array([0xf1]))).toBe(-15);
    expect(decodeDpt('6.010', 0, new Uint8Array([0x80]))).toBe(-128);
    expect(decodeDpt('6.010', 0, new Uint8Array(0))).toBeNull();
  });

  it('encodes and decodes DPT 7.600 colour temperature in Kelvin', () => {
    const enc = encodeDpt('7.600', 2700);
    expect(enc.payload).toEqual(new Uint8Array([0x0a, 0x8c]));
    expect(decodeDpt('7.600', 0, enc.payload)).toBe(2700);
  });

  it('encodes and decodes DPT 9.xxx 2-byte float including negatives and invalid 0x7FFF sentinel', () => {
    // KNX standard test vectors: 0, -0.01, -20.48, +21.5, +450.56 (lux), +62.5 (% humidity)
    expect(encodeDpt9(0)).toEqual(new Uint8Array([0x00, 0x00]));
    expect(decodeDpt9(new Uint8Array([0x00, 0x00]))).toBe(0);

    expect(encodeDpt9(-0.01)).toEqual(new Uint8Array([0x87, 0xff]));
    expect(decodeDpt9(new Uint8Array([0x87, 0xff]))).toBe(-0.01);

    expect(encodeDpt9(-20.48)).toEqual(new Uint8Array([0x80, 0x00]));
    expect(decodeDpt9(new Uint8Array([0x80, 0x00]))).toBe(-20.48);

    const t215 = encodeDpt('9.001', 21.5);
    expect(t215.payload).toEqual(new Uint8Array([0x0c, 0x33]));
    expect(decodeDpt('9.001', 0, t215.payload)).toBe(21.5);

    const lux = encodeDpt('9.004', 450.56);
    expect(decodeDpt('9.004', 0, lux.payload)).toBeCloseTo(450.56, 0);

    const hum = encodeDpt('9.007', 62.5);
    expect(decodeDpt('9.007', 0, hum.payload)).toBeCloseTo(62.5, 1);

    // Extreme max must not emit invalid sentinel 0x7FFF.
    const huge = encodeDpt9(999999);
    expect(((huge[0] ?? 0) << 8) | (huge[1] ?? 0)).not.toBe(0x7fff);

    // Invalid sentinel 0x7FFF decodes to null.
    expect(decodeDpt9(new Uint8Array([0x7f, 0xff]))).toBeNull();
    expect(decodeDpt9(new Uint8Array([0x0c]))).toBeNull();
  });

  it('encodes and decodes DPT 12.001, 13.010/13.013 energy, and 14.056 power', () => {
    const u32 = encodeDpt('12.001', 123456);
    expect(decodeDpt('12.001', 0, u32.payload)).toBe(123456);

    const wh = encodeDpt('13.010', 48500);
    expect(decodeDpt('13.010', 0, wh.payload)).toBe(48500);

    const negKwh = encodeDpt('13.013', -120);
    expect(decodeDpt('13.013', 0, negKwh.payload)).toBe(-120);

    const watts = encodeDpt('14.056', 1842.5);
    expect(decodeDpt('14.056', 0, watts.payload)).toBeCloseTo(1842.5, 2);

    // NaN float32 decodes safely to null.
    expect(decodeDpt('14.056', 0, new Uint8Array([0x7f, 0xc0, 0x00, 0x00]))).toBeNull();
  });

  it('encodes and decodes DPT 17.001/18.001 scenes, 20.102/20.105 HVAC modes, and 232.600 RGB', () => {
    const sc17 = encodeDpt('17.001', 5);
    expect(decodeDpt('17.001', 0, sc17.payload)).toBe(5);

    const sc18 = encodeDpt('18.001', { scene: 3, learn: true });
    expect(decodeDpt('18.001', 0, sc18.payload)).toEqual({ scene: 3, learn: true });

    for (const mode of ['auto', 'comfort', 'standby', 'eco', 'frost_protection'] as const) {
      const enc = encodeDpt('20.102', mode);
      expect(decodeDpt('20.102', 0, enc.payload)).toBe(mode);
    }
    expect(decodeDpt('20.102', 0, new Uint8Array([99]))).toBeNull();
    expect(() => encodeDpt('20.102', 'turbo_invalid')).toThrow();

    const cool = encodeDpt('20.105', 'cool');
    expect(decodeDpt('20.105', 0, cool.payload)).toBe('cool');

    const rgb = encodeDpt('232.600', [255, 128, 12]);
    expect(decodeDpt('232.600', 0, rgb.payload)).toEqual([255, 128, 12]);
    expect(decodeDpt('232.600', 0, new Uint8Array([1, 2]))).toBeNull();
  });
});
