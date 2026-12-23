/**
 * How to make the key or login a connector needs, step by step: the maker's own page on the device, what to copy into it,
 * and the field where it is typed here. The words are the connector's story.
 */
import type { StoryLoginStep } from '@whombat/client/home-box-app';
import type { ReactNode } from 'react';
import { View } from 'react-native';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { CopyText, MakerLink } from './connectorActions';

export function LoginSteps({
  steps,
  address,
  children,
}: {
  steps: readonly StoryLoginStep[];
  /** Where the device is: its own page opens there. */
  address: string | null;
  /** The fields, drawn at the step that types the login. */
  children: ReactNode;
}) {
  const theme = useTheme();
  return (
    <View style={{ gap: 18 }} testID="connector-login-steps">
      {steps.map((step, i) => (
        <View key={step.text} style={{ flexDirection: 'row', gap: 12 }}>
          {steps.length > 1 ? (
            <View
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
              style={{
                width: 26,
                height: 26,
                borderRadius: 13,
                backgroundColor: theme.colors.sel,
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <Text size={13} weight={700} maxFontSizeMultiplier={1.2}>
                {String(i + 1)}
              </Text>
            </View>
          ) : null}
          <View style={{ flex: 1, minWidth: 0, gap: 8, alignItems: 'flex-start' }}>
            <Text size={15} weight={600} lh={1.4} style={{ paddingTop: 2 }}>
              {step.text}
            </Text>
            <MakerLink link={step.link} address={address} />
            {step.copy ? <CopyText text={step.copy} /> : null}
            {step.hint ? (
              <Text size={14} lh={1.45} color={theme.colors.mut}>
                {step.hint}
              </Text>
            ) : null}
            {step.field ? children : null}
          </View>
        </View>
      ))}
    </View>
  );
}
