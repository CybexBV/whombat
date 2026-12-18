import { HomeBoxV2Error } from '@whombat/client/home-box/v2';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type HomeWidgetFavourite, homeWidgetSnapshot, readHomeWidgetSnapshot } from './homeWidget';
import {
  type HomeWidgetConnection,
  type HomeWidgetLiveEvent,
  homeWidgetLeftBehind,
  runHomeWidgetTap,
  startHomeWidgetSync,
} from './homeWidgetSync';

const BOX = 'box_kitchen01';
const KEY = 'k'.repeat(43);

const lamp = (on: boolean): HomeWidgetFavourite => ({
  kind: 'value',
  value: 'dev_lamp.on',
  device: 'dev_lamp',
  deviceName: 'Kitchen lamp',
  name: 'Light',
  roomName: 'Kitchen',
  reading: { kind: 'on', on },
  control: { word: 'on', range: { kind: 'on' } },
});

/** A stand-in for a Home box's connection: its state, its calls and its live messages, set by the test. */
function fakeConnection(minor = 8) {
  let state: ReturnType<HomeWidgetConnection['state']> = { phase: 'connecting' };
  const listeners = new Set<() => void>();
  const live = new Set<(event: HomeWidgetLiveEvent) => void>();
  const call = vi.fn(async (name: string, _input: unknown): Promise<unknown> => {
    if (name === 'favourites') return { items: [lamp(true)] };
    if (name === 'lights.off') return { switched: 3, alreadyOff: 1, failed: [] };
    return {};
  });
  const connection: HomeWidgetConnection = {
    state: () => state,
    subscribe: (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    session: () => (state.phase === 'open' ? { call } : null),
    onLive: (l) => {
      live.add(l);
      return () => live.delete(l);
    },
  };
  return {
    connection,
    call,
    open() {
      state = { phase: 'open', api: { major: 2, minor } };
      for (const l of [...listeners]) l();
    },
    set(next: ReturnType<HomeWidgetConnection['state']>) {
      state = next;
      for (const l of [...listeners]) l();
    },
    send(event: HomeWidgetLiveEvent) {
      for (const l of [...live]) l(event);
    },
  };
}

function fakeStore() {
  let saved: string | null = null;
  return {
    save: vi.fn(async (json: string) => {
      saved = json;
    }),
    clear: vi.fn(async (_box: string) => {
      saved = null;
    }),
    saved: () => saved,
    snapshot: () => readHomeWidgetSnapshot(saved),
  };
}

const settle = () => new Promise((r) => setTimeout(r, 0));

afterEach(() => {
  vi.useRealTimers();
});

describe('keeping the widget up to date', () => {
  it('writes the favourites once the session opens, and patches them from live readings', async () => {
    const box = fakeConnection();
    const store = fakeStore();
    const stop = startHomeWidgetSync({
      box: BOX,
      connection: box.connection,
      boxName: () => 'Home',
      locale: () => 'en-GB',
      store,
      newKey: () => KEY,
      settleMs: 0,
    });
    expect(box.call).not.toHaveBeenCalled();
    box.open();
    await settle();
    expect(box.call).toHaveBeenCalledWith('favourites', {});
    expect(store.snapshot()).toMatchObject({ box: BOX, boxName: 'Home', key: KEY });
    expect(store.snapshot()?.tiles[0]?.on).toBe(true);

    box.send({
      type: 'message',
      message: { kind: 'values', changes: [{ value: 'dev_lamp.on', reading: { kind: 'on', on: false } }] },
    });
    expect(store.snapshot()?.tiles[0]?.on).toBe(false);
    expect(store.snapshot()?.tiles[0]?.act).toMatchObject({ to: 'on' });

    // The same readings again: nothing new is written.
    const writes = store.save.mock.calls.length;
    box.send({
      type: 'message',
      message: { kind: 'values', changes: [{ value: 'dev_lamp.on', reading: { kind: 'on', on: false } }] },
    });
    expect(store.save.mock.calls.length).toBe(writes);

    box.send({ type: 'message', message: { kind: 'changed', what: ['favourites'] } });
    await settle();
    await settle();
    expect(box.call.mock.calls.filter(([name]) => name === 'favourites')).toHaveLength(2);
    stop();
  });

  it('keeps the key the widget already has', async () => {
    const box = fakeConnection();
    const store = fakeStore();
    await store.save(
      JSON.stringify(homeWidgetSnapshot({ box: 'box_other', boxName: 'Cabin', key: KEY, rows: [] })),
    );
    const stop = startHomeWidgetSync({
      box: BOX,
      connection: box.connection,
      boxName: () => 'Home',
      locale: () => null,
      store,
      newKey: () => 'n'.repeat(43),
    });
    box.open();
    await settle();
    expect(store.snapshot()).toMatchObject({ box: BOX, key: KEY });
    stop();
  });

  it('gives an older Home box no widget', async () => {
    const box = fakeConnection(7);
    const store = fakeStore();
    const stop = startHomeWidgetSync({
      box: BOX,
      connection: box.connection,
      boxName: () => 'Home',
      locale: () => null,
      store,
    });
    box.open();
    await settle();
    expect(box.call).not.toHaveBeenCalled();
    expect(store.save).not.toHaveBeenCalled();
    expect(store.clear).toHaveBeenCalledWith(BOX);
    stop();
  });

  it('takes the widget away when the Home box turns the person away', () => {
    const box = fakeConnection();
    const store = fakeStore();
    const stop = startHomeWidgetSync({
      box: BOX,
      connection: box.connection,
      boxName: () => 'Home',
      locale: () => null,
      store,
    });
    box.set({ phase: 'closed', why: 'unreachable' });
    expect(store.clear).not.toHaveBeenCalled();
    box.set({ phase: 'closed', why: 'removed' });
    expect(store.clear).toHaveBeenCalledWith(BOX);
    stop();
  });

  it('deduplicates stacked writers sharing one connection', async () => {
    const box = fakeConnection();
    const store = fakeStore();
    const stopA = startHomeWidgetSync({
      box: BOX,
      connection: box.connection,
      boxName: () => 'Home',
      locale: () => 'en-GB',
      store,
      newKey: () => KEY,
      settleMs: 0,
    });
    const stopB = startHomeWidgetSync({
      box: BOX,
      connection: box.connection,
      boxName: () => 'Home',
      locale: () => 'en-GB',
      store,
      newKey: () => KEY,
      settleMs: 0,
    });
    box.open();
    await settle();
    expect(box.call.mock.calls.filter(([name]) => name === 'favourites')).toHaveLength(1);
    stopB();
    // Still active until the last mounted page unmounts.
    box.send({
      type: 'message',
      message: { kind: 'values', changes: [{ value: 'dev_lamp.on', reading: { kind: 'on', on: false } }] },
    });
    await settle();
    expect(store.snapshot()?.tiles[0]?.on).toBe(false);
    stopA();
  });
});

describe('a Home box at 2.13', () => {
  const NOW = Date.parse('2026-12-12T21:01:30Z');
  const page = (expires: number) => ({
    privacy: 'shared',
    expires: new Date(expires).toISOString(),
    targets: [
      {
        target: 'ht_g4nxa73wsyfkcazv',
        revision: 7,
        kind: 'light',
        power: 'on',
        percent: null,
        basis: 'measured',
        result: 'confirmed',
        end: null,
        controls: ['power'],
      },
    ],
    next: null,
  });

  function sharedBox() {
    let clock = NOW;
    const box = fakeConnection(13);
    box.call.mockImplementation(async (name: string) => {
      if (name === 'targets.shared') return page(clock + 600_000);
      throw new Error(`no ${name} at 2.13`);
    });
    const store = fakeStore();
    const options = {
      box: BOX,
      connection: box.connection,
      boxName: () => 'Home',
      locale: () => 'en-GB',
      store,
      newKey: () => KEY,
      settleMs: 0,
      now: () => clock,
    };
    return {
      box,
      store,
      options,
      tick: async (ms: number) => {
        clock += ms;
        await vi.advanceTimersByTimeAsync(ms);
      },
    };
  }

  it('writes its shared view, not the favourites, and reads it again when Home says so', async () => {
    const { box, store, options } = sharedBox();
    const stop = startHomeWidgetSync(options);
    box.open();
    await settle();
    expect(box.call).toHaveBeenCalledWith('targets.shared', { ref: 'homebox:lights' });
    expect(box.call.mock.calls.some(([name]) => name === 'favourites')).toBe(false);
    expect(store.snapshot()).toMatchObject({
      box: BOX,
      updatedAt: NOW,
      tiles: [{ name: 'Light 1', act: null }],
    });

    // A favourites' reading changes nothing here.
    const writes = store.save.mock.calls.length;
    box.send({
      type: 'message',
      message: { kind: 'values', changes: [{ value: 'dev_lamp.on', reading: { kind: 'on', on: false } }] },
    });
    expect(store.save.mock.calls.length).toBe(writes);

    box.send({ type: 'message', message: { kind: 'changed', what: ['targets'] } });
    await settle();
    await settle();
    expect(box.call.mock.calls.filter(([name]) => name === 'targets.shared')).toHaveLength(2);
    stop();
  });

  it('empties the widget when its view expires and nothing can read it again', async () => {
    vi.useFakeTimers();
    const { box, store, options, tick } = sharedBox();
    const stop = startHomeWidgetSync(options);
    box.open();
    await tick(0);
    expect(store.snapshot()?.tiles).toHaveLength(1);
    box.set({ phase: 'closed', why: 'unreachable' });
    await tick(599_000);
    expect(store.snapshot()?.tiles).toHaveLength(1);
    await tick(1_000);
    expect(store.snapshot()).toMatchObject({ tiles: [], empty: 'Open Home to refresh.' });
    stop();
  });

  it('empties the widget at expiry after its pages closed', async () => {
    vi.useFakeTimers();
    const { box, store, options, tick } = sharedBox();
    const stop = startHomeWidgetSync(options);
    box.open();
    await tick(0);
    stop();
    await tick(600_000);
    expect(store.snapshot()).toMatchObject({ box: BOX, tiles: [] });
  });

  it('takes the widget away when Home refuses the view', async () => {
    const { box, store, options } = sharedBox();
    box.call.mockRejectedValueOnce(new HomeBoxV2Error({ code: 'not_allowed' } as never));
    const stop = startHomeWidgetSync(options);
    box.open();
    await settle();
    expect(store.save).not.toHaveBeenCalled();
    expect(store.clear).toHaveBeenCalledWith(BOX);
    stop();
  });

  it('writes and reads nothing on an iPhone whose widget is off', async () => {
    const { box, store, options } = sharedBox();
    const stop = startHomeWidgetSync({ ...options, writable: false });
    box.open();
    box.set({ phase: 'refused' });
    await settle();
    expect(box.call).not.toHaveBeenCalled();
    expect(store.save).not.toHaveBeenCalled();
    expect(store.clear).not.toHaveBeenCalled();
    stop();
  });

  it('reads every page of targets.shared with earliest expiry, rejects invalid pages and refreshes on pause', async () => {
    const { box, store, options } = sharedBox();
    const page1 = { ...page(NOW + 600_000), next: 'c2' };
    const page2 = {
      privacy: 'shared',
      expires: new Date(NOW + 180_000).toISOString(),
      targets: [
        {
          target: 'ht_ko4oa5ngrwdz7ovf',
          revision: 2,
          kind: 'light',
          power: 'off',
          percent: null,
          basis: 'measured',
          result: 'confirmed',
          end: null,
          controls: ['power'],
        },
      ],
      next: null,
    };
    box.call.mockImplementation(async (_name: string, input: unknown) =>
      (input as { after?: string })?.after === 'c2' ? page2 : page1,
    );
    const stop = startHomeWidgetSync(options);
    box.open();
    await settle();
    await settle();
    expect(store.snapshot()?.tiles).toHaveLength(2);
    expect(store.snapshot()?.expiresAt).toBe(Date.parse(page2.expires));

    // Owner pause/resume live control message triggers a fresh shared read.
    const callsBefore = box.call.mock.calls.length;
    box.send({ type: 'message', message: { kind: 'control' } });
    await settle();
    await settle();
    expect(box.call.mock.calls.length).toBeGreaterThan(callsBefore);

    // Invalid shared projection (confirmed + inferred) fails closed and clears the widget.
    box.call.mockResolvedValueOnce({
      ...page(NOW + 600_000),
      targets: [{ ...page(NOW + 600_000).targets[0], basis: 'inferred', result: 'confirmed' }],
    });
    box.send({ type: 'message', message: { kind: 'changed', what: ['targets'] } });
    await settle();
    await settle();
    expect(store.clear).toHaveBeenCalledWith(BOX);
    stop();
  });
});

describe('a tap on the widget', () => {
  const saved = JSON.stringify(
    homeWidgetSnapshot({ box: BOX, boxName: 'Home', key: KEY, rows: [lamp(true)], locale: 'en-GB' }),
  );
  const lightsUrl = `whombat-home://homebox/${BOX}?widget=lights&key=${KEY}`;

  function deps(box: ReturnType<typeof fakeConnection>) {
    const release = vi.fn();
    const said: string[] = [];
    return {
      release,
      said,
      deps: {
        saved: () => saved,
        hold: vi.fn(() => ({ connection: box.connection, release })),
        locale: () => 'en-GB',
        say: (text: string) => said.push(text),
        request: () => 'req_00000001',
        openWithinMs: 50,
      },
    };
  }

  it('switches the lights off in the person’s session, says so and lets go', async () => {
    const box = fakeConnection();
    const d = deps(box);
    const done = runHomeWidgetTap(lightsUrl, d.deps);
    box.open();
    expect(await done).toBe('done');
    expect(box.call).toHaveBeenCalledWith('lights.off', { where: { home: true }, request: 'req_00000001' });
    expect(d.said).toHaveLength(1);
    expect(d.release).toHaveBeenCalledOnce();
  });

  it('switches a favourite to the other side of what the widget showed, and ignores stale flips', async () => {
    const box = fakeConnection();
    box.open();
    const d = deps(box);
    const url = `whombat-home://homebox/${BOX}?widget=${encodeURIComponent('v:dev_lamp.on')}&key=${KEY}&to=off`;
    expect(await runHomeWidgetTap(url, d.deps)).toBe('done');
    expect(box.call).toHaveBeenCalledWith('control', {
      device: 'dev_lamp',
      control: 'on',
      value: false,
      request: 'req_00000001',
    });
    expect(d.said[0]).toContain('Kitchen lamp');
    const stale = `whombat-home://homebox/${BOX}?widget=${encodeURIComponent('v:dev_lamp.on')}&key=${KEY}&to=on`;
    expect(await runHomeWidgetTap(stale, d.deps)).toBe('ignored');
  });

  it('does nothing for a link without the widget’s key', async () => {
    const box = fakeConnection();
    const d = deps(box);
    const url = `whombat-home://homebox/${BOX}?widget=lights&key=${'x'.repeat(43)}`;
    expect(await runHomeWidgetTap(url, d.deps)).toBe('ignored');
    expect(await runHomeWidgetTap(`whombat-home://homebox/${BOX}`, d.deps)).toBe('ignored');
    expect(d.deps.hold).not.toHaveBeenCalled();
    expect(d.said).toEqual([]);
  });

  it('says when the Home box can’t be reached, and lets go', async () => {
    const box = fakeConnection();
    const d = deps(box);
    expect(await runHomeWidgetTap(lightsUrl, d.deps)).toBe('failed');
    expect(box.call).not.toHaveBeenCalled();
    expect(d.said).toHaveLength(1);
    expect(d.release).toHaveBeenCalledOnce();
  });

  it('does nothing on a Home box that doesn’t speak 2.8', async () => {
    const box = fakeConnection(7);
    box.open();
    const d = deps(box);
    expect(await runHomeWidgetTap(lightsUrl, d.deps)).toBe('failed');
    expect(box.call).not.toHaveBeenCalled();
  });

  it('says a favourite is gone when the Home box no longer knows it', async () => {
    const box = fakeConnection();
    box.open();
    box.call.mockRejectedValueOnce(new HomeBoxV2Error({ code: 'not_found' } as never));
    const d = deps(box);
    const gone = await runHomeWidgetTap(
      `whombat-home://homebox/${BOX}?widget=${encodeURIComponent('v:dev_lamp.on')}&key=${KEY}&to=off`,
      d.deps,
    );
    expect(gone).toBe('failed');
    expect(d.said[0]).toContain('favourite');
  });

  it('sets a scene once, never says yes for it, and never calls a partial press set', async () => {
    const box = fakeConnection(40);
    box.open();
    const answer = (media: readonly { status: string; why: string | null; uncertain: boolean }[]) => ({
      scene: 'scn_film',
      request: 'req_00000001',
      outcome: media.every((m) => m.status === 'confirmed') ? 'confirmed' : 'partly',
      values: [{ value: 'dev_lamp.level', outcome: 'confirmed', reading: null }],
      media: media.map((m, index) => ({ index, player: 'den-projector', ...m })),
      at: '2026-12-17T20:00:00Z',
      again: false,
    });
    box.call.mockResolvedValueOnce(answer([{ status: 'confirmed', why: null, uncertain: false }]));
    box.call.mockResolvedValueOnce(
      answer([
        { status: 'refused', why: 'needs_confirm', uncertain: false },
        { status: 'refused', why: 'cancelled', uncertain: false },
      ]),
    );
    const d = deps(box);
    const film = { kind: 'scene', scene: 'scn_film', name: 'Film night', roomName: null } as const;
    const tap = {
      ...d.deps,
      saved: () => JSON.stringify(homeWidgetSnapshot({ box: BOX, boxName: 'Home', key: KEY, rows: [film] })),
    };
    const url = `whombat-home://homebox/${BOX}?widget=${encodeURIComponent('s:scn_film')}&key=${KEY}`;
    expect(await runHomeWidgetTap(url, tap)).toBe('done');
    expect(await runHomeWidgetTap(url, tap)).toBe('done');
    expect(box.call.mock.calls).toEqual([
      ['scenes.apply', { scene: 'scn_film', request: 'req_00000001' }],
      ['scenes.apply', { scene: 'scn_film', request: 'req_00000001' }],
    ]);
    const [set, partly] = d.said;
    expect(set).toContain('Film night');
    expect(partly).toContain('Film night');
    expect(partly).not.toBe(set);
    expect(partly).not.toContain('den-projector');
  });
});

it('takes the widget away with a Home box the phone no longer has', () => {
  const saved = JSON.stringify(homeWidgetSnapshot({ box: BOX, boxName: 'Home', key: KEY, rows: [] }));
  expect(homeWidgetLeftBehind(saved, [{ box: BOX }, { box: 'box_other' }])).toBeNull();
  expect(homeWidgetLeftBehind(saved, [{ box: 'box_other' }])).toBe(BOX);
  expect(homeWidgetLeftBehind(null, [])).toBeNull();
});
