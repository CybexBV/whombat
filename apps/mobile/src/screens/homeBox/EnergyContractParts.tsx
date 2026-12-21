import { Switch, View } from 'react-native';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { ChevronRight } from '../../ui/icons';
import { switchColors } from '../../ui/switchColors';
import { Touchable } from '../../ui/Touchable';

export function Choice({
  label,
  note,
  value,
  disabled,
  onChange,
}: {
  label: string;
  note?: string | null;
  value: boolean;
  disabled: boolean;
  onChange: (value: boolean) => void;
}) {
  const theme = useTheme();
  return (
    <View style={{ gap: 2 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 48 }}>
        <Text weight={600} style={{ flex: 1 }}>
          {label}
        </Text>
        <Switch
          value={value}
          onValueChange={onChange}
          disabled={disabled}
          accessibilityLabel={label}
          accessibilityHint={note ?? undefined}
          {...switchColors(theme, value)}
          style={{ minHeight: 44 }}
        />
      </View>
      {note ? <Note text={note} /> : null}
    </View>
  );
}

export function Note({ text }: { text: string }) {
  const theme = useTheme();
  return (
    <Text size={13.5} lh={1.45} color={theme.colors.mut}>
      {text}
    </Text>
  );
}

/** A plan in the supplier list or a saved entry in the contract history. */
export function ContractRow({
  title,
  subtitle,
  active,
  first,
  label,
  disabled,
  onPress,
}: {
  title: string;
  subtitle: string;
  active?: string | null;
  first: boolean;
  label?: string;
  disabled: boolean;
  onPress: () => void;
}) {
  const theme = useTheme();
  return (
    <Touchable
      feedback="wash"
      accessibilityLabel={label ?? `${title} · ${subtitle}`}
      disabled={disabled}
      onPress={onPress}
      style={{
        minHeight: 48,
        padding: 14,
        gap: 8,
        flexDirection: 'row',
        alignItems: 'center',
        borderTopColor: theme.colors.line,
        borderTopWidth: first ? 0 : 1,
        opacity: disabled ? 0.45 : 1,
      }}
    >
      <View style={{ flex: 1, gap: 4 }}>
        <Text weight={600}>{title}</Text>
        <Note text={subtitle} />
        {active ? (
          <Text size={13} weight={600} color={theme.colors.okText}>
            {active}
          </Text>
        ) : null}
      </View>
      <ChevronRight size={18} color={theme.colors.mut} />
    </Touchable>
  );
}
