/**
 * Who counts as a Whombat's owner for its Home boxes (docs/decisions/home.md): only its owner's join names it as their
 * link and only its owner's app asks for its links. On a page holding one Whombat that is read from the Whombat; until
 * it answers, and when it can't, the person is no owner.
 */
import { memoryOwnHomeBoxStore, type OwnHomeBox } from '@whombat/client/home-box-app';
import { FAKE_HOME_BOX, FAKE_HOME_OWN_HOST } from '@whombat/client/home-box-app/fake';
import type { ApplianceSession, ConnectionState } from '@whombat/client/session';
import type { WebSocketLike } from '@whombat/secure-channel';
import { describe, expect, it, vi } from 'vitest';
import { createHomeBoxHub, joinLinkOf } from './hub';
import { singleWhombatHomeBoxHub } from './webHub';

// A Whombat's key, as the example world's Home box has one.
const KEY = FAKE_HOME_BOX.key;

function stubSession(status: ConnectionState['status']) {
  let state = { status, info: { protocol: { major: 1, minor: 120 } } } as unknown as ConnectionState;
  const listeners = new Set<(s: ConnectionState) => void>();
  const session = {
    state: () => state,
    onState(listener: (s: ConnectionState) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  } as unknown as ApplianceSession;
  return {
    session,
    open() {
      state = { ...state, status: 'open' } as ConnectionState;
      for (const l of [...listeners]) l(state);
    },
  };
}

const hubWith = (status: ConnectionState['status'], readRole: () => Promise<'owner' | 'member' | null>) => {
  const { session, open } = stubSession(status);
  const hub = singleWhombatHomeBoxHub({
    device: 'dev_home',
    name: 'Home Whombat',
    key: KEY,
    session,
    readRole,
  });
  return { hub, open };
};

const ownerOf = (hub: ReturnType<typeof singleWhombatHomeBoxHub>) => hub.whombats()[0]?.owner;

describe('a Whombat’s owner, for its Home boxes', () => {
  it('names only a Whombat the person owns as their link', () => {
    const whombat = { device: 'd', name: 'Home Whombat', online: true, speaksHome: true, key: KEY };
    expect(joinLinkOf({ ...whombat, owner: true })).toEqual({ key: KEY, name: 'Home Whombat' });
    expect(joinLinkOf({ ...whombat, owner: false })).toBeNull();
    expect(joinLinkOf({ ...whombat, owner: true, key: null })).toBeNull();
  });

  it('counts the person as owner only once the Whombat says so', async () => {
    const readRole = vi.fn(async () => 'owner' as const);
    const { hub, open } = hubWith('connecting', readRole);
    expect(ownerOf(hub)).toBe(false);
    expect(readRole).not.toHaveBeenCalled();
    open();
    await vi.waitFor(() => expect(ownerOf(hub)).toBe(true));
    expect(hub.whombatApi('dev_home')).toBeNull(); // not until the Whombat says it speaks Home API 2
  });

  it('counts a member (an admin is one too) and an unknown role as no owner', async () => {
    for (const readRole of [
      async () => 'member' as const,
      async () => null,
      () => Promise.reject(new Error('no answer')),
    ]) {
      const asked = vi.fn(readRole);
      const { hub } = hubWith('open', asked);
      await vi.waitFor(() => expect(asked).toHaveBeenCalled());
      // Let the answer (or its failure) land before looking.
      await new Promise((settled) => setTimeout(settled, 0));
      expect(ownerOf(hub)).toBe(false);
      expect(joinLinkOf(hub.whombats()[0] as never)).toBeNull();
    }
  });
});

/** A WebSocket that never opens: it records where it was asked to go and fails at once. */
function refusingSockets() {
  const urls: string[] = [];
  const make = (url: string): WebSocketLike => {
    urls.push(url);
    const listeners = new Map<string, Set<() => void>>();
    queueMicrotask(() => {
      for (const fn of listeners.get('error') ?? []) fn();
    });
    return {
      readyState: 0,
      binaryType: 'arraybuffer',
      send() {},
      close() {},
      addEventListener(type: string, fn: () => void) {
        const set = listeners.get(type) ?? new Set();
        set.add(fn);
        listeners.set(type, set);
      },
      removeEventListener(type: string, fn: () => void) {
        listeners.get(type)?.delete(fn);
      },
    } as unknown as WebSocketLike;
  };
  return { urls, make };
}

const ownBox: OwnHomeBox = {
  box: FAKE_HOME_BOX.key,
  fingerprint: FAKE_HOME_BOX.fingerprint,
  name: FAKE_HOME_BOX.name,
  handle: FAKE_HOME_BOX.fingerprint.replace(/-/g, '').slice(0, 8).toLowerCase(),
  address: null,
  ownLink: false,
  joined: '2026-12-09T10:00:00+01:00',
};

function browserHub(own: OwnHomeBox[]) {
  const sockets = refusingSockets();
  const store = memoryOwnHomeBoxStore(own);
  const hub = createHomeBoxHub({
    whombats: () => [],
    subscribeWhombats: () => () => {},
    session: () => null,
    identity: { get: async () => ({}) as never },
    own: store,
    open: () => {},
    openWhombat: () => {},
    appVersion: '3.300.0',
    deviceName: () => 'Firefox on a Mac',
    ownAddressSocket: sockets.make,
  });
  return { hub, store, sockets };
}

describe('a Home box’s own Link in the browser', () => {
  it('keeps its address once the owner switched it on, and reaches it straight there', async () => {
    const { hub, store, sockets } = browserHub([ownBox]);
    expect(hub.entries()[0]?.reach).toEqual([]);
    hub.heardOwnLink(ownBox.box, { on: true, host: FAKE_HOME_OWN_HOST });
    expect(store.list()[0]).toMatchObject({ ownLink: true, host: FAKE_HOME_OWN_HOST });
    expect(hub.entries()[0]?.reach).toEqual([{ route: 'own_link', host: FAKE_HOME_OWN_HOST }]);

    const connection = hub.connection(ownBox.box);
    await vi.waitFor(() => expect(sockets.urls).toContain(`wss://${FAKE_HOME_OWN_HOST}/app`));
    connection?.close();

    // Switched off, nothing goes there, and the address stays for when it's on again.
    hub.heardOwnLink(ownBox.box, { on: false });
    expect(hub.entries()[0]?.reach).toEqual([]);
    expect(store.list()[0]?.host).toBe(FAKE_HOME_OWN_HOST);
  });

  it('uses an invite straight at the address it carries, and needs one to go there', async () => {
    const { hub, sockets } = browserHub([]);
    const invite = { box: FAKE_HOME_BOX.key, code: 'qrstuvwxyzABCDEFGHIJKL' } as never;
    expect(await hub.inviteDirect({ invite, device: null })).toMatchObject({
      ok: false,
      error: { code: 'unreachable' },
    });
    expect(sockets.urls).toEqual([]);
    const away = await hub.inviteDirect({
      invite: { ...(invite as object), host: FAKE_HOME_OWN_HOST } as never,
      device: null,
    });
    expect(away).toMatchObject({ ok: false, error: { code: 'unreachable' } });
    expect(sockets.urls).toEqual([`wss://${FAKE_HOME_OWN_HOST}/letters`]);
  });
});

describe('lent session lifecycle in createHomeBoxHub', () => {
  it('clears lentBoxes and notifies subscribers on release, and re-reads fresh boxes on reconnect', async () => {
    const sampleBox = {
      state: 'linked',
      box: FAKE_HOME_BOX.key,
      fingerprint: FAKE_HOME_BOX.fingerprint,
      name: 'First Home',
      version: '1.0.0',
      api: { major: 2, minor: 0 },
      link: { state: 'connected', since: '2026-12-12T03:12:00+01:00' },
      you: { person: 'hp_maraokaforaaaaaa', name: 'Mara Okafor', role: 'owner' },
      jobs: [],
      since: '2026-12-10T19:40:00+01:00',
    };
    let boxesAnswer = [sampleBox];
    let state = {
      status: 'open',
      info: { protocol: { major: 5, minor: 122 } },
    } as unknown as ConnectionState;
    const stateListeners = new Set<(s: ConnectionState) => void>();
    const invoke = vi.fn(async () => ({
      status: 200,
      body: {
        api: { major: 2, minor: 0 },
        ok: true,
        output: { boxes: boxesAnswer },
      },
      requestId: 'req_boxes',
    }));
    const session = {
      state: () => state,
      onState(listener: (s: ConnectionState) => void) {
        stateListeners.add(listener);
        return () => stateListeners.delete(listener);
      },
      invoke,
    } as unknown as ApplianceSession;
    const setStatus = (status: ConnectionState['status']) => {
      state = { ...state, status } as ConnectionState;
      for (const l of [...stateListeners]) l(state);
    };

    const hub = createHomeBoxHub({
      whombats: () => [
        {
          device: 'dev_home',
          name: 'Home Whombat',
          online: true,
          owner: true,
          speaksHome: true,
          key: KEY,
          boxes: [],
        },
      ],
      subscribeWhombats: () => () => {},
      session: () => null,
      identity: { get: async () => ({}) as never },
      open: () => {},
      openWhombat: () => {},
      appVersion: '3.300.0',
      deviceName: () => 'Test',
    });

    const notified = vi.fn();
    hub.subscribe(notified);

    const release = hub.lend('dev_home', session);
    await vi.waitFor(() => expect(hub.entries().map((e) => e.name)).toEqual(['First Home']));

    // Reconnecting re-reads fresh boxes rather than keeping the stale lentBoxes entry.
    boxesAnswer = [{ ...sampleBox, name: 'Renamed Home' }];
    setStatus('closed');
    setStatus('open');
    await vi.waitFor(() => expect(hub.entries().map((e) => e.name)).toEqual(['Renamed Home']));

    // Releasing clears lentBoxes, invalidates cache, and notifies subscribers.
    notified.mockClear();
    release();
    expect(notified).toHaveBeenCalled();
    expect(hub.entries()).toEqual([]);
  });
});

describe('a Whombat as the Home box’s last way in', () => {
  it('tries the Home box’s own Link first, and the person’s Whombat that links it only after', async () => {
    const sockets = refusingSockets();
    const tried: string[] = [];
    const make = (url: string) => {
      tried.push(`own:${url}`);
      return sockets.make(url);
    };
    const invoke = vi.fn(async () => {
      tried.push('whombat');
      throw new Error('no tunnel here');
    });
    const session = {
      state: () => ({ status: 'open', info: { protocol: { major: 5, minor: 122 } } }),
      onState: () => () => {},
      invoke,
    } as unknown as ApplianceSession;
    const linked = {
      state: 'linked' as const,
      box: FAKE_HOME_BOX.key,
      fingerprint: FAKE_HOME_BOX.fingerprint,
      name: 'Linden Lane',
      version: '1.0.0',
      api: { major: 2, minor: 0 },
      link: { state: 'connected' as const, since: '2026-12-12T03:12:00+01:00' },
      you: { person: 'hp_maraokaforaaaaaa', name: 'Mara Okafor', role: 'owner' as const },
      jobs: [],
      since: '2026-12-10T19:40:00+01:00',
    };
    const hub = createHomeBoxHub({
      whombats: () => [
        {
          device: 'dev_home',
          name: 'Home Whombat',
          online: true,
          owner: true,
          speaksHome: true,
          key: KEY,
          boxes: [linked as never],
        },
      ],
      subscribeWhombats: () => () => {},
      session: (device) => (device === 'dev_home' ? session : null),
      identity: { get: async () => ({}) as never },
      own: memoryOwnHomeBoxStore([{ ...ownBox, ownLink: true, host: FAKE_HOME_OWN_HOST }]),
      open: () => {},
      openWhombat: () => {},
      appVersion: '3.300.0',
      deviceName: () => 'Firefox on a Mac',
      ownAddressSocket: make,
    });
    expect(hub.entries()[0]?.reach).toEqual([
      { route: 'own_link', host: FAKE_HOME_OWN_HOST },
      { route: 'whombat', device: 'dev_home' },
    ]);
    const connection = hub.connection(FAKE_HOME_BOX.key);
    await vi.waitFor(() => expect(tried).toContain('whombat'));
    expect(tried[0]).toBe(`own:wss://${FAKE_HOME_OWN_HOST}/app`);
    expect(tried.indexOf('whombat')).toBeGreaterThan(0);
    connection?.close();
  });
});
