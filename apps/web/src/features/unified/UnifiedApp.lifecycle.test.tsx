/**
 * What outlives a render in the app of several Whombats: the pool's sessions, the name's menu and All Whombats'
 * services follow a change of Whombats, names and keys without reopening what didn't change.
 */
import { act, render } from '@testing-library/react';
import { createRegistry, type KnownAppliance } from '@whombat/client/managed';
import type { ApplianceSession, SessionPool } from '@whombat/client/session';
import type { WhombatPoolSnapshot } from '@whombat/client/unified';
import type { TabCoordinatorOptions } from '@whombat/client/web';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppServices } from '../../app/services';
import type { DirectEnvironment } from '../../managed/connect';
import type { EndpointKey } from '../../managed/keys';
import type { AllBox } from './allContext';
import type { UnifiedSwitch } from './unifiedSwitch';

const seen = vi.hoisted(() => ({
  unified: null as UnifiedSwitch | null,
  boxes: [] as readonly AllBox[],
  pools: [] as Array<{
    sync: ReturnType<typeof vi.fn>;
    close: ReturnType<typeof vi.fn>;
    setConnectBackground: ReturnType<typeof vi.fn>;
    patch: (device: string, patch: Partial<WhombatPoolSnapshot>) => void;
  }>,
  coordinators: [] as Array<{ scope: string | undefined; closed: boolean }>,
  // Whether the next coordinator wins the lead at once (another tab may hold it).
  leads: true,
  secureSessions: [] as unknown[],
  names: vi.fn(),
}));

vi.mock('../../managed/ApplianceApp', () => ({
  ApplianceApp: ({ unified }: { unified?: UnifiedSwitch }) => {
    seen.unified = unified ?? null;
    return <div data-testid="mounted-appliance" />;
  },
}));

vi.mock('./AllWhombats', () => ({
  AllWhombats: ({ boxes, unified }: { boxes: readonly AllBox[]; unified: UnifiedSwitch }) => {
    seen.boxes = boxes;
    seen.unified = unified;
    return <div data-testid="all-whombats" />;
  },
}));

// The services keep what they were made with, so the test can read their managed context.
vi.mock('../../app/services', () => ({
  createAppServices: (options: { managed?: unknown }) => ({ managed: options.managed ?? null }),
}));

vi.mock('../../managed/webPush', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../managed/webPush')>()),
  readSavedPushSync: () => ({ platform: 'webpush', address: 'https://push.example/1', appliances: [] }),
  syncPushWhombatNames: seen.names,
}));

// The made-up keys here aren't real PeerIds.
vi.mock('@whombat/client/managed', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@whombat/client/managed')>()),
  fingerprintOf: (peerId: string) => `fp-${peerId}`,
}));

vi.mock('@whombat/client/web', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@whombat/client/web')>()),
  createTabCoordinator: (options: TabCoordinatorOptions) => {
    const record = { scope: options.scope, closed: false };
    seen.coordinators.push(record);
    let leader = false;
    if (seen.leads) {
      leader = true;
      options.onLeaderChange(true);
    }
    return {
      isLeader: () => leader && !record.closed,
      publish: () => {},
      close: () => {
        record.closed = true;
      },
    };
  },
}));

vi.mock('@whombat/client/session', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@whombat/client/session')>();
  return {
    ...actual,
    createSecureSession: (options: { connector: unknown }) => {
      seen.secureSessions.push(options.connector);
      return {} as ApplianceSession;
    },
    createSessionPool: (): SessionPool => {
      const listeners = new Set<() => void>();
      let current: WhombatPoolSnapshot[] = [];
      const sessions = new Map<string, ApplianceSession>();
      const emit = () => {
        for (const l of listeners) l();
      };
      const patch = (device: string, p: Partial<WhombatPoolSnapshot>) => {
        current = current.map((s) => (s.device === device ? { ...s, ...p } : s));
        emit();
      };
      const sync = vi.fn((appliances: readonly KnownAppliance[]) => {
        current = appliances.map(
          (a) =>
            current.find((s) => s.device === a.device && s.name === a.name) ??
            ({
              device: a.device,
              name: a.name ?? a.device,
              status: 'open',
              host: null,
              accent: null,
              burrowSlug: a.device,
              unreadChatCount: 0,
            } as unknown as WhombatPoolSnapshot),
        );
        emit();
      });
      const record = { sync, close: vi.fn(), setConnectBackground: vi.fn(), patch };
      seen.pools.push(record);
      const handle = (device: string) => {
        let session = sessions.get(device);
        if (!session) {
          session = { device } as unknown as ApplianceSession;
          sessions.set(device, session);
        }
        return { device, session } as unknown as ReturnType<SessionPool['handle']>;
      };
      return {
        sync,
        setConnectBackground: record.setConnectBackground,
        focus: () => {},
        setViewing: () => {},
        patchSnapshot: patch,
        refresh: async () => {},
        applySharedSnapshots: () => {},
        ensureHandle: handle,
        handle,
        snapshots: () => current,
        snapshotOf: (device) => current.find((s) => s.device === device) ?? null,
        subscribe: (cb) => {
          listeners.add(cb);
          return () => listeners.delete(cb);
        },
        close: record.close,
      } as SessionPool;
    },
  };
});

const { UnifiedApp } = await import('./UnifiedApp');

function appliance(device: string, name: string, peer = device): KnownAppliance {
  return {
    device,
    orgId: '',
    name,
    peerId: `12D3KooW${peer}`,
    pinSource: 'add-link',
    enrolled: true,
    kitPending: false,
  };
}

function key(peer: string): EndpointKey {
  return {
    peerId: `12D3KooW${peer}`,
    fingerprint: `fp-${peer}`,
    createdAt: '2026-12-05T10:00:00Z',
    identity: {} as never,
  };
}

function setup(path: string) {
  window.history.replaceState(null, '', path);
  const registry = createRegistry(`test-lifecycle-${Math.random()}`);
  const env: DirectEnvironment = {
    connector: vi.fn(() => ({})) as unknown as DirectEnvironment['connector'],
  };
  const keyPair = key('Client');
  const props = {
    env,
    registry,
    keyPair,
    orgId: '',
    orgName: 'Northwind' as string | null,
    accountScope: 'lifecycle',
    onSignOut: vi.fn(),
    onSwitchToList: vi.fn(),
    onNotEnrolled: vi.fn(),
    onForget: vi.fn(),
    onGone: vi.fn(),
    onSetUpAgain: vi.fn(async () => {}),
  };
  const view = (appliances: KnownAppliance[], over: Partial<typeof props> = {}) => (
    <UnifiedApp {...props} {...over} appliances={appliances} />
  );
  return { props, view };
}

const managedOf = (box: AllBox | undefined) => (box?.services as AppServices | null)?.managed;

beforeEach(() => {
  seen.pools.length = 0;
  seen.coordinators.length = 0;
  seen.secureSessions.length = 0;
  seen.leads = true;
  seen.unified = null;
  seen.boxes = [];
  seen.names.mockClear();
  // The service worker the names are shared with.
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: { controller: { postMessage: vi.fn() }, addEventListener: vi.fn(), removeEventListener: vi.fn() },
  });
});

afterEach(() => {
  vi.useRealTimers();
  localStorage.clear();
  window.history.replaceState(null, '', '/');
});

describe('UnifiedApp keeps what didn’t change', () => {
  it('enrolling another Whombat syncs the same pool and only renews the tabs’ coordination', () => {
    const { view } = setup('/?box=home');
    const home = appliance('home', 'Home');
    const helpdesk = appliance('helpdesk', 'Helpdesk');
    const { rerender } = render(view([home, helpdesk]));
    expect(seen.pools).toHaveLength(1);
    expect(seen.coordinators).toHaveLength(1);

    rerender(view([home, helpdesk, appliance('lab', 'Homelab')]));
    const [pool] = seen.pools;
    expect(seen.pools).toHaveLength(1);
    expect(pool?.close).not.toHaveBeenCalled();
    expect(pool?.sync.mock.lastCall?.[0].map((a: KnownAppliance) => a.device)).toEqual([
      'home',
      'helpdesk',
      'lab',
    ]);
    // Another scope, so a new coordinator; the tab led and leads again, so its background sessions stay.
    expect(seen.coordinators.map((c) => c.closed)).toEqual([true, false]);
    expect(seen.coordinators[1]?.scope).not.toBe(seen.coordinators[0]?.scope);
    expect(pool?.setConnectBackground).not.toHaveBeenCalledWith(false);
  });

  it('a tab that led lets its background sessions go when another tab leads the new set', () => {
    const { view } = setup('/?box=home');
    const home = appliance('home', 'Home');
    const { rerender } = render(view([home, appliance('helpdesk', 'Helpdesk')]));
    vi.useFakeTimers();
    seen.leads = false;
    // Pinned again: the same device with another key.
    rerender(view([home, appliance('helpdesk', 'Helpdesk', 'Repinned')]));
    const [pool] = seen.pools;
    expect(pool?.setConnectBackground).not.toHaveBeenCalledWith(false);
    act(() => vi.runOnlyPendingTimers());
    expect(pool?.setConnectBackground).toHaveBeenLastCalledWith(false);
    expect(pool?.close).not.toHaveBeenCalled();
  });

  it('the name’s menu connects with the newest environment and key', () => {
    const { props, view } = setup('/?box=home');
    const apps = [appliance('home', 'Home'), appliance('helpdesk', 'Helpdesk')];
    const { rerender } = render(view(apps));
    const menu = seen.unified;
    const env2: DirectEnvironment = {
      connector: vi.fn(() => ({})) as unknown as DirectEnvironment['connector'],
    };
    const key2 = key('Client2');
    rerender(view(apps, { env: env2, keyPair: key2 }));
    // The same menu object, as the open Whombat's services hold it.
    expect(seen.unified).toBe(menu);
    menu?.targets?.()[1]?.connect();
    expect(props.env.connector).not.toHaveBeenCalled();
    expect(env2.connector).toHaveBeenCalledWith(expect.objectContaining({ device: 'helpdesk', key: key2 }));
  });

  it('All Whombats’ services follow a rename and the organisation’s name without a new session', () => {
    const { view } = setup('/all');
    const { rerender } = render(view([appliance('home', 'Home'), appliance('helpdesk', 'Helpdesk')]));
    const before = seen.boxes.find((b) => b.device === 'helpdesk');
    expect(managedOf(before)?.applianceName).toBe('Helpdesk');

    rerender(
      view([appliance('home', 'Home'), appliance('helpdesk', 'Service desk')], { orgName: 'Northwind BV' }),
    );
    const after = seen.boxes.find((b) => b.device === 'helpdesk');
    expect(after?.services).toBe(before?.services);
    expect(managedOf(after)?.applianceName).toBe('Service desk');
    expect(managedOf(after)?.orgName).toBe('Northwind BV');
  });

  it('refreshes preview names and accents independently of unread counts and assistant faces', async () => {
    const { props, view } = setup('/?box=home');
    const boxes = [appliance('home', 'Home'), appliance('helpdesk', 'Helpdesk')];
    for (const box of boxes) props.registry.put(box);
    // The service worker still gets the names when this browser cannot draw icons.
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    await act(async () => {
      render(view(boxes));
    });
    const [pool] = seen.pools;
    const calls = seen.names.mock.calls.length;
    expect(calls).toBeGreaterThan(0);

    await act(async () =>
      pool?.patch('helpdesk', { unreadChatCount: 3, waitingCount: 2, assistantLook: 'romy' }),
    );
    expect(seen.names).toHaveBeenCalledTimes(calls);

    await act(async () => pool?.patch('helpdesk', { name: 'Service desk' }));
    expect(seen.names).toHaveBeenCalledTimes(calls + 1);
    expect(seen.names.mock.lastCall?.[1]).toContainEqual(
      expect.objectContaining({ device: 'helpdesk', name: 'Service desk' }),
    );
    await act(async () => pool?.patch('helpdesk', { accent: 'teal' }));
    expect(seen.names).toHaveBeenCalledTimes(calls + 2);
  });
});
