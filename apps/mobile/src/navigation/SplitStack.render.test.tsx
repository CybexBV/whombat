import { createRequire } from 'node:module';
import { BaseNavigationContainer } from '@react-navigation/native';
import { createContext, type ReactNode, useContext } from 'react';
import { View } from 'react-native';
import { act } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';
import { ChatNavigation } from '../all/ChatNavigation';
import { mobileTranslator } from '../i18n/translate';
import { STORAGE_KEYS } from '../lib/kv';
import { renderOnPhone } from '../test/render';
import { ListToggleButton } from '../ui/headers';
import { AppFrame, pageLine, usePageFrame } from '../ui/screenShape';
import { createSplitStackNavigator } from './SplitStack';

// Exercise the real two-page stack and Chat's inner frame. Stand in only for native drawing and the gesture driver.
const AllContext = createContext(true);
const env = vi.hoisted(() => ({ width: 950, save: vi.fn() }));
vi.mock('react-native', async (original) => ({
  ...(await original<object>()),
  useWindowDimensions: () => ({ width: env.width, height: 768, scale: 3, fontScale: 1 }),
}));
vi.mock('@react-navigation/native', () =>
  createRequire(import.meta.resolve('@react-navigation/native'))('@react-navigation/core'),
);
vi.mock('@react-navigation/native-stack', () => ({ NativeStackView: () => null }));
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
vi.mock('./EmptyPage', () => ({
  EmptyPage: () => (
    <>
      <ListToggleButton />
      <Bounds id="detail" />
    </>
  ),
}));

function Bounds({ id }: { id: string }) {
  const { left, right } = usePageFrame();
  return <View testID={id} style={{ left, width: right - left }} />;
}

function Chat() {
  const list = <Bounds id="list" />;
  return useContext(AllContext) ? (
    <ChatNavigation box={null} channel={null}>
      {list}
    </ChatNavigation>
  ) : (
    list
  );
}

const Stack = createSplitStackNavigator<{ Tabs: undefined }>();
function pages(grouped = true) {
  return (
    <AppFrame>
      <AllContext.Provider value={grouped}>
        <BaseNavigationContainer>
          <Stack.Navigator>
            <Stack.Screen name="Tabs" component={Chat} />
          </Stack.Navigator>
        </BaseNavigationContainer>
      </AllContext.Provider>
    </AppFrame>
  );
}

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
    await phone.rerender(pages(false));
    expect(frame('list').left).toBe(72);
    expect(frame('detail').left).toBeCloseTo(72 + (952 * 320) / 667, 0);
  } finally {
    await phone.unmount();
  }
  expect(pageLine.get()).toBeNull();
});
