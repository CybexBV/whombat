/**
 * The green mono tag (“RECOMMENDED”) shared by backup overview cards and recovery kit choices.
 * Kept in its own leaf module so `KitWays` does not pull Whombat's full backup places into Home.
 */
import { View } from 'react-native';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { tint } from '../ui/glanceColors';

/** The green mono tag (“RECOMMENDED”). */
export function Tag({ text }: { text: string }) {
  const theme = useTheme();
  return (
    <View
      style={{
        borderRadius: 999,
        paddingVertical: 2,
        paddingHorizontal: 8,
        backgroundColor: tint(theme.colors.ok, 0.14),
      }}
    >
      <Text size={10.5} weight={500} mono tracking={0.05} color={theme.colors.okText}>
        {text}
      </Text>
    </View>
  );
}
