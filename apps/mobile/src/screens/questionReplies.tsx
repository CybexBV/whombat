import { useIgnoreQuestion, useIgnoreQuestionOffered } from '@whombat/client/react';
import { useBurrowBase } from '../data/BurrowProvider';
import { QuickReplies } from '../ui/quickReplies';
import { useDecisionFeedback } from './feedback';

/**
 * The quick replies under the agent's newest message, and after them “Ignore” when the message asks and waits
 * (`asks`) and the Whombat takes it: the question waits on nobody any more and the agent isn't woken. Only the one message
 * with quick replies renders it, so the mutation lives here and not in every row.
 */
export function QuestionReplies({
  suggestions,
  onPick,
  disabled,
  messageId,
  asks,
}: {
  suggestions: readonly string[];
  onPick: (text: string) => void;
  disabled: boolean;
  messageId: string;
  asks: boolean;
}) {
  const { slug } = useBurrowBase();
  const feedback = useDecisionFeedback();
  const ignore = useIgnoreQuestion(slug, { onSuccess: feedback.onResult, onError: feedback.onError });
  const offered = useIgnoreQuestionOffered();
  return (
    <QuickReplies
      suggestions={suggestions}
      onPick={onPick}
      disabled={disabled}
      onIgnore={asks && offered ? () => ignore.mutate({ messageId }) : null}
      ignoreBusy={ignore.isPending}
    />
  );
}
