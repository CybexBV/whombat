import { createHash } from 'node:crypto';
import type { HomeConnection, HomeConnectionState } from '@whombat/client/home-box-app';
import { homeAppQueryKey } from '@whombat/client/home-box-app/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSecureBox } from '../data/secureBox';
import { dropAllHeldHomeBoxes, dropHomeBox, holdHomeBox, warmHomeBox } from './held';
import { setHomeStartSecureBoxForTests } from './startCache';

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
  });
});
