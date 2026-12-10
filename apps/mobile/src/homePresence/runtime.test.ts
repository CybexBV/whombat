/**
 * Who's home on a locked phone: the phone's list of Home boxes can't be read until the app comes to the front, so a
 * report gives up after a short wait instead of holding the queue, and a later crossing is still noted.
 */
import { geofenceRegionId, readGeofenceTargets, writeGeofenceTargets } from '@whombat/client/home-box-app';
import { afterEach, describe, expect, it, vi } from 'vitest';

const phone = vi.hoisted(() => ({ file: null as string | null, sent: 0 }));

vi.mock('../homeBoxApp/native', () => ({
  nativeHomeDevice: () => ({
    // The secure store answers only once the app comes to the front.
    own: {
      list: () => [],
      ready: new Promise<void>(() => {}),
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
    throw new Error('not in this test');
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
vi.mock('./phone', () => ({ phoneGeofenceOs: { watch: async () => {}, fix: async () => null } }));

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
