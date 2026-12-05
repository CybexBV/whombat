import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createRegistry, type KnownAppliance } from '@whombat/client/managed';
import type { SessionPool } from '@whombat/client/session';
import type { WhombatPoolSnapshot } from '@whombat/client/unified';
import { useSyncExternalStore } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebI18nProvider } from '../../i18n/provider';
import type { UnifiedSwitch } from './unifiedSwitch';

/** The name's menu the open Whombat was given, for the tests to choose from. */
const captured = vi.hoisted(() => ({ unified: null as UnifiedSwitch | null }));

const mockSnapshots: WhombatPoolSnapshot[] = [
  {
    device: 'home',
    name: 'Home',
    burrowSlug: 'home',
    purpose: 'home',
    accent: 'green',
    isolationRisk: 'standard',
    host: 'home.whombat.app',
    assistantName: 'Dusty',
    status: 'open',
    waitingCount: 0,
    unreadChatCount: 0,
    needsYou: [],
    conversations: [],
    homeChats: [],
    updatedAt: '2026-12-05T10:00:00Z',
    error: null,
    focused: false,
  },
  {
    device: 'helpdesk',
    name: 'Helpdesk',
    burrowSlug: 'helpdesk',
    purpose: 'helpdesk',
    accent: 'amber',
    isolationRisk: 'production',
    host: 'helpdesk.whombat.app',
    assistantName: 'Dusty',
    status: 'open',
    waitingCount: 1,
    unreadChatCount: 2,
    needsYou: [
      {
        id: 'app_1',
        kind: 'approval',
        severity: 'warn',
        title: 'Refund customer #421',
        body: 'Confirm refund',
        at: '2026-12-05T10:01:00Z',
        approvalNumber: 42,
        ref: { kind: 'approval', id: 'app_1' },
        actions: [{ id: 'act_1', kind: 'approve', label: 'Yes, do it', style: 'primary' }],
        group: 'you',
      },
    ],
    conversations: [
      {
        id: 'cnv_sup',
        kind: 'channel',
        slug: 'support',
        title: 'support',
        link: { type: 'chat', id: 'cnv_sup' },
        unread: 2,
        mentions: 0,
        prNumber: null,
        lastMessageAt: '2026-12-05T10:02:00Z',
      },
    ],
    homeChats: [],
    updatedAt: '2026-12-05T10:02:00Z',
    error: null,
    focused: false,
  },
];

vi.mock('../../managed/ApplianceApp', () => ({
  // The open Whombat's name menu, as buttons: All Whombats, then each Whombat.
  ApplianceApp: ({ appliance, unified }: { appliance: KnownAppliance; unified?: UnifiedSwitch }) => {
    captured.unified = unified ?? null;
    return (
      <div data-testid="mounted-appliance" data-device={appliance.device}>
        <button type="button" onClick={() => unified?.openAll()}>
          All Whombats
        </button>
        {unified && <MenuRows unified={unified} />}
      </div>
    );
  },
}));

/** The menu's Whombats, read from the pool as the real menu does. */
function MenuRows({ unified }: { unified: UnifiedSwitch }) {
  const boxes = useSyncExternalStore(unified.subscribe, unified.snapshots, unified.snapshots);
  return (
    <>
      {boxes.map((s) => (
        <button key={s.device} type="button" onClick={() => unified.open(s.device)}>
          {s.name}
        </button>
      ))}
    </>
  );
}

vi.mock('@whombat/client/session', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@whombat/client/session')>();
  return {
    ...actual,
    createSessionPool: (): SessionPool => {
      const listeners = new Set<() => void>();
      let current = mockSnapshots;
      return {
        sync: () => {},
        setConnectBackground: () => {},
        focus: () => {},
        setViewing: () => {},
        patchSnapshot: (device, patch) => {
          current = current.map((s) => (s.device === device ? { ...s, ...patch } : s));
          for (const l of listeners) l();
        },
        refresh: async () => {},
        applySharedSnapshots: () => {},
        ensureHandle: () => null,
        handle: () => null,
        snapshots: () => current,
        snapshotOf: (device) => current.find((s) => s.device === device) ?? null,
        subscribe: (cb) => {
          listeners.add(cb);
          return () => listeners.delete(cb);
        },
        close: () => {
          listeners.clear();
        },
      };
    },
  };
});

import { UnifiedApp } from './UnifiedApp';

function makeAppliance(device: string, name: string): KnownAppliance {
  return {
    device,
    orgId: '',
    name,
    peerId: `12D3KooW${device}`,
    pinSource: 'add-link',
    enrolled: true,
    kitPending: false,
    ownAddress: `https://${device}.whombat.app/`,
  };
}

describe('UnifiedApp cross-Whombat navigation', () => {
  afterEach(() => {
    localStorage.clear();
    window.history.replaceState(null, '', '/');
  });

  it('opens a Whombat from All Whombats’ name menu, and Back returns to All Whombats', async () => {
    window.history.replaceState(null, '', '/all');
    const registry = createRegistry('test-unified');
    const home = makeAppliance('home', 'Home');
    const helpdesk = makeAppliance('helpdesk', 'Helpdesk');
    registry.put(home);
    registry.put(helpdesk);
    registry.setLastUsed('home');

    render(
      <WebI18nProvider>
        <UnifiedApp
          env={{ connector: vi.fn() }}
          registry={registry}
          appliances={[home, helpdesk]}
          keyPair={{
            peerId: '12D3KooWClient',
            fingerprint: 'fp',
            createdAt: '2026-12-05T10:00:00Z',
            identity: {} as never,
          }}
          orgId=""
          orgName={null}
          accountScope="test-unified"
          onSignOut={vi.fn()}
          onSwitchToList={vi.fn()}
          onNotEnrolled={vi.fn()}
          onForget={vi.fn()}
          onGone={vi.fn()}
          onSetUpAgain={vi.fn(async () => {})}
        />
      </WebI18nProvider>,
    );

    // All Whombats, with the name's menu at the top (the pool's sessions aren't there yet in this test).
    fireEvent.click(await screen.findByRole('button', { name: /^All Whombats\. Your Whombats\./ }));
    fireEvent.click(screen.getByRole('button', { name: /^Helpdesk, / }));

    const mounted = await screen.findByTestId('mounted-appliance');
    expect(mounted.getAttribute('data-device')).toBe('helpdesk');
    expect(window.location.search).toBe('?box=helpdesk');
    expect(registry.lastUsed()).toBe('helpdesk');
    expect((window.history.state as { whombatSelection?: unknown } | null)?.whombatSelection).toEqual({
      kind: 'box',
      device: 'helpdesk',
    });

    // Browser Back returns to All Whombats cleanly (an entry from before the name's menu too).
    window.history.replaceState({ whombatSelection: { kind: 'all', tab: 'inbox' } }, '', '/all');
    window.dispatchEvent(
      new PopStateEvent('popstate', { state: { whombatSelection: { kind: 'all', tab: 'inbox' } } }),
    );
    await waitFor(() => expect(screen.queryByTestId('mounted-appliance')).toBeNull());
    expect(document.querySelector('[data-all-whombats]')).not.toBeNull();
  });

  it('opens a page of another Whombat at its address, and All Whombats from the open one', async () => {
    window.history.replaceState(null, '', '/?box=home');
    const registry = createRegistry('test-open-path');
    const home = makeAppliance('home', 'Home');
    const helpdesk = makeAppliance('helpdesk', 'Helpdesk');
    registry.put(home);
    registry.put(helpdesk);

    render(
      <WebI18nProvider>
        <UnifiedApp
          env={{ connector: vi.fn() }}
          registry={registry}
          appliances={[home, helpdesk]}
          keyPair={{
            peerId: '12D3KooWClient',
            fingerprint: 'fp',
            createdAt: '2026-12-05T10:00:00Z',
            identity: {} as never,
          }}
          orgId=""
          orgName={null}
          accountScope="test-open-path"
          onSignOut={vi.fn()}
          onSwitchToList={vi.fn()}
          onNotEnrolled={vi.fn()}
          onForget={vi.fn()}
          onGone={vi.fn()}
          onSetUpAgain={vi.fn(async () => {})}
        />
      </WebI18nProvider>,
    );
    expect((await screen.findByTestId('mounted-appliance')).getAttribute('data-device')).toBe('home');
    // The open Whombat's menu reads the pool's Whombats.
    expect(captured.unified?.snapshots().map((s) => s.device)).toEqual(['home', 'helpdesk']);

    // A link out of All Whombats (a channel of Helpdesk) opens that Whombat at the page.
    captured.unified?.open('helpdesk', '/channels/ch_1');
    await waitFor(() =>
      expect(screen.getByTestId('mounted-appliance').getAttribute('data-device')).toBe('helpdesk'),
    );
    expect(window.location.pathname).toBe('/channels/ch_1');

    fireEvent.click(screen.getByRole('button', { name: 'All Whombats' }));
    await waitFor(() => expect(screen.queryByTestId('mounted-appliance')).toBeNull());
    expect(window.location.pathname).toBe('/all');
  });

  it('preserves Whombat identity across inner router replaceState/pushState when switching boxes and pressing Back', async () => {
    window.history.replaceState(null, '', '/?box=helpdesk');
    const registry = createRegistry('test-inner-nav');
    const home = makeAppliance('home', 'Home');
    const helpdesk = makeAppliance('helpdesk', 'Helpdesk');
    registry.put(home);
    registry.put(helpdesk);

    render(
      <WebI18nProvider>
        <UnifiedApp
          env={{ connector: vi.fn() }}
          registry={registry}
          appliances={[home, helpdesk]}
          keyPair={{
            peerId: '12D3KooWClient',
            fingerprint: 'fp',
            createdAt: '2026-12-05T10:00:00Z',
            identity: {} as never,
          }}
          orgId=""
          orgName={null}
          accountScope="test-inner-nav"
          onSignOut={vi.fn()}
          onSwitchToList={vi.fn()}
          onNotEnrolled={vi.fn()}
          onForget={vi.fn()}
          onGone={vi.fn()}
          onSetUpAgain={vi.fn(async () => {})}
        />
      </WebI18nProvider>,
    );

    expect((await screen.findByTestId('mounted-appliance')).getAttribute('data-device')).toBe('helpdesk');

    // Simulate inner TanStack Router navigating to `/settings` without `whombatSelection`.
    window.history.pushState({ __TSR_index: 2 }, '', '/settings');
    const settingsState = window.history.state as { whombatSelection?: unknown } | null;
    expect(settingsState?.whombatSelection).toEqual({ kind: 'box', device: 'helpdesk' });

    // Switch to Home (updating `lastUsed` to `home`).
    fireEvent.click(screen.getByRole('button', { name: 'Home' }));
    await waitFor(() =>
      expect(screen.getByTestId('mounted-appliance').getAttribute('data-device')).toBe('home'),
    );
    expect(registry.lastUsed()).toBe('home');

    // Simulate Back returning to the tagged `/settings` entry -> must mount Helpdesk, not Home.
    window.history.replaceState(settingsState, '', '/settings');
    window.dispatchEvent(new PopStateEvent('popstate', { state: settingsState }));
    await waitFor(() =>
      expect(screen.getByTestId('mounted-appliance').getAttribute('data-device')).toBe('helpdesk'),
    );
  });

  it('reconciles device ID migration seamlessly and clears zombie selection when the active Whombat is removed', async () => {
    window.history.replaceState(null, '', '/?box=12D3KooWhelpdesk');
    const registry = createRegistry('test-reconcile');
    const home = makeAppliance('home', 'Home');
    const helpdeskInitial: KnownAppliance = {
      ...makeAppliance('helpdesk', 'Helpdesk'),
      device: '12D3KooWhelpdesk',
    };
    const helpdeskMigrated: KnownAppliance = {
      ...helpdeskInitial,
      device: 'wb-helpdesk',
    };
    const keyPair = {
      peerId: '12D3KooWClient',
      fingerprint: 'fp',
      createdAt: '2026-12-05T10:00:00Z',
      identity: {} as never,
    };
    const commonProps = {
      env: { connector: vi.fn() },
      registry,
      keyPair,
      orgId: '',
      orgName: null,
      accountScope: 'test-reconcile',
      onSignOut: vi.fn(),
      onSwitchToList: vi.fn(),
      onNotEnrolled: vi.fn(),
      onForget: vi.fn(),
      onGone: vi.fn(),
      onSetUpAgain: vi.fn(async () => {}),
    };

    const { rerender } = render(
      <WebI18nProvider>
        <UnifiedApp {...commonProps} appliances={[home, helpdeskInitial]} />
      </WebI18nProvider>,
    );
    expect((await screen.findByTestId('mounted-appliance')).getAttribute('data-device')).toBe(
      '12D3KooWhelpdesk',
    );

    // 1. Control reconciles device ID from peerId -> wb-helpdesk (same peerId): stay mounted on wb-helpdesk.
    rerender(
      <WebI18nProvider>
        <UnifiedApp {...commonProps} appliances={[home, helpdeskMigrated]} />
      </WebI18nProvider>,
    );
    await waitFor(() =>
      expect(screen.getByTestId('mounted-appliance').getAttribute('data-device')).toBe('wb-helpdesk'),
    );

    // 2. Removing the active box when another box remains falls back cleanly (no blank zombie state).
    const other = makeAppliance('lab', 'Homelab');
    rerender(
      <WebI18nProvider>
        <UnifiedApp {...commonProps} appliances={[home, other]} />
      </WebI18nProvider>,
    );
    await waitFor(() => expect(screen.queryByTestId('mounted-appliance')).toBeNull());
    expect(document.querySelector('[data-all-whombats]')).not.toBeNull();
  });
});
