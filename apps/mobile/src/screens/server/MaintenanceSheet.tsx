import { type PowerTarget, usePowerImpact } from '@whombat/client/hosts/react';
import type { ComponentProps } from 'react';
import { View } from 'react-native';
import { useBurrowBase } from '../../data/BurrowProvider';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { OneSheet } from '../../ui/oneSheet';

type Props = ComponentProps<typeof OneSheet> & { target: PowerTarget };

/** Leave Cancel available while the initial check is in progress. */
export function MaintenanceSheet({ target, buttons, children, ...sheet }: Props) {
  const { slug } = useBurrowBase();
  const theme = useTheme();
  const { checking, lines } = usePowerImpact(slug, [target]);
  return (
    <OneSheet
      {...sheet}
      buttons={
        checking ? buttons.map((b) => (b.variant === 'primary' ? { ...b, disabled: true } : b)) : buttons
      }
    >
      <View accessibilityLiveRegion="polite" style={{ gap: 8, marginTop: 12 }}>
        {lines.map(({ label, text }) => (
          <Text key={label ?? text} size={15.5} lh={1.5} color={theme.colors.ink2}>
            {label ? (
              <Text size={15.5} weight={600}>
                {label} ·{' '}
              </Text>
            ) : null}
            {text}
          </Text>
        ))}
      </View>
      {children}
    </OneSheet>
  );
}
