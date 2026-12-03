import type { OpenQuestion } from '@whombat/core';
import { Icon } from '../../components/Icon';
import { useWebI18n } from '../../i18n/provider';
import styles from './QuestionCard.module.css';
import { IgnoreQuestion } from './QuickReplies';

export interface QuestionCardProps {
  burrow: string;
  /** The question that waits here (`openQuestion`). */
  question: OpenQuestion;
  /** Who asks (“Dusty”). */
  asker: string;
  /** Sends an answer as the person's message in this thread. */
  onAnswer: (text: string) => void;
  /** Scrolls to the message that asks. */
  onShow: (messageId: string) => void;
  disabled?: boolean;
  /** “Ignore” is offered: the Whombat takes it. */
  ignorable?: boolean;
}

/**
 * The assistant's question that waits for the person, just above the thread's reply box (docs/decisions/inbox.md):
 * the question in a line or two, which shows its message when pressed, and the answers it offered with *Ignore* last.
 * Anything else the person types in the box below. It goes once they answer or ignore it.
 */
export function QuestionCard({
  burrow,
  question,
  asker,
  onAnswer,
  onShow,
  disabled,
  ignorable,
}: QuestionCardProps) {
  const { t } = useWebI18n();
  return (
    <section
      className={styles.card}
      aria-label={t('messages.questionFrom', { name: asker })}
      data-thread-card=""
      data-question-card=""
    >
      <button
        type="button"
        className={styles.question}
        title={t('messages.questionShow')}
        onClick={() => onShow(question.messageId)}
      >
        <Icon name="ask" size={16} className={styles.icon} aria-hidden />
        <span className={styles.words}>{question.question}</span>
      </button>
      {(question.answers.length > 0 || ignorable) && (
        // biome-ignore lint/a11y/useSemanticElements: a row of answers, not a form section with a legend
        <div
          className={styles.answers}
          role="group"
          aria-label={t('messages.quickReplies')}
          data-card-answers=""
        >
          {question.answers.map((text) => (
            <button
              key={text}
              type="button"
              className={styles.answer}
              disabled={disabled}
              onClick={() => onAnswer(text)}
            >
              {text}
            </button>
          ))}
          {ignorable && (
            <IgnoreQuestion burrow={burrow} messageId={question.messageId} className={styles.ignore} />
          )}
        </div>
      )}
    </section>
  );
}
