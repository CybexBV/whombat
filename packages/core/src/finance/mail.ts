/**
 * The mail folders Finance can read besides the person's own labels and folders (Whombat finance.md, "Mail intake"):
 * the inbox, and on Gmail all received mail. Pure.
 */
import type { FinanceMailSource } from '../domain/finance.js';

/** The inbox: Gmail's own label id, and the path every IMAP server answers to for it. */
export const MAIL_FOLDER_INBOX = 'INBOX';

/**
 * All mail a Gmail mailbox received, in the inbox or archived. Gmail has no archive folder (archived mail is mail
 * without the Inbox label), so this is a choice of Whombat's own, an id no Gmail label can have.
 */
export const MAIL_FOLDER_RECEIVED = 'whombat:received';

/** A folder that holds a mailbox's incoming mail as a whole rather than mail someone sorted into it. */
export type MailFolderKind = 'inbox' | 'received';

/** Which of the two a source's folder is, or null for one of the person's own labels or folders. */
export function mailFolderKind(
  provider: FinanceMailSource['provider'],
  folderId: string,
): MailFolderKind | null {
  if (folderId === MAIL_FOLDER_INBOX) return 'inbox';
  if (provider === 'google' && folderId === MAIL_FOLDER_RECEIVED) return 'received';
  return null;
}
