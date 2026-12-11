import type { LiveActivityDisplay, Run } from '@whombat/core';
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const env = vi.hoisted(() => ({
  appState: 'active' as string,
  appListeners: new Set<(next: string) => void>(),
  realtimeStatus: 'open' as 'open' | 'reconnecting',
  statusListeners: new Set<(status: string) => void>(),
  genericPushListeners: new Set<(push: { kind: string; ref: string; from?: string }) => void>(),
  iosPushListeners: new Set<(push: { kind?: string; ref?: string; from?: string }) => void>(),
  runsRefetch: vi.fn(async () => ({})),
  approvalsRefetch: vi.fn(async () => ({})),
  runsData: { runs: [] as Run[] },
  approvalsData: { approvals: [] as unknown[] },
  active: [] as { key: string; burrow: string }[],
  shown: [] as string[],
}));

vi.mock('react-native', async (original) => ({
  ...(await original<object>()),
  Platform: { OS: 'ios' },
  AppState: {
    get currentState() {
      return env.appState;
    },
    addEventListener: (_event: string, listener: (next: string) => void) => {
      env.appListeners.add(listener);
      return { remove: () => env.appListeners.delete(listener) };
    },
  },
}));

vi.mock('@whombat/client/react', () => ({
  useRealtimeEvent: () => {},
  useRuns: () => ({ data: env.runsData, isFetching: false, refetch: env.runsRefetch }),
  useApprovals: () => ({ data: env.approvalsData, isFetching: false, refetch: env.approvalsRefetch }),
  useWhombat: () => ({
    realtime: {
      status: () => env.realtimeStatus,
      onStatus: (cb: (status: string) => void) => {
        env.statusListeners.add(cb);
        return () => env.statusListeners.delete(cb);
      },
    },
  }),
}));

vi.mock('../data/BurrowProvider', () => ({
  useBurrowBase: () => ({
    slug: 'hq',
    people: {
      get: (id: string) =>
        id === 'prn_agent'
          ? { id: 'prn_agent', kind: 'agent', name: 'Dusty', shortName: 'Dusty' }
          : id === 'prn_me'
            ? { id: 'prn_me', kind: 'person', name: 'Mara', shortName: 'Mara' }
            : undefined,
    },
    currentBootstrap: () => ({
      me: { id: 'prn_me' },
      principals: [
        { id: 'prn_me', kind: 'person', name: 'Mara' },
        { id: 'prn_agent', kind: 'agent', name: 'Dusty' },
      ],
      sidebar: { dms: [{ id: 'cnv_1' }], branchRooms: [] },
    }),
  }),
}));

vi.mock('../i18n', () => ({
  useI18n: () => ({ rawLocale: 'en', locale: 'en' }),
}));

vi.mock('../managed/context', () => ({
  useManaged: () => ({ applianceId: 'box-a' }),
}));

vi.mock('../push/phoneNotifications', () => ({
  phoneNotifications: {
    onPush: (cb: (push: { kind?: string; ref?: string; from?: string }) => void) => {
      env.iosPushListeners.add(cb);
      return () => env.iosPushListeners.delete(cb);
    },
  },
}));

vi.mock('../../modules/whombat-live', async (original) => {
  const mod = await original<typeof import('../../modules/whombat-live')>();
  return {
    ...mod,
    WhombatLive: {
      configure: vi.fn(),
      show: vi.fn(async (display: LiveActivityDisplay) => {
        env.shown.push(display.key);
        return null;
      }),
      end: vi.fn(async () => {}),
      active: vi.fn(async () => env.active),
      recent: vi.fn(async () => []),
      onPush: () => () => {},
      onGenericPush: (cb: (push: { kind: string; ref: string; from?: string }) => void) => {
        env.genericPushListeners.add(cb);
        return () => env.genericPushListeners.delete(cb);
      },
    },
  };
});

const { LiveActivityBridge } = await import('./LiveActivityBridge');
const { codeFor, pushAddress } = await import('../push/useElsewhere');

function runningRun(id: string): Run {
  return {
    id,
    number: 1,
    burrowId: 'brw_1',
    agentId: 'prn_agent',
    askedById: 'prn_me',
    conversationId: 'cnv_1',
    title: 'Deploy web',
    status: 'live',
    progress: 40,
    startedAt: '2026-12-11T10:00:00Z',
    finishedAt: null,
    summary: null,
    steps: [],
  } as unknown as Run;
}

describe('LiveActivityBridge iOS fixes', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(100_000);
    env.appState = 'active';
    env.appListeners.clear();
    env.realtimeStatus = 'open';
    env.statusListeners.clear();
    env.genericPushListeners.clear();
    env.iosPushListeners.clear();
    env.runsRefetch.mockClear();
    env.approvalsRefetch.mockClear();
    env.runsData = { runs: [] };
    env.approvalsData = { approvals: [] };
    env.active = [];
    env.shown = [];
    pushAddress.set('token-1');
  });

  afterEach(() => {
    vi.useRealTimers();
    pushAddress.set(null);
  });

  it('does not refetch on active -> inactive -> active while realtime is open, but reloads after background disconnect', async () => {
    let renderer!: ReturnType<typeof create>;
    await act(async () => {
      renderer = create(<LiveActivityBridge />);
    });

    // Face ID / Control Center: active -> inactive -> active.
    await act(async () => {
      for (const l of env.appListeners) l('inactive');
      for (const l of env.appListeners) l('active');
    });
    expect(env.runsRefetch).not.toHaveBeenCalled();
    expect(env.approvalsRefetch).not.toHaveBeenCalled();

    // Background with a realtime drop -> active triggers reload.
    await act(async () => {
      for (const l of env.appListeners) l('background');
      env.realtimeStatus = 'reconnecting';
      for (const l of env.statusListeners) l('reconnecting');
      env.realtimeStatus = 'open';
      for (const l of env.appListeners) l('active');
    });
    expect(env.runsRefetch).toHaveBeenCalledTimes(1);
    expect(env.approvalsRefetch).toHaveBeenCalledTimes(1);

    await act(async () => renderer.unmount());
  });

  it('ignores pushes from other Whombats and reloads on pushes for this Whombat', async () => {
    const boxACode = codeFor('token-1', 'box-a') ?? '';
    const boxBCode = codeFor('token-1', 'box-b') ?? '';

    let renderer!: ReturnType<typeof create>;
    await act(async () => {
      renderer = create(<LiveActivityBridge />);
    });

    await act(async () => {
      for (const l of env.iosPushListeners) l({ kind: 'run', ref: 'r1', from: boxBCode });
      for (const l of env.genericPushListeners) l({ kind: 'run', ref: 'r2', from: boxBCode });
    });
    expect(env.runsRefetch).not.toHaveBeenCalled();

    await act(async () => {
      for (const l of env.iosPushListeners) l({ kind: 'run', ref: 'r3', from: boxACode });
    });
    expect(env.runsRefetch).toHaveBeenCalledTimes(1);
    expect(env.approvalsRefetch).toHaveBeenCalledTimes(1);

    await act(async () => renderer.unmount());
  });

  it('does not resurrect user-dismissed activities on iOS during the 5-minute keepalive', async () => {
    const run = runningRun('run_1');
    env.runsData = { runs: [run] };
    env.active = [];

    let renderer!: ReturnType<typeof create>;
    await act(async () => {
      renderer = create(<LiveActivityBridge />);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    // Initial load presents the ongoing run.
    expect(env.shown).toEqual(['run:run_1']);
    env.shown.length = 0;

    // User dismisses it on Lock Screen (`active()` stays empty, iOS `recent()` is empty).
    // 5-minute keepalive fires: must NOT resurrect `run:run_1`.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5 * 60_000);
    });
    expect(env.shown).toEqual([]);

    // If an activity IS still on screen, keepalive refreshes it.
    env.active = [{ key: 'run:run_1', burrow: 'hq' }];
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5 * 60_000);
    });
    expect(env.shown).toEqual(['run:run_1']);

    await act(async () => renderer.unmount());
  });
});
