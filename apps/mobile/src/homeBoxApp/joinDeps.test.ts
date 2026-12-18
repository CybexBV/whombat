import { memoryOwnHomeBoxStore } from '@whombat/client/home-box-app';
import { openRelayMemory, type RelaySocket } from '@whombat/client/session';
import type { WebSocketLike } from '@whombat/secure-channel';
import { describe, expect, it, vi } from 'vitest';
import type { HomeDevice } from './device';
import { phoneJoinDeps } from './joinDeps';

vi.mock('../../modules/whombat-lan', () => ({
  browseHomeBoxes: vi.fn(async () => ({ ok: true, boxes: [] })),
}));

const BOX = '12D3KooWQ9bS5mVd4yTtKX3hZJvnU6b1mRk8pEwzFq2cN7oAxGhL';
const HOST = 'linden-lane.whombat.app';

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

describe('phoneJoinDeps inviteDirect over the open route', () => {
  it('tries the open route (with peerId, relaySocket and remembered openRelay) before the door, and rejects away hostless invites', async () => {
    const sockets = refusingSockets();
    const relay = refusingRelay();
    const openRelays = openRelayMemory();
    openRelays.set(BOX, 'wss://w1.relay.whombat.com/v1/connect');

    const device: HomeDevice = {
      own: memoryOwnHomeBoxStore(),
      identity: { get: async () => ({}) as never },
      appVersion: '1.0.0',
      phoneName: () => 'Pixel 9 · Android app',
      webSocket: sockets.make,
      relaySocket: relay.make,
      openRelays,
      demo: null,
    };
    const deps = phoneJoinDeps({ device, locale: () => 'en' });

    // Hostless away invite is rejected without touching relay or door.
    expect(
      await deps.inviteDirect({ invite: { box: BOX, code: 'qrstuvwxyzABCDEFGHIJKL' } as never }),
    ).toMatchObject({ ok: false, error: { code: 'unreachable' } });
    expect(relay.urls).toEqual([]);
    expect(sockets.urls).toEqual([]);

    // Away invite with host races the open route on the remembered relay first, then falls back to the door.
    expect(
      await deps.inviteDirect({
        invite: { box: BOX, code: 'qrstuvwxyzABCDEFGHIJKL', host: HOST } as never,
      }),
    ).toMatchObject({ ok: false, error: { code: 'unreachable' } });
    expect(relay.urls).toEqual(['wss://w1.relay.whombat.com/v1/connect']);
    expect(sockets.urls).toEqual([`wss://${HOST}/letters`]);
  });
});
