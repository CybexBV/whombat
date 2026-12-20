import { View } from 'react-native';
import type { WhombatSource } from '../../all/inboxSources';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { WhombatMark } from '../../ui/WhombatMark';

/** Leave room for the rest of the line even when a Whombat has a long name. */
export function WhombatTag({ source, inline = false }: { source: WhombatSource; inline?: boolean }) {
  const { colors } = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, maxWidth: inline ? '45%' : '100%' }}>
      <WhombatMark {...source} size={16} />
      <Text size={12.5} color={colors.mut} numberOfLines={1} style={{ flexShrink: 1 }}>
        {source.name}
      </Text>
    </View>
  );
}
