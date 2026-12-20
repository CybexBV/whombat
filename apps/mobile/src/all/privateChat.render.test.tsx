import { createRequire } from 'node:module';
import { defaultCrypto } from '@libp2p/noise/crypto';
import {
  BaseNavigationContainer,
  createNavigatorFactory,
  type NavigationProp,
  StackActions,
  StackRouter,
  TabRouter,
  useNavigation,
  useNavigationBuilder,
} from '@react-navigation/native';
import type { ApplianceRegistry, KnownAppliance } from '@whombat/client/managed';
import { listedWhombat, unifiedWords } from '@whombat/client/unified';
import { type ComponentProps, type ReactNode, useState } from 'react';
import { Alert, View } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { watchUnsent } from '../data/leaveUnsent';
import { OutboxProvider, useDraft } from '../data/OutboxProvider';
import { RoleContext } from '../data/role';
import { type BoxCrypto, createSecureBox, memoryBoxDeps } from '../data/secureBox';
import { ManagedContext, type ManagedContextValue, useManaged } from '../managed/context';
import { navigationRef } from '../navigation/appNavigation';
import { EmptyPage } from '../navigation/EmptyPage';
import { BesideContext, PaneRoleContext, RestingPageContext } from '../navigation/panes';
import type { TabParamList } from '../navigation/routes';
import { splitRouter } from '../navigation/splitRouter';
import { tabPressedAgain } from '../navigation/tabAgain';
import { ChatRoomScreen, NewChatScreen } from '../screens/ChatRoomScreen';
import type { ChatView } from '../screens/ChatView';
import { renderOnPhone } from '../test/render';
import { Text } from '../theme/Text';
import { TextInput } from '../theme/TextInput';
import { type AllData, DataContext } from './dataContext';
import { AllWhombatsHost, runHop, useAllWhombats } from './host';
import type { HopTarget } from './model';
import { usePrivateChat } from './privateChat';

// Keep the real stack, nested Chat tab, selection, draft store and composer controls. Native views are stand-ins.
vi.mock('@react-navigation/native', () =>
  createRequire(import.meta.resolve('@react-navigation/native'))('@react-navigation/core'),
);
vi.mock('../navigation/hooks', async () => ({ ...(await import('../navigation/appNavigation')) }));
vi.mock('@react-native-community/netinfo', () => ({ default: { addEventListener: () => () => {} } }));
vi.mock('../managed/config', () => ({ UI_ORIGINS: [] }));
vi.mock('../managed/secureStore', () => ({
  secureStore: { get: async () => '1', set: async () => {}, remove: async () => {} },
}));
vi.mock('../data/secureBoxNative', () => ({ deviceBox: () => box }));
vi.mock('@whombat/client/session', async (original) => ({
  ...(await original<object>()),
  createSessionPool: () => ({
    sync: vi.fn(),
    focus: vi.fn(),
    close: vi.fn(),
    subscribe: () => () => {},
    snapshots: () => boxes,
    snapshotOf: (device: string) => boxes.find((b) => b.device === device),
    handle: (device: string) => ({ session: session(device) }),
  }),
}));
vi.mock('@whombat/client/react', async (original) => ({
  ...(await original<object>()),
  // Both owners have the same room id. The session itself has to keep the destinations and drafts apart.
  useChatRooms: (slug: string | null) => ({ chat: slug ? { id: 'cnv_private' } : null, known: true }),
  useChannels: () => ({ data: { channels: [] } }),
  useChannelPeople: () => ({}),
  useChannelNotifyChoice: () => false,
}));
vi.mock('../data/BurrowProvider', () => ({
  useBurrowBase: () => ({
    slug: 'hq',
    people: { agent: { name: `${useManaged()?.applianceId} assistant` } },
  }),
}));
vi.mock('../data/useMarkRoomRead', () => ({ useMarkRoomRead: vi.fn() }));
vi.mock('../data/useWebUrl', () => ({ useWebUrl: () => () => null }));
vi.mock('../navigation/ViewingReport', () => ({ useShowsConversation: vi.fn() }));
vi.mock('../screens/ChatView', () => ({ ChatView: Composer }));
vi.mock('../screens/ChatInbox', () => ({}));
vi.mock('../screens/ChannelSheets', () => ({
  ChannelMenuSheet: () => null,
  NewChannelSheet: () => null,
  ChannelSettingsSheet: () => null,
}));
vi.mock('../avatars/Avatars', () => ({ WhombatAvatar: () => null }));
vi.mock('../avatars/DustyFigure', () => ({}));
vi.mock('../ui/headers', () => ({
  LARGE_TITLE_LEFT: 16,
  ROOM_HEADER_HEIGHT: 58,
  Screen: View,
  ChatHeader: () => null,
  LinedHeader: View,
  BackButton: () => null,
  ListToggleButton: () => null,
  useScreenReach: () => 0,
}));
vi.mock('../ui/whombatButton', () => ({
  useWhombatName: () => useManaged()?.applianceName,
  Mark: () => null,
}));
vi.mock('../ui/WhombatMark', () => ({ WhombatMark: () => null }));
vi.mock('../ui/job', () => ({}));
vi.mock('../ui/sheet', () => ({
  Sheet: ({ visible, children }: { visible: boolean; children: ReactNode }) => (visible ? children : null),
}));
vi.mock('../ui/clipboard', () => ({}));
vi.mock('../ui/roomList', () => ({}));
vi.mock('../ui/topRow', () => ({}));
vi.mock('../ui/slideOver', () => ({ SlideOver: ({ under }: { under: ReactNode }) => under }));
vi.mock('../ui/primitives', () => ({ ErrorState: ({ text }: { text: string }) => <Text>{text}</Text> }));
vi.mock('react-native', async (original) => ({
  ...(await original<object>()),
  BackHandler: { addEventListener: () => ({ remove: () => {} }) },
}));

const records = ['Guest', 'Studio', 'Lab'].map((device) => ({
  device,
  name: device,
  peerId: `peer-${device}`,
  orgId: 'org',
  enrolled: true,
})) as KnownAppliance[];
const known = (device: string) => records.find((r) => r.device === device);
const registry = { list: () => records, get: known } as ApplianceRegistry;
const boxes = records.map(({ device }) => ({
  ...listedWhombat({ device, name: device, status: 'open', assistantName: `${device} assistant` }),
  burrowSlug: 'hq',
  viewerRole: device === 'Guest' ? 'member' : 'owner',
}));
const open = vi.fn();
let box: ReturnType<typeof createSecureBox>;
let wide: boolean;
let offline: string | null;
let generation: number;
let endpoint: string;
let viewer: string;
let visitor: boolean;
let phone: Awaited<ReturnType<typeof renderOnPhone>>;
let chat: ReturnType<typeof usePrivateChat>;
let tab: NavigationProp<TabParamList, 'ChatRoom'>;
let mode: NonNullable<ReturnType<typeof useAllWhombats>>;
const field = () => phone.all('TextInput')[0]?.props;
const select = async (device: string | null) => act(async () => chat.select(device));
const start = async () => act(async () => chat.newChat());
const who = (device: string) => unifiedWords('en').switcher.agentOn(`${device} assistant`, device);
const session = (device: string) => ({
  state: () => ({
    status: offline === device ? 'offline' : 'open',
    info: {
      appliance: { id: known(device)?.peerId },
      account: { id: viewer },
      authzGeneration: generation,
      endpointId: endpoint,
    },
  }),
});
function managed(device: string) {
  const raw = session(device);
  return {
    session: raw,
    connection: raw.state(),
    applianceId: device,
    applianceName: device,
    appliancePeerId: known(device)?.peerId,
    whombats: { known },
    cacheScope: `org/peer-${device}/${viewer}/${generation}`,
    visit: visitor ? {} : null,
  } as unknown as ManagedContextValue;
}

function Composer({
  conversationId,
  composerTop,
  destination,
  threaded,
  renderEmpty,
  focusKey,
}: ComponentProps<typeof ChatView>) {
  const draft = useDraft(conversationId, null);
  const [typed, setTyped] = useState<string | null>(null);
  const change = (text: string) => {
    setTyped(text);
    draft.save(text);
  };
  return (
    <>
      {composerTop?.(() => typed ?? draft.kept)}
      {renderEmpty?.(change)}
      <TextInput
        value={typed ?? draft.kept}
        accessibilityLabel={destination}
        autoFocus={!!focusKey}
        onChangeText={change}
        onSubmitEditing={() => threaded?.onThreadStarted?.('msg_new')}
      />
    </>
  );
}

function List() {
  chat = usePrivateChat();
  tab = useNavigation<NavigationProp<TabParamList, 'ChatRoom'>>();
  return null;
}
const Chat = () => <ChatRoomScreen allList={<List />} />;
const Thread = () => null;
const Tab = createNavigatorFactory(function Tabs({ children }: { children: ReactNode }) {
  const { render, descriptors, state } = useNavigationBuilder(TabRouter, { children });
  return render(state.routes.map(({ key }) => descriptors[key]?.render()));
})();
const Tabs = () => (
  <Tab.Navigator>
    <Tab.Screen name="ChatRoom" component={Chat} />
  </Tab.Navigator>
);
const Stack = createNavigatorFactory(function Stack({ children }: { children: ReactNode }) {
  const { render, descriptors, state } = useNavigationBuilder(StackRouter, {
    children,
    UNSTABLE_router: (router) => splitRouter(router, () => wide),
  });
  const [waking, setWaking] = useState(false);
  const show = () => {
    if (state.index) navigationRef.dispatch(StackActions.popToTop());
    setWaking(true);
  };
  return render(
    <RestingPageContext.Provider value={wide ? { show, waking, woke: () => setWaking(false) } : null}>
      <BesideContext.Provider value={wide ? (state.routes[1] ?? null) : null}>
        <PaneRoleContext.Provider value={wide ? 'list' : 'only'}>
          {state.routes.map(({ key }) => descriptors[key]?.render())}
        </PaneRoleContext.Provider>
      </BesideContext.Provider>
      {wide && !state.index ? <EmptyPage tab="ChatRoom" /> : null}
    </RestingPageContext.Provider>,
  );
})();

function Navigator({ device }: { device: string }) {
  const all = useAllWhombats();
  if (!all) throw Error('missing host');
  mode = all;
  const here = managed(device);
  const owner = boxes.find((b) => b.device === device)?.viewerRole === 'owner';
  const data = {
    mounted: device,
    devices: boxes.map((b) => b.device),
    chats: new Map(
      boxes
        .filter((b) => b.viewerRole === 'owner')
        .map((b) => [
          b.device,
          {
            scope:
              b.device === device
                ? null
                : {
                    device: b.device,
                    managed: managed(b.device),
                    burrow: { base: { slug: 'hq' } },
                    role: { role: b.viewerRole },
                    hop: (target: HopTarget) => all.hop(b.device, target),
                  },
          },
        ]),
    ),
  } as unknown as AllData;
  const ready = () => {
    const target = all.takeHop(device, here.cacheScope);
    if (target && !here.visit && all.on) runHop(target);
  };
  return (
    <ManagedContext.Provider value={here}>
      <RoleContext.Provider
        value={
          owner
            ? { role: 'owner', admin: false, access: null }
            : { role: 'member', admin: true, access: 'ask' }
        }
      >
        <OutboxProvider scope={device} person={here.cacheScope} connected={!offline}>
          <DataContext.Provider value={data}>
            <BaseNavigationContainer ref={navigationRef} onReady={ready}>
              <Stack.Navigator>
                <Stack.Screen name="Tabs" component={Tabs} />
                <Stack.Screen name="Thread" component={Thread} />
                <Stack.Screen name="NewChat" component={NewChatScreen} />
              </Stack.Navigator>
            </BaseNavigationContainer>
          </DataContext.Provider>
        </OutboxProvider>
      </RoleContext.Provider>
    </ManagedContext.Provider>
  );
}

const draw = (device: string) =>
  phone.rerender(
    <AllWhombatsHost
      registry={registry}
      mounted={device}
      storeKey="test.private"
      open={open}
      connect={vi.fn()}
    >
      <Navigator key={device} device={device} />
    </AllWhombatsHost>,
  );
beforeEach(async () => {
  open.mockClear();
  wide = false;
  visitor = false;
  offline = null;
  generation = 1;
  endpoint = 'phone';
  viewer = 'viewer';
  for (const record of records) record.enrolled = true;
  for (const b of boxes) b.viewerRole = b.device === 'Guest' ? 'member' : 'owner';
  box = createSecureBox(memoryBoxDeps(defaultCrypto as unknown as BoxCrypto));
  phone = await renderOnPhone();
});
afterEach(async () => {
  await phone.unmount();
  vi.restoreAllMocks();
});

it('opens an owner from an invited admin, then replaces the pushed composer and returns to that Private list', async () => {
  await draw('Guest');
  await select('Guest');
  expect(chat.device).toBeNull();
  await select('Lab');
  expect(open).toHaveBeenCalledWith('Lab');
  expect(chat.device).toBeNull();
  await draw('Lab');
  expect(mode.on).toBe(true);
  expect(chat.device).toBe('Lab');
  await start();
  expect(navigationRef.getCurrentRoute()?.name).toBe('NewChat');
  expect(field()).toMatchObject({ accessibilityLabel: 'Lab', autoFocus: true });
  expect(phone.texts()).toContain(who('Lab'));
  expect(phone.buttons()).toHaveLength(0);
  await act(async () => field()?.onSubmitEditing());
  expect(navigationRef.getRootState()?.routes.map((r) => r.name)).toEqual(['Tabs', 'Thread']);
  await act(async () => navigationRef.goBack());
  expect(chat.device).toBe('Lab');
  await select(null);
  await start();
  expect(phone.buttons().some((button) => button.label.includes(who('Lab')))).toBe(true);
});

it('clears a shared room and its detail, wakes the split composer and keeps each owner’s own draft', async () => {
  wide = true;
  await draw('Studio');
  await act(async () => tab.setParams({ room: 'cnv_shared' }));
  expect(navigationRef.getCurrentRoute()?.params).toEqual({ room: 'cnv_shared' });
  await act(async () => navigationRef.navigate('Thread', { messageId: 'msg_old' }));
  await select('Studio');
  expect(navigationRef.getCurrentRoute()?.name).toBe('ChatRoom');
  expect(navigationRef.getCurrentRoute()?.params).toEqual({});
  expect(chat.device).toBe('Studio');
  expect(field()?.autoFocus).toBe(false);
  await start();
  expect(field()).toMatchObject({ accessibilityLabel: 'Studio', autoFocus: true });
  expect(phone.texts()).toContain(who('Studio'));
  expect(navigationRef.getRootState()?.routes).toHaveLength(1);
  await act(async () => field()?.onChangeText('studio draft'));
  await select('Lab');
  await draw('Lab');
  expect(field()).toMatchObject({ accessibilityLabel: 'Lab', value: '' });
  expect(phone.texts()).toContain(who('Lab'));
  await select('Studio');
  await draw('Studio');
  expect(field()?.value).toBe('studio draft');
  await act(async () => field()?.onSubmitEditing());
  expect(navigationRef.getCurrentRoute()?.name).toBe('Thread');
  await start();
  expect(navigationRef.getCurrentRoute()?.name).toBe('ChatRoom');
  expect(chat.device).toBe('Studio');
  await act(async () => navigationRef.navigate('Thread', { messageId: 'msg_private' }));
  await act(async () => tab.setParams({ room: 'cnv_shared' }));
  expect(chat.device).toBeNull();
  expect(navigationRef.getCurrentRoute()?.name).toBe('ChatRoom');
  expect(navigationRef.getCurrentRoute()?.params).toEqual({ room: 'cnv_shared' });
});

it('keeps the thread a link opens with its own shared channel', async () => {
  wide = true;
  await draw('Studio');
  await select('Studio');
  await act(async () => {
    tab.setParams({ room: 'cnv_shared' });
    navigationRef.navigate('Thread', { messageId: 'msg_shared', channel: 'cnv_shared' });
  });
  expect(chat.device).toBeNull();
  expect(navigationRef.getCurrentRoute()?.params).toMatchObject({ messageId: 'msg_shared' });
});

it('pressing Chat again drops the scoped detail and returns to All private chats', async () => {
  wide = true;
  await draw('Studio');
  await select('Studio');
  await act(async () => navigationRef.navigate('Thread', { messageId: 'msg_previous' }));
  await act(async () => tabPressedAgain('ChatRoom'));
  expect(chat.device).toBeNull();
  expect(navigationRef.getCurrentRoute()?.name).toBe('ChatRoom');
  expect(phone.buttons().some((button) => button.label.includes(who('Studio')))).toBe(true);
});

it('keeps Who answers in All private chats and carries text only when asked to change assistants', async () => {
  await draw('Guest');
  await start();
  expect(open).toHaveBeenCalledWith('Studio');
  await draw('Studio');
  expect(chat.device).toBeNull();
  await act(async () => field()?.onChangeText('aggregate draft'));
  await phone
    .buttons()
    .find((button) => button.label.includes(who('Studio')))
    ?.press();
  await phone
    .buttons()
    .find((button) => button.label === who('Lab'))
    ?.press();
  expect(open).toHaveBeenLastCalledWith('Lab');
  await draw('Lab');
  expect(chat.device).toBeNull();
  expect(field()).toMatchObject({ accessibilityLabel: 'Lab', value: 'aggregate draft' });
});

it.each(['offline', 'member', 'viewer', 'endpoint', 'permissions', 'mode', 'wipe'])(
  'retires the selection and never retargets a pushed draft on a change of %s',
  async (change) => {
    await draw('Studio');
    await select('Studio');
    await start();
    await act(async () => field()?.onChangeText('only for Studio'));
    if (change === 'offline') offline = 'Studio';
    if (change === 'member') {
      const current = boxes.find((b) => b.device === 'Studio');
      if (current) current.viewerRole = 'member';
    }
    if (change === 'viewer') viewer = 'someone-else';
    if (change === 'endpoint') endpoint = 'other-phone';
    if (change === 'permissions') generation++;
    if (change === 'mode') await act(async () => mode.leave());
    if (change === 'wipe') await act(async () => box.wipe());
    await draw('Studio');
    expect(chat.device).toBeNull();
    expect(field()).toBeUndefined();
    expect(open).not.toHaveBeenCalled();
    offline = null;
    await act(async () => mode.enter());
    await draw('Studio');
    expect(chat.device).toBeNull();
    expect(field()).toBeUndefined();
  },
);

it('discards a pending tap and a visited selection if that Whombat leaves the phone', async () => {
  const lab = known('Lab');
  if (!lab) throw Error('missing fixture');
  await draw('Guest');
  await select('Lab');
  lab.enrolled = false;
  await draw('Guest');
  lab.enrolled = true;
  await draw('Lab');
  expect(chat.device).toBeNull();
  await select('Lab');
  expect(chat.device).toBe('Lab');
  visitor = true;
  await draw('Studio');
  lab.enrolled = false;
  await draw('Studio');
  lab.enrolled = true;
  visitor = false;
  await draw('Lab');
  expect(chat.device).toBeNull();
});

it.each(['permissions', 'newer tap'])(
  'cancels a switch after the unsent-message question on %s',
  async (change) => {
    await draw('Guest');
    offline = 'Lab';
    await select('Lab');
    expect(open).not.toHaveBeenCalled();
    offline = null;
    const alert = vi.spyOn(Alert, 'alert');
    const stop = watchUnsent({ count: () => 1, locale: () => 'en' });
    try {
      await select('Lab');
      const leave = alert.mock.calls[0]?.[2]?.find((button) => button.style === 'destructive');
      expect(leave).toBeDefined();
      if (change === 'permissions') generation++;
      else await select(null);
      await act(async () => leave?.onPress?.());
      expect(open).not.toHaveBeenCalled();
    } finally {
      stop();
    }
  },
);

it('lets a visit take precedence over a hop and restores only a previously opened Private on Back', async () => {
  await draw('Guest');
  await select('Studio');
  visitor = true;
  await draw('Studio');
  visitor = false;
  await draw('Studio');
  expect(chat.device).toBeNull();
  await select('Studio');
  expect(chat.device).toBe('Studio');
  visitor = true;
  await draw('Studio');
  expect(chat.device).toBeNull();
  expect(chat.canStart).toBe(false);
  await draw('Lab');
  expect(chat.device).toBeNull();
  visitor = false;
  await draw('Studio');
  expect(chat.device).toBe('Studio');
});
