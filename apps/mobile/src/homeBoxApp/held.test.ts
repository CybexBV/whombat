import { createHash } from 'node:crypto';
import type { HomeConnection, HomeConnectionState } from '@whombat/client/home-box-app';
import type { FakeHomeApp } from '@whombat/client/home-box-app/fake';
import { homeAppQueryKey } from '@whombat/client/home-box-app/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSecureBox } from '../data/secureBox';
import { dropAllHeldHomeBoxes, dropHomeBox, type HeldOn, holdHomeBox, warmHomeBox } from './held';
import { setHomeStartSecureBoxForTests } from './startCache';

/** Every call the held pool makes into the phone's encrypted start store, by name; each still does its work. */
const store = vi.hoisted(() => ({ calls: [] as string[] }));
vi.mock('./startCache', async (original) => {
  const real = await original<typeof import('./startCache')>();
  const spy =
    <A extends unknown[], R>(name: string, fn: (...args: A) => R) =>
    (...args: A): R => {
      store.calls.push(name);
      return fn(...args);
    };
  return {
    ...real,
    loadHomeStartSnapshot: spy('load', real.loadHomeStartSnapshot),
    saveHomeStartSnapshot: spy('save', real.saveHomeStartSnapshot),
    clearHomeStartSnapshot: spy('clear', real.clearHomeStartSnapshot),
    prefetchHomeStartSnapshot: spy('prefetch', real.prefetchHomeStartSnapshot),
    onHomeStartCacheWipe: spy('wipe hook', real.onHomeStartCacheWipe),
  };
});

function makeMemorySecureBox() {
  const files = new Map<string, Uint8Array>();
  let key: string | null = null;
  const xor = (input: Uint8Array, k: Uint8Array) => {
    const out = new Uint8Array(input.length);
    for (let i = 0; i < input.length; i += 1) out[i] = (input[i] ?? 0) ^ (k[i % k.length] ?? 0);
    return out;
  };
  return createSecureBox({
    crypto: {
      hashSHA256: (data) => new Uint8Array(createHash('sha256').update(data).digest()),
      chaCha20Poly1305Encrypt: (plain, _nonce, _ad, k) => {
        const ct = xor(plain, k);
        const out = new Uint8Array(ct.length + 16);
        out.set(ct, 0);
        return out;
      },
      chaCha20Poly1305Decrypt: (ct, _nonce, _ad, k) => xor(ct.subarray(0, ct.length - 16), k),
    },
    files: {
      read: async (name) => files.get(name) ?? null,
      write: async (name, bytes) => {
        files.set(name, new Uint8Array(bytes));
      },
      remove: async (name) => {
        files.delete(name);
      },
      removeAll: async () => {
        files.clear();
      },
    },
    keys: {
      get: async () => key,
      set: async (v) => {
        key = v;
      },
      remove: async () => {
        key = null;
      },
    },
    random: (n) => new Uint8Array(n).fill(7),
  });
}

function makeFakeConnection(box: string) {
  let state: HomeConnectionState = { phase: 'connecting' };
  const listeners = new Set<() => void>();
  const close = vi.fn();
  const connection: HomeConnection = {
    box,
    state: () => state,
    subscribe: (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    session: () => null,
    onLive: () => () => {},
    retry: vi.fn(),
    signInWithPasskey: vi.fn(async () => 'unreachable' as const),
    close,
  };
  const setState = (next: HomeConnectionState) => {
    state = next;
    for (const l of [...listeners]) l();
  };
  return { connection, setState, close };
}

const dummyAppState = {
  addEventListener: () => ({ remove: () => {} }),
};

afterEach(() => {
  dropAllHeldHomeBoxes();
  setHomeStartSecureBoxForTests(null);
});

/** The demo's made-up phone, as far as the pool goes. */
const DEMO: HeldOn = {
  demo: { app: {} as FakeHomeApp, whombat: { device: 'demo-whombat', name: 'Home Whombat' } },
};

const openWithStart = (fake: ReturnType<typeof makeFakeConnection>) =>
  fake.setState({
    phase: 'open',
    you: { person: 'hp_abcdefghij234567', name: 'Alex', role: 'owner' },
    route: 'own_link',
    api: { major: 2, minor: 18 },
    reach: { route: 'own_link', host: 'linden.whombat.app' },
    start: {
      dashboards: { dashboards: [], start: null },
      pause: { paused: false, since: null, by: null },
    },
  });

// First in the file: the pool hooks the phone's wipe once, at the first hold that needs it.
describe('the demo’s made-up phone', () => {
  it('never reads, writes, prefetches or deletes the phone’s encrypted start snapshots, and makes no key', async () => {
    const secureBox = makeMemorySecureBox();
    const touched = (['load', 'saveJson', 'remove', 'prefetch'] as const).map((name) =>
      vi.spyOn(secureBox, name),
    );
    setHomeStartSecureBoxForTests(secureBox);
    store.calls.length = 0;
    const box = '12D3KooWHeldDemoBox11111111111111111111111111111111111';

    // Warmed from the switcher, held by its pages, opened with its start, refused, and forgotten.
    const fake = makeFakeConnection(box);
    const make = vi.fn(() => fake.connection);
    warmHomeBox(box, make, { device: DEMO, appState: dummyAppState, idleMs: 60_000 });
    const held = holdHomeBox(box, make, { device: DEMO, appState: dummyAppState, idleMs: 60_000 });
    expect(make).toHaveBeenCalledTimes(1);
    openWithStart(fake);
    expect(held.queryClient.getQueryData(homeAppQueryKey('dashboards'))).toEqual({
      dashboards: [],
      start: null,
    });
    await new Promise((r) => setTimeout(r, 480));
    fake.setState({ phase: 'refused', refusal: { t: 'app_refused', reason: 'removed' } });
    held.release();
    expect(fake.close).toHaveBeenCalledTimes(1);
    dropHomeBox(box, DEMO);
    await new Promise((r) => setTimeout(r, 20));

    expect(store.calls).toEqual([]);
    for (const spy of touched) expect(spy).not.toHaveBeenCalled();
  });

  it('keeps its own pool, and leaves the phone’s own snapshot of the same home', async () => {
    const secureBox = makeMemorySecureBox();
    setHomeStartSecureBoxForTests(secureBox);
    const box = '12D3KooWHeldSharedBox111111111111111111111111111111111';

    // The phone's own session to the home saves its start.
    const phone = makeFakeConnection(box);
    const phoneHeld = holdHomeBox(box, () => phone.connection, { appState: dummyAppState, idleMs: 60_000 });
    openWithStart(phone);
    await new Promise((r) => setTimeout(r, 480));

    // The demo's hold of the same home gets a session and cache of its own, starting from nothing.
    store.calls.length = 0;
    const demo = makeFakeConnection(box);
    const demoHeld = holdHomeBox(box, () => demo.connection, {
      device: DEMO,
      appState: dummyAppState,
      idleMs: 0,
    });
    expect(demoHeld.connection).not.toBe(phoneHeld.connection);
    expect(demoHeld.queryClient).not.toBe(phoneHeld.queryClient);
    await new Promise((r) => setTimeout(r, 50));
    expect(demoHeld.hadOpen()).toBe(false);
    expect(demoHeld.queryClient.getQueryData(homeAppQueryKey('dashboards'))).toBeUndefined();

    // Forgetting it on the demo closes only the demo's session and deletes nothing of the phone's.
    demoHeld.release();
    dropHomeBox(box, DEMO);
    expect(demo.close).toHaveBeenCalledTimes(1);
    expect(phone.close).not.toHaveBeenCalled();
    expect(store.calls).toEqual([]);

    // The phone's own snapshot is still there for its next start.
    phoneHeld.release();
    dropAllHeldHomeBoxes();
    const again = makeFakeConnection(box);
    const phoneAgain = holdHomeBox(box, () => again.connection, { appState: dummyAppState, idleMs: 0 });
    await new Promise((r) => setTimeout(r, 50));
    expect(phoneAgain.hadOpen()).toBe(true);
    expect(phoneAgain.queryClient.getQueryState(homeAppQueryKey('dashboards'))?.dataUpdatedAt).toBe(1);
    phoneAgain.release();
    dropHomeBox(box);
  });
});

describe('held Home box warm pool, fast-start seeding, and encrypted start cache', () => {
  it('keeps connections warm across release, seeds app_welcome.start fresh, persists encrypted snapshots, and wipes on refusal', async () => {
    const secureBox = makeMemorySecureBox();
    setHomeStartSecureBoxForTests(secureBox);
    const box = '12D3KooWHeldWarmBox1111111111111111111111111111111111';
    const fake = makeFakeConnection(box);
    const make = vi.fn(() => fake.connection);

    // Warm on switcher tap before screen mounts.
    warmHomeBox(box, make, { appState: dummyAppState, idleMs: 60_000 });
    expect(make).toHaveBeenCalledTimes(1);

    // Screen mount adopts the already-warm connection without recreating it.
    const held = holdHomeBox(box, make, { appState: dummyAppState, idleMs: 60_000 });
    expect(make).toHaveBeenCalledTimes(1);

    // Session opens with Home API 2.18 fast-start payload.
    fake.setState({
      phase: 'open',
      you: { person: 'hp_abcdefghij234567', name: 'Alex', role: 'owner' },
      route: 'own_link',
      api: { major: 2, minor: 18 },
      reach: { route: 'own_link', host: 'linden.whombat.app' },
      start: {
        dashboards: { dashboards: [], start: null },
        pause: { paused: false, since: null, by: null },
      },
    });
    expect(held.queryClient.getQueryData(homeAppQueryKey('dashboards'))).toEqual({
      dashboards: [],
      start: null,
    });
    expect(held.lastApi()).toEqual({ major: 2, minor: 18 });

    // Wait for debounced encrypted snapshot write to complete.
    await new Promise((r) => setTimeout(r, 480));

    // Releasing keeps connection + cache warm until idleMs expires.
    held.release();
    expect(fake.close).not.toHaveBeenCalled();

    // Evicting in-memory pool and re-holding hydrates the encrypted snapshot from SecureBox as stale (`dataUpdatedAt: 1`).
    dropAllHeldHomeBoxes();
    expect(fake.close).toHaveBeenCalledTimes(1);

    const fake2 = makeFakeConnection(box);
    const held2 = holdHomeBox(box, () => fake2.connection, { appState: dummyAppState, idleMs: 60_000 });
    await new Promise((r) => setTimeout(r, 50));
    expect(held2.hadOpen()).toBe(true);
    expect(held2.lastApi()).toEqual({ major: 2, minor: 18 });
    expect(held2.queryClient.getQueryState(homeAppQueryKey('dashboards'))?.dataUpdatedAt).toBe(1);

    // Refusal immediately clears both in-memory cache and encrypted disk snapshot.
    fake2.setState({ phase: 'refused', refusal: { t: 'app_refused', reason: 'removed' } });
    expect(held2.queryClient.getQueryData(homeAppQueryKey('dashboards'))).toBeUndefined();
    expect(held2.hadOpen()).toBe(false);
    held2.release();
    expect(fake2.close).toHaveBeenCalledTimes(1);

    // Re-opening after refusal finds no persisted snapshot on disk.
    const fake3 = makeFakeConnection(box);
    const held3 = holdHomeBox(box, () => fake3.connection, { appState: dummyAppState, idleMs: 0 });
    await new Promise((r) => setTimeout(r, 50));
    expect(held3.queryClient.getQueryData(homeAppQueryKey('dashboards'))).toBeUndefined();
    held3.release();
    dropHomeBox(box);
    // All of it went through the phone's own encrypted store.
    expect(store.calls).toEqual(expect.arrayContaining(['prefetch', 'load', 'save', 'clear']));
  });
});
