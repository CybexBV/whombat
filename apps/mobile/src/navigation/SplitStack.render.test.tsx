import { createRequire } from 'node:module';
import {
  BaseNavigationContainer,
  createNavigationContainerRef,
  createNavigatorFactory,
  type NavigationProp,
  type RouteProp,
  TabRouter,
  useNavigation,
  useNavigationBuilder,
  useRoute,
} from '@react-navigation/native';
import type { NativeStackView } from '@react-navigation/native-stack';
import { chatWords } from '@whombat/client';
import { channelGroups, channelGroupWords, listedWhombat } from '@whombat/client/unified';
import type { Channel } from '@whombat/core';
import { createContext, type ReactNode, useContext } from 'react';
import { View } from 'react-native';
import { act } from 'react-test-renderer';
import { beforeEach, expect, it, vi } from 'vitest';
import { ChatNavigation } from '../all/ChatNavigation';
import { type AllData, DataContext } from '../all/dataContext';
import { RoleContext } from '../data/role';
import { PRIVATE_ROOM } from '../data/rooms';
import { mobileTranslator } from '../i18n/translate';
import { STORAGE_KEYS } from '../lib/kv';
import { renderOnPhone } from '../test/render';
import { TextInput } from '../theme/TextInput';
import { ListToggleButton } from '../ui/headers';
import { AppFrame, pageLine, usePageFrame } from '../ui/screenShape';
import type { RootStackParamList, TabParamList } from './routes';
import { createSplitStackNavigator } from './SplitStack';

// Exercise the real stack, tab router, Chat frame and resting page. Track every render of the private composer.
const AllContext = createContext(true);
const env = vi.hoisted(() => ({ width: 950, save: vi.fn(), composer: vi.fn() }));
vi.mock('react-native', async (original) => ({
  ...(await original<object>()),
  useWindowDimensions: () => ({ width: env.width, height: 768, scale: 3, fontScale: 1 }),
}));
vi.mock('@react-navigation/native', () =>
  createRequire(import.meta.resolve('@react-navigation/native'))('@react-navigation/core'),
);
vi.mock('@react-navigation/native-stack', () => ({
  NativeStackView: ({ state, descriptors }: Parameters<typeof NativeStackView>[0]) =>
    state.routes.map(({ key }) => descriptors[key]?.render()),
}));
vi.mock('react-native-gesture-handler', async () => {
  const { createElement } = await import('react');
  class Pan {
    enabled() {
      return this;
    }
    activeOffsetX() {
      return this;
    }
    failOffsetY() {
      return this;
    }
    onTouchesDown(down: unknown) {
      return Object.assign(this, { down });
    }
    onStart(start: unknown) {
      return Object.assign(this, { start });
    }
    onUpdate(update: unknown) {
      return Object.assign(this, { update });
    }
    onFinalize(end: unknown) {
      return Object.assign(this, { end });
    }
  }
  return {
    Gesture: { Pan: () => new Pan() },
    GestureDetector: ({ gesture, children }: { gesture: object; children: ReactNode }) =>
      createElement('GestureDetector', { gesture }, children),
  };
});
vi.mock('react-native-worklets', () => ({
  scheduleOnRN: (run: (width: number) => void, width: number) => run(width),
}));
vi.mock('react-native-reanimated', async () => {
  const { useRef } = await import('react');
  return {
    default: { View: (await import('react-native')).View },
    useSharedValue: (value: unknown) => useRef({ value }).current,
    useAnimatedStyle: (read: () => object) => read(),
  };
});
vi.mock('../lib/storage', () => ({
  secureStore: { get: async () => null, set: async (key: string, value: string) => env.save(key, value) },
}));
vi.mock('../all/host', () => ({ useAllOn: () => useContext(AllContext) }));
vi.mock('../all/privateChat', () => ({ usePrivateChat: () => ({ device: null }) }));
vi.mock('../all/ChatNavigationPanel', () => ({ default: () => null }));
vi.mock('../ui/topRow', () => ({}));
vi.mock('./hooks', async () => ({ ...(await import('./appNavigation')) }));
vi.mock('./TabBar', () => ({ SideBar: () => null }));
vi.mock('../screens/ChatRoomScreen', () => ({
  NewChatPage: () => {
    env.composer();
    return (
      <>
        <ListToggleButton />
        <Bounds id="detail" />
        <TextInput />
      </>
    );
  },
}));

function Bounds({ id }: { id: string }) {
  const { left, right } = usePageFrame();
  return <View testID={id} style={{ left, width: right - left }} />;
}

let chat: NavigationProp<TabParamList, 'ChatRoom'>;
function Chat() {
  chat = useNavigation<NavigationProp<TabParamList, 'ChatRoom'>>();
  const { params } = useRoute<RouteProp<TabParamList, 'ChatRoom'>>();
  const list = <Bounds id="list" />;
  return useContext(AllContext) ? (
    <ChatNavigation box={null} channel={params?.room ?? null}>
      {list}
    </ChatNavigation>
  ) : (
    list
  );
}

const Tab = createNavigatorFactory(function Tabs({ children }: { children: ReactNode }) {
  const { render, descriptors, state } = useNavigationBuilder(TabRouter, { children });
  const active = state.routes[state.index];
  return render(active ? descriptors[active.key]?.render() : null);
})();
const Page = () => null;
function Tabs() {
  return (
    <Tab.Navigator>
      <Tab.Screen name="ChatRoom" component={Chat} />
      <Tab.Screen name="NeedsYou" component={Page} />
    </Tab.Navigator>
  );
}

type Routes = Pick<RootStackParamList, 'Tabs' | 'Thread' | 'NewChat'>;
const Stack = createSplitStackNavigator<Routes>();
const navigation = createNavigationContainerRef<Routes>();
const room = 'cnv_general';
const state = { index: 0, routes: [{ name: 'ChatRoom', params: { room } }, { name: 'NeedsYou' }] };
const initialTabs = {
  link: { name: 'Tabs', params: { screen: 'ChatRoom', params: { room } } },
  nested: { name: 'Tabs', params: { state } },
  restored: { name: 'Tabs', state },
};
function pages({
  grouped = true,
  member = false,
  ownsLab = false,
  initial,
}: {
  grouped?: boolean;
  member?: boolean;
  ownsLab?: boolean;
  initial?: keyof typeof initialTabs;
} = {}) {
  const channel = { id: room, name: 'general', unread: 0 } as Channel;
  const data: AllData = {
    mounted: 'studio',
    devices: ['studio', 'lab'],
    boxes: [listedWhombat({ device: 'studio', name: 'Studio', status: 'open' })],
    groups: channelGroups([
      { device: 'studio', channels: [channel], ...(member ? {} : { privateUnread: 0 }) },
      {
        device: 'lab',
        channels: [{ ...channel, id: 'cnv_missing', name: 'other' }],
        ...(ownsLab && { privateUnread: 0 }),
      },
    ]),
    channels: new Map(),
    chats: new Map(),
    inboxes: new Map(),
  };
  return (
    <AppFrame>
      <AllContext.Provider value={grouped}>
        <RoleContext.Provider
          value={
            member
              ? { role: 'member', admin: true, access: 'ask' }
              : { role: 'owner', admin: false, access: null }
          }
        >
          <DataContext.Provider value={grouped ? data : null}>
            <BaseNavigationContainer
              ref={navigation}
              initialState={initial ? { routes: [initialTabs[initial]] } : undefined}
            >
              <Stack.Navigator>
                <Stack.Screen name="Tabs" component={Tabs} />
                <Stack.Screen name="Thread" component={Page} />
                <Stack.Screen name="NewChat" component={Page} />
              </Stack.Navigator>
            </BaseNavigationContainer>
          </DataContext.Provider>
        </RoleContext.Provider>
      </AllContext.Provider>
    </AppFrame>
  );
}

beforeEach(() => {
  env.width = 950;
  env.composer.mockClear();
});

it.each(['local', 'link', 'nested', 'restored'] as const)(
  'keeps a channel out of Private through a fold and Back (%s)',
  async (initial) => {
    const phone = await renderOnPhone(pages(initial === 'local' ? {} : { initial }));
    const title = channelGroupWords('en').channelOn('general', 'Studio');
    try {
      if (initial === 'local') {
        env.composer.mockClear();
        await act(async () => chat.setParams({ room }));
      }
      expect(phone.texts()).toContain(title);
      expect(phone.texts().join(' ')).toContain(chatWords('en').newThread);
      expect(navigation.getRootState()?.routes).toHaveLength(1);
      await act(async () => navigation.navigate('Thread', { messageId: 'msg_reply', channel: room }));
      expect(phone.texts()).not.toContain(title);
      await act(async () => navigation.goBack());
      expect(phone.texts()).toContain(title);

      env.width = 390;
      await phone.rerender(pages());
      expect(phone.texts()).not.toContain(title);
      env.width = 950;
      await phone.rerender(pages());
      expect(navigation.getCurrentRoute()?.params).toEqual({ room });
      expect(phone.texts()).toContain(title);
      expect(env.composer).not.toHaveBeenCalled();

      // Back in the list clears the tab's own room. The original link still names the channel.
      await act(async () => chat.setParams({ room: undefined }));
      expect(phone.all('TextInput')).toHaveLength(1);
      env.width = 390;
      await phone.rerender(pages());
      env.width = 950;
      await phone.rerender(pages());
      expect(navigation.getCurrentRoute()?.params).not.toEqual(expect.objectContaining({ room }));
      expect(phone.all('TextInput')).toHaveLength(1);
      await act(async () => chat.setParams({ room: PRIVATE_ROOM }));
      expect(phone.all('TextInput')).toHaveLength(1);
    } finally {
      await phone.unmount();
    }
  },
);

it('preserves the explicit channel composer and its underlying room when unfolding', async () => {
  env.width = 390;
  const phone = await renderOnPhone(pages());
  try {
    await act(async () => chat.setParams({ room }));
    await act(async () => navigation.navigate('NewChat', { channel: room }));
    env.width = 950;
    await phone.rerender(pages());
    expect(navigation.getCurrentRoute()).toMatchObject({ name: 'NewChat', params: { channel: room } });
    await act(async () => navigation.goBack());
    expect(phone.texts()).toContain(channelGroupWords('en').channelOn('general', 'Studio'));
    expect(env.composer).not.toHaveBeenCalled();
  } finally {
    await phone.unmount();
  }
});

it('opens a channel over a private thread without briefly mounting a private draft', async () => {
  const phone = await renderOnPhone(pages());
  try {
    await act(async () => chat.setParams({ room: undefined }));
    await act(async () => navigation.navigate('Thread', { messageId: 'msg_old' }));
    env.composer.mockClear();
    await act(async () => navigation.navigate('Tabs', { screen: 'ChatRoom', params: { room } }));
    const title = channelGroupWords('en').channelOn('general', 'Studio');
    expect(phone.texts()).toContain(title);
    await act(async () => chat.navigate('NeedsYou'));
    expect(phone.texts()).not.toContain(title);
    expect(env.composer).not.toHaveBeenCalled();
  } finally {
    await phone.unmount();
  }
});

it('keeps a missing channel separate from other boxes and restores the composer only on returning to Private', async () => {
  const phone = await renderOnPhone(pages());
  try {
    expect(phone.all('TextInput')).toHaveLength(1);
    await act(async () => chat.setParams({ room: 'cnv_missing' }));
    expect(phone.all('TextInput')).toHaveLength(0);
    expect(phone.texts().join(' ')).not.toContain('other');
    expect(phone.texts().join(' ')).not.toContain(chatWords('en').newThread);
    await act(async () => navigation.navigate('Tabs', { screen: 'ChatRoom', params: { room } }));
    expect(phone.texts()).toContain(channelGroupWords('en').channelOn('general', 'Studio'));
    await act(async () => navigation.navigate('NewChat', { channel: room }));
    expect(navigation.getCurrentRoute()?.params).toEqual({ channel: room });
    await act(async () => navigation.goBack());
    expect(phone.all('TextInput')).toHaveLength(0);
    await act(async () => navigation.navigate('Tabs', { screen: 'ChatRoom', params: {} }));
    expect(phone.all('TextInput')).toHaveLength(1);
    await act(async () => chat.setParams({ room }));
    expect(phone.all('TextInput')).toHaveLength(0);
    await phone.rerender(pages({ grouped: false }));
    expect(phone.all('TextInput')).toHaveLength(1);
  } finally {
    await phone.unmount();
  }
});

it('lets an invited admin show the hidden list both inside and outside a shared channel', async () => {
  const { t } = mobileTranslator('nl');
  const phone = await renderOnPhone(pages({ member: true }), { locale: 'nl' });
  const button = (label: string) => phone.buttons().find((b) => b.label === label);
  try {
    expect(phone.texts()).toContain(t('rooms.pickChannel'));
    await phone.rerender(pages({ member: true, ownsLab: true }));
    expect(phone.texts()).toContain(channelGroupWords('nl').allPrivateChats);
    expect(phone.texts()).toContain(t('rooms.pickChat'));
    await phone.rerender(pages({ member: true }));
    await button(t('navigation.hideThreads'))?.press();
    expect(button(t('navigation.showThreads'))).toBeDefined();
    await button(t('navigation.showThreads'))?.press();
    await act(async () => chat.setParams({ room }));
    expect(phone.texts().join(' ')).toContain(chatWords('nl').newThread);
    await button(t('navigation.hideThreads'))?.press();
    expect(button(t('navigation.showThreads'))).toBeDefined();
    await button(t('navigation.showList'))?.press();
    expect(button(t('navigation.hideThreads'))).toBeDefined();
    expect(env.composer).not.toHaveBeenCalled();
  } finally {
    await phone.unmount();
  }
});

it('keeps the channel sidebar fixed as the line moves, and shares only the space after it', async () => {
  const phone = await renderOnPhone(pages());
  const frame = (id: string) => phone.all('View').find((v) => v.props.testID === id)?.props.style;
  const divider = () => phone.all('View').find((v) => v.props.accessibilityRole === 'adjustable')?.props;
  try {
    expect(frame('list')).toEqual({ left: 283, width: 320 });
    expect(frame('detail')).toEqual({ left: 603, width: 347 });

    const gesture = phone.all('GestureDetector')[0]?.props.gesture;
    const fail = vi.fn();
    // In the drag surface the rail has already been taken off. A touch on the list alone cannot move the line.
    gesture.down({ allTouches: [{ x: 320 }] }, { fail });
    expect(fail).toHaveBeenCalledOnce();
    gesture.down({ allTouches: [{ x: 531 }] }, { fail });
    expect(fail).toHaveBeenCalledOnce();
    await act(async () => {
      gesture.start();
      gesture.update({ translationX: 60 });
      gesture.end({}, true);
    });
    expect(frame('list').left).toBe(283);
    expect(frame('list').width).toBeCloseTo(347, 0);
    expect(frame('detail').left).toBeCloseTo(630, 0);
    expect(frame('detail').width).toBeGreaterThanOrEqual(320);
    expect(env.save).toHaveBeenCalledWith(STORAGE_KEYS.pageSplit, '0.5202');
    await act(async () => divider()?.onAccessibilityAction({ nativeEvent: { actionName: 'decrement' } }));
    expect(frame('list').left).toBe(283);
    expect(frame('list').width).toBeCloseTo(320, 0);
    expect(frame('detail').width).toBeCloseTo(347, 0);

    const { t } = mobileTranslator('en');
    await phone
      .buttons()
      .find((button) => button.label === t('navigation.hideThreads'))
      ?.press();
    expect(frame('list').width).toBe(0);
    expect(frame('detail')).toEqual({ left: 72, width: 878 });
    expect(divider()).toBeUndefined();
    await phone
      .buttons()
      .find((button) => button.label === t('navigation.showThreads'))
      ?.press();
    expect(frame('list').width).toBeCloseTo(320, 0);

    env.width = 851;
    await phone.rerender(pages());
    expect(frame('list').left).toBe(72);
    expect(frame('list').width).toBeGreaterThanOrEqual(320);
    env.width = 1024;
    await phone.rerender(pages());
    expect(frame('list').left).toBe(300);
    expect(frame('list').width).toBeGreaterThanOrEqual(320);
    expect(frame('detail').width).toBeGreaterThanOrEqual(320);
    await phone.rerender(pages({ grouped: false }));
    expect(frame('list').left).toBe(72);
    expect(frame('detail').left).toBeCloseTo(72 + (952 * 320) / 667, 0);
  } finally {
    await phone.unmount();
  }
  expect(pageLine.get()).toBeNull();
});
