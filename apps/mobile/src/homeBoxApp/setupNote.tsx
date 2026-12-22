/** A form's note, in a file of its own so a card that shows one doesn't load the move's screens with it. */
import { useEffect } from 'react';
import { AccessibilityInfo, Platform, View } from 'react-native';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { tint } from '../ui/glanceColors';
import { History, TriangleAlert } from '../ui/icons';

/**
 * A quiet note, or a warning one. A `live` note is what a change came to: a screen reader says it as it appears
 * (TalkBack through the live region, VoiceOver through an announcement), once per text.
 */
export function Note({
  children,
  warn = false,
  live = false,
  testID,
}: {
  children: string;
  warn?: boolean;
  live?: boolean;
  testID?: string;
}) {
  const theme = useTheme();
  const Glyph = warn ? TriangleAlert : History;
  useEffect(() => {
    if (live && children && Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(children);
  }, [live, children]);
  return (
    <View
      testID={testID}
      {...(live ? { accessibilityLiveRegion: 'polite' as const } : {})}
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
