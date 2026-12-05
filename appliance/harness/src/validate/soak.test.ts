import { describe, expect, it } from 'vitest';
import { judge, type SoakSample } from './soak-rss.ts';

const series = (
  rss: (n: number) => number,
  pids: (n: number) => number[] = () => [10, 11],
  n = 40,
): SoakSample[] =>
  Array.from({ length: n }, (_, i) => ({
    t: i * 15_000,
    rss: { runtime: rss(i) },
    pids: { runtime: pids(i) },
  }));

describe('soak verdict', () => {
  it.each([
    ['flat memory passes', series(() => 300), 'ok'],
    ['sustained growth fails', series((i) => 300 + i * 10), 'growth'],
    [
      'a restart fails',
      series(
        () => 300,
        (i) => (i < 20 ? [10, 11] : [20, 21]),
      ),
      'restarted',
    ],
  ] as const)('%s', (_name, samples, verdict) => {
    const v = judge([...samples], 60_000);
    expect(v.services.runtime?.verdict).toBe(verdict);
    expect(v.ok).toBe(verdict === 'ok');
  });
});
