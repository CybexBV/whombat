import type { HomeOverview } from '@whombat/client/home-box-app';
import { describe, expect, it, vi } from 'vitest';
import {
  type HomeGlanceConnection,
  type HomeGlanceRead,
  type HomeGlanceWords,
  homeDoorPath,
  homeDoors,
  homeGlanceView,
  homeRoomPath,
  watchHomeGlance,
} from './homeGlance';

const WORDS: HomeGlanceWords = {
  calm: 'All calm',
  using: 'Using now',
  fromSun: (power) => `${power} from the sun`,
  lights: 'Lights',
  lightsOn: (n) => `${n} on`,
  lightsIn: (rooms) => `in ${rooms} rooms`,
  lightsOff: 'All off',
  open: 'Windows and doors',
  openNone: 'All closed',
};

const room = (id: string, name: string, temperature: number | null = null, outside = false) => ({
  id,
  name,
  floor: 'ground',
  outside,
  temperature,
  facts: [],
  devices: 2,
});

function overview(over: Partial<HomeOverview> = {}): HomeOverview {
  return {
    mode: 'home',
    devices: 12,
    values: 40,
    tiles: {
      lights: { on: 3, of: 9, rooms: 2 },
      open: { count: 1, first: { device: 'back-door', name: 'Back door', room: 'Kitchen' } },
      using: { watts: 1240, fromSun: 410 },
      battery: null,
      outside: null,
    },
    floors: [
      {
        id: 'ground',
        name: 'Ground floor',
        rooms: [
          room('living', 'Living room', 21.5),
          room('kitchen', 'Kitchen'),
          room('garden', 'Garden', 9, true),
        ],
      },
    ],
    noRoom: { devices: 0, kinds: [] },
    compare: null,
    pause: { paused: false, since: null, by: null },
    health: { ok: 12, notResponding: 0, batteryLow: 0, unknown: 0 },
    ...over,
  } as HomeOverview;
}

describe('your homes, as each says now', () => {
  it('shows only what the home said: power, lights, what is open and its rooms inside', () => {
    const view = homeGlanceView(overview(), WORDS, 'en');
    expect(view.tone).toBe('calm');
    expect(view.state).toBe('All calm');
    expect(view.statePath).toBeNull();
    expect(view.tiles.map((t) => [t.key, t.value, t.sub])).toEqual([
      ['using', '1.2 kW', '410 W from the sun'],
      ['lights', '3 on', 'in 2 rooms'],
      ['open', '1', 'Back door'],
    ]);
    // The garden is outside: it is no room to open.
    expect(view.rooms).toEqual([
      { id: 'living', name: 'Living room', temperature: '21.5 °C' },
      { id: 'kitchen', name: 'Kitchen', temperature: '' },
    ]);
    expect(view.moreRooms).toBe(0);
  });

  it('leaves out power the home doesn’t measure and writes Dutch numbers', () => {
    const view = homeGlanceView(
      overview({
        tiles: {
          lights: { on: 0, of: 4, rooms: 0 },
          open: { count: 0, first: null },
          using: null,
          battery: null,
          outside: null,
        },
      }),
      WORDS,
      'nl',
    );
    expect(view.tiles.map((t) => t.key)).toEqual(['lights', 'open']);
    expect(view.tiles.map((t) => t.value)).toEqual(['All off', 'All closed']);
    expect(view.rooms[0]?.temperature).toBe('21,5 °C');
  });

  it('says devices that need a look before a pause, and leads to the page that acts on it', () => {
    const look = homeGlanceView(
      overview({
        health: { ok: 9, notResponding: 2, batteryLow: 1, unknown: 0 },
        pause: { paused: true, since: null, by: null },
      }),
      WORDS,
      'en',
    );
    expect(look.tone).toBe('warn');
    expect(look.state).toContain('3');
    expect(look.statePath).toBe('/devices');

    const paused = homeGlanceView(overview({ pause: { paused: true, since: null, by: null } }), WORDS, 'en');
    expect(paused.tone).toBe('info');
    expect(paused.statePath).toBe('');
  });

  it('names at most six rooms and counts the rest', () => {
    const many = Array.from({ length: 9 }, (_, i) => room(`r${i}`, `Room ${i}`));
    const view = homeGlanceView(overview({ floors: [{ id: 'f', name: 'F', rooms: many }] }), WORDS, 'en');
    expect(view.rooms).toHaveLength(6);
    expect(view.moreRooms).toBe(3);
  });
});

describe('the doors into a home’s pages', () => {
  it('open Rooms, Energy, Devices, a new automation and Ask, and carry nothing but the page', () => {
    expect(homeDoors({ major: 2, minor: 47 })).toEqual(['rooms', 'energy', 'devices', 'routine', 'ask']);
    expect(homeDoors(null).map(homeDoorPath)).toEqual([
      '/rooms',
      '/energy',
      '/devices',
      '/automations/new',
      '/assistant',
    ]);
    for (const key of homeDoors(null)) expect(homeDoorPath(key)).not.toMatch(/[?#]/);
    expect(homeRoomPath('living room/1')).toBe('/rooms/living%20room%2F1');
  });

  it('offer no new automation on a home too old for automations', () => {
    expect(homeDoors({ major: 2, minor: 0 })).not.toContain('routine');
  });
});

/** A home's session the test opens, closes and speaks for. */
function fakeConnection() {
  let phase: 'open' | 'closed' = 'closed';
  const listeners = new Set<() => void>();
  const live = new Set<(event: unknown) => void>();
  const connection = {
    state: () => ({ phase }),
    subscribe: (l: () => void) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    session: () => null,
    onLive: (l: (event: unknown) => void) => {
      live.add(l);
      return () => live.delete(l);
    },
  } as unknown as HomeGlanceConnection;
  return {
    connection,
    open() {
      phase = 'open';
      for (const l of [...listeners]) l();
    },
    close() {
      phase = 'closed';
      for (const l of [...listeners]) l();
    },
    say(event: unknown) {
      for (const l of [...live]) l(event);
    },
    listening: () => listeners.size + live.size,
  };
}

describe('reading a home while the Inbox shows', () => {
  it('reads once the session opens, again when the home says something changed, and stops with the Inbox', async () => {
    const home = fakeConnection();
    const read = vi.fn(async () => overview());
    const seen: HomeGlanceRead[] = [];
    const watch = watchHomeGlance(home.connection, (r) => seen.push(r), { read, now: () => 42 });
    expect(read).not.toHaveBeenCalled();

    home.open();
    await vi.waitFor(() => expect(seen).toHaveLength(1));
    expect(seen[0]).toMatchObject({ kind: 'read', at: 42 });

    home.say({ type: 'read_again' });
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));

    watch.stop();
    expect(home.listening()).toBe(0);
    home.say({ type: 'read_again' });
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('clears the last reading on sign-out and discards a late reply even after reopening', async () => {
    const home = fakeConnection();
    const seen: HomeGlanceRead[] = [];
    let reply!: (result: HomeOverview) => void;
    const stale = new Promise<HomeOverview>((resolve) => {
      reply = resolve;
    });
    const read = vi
      .fn(async () => overview())
      .mockResolvedValueOnce(overview())
      .mockReturnValueOnce(stale);
    const watch = watchHomeGlance(home.connection, (r) => seen.push(r), { read });
    home.open();
    await vi.waitFor(() => expect(seen).toHaveLength(1));
    home.say({ type: 'read_again' });
    home.close();
    expect(seen.at(-1)).toEqual({ kind: 'waiting' });
    home.open();
    reply(overview({ devices: 99 }));
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(3));
    await vi.waitFor(() => expect(seen.at(-1)?.kind).toBe('read'));
    expect(seen).toHaveLength(3);
    expect(seen.at(-1)).toMatchObject({ overview: { devices: 12 } });
    watch.stop();
  });

  it('gives up on a read the home never answers', async () => {
    const home = fakeConnection();
    home.open();
    const seen: HomeGlanceRead[] = [];
    watchHomeGlance(home.connection, (r) => seen.push(r), {
      read: () => new Promise<never>(() => {}),
      deadlineMs: 5,
    });
    await vi.waitFor(() => expect(seen).toEqual([{ kind: 'failed' }]));
  });

  it('says it couldn’t read when the home doesn’t answer', async () => {
    const home = fakeConnection();
    home.open();
    const seen: HomeGlanceRead[] = [];
    watchHomeGlance(home.connection, (r) => seen.push(r), { read: async () => null });
    await vi.waitFor(() => expect(seen).toEqual([{ kind: 'failed' }]));
  });
});
