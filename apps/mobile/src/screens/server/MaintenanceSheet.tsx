import { type PowerTarget, usePowerImpact } from '@whombat/client/hosts/react';
import type { ComponentProps } from 'react';
import { View } from 'react-native';
import { useBurrowBase } from '../../data/BurrowProvider';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { OneSheet } from '../../ui/oneSheet';
import { Touchable } from '../../ui/Touchable';

type Props = ComponentProps<typeof OneSheet> & { target: PowerTarget };

export function MaintenanceSheet(props: Props) {
  return props.visible ? <OpenMaintenanceSheet {...props} /> : null;
}

/** Leave Cancel available while the initial check is in progress. */
function OpenMaintenanceSheet({ target, buttons, body, children, ...sheet }: Props) {
  const { slug } = useBurrowBase();
  const theme = useTheme();
  const { checking, advice, notice, details } = usePowerImpact(slug, [target]);
  return (
    <OneSheet
      {...sheet}
      buttons={
        checking ? buttons.map((b) => (b.variant === 'primary' ? { ...b, disabled: true } : b)) : buttons
      }
    >
      <View style={{ gap: 8, marginTop: 8 }}>
        <View accessibilityLiveRegion="polite">
          {advice ? (
            <Text size={15.5} lh={1.5} weight={600}>
              {advice}
            </Text>
          ) : null}
          {notice ? (
            <Text size={15.5} lh={1.5} color={theme.colors.ink2}>
              {notice}
            </Text>
          ) : null}
        </View>
        {body ? (
          <Text size={15.5} lh={1.5} color={theme.colors.ink2}>
            {body}
          </Text>
        ) : null}
        {details ? (
          <Touchable
            accessibilityLabel={details.label}
            accessibilityState={{ expanded: details.expanded }}
            onPress={details.toggle}
            style={{ minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start' }}
          >
            <Text size={14.5} weight={500} color={theme.colors.brand}>
              {details.label}
            </Text>
          </Touchable>
        ) : null}
        {details?.expanded
          ? details.lines.map(({ label, text }) => (
              <Text key={label ?? text} size={15.5} lh={1.5} color={theme.colors.ink2}>
                {label ? (
                  <Text size={15.5} weight={600}>
                    {label} ·{' '}
                  </Text>
                ) : null}
                {text}
              </Text>
            ))
          : null}
      </View>
      {children}
    </OneSheet>
  );
}
