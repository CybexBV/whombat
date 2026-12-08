/** A resting Home box connection closes underneath and comes back as a new one, behind the same object. */
import type { HomeConnection } from '@whombat/client/home-box-app';
import { describe, expect, it, vi } from 'vitest';
import { pausableHomeConnection } from './pausable';

function fakeConnection() {
  const listeners = new Set<() => void>();
  const live = new Set<(event: never) => void>();
  let phase: 'connecting' | 'open' = 'connecting';
  const close = vi.fn();
  const c = {
    box: '12D3KooWbox',
    state: () => ({ phase }),
    subscribe: (l: () => void) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    session: () => null,
    onLive: (l: (event: never) => void) => {
      live.add(l);
      return () => live.delete(l);
    },
    retry: vi.fn(),
    close,
  } as unknown as HomeConnection;
  return {
    c,
    close,
    open: () => {
      phase = 'open';
      for (const l of [...listeners]) l();
    },
    send: (event: unknown) => {
      for (const l of [...live]) l(event as never);
    },
    listeners: () => listeners.size,
  };
}

describe('a pausable Home box connection', () => {
  it('closes the connection underneath on pause and makes a new one on resume', () => {
    const made: ReturnType<typeof fakeConnection>[] = [];
    const conn = pausableHomeConnection(() => {
      const f = fakeConnection();
      made.push(f);
      return f.c;
    });
    const heard = vi.fn();
    const events = vi.fn();
    conn.subscribe(heard);
    conn.onLive(events);
    made[0]?.open();
    expect(conn.state().phase).toBe('open');

    conn.pause();
    expect(made[0]?.close).toHaveBeenCalledTimes(1);
    expect(made[0]?.listeners()).toBe(0);
    expect(conn.state().phase).toBe('connecting');

    conn.resume();
    expect(made).toHaveLength(2);
    made[1]?.open();
    expect(conn.state().phase).toBe('open');
    made[1]?.send({ kind: 'device' });
    expect(events).toHaveBeenCalledWith({ kind: 'device' });
    expect(heard).toHaveBeenCalled();
  });

  it('stays closed once closed', () => {
    let count = 0;
    const conn = pausableHomeConnection(() => {
      count += 1;
      return fakeConnection().c;
    });
    conn.close();
    conn.resume();
    expect(count).toBe(1);
  });
});
