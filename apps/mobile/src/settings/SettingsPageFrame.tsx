/**
 * The frame every settings page shares, Whombat's and Whombat Home's: “‹ Settings” (or the page it goes back to), its
 * title and its parts under it. Apart from the pages themselves so Whombat Home draws it without loading any of
 * Whombat's settings.
 */
import { settingsListWords } from '@whombat/client';
import type { ReactNode, RefObject } from 'react';
import { ScrollView, View } from 'react-native';
import { useI18n } from '../i18n';
import { useAppNavigation } from '../navigation/appNavigation';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { BackBar, Screen } from '../ui/headers';
import { KeyboardAvoidingView } from '../ui/keyboard';
import { ThemedRefreshControl } from '../ui/primitives';
import { useBottomRoom } from '../ui/screenBottom';
import type { SettingsScroll } from './settingsScroll';

/**
 * A settings page: “‹ Settings” (or the page it goes back to, `back`), its title (25/700), its parts under it; back to
 * the Settings tab without a stack. `scrollEnabled` false holds it still while something on it is dragged; `onRefresh`
 * lets a pull read the page again. A page drawn to a larger title (`titleSize`, a Home box's People at 34) sets it at
 * the page's edge, with its `lead` right under it. `scroll` hands the page's scrolling to a part that opens something
 * in place (`useSettingsScroll`); without it the page scrolls as ever. `head` stands in for the title where a page has
 * a top of its own that says its name (a connector's).
 */
export function SettingsPage({
  title,
  titleSize,
  lead,
  head,
  children,
  scrollEnabled = true,
  back,
  onBack,
  refreshing = false,
  onRefresh,
  scroll,
}: {
  title: string;
  titleSize?: number;
  lead?: string;
  head?: ReactNode;
  children: ReactNode;
  scrollEnabled?: boolean;
  back?: string;
  /** Where Back goes when there is no page under this one (a link opened it); the Settings list otherwise. */
  onBack?: () => void;
  refreshing?: boolean;
  onRefresh?: () => void;
  scroll?: SettingsScroll;
}) {
  const { rawLocale } = useI18n();
  const theme = useTheme();
  const bottomRoom = useBottomRoom();
  const navigation = useAppNavigation();
  return (
    <Screen>
      <BackBar
        label={back ?? settingsListWords(rawLocale).back}
        onPress={() =>
          navigation.canGoBack()
            ? navigation.goBack()
            : onBack
              ? onBack()
              : navigation.navigate('Tabs', { screen: 'Settings' })
        }
      />
      {/* A field stays above the keyboard. */}
      <KeyboardAvoidingView style={{ flex: 1 }}>
        <ScrollView
          ref={scroll?.view}
          // React Native's own types call this ref never empty; it is empty until the page is drawn.
          innerViewRef={scroll?.content as RefObject<View> | undefined}
          onScroll={
            scroll
              ? (e) => {
                  scroll.y.current = e.nativeEvent.contentOffset.y;
                }
              : undefined
          }
          scrollEventThrottle={scroll ? 16 : undefined}
          contentContainerStyle={{
            paddingHorizontal: 16,
            paddingTop: 2,
            paddingBottom: 32 + bottomRoom,
            gap: 18,
          }}
          keyboardShouldPersistTaps="handled"
          scrollEnabled={scrollEnabled}
          refreshControl={
            onRefresh ? <ThemedRefreshControl refreshing={refreshing} onRefresh={onRefresh} /> : undefined
          }
        >
          {head ?? (
            <View style={{ gap: 6 }}>
              <Text
                size={titleSize ?? 25}
                weight={700}
                lh={1.15}
                tracking={-0.02}
                accessibilityRole="header"
                style={{ paddingHorizontal: titleSize ? 0 : 6 }}
              >
                {title}
              </Text>
              {lead ? (
                <Text size={15.5} lh={1.45} color={theme.colors.mut}>
                  {lead}
                </Text>
              ) : null}
            </View>
          )}
          {children}
        </ScrollView>
      </KeyboardAvoidingView>
    </Screen>
  );
}
