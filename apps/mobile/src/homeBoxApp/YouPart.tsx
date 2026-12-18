/**
 * You, in a home's Settings on the phone (docs/decisions/multi-box.md): what is the person's and not the home's, always
 * there, also for someone with only homes: the theme and the language on this phone, their account (the Account screen:
 * email, your passkey, Whombat Link without prices on an iPhone) and signing out; signed out, signing in.
 */
import { accountPageWords } from '@whombat/client/managed';
import { View } from 'react-native';
import { useI18n } from '../i18n';
import { boxLocale, MOBILE_LANGUAGES } from '../i18n/locale';
import { usePhoneFrame } from '../managed/phoneFrame';
import { Card, LinkRow, Row } from '../managed/ui';
import { useAppNavigation } from '../navigation/appNavigation';
import { useSignOut } from '../settings/useSignOut';
import { type ThemePreference, themePreferences } from '../theme/preference';
import { Text } from '../theme/Text';
import { useTheme, useThemeContext } from '../theme/theme';
import { Contrast, Globe, type LucideIcon, Moon, Smartphone, Sun, User } from '../ui/icons';
import { Button } from '../ui/primitives';
import { Segmented } from '../ui/Segmented';
import { useHomeLanguage } from './homeLanguage';

const THEME_ICONS: Record<ThemePreference, LucideIcon> = { light: Sun, dark: Moon, system: Smartphone };

export function HomeYouPart() {
  const { rawLocale } = useI18n();
  const words = accountPageWords(rawLocale).screen;
  const frame = usePhoneFrame();
  const account = frame?.account ?? null;
  const navigation = useAppNavigation();
  const signOut = useSignOut(account ? account.signOut : null, rawLocale);
  return (
    <Card label={words.you}>
      <ChoiceRow first icon={Contrast} title={words.theme}>
        <ThemeChoice label={words.theme} />
      </ChoiceRow>
      <LanguageRow title={words.language} />
      {account ? (
        <LinkRow
          icon={User}
          title={words.row}
          body={words.rowMeta}
          label={words.row}
          onPress={() => navigation.navigate('Account')}
        />
      ) : frame?.onSignIn ? (
        <LinkRow
          icon={User}
          title={accountPageWords(rawLocale).frame.signIn}
          label={accountPageWords(rawLocale).frame.signIn}
          onPress={frame.onSignIn}
        />
      ) : null}
      {account ? (
        <Row
          title={words.signOut}
          body={words.signOutMeta}
          action={
            <Button
              label={words.signOut}
              variant="secondary"
              size="md"
              busy={signOut.busy}
              onPress={signOut.ask}
            />
          }
        />
      ) : null}
    </Card>
  );
}

/** A row with its word and a choice beside it, as Look and language has the theme. */
function ChoiceRow({
  first = false,
  icon: Icon,
  title,
  children,
}: {
  first?: boolean;
  icon: LucideIcon;
  title: string;
  children: React.ReactNode;
}) {
  const theme = useTheme();
  return (
    <View
      style={{
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: 14,
        minHeight: 64,
        paddingVertical: 10,
        paddingHorizontal: 16,
        borderTopWidth: first ? 0 : 1,
        borderTopColor: theme.colors.line,
      }}
    >
      <View style={{ width: 24, alignItems: 'center', justifyContent: 'center' }}>
        <Icon size={20} color={theme.colors.ink2} />
      </View>
      <Text size={16} weight={600} style={{ flexShrink: 0 }}>
        {title}
      </Text>
      <View style={{ flex: 1, minWidth: 180, alignItems: 'flex-end' }}>
        <View style={{ width: '100%', maxWidth: 270 }}>{children}</View>
      </View>
    </View>
  );
}

/** Light · Dark · Auto on this phone: the app's own theme, as everywhere the person has no Whombat to keep it. */
function ThemeChoice({ label }: { label: string }) {
  const { rawLocale } = useI18n();
  const { preference, setPreference } = useThemeContext();
  const options = themePreferences(rawLocale).map((option) => ({
    ...option,
    icon: THEME_ICONS[option.value],
  }));
  return <Segmented options={options} value={preference} onChange={setPreference} label={label} fit />;
}

/** English · Nederlands, each in its own language, for the home's pages on this phone. */
function LanguageRow({ title }: { title: string }) {
  const language = useHomeLanguage();
  if (!language) return null;
  const value = boxLocale(language.locale);
  return (
    <ChoiceRow icon={Globe} title={title}>
      <Segmented
        options={MOBILE_LANGUAGES.map((l) => ({ value: l.value, label: l.title }))}
        value={MOBILE_LANGUAGES.some((l) => l.value === value) ? value : MOBILE_LANGUAGES[0].value}
        onChange={(tag: string) => language.set(tag)}
        label={title}
        fit
      />
    </ChoiceRow>
  );
}
