/**
 * Small parts the phone's online accounts and their sign-in share (`OnlineAccountsPart.tsx`, `OnlineSignInPart.tsx`):
 * a note with its icon, plain or a warning, drawn in the theme's tokens.
 */
import { View } from 'react-native';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { tint } from '../ui/glanceColors';
import type { LucideIcon } from '../ui/icons';

export function Note({
  children,
  icon: Glyph,
  tone,
  testID,
}: {
  children: string;
  icon: LucideIcon;
  tone?: 'warn';
  testID?: string;
}) {
  const theme = useTheme();
  const warn = tone === 'warn';
  return (
    <View
      testID={testID}
      style={{
        flexDirection: 'row',
        gap: 10,
        padding: 12,
        borderRadius: 12,
        backgroundColor: warn ? tint(theme.colors.warn, 0.1) : theme.colors.sf2,
      }}
    >
      <Glyph
        size={16}
        color={warn ? theme.colors.warnText : theme.colors.mut}
        strokeWidth={1.75}
        style={{ marginTop: 1 }}
      />
      <Text size={13.5} lh={1.45} color={theme.colors.ink2} style={{ flex: 1 }}>
        {children}
      </Text>
    </View>
  );
}
