import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ApplianceRegistry, KnownAppliance } from '@whombat/client/managed';
import { queryKeys } from '@whombat/client/query';
import type { ApplianceSession, SessionPool } from '@whombat/client/session';
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WAKE_CHECK_AFTER_MS } from '../managed/background';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const env = vi.hoisted(() => ({
  appListeners: new Set<(next: string) => void>(),
  netListeners: new Set<
    (state: {
      type: string;
      isConnected: boolean | null;
      isInternetReachable?: boolean | null;
      details?: unknown;
    }) => void
  >(),
  probeCalls: [] as unknown[],
  poolHandle: null as {
    device: string;
    appliance: KnownAppliance;
    session: ApplianceSession;
    client: unknown;
  } | null,
}));

vi.mock('react-native', async (original) => ({
  ...(await original<object>()),
  AppState: {
    currentState: 'active',
    addEventListener: (_type: 'change', listener: (next: string) => void) => {
      env.appListeners.add(listener);
      return { remove: () => env.appListeners.delete(listener) };
    },
  },
}));

vi.mock('@react-native-community/netinfo', () => ({
  default: {
    addEventListener: (
      listener: (state: {
        type: string;
        isConnected: boolean | null;
        isInternetReachable?: boolean | null;
        details?: unknown;
      }) => void,
    ) => {
      env.netListeners.add(listener);
      return () => env.netListeners.delete(listener);
    },
  },
}));

vi.mock('@whombat/client/session', async (original) => {
  const mod = await original<typeof import('@whombat/client/session')>();
  return {
    ...mod,
    createSessionRealtime: () => ({
      onResync: () => () => {},
      onStatus: () => () => {},
      status: () => 'open',
      subscribe: () => () => {},
    }),
    createSessionPool: vi.fn(() => {
      const emptySnapshots: [] = [];
      const pool: SessionPool = {
        sync: vi.fn(),
        setConnectBackground: vi.fn(),
        focus: vi.fn(),
        setViewing: vi.fn(),
        patchSnapshot: vi.fn(),
        refresh: vi.fn(async () => {}),
        probeAll: vi.fn((opts?: unknown) => {
          env.probeCalls.push(opts ?? {});
        }),
        applySharedSnapshots: vi.fn(),
        ensureHandle: vi.fn(() => env.poolHandle as never),
        handle: vi.fn(() => env.poolHandle as never),
        snapshots: () => emptySnapshots,
        snapshotOf: () => null,
        subscribe: () => () => {},
        close: vi.fn(),
      };
      return pool;
    }),
  };
});

vi.mock('../managed/secureStore', () => ({
  secureStore: {
    get: async () => '1',
    set: async () => {},
    remove: async () => {},
  },
}));

vi.mock('../managed/context', () => ({
  useManaged: () => ({ applianceId: 'box-a' }),
}));

vi.mock('../navigation/hooks', () => ({
  navigationRef: { isReady: () => false, navigate: vi.fn() },
  openAppUrl: vi.fn(() => false),
}));

vi.mock('../data/leaveUnsent', () => ({
  leaveChecked: (run: () => void) => run(),
}));

const { AllWhombatsHost, useAllWhombats } = await import('./host');

describe('AllWhombatsHost pooling and calm query defaults', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    env.appListeners.clear();
    env.netListeners.clear();
    env.probeCalls.length = 0;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('probes pooled connections on foreground return and NetInfo change, and uses calm pooled query defaults', async () => {
    const boxA = { device: 'box-a', peerId: 'peer-a', enrolled: true } as KnownAppliance;
    const boxB = { device: 'box-b', peerId: 'peer-b', enrolled: true } as KnownAppliance;
    const sessionB = {
      state: () => ({ status: 'open' }),
      onState: () => () => {},
    } as unknown as ApplianceSession;
    env.poolHandle = { device: 'box-b', appliance: boxB, session: sessionB, client: {} };

    const registry = {
      list: () => [boxA, boxB],
      get: (d: string) => (d === 'box-a' ? boxA : boxB),
      put: vi.fn(),
    } as unknown as ApplianceRegistry;

    const mode: { current: ReturnType<typeof useAllWhombats> } = { current: null };
    function Reader() {
      mode.current = useAllWhombats();
      return null;
    }

    let renderer!: ReturnType<typeof create>;
    await act(async () => {
      renderer = create(
        <AllWhombatsHost
          registry={registry}
          mounted="box-a"
          storeKey="test.all-whombats"
          connect={() => sessionB}
          open={vi.fn()}
        >
          <Reader />
        </AllWhombatsHost>,
      );
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    // Pooled query client uses freshness-aware refetchOnWindowFocus (false for fresh data).
    const scope = mode.current?.scopeOf('box-b');
    expect(scope).not.toBeNull();
    const refetchOnWindowFocus = scope?.queryClient.getDefaultOptions().queries?.refetchOnWindowFocus;
    expect(typeof refetchOnWindowFocus).toBe('function');
    if (typeof refetchOnWindowFocus === 'function') {
      expect(refetchOnWindowFocus({ state: { status: 'success', dataUpdatedAt: Date.now() } } as never)).toBe(
        false,
      );
      expect(refetchOnWindowFocus({ state: { status: 'error', dataUpdatedAt: Date.now() } } as never)).toBe(
        true,
      );
    }

    // Background longer than WAKE_CHECK_AFTER_MS then active -> probeAll().
    await act(async () => {
      for (const l of env.appListeners) l('background');
      vi.advanceTimersByTime(WAKE_CHECK_AFTER_MS + 1_000);
      for (const l of env.appListeners) l('active');
    });
    expect(env.probeCalls).toContainEqual({});

    // NetInfo initial report is ignored; switching to cellular probes fast.
    env.probeCalls.length = 0;
    await act(async () => {
      for (const l of env.netListeners)
        l({ type: 'wifi', isConnected: true, details: { ipAddress: '10.0.0.2' } });
    });
    expect(env.probeCalls).toEqual([]);
    await act(async () => {
      for (const l of env.netListeners) l({ type: 'cellular', isConnected: true });
    });
    expect(env.probeCalls).toEqual([{ fast: true }]);

    await act(async () => renderer.unmount());
  });

  it('QueryClient refetches chats.list scope cleanly when triggered for a failed room load', async () => {
    const qc = new QueryClient();
    const spy = vi.spyOn(qc, 'refetchQueries').mockResolvedValue();
    await act(async () => {
      const renderer = create(<QueryClientProvider client={qc}>{null}</QueryClientProvider>);
      await qc.refetchQueries({ queryKey: queryKeys.scope('chats.list', { burrow: 'hq' }) });
      renderer.unmount();
    });
    expect(spy).toHaveBeenCalledWith({ queryKey: ['whombat', 'chats.list', { burrow: 'hq' }] });
  });
});
