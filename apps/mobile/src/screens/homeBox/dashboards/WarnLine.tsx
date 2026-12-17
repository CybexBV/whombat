import { View } from 'react-native';
import { Text } from '../../../theme/Text';
import { useTheme } from '../../../theme/theme';
import { TriangleAlert } from '../../../ui/icons';

/** A line in the warning's text colour with its triangle: what didn't go. */
export function WarnLine({ text, pad = false }: { text: string; pad?: boolean }) {
  const theme = useTheme();
  return (
    <View
      accessibilityLiveRegion="polite"
      style={{
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: 8,
        paddingHorizontal: pad ? 16 : 0,
        paddingBottom: pad ? 12 : 0,
      }}
    >
      <View style={{ marginTop: 2 }}>
        <TriangleAlert size={15} color={theme.colors.warnText} strokeWidth={1.75} />
      </View>
      <Text size={13} lh={1.45} color={theme.colors.warnText} style={{ flex: 1 }}>
        {text}
      </Text>
    </View>
  );
}
