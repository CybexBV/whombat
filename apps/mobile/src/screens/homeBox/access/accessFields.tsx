/** The fields of a door's sheets on the phone: a choice that unfolds in place, and a few words side by side. */
import { useState } from 'react';
import { View } from 'react-native';
import { Pill } from '../../../homeBoxApp/HomeChoices';
import { Text } from '../../../theme/Text';
import { useTheme } from '../../../theme/theme';
import { Check, ChevronDown, ChevronUp } from '../../../ui/icons';
import { Touchable } from '../../../ui/Touchable';

export interface AccessOption<T> {
  value: T;
  label: string;
  /** Quieter, under the label. */
  under?: string | null;
}

/** One of a list: its value as a field, and a tap unfolds the choices under it. */
export function AccessSelect<T extends string | number | null>({
  label,
  value,
  options,
  onChange,
  disabled = false,
  hideLabel = false,
  none = '–',
  testID,
}: {
  label: string;
  value: T;
  options: readonly AccessOption<T>[];
  onChange: (value: T) => void;
  disabled?: boolean;
  /** The label is only for a screen reader. */
  hideLabel?: boolean;
  /** Said while nothing is chosen. */
  none?: string;
  testID?: string;
}) {
  const theme = useTheme();
  const [open, setOpen] = useState(false);
  const chosen = options.find((x) => x.value === value);
  const Fold = open ? ChevronUp : ChevronDown;
  return (
    <View style={{ gap: 6, opacity: disabled ? 0.55 : 1 }} testID={testID}>
      {hideLabel ? null : (
        <Text size={14} weight={600}>
          {label}
        </Text>
      )}
      <Touchable
        onPress={() => setOpen((x) => !x)}
        disabled={disabled}
        feedback="wash"
        ringRadius={theme.radii.button}
        accessibilityLabel={`${label}: ${chosen?.label ?? none}`}
        accessibilityState={{ expanded: open, disabled }}
        style={{
          minHeight: 44,
          flexDirection: 'row',
          alignItems: 'center',
          gap: 8,
          paddingHorizontal: 12,
          borderRadius: theme.radii.button,
          borderWidth: 1,
          borderColor: theme.colors.line2,
          backgroundColor: theme.colors.sf,
        }}
      >
        <Text size={14.5} weight={500} style={{ flex: 1, paddingVertical: 8 }}>
          {chosen?.label ?? none}
        </Text>
        <Fold size={16} color={theme.colors.mut} strokeWidth={2} />
      </Touchable>
      {open && !disabled ? (
        <View
          accessibilityRole="radiogroup"
          accessibilityLabel={label}
          style={{
            borderWidth: 1,
            borderColor: theme.colors.line,
            borderRadius: theme.radii.button,
            overflow: 'hidden',
          }}
        >
          {options.map((x, i) => {
            const on = x.value === value;
            return (
              <Touchable
                key={String(x.value)}
                accessibilityRole="radio"
                accessibilityState={{ checked: on }}
                accessibilityLabel={[x.label, x.under].filter(Boolean).join(', ')}
                feedback="wash"
                onPress={() => {
                  setOpen(false);
                  if (!on) onChange(x.value);
                }}
                style={{
                  minHeight: 46,
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 10,
                  paddingHorizontal: 12,
                  paddingVertical: 6,
                  borderTopWidth: i === 0 ? 0 : 1,
                  borderTopColor: theme.colors.line,
                }}
              >
                <View style={{ flex: 1 }}>
                  <Text size={14.5} weight={on ? 600 : 400}>
                    {x.label}
                  </Text>
                  {x.under ? (
                    <Text size={12.5} color={theme.colors.mut}>
                      {x.under}
                    </Text>
                  ) : null}
                </View>
                {on ? <Check size={17} color={theme.colors.ink} strokeWidth={2} /> : null}
              </Touchable>
            );
          })}
        </View>
      ) : null}
    </View>
  );
}

/** A few words to choose between, side by side. */
export function AccessPills<T extends string | boolean>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T | null;
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
}) {
  return (
    <View style={{ gap: 2 }}>
      <Text size={14} weight={600}>
        {label}
      </Text>
      <View
        accessibilityRole="radiogroup"
        accessibilityLabel={label}
        style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 8 }}
      >
        {options.map((x) => (
          <Pill
            key={String(x.value)}
            label={x.label}
            role="radio"
            chosen={x.value === value}
            onPress={() => onChange(x.value)}
          />
        ))}
      </View>
    </View>
  );
}

/** A choice with a quieter line under it, saying what it means. */
export function AccessPick({
  label,
  under,
  chosen,
  onPress,
  testID,
}: {
  label: string;
  under: string;
  chosen: boolean;
  onPress: () => void;
  testID?: string;
}) {
  const theme = useTheme();
  return (
    <View>
      <Pill label={label} role="radio" chosen={chosen} onPress={onPress} testID={testID} />
      <Text size={12.5} lh={1.4} color={theme.colors.mut}>
        {under}
      </Text>
    </View>
  );
}
