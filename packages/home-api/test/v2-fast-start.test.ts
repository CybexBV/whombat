import { describe, expect, it } from 'vitest';
import {
  AppFrame,
  HOME_API,
  HOME_FAST_START_MINOR,
  homeFastStartSpoken,
  packAppWelcomeStart,
} from '../src/v2/index.js';

const BASE_WELCOME = {
  t: 'app_welcome' as const,
  api: { major: 2, minor: 18 },
  you: { person: 'hp_abcdefghij234567', name: 'Alex', role: 'owner' as const },
  way: 'hw_abcdefghij234567',
  route: 'own_link' as const,
};

describe('Home API 2.18: fast start on app session open', () => {
  it('announces minor 18 and detects support from Home API versions', () => {
    expect(HOME_FAST_START_MINOR).toBe(18);
    expect(HOME_API.minor).toBeGreaterThanOrEqual(HOME_FAST_START_MINOR);
    expect(homeFastStartSpoken({ major: 2, minor: 18 })).toBe(true);
    expect(homeFastStartSpoken({ major: 2, minor: 19 })).toBe(true);
    expect(homeFastStartSpoken({ major: 2, minor: 17 })).toBe(false);
    expect(homeFastStartSpoken({ major: 1, minor: 18 })).toBe(false);
    expect(homeFastStartSpoken(null)).toBe(false);
  });

  it('parses app_hello and app_welcome both with and without start', () => {
    const helloWithStart = AppFrame.parse({
      t: 'app_hello',
      api: { major: 2, minor: 18 },
      lang: 'en',
      app: { kind: 'phone', version: '4.26.0' },
      start: {},
    });
    expect(helloWithStart.t).toBe('app_hello');
    if (helloWithStart.t === 'app_hello') expect(helloWithStart.start).toEqual({});

    const helloWithoutStart = AppFrame.parse({
      t: 'app_hello',
      api: { major: 2, minor: 17 },
      lang: 'en',
      app: { kind: 'phone', version: '4.25.0' },
    });
    expect(helloWithoutStart.t).toBe('app_hello');
    if (helloWithoutStart.t === 'app_hello') expect(helloWithoutStart.start).toBeUndefined();

    const welcome = AppFrame.parse({
      ...BASE_WELCOME,
      start: {
        dashboards: { dashboards: [], start: null },
        pause: { paused: false, since: null, by: null },
        favourites: { items: [] },
      },
    });
    expect(welcome.t).toBe('app_welcome');
    if (welcome.t === 'app_welcome') {
      expect(welcome.start?.dashboards).toEqual({ dashboards: [], start: null });
      expect(welcome.start?.pause).toEqual({ paused: false, since: null, by: null });
      expect(welcome.start?.favourites).toEqual({ items: [] });
    }
  });

  it('packs start fields in priority order within the byte budget', () => {
    const start = {
      dashboards: { dashboards: [], start: null },
      pause: { paused: false, since: null, by: null },
      favourites: { items: [] },
    };
    const full = packAppWelcomeStart(BASE_WELCOME, start);
    expect(full).toEqual(start);

    // Tight budget keeps highest-priority fields (dashboards, pause) and drops lower-priority overflow.
    const baseSize = Buffer.byteLength(
      JSON.stringify({ ...BASE_WELCOME, start: { dashboards: start.dashboards } }),
    );
    const tight = packAppWelcomeStart(BASE_WELCOME, start, baseSize + 5);
    expect(tight?.dashboards).toEqual({ dashboards: [], start: null });
    expect(tight?.favourites).toBeUndefined();

    // Impossible budget drops start completely rather than overflowing the frame.
    expect(packAppWelcomeStart(BASE_WELCOME, start, 50)).toBeUndefined();
  });
});
