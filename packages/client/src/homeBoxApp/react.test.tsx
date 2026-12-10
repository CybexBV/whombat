// @vitest-environment jsdom
import { type QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { HomeConnection, HomeConnectionState } from './connection';
import { createFakeHomeApp } from './fake';
import { useHomePasskeySetup } from './passkeyReact';
import {
  homeAppQueryKey,
  makeHomeBoxQueryClient,
  useHomeBoxQueryClient,
  useHomeConnectionState,
  useHomeUpdatesChannelSet,
} from './react';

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
      signInWithPasskey: async () => 'open' as const,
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

describe('useHomeUpdatesChannelSet', () => {
  it('puts the Home box’s answer into the cached settings’ updates', async () => {
    const home = createFakeHomeApp({ as: 'owner', now: () => new Date('2026-12-12T14:00:00+01:00') });
    const qc = makeHomeBoxQueryClient();
    qc.setQueryData(homeAppQueryKey('settings'), await home.session.call('settings', {}));
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client: qc }, children);
    const { result } = renderHook(() => useHomeUpdatesChannelSet(home.session), { wrapper });
    await act(() => result.current.mutateAsync({ channel: 'beta' }));
    expect(
      qc.getQueryData<{ updates: { channel: string } }>(homeAppQueryKey('settings'))?.updates.channel,
    ).toBe('beta');
  });
});

describe('useHomePasskeySetup', () => {
  const platform = {
    isAvailable: async () => true,
    supportsConditional: async () => false,
    create: vi.fn(),
    get: vi.fn(),
    prf: vi.fn(),
  } as never;

  it('defaults to linking an existing passkey when key status is unknown, and creating only when hasExistingKey is false', () => {
    const emptyList = { get: () => null, put: vi.fn(), unlinked: () => [], clear: () => {} } as never;
    const { result } = renderHook(() =>
      useHomePasskeySetup({
        connection: null,
        platform,
        box: 'box-a',
        home: 'Linden Lane',
        name: 'Browser',
        list: emptyList,
      }),
    );
    expect(result.current.way).toBe('link');
    act(() => result.current.makeNew());
    expect(result.current.way).toBe('make');
    act(() => result.current.again());
    expect(result.current.way).toBe('link');

    const { result: fresh } = renderHook(() =>
      useHomePasskeySetup({
        connection: null,
        platform,
        box: 'box-a',
        home: 'Linden Lane',
        name: 'Browser',
        list: emptyList,
        hasExistingKey: false,
      }),
    );
    expect(fresh.current.way).toBe('make');
  });

  it('defaults to linking an existing passkey when a saved passkey list exists', () => {
    const existingList = {
      get: () => ({ record: { appliances: ['box-0'] }, places: [] }),
      put: vi.fn(),
      unlinked: () => [],
      clear: () => {},
    } as never;
    const { result } = renderHook(() =>
      useHomePasskeySetup({
        connection: null,
        platform,
        box: 'box-a',
        home: 'Linden Lane',
        name: 'Browser',
        list: existingList,
      }),
    );
    expect(result.current.way).toBe('link');
    act(() => result.current.makeNew());
    expect(result.current.way).toBe('make');
  });
});
