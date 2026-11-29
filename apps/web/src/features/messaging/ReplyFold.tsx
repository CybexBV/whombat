/**
 * A long reply folded in chat (Whombat reply-fold.md): its lead, then “Show more”, which opens the whole text in place
 * (“Show less” folds it again). Copy and search read the message itself, so they always have all of it; the fold is
 * only what shows first. Opened stays opened for the session, in the room and in its thread alike.
 */
import { isReplyOpen, replyFoldLead, setReplyOpen, subscribeReplyFold } from '@whombat/client';
import type { Message, Principal } from '@whombat/core';
import { ChevronDown } from 'lucide-react';
import { type ReactNode, useSyncExternalStore } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { REPLY_FOLD_WORDS } from '../../i18n/shared';
import styles from './ReplyFold.module.css';
import { RichText } from './RichText';

export interface ReplyTextProps {
  message: Pick<Message, 'id' | 'authorId' | 'detail' | 'deletedAt' | 'jobResult' | 'suggestions' | 'asks'>;
  /** What the row shows of the message's text. */
  text: string;
  author: Pick<Principal, 'kind'> | undefined;
  /** The message is the viewer's own: it never folds. */
  self: boolean;
  className?: string;
  /**
   * A thread's subject chip (a Looks ahead finding, a look) that follows the words on their line: it stays beside them,
   * folded or open, inside `chipRowClassName`, and “Show more” goes under both.
   */
  chip?: ReactNode;
  chipRowClassName?: string;
}

/** The message's words, folded to their lead when long (`replyFoldLead`). */
export function ReplyText({
  message,
  text,
  author,
  self,
  className,
  chip,
  chipRowClassName,
}: ReplyTextProps) {
  const lead = replyFoldLead(message, text, author, self ? message.authorId : null);
  const open = useSyncExternalStore(subscribeReplyFold, () => isReplyOpen(message.id));
  const words = (shown: string) => {
    const body = shown ? <RichText text={shown} className={className} /> : null;
    return chip ? (
      <div className={chipRowClassName}>
        {body}
        {chip}
      </div>
    ) : (
      body
    );
  };
  if (lead === null) return words(text);
  return (
    <>
      {words(open ? text : lead)}
      <button
        type="button"
        className={styles.fold}
        aria-expanded={open}
        onClick={() => setReplyOpen(message.id, !open)}
        data-reply-fold=""
      >
        <Icon icon={ChevronDown} size={14} className={cx(styles.chevron, open && styles.chevronOpen)} />
        {open ? REPLY_FOLD_WORDS.showLess : REPLY_FOLD_WORDS.showMore}
      </button>
    </>
  );
}
