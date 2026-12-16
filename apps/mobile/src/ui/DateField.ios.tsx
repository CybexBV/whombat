/**
 * The day field on iPhone: iOS's own compact date picker, drawn by SwiftUI through `@expo/ui`, as `ClockField.ios.tsx`
 * draws the time. The plain date `YYYY-MM-DD` is midnight UTC with the picker told to read it in UTC, so no time zone
 * moves the day.
 */
import { DatePicker, Host } from '@expo/ui/swift-ui';
import {
  accessibilityLabel,
  datePickerStyle,
  disabled as disabledModifier,
  environment,
} from '@expo/ui/swift-ui/modifiers';
import { useTheme } from '../theme/theme';
import { useHeldPick } from './heldPick';

const pad = (n: number) => String(n).padStart(2, '0');

function pickerDate(date: string): Date {
  const [y = 2000, m = 1, d = 1] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

function plainDate(date: Date): string {
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

export function DateField({
  spoken,
  value,
  onChange,
  disabled = false,
}: {
  spoken: string;
  hint?: string;
  value: string;
  onChange: (date: string) => void;
  onValidityChange?: (valid: boolean) => void;
  disabled?: boolean;
}) {
  const theme = useTheme();
  const { key, pick } = useHeldPick(value, onChange);
  return (
    <Host matchContents colorScheme={theme.name} seedColor={theme.colors.brand}>
      <DatePicker
        key={key}
        selection={pickerDate(value)}
        displayedComponents={['date']}
        onDateChange={(date) => {
          const next = plainDate(date);
          if (next !== value) pick(next);
        }}
        modifiers={[
          datePickerStyle('compact'),
          environment('timeZone', 'UTC'),
          disabledModifier(disabled),
          accessibilityLabel(spoken),
        ]}
      />
    </Host>
  );
}
