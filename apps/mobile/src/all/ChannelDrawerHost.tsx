import { type ReactNode, useEffect, useState } from 'react';
import {
  BackHandler,
  I18nManager,
  Platform,
  Pressable,
  StyleSheet,
  useWindowDimensions,
  View,
} from 'react-native';
import Reanimated, { FadeIn, FadeOut } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ScreenStack, ScreenStackItem } from 'react-native-screens';
import { useTheme } from '../theme/theme';
import { screenTopRoom } from '../ui/insets';
import { usePageFrame } from '../ui/screenShape';
import { useReducedMotion } from '../ui/useReducedMotion';
import { type Drawer, DrawerHost } from './ChatNavigationDrawer';

const header = { hidden: true };
const dim = FadeIn.duration(220);
const clear = FadeOut.duration(180);

/** A separate native stack the width of the menu keeps the Chat list and tabs still beneath it. */
export function ChannelDrawerHost({ children }: { children: ReactNode }) {
  const [drawer, present] = useState<Drawer | null>(null);
  return (
    <DrawerHost.Provider value={present}>
      <View
        style={{ flex: 1 }}
        accessibilityElementsHidden={!!drawer}
        importantForAccessibility={drawer ? 'no-hide-descendants' : 'auto'}
      >
        {children}
      </View>
      <DrawerStack drawer={drawer} />
    </DrawerHost.Provider>
  );
}

function DrawerStack({ drawer }: { drawer: Drawer | null }) {
  const { colors } = useTheme();
  const page = usePageFrame('list');
  const window = useWindowDimensions();
  const width = Math.min(360, page.right - page.left || window.width, window.width - 48);
  const insets = useSafeAreaInsets();
  const reduced = useReducedMotion();
  const dismiss = drawer?.onDismiss;
  useEffect(() => {
    if (!dismiss) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      dismiss();
      return true;
    });
    return () => sub.remove();
  }, [dismiss]);
  // iOS mirrors the push itself. Android names the physical edge.
  const slide = Platform.OS === 'android' && I18nManager.isRTL ? 'slide_from_right' : 'slide_from_left';
  return (
    <View
      style={StyleSheet.absoluteFill}
      pointerEvents={drawer ? 'auto' : 'none'}
      accessibilityViewIsModal={!!drawer}
      accessibilityElementsHidden={!drawer}
      importantForAccessibility={drawer ? 'auto' : 'no-hide-descendants'}
    >
      {drawer ? (
        <Reanimated.View
          entering={reduced ? undefined : dim}
          exiting={reduced ? undefined : clear}
          style={[StyleSheet.absoluteFill, { backgroundColor: colors.ov }]}
        >
          <Pressable accessible={false} onPress={dismiss} style={StyleSheet.absoluteFill} />
        </Reanimated.View>
      ) : null}
      {/* The transparent first screen is already in place when the person taps. Only the second screen moves. */}
      <ScreenStack style={{ position: 'absolute', top: 0, bottom: 0, left: page.left, width }}>
        <ScreenStackItem
          screenId="channels-base"
          style={StyleSheet.absoluteFill}
          activityState={2}
          headerConfig={header}
          stackPresentation="push"
        />
        {drawer ? (
          <ScreenStackItem
            screenId="channels"
            style={StyleSheet.absoluteFill}
            activityState={2}
            headerConfig={header}
            stackPresentation="push"
            stackAnimation={reduced ? 'none' : slide}
            nativeBackButtonDismissalEnabled={false}
            onHeaderBackButtonClicked={dismiss}
            onAppear={drawer.onShown}
            onDismissed={dismiss}
          >
            <View
              onAccessibilityEscape={dismiss}
              style={{ flex: 1, backgroundColor: colors.side, paddingTop: screenTopRoom(insets.top) }}
            >
              {drawer.content}
            </View>
          </ScreenStackItem>
        ) : null}
      </ScreenStack>
    </View>
  );
}
