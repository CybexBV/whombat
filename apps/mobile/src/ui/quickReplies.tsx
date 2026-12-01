import { View } from 'react-native';
import { useMobileT } from '../i18n';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { Touchable } from './Touchable';
import { hitSlopFor } from './touchTarget';

/**
 * Quick replies under an agent's newest bubble (docs/decisions/rich-messages.md RM-05): pill chips, a tap
 * sends at once. 36dp tall with a hit area grown to 44. Under a question, a quieter “Ignore” comes last.
 */
export function QuickReplies({
  suggestions,
  onPick,
  disabled,
  label: givenLabel,
  onIgnore,
  ignoreBusy,
}: {
  suggestions: readonly string[];
  onPick: (text: string) => void;
  disabled?: boolean;
  /** The group's name for TalkBack. */
  label?: string;
  /** The agent's question waits for an answer (`asks`): the person may leave it (`messages.ignore`). */
  onIgnore?: (() => void) | null;
  ignoreBusy?: boolean;
}) {
  const { t: tMobile } = useMobileT();
  const theme = useTheme();
  const label = givenLabel ?? tMobile('screens2.chat.quickReplies');
  return (
    <View accessibilityLabel={label} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
      {suggestions.map((text) => (
        <Touchable
          key={text}
          onPress={() => onPick(text)}
          disabled={disabled}
          feedback="wash"
          ringRadius={18}
          accessibilityLabel={text}
          hitSlop={hitSlopFor(36)}
          style={{
            minHeight: 36,
            justifyContent: 'center',
            paddingHorizontal: 14,
            borderRadius: 18,
            borderWidth: 1,
            borderColor: theme.colors.line2,
            backgroundColor: theme.colors.sf,
            opacity: disabled ? 0.6 : 1,
          }}
        >
          <Text size={14}>{text}</Text>
        </Touchable>
      ))}
      {onIgnore ? (
        <Touchable
          onPress={onIgnore}
          disabled={ignoreBusy}
          feedback="wash"
          ringRadius={18}
          accessibilityLabel={tMobile('screens2.message.ignoreQuestionLabel')}
          hitSlop={hitSlopFor(36)}
          style={{
            minHeight: 36,
            justifyContent: 'center',
            paddingHorizontal: 14,
            borderRadius: 18,
            opacity: ignoreBusy ? 0.6 : 1,
          }}
        >
          <Text size={14} color={theme.colors.mut}>
            {tMobile('screens2.message.ignoreQuestion')}
          </Text>
        </Touchable>
      ) : null}
    </View>
  );
}
