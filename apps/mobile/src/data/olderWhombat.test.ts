import { ApiError, PROBLEM_WORDS } from '@whombat/client';
import { describe, expect, it } from 'vitest';
import { olderWhombat, olderWhombatProblem } from './olderWhombat';

describe('an action the box can’t do', () => {
  it('says an older Whombat needs an update, and keeps the server’s own words', () => {
    const older = new ApiError(
      404,
      'unknown',
      'No operation prompts.list',
      { error: { code: 'unknown_op', message: 'No operation prompts.list' } },
      'prompts.list',
    );
    expect(olderWhombat(older)).toBe(true);
    expect(olderWhombatProblem(older)).toBe(PROBLEM_WORDS.whombatUpdate);
    const refused = new ApiError(400, 'validation_failed', 'T3 Code didn’t answer.', null, 'prompts.list');
    expect(olderWhombat(refused)).toBe(false);
    expect(olderWhombatProblem(refused)).toBe('T3 Code didn’t answer.');
  });
});
