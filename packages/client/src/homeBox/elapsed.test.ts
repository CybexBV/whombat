/**
 * Time passed on this device (`./elapsed`): read from its steady clock, which a step of the wall clock never moves, and
 * from the wall clock where the device has no steady clock.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { elapsedNow } from './elapsed';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('elapsedNow', () => {
  it('counts only time passed, whichever way the wall clock steps', () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] });
    const start = elapsedNow();
    vi.setSystemTime(Date.now() + 3_600_000);
    expect(elapsedNow() - start).toBe(0);
    vi.advanceTimersByTime(5_000);
    vi.setSystemTime(Date.now() - 2 * 3_600_000);
    expect(elapsedNow() - start).toBe(5_000);
  });

  it('reads the wall clock where the device has no steady clock', () => {
    const wall = Date.parse('2026-12-12T14:30:00+01:00');
    vi.useFakeTimers({ toFake: ['Date'], now: wall });
    vi.stubGlobal('performance', undefined);
    const without = elapsedNow();
    vi.stubGlobal('performance', {});
    const withoutNow = elapsedNow();
    vi.unstubAllGlobals();
    expect(without).toBe(wall);
    expect(withoutNow).toBe(wall);
  });
});
