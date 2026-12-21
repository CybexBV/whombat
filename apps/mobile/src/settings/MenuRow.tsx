/** The Settings list's rows (the owner's and a member's) and its theme button, as the reference's phone list has them. */
import { View } from 'react-native';
import { useMobileT } from '../i18n';
import { dotColor } from '../managed/ui';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { ChevronRight, type LucideIcon, Moon, Sun } from '../ui/icons';
import { SHELL_TARGET } from '../ui/places';
import { Touchable } from '../ui/Touchable';
import { useSetTheme } from './accountTheme';
import type { SettingsTone } from './list';

/** A page of the menu: its icon and its name, and a chevron; 48 tall, as the reference's phone list. */
export function MenuRow({
  icon: Icon,
  title,
  label,
  tone = null,
  first,
  selected = false,
  onPress,
}: {
  icon: LucideIcon;
  title: string;
  /** What VoiceOver and TalkBack read; the title when not given. */
  label?: string;
  /** Something on the page isn't fine. */
  tone?: SettingsTone | null;
  first: boolean;
  selected?: boolean;
  onPress: () => void;
}) {
  const theme = useTheme();
  return (
    <Touchable
      accessibilityRole="button"
      accessibilityLabel={label ?? title}
      accessibilityState={{ selected }}
      feedback="wash"
      onPress={onPress}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
        minHeight: 48,
        paddingVertical: 10,
        paddingHorizontal: 14,
        borderTopWidth: first ? 0 : 1,
        borderTopColor: theme.colors.line,
        backgroundColor: selected ? theme.colors.sel : 'transparent',
      }}
    >
      <Icon size={19} color={theme.colors.mut} strokeWidth={1.75} />
      <Text size={16} weight={500} style={{ flex: 1, minWidth: 0 }}>
        {title}
      </Text>
      {tone ? (
        // Something on the page isn't fine: the row says so with its dot, as the list above says what.
        <View
          style={{
            width: 8,
            height: 8,
            borderRadius: 4,
            backgroundColor: dotColor(theme, tone),
          }}
        />
      ) : null}
      <ChevronRight size={16} color={theme.colors.mut} />
    </Touchable>
  );
}

/** Light or dark at the top of the list, one tap, saved to the account like the theme on Profile. */
export function ThemeButton() {
  const { t } = useMobileT();
  const theme = useTheme();
  const setTheme = useSetTheme();
  const dark = theme.name === 'dark';
  const label = t(dark ? 'settings3.list.light' : 'settings3.list.dark');
  const Icon = dark ? Sun : Moon;
  return (
    <Touchable
      onPress={() => setTheme(dark ? 'light' : 'dark')}
      feedback="wash"
      ringRadius={SHELL_TARGET / 2}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={{
        width: SHELL_TARGET,
        height: SHELL_TARGET,
        borderRadius: SHELL_TARGET / 2,
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <Icon size={20} color={theme.colors.mut} strokeWidth={1.75} />
    </Touchable>
  );
}
