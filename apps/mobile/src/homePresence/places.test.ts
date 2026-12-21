import { createGeofenceEngine, type GeofenceTarget, type HomeAppApi } from '@whombat/client/home-box-app';
import { describe, expect, it, vi } from 'vitest';
import { type Config, enablePlaces, syncPlaces } from './places';

const member = { box: 'box_birch', person: 'resident', joined: '2026-01-01' };
const config: Config = {
  revision: 1,
  source: 'none',
  settings: { sharing: false, device: false, history: false },
  places: [{ id: 'home', icon: 'home', name: 'Home', latitude: 52, longitude: 5, radiusM: 150 }],
};
const active: Config = { ...config, source: 'this', settings: { ...config.settings, sharing: true } };
function setup() {
  let records: GeofenceTarget[] = [];
  const watch = vi.fn(async () => {});
  const engine = createGeofenceEngine({
    os: { watch },
    store: {
      read: async () => records,
      write: async (next) => {
        records = next;
      },
    },
    send: async () => 'sent',
  });
  const call = vi.fn(async (name: string, input: { action?: string }) => {
    if (name === 'presence') return { places: true, sharing: false };
    if (input.action === 'source') return active;
    return config;
  });
  return { app: { call } as unknown as HomeAppApi, call, watch, engine };
}

describe('automatic place sharing on a phone', () => {
  it('does not change sharing when background access is refused or the session changes', async () => {
    const { app, engine, call, watch } = setup();
    const allowed = await enablePlaces(
      app,
      member,
      config,
      async () => 'while_using',
      engine,
      () => true,
    );
    expect(allowed).toBe('while_using');
    let current = true;
    await expect(
      enablePlaces(
        app,
        member,
        config,
        async () => {
          current = false;
          return 'always';
        },
        engine,
        () => current,
      ),
    ).rejects.toThrow();
    expect(call).not.toHaveBeenCalled();
    expect(watch).not.toHaveBeenCalled();
  });
  it('enables ordinary presence, named places and this source only after consent', async () => {
    const { app, engine, call } = setup();
    await enablePlaces(
      app,
      member,
      config,
      async () => 'always',
      engine,
      () => true,
    );
    expect(call.mock.calls.slice(2)).toEqual([
      ['presence.share.set', { sharing: true }],
      ['presence.places', { action: 'settings', settings: { sharing: true, history: false, device: false } }],
      ['presence.places', { action: 'source', enabled: true }],
    ]);
    const [target] = await engine.targets();
    expect(target?.places?.person).toBe(member.person);
    expect(target?.places?.circles[0]).not.toHaveProperty('name');
  });
  it('a fresh read can move or retire a watch, never start one or undo a pause', async () => {
    const { engine, watch } = setup();
    await syncPlaces(engine, member, active, () => true);
    expect(watch).not.toHaveBeenCalled();
    await syncPlaces(engine, member, active, () => true, { starting: true });
    await syncPlaces(engine, member, active, () => true, { renew: true });
    expect(watch).toHaveBeenCalledTimes(2);
    const changed = { ...active, revision: 2, places: active.places.map((p) => ({ ...p, radiusM: 500 })) };
    await syncPlaces(engine, member, changed, () => true);
    expect((await engine.targets())[0]?.radiusM).toBe(500);
    await syncPlaces(engine, member, { ...changed, source: 'other' }, () => true);
    await syncPlaces(engine, member, active, () => true);
    expect(await engine.targets()).toEqual([]);
  });
  it('starts the watch again when almost home is turned on or off, and only then', async () => {
    const { engine, watch } = setup();
    const shows = (arrival: boolean): Config => ({ ...active, settings: { ...active.settings, arrival } });
    const arrival = async () => (await engine.targets())[0]?.places?.arrival;
    await syncPlaces(engine, member, shows(false), () => true, { starting: true });
    expect(await arrival()).toBeUndefined();
    // Two screens hearing of the same change start it once.
    await Promise.all([
      syncPlaces(engine, member, shows(true), () => true),
      syncPlaces(engine, member, shows(true), () => true),
    ]);
    expect(await arrival()).toBe(true);
    expect(watch).toHaveBeenCalledTimes(2);
    await syncPlaces(engine, member, shows(false), () => true);
    expect(await arrival()).toBeUndefined();
    expect(watch).toHaveBeenCalledTimes(3);
    // An older Home box says nothing about it.
    await syncPlaces(engine, member, active, () => true);
    expect(watch).toHaveBeenCalledTimes(3);
  });
  it('withdraws this source if the OS cannot register any regions', async () => {
    const { app, engine, call, watch } = setup();
    watch.mockRejectedValueOnce(new Error('registration'));
    await expect(
      enablePlaces(
        app,
        member,
        config,
        async () => 'always',
        engine,
        () => true,
      ),
    ).rejects.toThrow();
    expect(call).toHaveBeenLastCalledWith('presence.places', { action: 'source', enabled: false });
    expect(await engine.targets()).toEqual([]);
  });
});
