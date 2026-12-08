import { describe, expect, it } from 'vitest';
import { PROJECT_SHOTS_MAX, roomFor, screenKey } from './shots';

describe('room for a stage’s pictures', () => {
  const m = { stages: ['design', 'frontend'] as const };
  const full = (view: (i: number) => string) =>
    Array.from({ length: PROJECT_SHOTS_MAX }, (_, i) => ({ stage: 'frontend' as const, view: view(i) }));

  it('lets a full stage send its own screens again, not a new one', () => {
    const shots = full((i) => screenKey({ stages: [...m.stages] }, 'frontend', `Screen ${i}`));
    expect(roomFor(shots, 'frontend', screenKey({ stages: [...m.stages] }, 'frontend', 'Screen 3'))).toBe(
      true,
    );
    expect(roomFor(shots, 'frontend', screenKey({ stages: [...m.stages] }, 'frontend', 'Screen 99'))).toBe(
      false,
    );
  });

  it('knows a screen kept under its plain name before the release that keeps stages apart', () => {
    const shots = full((i) => `Screen ${i}`);
    expect(roomFor(shots, 'frontend', screenKey({ stages: [...m.stages] }, 'frontend', 'Screen 3'))).toBe(
      true,
    );
  });
});
