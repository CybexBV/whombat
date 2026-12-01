import { describe, expect, it } from 'vitest';
import { compareBytes, compareItemKeys, cutRanges, inRange } from './ranges';

describe('import ranges', () => {
  it('sorts by bytes, as Postgres does under the "C" collation', () => {
    expect(['b', 'B', 'a', '10', '9', 'é'].sort(compareBytes)).toEqual(['10', '9', 'B', 'a', 'b', 'é']);
    expect(compareItemKeys({ code: '1300', ref: 'z' }, { code: '1600', ref: 'a' })).toBeLessThan(0);
    expect(compareItemKeys({ code: '1300', ref: 'b' }, { code: '1300', ref: 'a' })).toBeGreaterThan(0);
  });

  it('cuts sorted keys into ranges that cover every key, open at both ends', () => {
    const keys = ['a', 'b', 'c', 'd', 'e'];
    const ranges = cutRanges(keys, 2, (k) => k);
    expect(ranges.map((r) => [r.lo, r.hi, r.items])).toEqual([
      [null, 'c', ['a', 'b']],
      ['c', 'e', ['c', 'd']],
      ['e', null, ['e']],
    ]);
    // A key the file no longer names still falls in exactly one range.
    for (const key of ['0', 'bb', 'cz', 'zz'])
      expect(ranges.filter((r) => inRange(key, r, compareBytes))).toHaveLength(1);
  });

  it('gives one range for everything when there is nothing to cut', () => {
    expect(cutRanges([], 10, (k: string) => k)).toEqual([{ lo: null, hi: null, items: [] }]);
    expect(cutRanges(['a'], 10, (k) => k)).toEqual([{ lo: null, hi: null, items: ['a'] }]);
  });
});
