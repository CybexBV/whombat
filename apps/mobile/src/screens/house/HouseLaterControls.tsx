/** The small controls the House's later settings (alarm, scenes, spot, alerts) are built from. */
import { Platform, ScrollView, Switch, View } from 'react-native';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { Minus, Plus } from '../../ui/icons';
import { switchColors } from '../../ui/switchColors';
import { Touchable } from '../../ui/Touchable';

export function OnOff({ on, label, onChange }: { on: boolean; label: string; onChange: () => void }) {
  const theme = useTheme();
  return (
    <View style={{ minHeight: 44, justifyContent: 'center' }}>
      <Switch
        // iOS draws its switch at the top of a taller frame: the 44dp box around it centres it there.
        style={Platform.OS === 'android' ? { minHeight: 44 } : undefined}
        value={on}
        accessibilityLabel={label}
        onValueChange={onChange}
        {...switchColors(theme, on)}
      />
    </View>
  );
}

/** A small button that stays pressed, for choices where more than one can be on (an alarm's modes). */
export function Toggle({
  label,
  on,
  onPress,
  accessibilityLabel,
}: {
  label: string;
  on: boolean;
  onPress: () => void;
  accessibilityLabel?: string;
}) {
  const theme = useTheme();
  return (
    <Touchable
      onPress={onPress}
      feedback={on ? 'fade' : 'wash'}
      ringRadius={10}
      accessibilityRole="checkbox"
      accessibilityState={{ checked: on }}
      accessibilityLabel={accessibilityLabel ?? label}
      style={{
        minHeight: 44,
        minWidth: 44,
        paddingHorizontal: 12,
        borderRadius: 10,
        borderWidth: 1,
        borderColor: on ? theme.colors.btn : theme.colors.line2,
        backgroundColor: on ? theme.colors.btn : theme.colors.sf,
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <Text size={13.5} weight={on ? 600 : 500} color={on ? theme.colors.btnfg : theme.colors.ink2}>
        {label}
      </Text>
    </Touchable>
  );
}

/** One choice out of many that may not fit a segmented control (the house's rooms), scrolled sideways. */
export function ChoiceRow<T extends string>({
  options,
  value,
  label,
  onChange,
}: {
  options: readonly { value: T; label: string }[];
  value: T;
  label: string;
  onChange: (value: T) => void;
}) {
  const theme = useTheme();
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      accessibilityRole="radiogroup"
      accessibilityLabel={label}
      contentContainerStyle={{ gap: 6 }}
    >
      {options.map((o) => {
        const on = o.value === value;
        return (
          <Touchable
            key={o.value}
            onPress={() => onChange(o.value)}
            feedback={on ? 'fade' : 'wash'}
            ringRadius={999}
            accessibilityRole="radio"
            accessibilityState={{ checked: on }}
            accessibilityLabel={o.label}
            style={{
              minHeight: 44,
              paddingHorizontal: 14,
              borderRadius: 999,
              borderWidth: 1,
              borderColor: on ? theme.colors.btn : theme.colors.line2,
              backgroundColor: on ? theme.colors.btn : 'transparent',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Text size={14} weight={500} color={on ? theme.colors.btnfg : theme.colors.ink}>
              {o.label}
            </Text>
          </Touchable>
        );
      })}
    </ScrollView>
  );
}

/** − value + with 44pt buttons, as the room sheet's thermostat. */
export function Stepper({
  value,
  lowerLabel,
  higherLabel,
  canLower = true,
  canRaise = true,
  onLower,
  onRaise,
}: {
  value: string;
  lowerLabel: string;
  higherLabel: string;
  canLower?: boolean;
  canRaise?: boolean;
  onLower: () => void;
  onRaise: () => void;
}) {
  const theme = useTheme();
  const look = (enabled: boolean) => ({
    borderRadius: 10,
    borderWidth: 1,
    borderColor: theme.colors.line2,
    backgroundColor: theme.colors.sf,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    opacity: enabled ? 1 : 0.4,
  });
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
      <Touchable
        disabled={!canLower}
        onPress={onLower}
        feedback="wash"
        ringRadius={10}
        accessibilityRole="button"
        accessibilityLabel={lowerLabel}
        style={[{ minWidth: 44, minHeight: 44 }, look(canLower)]}
      >
        <Minus size={18} color={theme.colors.ink} strokeWidth={2} />
      </Touchable>
      <Text mono size={14} weight={500} style={{ minWidth: 52, textAlign: 'center' }}>
        {value}
      </Text>
      <Touchable
        disabled={!canRaise}
        onPress={onRaise}
        feedback="wash"
        ringRadius={10}
        accessibilityRole="button"
        accessibilityLabel={higherLabel}
        style={[{ minWidth: 44, minHeight: 44 }, look(canRaise)]}
      >
        <Plus size={18} color={theme.colors.ink} strokeWidth={2} />
      </Touchable>
    </View>
  );
}

export function Hint({ children }: { children: string }) {
  const theme = useTheme();
  return (
    <Text size={13} color={theme.colors.mut}>
      {children}
    </Text>
  );
}
