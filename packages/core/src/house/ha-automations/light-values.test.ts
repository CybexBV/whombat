/**
 * A light's brightness from Home Assistant's 0–255 scale as Whombat's percent: every value and limit checked against
 * what Home Assistant itself does.
 */
import { describe, expect, it } from 'vitest';
import { numericInRange } from '../automations/evaluate.js';
import { haBrightnessLimit, haBrightnessPct, readHaLightValues } from './light-values.js';

const ALL_255 = Array.from({ length: 256 }, (_, b) => b);

describe('light values from Home Assistant', () => {
  it('keeps every brightness above zero on, and names the ones a whole percent moves', () => {
    for (const b of ALL_255) {
      const read = readHaLightValues({ brightness: b }, 'call');
      if (!read.ok) throw new Error(`brightness ${b} refused`);
      expect(read.values.brightness === 0, String(b)).toBe(b === 0);
      // Home Assistant sets round(pct × 2.55); a value it wouldn't set again is named.
      const back = (read.values.brightness ?? 0) * 2.55;
      if (read.values.rounded === undefined)
        expect(Math.abs(back - b), String(b)).toBeLessThanOrEqual(0.5 + 1e-9);
    }
    expect(readHaLightValues({ brightness: 300 }, 'call')).toMatchObject({
      ok: true,
      values: { brightness: 100 },
    });
    expect(readHaLightValues({ brightness_pct: 33.3 }, 'call')).toMatchObject({
      ok: true,
      values: { brightness: 33, rounded: { from: '33.3 %', to: '33 %' } },
    });
  });

  it('refuses what Home Assistant refuses instead of leaving it out', () => {
    for (const [data, detail] of [
      [{ brightness_pct: -1 }, 'brightness_pct'],
      [{ brightness: 'bright' }, 'brightness'],
      [{ brightness: 10, brightness_pct: 10 }, 'brightness'],
      [{ kelvin: 25000 }, 'kelvin'],
      [{ color_temp: 2000 }, 'color_temp'],
      [{ hs_color: [400, 50] }, 'hs_color'],
      [{ xy_color: [0.3] }, 'xy_color'],
      [{ rgb_color: 'red' }, 'rgb_color'],
      [{ rgbw_color: [255, 0, 0] }, 'rgbw_color'],
      [{ rgbw_color: [255, 0, 0, 300] }, 'rgbw_color'],
      [{ rgbww_color: [255, 0, 0, 10] }, 'rgbww_color'],
      [{ color_name: 'not-a-colour' }, 'color_name:not-a-colour'],
    ] as const) {
      expect(readHaLightValues(data, 'call'), JSON.stringify(data)).toEqual({ ok: false, detail });
    }
    expect(readHaLightValues({ brightness_pct: 60, rgbw_color: [255, 0, 128, 40] }, 'call')).toMatchObject({
      ok: true,
      values: { brightness: 60, rgb: [255, 0, 128], white: 40 },
    });
    expect(readHaLightValues({ rgbww_color: [255, 80, 0, 160, 160] }, 'call')).toMatchObject({
      ok: true,
      values: { rgb: [255, 80, 0], white: 160, fromRgbww: true },
    });
    // Unequal cold and warm white channels cannot be represented losslessly by one white value.
    expect(readHaLightValues({ rgbww_color: [255, 80, 0, 20, 160] }, 'call')).toEqual({
      ok: false,
      detail: 'rgbww_color',
    });
    expect(readHaLightValues({ rgbww_color: [255, 80, 0, 160, 160] }, 'call', { allowRgbww: false })).toEqual(
      {
        ok: false,
        detail: 'rgbww_color',
      },
    );
    // A scene keeps every form of its colour side by side.
    expect(
      readHaLightValues(
        { color_temp_kelvin: 2700, rgb_color: [255, 167, 87], xy_color: [0.5, 0.4] },
        'scene',
      ),
    ).toMatchObject({ ok: true, values: { colorTempK: 2700, rgb: [255, 167, 87] } });
  });

  it('splits brightness limits like Home Assistant whenever it says the split is exact', () => {
    const limits = [-5, 0, 0.5, 1, 2, 3, 50, 99.5, 100, 127, 128, 129, 200, 254, 254.5, 255, 300];
    let inexact = 0;
    for (const limit of limits) {
      for (const side of ['above', 'below'] as const) {
        const { pct, exact } = haBrightnessLimit(limit, side);
        const mismatches = ALL_255.filter((b) => {
          const ha = side === 'above' ? b > limit : b < limit;
          const whombat =
            side === 'above'
              ? numericInRange(haBrightnessPct(b), pct, undefined)
              : numericInRange(haBrightnessPct(b), undefined, pct);
          return ha !== whombat;
        });
        if (exact) expect(mismatches, `${side} ${limit}`).toEqual([]);
        else {
          inexact++;
          expect(mismatches.length, `${side} ${limit}`).toBeGreaterThan(0);
        }
      }
    }
    expect(inexact).toBeGreaterThan(0);
  });
});
