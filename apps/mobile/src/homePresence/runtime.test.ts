/**
 * Who's home on a locked phone: the phone's list of Home boxes can't be read until the app comes to the front, so a
 * report gives up after a short wait instead of holding the queue, and a later crossing is still noted. And “almost
 * home”: which Home boxes hear the minutes.
 */
import {
  type GeofencePlaces,
  geofenceRegionId,
  HOME_ARRIVAL_MINOR,
  readGeofenceTargets,
  writeGeofenceTargets,
} from '@whombat/client/home-box-app';
import { afterEach, describe, expect, it, vi } from 'vitest';

const phone = vi.hoisted(() => ({
  file: null as string | null,
  sent: 0,
  own: [] as { box: string; joined: string }[],
  // The secure store answers only once the app comes to the front.
  ready: new Promise<void>(() => {}),
  minor: 0,
  /** An open session with the Home box; without one a connection is an error. */
  call: null as ((name: string, input: Record<string, unknown>) => Promise<unknown>) | null,
}));

vi.mock('../homeBoxApp/native', () => ({
  nativeHomeDevice: () => ({
    own: {
      list: () => phone.own,
      ready: phone.ready,
      put() {},
      remove() {},
      subscribe: () => () => {},
    },
    demo: null,
  }),
}));
vi.mock('../homeBoxApp/scope', () => ({
  connectHomeBox: () => {
    phone.sent++;
    const { call } = phone;
    if (!call) throw new Error('not in this test');
    const you = { person: 'elise', role: 'member' };
    const session = { state: () => ({ state: 'open', you, route: 'own_link', way: 'way' }), call };
    return {
      state: () => ({ phase: 'open', you, api: { major: 2, minor: phone.minor } }),
      session: () => session,
      subscribe: () => () => {},
      close: () => {},
    };
  },
}));
vi.mock('../managed/expoStores', () => ({
  documentTextFile: () => ({
    read: () => phone.file,
    write: (text: string) => {
      phone.file = text;
    },
    remove: () => {
      phone.file = null;
    },
  }),
}));
vi.mock('./phone', () => ({
  phoneGeofenceOs: { watch: async () => {}, fix: async () => null },
  homeLocationAccess: async () => 'always',
  within: (work: Promise<unknown>) => work,
}));

const { homeGeofence, OWN_READ_WAIT_MS } = await import('./runtime');

const BOX = 'box_linden01';

afterEach(() => {
  vi.useRealTimers();
});

describe('who’s home on a locked phone', () => {
  it('lets a report go when the Home boxes can’t be read, so the next crossing is still noted', async () => {
    vi.useFakeTimers();
    phone.file = writeGeofenceTargets([
      {
        box: BOX,
        centre: { latitude: 52, longitude: 5 },
        radiusM: 150,
        seen: { state: 'away', at: Date.now() },
        sent: null,
      },
    ]);
    const engine = homeGeofence();
    let flushed = false;
    let crossed = false;
    void engine.flush().then(() => {
      flushed = true;
    });
    void engine.crossing(geofenceRegionId('inner', BOX), 'enter').then(() => {
      crossed = true;
    });

    await vi.advanceTimersByTimeAsync(OWN_READ_WAIT_MS * 2 + 100);
    expect(flushed).toBe(true);
    expect(crossed).toBe(true);
    // Back home is kept to send at the next chance; nothing was sent.
    expect(readGeofenceTargets(phone.file)[0]?.seen?.state).toBe('home');
    expect(readGeofenceTargets(phone.file)[0]?.sent).toBeNull();
    expect(phone.sent).toBe(0);
  });
});

describe('almost home from this phone', () => {
  const MIN = 60_000;
  const circle = { id: 'home', latitude: 52, longitude: 5, radiusM: 150 };

  /** Halfway home with nine minutes to go: what this phone says, and what it remembers after. */
  async function halfway({ minor = HOME_ARRIVAL_MINOR, arrival = true } = {}) {
    const now = Date.now();
    const settings = { sharing: true, device: false, history: false, arrival };
    const call = vi.fn(async (_name: string, _input: Record<string, unknown>) => ({
      revision: 4,
      source: 'this',
      settings,
    }));
    phone.own = [{ box: BOX, joined: '2026-01-10' }];
    phone.ready = Promise.resolve();
    phone.minor = minor;
    phone.call = call;
    const places: GeofencePlaces = {
      person: 'elise',
      joined: '2026-01-10',
      revision: 4,
      circles: [circle],
      seen: { place: 'away', at: now },
      sent: { place: 'away', at: now },
      arrival: true,
      trip: {
        from: 'pl_1234567890abcdef',
        leftAt: now - 9 * MIN,
        distanceM: 6_000,
        halfAt: now,
        expected: now + 9 * MIN - 1_000,
      },
    };
    phone.file = writeGeofenceTargets([
      { box: BOX, centre: circle, radiusM: 150, seen: null, sent: null, places },
    ]);
    await homeGeofence().flush();
    return {
      told: call.mock.calls.flatMap(([, input]) => (input.action === 'arrival' ? [input] : [])),
      kept: readGeofenceTargets(phone.file)[0]?.places,
    };
  }

  it('tells the Home box the minutes and nothing about the route', async () => {
    const { told, kept } = await halfway();
    expect(told).toEqual([{ action: 'arrival', at: expect.any(String), revision: 4, minutes: 9 }]);
    expect(kept?.trip?.told).toBe(true);
  });

  it('says nothing to an older Home box and stops following the trip', async () => {
    const { told, kept } = await halfway({ minor: HOME_ARRIVAL_MINOR - 1 });
    expect(told).toEqual([]);
    expect(kept).not.toHaveProperty('trip');
  });

  it('says nothing once the person turned it off elsewhere', async () => {
    const { told, kept } = await halfway({ arrival: false });
    expect(told).toEqual([]);
    expect(kept).not.toHaveProperty('trip');
    expect(kept).not.toHaveProperty('arrival');
  });
});
