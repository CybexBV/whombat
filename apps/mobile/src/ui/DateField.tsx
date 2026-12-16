/**
 * A day to pick, as a small field like the `HH:MM` one (`ClockField`): day first (`30-01-2027`), 44dp tall, kept when it
 * rests (blur or submit); a day that doesn't exist (“31-02-2027”) or an empty field is put back. The value is the plain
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
  disabled,
}: {
  /** What VoiceOver and TalkBack call the field. */
  spoken: string;
  /** How to type a day, for TalkBack. */
  hint?: string;
  value: string;
  onChange: (date: string) => void;
  disabled?: boolean;
}) {
  const theme = useTheme();
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft === null) return;
    const date = parseDueInput(draft);
    if (date && date !== value) onChange(date);
    setDraft(null);
  };
  return (
    <TextInput
      value={draft ?? dueInputText(value)}
      onChangeText={setDraft}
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
