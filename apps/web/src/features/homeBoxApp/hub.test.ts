/**
 * Standalone Home box hub in the browser (docs/decisions/home.md): each Home box is reached directly over its own
 * Link address, independent of any Whombat appliance. The move from Home Assistant waits while a Whombat of the
 * person's may answer in a moment.
 */
import { renderHook } from '@testing-library/react';
import { type HaWhombatSource, mayAskWhombat } from '@whombat/client/home-box/v2';
import {
  homeAgentConnectScopeFor,
  homeAgentDiscovery,
  memoryOwnHomeBoxStore,
  type OwnHomeBox,
} from '@whombat/client/home-box-app';
import { FAKE_HOME_BOX, FAKE_HOME_OWN_HOST } from '@whombat/client/home-box-app/fake';
import type { ApplianceSession, ConnectionState, RelaySocket } from '@whombat/client/session';
import { openRelayMemory } from '@whombat/client/session';
import { DEFAULT_OPEN_RELAY_URL } from '@whombat/protocol/relay';
import type { PersonalPasskeyList } from '@whombat/protocol/session';
import type { WebSocketLike } from '@whombat/secure-channel';
import { describe, expect, it, vi } from 'vitest';
import type { HomeBoxHere } from './context';
import { homeKept, keepForHome } from './homeKept';
import { useMoveWhombatsHeld } from './homeMigrateLook';
import { createHomeBoxHub, type HomeBoxHub, haWhombatConnecting } from './hub';
import { createLazyHomeBoxHub } from './lazyHub';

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

/** Whombat's relay for a Home box that doesn't take open streams yet: it records where it was asked to go and says 4404. */
function refusingRelay() {
  const urls: string[] = [];
  const make = (url: string): RelaySocket => {
    urls.push(url);
    const listeners = new Map<string, Set<(event: { code: number }) => void>>();
    queueMicrotask(() => {
      for (const fn of listeners.get('close') ?? []) fn({ code: 4404 });
    });
    return {
      readyState: 0,
      binaryType: 'arraybuffer',
      send() {},
      close() {},
      addEventListener(type: string, fn: (event: { code: number }) => void) {
        const set = listeners.get(type) ?? new Set();
        set.add(fn);
        listeners.set(type, set);
      },
      removeEventListener(type: string, fn: (event: { code: number }) => void) {
        listeners.get(type)?.delete(fn);
      },
    } as unknown as RelaySocket;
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

function browserHub(own: OwnHomeBox[], openRelays = openRelayMemory()) {
  const sockets = refusingSockets();
  const relay = refusingRelay();
  const store = memoryOwnHomeBoxStore(own);
  const hub = createHomeBoxHub({
    identity: { get: async () => ({}) as never },
    own: store,
    open: () => {},
    openWhombat: () => {},
    appVersion: '3.300.0',
    deviceName: () => 'Firefox on a Mac',
    ownAddressSocket: sockets.make,
    relaySocket: relay.make,
    openRelays,
  });
  return { hub, store, sockets, relay, openRelays };
}

describe('a Home box’s own Link in the browser', () => {
  it('keeps its address once the owner switched it on, and reaches it straight there', async () => {
    const { hub, store, sockets, relay } = browserHub([ownBox]);
    expect(hub.entries()[0]?.reach).toEqual([]);
    hub.heardOwnLink(ownBox.box, { on: true, host: FAKE_HOME_OWN_HOST });
    expect(store.list()[0]).toMatchObject({ ownLink: true, host: FAKE_HOME_OWN_HOST });
    expect(hub.entries()[0]?.reach).toEqual([{ route: 'own_link', host: FAKE_HOME_OWN_HOST }]);

    const connection = hub.connection(ownBox.box);
    await vi.waitFor(() => expect(sockets.urls).toContain(`wss://${FAKE_HOME_OWN_HOST}/app`));
    // The relay by its PeerId was asked first, and its 4404 sent the app on to the address.
    expect(relay.urls).toContain(DEFAULT_OPEN_RELAY_URL);
    connection?.close();

    // Switched off, nothing goes there, and the address stays for when it's on again.
    hub.heardOwnLink(ownBox.box, { on: false });
    expect(hub.entries()[0]?.reach).toEqual([]);
    expect(store.list()[0]?.host).toBe(FAKE_HOME_OWN_HOST);
  });

  it('uses an invite over the open route first (with remembered openRelay) then falls back to the door, and rejects hostless invites', async () => {
    const openRelays = openRelayMemory();
    openRelays.set(FAKE_HOME_BOX.key, 'wss://w1.relay.whombat.com/v1/connect');
    const { hub, sockets, relay } = browserHub([], openRelays);
    const invite = { box: FAKE_HOME_BOX.key, code: 'qrstuvwxyzABCDEFGHIJKL' } as never;
    expect(await hub.inviteDirect({ invite })).toMatchObject({
      ok: false,
      error: { code: 'unreachable' },
    });
    expect(sockets.urls).toEqual([]);
    expect(relay.urls).toEqual([]);
    const away = await hub.inviteDirect({
      invite: { ...(invite as object), host: FAKE_HOME_OWN_HOST } as never,
    });
    expect(away).toMatchObject({ ok: false, error: { code: 'unreachable' } });
    // Open route tried first on the remembered relay, then fell back to the door on 4404.
    expect(relay.urls).toEqual(['wss://w1.relay.whombat.com/v1/connect']);
    expect(sockets.urls).toEqual([`wss://${FAKE_HOME_OWN_HOST}/letters`]);
  });
});

describe('forgetting a home in the browser', () => {
  it('takes along what the browser kept of its pages, and of no other home', () => {
    const { hub, store } = browserHub([ownBox]);
    keepForHome('floors', ownBox.box, '{"ground-floor":true}');
    keepForHome('notice', ownBox.box, '{"devices":2}');
    keepForHome('notice', 'another-home', '{"devices":1}');
    hub.forget(ownBox.box);
    expect(store.list()).toEqual([]);
    expect(Object.keys(localStorage).filter((key) => key.includes(ownBox.box))).toEqual([]);
    expect(homeKept('notice', 'another-home')).toBe('{"devices":1}');
    localStorage.clear();
  });
});

describe('the person’s Whombats for the move', () => {
  const session = (status: ConnectionState['status']) => ({ state: () => ({ status }) as ConnectionState });

  it('waits for a Whombat the person may own while this tab opens its session or learns whose it is', () => {
    // Still opening, here or as the pool last said.
    expect(haWhombatConnecting({ status: 'connecting', viewerRole: null }, null)).toBe(true);
    expect(haWhombatConnecting({ status: 'offline', viewerRole: 'owner' }, session('connecting'))).toBe(true);
    expect(haWhombatConnecting({ status: 'open', viewerRole: 'owner' }, session('idle'))).toBe(true);
    // Open in another tab, not yet in this one: the move's hold opens it here.
    expect(haWhombatConnecting({ status: 'open', viewerRole: 'owner' }, null)).toBe(true);
    // Open, but whose it is isn't known yet.
    expect(haWhombatConnecting({ status: 'open', viewerRole: null }, session('open'))).toBe(true);
  });

  it('doesn’t wait for one that answers, someone else’s, or one that is away', () => {
    expect(haWhombatConnecting({ status: 'open', viewerRole: 'owner' }, session('open'))).toBe(false);
    expect(haWhombatConnecting({ status: 'connecting', viewerRole: 'member' }, session('connecting'))).toBe(
      false,
    );
    expect(haWhombatConnecting({ status: 'offline', viewerRole: 'owner' }, session('reconnecting'))).toBe(
      false,
    );
    expect(haWhombatConnecting({ status: 'updating', viewerRole: null }, null)).toBe(false);
  });

  it('looks while it doesn’t know the person’s Whombats yet, then while one is still opening', () => {
    let known = false;
    let connecting = false;
    const hub = createHomeBoxHub({
      identity: { get: async () => ({}) as never },
      open: () => {},
      openWhombat: () => {},
      appVersion: '3.300.0',
      deviceName: () => 'Firefox on a Mac',
      whombats: () => [{ device: 'wb-1', name: 'Burrow HQ', owner: false, session: null, connecting }],
      whombatsKnown: () => known,
    });
    expect(hub.haLooking()).toBe(true);
    known = true;
    expect(hub.haLooking()).toBe(false);
    connecting = true;
    expect(hub.haLooking()).toBe(true);
    // A page without the person's Whombats has nothing to wait for.
    expect(browserHub([]).hub.haLooking()).toBe(false);
  });
});

describe('the person’s Whombats for their assistant', () => {
  const peer = (word: string) => `12D3KooW${word.repeat(11)}`;
  const OFFICE = peer('Desk');
  const CLUB = peer('Club');
  const GONE = peer('Gone');
  const NEW = peer('Newb');
  const closed = { state: () => ({ status: 'closed' }) as ConnectionState } as unknown as ApplianceSession;
  /** As the app hands them over at first load, before any session opened. */
  const firstLoad = (): HaWhombatSource[] => [
    // Enrolled here and away: whose it is isn't known yet.
    {
      device: 'dev_office',
      name: 'Office',
      owner: false,
      session: closed,
      connecting: false,
      peer: OFFICE,
      enrolled: true,
    },
    // Enrolled here as a member, its session not open now.
    {
      device: 'dev_club',
      name: 'Club',
      owner: false,
      session: null,
      peer: CLUB,
      member: true,
      enrolled: true,
    },
    // This browser was let go there: one to connect again.
    { device: 'dev_gone', name: 'Gone', owner: false, session: null, peer: GONE, enrolled: false },
    // Still opening, maybe the person's own.
    {
      device: 'dev_new',
      name: 'New',
      owner: false,
      session: null,
      connecting: true,
      peer: NEW,
      enrolled: true,
    },
  ];
  const hubs = (whombats: () => readonly HaWhombatSource[]): [string, HomeBoxHub][] => [
    [
      'real',
      createHomeBoxHub({
        identity: { get: async () => ({}) as never },
        open: () => {},
        openWhombat: () => {},
        appVersion: '3.300.0',
        deviceName: () => 'Firefox on a Mac',
        whombats,
        whombatsKnown: () => true,
      }),
    ],
    [
      'lazy',
      createLazyHomeBoxHub({ open: () => {}, openWhombat: () => {}, whombats, whombatsKnown: () => true }),
    ],
  ];
  const directory = [
    { device: 'dev_office', contentPeerId: OFFICE },
    { device: 'dev_club_2', contentPeerId: CLUB },
    { device: 'dev_gone', contentPeerId: GONE },
  ].map((a) => ({
    ...a,
    orgId: 'org_1',
    name: null,
    state: 'claimed' as const,
    lastSeenAt: null,
    revocationsPending: 0,
  }));
  const passkey = {
    record: { appliances: [OFFICE, CLUB, GONE], credentialId: 'cred', revision: 1 },
    places: [],
  } as unknown as PersonalPasskeyList;

  it('hands discovery those this browser is let in at, away or a member’s, so neither reads as one to connect', () => {
    for (const [kind, hub] of hubs(firstLoad)) {
      const sources = hub.assistantSources?.() ?? [];
      expect([kind, sources.map((w) => w.device)]).toEqual([kind, ['dev_office', 'dev_club', 'dev_new']]);
      const found = homeAgentDiscovery({ sources, directory, passkey });
      expect([kind, found.candidates.map((c) => [c.id, c.availability])]).toEqual([
        kind,
        [
          ['dev_office', 'unreachable'],
          ['dev_club', 'not_owner'],
          ['dev_new', 'connecting'],
          ['dev_gone', 'closed'],
        ],
      ]);
      // Only the one this browser was let go at may be connected again.
      const connectable = found.candidates.filter((c) => homeAgentConnectScopeFor(c, { passkey, directory }));
      expect(connectable.map((c) => c.id)).toEqual(['dev_gone']);
      // None is asked: a question goes only to one the person owns or may own, and the move asks only an open owner’s.
      expect(sources.filter(mayAskWhombat).map((w) => w.device)).toEqual(['dev_new']);
      expect(hub.haWhombats()).toEqual([]);
    }
  });

  it('offers the move no look through Whombats that are only away or a member’s', () => {
    const awayOnly = () => firstLoad().filter((w) => w.device !== 'dev_new');
    for (const [kind, hub] of hubs(awayOnly)) {
      expect([kind, hub.assistantSources?.().length]).toEqual([kind, 2]);
      const held = renderHook(() => useMoveWhombatsHeld({ hub } as HomeBoxHere));
      expect([kind, held.result.current]).toEqual([kind, false]);
      held.unmount();
    }
    for (const [kind, hub] of hubs(firstLoad)) {
      const held = renderHook(() => useMoveWhombatsHeld({ hub } as HomeBoxHere));
      expect([kind, held.result.current]).toEqual([kind, true]);
      held.unmount();
    }
  });
});
