/**
 * Name ideas under the agent's name on the phone (Whombat agent-looks.md): “Ideas” and a few names that go with its look
 * which none of the person's other Whombats' agents has (`suggestAgentNames`). A tap puts the name in the field; the
 * person still presses Save. Each idea is a button of at least 44dp.
 */
import { View } from 'react-native';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { Touchable } from '../../ui/Touchable';

export function NameIdeas({
  label,
  hint,
  names,
  onPick,
  disabled = false,
}: {
  /** “Ideas”. */
  label: string;
  /** What a tap does, for a screen reader. */
  hint: string;
  names: readonly string[];
  onPick: (name: string) => void;
  disabled?: boolean;
}) {
  const theme = useTheme();
  if (names.length === 0) return null;
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
      <Text size={13} weight={500} color={theme.colors.mut}>
        {label}
      </Text>
      {names.map((name) => (
        <Touchable
          key={name}
          onPress={() => onPick(name)}
          disabled={disabled}
          feedback="wash"
          ringRadius={999}
          accessibilityRole="button"
          accessibilityLabel={name}
          accessibilityHint={hint}
          // 32dp tall, with 6dp above and below it to answer a finger.
          hitSlop={{ top: 6, bottom: 6 }}
          style={{
            height: 32,
            minWidth: 44,
            justifyContent: 'center',
            alignItems: 'center',
            paddingHorizontal: 13,
            borderRadius: 999,
            borderWidth: 1,
            borderColor: theme.colors.line2,
            backgroundColor: theme.colors.sf,
          }}
        >
          <Text size={14} weight={500}>
            {name}
          </Text>
        </Touchable>
      ))}
    </View>
  );
}
