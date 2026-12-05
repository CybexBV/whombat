import { describe, expect, it } from 'vitest';
import { hitSlopFor, meetsMinTouchTarget } from './touchTarget';

describe('touchTarget', () => {
  it('pads a small control up to 44dp on every edge, and one that meets it not at all', () => {
    expect(hitSlopFor(32)).toEqual({ top: 6, bottom: 6, left: 6, right: 6 });
    expect(hitSlopFor(38)).toEqual({ top: 3, bottom: 3, left: 3, right: 3 });
    expect(hitSlopFor(44)).toEqual({ top: 0, bottom: 0, left: 0, right: 0 });
    expect(hitSlopFor(52)).toEqual({ top: 0, bottom: 0, left: 0, right: 0 });
  });

  it('judges a control by its effective (size + hitSlop) extent', () => {
    expect(meetsMinTouchTarget({ width: 44, height: 44 })).toBe(true);
    expect(meetsMinTouchTarget({ width: 32, height: 32 })).toBe(false);
    expect(meetsMinTouchTarget({ width: 32, height: 32 }, hitSlopFor(32))).toBe(true);
    expect(meetsMinTouchTarget({ width: 32, height: 32 }, 6)).toBe(true);
    // Asymmetric hitSlop: only the padded edges count.
    expect(meetsMinTouchTarget({ width: 32, height: 44 }, { left: 6, right: 6 })).toBe(true);
    expect(meetsMinTouchTarget({ width: 32, height: 44 }, { left: 6 })).toBe(false);
  });
});
