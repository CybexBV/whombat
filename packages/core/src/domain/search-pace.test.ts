import { describe, expect, it } from 'vitest';
import { SearchPace } from './search-pace.js';

const headers = (h: Record<string, string>) => (name: string) => h[name] ?? null;

describe('SearchPace', () => {
  it('gives searches that start together a second of their own each', () => {
    const pace = new SearchPace(1_000);
    expect([pace.reserve(5_000), pace.reserve(5_000), pace.reserve(5_000)]).toEqual([0, 1_000, 2_000]);
    // Nobody waits once the moment has passed.
    expect(pace.reserve(9_000)).toBe(0);
  });

  it('goes faster on a key that takes more a second', () => {
    const pace = new SearchPace();
    pace.learn(headers({ 'x-ratelimit-policy': '20;w=1, 0;w=2592000' }));
    pace.reserve(0);
    expect(pace.reserve(0)).toBeLessThan(100);
    // An answer that says nothing about it changes nothing.
    pace.learn(headers({}));
    pace.reserve(10_000);
    expect(pace.reserve(10_000)).toBeLessThan(100);
  });

  it('retries a refusal of a second, never a used-up month', () => {
    const pace = new SearchPace();
    expect(pace.retryMs(headers({}))).toBeGreaterThanOrEqual(1_000);
    expect(
      pace.retryMs(headers({ 'x-ratelimit-limit': '1, 1000', 'x-ratelimit-remaining': '0, 412' })),
    ).toBeGreaterThanOrEqual(1_000);
    expect(
      pace.retryMs(headers({ 'x-ratelimit-limit': '1, 1000', 'x-ratelimit-remaining': '0, 0' })),
    ).toBeNull();
    // No monthly limit reads as 0 too.
    expect(
      pace.retryMs(headers({ 'x-ratelimit-limit': '50, 0', 'x-ratelimit-remaining': '0, 0' })),
    ).not.toBeNull();
    expect(pace.retryMs(headers({ 'retry-after': '3600' }))).toBeNull();
  });
});
