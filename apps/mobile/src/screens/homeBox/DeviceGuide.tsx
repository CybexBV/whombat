import { useDeviceGuide } from '@whombat/client/home-box-app/react';
import { View } from 'react-native';
import type { HomeBoxHere } from '../../homeBoxApp/here';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { Button } from '../../ui/primitives';

export function DeviceGuide({
  here,
  device,
  locale,
  auto = false,
  name,
}: {
  here: HomeBoxHere;
  device: string;
  locale?: string | null | undefined;
  auto?: boolean;
  name?: string;
}) {
  const step = useDeviceGuide(here, device, locale, auto);
  const theme = useTheme();
  if (!step) return null;
  return (
    <View style={{ gap: 10 }} testID="device-guide" accessibilityLiveRegion="polite">
      {step.lines.map((line, i) => (
        <Text
          key={line}
          size={i === 0 ? 16 : 14}
          weight={i === 0 ? 600 : 400}
          color={i === 0 ? theme.colors.ink : theme.colors.mut}
        >
          {line}
        </Text>
      ))}
      {step.groups.map((group) => (
        <View key={group.title || group.choices[0]?.label} style={{ gap: 8 }}>
          {group.title ? (
            <Text size={14} weight={600}>
              {group.title}
            </Text>
          ) : null}
          <View style={{ gap: 8, flexDirection: 'row', flexWrap: 'wrap' }}>
            {group.choices.map((c) => (
              <Button
                key={c.label}
                size="md"
                style={{ maxWidth: '100%', minHeight: 44 }}
                variant="secondary"
                label={!step.lines.length && name ? [c.label, name].join(' · ') : c.label}
                onPress={c.press}
              />
            ))}
          </View>
        </View>
      ))}
    </View>
  );
}
