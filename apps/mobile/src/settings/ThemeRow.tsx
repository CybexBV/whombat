/**
 * The theme on Look and language: Light · Dark · Auto, as on the web, one tap, saved to the account. The word
 * stays whole; the switch takes the rest.
 */
import { View } from 'react-native';
import { useI18n } from '../i18n';
import { type ThemePreference, themePreferences } from '../theme/preference';
import { Text } from '../theme/Text';
import { useTheme, useThemeContext } from '../theme/theme';
import { Contrast, type LucideIcon, Moon, Smartphone, Sun } from '../ui/icons';
import { Segmented } from '../ui/Segmented';
import { useSetTheme } from './accountTheme';
import { settingsText } from './list';

/** The row's leading slot, as the Settings rows have it. */
const LEADING = { width: 24, alignItems: 'center', justifyContent: 'center' } as const;

/** Each theme's icon, as the web's menu has them: the sun, the moon, and the phone that Auto follows. */
const THEME_ICONS: Record<ThemePreference, LucideIcon> = { light: Sun, dark: Moon, system: Smartphone };

export function ThemeRow({ first }: { first: boolean }) {
  const { displayLanguage, rawLocale } = useI18n();
  const settingsTextHere = settingsText(rawLocale);
  const options = themePreferences(rawLocale).map((option) => ({
    ...option,
    icon: THEME_ICONS[option.value],
  }));
  const wideLabels = displayLanguage !== 'en';

  const theme = useTheme();
  const { preference } = useThemeContext();
  const setTheme = useSetTheme();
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
      <View style={LEADING}>
        <Contrast size={20} color={theme.colors.ink2} />
      </View>
      <Text size={16} weight={600} style={{ flexShrink: 0 }}>
        {settingsTextHere.theme}
      </Text>
      <View
        style={{ flex: 1, minWidth: 180, flexBasis: wideLabels ? 270 : undefined, alignItems: 'flex-end' }}
      >
        <View style={{ width: '100%', maxWidth: wideLabels ? 270 : 216 }}>
          <Segmented
            options={options}
            value={preference}
            onChange={setTheme}
            label={settingsTextHere.theme}
            fit={wideLabels}
          />
        </View>
      </View>
    </View>
  );
}
