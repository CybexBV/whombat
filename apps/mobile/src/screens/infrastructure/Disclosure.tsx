import { type ReactNode, useState } from 'react';
import { View } from 'react-native';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { ChevronDown, ChevronUp } from '../../ui/icons';
import { StatusMark } from '../../ui/statusMark';
import { Touchable } from '../../ui/Touchable';

/** One full-width target. Keep the name with the action when a screen reader lists all buttons. */
export function Disclosure({
  label,
  context,
  less,
  warning,
  children,
}: {
  label: string;
  context: string;
  less?: string;
  warning?: boolean;
  children: ReactNode;
}) {
  const theme = useTheme();
  const [expanded, setExpanded] = useState(false);
  const title = expanded && less ? less : label;
  const Chevron = expanded ? ChevronUp : ChevronDown;
  const color = warning ? theme.colors.warnText : theme.colors.brand;
  return (
    <View>
      <Touchable
        onPress={() => setExpanded(!expanded)}
        accessibilityState={{ expanded }}
        accessibilityLabel={`${title}, ${context}`}
        style={{ flexDirection: 'row', alignItems: 'center', minHeight: 44, gap: 9 }}
        feedback="wash"
        ringRadius={10}
      >
        {warning ? <StatusMark level="needsLook" /> : null}
        <Text size={14.5} weight={500} lh={1.4} style={{ flex: 1, paddingVertical: 6 }} color={color}>
          {title}
        </Text>
        <Chevron size={18} color={color} />
      </Touchable>
      {expanded ? children : null}
    </View>
  );
}
