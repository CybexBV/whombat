import {
  type ControlSession,
  createRegistry,
  type KnownAppliance,
  pushFromCode,
} from '@whombat/client/managed';
import { type ApplianceSession, createScopeGuard } from '@whombat/client/session';
import { type ReactNode, useEffect } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { pushTapUrl } from '../navigation/pushTapUrl';
import { deferred } from '../test/deferred';
import { ApplianceRoot, type ApplianceRootProps } from './ApplianceRoot';
import { COMMUNITY_ORG, COMMUNITY_REGISTRY } from './community';
import { watchSignOut } from './leaving';
import { ManagedApp, startManagedApp } from './ManagedApp';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const phone = vi.hoisted(() => ({
  storage: new Map<string, string>(),
  wipe: new Set<() => void>(),
  mounted: vi.fn(),
  left: vi.fn(),
  closed: vi.fn(),
  wiped: vi.fn(async () => {}),
  cleanup: vi.fn(async (_device: string, _op: string) => {}),
  detach: vi.fn(),
  unregister: vi.fn(async () => {}),
  signOut: vi.fn(async () => {}),
  removePush: vi.fn(async () => {}),
  permission: vi.fn(async () => 'granted'),
  url: (_url: string) => {},
}));

vi.mock('react-native', async (original) => ({
  ...(await original<object>()),
  BackHandler: { addEventListener: () => ({ remove() {} }) },
  Linking: { addEventListener: () => ({ remove() {} }), getInitialURL: async () => null },
}));
vi.mock('../../modules/whombat-live', () => ({
  WhombatLive: {
    onPushTap: (listener: (url: string) => void) => {
      phone.url = listener;
      return () => {};
    },
    clearStatusWidget: async () => {},
  },
}));
vi.mock('../data/secureBoxNative', () => ({
  deviceBox: () => ({
    load: async () => null,
    onWipe: (listener: () => void) => {
      phone.wipe.add(listener);
      return () => phone.wipe.delete(listener);
    },
  }),
}));
vi.mock('./env', () => ({
  createMobileEnvironment: () => ({
    control: {
      session: async () => owner,
      verifySignIn: async () => owner,
      appliances: async () => [{ device: 'work', name: 'Work', contentPeerId: 'work', state: 'online' }],
    },
    detachControl: phone.detach,
  }),
  loadEndpointKey: async () => ({ peerId: 'phone' }),
}));
vi.mock('./expoStores', () => ({ documentTextFile: vi.fn() }));
vi.mock('./stores', () => ({
  preloadedStorage: () => store,
}));
vi.mock('./secureStore', () => ({
  secureStore: { get: async () => null, set: async () => {}, remove: async () => {} },
}));
vi.mock('./nativePush', () => ({
  expoNativePush: { permission: phone.permission, token: async () => 'token' },
}));
vi.mock('./usePush', async () => ({
  ...(await import('./nativePush')),
  pushStore: { get: async () => ({ address: 'token', handle: 'handle' }), remove: phone.removePush },
}));
vi.mock('../push/previewMarks', () => ({ syncPreviewMarks: vi.fn() }));
vi.mock('../push/phoneNotifications', () => ({ phoneNotifications: { showWhileOpen() {} } }));
vi.mock('../push/taps', () => ({
  onNotificationTap: () => () => {},
  initialNotificationUrl: async () => null,
}));
vi.mock('../navigation/useNavigationPersistence', () => ({}));
vi.mock('../navigation/homeForward', () => ({ forwardHomeLink: () => false }));
vi.mock('../theme/theme', () => ({ useTheme: () => null }));
vi.mock('../i18n', () => ({ useI18n: () => ({ rawLocale: 'en' }) }));
vi.mock('./watchAppUpdates', () => ({ watchAppUpdates: vi.fn() }));
vi.mock('./phoneParts', () => ({ wipeForAnotherAccount: vi.fn() }));
vi.mock('./passkeyEnv', () => ({ PASSKEYS: null, PERSONAL_LIST: { clear: vi.fn() } }));
vi.mock('./YourPasskeySignIn', () => ({ useYourPasskeySignIn: () => ({ screen: null }) }));
vi.mock('../all/host', () => ({ AllWhombatsHost: ({ children }: { children: ReactNode }) => children }));
vi.mock('./CommunityApp', async (original) => ({
  ...(await original<object>()),
  JoinStartScreen: () => 'signed out',
}));
vi.mock('./ApplianceRoot', () => ({
  ApplianceRoot({ appliance: { device }, community, addSignOutTask }: ApplianceRootProps) {
    useEffect(() => {
      phone.mounted(device);
      const session = {
        state: () => ({ status: 'open' }),
        invoke: async (op: string) => {
          await phone.cleanup(device, op);
          return { status: 200, body: { ok: true }, requestId: 'request' };
        },
        close: () => phone.closed(device),
      } as unknown as ApplianceSession;
      const guard = createScopeGuard([
        {
          clear(reason) {
            phone.left(device, reason);
            if (reason !== 'signed_out') return;
            for (const wipe of phone.wipe) wipe();
            return phone.wiped();
          },
        },
      ]);
      return watchSignOut(addSignOutTask, session, community ? 'box' : 'control', guard);
    }, [device, community, addSignOutTask]);
    return device;
  },
}));

// Keep the real account and joined roots, their registries and the tap router. Skip unrelated screens.
vi.mock('expo-sharing', () => ({}));
vi.mock('expo-notifications', () => ({}));
vi.mock('../ui/StartHold', () => ({ StartHold: () => null }));
vi.mock('../ui/headers', () => ({ Screen: () => null }));
vi.mock('../ui/primitives', () => ({ Loading: () => null }));
vi.mock('../demo/LookAround', () => ({}));
vi.mock('../settings/UpdateCard', () => ({}));
vi.mock('./AppUpdatePrompt', () => ({}));
vi.mock('./BringBack', () => ({}));
vi.mock('./ClaimFlow', () => ({}));
vi.mock('./ConnectAi', () => ({}));
vi.mock('./HomeAppLink', () => ({}));
vi.mock('./InviteJoin', () => ({}));
vi.mock('./LocalClaim', () => ({}));
vi.mock('./ManageWhombats', () => ({}));
vi.mock('./migration/MobileMigrationRoute', () => ({}));
vi.mock('./PhoneSignInScreens', () => ({}));
vi.mock('./QrScanner', () => ({}));
vi.mock('./RecoverFlow', () => ({}));
vi.mock('./ScreenSignInScreens', () => ({}));
vi.mock('./screens', () => ({ VerifyScreen: () => null }));
vi.mock('./ui', () => ({}));
vi.mock('./useAppUpdate', () => ({}));
vi.mock('./YourPasskey', () => ({}));

const owner: ControlSession = {
  account: { accountId: 'owner', email: 'owner@example.com', name: null },
  orgs: [{ orgId: 'org', name: 'Work' }],
};
const store = {
  getItem: (key: string) => phone.storage.get(key) ?? null,
  setItem: (key: string, value: string) => phone.storage.set(key, value),
  removeItem: (key: string) => phone.storage.delete(key),
};
const work: KnownAppliance = {
  device: 'work',
  peerId: 'work',
  name: 'Work',
  orgId: 'org',
  enrolled: true,
  kitPending: false,
  pinSource: 'claim',
};
const studio = { ...work, name: 'Studio', device: 'studio', peerId: 'studio' };
const school = {
  ...work,
  name: 'School',
  device: 'school',
  peerId: 'school',
  orgId: COMMUNITY_ORG,
  accountId: 'member',
};
const club = { ...school, name: 'Club', device: 'club', peerId: 'club' };
const tap = (device: string, ref: string) =>
  phone.url(pushTapUrl({ kind: 'message', ref: ref.repeat(22), from: pushFromCode('token', device) }));

let view: ReactTestRenderer;
const open = () => view.root.findByType(ApplianceRoot).props as ApplianceRootProps;

afterEach(async () => {
  await act(async () => view?.unmount());
  phone.storage.clear();
  vi.clearAllMocks();
});

it.each([
  { previous: work, sender: studio, cloud: true },
  { previous: work, sender: school, cloud: true },
  { previous: club, sender: studio, cloud: true },
  { previous: club, sender: school, cloud: false },
])(
  'signs out during a visit to $sender.name without reopening $previous.name',
  async ({ previous, sender, cloud }) => {
    const account = createRegistry('owner', store);
    const joined = createRegistry(COMMUNITY_REGISTRY, store);
    account.put(work);
    account.put(studio);
    account.setLastUsed(work.device);
    joined.put(school);
    joined.put(club);
    if (previous === club) joined.setLastUsed(club.device);
    const cleanup = deferred();
    const wiped = deferred();
    phone.cleanup.mockReturnValueOnce(cleanup.promise);
    phone.wiped.mockReturnValueOnce(wiped.promise);
    phone.detach.mockResolvedValue(
      cloud ? { pushUnregister: phone.unregister, signOut: phone.signOut } : null,
    );
    startManagedApp().check = Promise.resolve(cloud ? owner : null);
    await act(async () => {
      view = create(<ManagedApp />);
    });
    expect(open().appliance).toMatchObject(previous);
    await act(async () => tap(sender.device, 'a'));
    expect(open().appliance).toMatchObject(sender);
    await act(async () => open().visit?.back());
    expect(open().appliance).toMatchObject(previous);
    expect(phone.left).toHaveBeenLastCalledWith(sender.device, 'scope_changed');
    expect(phone.wiped).not.toHaveBeenCalled();
    await act(async () => tap(sender.device, 'b'));
    expect(open().appliance).toMatchObject(sender);
    expect(account.lastUsed()).toBe(work.device);
    phone.mounted.mockClear();
    phone.closed.mockClear();
    // One tap is already waiting on native storage. Another arrives after the wipe started.
    const permission = deferred<string>();
    phone.permission.mockReturnValueOnce(permission.promise);
    await act(async () => tap(school.device, 'c'));
    await act(async () => open().onSignOut());
    expect(phone.cleanup).toHaveBeenCalledWith(
      sender.device,
      sender === school ? 'push.token.clear' : 'push.handles.clear',
    );
    expect(phone.mounted).not.toHaveBeenCalled();
    expect(phone.left).toHaveBeenLastCalledWith(sender.device, 'signed_out');
    expect(phone.wiped).toHaveBeenCalledOnce();
    expect(phone.closed).not.toHaveBeenCalled();
    expect(phone.signOut).not.toHaveBeenCalled();
    await act(async () => tap(club.device, 'd'));
    expect(phone.mounted).not.toHaveBeenCalled();
    await act(async () => cleanup.resolve());
    expect(phone.closed).toHaveBeenCalledWith(sender.device);
    expect(phone.signOut).not.toHaveBeenCalled();
    await act(async () => wiped.resolve());
    await act(async () => permission.resolve('granted'));
    expect(view.toJSON()).toBe('signed out');
    expect(phone.mounted).not.toHaveBeenCalled();
    if (cloud) expect(phone.unregister).toHaveBeenCalledWith('handle');
    else expect(phone.unregister).not.toHaveBeenCalled();
    expect(phone.removePush).toHaveBeenCalledOnce();
    expect(phone.signOut).toHaveBeenCalledTimes(cloud ? 1 : 0);
    expect(joined.lastUsed()).toBeNull();
    await act(async () => phone.url(`whombat://auth/verify#token=again-${previous.device}-${sender.device}`));
    expect(open().appliance).toMatchObject(work);
    expect(open().visit).toBeNull();
    await act(async () => tap(sender.device, 'e'));
    expect(open().appliance).toMatchObject(sender);
  },
);

it('opens a link to a joined Whombat in that Whombat, with its message, whatever shows', async () => {
  const account = createRegistry('owner', store);
  const joined = createRegistry(COMMUNITY_REGISTRY, store);
  account.put(work);
  account.setLastUsed(work.device);
  joined.put(school);
  joined.put(club);
  startManagedApp().check = Promise.resolve(owner);
  await act(async () => {
    view = create(<ManagedApp />);
  });
  expect(open().appliance).toMatchObject(work);
  const link = (device: string) =>
    phone.url(`https://app.whombat.com/appliances/${device}/chat?burrow=home#msg_1`);
  for (const target of [school, club]) {
    await act(async () => link(target.device));
    expect(open().appliance).toMatchObject(target);
    expect(open().links.take()).toBe('/chat?burrow=home#msg_1');
  }
  // One of the account's takes over from a joined one.
  await act(async () => link(work.device));
  expect(open().appliance).toMatchObject(work);
  expect(open().links.take()).toBe('/chat?burrow=home#msg_1');
});
