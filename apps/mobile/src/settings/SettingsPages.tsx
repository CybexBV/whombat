/**
 * The pages of You and Skills and prompts on the phone (docs/decisions/settings-pages.md), each a page you scroll under
 * “‹ Settings” and its title: **Profile** (`SettingsProfileScreen.tsx`) — your photo and how Chat settles finished
 * threads; **Notifications** — Do not disturb, quiet hours, previews and push on this phone (on a Whombat); **Look and
 * language** — the theme (System · Light · Dark, saved to the account) and the language; **Skills and prompts** — a row
 * to the skills and one to your prompts. Advanced's old address opens the Settings list. `SettingsPage`
 * (`SettingsPageFrame.tsx`) is every page's frame. Whombat Home's pages share this module, so nothing here loads a
 * native module only Whombat's build has (Profile's photo picker has its own module).
 */

import { type RouteProp, useRoute } from '@react-navigation/native';
import { promptWords, settingsPageWords } from '@whombat/client';
import { type ReactNode, useEffect } from 'react';
import { View } from 'react-native';
import { useAgentWords } from '../data/useAgent';
import { usePrompts } from '../data/usePrompts';
import { useI18n } from '../i18n';
import { useManaged } from '../managed/context';
import { managedCopy } from '../managed/copy';
import { NotificationsRow } from '../managed/NotificationsRow';
import { Card, LinkRow } from '../managed/ui';
import { useAppNavigation } from '../navigation/hooks';
import type { RootStackParamList } from '../navigation/routes';
import { Screen } from '../ui/headers';
import { PlaceCard } from '../ui/place';
import { LanguageSection } from './LanguageSection';
import { NotificationsSection } from './NotificationsSection';
import { SettingsPage } from './SettingsPageFrame';
import { ThemeRow } from './ThemeRow';

export { SettingsPage };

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

/**
 * Notifications: Do not disturb and quiet hours where the Whombat keeps them, previews, and push on this phone.
 * Its quiet hours mean alerts only; when the Whombat may restart is Updates'.
 */
export function SettingsNotificationsScreen() {
  const route = useRoute<RouteProp<RootStackParamList, 'SettingsNotifications'>>();
  const { rawLocale } = useI18n();
  const managed = useManaged();
  return (
    <SettingsPage title={usePageWords().notifications.title}>
      {managed ? <NotificationsSection initiallyOpen={route.params?.quiet === true} /> : null}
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
