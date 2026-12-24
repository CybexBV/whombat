import { describe, expect, it } from 'vitest';
import { shortVersion, versionsBehind } from './security-card';

describe('versions on the security card', () => {
  it('shows the part a person reads', () => {
    expect(
      ['152.0.7977.82-1~deb12u1', 'v3.3.3', '1:9.20.30-1~deb13u1', '3.4.1', '2026.12.3', 'latest'].map(
        shortVersion,
      ),
    ).toEqual(['152.0.7977.82', '3.3.3', '9.20.30', '3.4.1', '2026.12.3', 'latest']);
  });

  it('counts how many releases it is behind, at the first number that differs', () => {
    expect(versionsBehind('152.0.7977.82-1~deb12u1', '156.0.8078.159-1~deb12u1')).toEqual({
      part: 0,
      count: 4,
    });
    expect(versionsBehind('v3.3.3', '3.4.0')).toEqual({ part: 1, count: 1 });
    expect(versionsBehind('3.4.1', '3.4.3')).toEqual({ part: 2, count: 2 });
    for (const [a, b] of [
      ['3.4.3', '3.4.1'],
      ['3.4.3-1', '3.4.3-2'],
      ['latest', '3.4.3'],
    ] as const)
      expect(versionsBehind(a, b)).toBeNull();
  });
});
