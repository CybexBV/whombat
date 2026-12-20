import { act } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';
import { renderOnPhone } from '../test/render';
import { KeyboardAvoidingView, useKeyboardRoom } from './keyboard';

const env = vi.hoisted(() => ({
  node: null as object | null,
  measure: vi.fn(() => ({ pageY: 100, height: 600 })),
  start: (_event: { height: number }) => {},
}));

vi.mock('react-native-keyboard-controller', () => ({
  KeyboardController: { isVisible: () => false },
  useWindowDimensions: () => ({ height: 800 }),
  useKeyboardHandler: ({ onStart }: { onStart: typeof env.start }) => {
    env.start = onStart;
  },
}));
vi.mock('react-native-worklets', () => {
  const run = (fn: (...args: unknown[]) => void, ...args: unknown[]) => fn(...args);
  return { scheduleOnRN: run, scheduleOnUI: run };
});
vi.mock('react-native-reanimated', async () => {
  const { useRef } = await import('react');
  return {
    default: { View: (await import('react-native')).View },
    useAnimatedRef: () => () => env.node,
    useSharedValue: (value: number) => useRef({ value }).current,
    useAnimatedStyle: (read: () => object) => read(),
    measure: env.measure,
  };
});

it('waits for the new native view when the keyboard moves during a fold', async () => {
  let available: number | null = null;
  function Room() {
    available = useKeyboardRoom().available;
    return null;
  }
  const phone = await renderOnPhone(
    <KeyboardAvoidingView>
      <Room />
    </KeyboardAvoidingView>,
  );
  try {
    await act(async () => env.start({ height: 0 }));
    expect(env.measure).not.toHaveBeenCalled();
    const view = phone.all('View').find((v) => v.props.onLayout);
    await act(async () => view?.props.onLayout({ nativeEvent: { layout: { height: 550 } } }));
    expect(available).toBe(550);
    env.node = {};
    await act(async () => env.start({ height: 300 }));
    expect(env.measure).toHaveBeenCalledOnce();
    expect(available).toBe(400);
  } finally {
    await phone.unmount();
  }
});
