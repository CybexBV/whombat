import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ApplianceSession } from '@whombat/client/session';
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ShadeNotification } from '../../modules/whombat-live';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const state = vi.hoisted(() => ({
  appState: 'active' as string,
  appListeners: new Set<(next: string) => void>(),
  shade: [] as ShadeNotification[],
  cancelled: [] as string[][],
  resolved: [] as { appliance: string; ref: string }[],
  resolveResult: new Map<string, unknown>(),
  realtimeRead: null as ((e: { ids: readonly string[] | null; before?: string }) => void) | null,
  slug: 'hq',
  managed: null as {
    applianceId: string;
    cacheScope: string;
    connection: { status: string };
    session: ApplianceSession & { _appliance?: string };
  } | null,
}));

vi.mock('react-native', async (original) => ({
  ...(await original<object>()),
  AppState: {
    get currentState() {
      return state.appState;
    },
    addEventListener: (_event: string, listener: (next: string) => void) => {
      state.appListeners.add(listener);
      return { remove: () => state.appListeners.delete(listener) };
    },
  },
}));

vi.mock('../../modules/whombat-live', () => ({
  WhombatLive: {
    onPush: () => () => {},
    setPushHomes: () => {},
  },
}));

vi.mock('@whombat/client/managed', async (original) => {
  const mod = await original<typeof import('@whombat/client/managed')>();
  return {
    ...mod,
    resolvePushRef: vi.fn(async (session: ApplianceSession & { _appliance?: string }, ref: string) => {
      const appliance = session._appliance ?? 'unknown';
      state.resolved.push({ appliance, ref });
      return state.resolveResult.get(`${appliance}:${ref}`) ?? { to: 'inbox', missing: true };
    }),
  };
});

vi.mock('@whombat/client/react', () => ({
  useRealtimeEvent: (_event: string, cb: (e: { ids: readonly string[] | null; before?: string }) => void) => {
    state.realtimeRead = cb;
  },
}));

vi.mock('../data/BurrowProvider', () => ({
  useBurrowBase: () => ({ slug: state.slug }),
}));

vi.mock('../managed/context', () => ({
  useManaged: () => state.managed,
}));

vi.mock('./phoneNotifications', () => ({
  phoneNotifications: {
    available: () => true,
    shade: async () => state.shade,
    cancel: async (tags: string[]) => {
      if (tags.length) state.cancelled.push(tags);
    },
    onPush: () => () => {},
  },
}));

const { NotificationShadeBridge } = await import('./ShadeBridge');
const { knownPushRefs, goneRefKey, targetRefKey, targetsForAppliance } = await import('./knownRefs');
const { ElsewhereBridge, codeFor, pushAddress, readShadeAgain, useElsewhere } = await import(
  './useElsewhere'
);

function makeManaged(applianceId: string, status = 'open') {
  return {
    applianceId,
    cacheScope: applianceId,
    connection: { status },
    session: { _appliance: applianceId } as unknown as ApplianceSession & { _appliance?: string },
  };
}

describe('NotificationShadeBridge and ElsewhereBridge', () => {
  beforeEach(async () => {
    vi.useFakeTimers();
    state.appState = 'active';
    state.appListeners.clear();
    state.shade = [];
    state.cancelled = [];
    state.resolved = [];
    state.resolveResult.clear();
    state.realtimeRead = null;
    state.slug = 'hq';
    state.managed = makeManaged('box-a', 'open');
    knownPushRefs.clear();
    pushAddress.set(null);
    await readShadeAgain();
  });

  afterEach(() => {
    vi.useRealTimers();
    knownPushRefs.clear();
    pushAddress.set(null);
  });

  it('skips marked notifications while pushAddress is null, then re-checks once address and connection are ready', async () => {
    const qc = new QueryClient();
    const boxACode = codeFor('token-1', 'box-a') ?? '';
    const boxBCode = codeFor('token-1', 'box-b') ?? '';
    state.shade = [
      { tag: 'tag-b', postedAt: 1000, ref: 'ref-b', kind: 'message', from: boxBCode },
      { tag: 'tag-a', postedAt: 1000, ref: 'ref-a', kind: 'message', from: boxACode },
    ];
    state.resolveResult.set('box-a:ref-a', { to: 'inbox', missing: true });
    state.managed = makeManaged('box-a', 'connecting');

    let renderer!: ReturnType<typeof create>;
    await act(async () => {
      renderer = create(
        <QueryClientProvider client={qc}>
          <NotificationShadeBridge />
        </QueryClientProvider>,
      );
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    // Address unknown: neither Box B nor Box A is resolved or cancelled, and nothing is poisoned.
    expect(state.resolved).toEqual([]);
    expect(state.cancelled).toEqual([]);
    expect(knownPushRefs.size).toBe(0);

    // Address arrives while still connecting: still cannot resolve until connection opens.
    await act(async () => {
      pushAddress.set('token-1');
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(state.resolved).toEqual([]);

    // Connection opens: re-checks and resolves only Box A's notification, never Box B's.
    state.managed = makeManaged('box-a', 'open');
    await act(async () => {
      renderer.update(
        <QueryClientProvider client={qc}>
          <NotificationShadeBridge />
        </QueryClientProvider>,
      );
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(state.resolved).toEqual([{ appliance: 'box-a', ref: 'ref-a' }]);
    expect(state.cancelled).toEqual([['tag-a']]);
    // Unscoped ref is never poisoned; gone is scoped to box-a only.
    expect(knownPushRefs.get('ref-a')).toBeUndefined();
    expect(knownPushRefs.get(goneRefKey('box-a', 'ref-a'))).toBe('gone');
    expect(targetsForAppliance(knownPushRefs, 'box-b').get('ref-a')).toBeUndefined();
    expect(targetsForAppliance(knownPushRefs, 'box-a').get('ref-a')).toBe('gone');

    await act(async () => {
      renderer.unmount();
    });
  });

  it('clears the settle timer on unmount so run never fires after sign-out', async () => {
    const qc = new QueryClient();
    pushAddress.set('token-1');
    const boxACode = codeFor('token-1', 'box-a') ?? '';
    state.shade = [{ tag: 'tag-a', postedAt: 1000, ref: 'ref-a', kind: 'message', from: boxACode }];

    let renderer!: ReturnType<typeof create>;
    await act(async () => {
      renderer = create(
        <QueryClientProvider client={qc}>
          <NotificationShadeBridge />
        </QueryClientProvider>,
      );
    });
    await act(async () => {
      renderer.unmount();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(state.resolved).toEqual([]);
    expect(state.cancelled).toEqual([]);
  });

  it('resets reads.allBefore when switching burrows', async () => {
    const qc = new QueryClient();
    pushAddress.set('token-1');
    const boxACode = codeFor('token-1', 'box-a') ?? '';
    knownPushRefs.set(targetRefKey('box-a', 'ref-b2'), {
      burrow: 'burrow-2',
      link: { type: 'dm', room: 'chat' },
    });
    state.shade = [{ tag: 'tag-b2', postedAt: 1000, ref: 'ref-b2', kind: 'message', from: boxACode }];

    let renderer!: ReturnType<typeof create>;
    await act(async () => {
      renderer = create(
        <QueryClientProvider client={qc}>
          <NotificationShadeBridge />
        </QueryClientProvider>,
      );
      await vi.advanceTimersByTimeAsync(500);
    });
    // Mark all read on burrow hq.
    await act(async () => {
      state.realtimeRead?.({ ids: null, before: new Date(5000).toISOString() });
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(state.cancelled).toEqual([]);

    // Switch to burrow-2: allBefore from hq must be cleared so burrow-2's notification stays.
    state.slug = 'burrow-2';
    await act(async () => {
      renderer.update(
        <QueryClientProvider client={qc}>
          <NotificationShadeBridge />
        </QueryClientProvider>,
      );
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(state.cancelled).toEqual([]);

    await act(async () => {
      renderer.unmount();
    });
  });

  it('diffs elsewhere notifications by tag, kind, and from and only polls while active', async () => {
    pushAddress.set('token-1');
    const boxBCode = codeFor('token-1', 'box-b') ?? '';
    state.appState = 'background';
    state.shade = [{ tag: 'same-tag', postedAt: 1, kind: 'message', from: boxBCode }];

    const seen: { current: ReturnType<typeof useElsewhere> | null } = { current: null };
    function Reader() {
      seen.current = useElsewhere('box-a');
      return null;
    }

    let renderer!: ReturnType<typeof create>;
    await act(async () => {
      renderer = create(
        <>
          <ElsewhereBridge />
          <Reader />
        </>,
      );
      await vi.advanceTimersByTimeAsync(60_000);
    });
    // Mounted while backgrounded: no polling ran yet.
    expect(seen.current?.total).toBe(0);

    // Coming active reads shade and starts polling.
    state.appState = 'active';
    await act(async () => {
      for (const l of state.appListeners) l('active');
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(seen.current?.of('box-b')).toEqual({ count: 1, approval: false });

    // Same tag changes kind from message to approval: diff notices and updates approval flag.
    state.shade = [{ tag: 'same-tag', postedAt: 2, kind: 'approval', from: boxBCode }];
    await act(async () => {
      await readShadeAgain();
    });
    expect(seen.current?.of('box-b')).toEqual({ count: 1, approval: true });

    await act(async () => {
      renderer.unmount();
    });
  });
});
