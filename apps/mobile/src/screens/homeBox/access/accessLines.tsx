/** A door's plain lines on the phone: a notice, what went wrong, and a quiet explanation. */
import type { ReactNode } from 'react';
import { View } from 'react-native';
import { Text } from '../../../theme/Text';
import { useTheme } from '../../../theme/theme';
import { Info, TriangleAlert } from '../../../ui/icons';

export function AccessNote({ children, testID }: { children: ReactNode; testID?: string }) {
  const theme = useTheme();
  return (
    <View
      testID={testID}
      style={{
        flexDirection: 'row',
        gap: 10,
        padding: 12,
        marginTop: 12,
        borderRadius: 12,
        backgroundColor: theme.colors.sf2,
      }}
    >
      <Info size={16} color={theme.colors.mut} strokeWidth={1.75} style={{ marginTop: 2 }} />
      <Text size={13.5} lh={1.45} color={theme.colors.ink2} style={{ flex: 1 }}>
        {children}
      </Text>
    </View>
  );
}

export function AccessProblem({ text }: { text: string | null | undefined }) {
  const theme = useTheme();
  if (!text) return null;
  return (
    <View style={{ flexDirection: 'row', gap: 8, marginTop: 10 }} testID="access-problem">
      <TriangleAlert size={16} color={theme.colors.warnText} strokeWidth={1.9} style={{ marginTop: 2 }} />
      <Text
        size={14}
        lh={1.45}
        color={theme.colors.warnText}
        accessibilityRole="alert"
        accessibilityLiveRegion="assertive"
        style={{ flex: 1 }}
      >
        {text}
      </Text>
    </View>
  );
}

export function AccessQuiet({ children }: { children: string }) {
  const theme = useTheme();
  return (
    <Text size={13} lh={1.45} color={theme.colors.mut}>
      {children}
    </Text>
  );
}
