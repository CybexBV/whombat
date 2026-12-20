import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ApplianceRegistry, KnownAppliance } from '@whombat/client/managed';
import { queryKeys } from '@whombat/client/query';
import type { ApplianceSession, SessionPool } from '@whombat/client/session';
import { ScrollView } from 'react-native';
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WAKE_CHECK_AFTER_MS } from '../managed/background';
import {
  ScrollPositions,
  scrollPositions,
  useListScrollPlace,
  useScrollPlace,
} from '../navigation/scrollPlace';
import { channelHop } from './model';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const env = vi.hoisted(() => ({
  appListeners: new Set<(next: string) => void>(),
  wipeListeners: new Set<() => void>(),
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

vi.mock('../data/secureBoxNative', () => ({
  deviceBox: () => ({
    onWipe(listener: () => void) {
      env.wipeListeners.add(listener);
      return () => env.wipeListeners.delete(listener);
    },
  }),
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
    const boxB = { device: 'box-b', peerId: 'peer-b', enrolled: true, orgId: 'org' } as KnownAppliance;
    const sessionB = {
      state: () => ({
        status: 'open',
        info: { appliance: { id: boxB.peerId }, account: { id: 'acc_mara' }, authzGeneration: 1 },
      }),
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

  it('keeps All on through a channel switch and drops unavailable or changed sessions', async () => {
    const boxes = ['a', 'b'].map((device) => ({
      device,
      peerId: `peer-${device}`,
      orgId: 'org',
      enrolled: true,
    })) as KnownAppliance[];
    const get = (device: string) => boxes.find((b) => b.device === device);
    const registry = { list: () => boxes, get } as ApplianceRegistry;
    let generation = 1;
    let peer = 'peer-b';
    const session = {
      state: () => ({
        status: 'open',
        info: { appliance: { id: peer }, account: { id: 'acc_mara' }, authzGeneration: generation },
      }),
      onState: () => () => {},
    } as unknown as ApplianceSession;
    const appliance = get('b');
    if (!appliance) throw Error('missing fixture');
    env.poolHandle = { device: 'b', appliance, session, client: {} };
    const open = vi.fn();
    const mode: { current: ReturnType<typeof useAllWhombats> } = { current: null };
    function Reader() {
      mode.current = useAllWhombats();
      return null;
    }
    const draw = (mounted: string) => (
      <AllWhombatsHost
        registry={registry}
        mounted={mounted}
        storeKey="test.room-hop"
        connect={() => session}
        open={open}
      >
        <Reader />
      </AllWhombatsHost>
    );
    let renderer!: ReturnType<typeof create>;
    await act(async () => {
      renderer = create(draw('a'));
    });
    try {
      const first = mode.current?.scopeOf('b');
      first?.queryClient.setQueryData(['item'], 'private');
      generation++;
      const second = mode.current?.scopeOf('b');
      expect(second?.queryClient).not.toBe(first?.queryClient);
      expect(first?.queryClient.getQueryData(['item'])).toBeUndefined();
      const target = channelHop('cnv_ch_general');
      peer = 'wrong';
      mode.current?.hop('b', target);
      expect(mode.current?.scopeOf('b')).toBeNull();
      peer = 'peer-b';
      appliance.enrolled = false;
      mode.current?.hop('b', target);
      expect(open).not.toHaveBeenCalled();
      appliance.enrolled = true;
      mode.current?.hop('b', target);
      expect(open).toHaveBeenCalledWith('b');
      await act(async () => renderer.update(draw('b')));
      expect(mode.current?.on).toBe(true);
      const scope = 'org/peer-b/acc_mara/2';
      expect(mode.current?.hasHop('b', scope)).toBe(true);
      expect(mode.current?.takeHop('b', scope)).toEqual(target);
      expect(mode.current?.takeHop('b', scope)).toBeNull();
    } finally {
      await act(async () => renderer.unmount());
    }
  });

  it('restores mixed lists on Back after a hop, only within the same All session', async () => {
    const a = { device: 'a', peerId: 'peer-a', orgId: 'org', enrolled: true } as KnownAppliance;
    const b = { ...a, device: 'b', peerId: 'peer-b' };
    const registry = { list: () => [a, b], get: (id: string) => (id === 'a' ? a : b) } as ApplianceRegistry;
    const session = {
      state: () => ({
        status: 'open',
        info: { appliance: { id: b.peerId }, account: { id: 'acc_mara' }, authzGeneration: 1 },
      }),
    } as ApplianceSession;
    env.poolHandle = { device: 'b', appliance: b, session, client: {} };
    const open = vi.fn();
    const boxes = { a: scrollPositions(), b: scrollPositions() };
    const scrollTo = vi.fn();
    let mode!: NonNullable<ReturnType<typeof useAllWhombats>>;
    let chat!: ReturnType<typeof useScrollPlace>;
    let thread!: ReturnType<typeof useScrollPlace>;
    function Lists() {
      chat = useScrollPlace('all/chat/all');
      thread = useScrollPlace('thread/msg_a');
      const inbox = useListScrollPlace('all/inbox', true);
      const automations = useListScrollPlace('all/automations', true);
      return (
        <>
          <ScrollView {...inbox} />
          <ScrollView {...automations} />
        </>
      );
    }
    function Navigator({ detail }: { detail: boolean }) {
      const all = useAllWhombats();
      if (!all) throw Error('missing host');
      mode = all;
      return all.on && !detail ? <Lists /> : null;
    }
    const draw = (device: keyof typeof boxes, detail = false, account = 'mara') => (
      <AllWhombatsHost
        key={account}
        registry={registry}
        mounted={device}
        storeKey="test.list-hop"
        connect={() => session}
        open={open}
      >
        <ScrollPositions.Provider key={device} value={boxes[device]}>
          <Navigator detail={detail} />
        </ScrollPositions.Provider>
      </AllWhombatsHost>
    );
    let renderer!: ReturnType<typeof create>;
    await act(async () => {
      renderer = create(draw('a'), { createNodeMock: () => ({ scrollTo }) });
    });
    const lists = () => renderer.root.findAllByType(ScrollView).map((view) => view.props);
    try {
      const [inbox, automations] = lists();
      if (!inbox || !automations) throw Error('missing mixed lists');
      chat.record(220);
      inbox.onScroll({ nativeEvent: { contentOffset: { y: 360 } } });
      automations.onScroll({ nativeEvent: { contentOffset: { y: 480 } } });
      thread.record(710);
      const target = channelHop('cnv_ch_general');
      mode.hop('b', target);
      expect(open).toHaveBeenCalledWith('b');
      await act(async () => renderer.update(draw('b', true)));
      expect(mode.takeHop('b', 'org/peer-b/acc_mara/1')).toEqual(target);
      await act(async () => renderer.update(draw('b')));
      const move = vi.fn();
      chat.sized(1000, move);
      expect(move).toHaveBeenCalledWith(220);
      // The first Whombat's rows don't fill enough of the list to reach the saved position.
      for (const list of lists()) {
        list.onLayout({ nativeEvent: { layout: { height: 600 } } });
        list.onContentSizeChange(400, 800);
      }
      expect(scrollTo).not.toHaveBeenCalled();
      for (const list of lists()) list.onContentSizeChange(400, 1200);
      expect(scrollTo.mock.calls).toEqual([[{ y: 360, animated: false }], [{ y: 480, animated: false }]]);
      expect(thread.pending()).toBe(false);
      expect(boxes.a.snapshot()).toEqual({ 'thread/msg_a': 710 });
      expect(boxes.b.snapshot()).toEqual({});

      await act(async () => mode.leave());
      await act(async () => mode.enter());
      expect(chat.pending()).toBe(false);
      chat.record(90);
      await act(async () => renderer.update(draw('a')));
      expect(chat.pending()).toBe(true);
      await act(async () => {
        for (const wipe of env.wipeListeners) wipe();
      });
      expect(chat.pending()).toBe(false);
      chat.record(150);
      await act(async () => renderer.update(draw('b', false, 'sam')));
      expect(chat.pending()).toBe(false);
    } finally {
      await act(async () => renderer.unmount());
    }
    expect(env.wipeListeners.size).toBe(0);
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
