import { type OpenQuestion, openQuestion } from '@whombat/core';
import { useMemo } from 'react';
import { View } from 'react-native';
import { useMobileT } from '../i18n';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { CircleHelp } from '../ui/icons';
import { Touchable } from '../ui/Touchable';
import { hitSlopFor } from '../ui/touchTarget';
import { QuestionReplies } from './questionReplies';

/**
 * The assistant's question that still waits in `messages`, however much it said after it. In a room's own list
 * (`topLevel`), one with replies in its thread waits there instead.
 */
export function useOpenQuestion(
  messages: Parameters<typeof openQuestion>[0],
  viewerId: string,
  people: { get: (id: string) => { kind: string } | undefined },
  topLevel: boolean,
): OpenQuestion | null {
  return useMemo(
    () => openQuestion(messages, viewerId, (id) => people.get(id)?.kind === 'agent', { topLevel }),
    [messages, viewerId, people, topLevel],
  );
}

/**
 * The assistant's question that waits for the person, just above the reply box (Whombat inbox.md): the question in a
 * line or two, which goes to its message when tapped, and the answers it offered with “Ignore” last. Anything else the
 * person types in the box below. It goes once they answer or ignore it.
 */
export function QuestionCard({
  question,
  asker,
  onAnswer,
  onShow,
  disabled,
  compact = false,
}: {
  question: OpenQuestion;
  /** Who asks (“Dusty”). */
  asker: string;
  onAnswer: (text: string) => void;
  /** Scrolls to the message that asks. */
  onShow: (messageId: string) => void;
  disabled: boolean;
  /** Hides the quick-reply chips while the person types their own answer with the keyboard up. */
  compact?: boolean;
}) {
  const { t } = useMobileT();
  const theme = useTheme();
  return (
    <View style={{ paddingHorizontal: 12, paddingBottom: 8 }} testID="question-card">
      <View
        accessibilityLabel={t('screens2.message.questionFrom', { name: asker })}
        style={{
          gap: 8,
          paddingHorizontal: 12,
          paddingVertical: compact ? 8 : 10,
          borderWidth: 1,
          borderColor: theme.colors.line2,
          borderRadius: 12,
          backgroundColor: theme.colors.sf,
        }}
      >
        <Touchable
          onPress={() => onShow(question.messageId)}
          feedback="fade"
          accessibilityRole="button"
          accessibilityLabel={question.question}
          accessibilityHint={t('screens2.message.questionShow')}
          hitSlop={hitSlopFor(24)}
          style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8, minHeight: 24 }}
        >
          <CircleHelp size={16} color={theme.colors.warn} strokeWidth={1.75} style={{ marginTop: 2 }} />
          <Text size={14} numberOfLines={2} style={{ flex: 1 }}>
            {question.question}
          </Text>
        </Touchable>
        {compact ? null : (
          <QuestionReplies
            suggestions={question.answers}
            onPick={onAnswer}
            disabled={disabled}
            messageId={question.messageId}
            asks
          />
        )}
      </View>
    </View>
  );
}
