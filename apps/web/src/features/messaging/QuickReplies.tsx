import { useIgnoreQuestion } from '@whombat/client/react';
import { useToast } from '../../components/Toast';
import { liveT } from '../../i18n/live';
import { useWebI18n } from '../../i18n/provider';
import styles from './QuickReplies.module.css';

export interface QuickRepliesProps {
  /** The agent's quick replies (`replySuggestions`). */
  suggestions: readonly string[];
  /** Sends the reply; the chips go away once it is the newest message. */
  onPick: (text: string) => void;
  disabled?: boolean;
  /** The agent's question waits for an answer (`asks`): “Ignore” after the chips lets the person leave it. */
  ignore?: { burrow: string; messageId: string } | null;
}

/**
 * Quick replies under an agent's newest message (docs/decisions/rich-messages.md RM-05): the DM empty
 * state's suggestion chips, but a tap sends at once. Under a question, “Ignore” comes last.
 */
export function QuickReplies({ suggestions, onPick, disabled, ignore }: QuickRepliesProps) {
  const { t } = useWebI18n();
  return (
    // biome-ignore lint/a11y/useSemanticElements: a row of chips, not a form section with a legend
    <div className={styles.replies} role="group" aria-label={t('messages.quickReplies')}>
      {suggestions.map((text) => (
        <button
          key={text}
          type="button"
          className={styles.reply}
          disabled={disabled}
          onClick={() => onPick(text)}
        >
          {text}
        </button>
      ))}
      {ignore && <IgnoreQuestion burrow={ignore.burrow} messageId={ignore.messageId} />}
    </div>
  );
}

/**
 * “Ignore” after a question's quick replies: the person doesn't want to answer. The chips go, nothing waits on the
 * question any more and the agent isn't woken (`messages.ignore`).
 */
export function IgnoreQuestion({
  burrow,
  messageId,
  className,
}: {
  burrow: string;
  messageId: string;
  /** The look of the place it sits in (the question card's); a quick reply's otherwise. */
  className?: string;
}) {
  const { t } = useWebI18n();
  const toast = useToast();
  const failed = () => toast.show(liveT('actionText.ignoreQuestionFailed'));
  const ignore = useIgnoreQuestion(burrow, {
    onSuccess: (result) => {
      if (result.status !== 'ok') failed();
    },
    onError: failed,
  });
  return (
    <button
      type="button"
      className={className ?? `${styles.reply} ${styles.ignore}`}
      disabled={ignore.isPending}
      aria-label={t('messages.ignoreQuestionLabel')}
      onClick={() => ignore.mutate({ messageId })}
    >
      {t('messages.ignoreQuestion')}
    </button>
  );
}
