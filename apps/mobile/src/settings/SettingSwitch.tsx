import { Switch } from 'react-native';
import { Row } from '../managed/ui';
import { useTheme } from '../theme/theme';
import { switchColors } from '../ui/switchColors';

export function SettingSwitch({
  title,
  body,
  value,
  disabled,
  onChange,
  first,
}: {
  title: string;
  body: string;
  value: boolean;
  disabled: boolean;
  onChange: (next: boolean) => void;
  first?: boolean;
}) {
  const theme = useTheme();
  return (
    <Row
      first={!!first}
      title={title}
      body={body}
      action={
        <Switch
          accessibilityLabel={title}
          accessibilityHint={body}
          value={value}
          disabled={disabled}
          onValueChange={onChange}
          {...switchColors(theme, value)}
          style={{ minHeight: 44 }}
        />
      }
    />
  );
}
