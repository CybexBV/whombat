/** What a refused or failed switch of a device in House says on the run page (docs/decisions/house-moving.md). */
import { describe, expect, it } from 'vitest';
import { houseStepProblemOf } from './house-step';

describe('houseStepProblemOf', () => {
  it('names a device gone, a source not answering, the owner rule and anything else', () => {
    expect(houseStepProblemOf('not_found')).toBe('gone');
    expect(houseStepProblemOf('owner_only')).toBe('owner_only');
    for (const code of ['not_answering', 'not_reached', 'unavailable', 'source_changed'])
      expect(houseStepProblemOf(code)).toBe('not_answering');
    expect(houseStepProblemOf('not_confirmed')).toBe('not_confirmed');
    expect(houseStepProblemOf('refused')).toBe('failed');
    expect(houseStepProblemOf(null)).toBe('failed');
  });
});
