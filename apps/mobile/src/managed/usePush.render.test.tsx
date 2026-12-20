import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ControlApi, PushState } from '@whombat/client/managed';
import { type ApplianceSession, type ConnectionState, sessionOps } from '@whombat/client/session';
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deferred } from '../test/deferred';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const env = vi.hoisted(() => ({
  onPushListeners: new Set<(push: { kind?: string; ref?: string; from?: string }) => void>(),
  onTokenListeners: new Set<() => void>(),
  expoTokenListeners: new Set<(token: { type: string; data: string }) => void>(),
  registerCalls: [] as string[],
  registerImpl: null as ((ask: string) => Promise<PushState>) | null,
}));

vi.mock('react-native', async (original) => ({
  ...(await original<object>()),
  Platform: { OS: 'ios', Version: '18.0' },
  Linking: { openSettings: vi.fn() },
  AppState: {
    currentState: 'active',
    addEventListener: () => ({ remove() {} }),
  },
}));

vi.mock('expo-device', () => ({ osBuildId: 'test', modelName: 'iPhone' }));

vi.mock('expo-notifications', () => ({
  getPermissionsAsync: vi.fn(async () => ({ granted: true, canAskAgain: false, status: 'granted' })),
  requestPermissionsAsync: vi.fn(async () => ({ granted: true, canAskAgain: false, status: 'granted' })),
  getDevicePushTokenAsync: vi.fn(async () => ({ data: 'token-1' })),
  addPushTokenListener: (cb: (token: { type: string; data: string }) => void) => {
    env.expoTokenListeners.add(cb);
    return { remove: () => env.expoTokenListeners.delete(cb) };
  },
}));

vi.mock('../../modules/whombat-live', () => ({
  WhombatLive: {
    lastGenericPushAt: () => null,
    onPushToken: (cb: () => void) => {
      env.onTokenListeners.add(cb);
      return () => env.onTokenListeners.delete(cb);
    },
  },
}));

vi.mock('../push/phoneNotifications', () => ({
  phoneNotifications: {
    lastPushAt: async () => null,
    onPush: (cb: (push: { kind?: string; ref?: string; from?: string }) => void) => {
      env.onPushListeners.add(cb);
      return () => env.onPushListeners.delete(cb);
    },
  },
}));

vi.mock('../push/promptStore', () => ({
  pushPrompt: {
    notNowKept: async () => false,
    offer: vi.fn(),
    withdraw: vi.fn(),
  },
}));

vi.mock('./secureStore', () => ({
  secureStore: {
    get: async () => null,
    set: async () => {},
    remove: async () => {},
  },
}));

vi.mock('./push', async (original) => {
  const mod = await original<typeof import('./push')>();
  return {
    ...mod,
    savedPushState: async () => ({ status: 'off' as const }),
    registerManagedPush: vi.fn(async ({ ask }: { ask: string }) => {
      env.registerCalls.push(ask);
      if (env.registerImpl) return env.registerImpl(ask);
      return { status: 'registered', handle: 'h_1' } satisfies PushState;
    }),
  };
});

const { onPushTokenChanged, useManagedPush } = await import('./usePush');
const { codeFor, pushAddress } = await import('../push/useElsewhere');

const flush = () => act(async () => new Promise<void>((r) => setTimeout(r, 0)));

describe('useManagedPush resilience', () => {
  beforeEach(() => {
    env.onPushListeners.clear();
    env.onTokenListeners.clear();
    env.expoTokenListeners.clear();
    env.registerCalls.length = 0;
    env.registerImpl = null;
    pushAddress.set(null);
  });

  afterEach(() => {
    pushAddress.set(null);
  });

  it.each([true, false])(
    'keeps a joined box’s sender only for the endpoint and person that registered (same person %s)',
    async (same) => {
      const qc = new QueryClient();
      const out = deferred<{ registered: boolean; device: string }>();
      const set = vi.spyOn(sessionOps, 'pushTokenSet').mockImplementationOnce(() => out.promise);
      const onSender = vi.fn();
      let person = 'member';
      const session = {
        state: () => ({
          status: 'open',
          info: { endpointId: 'end', authzGeneration: 1, account: { id: person } },
        }),
      } as unknown as ApplianceSession;
      function Harness() {
        useManagedPush({
          control: {} as ControlApi,
          session,
          device: 'local-peer',
          connection: session.state(),
          via: 'box',
          onSender,
        });
        return null;
      }
      let renderer!: ReturnType<typeof create>;
      try {
        await act(async () => {
          renderer = create(
            <QueryClientProvider client={qc}>
              <Harness />
            </QueryClientProvider>,
          );
        });
        expect(set).toHaveBeenCalledOnce();
        if (!same) person = 'other';
        await act(async () => out.resolve({ registered: true, device: 'sender-id' }));
        if (same)
          expect(onSender).toHaveBeenCalledWith('sender-id', 'member', codeFor('token-1', 'sender-id'));
        else expect(onSender).not.toHaveBeenCalled();
      } finally {
        await act(async () => renderer?.unmount());
        set.mockRestore();
      }
    },
  );

  it('retries registration on the next open connection after a failure instead of latching registeredOnce', async () => {
    const qc = new QueryClient();
    let count = 0;
    env.registerImpl = async () => {
      count += 1;
      return count === 1 ? { status: 'failed', reason: 'network' } : { status: 'registered', handle: 'h_ok' };
    };
    const control = {} as ControlApi;
    const session = {} as ApplianceSession;
    let latestState: PushState | null = null;
    function Harness({ status }: { status: ConnectionState['status'] }) {
      const push = useManagedPush({
        control,
        session,
        device: 'box-a',
        connection: { status } as ConnectionState,
      });
      latestState = push.state;
      return null;
    }

    let renderer!: ReturnType<typeof create>;
    await act(async () => {
      renderer = create(
        <QueryClientProvider client={qc}>
          <Harness status="open" />
        </QueryClientProvider>,
      );
    });
    await flush();
    expect(env.registerCalls).toHaveLength(1);
    expect(latestState).toEqual({ status: 'failed', reason: 'network' });

    // Connection drops and re-opens: registration runs again and succeeds.
    await act(async () => {
      renderer.update(
        <QueryClientProvider client={qc}>
          <Harness status="reconnecting" />
        </QueryClientProvider>,
      );
    });
    await act(async () => {
      renderer.update(
        <QueryClientProvider client={qc}>
          <Harness status="open" />
        </QueryClientProvider>,
      );
    });
    await flush();
    expect(env.registerCalls).toHaveLength(2);
    expect(latestState).toEqual({ status: 'registered', handle: 'h_ok' });

    await act(async () => renderer.unmount());
  });

  it('runs a queued follow-up registration when a token rotation arrives mid-flight', async () => {
    const qc = new QueryClient();
    const first = deferred<PushState>();
    let n = 0;
    env.registerImpl = async () => {
      n += 1;
      if (n === 1) return first.promise;
      return { status: 'registered', handle: 'h_rotated' };
    };
    const control = {} as ControlApi;
    const session = {} as ApplianceSession;
    function Harness() {
      useManagedPush({
        control,
        session,
        device: 'box-a',
        connection: { status: 'open' } as ConnectionState,
      });
      return null;
    }

    let renderer!: ReturnType<typeof create>;
    await act(async () => {
      renderer = create(
        <QueryClientProvider client={qc}>
          <Harness />
        </QueryClientProvider>,
      );
    });
    await flush();
    expect(env.registerCalls).toEqual(['look']);

    // Token rotation arrives while first registration is still in flight.
    await act(async () => {
      for (const l of env.expoTokenListeners) l({ type: 'ios', data: 'token-2' });
    });
    expect(env.registerCalls).toEqual(['look']);

    // Once the first run resolves, the pending rotation runs immediately.
    await act(async () => {
      first.resolve({ status: 'registered', handle: 'h_initial' });
    });
    await flush();
    expect(env.registerCalls).toEqual(['look', 'look']);

    await act(async () => renderer.unmount());
  });

  it('takes the token the app just asked for as no change, so registering never asks again forever', () => {
    let changes = 0;
    const off = onPushTokenChanged(() => {
      changes += 1;
    });
    pushAddress.set('token-1');
    // Asking for the token sends it again as an event (Android, every time): no change.
    for (const l of env.expoTokenListeners) l({ type: 'android', data: 'token-1' });
    expect(changes).toBe(0);
    // A new token is a change.
    for (const l of env.expoTokenListeners) l({ type: 'android', data: 'token-2' });
    expect(changes).toBe(1);
    off();
    expect(env.expoTokenListeners.size).toBe(0);
  });

  it('ignores pushes from another Whombat and refreshes inbox and chat queries for this Whombat', async () => {
    const qc = new QueryClient();
    const invalidated: unknown[] = [];
    vi.spyOn(qc, 'invalidateQueries').mockImplementation(async (filters) => {
      invalidated.push(filters?.queryKey);
    });
    pushAddress.set('token-1');
    const boxACode = codeFor('token-1', 'box-a') ?? '';
    const boxBCode = codeFor('token-1', 'box-b') ?? '';

    function Harness() {
      useManagedPush({
        control: {} as ControlApi,
        session: {} as ApplianceSession,
        device: 'box-a',
        connection: { status: 'idle' } as ConnectionState,
      });
      return null;
    }

    let renderer!: ReturnType<typeof create>;
    await act(async () => {
      renderer = create(
        <QueryClientProvider client={qc}>
          <Harness />
        </QueryClientProvider>,
      );
    });

    // Push from Box B: ignored completely.
    await act(async () => {
      for (const l of env.onPushListeners) l({ kind: 'message', from: boxBCode });
    });
    expect(invalidated).toEqual([]);

    // Push from Box A: refreshes inbox, home overview, and chat queries.
    await act(async () => {
      for (const l of env.onPushListeners) l({ kind: 'message', from: boxACode });
    });
    expect(invalidated).toContainEqual(['whombat', 'notifications.inbox']);
    expect(invalidated).toContainEqual(['whombat', 'home.overview']);
    expect(invalidated).toContainEqual(['whombat', 'chats.threads']);
    expect(invalidated).toContainEqual(['whombat', 'chats.unread']);

    await act(async () => renderer.unmount());
  });
});
