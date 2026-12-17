/** Home choices shared by settings, the move and the alarm on the Home tab. */
import type { ReactNode } from 'react';
import { View } from 'react-native';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { Check } from '../ui/icons';
import { Touchable } from '../ui/Touchable';
import { hitSlopFor } from '../ui/touchTarget';

/** A choice in a row of pills: a filter, a part (`tab`) or one of a set (`radio`); channel setup's too. */
export function Pill({
  label,
  chosen,
  onPress,
  role = 'button',
  testID,
}: {
  label: string;
  chosen: boolean;
  onPress: () => void;
  role?: 'button' | 'tab' | 'radio';
  testID?: string;
}) {
  const theme = useTheme();
  return (
    <Touchable
      accessibilityRole={role}
      accessibilityState={
        role === 'button'
          ? { selected: chosen }
          : role === 'radio'
            ? { checked: chosen }
            : { selected: chosen }
      }
      accessibilityLabel={label}
      onPress={onPress}
      feedback="wash"
      ringRadius={18}
      hitSlop={hitSlopFor(36)}
      testID={testID}
      style={{
        minHeight: 36,
        paddingHorizontal: 14,
        borderRadius: 18,
        justifyContent: 'center',
        alignSelf: 'flex-start',
        borderWidth: 1,
        borderColor: chosen ? theme.colors.ink : theme.colors.line2,
        backgroundColor: chosen ? theme.colors.ink : theme.colors.sf,
        marginVertical: 4,
      }}
    >
      <Text size={13} weight={600} color={chosen ? theme.colors.bg : theme.colors.ink2}>
        {label}
      </Text>
    </Touchable>
  );
}

/** A tick with its words: 44 points tall, read as a checkbox. */
export function Tick({
  label,
  checked,
  onChange,
  disabled = false,
  testID,
  children,
}: {
  label: string;
  checked: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
  testID?: string;
  children?: ReactNode;
}) {
  const theme = useTheme();
  return (
    <Touchable
      accessibilityRole="checkbox"
      accessibilityState={{ checked, disabled }}
      accessibilityLabel={label}
      disabled={disabled}
      onPress={() => onChange(!checked)}
      feedback="wash"
      ringRadius={8}
      testID={testID}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
        minHeight: 44,
        opacity: disabled ? 0.5 : 1,
      }}
    >
      <View
        style={{
          width: 22,
          height: 22,
          borderRadius: 6,
          alignItems: 'center',
          justifyContent: 'center',
          borderWidth: checked ? 0 : 1.75,
          borderColor: theme.colors.line2,
          backgroundColor: checked ? theme.colors.btn : theme.colors.sf,
        }}
      >
        {checked ? <Check size={15} color={theme.colors.btnfg} strokeWidth={2.5} /> : null}
      </View>
      {children ?? (
        <Text size={13.5} color={theme.colors.ink2} style={{ flexShrink: 1 }}>
          {label}
        </Text>
      )}
    </Touchable>
  );
}
