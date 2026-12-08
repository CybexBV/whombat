/** The push refs the app learned stay bounded. */
import { describe, expect, it } from 'vitest';
import { CappedRefs, KNOWN_REFS_MAX, knownPushRefs } from './knownRefs';

describe('known push refs', () => {
  it('drops the oldest ref past the cap', () => {
    const refs = new CappedRefs<number>(3);
    for (const n of [1, 2, 3, 4]) refs.set(`ref_${n}`, n);
    expect([...refs.keys()]).toEqual(['ref_2', 'ref_3', 'ref_4']);
  });

  it('counts a ref learned again as new', () => {
    const refs = new CappedRefs<number>(2);
    refs.set('ref_1', 1);
    refs.set('ref_2', 2);
    refs.set('ref_1', 1);
    refs.set('ref_3', 3);
    expect([...refs.keys()]).toEqual(['ref_1', 'ref_3']);
  });

  it('the app’s own map holds at most its cap', () => {
    knownPushRefs.clear();
    for (let n = 0; n < KNOWN_REFS_MAX + 5; n++) knownPushRefs.set(`ref_${n}`, 'gone');
    expect(knownPushRefs.size).toBe(KNOWN_REFS_MAX);
    expect(knownPushRefs.has('ref_0')).toBe(false);
    knownPushRefs.clear();
  });
});
