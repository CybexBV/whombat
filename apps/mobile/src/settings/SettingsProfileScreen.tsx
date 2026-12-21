/**
 * Settings → Profile on the phone (docs/decisions/settings-pages.md): who you are, with Edit for your name and photo,
 * then PREFERENCES — the language and the theme, each a row you tap to change (Look and language's own address still
 * opens them as they were) — and how Chat settles finished threads. A module of its own because its photo row loads the
 * photo picker and its rows iOS's own menus, which only Whombat's build has: the settings modules Whombat Home shares
 * (`SettingsPages.tsx`, `SettingsPageFrame.tsx`) never reach it.
 */
import { useVoice } from '@whombat/client/voice/react';
import { resolveLanguage } from '@whombat/core/i18n';
import { useState } from 'react';
import { Alert, View } from 'react-native';
import { useBurrow } from '../data/BurrowProvider';
import { useIsOwner } from '../data/role';
import { useI18n, useMobileT } from '../i18n';
import { MOBILE_LANGUAGES } from '../i18n/locale';
import { useLocaleNeedsUpdate, useSaveLocale } from '../i18n/provider';
import { themePreferences, toThemePreference } from '../theme/preference';
import { Text } from '../theme/Text';
import { useTheme, useThemeContext } from '../theme/theme';
import { Globe, Moon, Smartphone, Sun } from '../ui/icons';
import { PlaceCard } from '../ui/place';
import { SectionLabel } from '../ui/primitives';
import { useVoiceApi } from '../voice/useVoiceApi';
import { useSetTheme } from './accountTheme';
import { ChatSettleSection } from './ChatSettleSection';
import { ChoiceRow } from './ChoiceRow';
import { settingsText } from './list';
import { ProfileRow } from './ProfileRow';
import { SettingsPage } from './SettingsPageFrame';
import { usePageWords } from './SettingsPages';

/** Profile: who you are, PREFERENCES, then CHAT: when finished threads settle by themselves. */
export function SettingsProfileScreen() {
  const { t } = useMobileT();
  const { bootstrap, mode } = useBurrow();
  // How Chat settles is the owner's own Chat; a member has only the channels.
  const owner = useIsOwner();
  return (
    <SettingsPage title={usePageWords().profile.title}>
      <ProfileRow me={bootstrap.me} demo={mode === 'fixtures'} />
      <View>
        <SectionLabel>{t('settings3.profile.preferences').toUpperCase()}</SectionLabel>
        <Preferences />
      </View>
      {owner ? <ChatSettleSection /> : null}
    </SettingsPage>
  );
}

/** The language (where this phone can save it) and the theme, saved to the account. */
function Preferences() {
  const { language, rawLocale, tClient } = useI18n();
  const { t } = useMobileT();
  const theme = useTheme();
  const saveLocale = useSaveLocale();
  const needsUpdate = useLocaleNeedsUpdate();
  const voice = useVoice(useVoiceApi());
  const { preference } = useThemeContext();
  const setTheme = useSetTheme();
  const [busy, setBusy] = useState(false);
  const [pickedDutch, setPickedDutch] = useState(false);
  const languageTitle = tClient('settings.language.title');

  const chooseLanguage = async (next: string) => {
    if (!saveLocale || busy || resolveLanguage(next) === language) return;
    setBusy(true);
    try {
      await saveLocale(next);
      setPickedDutch(resolveLanguage(next) === 'nl');
    } catch {
      Alert.alert(languageTitle, t('language.saveFailed'));
    } finally {
      setBusy(false);
    }
  };
  const ThemeIcon = preference === 'light' ? Sun : preference === 'dark' ? Moon : Smartphone;
  return (
    <View style={{ gap: 8 }}>
      <PlaceCard>
        {saveLocale ? (
          <ChoiceRow
            first
            icon={Globe}
            title={languageTitle}
            options={MOBILE_LANGUAGES.map((l) => ({ id: l.value, label: l.title }))}
            value={language === 'nl' ? 'nl-NL' : 'en-GB'}
            onPick={(id) => void chooseLanguage(id)}
            disabled={busy}
          />
        ) : null}
        <ChoiceRow
          first={!saveLocale}
          icon={ThemeIcon}
          title={settingsText(rawLocale).theme}
          options={themePreferences(rawLocale).map((o) => ({ id: o.value, label: o.label }))}
          value={preference}
          onPick={(id) => setTheme(toThemePreference(id))}
        />
      </PlaceCard>
      {!saveLocale && needsUpdate ? (
        <Text size={13} color={theme.colors.mut} style={{ paddingHorizontal: 6 }}>
          {t('language.needsUpdate')}
        </Text>
      ) : null}
      {pickedDutch && language === 'nl' && voice.data?.available && voice.data.dutchVoice?.on === false ? (
        <Text size={13} color={theme.colors.mut} style={{ paddingHorizontal: 6 }}>
          {t('language.dutchVoiceHint')}
        </Text>
      ) : null}
    </View>
  );
}
