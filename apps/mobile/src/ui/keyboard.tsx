/**
 * The software keyboard, as `react-native-keyboard-controller` reads it on the UI thread: where it is while it moves
 * (also when the window changes size under it, as unfolding the iPhone Duo with the keyboard up does), so what sits on
 * it moves with it in the same frame.
 */
import { createContext, type ReactNode, useCallback, useContext, useEffect, useState } from 'react';
import type { LayoutChangeEvent, StyleProp, ViewStyle } from 'react-native';
import {
  KeyboardController,
  useKeyboardHandler,
  useReanimatedKeyboardAnimation,
  useWindowDimensions,
} from 'react-native-keyboard-controller';
import Reanimated, {
  measure,
  useAnimatedRef,
  useAnimatedStyle,
  useSharedValue,
} from 'react-native-reanimated';
import { scheduleOnRN, scheduleOnUI } from 'react-native-worklets';
import { keyboardOverlap, keyboardPadding, keyboardRoom } from './insets';

export interface KeyboardRoom {
  /** Height inside the enclosing `KeyboardAvoidingView` above the keyboard (null before measured). */
  available: number | null;
  /** True while the software keyboard is up (or rising). */
  keyboardOpen: boolean;
}

const NO_KEYBOARD_ROOM: KeyboardRoom = { available: null, keyboardOpen: false };
const KeyboardRoomContext = createContext<KeyboardRoom>(NO_KEYBOARD_ROOM);

/** The height inside the enclosing `KeyboardAvoidingView` that stays clear of the keyboard. */
export function useKeyboardRoom(): KeyboardRoom {
  return useContext(KeyboardRoomContext);
}

function currentKeyboardHeight(): number {
  return KeyboardController.isVisible() ? KeyboardController.state().height : 0;
}

/**
 * A bar's bottom padding that goes from `rest` (keyboard down) to `open` (keyboard up) with the keyboard's own
 * movement: the room for the gesture area is under the keyboard while it is up.
 */
export function useKeyboardPadding(rest: number, open: number) {
  const { progress } = useReanimatedKeyboardAnimation();
  return useAnimatedStyle(
    () => ({ paddingBottom: keyboardPadding(rest, open, progress.value) }),
    [rest, open],
  );
}

/**
 * A screen that keeps what it holds clear of the keyboard by padding its bottom by the part the keyboard covers.
 *
 * It measures itself in the app's window each time the keyboard starts and stops moving, and when its own layout
 * changes (a folding phone opened with the keyboard up). The library's own view measured once, on the phone's screen
 * rather than in the window, so on some phones it lifted a reply box well above the keyboard.
 *
 * On Android the keyboard can also go away with no movement at all (a sheet closing over it, another app, a share):
 * the library reports that only from 1.21.12 on. Before, the last height stayed and Chat's list ended halfway down.
 *
 * Descendants can read `useKeyboardRoom()` for the height left above the keyboard (updated on start, end and layout,
 * not every animation frame), so a growing reply box scrolls inside instead of overflowing behind the keyboard.
 */
export function KeyboardAvoidingView({
  style,
  children,
}: {
  style?: StyleProp<ViewStyle>;
  children: ReactNode;
}) {
  const ref = useAnimatedRef<Reanimated.View>();
  const { height: windowHeight } = useWindowDimensions();
  const initial = currentKeyboardHeight();
  const keyboard = useSharedValue(initial);
  const targetKeyboard = useSharedValue(initial);
  const containerHeight = useSharedValue(0);
  const bottom = useSharedValue(windowHeight);
  const [room, setRoom] = useState<KeyboardRoom>(() => ({ available: null, keyboardOpen: initial > 0 }));
  const reportRoom = useCallback((available: number | null, keyboardOpen: boolean) => {
    setRoom((prev) =>
      prev.available === available && prev.keyboardOpen === keyboardOpen ? prev : { available, keyboardOpen },
    );
  }, []);
  const publishRoom = () => {
    'worklet';
    const height = containerHeight.value;
    const kb = targetKeyboard.value;
    const next = height > 0 ? Math.round(keyboardRoom(height, kb, windowHeight, bottom.value)) : null;
    scheduleOnRN(reportRoom, next, kb > 0);
  };
  const remeasure = (fallbackHeight = 0) => {
    'worklet';
    // Folding can deliver a keyboard event before the new view reaches the UI thread.
    // Native measure rejects a null view, so use the layout fallback until it arrives.
    const frame = ref() ? measure(ref) : null;
    if (frame && frame.height > 0) {
      containerHeight.value = frame.height;
      bottom.value = frame.pageY + frame.height;
    } else if (fallbackHeight > 0) {
      containerHeight.value = fallbackHeight;
      bottom.value = windowHeight;
    }
    publishRoom();
  };
  // Recompute available room when the window height changes (e.g. unfolding a foldable with the keyboard up).
  // biome-ignore lint/correctness/useExhaustiveDependencies: remeasure is a worklet recreated each render with current windowHeight
  useEffect(() => {
    scheduleOnUI(remeasure);
  }, [windowHeight]);
  useKeyboardHandler(
    {
      onStart: (e) => {
        'worklet';
        targetKeyboard.value = e.height;
        remeasure();
      },
      onMove: (e) => {
        'worklet';
        keyboard.value = e.height;
      },
      onInteractive: (e) => {
        'worklet';
        keyboard.value = e.height;
      },
      onEnd: (e) => {
        'worklet';
        keyboard.value = e.height;
        targetKeyboard.value = e.height;
        remeasure();
      },
    },
    [windowHeight, reportRoom],
  );
  const padding = useAnimatedStyle(
    () => ({ paddingBottom: keyboardOverlap(keyboard.value, windowHeight, bottom.value) }),
    [windowHeight],
  );
  const onLayout = (e: LayoutChangeEvent) => {
    scheduleOnUI(remeasure, e.nativeEvent.layout.height);
  };
  return (
    <Reanimated.View ref={ref} style={[style, padding]} onLayout={onLayout}>
      <KeyboardRoomContext.Provider value={room}>{children}</KeyboardRoomContext.Provider>
    </Reanimated.View>
  );
}
