// @vitest-environment jsdom
import type { QueryClient } from '@tanstack/react-query';
import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { HomeConnection, HomeConnectionState } from './connection';
import { useHomeBoxQueryClient, useHomeConnectionState } from './react';

describe('useHomeBoxQueryClient', () => {
  it('creates a new QueryClient synchronously during render when switching boxes and clears the old one', () => {
    const seenDuringRender: { box: string; client: QueryClient }[] = [];
    const { result, rerender, unmount } = renderHook(
      ({ box }) => {
        const client = useHomeBoxQueryClient(box);
        seenDuringRender.push({ box, client });
        return client;
      },
      { initialProps: { box: 'box-a' } },
    );

    const clientA = result.current;
    clientA.setQueryData(['whombat', 'homeBox', { call: 'me' }, {}], { name: 'Box A' });
    expect(clientA.getQueryData(['whombat', 'homeBox', { call: 'me' }, {}])).toEqual({ name: 'Box A' });

    // Switching to box B must synchronously return a fresh client on that very render, never box A's client.
    rerender({ box: 'box-b' });
    const clientB = result.current;
    expect(clientB).not.toBe(clientA);
    const boxBRenders = seenDuringRender.filter((entry) => entry.box === 'box-b');
    expect(boxBRenders.length).toBeGreaterThan(0);
    for (const entry of boxBRenders) {
      expect(entry.client).toBe(clientB);
      expect(entry.client).not.toBe(clientA);
    }
    // Box A's old client is cleared in the effect cleanup.
    expect(clientA.getQueryData(['whombat', 'homeBox', { call: 'me' }, {}])).toBeUndefined();

    // Re-rendering with the same box keeps the same client instance.
    rerender({ box: 'box-b' });
    expect(result.current).toBe(clientB);

    clientB.setQueryData(['whombat', 'homeBox', { call: 'me' }, {}], { name: 'Box B' });
    unmount();
    expect(clientB.getQueryData(['whombat', 'homeBox', { call: 'me' }, {}])).toBeUndefined();
  });
});

describe('useHomeConnectionState', () => {
  it('keeps a stable subscribe callback across re-renders so it does not resubscribe every render', () => {
    const state: HomeConnectionState = { phase: 'connecting' };
    const subscribe = vi.fn(() => () => {});
    const connection: HomeConnection = {
      box: 'box-a',
      state: () => state,
      subscribe,
      session: () => null,
      onLive: () => () => {},
      retry: () => {},
      close: () => {},
    };

    const { rerender } = renderHook(({ conn }) => useHomeConnectionState(conn), {
      initialProps: { conn: connection },
    });
    expect(subscribe).toHaveBeenCalledTimes(1);

    rerender({ conn: connection });
    rerender({ conn: connection });
    expect(subscribe).toHaveBeenCalledTimes(1);
  });
});
