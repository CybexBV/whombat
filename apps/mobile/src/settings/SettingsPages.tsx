/**
 * The pages of You and Skills and prompts on the phone (docs/decisions/settings-pages.md), each a page you scroll under
 * “‹ Settings” and its title: **Profile** — your photo and how Chat settles finished threads; **Notifications** — Do
 * not disturb, quiet hours, previews and push on this phone (on a Whombat); **Look and language** — the theme (System ·
 * Light · Dark, saved to the account) and the language; **Skills and prompts** — a row
 * to the skills and one to your prompts. Advanced's old address opens the Settings list. `SettingsPage` is every
 * page's frame.
 */

import { promptWords, settingsListWords, settingsPageWords } from '@whombat/client';
import { type ReactNode, type RefObject, useEffect } from 'react';
import { ScrollView, View } from 'react-native';
import { useBurrow } from '../data/BurrowProvider';
import { useIsOwner } from '../data/role';
import { useAgentWords } from '../data/useAgent';
import { usePrompts } from '../data/usePrompts';
import { useI18n } from '../i18n';
import { useManaged } from '../managed/context';
import { managedCopy } from '../managed/copy';
import { NotificationsRow } from '../managed/NotificationsRow';
import { Card, LinkRow } from '../managed/ui';
import { useAppNavigation } from '../navigation/hooks';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { BackBar, Screen } from '../ui/headers';
import { KeyboardAvoidingView } from '../ui/keyboard';
import { PlaceCard } from '../ui/place';
import { ThemedRefreshControl } from '../ui/primitives';
import { useBottomRoom } from '../ui/screenBottom';
import { ChatSettleSection } from './ChatSettleSection';
import { LanguageSection } from './LanguageSection';
import { NotificationsSection } from './NotificationsSection';
import { ProfileRow } from './ProfileRow';
import type { SettingsScroll } from './settingsScroll';
import { ThemeRow } from './ThemeRow';

/**
 * A settings page: “‹ Settings” (or the page it goes back to, `back`), its title (25/700), its parts under it; back to
 * the Settings tab without a stack. `scrollEnabled` false holds it still while something on it is dragged; `onRefresh`
 * lets a pull read the page again. A page drawn to a larger title (`titleSize`, a Home box's People at 34) sets it at
 * the page's edge, with its `lead` right under it. `scroll` hands the page's scrolling to a part that opens something
 * in place (`useSettingsScroll`); without it the page scrolls as ever.
 */
export function SettingsPage({
  title,
  titleSize,
  lead,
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
          {children}
        </ScrollView>
      </KeyboardAvoidingView>
    </Screen>
  );
}

/**
 * The parts drawn for a page without the page's side room of their own (the grouped lists of the assistant's parts):
 * they keep their own, so this takes the page's back.
 */
export function Bleed({ children }: { children: ReactNode }) {
  return <View style={{ marginHorizontal: -16, marginBottom: -14 }}>{children}</View>;
}

/** The words of a page, the assistant by its name. */
export function usePageWords() {
  const { rawLocale } = useI18n();
  const words = useAgentWords();
  return settingsPageWords(words.name, rawLocale);
}

/** Profile: who you are and your photo, then CHAT: when finished threads settle by themselves. */
export function SettingsProfileScreen() {
  const { bootstrap, mode } = useBurrow();
  // How Chat settles is the owner's own Chat; a member has only the channels.
  const owner = useIsOwner();
  return (
    <SettingsPage title={usePageWords().profile.title}>
      <ProfileRow me={bootstrap.me} demo={mode === 'fixtures'} />
      {owner ? <ChatSettleSection /> : null}
    </SettingsPage>
  );
}

/**
 * Notifications: Do not disturb and quiet hours where the Whombat keeps them, previews, and push on this phone.
 * Its quiet hours mean alerts only; when the Whombat may restart is Updates'.
 */
export function SettingsNotificationsScreen() {
  const { rawLocale } = useI18n();
  const managed = useManaged();
  return (
    <SettingsPage title={usePageWords().notifications.title}>
      {managed ? <NotificationsSection /> : null}
      {managed ? (
        <NotificationsRow
          push={managed.push}
          label={managedCopy(rawLocale).notifications.onThisPhone}
          community={managed.community}
        />
      ) : null}
    </SettingsPage>
  );
}

/** Look and language: the theme on this phone, then the language the Whombat speaks. */
export function SettingsLookScreen() {
  return (
    <SettingsPage title={usePageWords().look.title}>
      <PlaceCard>
        <ThemeRow first />
      </PlaceCard>
      <LanguageSection />
    </SettingsPage>
  );
}

/** Skills and prompts: what the assistant knows how to do, and your prompts where the Whombat keeps them. */
export function SettingsSkillsScreen() {
  const { rawLocale, tClient } = useI18n();
  const navigation = useAppNavigation();
  const words = useAgentWords();
  const prompts = usePrompts();
  const prompt = promptWords(rawLocale);
  const skills = {
    title: tClient('settings.advanced.skills.title'),
    line: tClient('settings.advanced.skills.line', { Name: words.Name }),
  };
  return (
    <SettingsPage title={usePageWords().skills.title}>
      <Card>
        <LinkRow
          first
          title={skills.title}
          body={skills.line}
          label={`${skills.title}. ${skills.line}`}
          onPress={() => navigation.navigate('Skills')}
        />
        {prompts.shown === false ? null : (
          <LinkRow
            title={prompt.title}
            body={prompt.intro}
            label={`${prompt.title}. ${prompt.intro}`}
            onPress={() => navigation.navigate('SettingsPrompts')}
          />
        )}
      </Card>
    </SettingsPage>
  );
}

/** Advanced's old address: Advanced is gone, its pages are on their topics' pages; the Settings list opens instead. */
export function SettingsAdvancedScreen() {
  const navigation = useAppNavigation();
  useEffect(() => {
    // The tabs are under every page: going to them closes this one.
    navigation.navigate('Tabs', { screen: 'Settings' });
  }, [navigation]);
  return <Screen>{null}</Screen>;
}
