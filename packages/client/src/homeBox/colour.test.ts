import { describe, expect, it } from 'vitest';
import { colourAtPoint, colourHex, kelvinHex, kelvinTrackStops, pointOfColour, roundColour } from './colour';

describe('a light’s colour on screen', () => {
  it('paints hue and saturation at full brightness', () => {
    expect(colourHex({ hue: 0, saturation: 100 })).toBe('#ff0000');
    expect(colourHex({ hue: 120, saturation: 100 })).toBe('#00ff00');
    expect(colourHex({ hue: 240, saturation: 100 })).toBe('#0000ff');
    expect(colourHex({ hue: 360, saturation: 100 })).toBe('#ff0000');
    expect(colourHex({ hue: 200, saturation: 0 })).toBe('#ffffff');
    expect(colourHex({ hue: 60, saturation: 50 })).toBe('#ffff80');
  });

  it('reads the disc as hue round the centre and saturation out from it, both ways', () => {
    expect(colourAtPoint(0.5, 0.5).saturation).toBe(0);
    expect(colourAtPoint(1, 0.5)).toEqual({ hue: 0, saturation: 100 });
    expect(colourAtPoint(0.5, 0)).toEqual({ hue: 90, saturation: 100 });
    expect(colourAtPoint(0, 0.5)).toEqual({ hue: 180, saturation: 100 });
    expect(colourAtPoint(0.5, 0.75)).toEqual({ hue: 270, saturation: 50 });
    // Past the edge it takes the edge.
    expect(colourAtPoint(1.5, 0.5)).toEqual({ hue: 0, saturation: 100 });
    for (const c of [
      { hue: 38, saturation: 65 },
      { hue: 300, saturation: 20 },
    ]) {
      const p = pointOfColour(c);
      expect(colourAtPoint(p.x, p.y)).toEqual(c);
    }
  });

  it('keeps what it sends whole and in range', () => {
    expect(roundColour({ hue: 359.6, saturation: 100.4 })).toEqual({ hue: 0, saturation: 100 });
    expect(roundColour({ hue: -10, saturation: -3 })).toEqual({ hue: 350, saturation: 0 });
  });

  it('paints warm white orange and cool white blue', () => {
    const warm = kelvinHex(2000);
    const cool = kelvinHex(6500);
    expect(warm.slice(1, 3)).toBe('ff');
    expect(Number.parseInt(warm.slice(5, 7), 16)).toBeLessThan(80);
    expect(Number.parseInt(cool.slice(5, 7), 16)).toBeGreaterThan(240);
    expect(kelvinTrackStops(2000, 6500, 3)).toEqual([warm, kelvinHex(4250), cool]);
  });
});
