/**
 * How long a message may be (AP-327): 48 000 characters within 48 KiB of JSON (`messageTextFits`, CT-151).
 */
import { messageTextFits, messageTooLong } from '@whombat/core';
import { currentLocale } from '../../i18n/provider';

/** Whether `text` (trimmed, as sent) may be sent to this Whombat. */
export function messageFits(text: string): boolean {
  return messageTextFits(text);
}

/** What the composer says when the draft doesn't fit. */
export const tooLongNote = (): string => messageTooLong(currentLocale());
