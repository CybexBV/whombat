import { describe, expect, it } from 'vitest';
import { attemptsAfterRequeue } from './requeue';

describe('the attempt a turn queued again keeps', () => {
  it('goes back one for an attempt that doesn’t count, so the turn keeps its retries', () => {
    expect(attemptsAfterRequeue({ attempts: 1, engine: 'hermes' }, true)).toBe(0);
    expect(attemptsAfterRequeue({ attempts: 1, engine: 'hermes' }, false)).toBe(1);
  });

  it('never goes back for Digger, which reads its record of earlier writes only on a higher attempt', () => {
    expect(attemptsAfterRequeue({ attempts: 1, engine: 'digger' }, true)).toBe(1);
    expect(attemptsAfterRequeue({ attempts: 2, engine: 'digger' }, false)).toBe(2);
  });
});
