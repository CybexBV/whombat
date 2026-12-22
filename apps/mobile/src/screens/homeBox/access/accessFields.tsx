/** The fields of a door's sheets on the phone: a choice that unfolds in place, two words, a notice and a problem. */
import type { ReactNode } from 'react';
import { useState } from 'react';
import { View } from 'react-native';
import { Pill } from '../../../homeBoxApp/HomeChoices';
import { SelectField } from '../../../homeBoxApp/parts';
import { Text } from '../../../theme/Text';
import { useTheme } from '../../../theme/theme';
import { Check, Info, TriangleAlert } from '../../../ui/icons';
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
  return (
    <View style={{ gap: 6, opacity: disabled ? 0.55 : 1 }} testID={testID}>
      {hideLabel ? null : (
        <Text size={14} weight={600}>
          {label}
        </Text>
      )}
      <View style={{ flexDirection: 'row' }}>
        <SelectField
          label={label}
          value={chosen?.label ?? none}
          open={open}
          onPress={() => !disabled && setOpen((x) => !x)}
        />
      </View>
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
