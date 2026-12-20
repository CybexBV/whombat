import { type ReactNode, useEffect, useState } from 'react';
import { Animated, I18nManager, Modal, Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '../theme/theme';
import { useReducedMotion } from '../ui/chat';
import { screenTopRoom } from '../ui/insets';
import { usePageFrame } from '../ui/screenShape';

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
  const [closing, setClosing] = useState(false);
  useEffect(() => {
    if (reduced) {
      if (closing) onDismiss();
      else progress.setValue(1);
      return;
    }
    Animated.timing(progress, {
      toValue: closing ? 0 : 1,
      duration: closing ? 170 : 220,
      useNativeDriver: true,
    }).start(({ finished }) => {
      if (closing && finished) onDismiss();
    });
    return () => progress.stopAnimation();
  }, [closing, onDismiss, progress, reduced]);
  const close = () => setClosing(true);
  const travel = width + page.left;
  const slide = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [I18nManager.isRTL ? travel : -travel, 0],
  });
  return (
    <Modal
      transparent
      animationType="none"
      onShow={onShown}
      onRequestClose={close}
      statusBarTranslucent
      navigationBarTranslucent
    >
      <SafeAreaProvider style={{ flex: 1 }}>
        <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: colors.ov, opacity: progress }]}>
          <Pressable accessible={false} onPress={close} style={StyleSheet.absoluteFill} />
        </Animated.View>
        <Animated.View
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
