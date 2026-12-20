import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createRegistry, fingerprintOf, type KnownAppliance, pushFromCode } from '@whombat/client/managed';
import type { SessionPool } from '@whombat/client/session';
import type { WhombatPoolSnapshot } from '@whombat/client/unified';
import { generateIdentity } from '@whombat/secure-channel';
import { useSyncExternalStore } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebI18nProvider } from '../../i18n/provider';
import { browserStorageScope } from '../../managed/browserCache';
import type { HomeBoxHub } from '../homeBoxApp/hub';
import type { UnifiedSwitch } from './unifiedSwitch';
import { whombatIdentities } from './whombatIdentity';

/** The name's menu the open Whombat was given, for the tests to choose from. */
const captured = vi.hoisted(() => ({
  unified: null as UnifiedSwitch | null,
  homeBoxes: null as { open(box: string, path?: string): void } | null,
  homeFrame: null as { unified?: UnifiedSwitch; onLeave: () => void } | null,
  handles: new Map<string, { session: unknown }>(),
  probeAll: false,
  onSignOut: null as (() => void) | null,
  poolCreateSession: null as ((args: { appliance: KnownAppliance }) => unknown) | null,
  nextSecureSession: null as ((opts: { cached?: () => unknown }) => unknown) | null,
}));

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
  ApplianceApp: ({
    appliance,
    unified,
    homeBoxes,
    pooled,
    onSignOut,
  }: {
    appliance: KnownAppliance;
    unified?: UnifiedSwitch;
    homeBoxes?: { open(box: string, path?: string): void };
    pooled?: { session: { state(): { status: string; reason?: string } } };
    onSignOut?: () => void;
  }) => {
    captured.unified = unified ?? null;
    captured.homeBoxes = homeBoxes ?? null;
    captured.onSignOut = onSignOut ?? null;
    const st = pooled?.session.state();
    return (
      <div
        data-testid="mounted-appliance"
        data-device={appliance.device}
        data-pooled={pooled ? 'yes' : 'no'}
        data-pooled-status={st ? `${st.status}:${st.reason ?? ''}` : 'none'}
      >
        <button type="button" onClick={() => unified?.openAll()}>
          All Whombats
        </button>
        {unified && <MenuRows unified={unified} />}
      </div>
    );
  },
}));

vi.mock('../homeBoxApp/HomeOnlyApp', () => ({
  // A Home box's own pages: what they were given, and nothing of a Whombat's.
  HomeOnlyApp: (props: { unified?: UnifiedSwitch; onLeave: () => void }) => {
    captured.homeFrame = props;
    return <div data-testid="home-frame" />;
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
    createSecureSession: (opts: Parameters<typeof actual.createSecureSession>[0]) =>
      captured.nextSecureSession
        ? (captured.nextSecureSession(opts as never) as never)
        : actual.createSecureSession(opts),
    createSessionPool: (opts?: {
      createSession?: (args: { appliance: KnownAppliance }) => unknown;
    }): SessionPool => {
      captured.poolCreateSession = opts?.createSession ?? null;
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
        ensureHandle: (device) => (captured.handles.get(device) as never) ?? null,
        handle: (device) => (captured.handles.get(device) as never) ?? null,
        ...(captured.probeAll ? { probeAll: () => {} } : {}),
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

const HOME_BOX = '12D3KooWLindenLane';

function renderUnified(scope: string, registry = createRegistry(scope)) {
  const home = makeAppliance('home', 'Home');
  const helpdesk = makeAppliance('helpdesk', 'Helpdesk');
  registry.put(home);
  registry.put(helpdesk);
  const show = (appliances: KnownAppliance[]) => (
    <WebI18nProvider>
      <UnifiedApp
        env={{ connector: vi.fn() }}
        registry={registry}
        appliances={appliances}
        keyPair={{
          peerId: '12D3KooWClient',
          fingerprint: 'fp',
          createdAt: '2026-12-05T10:00:00Z',
          identity: {} as never,
        }}
        orgId=""
        orgName={null}
        accountScope={scope}
        onSignOut={vi.fn()}
        onSwitchToList={vi.fn()}
        onNotEnrolled={vi.fn()}
        onForget={vi.fn()}
        onGone={vi.fn()}
        onSetUpAgain={vi.fn(async () => {})}
      />
    </WebI18nProvider>
  );
  const view = render(show([home, helpdesk]));
  return (appliances: KnownAppliance[]) => view.rerender(show(appliances));
}

describe('a Whombat Home box in the app that holds the person’s Whombats', () => {
  afterEach(() => {
    captured.homeBoxes = null;
    captured.homeFrame = null;
    localStorage.clear();
    window.history.replaceState(null, '', '/');
  });

  it('puts a distinct code before matching box names even without their own addresses', async () => {
    const saved = [...mockSnapshots];
    const peers = [
      '12D3KooW9w6DSVSH3c1ea57aKZvt1uACiQA5TDwyzeBXD9gjQstH',
      '12D3KooWB4YDRsnEyE1AfeV5fbDEVYP4zcRcTfwhdnxydWRvdMur',
    ];
    const name = 'Office '.repeat(8).trim();
    try {
      for (const [i, box] of saved.entries()) {
        const peer = peers[i];
        if (!peer) throw new Error('Missing fixture peer');
        mockSnapshots[i] = {
          ...box,
          name,
          host: null,
          appliance: { ...makeAppliance(box.device, name), peerId: peer, ownAddress: null },
        };
      }
      window.history.replaceState(null, '', `/homebox/${HOME_BOX}/assistant`);
      renderUnified('test-home-identical-names');
      expect(await screen.findByTestId('home-frame')).toBeTruthy();
      expect(captured.homeFrame?.unified?.snapshots().map((s) => s.name)).toEqual(
        peers.map((peer) => `${fingerprintOf(peer).slice(0, 5)} · ${name}`),
      );
      expect(mockSnapshots.map((s) => s.name)).toEqual([name, name]);
    } finally {
      mockSnapshots.splice(0, mockSnapshots.length, ...saved);
    }
  });

  it('hands Home’s assistant the Whombats this browser is let in at, away or a member’s, with their PeerIds', async () => {
    const saved = [...mockSnapshots];
    const [home, helpdesk] = saved;
    if (!home || !helpdesk) throw new Error('Missing fixture snapshot');
    try {
      // At first load the Home Whombat is away before the pool learnt whose it is; Helpdesk is a member's.
      mockSnapshots[0] = {
        ...home,
        status: 'offline',
        viewerRole: null,
        appliance: makeAppliance('home', 'Home'),
      };
      mockSnapshots[1] = {
        ...helpdesk,
        viewerRole: 'member',
        appliance: makeAppliance('helpdesk', 'Helpdesk'),
      };
      // This browser was let go at another: that one is the account's to connect again, not the app's own.
      mockSnapshots.push({
        ...home,
        device: 'gone',
        name: 'Gone',
        status: 'unenrolled',
        viewerRole: null,
        appliance: { ...makeAppliance('gone', 'Gone'), enrolled: false },
      });
      window.history.replaceState(null, '', '/?box=home');
      renderUnified('test-home-assistant-sources');
      expect(await screen.findByTestId('mounted-appliance')).toBeTruthy();
      const hub = captured.homeBoxes as unknown as HomeBoxHub;
      await waitFor(() =>
        expect(
          hub.assistantSources?.().map(({ device, owner, connecting, peer, member, enrolled }) => ({
            device,
            owner,
            connecting,
            peer,
            member,
            enrolled,
          })),
        ).toEqual([
          {
            device: 'home',
            owner: false,
            connecting: false,
            peer: '12D3KooWhome',
            member: false,
            enrolled: true,
          },
          {
            device: 'helpdesk',
            owner: false,
            connecting: false,
            peer: '12D3KooWhelpdesk',
            member: true,
            enrolled: true,
          },
        ]),
      );
      // Neither is asked anything by the move from Home Assistant.
      expect(hub.haWhombats()).toEqual([]);
    } finally {
      mockSnapshots.splice(0, mockSnapshots.length, ...saved);
    }
  });

  it('opens at its address on its own pages, with no Whombat around them', async () => {
    window.history.replaceState(null, '', `/homebox/${HOME_BOX}/people`);
    const registry = createRegistry('test-home-address');
    registry.setLastUsed('helpdesk');
    renderUnified('test-home-address', registry);
    expect(await screen.findByTestId('home-frame')).toBeTruthy();
    expect(screen.queryByTestId('mounted-appliance')).toBeNull();
    // Its menu lists the person's Whombats, the way back to them.
    expect(captured.homeFrame?.unified?.snapshots().map((s) => s.device)).toEqual(['home', 'helpdesk']);
  });

  it('opens from a Whombat on its own pages, not in that Whombat’s, and goes back to a Whombat from there', async () => {
    window.history.replaceState(null, '', '/?box=home');
    renderUnified('test-home-from-whombat');
    expect((await screen.findByTestId('mounted-appliance')).getAttribute('data-device')).toBe('home');

    captured.homeBoxes?.open(HOME_BOX, '/settings');
    expect(await screen.findByTestId('home-frame')).toBeTruthy();
    expect(screen.queryByTestId('mounted-appliance')).toBeNull();
    expect(window.location.pathname).toBe(`/homebox/${HOME_BOX}/settings`);
    expect((window.history.state as { whombatSelection?: unknown }).whombatSelection).toEqual({
      kind: 'home',
    });

    captured.homeFrame?.unified?.open('helpdesk');
    await waitFor(() =>
      expect(screen.getByTestId('mounted-appliance').getAttribute('data-device')).toBe('helpdesk'),
    );

    // Back to the Home box's entry: its own pages again.
    window.history.replaceState({ whombatSelection: { kind: 'home' } }, '', `/homebox/${HOME_BOX}`);
    window.dispatchEvent(new PopStateEvent('popstate', { state: { whombatSelection: { kind: 'home' } } }));
    expect(await screen.findByTestId('home-frame')).toBeTruthy();

    // Nothing of the Home box's at its address any more: All Whombats.
    act(() => captured.homeFrame?.onLeave());
    await waitFor(() => expect(screen.queryByTestId('home-frame')).toBeNull());
    expect(window.location.pathname).toBe('/all');
  });
});

describe('UnifiedApp cross-Whombat navigation', () => {
  afterEach(() => {
    captured.handles.clear();
    captured.probeAll = false;
    captured.onSignOut = null;
    captured.poolCreateSession = null;
    captured.nextSecureSession = null;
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

  it('keeps a closed terminal pooled session mounted on its pooled bundle instead of falling back to unpooled mode', async () => {
    window.history.replaceState(null, '', '/?box=home');
    const registry = createRegistry('test-terminal-pool');
    const boxId = await generateIdentity();
    const home: KnownAppliance = { ...makeAppliance('home', 'Home'), peerId: boxId.peerId };
    registry.put(home);

    const sessionState: { status: string; reason?: string } = {
      status: 'closed',
      reason: 'identity_mismatch',
    };
    const stateListeners = new Set<(s: typeof sessionState) => void>();
    const fakeSession = {
      state: () => sessionState,
      onState: (fn: (s: typeof sessionState) => void) => {
        stateListeners.add(fn);
        return () => stateListeners.delete(fn);
      },
      onNotice: () => () => {},
      subscribe: () => () => {},
      connect: vi.fn(),
      close: vi.fn(),
      reconnectNow: vi.fn(),
      call: vi.fn(),
      invoke: vi.fn(),
      openResource: vi.fn(),
      upload: vi.fn(),
      supports: () => false,
    };
    captured.probeAll = true;
    captured.handles.set('home', { session: fakeSession });

    const onSignOut = vi.fn(); // e.g. cancelled confirm dialog: does not unmount UnifiedApp
    render(
      <WebI18nProvider>
        <UnifiedApp
          env={{ connector: vi.fn() }}
          registry={registry}
          appliances={[home]}
          keyPair={{
            peerId: '12D3KooWClient',
            fingerprint: 'fp',
            createdAt: '2026-12-05T10:00:00Z',
            identity: {} as never,
          }}
          orgId=""
          orgName={null}
          accountScope="direct"
          onSignOut={onSignOut}
          onSwitchToList={vi.fn()}
          onNotEnrolled={vi.fn()}
          onForget={vi.fn()}
          onGone={vi.fn()}
          onSetUpAgain={vi.fn(async () => {})}
        />
      </WebI18nProvider>,
    );

    const mounted = await screen.findByTestId('mounted-appliance');
    expect(mounted.getAttribute('data-pooled')).toBe('yes');
    expect(mounted.getAttribute('data-pooled-status')).toBe('closed:identity_mismatch');

    // Clicking Sign out and cancelling leaves UnifiedApp mounted and delegates cleanly to parent.
    captured.onSignOut?.();
    expect(onSignOut).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('mounted-appliance').getAttribute('data-pooled')).toBe('yes');
  });

  it('wipes encrypted box cache for background pooled sessions on welcome.clearCache, authz_changed, and revocation', async () => {
    window.history.replaceState(null, '', '/?box=home');
    const registry = createRegistry('test-bg-wipe');
    const home = makeAppliance('home', 'Home');
    const helpdesk: KnownAppliance = { ...makeAppliance('helpdesk', 'Helpdesk'), orgId: 'org_1' };
    registry.put(home);
    registry.put(helpdesk);
    whombatIdentities.set(helpdesk.peerId, { icon: 'headset', accent: 'teal' });
    whombatIdentities.set(home.peerId, { icon: 'star', accent: 'blue' });

    const stateListeners = new Set<(s: unknown) => void>();
    const noticeListeners = new Set<(n: unknown) => void>();
    let cachedGetter: (() => unknown) | undefined;
    const clearEtags = vi.fn();
    captured.nextSecureSession = (opts) => {
      cachedGetter = opts.cached;
      return {
        state: () => ({ status: 'connecting', attempt: 1 }),
        onState: (fn: (s: unknown) => void) => {
          stateListeners.add(fn);
          return () => stateListeners.delete(fn);
        },
        onNotice: (fn: (n: unknown) => void) => {
          noticeListeners.add(fn);
          return () => noticeListeners.delete(fn);
        },
        clearEtags,
        close: vi.fn(),
      };
    };

    const broadcasts: Array<{ type: string; storageScope?: string }> = [];
    const rx = new BroadcastChannel('whombat:browser-cache');
    rx.onmessage = (ev) => {
      if (ev.data && typeof ev.data.type === 'string') broadcasts.push(ev.data);
    };

    try {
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
            orgId="org_1"
            orgName={null}
            accountScope="test-bg-wipe"
            onSignOut={vi.fn()}
            onSwitchToList={vi.fn()}
            onNotEnrolled={vi.fn()}
            onForget={vi.fn()}
            onGone={vi.fn()}
            onSetUpAgain={vi.fn(async () => {})}
          />
        </WebI18nProvider>,
      );

      await waitFor(() => expect(captured.poolCreateSession).not.toBeNull());
      captured.poolCreateSession?.({ appliance: helpdesk });
      const expectedScope = browserStorageScope(helpdesk.orgId, helpdesk.peerId, '12D3KooWClient');

      // 1. Background box opens with `clearCache: true` (paired notice + open, as secure.ts emits) → wipes once.
      const openInfo = {
        appliance: { id: helpdesk.peerId, name: 'Helpdesk' },
        account: { id: 'acc_mara', name: 'Mara', principals: [] },
        endpointId: 'ep_1',
        authzGeneration: 4,
        clearCache: true,
        channel: 'app',
        direct: null,
        edition: 'work',
      };
      for (const fn of noticeListeners) fn({ kind: 'authz_changed', authzGeneration: 4, clearCache: true });
      for (const fn of stateListeners) fn({ status: 'open', info: openInfo });
      await waitFor(() =>
        expect(
          broadcasts.filter((m) => m.type === 'clear_box' && m.storageScope === expectedScope),
        ).toHaveLength(1),
      );
      expect(cachedGetter?.()).toEqual({ accountId: 'acc_mara', authzGeneration: 4 });
      expect(clearEtags).toHaveBeenCalled();

      // 2. Background box receives live `authz_changed` (gen 5) → wipes again and updates cached scope.
      for (const fn of stateListeners)
        fn({ status: 'open', info: { ...openInfo, authzGeneration: 5, clearCache: true } });
      for (const fn of noticeListeners) fn({ kind: 'authz_changed', authzGeneration: 5, clearCache: true });
      await waitFor(() =>
        expect(
          broadcasts.filter((m) => m.type === 'clear_box' && m.storageScope === expectedScope),
        ).toHaveLength(2),
      );
      expect(cachedGetter?.()).toEqual({ accountId: 'acc_mara', authzGeneration: 5 });
      expect(whombatIdentities.get(helpdesk.peerId).icon).toBe('headset');

      // 3. Background box is revoked → wipes box cache and clears cached scope completely.
      for (const fn of stateListeners) fn({ status: 'closed', reason: 'revoked' });
      await waitFor(() =>
        expect(
          broadcasts.filter((m) => m.type === 'clear_box' && m.storageScope === expectedScope),
        ).toHaveLength(3),
      );
      expect(cachedGetter?.()).toBeUndefined();
      expect(whombatIdentities.get(helpdesk.peerId)).toEqual({ icon: 'letter', accent: null });
      expect(whombatIdentities.get(home.peerId).icon).toBe('star');
    } finally {
      rx.close();
    }
  });

  it('opens the sender on a cold click and switches on another click without a page reload', async () => {
    const endpoint = 'https://push.example.com/test';
    localStorage.setItem('whombat:push', JSON.stringify({ address: endpoint }));
    const path = (device: string) =>
      `/?push=message&ref=${'r'.repeat(22)}&from=${pushFromCode(endpoint, device)}`;
    window.history.replaceState(null, '', path('helpdesk'));
    renderUnified('test-click-switch');
    expect((await screen.findByTestId('mounted-appliance')).getAttribute('data-device')).toBe('helpdesk');
    act(() => {
      window.history.pushState(null, '', path('home'));
      window.dispatchEvent(new Event('whombat:navigate'));
    });
    await waitFor(() =>
      expect(screen.getByTestId('mounted-appliance').getAttribute('data-device')).toBe('home'),
    );
  });

  it('does not redirect a pending tap to the remaining box while the directory changes', async () => {
    const endpoint = 'https://push.example.com/test';
    localStorage.setItem('whombat:push', JSON.stringify({ address: endpoint }));
    const from = pushFromCode(endpoint, 'helpdesk');
    const search = `?push=message&ref=${'r'.repeat(22)}&from=${from}`;
    window.history.replaceState(null, '', `/${search}`);
    const sync = renderUnified('test-click-directory');
    expect((await screen.findByTestId('mounted-appliance')).getAttribute('data-device')).toBe('helpdesk');
    const home = makeAppliance('home', 'Home');
    sync([home]);
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(window.location.search).toBe(search);
    sync([home, makeAppliance('helpdesk', 'Helpdesk')]);
    expect((await screen.findByTestId('mounted-appliance')).getAttribute('data-device')).toBe('helpdesk');
  });

  it('never sends an unmatched tap to the last box and opens it when its registration arrives', async () => {
    const endpoint = 'https://push.example.com/test';
    localStorage.setItem('whombat:push', JSON.stringify({ address: endpoint }));
    const registry = createRegistry('test-click-late');
    registry.setLastUsed('home');
    const from = pushFromCode(endpoint, 'wb-2');
    window.history.replaceState(null, '', `/?push=message&ref=${'r'.repeat(22)}&from=${from}`);
    renderUnified('test-click-late', registry);
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.queryByTestId('mounted-appliance')).toBeNull();
    act(() => {
      localStorage.setItem('whombat:push-devices', JSON.stringify({ helpdesk: 'wb-2' }));
      window.dispatchEvent(new Event('whombat:push-changed'));
    });
    expect((await screen.findByTestId('mounted-appliance')).getAttribute('data-device')).toBe('helpdesk');
  });

  it('leaves conflicting Private destinations for the All router to reject, including on reload', async () => {
    window.history.replaceState(null, '', '/all?private=helpdesk&box=home&new=1');
    renderUnified('test-private-conflict');
    await waitFor(() => expect(document.querySelector('[data-all-whombats]')).toBeTruthy());
    expect(screen.queryByTestId('mounted-appliance')).toBeNull();
    expect(window.location.search).toContain('private=helpdesk');
  });

  it('opens the box named by ?box=<peerId> on any deep path and switches on whombat:navigate', async () => {
    window.history.replaceState(null, '', '/hq/automation-runs/12?box=12D3KooWhelpdesk');
    const registry = createRegistry('test-deep-box-param');
    registry.setLastUsed('home');
    renderUnified('test-deep-box-param', registry);

    await waitFor(() =>
      expect(screen.getByTestId('mounted-appliance').getAttribute('data-device')).toBe('helpdesk'),
    );
    expect(window.location.pathname).toBe('/hq/automation-runs/12');

    // Navigating to a deep link naming another box by PeerId switches to that box cleanly.
    act(() => {
      window.history.pushState(null, '', '/things/th_1?box=12D3KooWhome');
      window.dispatchEvent(new Event('whombat:navigate'));
    });
    await waitFor(() =>
      expect(screen.getByTestId('mounted-appliance').getAttribute('data-device')).toBe('home'),
    );
  });
});
