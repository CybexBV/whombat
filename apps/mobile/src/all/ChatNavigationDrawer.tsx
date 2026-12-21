import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  Easing,
  I18nManager,
  Modal,
  Pressable,
  StyleSheet,
  useWindowDimensions,
  View,
} from 'react-native';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '../theme/theme';
import { screenTopRoom } from '../ui/insets';
import { usePageFrame } from '../ui/screenShape';
import { useReducedMotion } from '../ui/useReducedMotion';

/** A native modal keeps the screen reader inside the drawer and takes Android Back before the room does. */
export function ChannelDrawer({
  onDismiss,
  onShown,
  children,
}: {
  onDismiss(): void;
  onShown(): void;
  children(close: () => void): ReactNode;
}) {
  const { colors, shadows } = useTheme();
  const page = usePageFrame();
  const window = useWindowDimensions();
  const width = Math.min(360, page.right - page.left || window.width, window.width - 48);
  const reduced = useReducedMotion();
  const [progress] = useState(() => new Animated.Value(reduced ? 1 : 0));
  // The modal and its contents can arrive in either order. Starting at mount spends the
  // first frames drawing the rows offscreen, so the drawer first appears partway across.
  const ready = useRef({ shown: false, laidOut: false, started: false, closing: false });
  const reveal = (event: 'shown' | 'laidOut') => {
    const state = ready.current;
    state[event] = true;
    if (!state.shown || !state.laidOut || state.started || state.closing) return;
    state.started = true;
    if (!reduced) {
      Animated.timing(progress, {
        toValue: 1,
        duration: 240,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }).start();
    }
    onShown();
  };
  useEffect(() => {
    if (reduced && !ready.current.closing) progress.setValue(1);
  }, [progress, reduced]);
  useEffect(() => () => progress.stopAnimation(), [progress]);
  const close = () => {
    if (ready.current.closing) return;
    ready.current.closing = true;
    if (reduced || !ready.current.started) return onDismiss();
    Animated.timing(progress, {
      toValue: 0,
      duration: 170,
      useNativeDriver: true,
    }).start(({ finished }) => {
      if (finished) onDismiss();
    });
  };
  const travel = width + page.left;
  const slide = useMemo(
    () =>
      progress.interpolate({
        inputRange: [0, 1],
        outputRange: [I18nManager.isRTL ? travel : -travel, 0],
      }),
    [progress, travel],
  );
  return (
    <Modal
      transparent
      animationType="none"
      hardwareAccelerated
      onShow={() => reveal('shown')}
      onRequestClose={close}
      statusBarTranslucent
      navigationBarTranslucent
    >
      <SafeAreaProvider style={{ flex: 1 }}>
        <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: colors.ov, opacity: progress }]}>
          <Pressable accessible={false} onPress={close} style={StyleSheet.absoluteFill} />
        </Animated.View>
        <Animated.View
          onLayout={() => reveal('laidOut')}
          accessibilityViewIsModal
          onAccessibilityEscape={close}
          style={{
            width,
            marginLeft: page.left,
            flex: 1,
            backgroundColor: colors.side,
            boxShadow: shadows.pane.boxShadow,
            transform: [{ translateX: slide }],
          }}
        >
          <DrawerBody>{children(close)}</DrawerBody>
        </Animated.View>
      </SafeAreaProvider>
    </Modal>
  );
}

function DrawerBody({ children }: { children: ReactNode }) {
  const insets = useSafeAreaInsets();
  return <View style={{ flex: 1, paddingTop: screenTopRoom(insets.top) }}>{children}</View>;
}
