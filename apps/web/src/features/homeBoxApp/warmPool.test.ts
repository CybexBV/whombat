import type { HomeConnection } from '@whombat/client/home-box-app';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  acquireWarmWebHomeQueryClient,
  claimWarmWebHomeConnection,
  dropAllWarmWebHomes,
  dropWarmWebHome,
  holdWarmWebHomeConnection,
} from './warmPool';

function fakeConn(box: string, options: { lastActivityAt?: number | null } = {}) {
  const close = vi.fn();
  const probe = vi.fn(async () => true);
  const conn = {
    box,
    state: () => ({
      phase: 'open' as const,
      you: { person: 'p', name: 'A', role: 'owner' as const },
      route: 'own_link' as const,
      api: { major: 2, minor: 18 },
      reach: null,
    }),
    subscribe: () => () => {},
    session: () => null,
    onLive: () => () => {},
    retry: vi.fn(),
    probe,
    lastActivityAt: () => options.lastActivityAt ?? Date.now(),
    signInWithPasskey: vi.fn(async () => 'unreachable' as const),
    close,
  } as unknown as HomeConnection;
  return { conn, close, probe };
}

afterEach(() => {
  dropAllWarmWebHomes();
});

describe('web Home warm handoff and query cache pool', () => {
  it('hands Manage’s live Home connection straight to HomeBoxHub without closing it', () => {
    const box = '12D3KooWWebHandoff11111111111111111111111111111111111';
    const { conn, close } = fakeConn(box);
    const held = holdWarmWebHomeConnection(box, () => conn, 60_000);
    held.release();
    // Kept warm after Manage unmounts.
    expect(close).not.toHaveBeenCalled();

    // HomeBoxHub adopts the same open connection in 0 ms without probing a freshly active socket.
    const claimed = claimWarmWebHomeConnection(box);
    expect(claimed).toBe(conn);
    expect(claimWarmWebHomeConnection(box)).toBeNull();
  });

  it('probes an idle warm connection when claimed after more than 10 seconds of silence', () => {
    const box = '12D3KooWWebHandoffIdle111111111111111111111111111111';
    const { conn, probe } = fakeConn(box, { lastActivityAt: Date.now() - 25_000 });
    const held = holdWarmWebHomeConnection(box, () => conn, 60_000);
    held.release();

    const claimed = claimWarmWebHomeConnection(box);
    expect(claimed).toBe(conn);
    expect(probe).toHaveBeenCalledWith(2_000);
  });

  it('keeps per-box QueryClient warm across navigation, isolates separate hubs, and wipes on dropWarmWebHome', () => {
    const box = '12D3KooWWebWarmQc111111111111111111111111111111111111';
    const hubA = {};
    const hubB = {};
    const first = acquireWarmWebHomeQueryClient(box, { scope: hubA, warmMs: 60_000 });
    first.client.setQueryData(['k'], { ok: true });
    first.release();

    const second = acquireWarmWebHomeQueryClient(box, { scope: hubA, warmMs: 60_000 });
    expect(second.client).toBe(first.client);
    expect(second.client.getQueryData(['k'])).toEqual({ ok: true });
    second.release();

    // A separate hub instance gets a clean, isolated QueryClient.
    const other = acquireWarmWebHomeQueryClient(box, { scope: hubB, warmMs: 60_000 });
    expect(other.client).not.toBe(first.client);
    expect(other.client.getQueryData(['k'])).toBeUndefined();
    other.release();

    dropWarmWebHome(box, hubA);
    const third = acquireWarmWebHomeQueryClient(box, { scope: hubA, warmMs: 60_000 });
    expect(third.client).not.toBe(first.client);
    expect(third.client.getQueryData(['k'])).toBeUndefined();
    third.release();
  });
});
