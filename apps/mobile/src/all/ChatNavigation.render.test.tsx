import { useQueryClient } from '@tanstack/react-query';
import { useWhombat } from '@whombat/client/react';
import { channelGroups, channelGroupWords, listedWhombat, unifiedWords } from '@whombat/client/unified';
import type { Channel } from '@whombat/core';
import type { ReactNode } from 'react';
import { StyleSheet } from 'react-native';
import { act } from 'react-test-renderer';
import { beforeEach, expect, it, vi } from 'vitest';
import { mobileTranslator } from '../i18n/translate';
import { ManagedContext, type ManagedContextValue } from '../managed/context';
import { BesideContext } from '../navigation/panes';
import { renderOnPhone } from '../test/render';
import { TabRootContext } from '../ui/headers';
import { AppFrame } from '../ui/screenShape';
import { ChannelDrawerHost } from './ChannelDrawerHost';
import { AllChatHeader, ChannelButton, ChatNavigation } from './ChatNavigation';
import { type AllData, type ChannelList, type ChatList, DataContext } from './dataContext';
import { channelHop, type PrivateChat } from './model';
import type { ScopeValue } from './scope';

const env = vi.hoisted(() => ({
  width: 390,
  scale: 1,
  reduced: false,
  reader: false,
  focus: vi.fn(),
  stale: false,
  blur: () => {},
  back: vi.fn<() => boolean>(),
  toggle: vi.fn(),
  hop: vi.fn(),
  mode: { on: true, privateChat: null as PrivateChat | null, selectPrivateChat: vi.fn() },
  navigation: {
    setParams: vi.fn(),
    dispatch: vi.fn(),
    addListener: (event: string, handler: () => void) => {
      if (event === 'blur') env.blur = handler;
      return () => {};
    },
  },
}));
vi.mock('react-native', async (original) => {
  const native = await original<typeof import('react-native')>();
  return {
    ...native,
    AccessibilityInfo: {
      ...native.AccessibilityInfo,
      isScreenReaderEnabled: async () => env.reader,
      setAccessibilityFocus: env.focus,
    },
    findNodeHandle: (node: { tag: number } | null) => node?.tag,
    useWindowDimensions: () => ({ width: env.width, height: 844, scale: 3, fontScale: env.scale }),
    BackHandler: {
      addEventListener: (_event: string, handler: () => boolean) => {
        env.back.mockImplementation(handler);
        return { remove: () => env.back.mockReset() };
      },
    },
  };
});
vi.mock('react-native-screens', async () => {
  const { View } = await import('react-native');
  return { ScreenStack: View, ScreenStackItem: View };
});
vi.mock('react-native-reanimated', async () => ({
  default: { View: (await import('react-native')).View },
  FadeIn: { duration: vi.fn() },
  FadeOut: { duration: vi.fn() },
}));
vi.mock('@react-navigation/native', async () => ({
  NavigationContext: (await import('react')).createContext(env.navigation),
  useNavigation: () => env.navigation,
  StackActions: { popToTop: () => ({ type: 'POP_TO_TOP' }) },
}));
vi.mock('./host', () => ({
  useAllWhombats: () => env.mode,
  useAllOn: () => true,
  useAllSnapshots: () => [],
}));
vi.mock('../navigation/hooks', () => ({ useAppNavigation: () => env.navigation }));
vi.mock('../managed/config', () => ({ UI_ORIGINS: [] }));
vi.mock('../data/BurrowProvider', () => ({
  useBurrowBase: () => ({ slug: 'hq', people: { agent: { name: 'Dusty' } } }),
  useBurrowName: () => 'Studio',
  useBurrowAgent: () => null,
  BurrowContextsProvider: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('../ui/keyboard', () => ({}));
vi.mock('../ui/screenBottom', () => ({ useBottomRoom: () => 0 }));
vi.mock('../screens/ConversationMenu', () => ({}));
vi.mock('../avatars/Avatars', () => ({ PersonAvatar: () => null }));
vi.mock('../avatars/DustyFigure', () => ({}));
vi.mock('../ui/places', () => ({ SHELL_TARGET: 48, PlacesButton: () => null }));
vi.mock('../ui/useReducedMotion', () => ({ useReducedMotion: () => env.reduced }));
vi.mock('../ui/workingDot', () => ({ WorkingDot: () => null }));
vi.mock('../settings/WhombatsSheet', () => ({ WhombatsSheet: () => null }));
vi.mock('../push/elsewhereStore', () => ({ useElsewhere: () => ({ homes: 0, total: 0 }) }));

const studio = { device: 'studio', name: 'Studio', accent: 'teal' } as const;
const boxes = ['Studio', 'Home', 'Workshop'].map((name) =>
  listedWhombat({ name, device: name.toLowerCase(), status: name === 'Workshop' ? 'offline' : 'open' }),
);
function session(device: string) {
  const connection = {
    status: 'open',
    info: { account: { id: 'mara' }, appliance: { id: device }, endpointId: device, authzGeneration: 1 },
  };
  return {
    applianceId: device,
    appliancePeerId: device,
    applianceName: device,
    whombats: { known: () => ({ orgId: 'org', peerId: device, enrolled: true }) },
    connection,
    session: { state: () => (env.stale ? { status: 'closed' } : connection) },
    cacheScope: `org/${device}/mara/1`,
  } as unknown as ManagedContextValue;
}

function Chat({
  channel = null,
  collapsed = false,
  preferences = true,
  waiting = false,
  homeRole = 'owner',
}: {
  channel?: string | null;
  collapsed?: boolean;
  preferences?: boolean;
  waiting?: boolean;
  homeRole?: 'owner' | 'admin' | 'member';
}) {
  const scope = {
    device: 'home',
    client: useWhombat().client,
    queryClient: useQueryClient(),
    managed: session('home'),
    hop: env.hop,
    burrow: { base: { slug: 'hq' } },
    role:
      homeRole === 'owner'
        ? { role: 'owner', access: null, admin: false }
        : { role: 'member', access: 'talk', admin: homeRole === 'admin' },
  } as unknown as ScopeValue;
  const shared = {
    id: 'cnv_general',
    name: 'general',
    unread: 3,
    mentions: 1,
    working: true,
    visibility: 'picked',
  } as Channel;
  const sources: ChannelList[] = [
    {
      device: 'studio',
      scope: null,
      channels: [shared],
      privateUnread: 2,
      ...(preferences && { prefs: { collapsed, favouriteIds: [shared.id] } }),
      failed: false,
      loading: false,
      refetch: vi.fn(),
      toggle: env.toggle,
    },
    {
      device: 'home',
      scope,
      channels: [],
      ...(homeRole === 'owner' && { privateUnread: 4 }),
      keepEmpty: true,
      prefs: { collapsed: false, favouriteIds: [], privateFavourite: true },
      failed: false,
      loading: false,
      refetch: vi.fn(),
      toggle: vi.fn(),
    },
  ];
  if (waiting) sources.length = 0;
  const data: AllData = {
    mounted: studio.device,
    boxes,
    devices: boxes.map((b) => b.device),
    groups: channelGroups([...sources, { device: 'workshop', channels: null, keepEmpty: true }]),
    channels: new Map(sources.map((source) => [source.device, source])),
    chats: new Map(sources.map((source) => [source.device, { scope: source.scope } as ChatList])),
    inboxes: new Map(),
  };
  return (
    <AppFrame>
      <ManagedContext.Provider value={session(studio.device)}>
        <DataContext.Provider value={data}>
          <ChannelDrawerHost>
            <TabRootContext.Provider value="ChatRoom">
              <ChatNavigation box={studio} channel={channel}>
                {channel ? <ChannelButton /> : <AllChatHeader />}
              </ChatNavigation>
            </TabRootContext.Provider>
          </ChannelDrawerHost>
        </DataContext.Provider>
      </ManagedContext.Provider>
    </AppFrame>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(env, { width: 390, scale: 1, reduced: false, reader: false, stale: false });
  env.mode.privateChat = null;
});

async function start(locale = 'en') {
  const { t } = mobileTranslator(locale);
  const phone = await renderOnPhone(<Chat />, {
    open: true,
    locale,
    nodeMock: ({ props }) => {
      if (props.accessibilityLabel === t('all.openChannels')) return { tag: 1 };
      if (props.accessibilityLabel === t('all.closeChannels')) return { tag: 2 };
      return null;
    },
  });
  const words = channelGroupWords(locale);
  const button = (label: string) => phone.buttons().find((b) => b.label.startsWith(label));
  const press = async (label: string) => {
    const target = button(label);
    expect(target?.disabled, label).toBe(false);
    await target?.press();
  };
  const screen = (id = 'channels') => phone.all('View').find((node) => node.props.screenId === id);
  const open = async () => {
    await press(t('all.openChannels'));
    expect(screen()).toBeDefined();
    await act(async () => screen()?.props.onAppear());
  };
  return { phone, words, t, open, press, button, screen };
}

it('pushes the drawer on a native stack above Chat and keeps the base ready for the next tap', async () => {
  const { phone, open, screen } = await start();
  try {
    const base = screen('channels-base');
    expect(base).toBeDefined();
    expect(screen()).toBeUndefined();
    await open();
    expect(phone.all('Modal')).toHaveLength(0);
    expect(screen()?.props).toMatchObject({ stackPresentation: 'push', stackAnimation: 'slide_from_left' });
    await act(async () => screen()?.props.onDismissed());
    expect(screen()).toBeUndefined();
    expect(screen('channels-base')).toBe(base);
    await open();
    expect(screen('channels-base')).toBe(base);
  } finally {
    await phone.unmount();
  }
});

it('creates the first channel on the chosen Whombat and opens it there', async () => {
  vi.stubGlobal('requestAnimationFrame', (run: () => void) => setTimeout(run, 0));
  vi.stubGlobal('cancelAnimationFrame', clearTimeout);
  await import('../screens/ChannelSheets');
  const { phone, screen, t, open, press, button } = await start('nl');
  try {
    await phone.rerender(<Chat homeRole="member" />);
    await open();
    const label = `${t('rooms.newChannel')} · Home`;
    expect(button(label)).toBeUndefined();
    expect(button(`${t('rooms.newChannel')} · Studio`)).toBeDefined();
    expect(button(`${t('rooms.newChannel')} · Workshop`)).toBeUndefined();
    await phone.rerender(<Chat homeRole="admin" />);
    env.stale = true;
    await press(label);
    expect(phone.all('TextInput')).toHaveLength(0);
    env.stale = false;
    await press(label);
    await phone.settle();
    expect(phone.texts()).toContain(t('channel.purpose'));
    expect(phone.texts()).toContain(label);
    expect(phone.all('TextInput')[0]?.props.value).toBe('algemeen');
    await press(t('channel.make'));
    await phone.settle();
    expect(env.hop).toHaveBeenCalledExactlyOnceWith(channelHop('cnv_ch_algemeen_4'));
    expect(env.navigation.setParams).not.toHaveBeenCalled();
    expect(phone.all('Modal')).toHaveLength(0);
    expect(screen()).toBeUndefined();
  } finally {
    await phone.unmount();
    vi.unstubAllGlobals();
  }
});

it('opens the same drawer from Chat and a shared channel and dismisses it before leaving the room', async () => {
  const { phone, screen, words, t, open, press, button } = await start();
  try {
    expect(phone.texts()).toContain(words.allPrivateChats);
    expect(phone.texts()).not.toContain('Home');
    await open();
    expect(button(words.allPrivateChats)?.label).toContain('6');
    const order = phone.buttons().map((b) => b.label);
    const group = order.indexOf(words.groupLabel('Studio', false));
    const shortcut = order.findIndex((label) => label.startsWith(words.privateOn('Home')));
    const own = order.findIndex((label) => label.startsWith(words.privateOn('Studio')));
    const shared = order.findLastIndex((label) => label.startsWith(words.channelOn('general', 'Studio')));
    expect(shortcut).toBeGreaterThan(0);
    expect(group).toBeGreaterThan(shortcut);
    expect(own).toBeGreaterThan(group);
    expect(shared).toBeGreaterThan(own);
    expect(phone.texts()).toContain('Workshop');
    expect(
      phone
        .all('View')
        .some(
          (node) =>
            node.props.accessibilityRole === 'header' &&
            node.props.accessibilityLabel === `Workshop, ${unifiedWords('en').switcher.offline}`,
        ),
    ).toBe(true);
    await press(words.privateFavouriteLabel('Studio', false));
    expect(env.toggle).toHaveBeenCalledWith(null);
    await press(words.groupLabel('Studio', false));
    expect(env.toggle).toHaveBeenLastCalledWith();
    await phone.rerender(<Chat collapsed />);
    expect(button(words.groupLabel('Studio', true))?.label).toContain('5');
    expect(button(words.privateOn('Studio'))).toBeUndefined();
    await act(async () => {
      expect(env.back()).toBe(true);
    });
    expect(screen()).toBeUndefined();
    expect(env.back()).toBeUndefined();
    await open();
    env.stale = true;
    await press(words.channelOn('general', 'Studio'));
    expect(env.navigation.setParams).not.toHaveBeenCalled();
    env.stale = false;
    await press(words.channelOn('general', 'Studio'));
    expect(env.navigation.setParams).toHaveBeenCalledWith({ room: 'cnv_general' });
    expect(screen()).toBeUndefined();
    await phone.rerender(<Chat channel="cnv_general" />);
    await open();
    await press(t('all.closeChannels'));
    expect(screen()).toBeUndefined();
    await open();
    await act(async () => env.blur());
    expect(screen()).toBeUndefined();
  } finally {
    await phone.unmount();
  }
});

it('keeps focus in the modal until Escape or a tap outside, then restores it to the opener', async () => {
  env.reader = true;
  const { phone, screen, t, open } = await start();
  const opener = () =>
    phone.all('Pressable').find((b) => b.props.accessibilityLabel === t('all.openChannels'));
  try {
    expect(opener()?.props.accessibilityState.expanded).toBe(false);
    await open();
    expect(opener()?.props.accessibilityState.expanded).toBe(true);
    await vi.waitFor(() => expect(env.focus).toHaveBeenLastCalledWith(2));
    const modal = phone.all('View').find((node) => node.props.accessibilityViewIsModal);
    expect(modal).toBeDefined();
    const escapeTarget = phone.all('View').find((node) => node.props.onAccessibilityEscape);
    await act(async () => escapeTarget?.props.onAccessibilityEscape());
    expect(screen()).toBeUndefined();
    await vi.waitFor(() => expect(env.focus).toHaveBeenLastCalledWith(1));
    await open();
    const outside = phone.all('Pressable').find((node) => node.props.accessible === false);
    await act(async () => outside?.props.onPress());
    expect(screen()).toBeUndefined();
    expect(opener()?.props.accessibilityState.expanded).toBe(false);
  } finally {
    await phone.unmount();
  }
});

it('selects a foreign owner’s Private from the outer session, rejects stale presses and returns to All', async () => {
  env.reduced = true;
  env.scale = 1.6;
  const { phone, screen, words, open, press, button } = await start('nl');
  try {
    await open();
    expect(screen()?.props.stackAnimation).toBe('none');
    expect(phone.texts()).toContain(words.favourites.toUpperCase());
    expect(phone.texts().filter((text) => text === 'Home')).toHaveLength(2);
    env.stale = true;
    await press(words.privateOn('Home'));
    expect(env.mode.selectPrivateChat).not.toHaveBeenCalled();
    env.stale = false;
    await press(words.privateOn('Home'));
    expect(env.mode.selectPrivateChat).toHaveBeenCalledWith(
      expect.objectContaining({ device: 'home', cacheScope: 'org/home/mara/1' }),
    );
    expect(env.hop).not.toHaveBeenCalled();
    expect(screen()).toBeUndefined();
    await phone.rerender(<Chat preferences={false} />);
    await open();
    expect(button(words.privateFavouriteLabel('Studio', false))?.disabled).toBe(true);
    await press(words.privateOn('Studio'));
    env.mode.privateChat = env.mode.selectPrivateChat.mock.lastCall?.[0];
    await phone.rerender(<Chat />);
    expect(phone.texts()).toContain(words.privateOn('Studio'));
    await open();
    await press(words.allPrivateChats);
    expect(env.mode.selectPrivateChat).toHaveBeenLastCalledWith(null);
  } finally {
    await phone.unmount();
  }
});

it('keeps the sidebar when a channel opens and changes back to a drawer when the split no longer fits', async () => {
  env.width = 950;
  const { phone, screen, t, words, button, press, open } = await start();
  try {
    expect(button(words.allPrivateChats)).toBeDefined();
    expect(button(t('all.openChannels'))).toBeUndefined();
    expect(screen()).toBeUndefined();
    const drawn = phone
      .all('View')
      .find((node) => StyleSheet.flatten(node.props.style)?.borderRightWidth === 1);
    expect(StyleSheet.flatten(drawn?.props.style).width).toBe(211);
    await phone.rerender(
      <BesideContext.Provider value={{ name: 'Thread' }}>
        <Chat channel="cnv_other" />
      </BesideContext.Provider>,
    );
    await press(words.channelOn('general', 'Studio'));
    expect(env.navigation.dispatch).toHaveBeenCalledWith({ type: 'POP_TO_TOP' });
    expect(button(words.privateOn('Home'))).toBeDefined();
    env.width = 851;
    await phone.rerender(<Chat channel="cnv_general" />);
    await open();
    env.width = 1024;
    await phone.rerender(<Chat />);
    expect(screen()).toBeUndefined();
    expect(button(words.allPrivateChats)).toBeDefined();
    expect(phone.texts()).toContain(unifiedWords('en').switcher.allWhombats);
  } finally {
    await phone.unmount();
  }
});

it('keeps the owner’s combined list title while the first private rows load', async () => {
  const { phone, words } = await start();
  try {
    await phone.rerender(<Chat waiting />);
    expect(phone.texts()).toContain(words.allPrivateChats);
  } finally {
    await phone.unmount();
  }
});
