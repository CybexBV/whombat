/**
 * A day to pick, as a small field like the `HH:MM` one (`ClockField`): day first (`30-01-2027`), 44dp tall, kept as typed
 * until it is a real date. An invalid day must never silently save the previous date. The value is the plain
 * date `YYYY-MM-DD`. iPhone draws iOS's own date picker instead (`DateField.ios.tsx`).
 */
import { useState } from 'react';
import { dueInputText, parseDueInput } from '../data/projectManagement';
import { TextInput } from '../theme/TextInput';
import { useTheme } from '../theme/theme';
import { textMetrics } from '../theme/type';

export function DateField({
  spoken,
  hint,
  value,
  onChange,
  onValidityChange,
  disabled,
}: {
  /** What VoiceOver and TalkBack call the field. */
  spoken: string;
  /** How to type a day, for TalkBack. */
  hint?: string;
  value: string;
  onChange: (date: string) => void;
  onValidityChange?: (valid: boolean) => void;
  disabled?: boolean;
}) {
  const theme = useTheme();
  const [draft, setDraft] = useState<string | null>(null);
  const change = (text: string) => {
    setDraft(text);
    const date = parseDueInput(text);
    onValidityChange?.(!!date);
    if (date && date !== value) onChange(date);
  };
  const commit = () => {
    if (draft && parseDueInput(draft)) setDraft(null);
  };
  return (
    <TextInput
      value={draft ?? dueInputText(value)}
      onChangeText={change}
      onBlur={commit}
      onSubmitEditing={commit}
      editable={!disabled}
      accessibilityLabel={spoken}
      {...(hint ? { accessibilityHint: hint } : {})}
      placeholder="30-01-2027"
      placeholderTextColor={theme.colors.placeholder}
      keyboardType="numbers-and-punctuation"
      returnKeyType="done"
      maxLength={10}
      cursorColor={theme.colors.ink}
      selectionColor={theme.colors.brand}
      style={{
        minWidth: 128,
        minHeight: 44,
        paddingHorizontal: 12,
        borderRadius: 10,
        borderWidth: 1,
        borderColor: theme.colors.line2,
        backgroundColor: theme.colors.bg,
        color: theme.colors.ink,
        textAlign: 'center',
        ...textMetrics({ size: 14, family: 'mono' }),
        includeFontPadding: false,
        opacity: disabled ? 0.5 : 1,
      }}
    />
  );
}
