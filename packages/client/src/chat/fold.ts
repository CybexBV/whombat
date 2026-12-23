/**
 * A long reply folded in chat (Whombat reply-fold.md): which messages fold and to what lead, the button's words, and
 * which ones the person opened. Opened stays opened for the rest of the session, wherever the message shows (the room,
 * its thread, after scrolling away), and nothing about it reaches the server. Pure; web and phone share it.
 */
import { endsWithQuestion, type Message, mayFoldMessage } from '@whombat/core';
import { foldLead } from '@whombat/core/text';
import { clientTree } from '../i18n/catalog';
import { CHAT_AREA_WORDS } from '../i18n/messages/chatWork/chat';

/** The button under a folded reply, in a locale (English when none). */
export function replyFoldWords(locale?: string | null): { showMore: string; showLess: string } {
  const w = clientTree(locale, CHAT_AREA_WORDS).fold;
  return { showMore: w.showMore, showLess: w.showLess };
}

/** In English, for screens that take the words as they are (the web app makes them live in its language). */
export const REPLY_FOLD_WORDS = replyFoldWords();

const LEADS_KEPT = 300;
const leads = new Map<string, string | null>();

/** `foldLead`, remembered for the texts on screen: a row draws again far more often than its text changes. */
function leadFor(text: string): string | null {
  const known = leads.get(text);
  if (known !== undefined) return known;
  const lead = foldLead(text);
  if (leads.size >= LEADS_KEPT) leads.delete(leads.keys().next().value as string);
  leads.set(text, lead);
  return lead;
}

/**
 * The lead a message's shown text folds to for this viewer, or null when it shows whole: only an agent's message that
 * isn't the viewer's own, an answer to something a person asked, one with quick replies or one that asks
 * (`mayFoldMessage`), only when the text is long (`foldLead`), and never when its words end with a question: what it asks shows.
 * `text` is what the row shows of the message (its words beside a card may be fewer than `message.text`).
 */
export function replyFoldLead(
  message: Pick<Message, 'authorId' | 'detail' | 'deletedAt' | 'jobResult' | 'suggestions' | 'asks'>,
  text: string,
  author: { kind: 'person' | 'agent' | 'system' } | undefined,
  viewerId: string | null | undefined,
): string | null {
  if (!text || !mayFoldMessage(message, author, viewerId) || endsWithQuestion(text)) return null;
  return leadFor(text);
}

const opened = new Set<string>();
const listeners = new Set<() => void>();

/** Whether the person opened this message's fold in this session. */
export function isReplyOpen(messageId: string): boolean {
  return opened.has(messageId);
}

/** Opens or folds a message's reply again; every place showing it follows. */
export function setReplyOpen(messageId: string, open: boolean): void {
  if (opened.has(messageId) === open) return;
  if (open) opened.add(messageId);
  else opened.delete(messageId);
  for (const listener of [...listeners]) listener();
}

/** Called whenever a fold opens or closes (for `useSyncExternalStore`). */
export function subscribeReplyFold(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
