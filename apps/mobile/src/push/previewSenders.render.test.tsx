import {
  type ControlSession,
  type KnownAppliance,
  knownSummaries,
  pushFromCode,
} from '@whombat/client/managed';
import { SEED_NOW } from '@whombat/fixtures';
import { createFixtureFetch } from '@whombat/fixtures/fetch';
import type { ComponentProps } from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { WhombatLive } from '../../modules/whombat-live';
import { BurrowProvider } from '../data/BurrowProvider';
import { FIXTURE_BURROW } from '../data/config';
import { COMMUNITY_ORG, COMMUNITY_REGISTRY } from '../managed/community';
import { ManagedContext, type ManagedContextValue } from '../managed/context';
import { preloadedStorage } from '../managed/stores';
import { phoneRegistry, usePhoneNotifications } from '../managed/usePhoneNotifications';
import { ApprovalScreen } from '../screens/ApprovalScreen';
import { deferred } from '../test/deferred';
import { renderOnPhone } from '../test/render';
import { WhombatButton } from '../ui/whombatButton';
import { pushAddress, resetPushSenders } from './elsewhereStore';
import { PreviewSendersContext } from './previewSenders';
import { senderScope } from './visit';

const native = vi.hoisted(() => ({
  wipe: new Set<() => void>(),
  reset() {
    for (const wipe of [...native.wipe]) wipe();
  },
  load: vi.fn(),
  remove: vi.fn(async () => {}),
  onWipe(cb: () => void) {
    native.wipe.add(cb);
    return () => native.wipe.delete(cb);
  },
}));
vi.mock('../../modules/whombat-live', () => ({ WhombatLive: { setPushNames: vi.fn() } }));
vi.mock('../data/secureBoxNative', () => ({ deviceBox: () => native }));
vi.mock('../data/leaveUnsent', () => ({ leaveChecked: (go: () => void) => go() }));
vi.mock('../managed/nativePush', () => ({ expoNativePush: { token: vi.fn() } }));
vi.mock('../managed/usePush', () => ({
  expoNativePush: { permission: async () => 'granted' },
  pushStore: {},
}));
vi.mock('../managed/leaving', () => ({ BOX_SCOPE_NAMES: [], storageScopeOf: vi.fn() }));
vi.mock('../all/host', () => ({
  useAllOn: () => false,
  useAllWhombats: () => null,
  useAllSnapshots: () => [],
}));
vi.mock('../navigation/hooks', () => ({ navigateTo: vi.fn() }));
vi.mock('../ui/haptics', () => ({ haptic: vi.fn() }));
vi.mock('../ui/sheet', () => ({
  Sheet: ({ visible, children }: { visible: boolean; children: unknown }) => (visible ? children : null),
  useAfterSheet: () => ({ later: (fn: () => void) => fn(), onDismissed: () => {} }),
}));
vi.mock('../ui/whombatIdentity', () => {
  const saved = { icon: 'music', accent: 'teal' };
  return {
    whombatIdentities: {
      get: (peer: string) => (peer === 'peer-joined' ? saved : undefined),
      set: vi.fn(),
      subscribe: () => () => {},
    },
  };
});

const session: ControlSession = {
  account: { accountId: 'owner', email: 'owner@example.com', name: null },
  orgs: [{ orgId: 'org', name: 'Org' }],
};
const work: KnownAppliance = {
  device: 'dev-work',
  peerId: 'peer-work',
  orgId: 'org',
  name: 'Office',
  enrolled: true,
  pinSource: 'claim',
  kitPending: false,
};
const member: KnownAppliance = {
  ...work,
  device: 'peer-joined',
  peerId: 'peer-joined',
  orgId: COMMUNITY_ORG,
  name: 'School',
  accountId: 'person',
};
const token = 'token';
const office = pushFromCode(token, work.device);
const school = pushFromCode(token, 'dev-school');
const saved = { endpoint: 'phone', device: 'dev-school', code: school };
const send = vi.mocked(WhombatLive.setPushNames);

afterEach(() => {
  native.reset();
  pushAddress.set(null);
  vi.clearAllMocks();
});

function install() {
  const store = preloadedStorage({ read: () => null, write: vi.fn(), remove: vi.fn() });
  const account = phoneRegistry(session.account.accountId, store);
  const joined = phoneRegistry(COMMUNITY_REGISTRY, store);
  account.put(work);
  joined.put(member);
  native.load.mockImplementation(async (scope: string) =>
    scope === senderScope(member.peerId, 'person') ? saved : null,
  );
  pushAddress.set(token);
  const list = vi.fn(async () => knownSummaries([{ ...work, name: 'Studio' }]));
  const hosted = { known: account.get, list };
  const local = { known: joined.get, list: async () => knownSummaries(joined.list()), local: true };
  const senders = Promise.resolve([]);
  let notifications!: ReturnType<typeof usePhoneNotifications>;
  function App({
    cloud = session,
    inJoined = false,
    registered = false,
  }: {
    cloud?: ControlSession | null;
    inJoined?: boolean;
    registered?: boolean;
  }) {
    notifications = usePhoneNotifications({ cloud, store, endpoint: 'phone', joined, inJoined, senders });
    const { visit } = notifications;
    const active = visit?.target ?? (inJoined ? member : work);
    const community = active.orgId === COMMUNITY_ORG;
    const registry = community ? joined : account;
    const managed = {
      applianceId: active.device,
      appliancePeerId: active.peerId,
      applianceName: active.name,
      applianceFingerprint: 'ABCDE FGHIJ',
      devicePeerId: 'phone',
      orgId: active.orgId,
      push: { state: registered ? { status: 'registered', handle: 'box' } : { status: 'off' } },
      community,
      knownWhombats: registry.list,
      nameSeen: (name: string) => {
        const known = registry.get(active.device);
        if (community && known && name !== known.name) registry.put({ ...known, name });
      },
      whombats: community ? local : hosted,
      visit,
    } as unknown as ManagedContextValue;
    return (
      <PreviewSendersContext.Provider value={notifications.previews}>
        <ManagedContext.Provider key={active.peerId} value={managed}>
          <BurrowProvider
            slug={FIXTURE_BURROW}
            mode="fixtures"
            clock={() => SEED_NOW}
            renderState={() => null}
          >
            <WhombatButton />
            {visit && (
              <ApprovalScreen
                route={{ key: 'approval', name: 'Approval', params: { number: 12, back: 'Inbox' } }}
                navigation={{} as ComponentProps<typeof ApprovalScreen>['navigation']}
              />
            )}
          </BurrowProvider>
        </ManagedContext.Provider>
      </PreviewSendersContext.Provider>
    );
  }
  return { App, account, joined, list, store, notifications: () => notifications };
}

it('keeps both senders when the signed-in sheet opens and a tap visits a joined approval', async () => {
  const { App, list, notifications, account, joined } = install();
  const phone = await renderOnPhone(<App />, { inner: createFixtureFetch() });
  try {
    await phone.settle();
    expect(list).not.toHaveBeenCalled();
    expect(send.mock.lastCall?.[0]).toEqual({ [office]: 'Office', [school]: 'School' });
    await phone
      .buttons()
      .find((button) => button.label.includes('Office'))
      ?.press();
    expect(list).toHaveBeenCalledOnce();
    expect(send.mock.lastCall?.[0]).toEqual({ [office]: 'Studio', [school]: 'School' });
    await act(async () => notifications().routeTap({ kind: 'approval', ref: 'a'.repeat(22), from: school }));
    await phone.settle();
    expect(notifications().visit?.target).toEqual(member);
    const label = (name: string) =>
      phone.all('View').find((v) => v.props.accessible && v.props.accessibilityLabel === name);
    expect(label('Lumio')?.findByProps({ testID: 'whombat-mark-music-teal' })).toBeTruthy();
    expect(send.mock.lastCall?.[0]).toEqual({ [office]: 'Studio', [school]: 'Lumio' });
    expect(send.mock.lastCall?.[1]?.[school]?.icon).toBe('music');
    await phone
      .buttons()
      .find((button) => button.label.includes('Lumio'))
      ?.press();
    expect(phone.texts()).not.toContain('Studio');
    expect(send.mock.lastCall?.[0]).toEqual({ [office]: 'Studio', [school]: 'Lumio' });
    await act(async () => notifications().routeTap({ kind: 'approval', ref: 'b'.repeat(22), from: office }));
    await phone.settle();
    expect(label('Studio')).toBeTruthy();
    await act(async () => account.put({ ...work, name: 'Lumio' }));
    expect(label('Lumio (ABCDE FGHIJ)')).toBeTruthy();
    await act(async () => joined.remove(member.device));
    expect(label('Lumio (ABCDE FGHIJ)')).toBeUndefined();
    expect(label('Lumio')).toBeUndefined();
    expect(send).toHaveBeenLastCalledWith({}, {});
    expect(list).toHaveBeenCalledOnce();
  } finally {
    await phone.unmount();
  }
});

it('uses only the current account and its allowed organisations even while a joined box stays open', async () => {
  const { App, account, store, list } = install();
  const next = { ...session, account: { ...session.account, accountId: 'other' } };
  phoneRegistry(next.account.accountId, store).put({ ...work, name: 'Other office' });
  account.put({ ...work, orgId: 'removed', peerId: 'peer-other', device: 'dev-other', name: 'Left org' });
  const phone = await renderOnPhone(<App inJoined />, { inner: createFixtureFetch() });
  try {
    await phone.settle();
    expect(send.mock.lastCall?.[0]).toEqual({ [office]: 'Office', [school]: 'Lumio' });
    await phone.rerender(<App inJoined cloud={{ ...session, orgs: [] }} />);
    expect(send).toHaveBeenLastCalledWith({}, {});
    await act(async () => {
      native.reset();
    });
    await phone.rerender(<App inJoined cloud={next} />);
    expect(send.mock.lastCall?.[0]).toEqual({ [office]: 'Other office', [school]: 'Lumio' });
    await phone.rerender(<App inJoined cloud={null} />);
    expect(send).toHaveBeenLastCalledWith({}, {});
    expect(list).not.toHaveBeenCalled();
  } finally {
    await phone.unmount();
  }
});

it('refreshes the saved sender id after a joined registration without opening the sheet', async () => {
  const { App, list } = install();
  native.load.mockResolvedValue(null);
  const phone = await renderOnPhone(<App inJoined />, { inner: createFixtureFetch() });
  try {
    await phone.settle();
    expect(send.mock.lastCall?.[0]?.[school]).toBeUndefined();
    native.load.mockResolvedValue(saved);
    await phone.rerender(<App inJoined registered />);
    expect(send.mock.lastCall?.[0]).toEqual({ [office]: 'Office', [school]: 'Lumio' });
    expect(list).not.toHaveBeenCalled();
  } finally {
    await phone.unmount();
  }
});

it('rebuilds the sender list on a wipe and ignores earlier reads with the same account and registries', async () => {
  const { App, notifications, account } = install();
  const late = deferred<typeof saved>();
  native.load.mockReturnValueOnce(late.promise);
  const phone = await renderOnPhone(<App />, { inner: createFixtureFetch() });
  try {
    const before = notifications().previews;
    expect(native.load).toHaveBeenCalled();
    const other = { ...saved, device: 'dev-new-school' };
    native.load.mockResolvedValue(other);
    await act(async () => native.reset());
    expect(before.records()).toEqual([]);
    expect(notifications().previews.records()).toEqual([work, member]);
    const newSchool = pushFromCode(token, other.device);
    expect(send.mock.lastCall?.[0]).toEqual({ [office]: 'Office', [newSchool]: 'School' });
    send.mockClear();
    await act(async () => late.resolve(saved));
    expect(send).not.toHaveBeenCalled();
    await act(async () => account.put({ ...work, name: 'Lab' }));
    expect(send.mock.lastCall?.[0]).toEqual({ [office]: 'Lab', [newSchool]: 'School' });
  } finally {
    await phone.unmount();
  }
});

it('names re-enrolled joined boxes after a wipe without a cloud account', async () => {
  const { App, notifications, joined } = install();
  const phone = await renderOnPhone(<App cloud={null} inJoined />, { inner: createFixtureFetch() });
  try {
    await phone.settle();
    await act(async () => {
      joined.clear();
      native.reset();
    });
    expect(notifications().previews.records()).toEqual([]);
    await act(async () => {
      joined.put({ ...member, name: 'Lumio' });
      joined.put({ ...work, orgId: COMMUNITY_ORG });
    });
    expect(notifications().previews.records()).toHaveLength(2);
    expect(send.mock.lastCall?.[0]).toEqual({ [office]: 'Office', [school]: 'Lumio' });
  } finally {
    await phone.unmount();
  }
});

it('waits for Android to finish clearing before rewriting the surviving senders', async () => {
  const { App, account } = install();
  const phone = await renderOnPhone(<App />, { inner: createFixtureFetch() });
  const ending = deferred();
  try {
    await phone.settle();
    send.mockClear();
    await act(async () => {
      void resetPushSenders(ending.promise, false);
      native.reset();
    });
    await act(async () => account.put({ ...work, name: 'Lab' }));
    expect(send).not.toHaveBeenCalled();
    await act(async () => ending.resolve());
    expect(send.mock.lastCall?.[0]).toEqual({ [office]: 'Lab', [school]: 'School' });
  } finally {
    ending.resolve();
    await phone.unmount();
  }
});

it('keeps joined pins private on sign-out until someone opens a joined box again', async () => {
  const { App, joined, notifications } = install();
  joined.put({ ...work, orgId: COMMUNITY_ORG });
  const phone = await renderOnPhone(<App cloud={null} inJoined />, { inner: createFixtureFetch() });
  try {
    await phone.settle();
    expect(notifications().previews.records()).toHaveLength(2);
    await act(async () => {
      notifications().previews.close();
    });
    await phone.rerender(<App cloud={null} />);
    await act(async () => native.reset());
    await act(async () => pushAddress.set('late-token'));
    expect(joined.list()).toHaveLength(2);
    expect(notifications().previews.records()).toEqual([]);
    expect(send).toHaveBeenLastCalledWith({}, {});
    await phone.rerender(<App cloud={null} inJoined />);
    expect(notifications().previews.records()).toHaveLength(2);
    expect(send.mock.lastCall?.[0]?.[pushFromCode('late-token', work.device)]).toBe('Office');
  } finally {
    await phone.unmount();
  }
});

it.each(['forget', 'sign out'] as const)('discards the pending sender read on %s', async (action) => {
  const { App, joined, notifications } = install();
  const late = deferred<typeof saved>();
  native.load.mockReturnValue(late.promise);
  const phone = await renderOnPhone(<App />, { inner: createFixtureFetch() });
  try {
    expect(native.load).toHaveBeenCalled();
    await act(async () => {
      if (action === 'forget') joined.remove(member.device);
      else notifications().previews.close();
    });
    expect(send).toHaveBeenLastCalledWith({}, {});
    if (action === 'sign out') {
      await act(async () => native.reset());
      expect(notifications().previews.records()).toEqual([]);
    }
    send.mockClear();
    await act(async () => late.resolve(saved));
    expect(send).not.toHaveBeenCalled();
  } finally {
    await phone.unmount();
  }
});
