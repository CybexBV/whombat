import type { MessageValue } from '@whombat/core/i18n';

/**
 * The phone's words for a Finance question under the assistant's message in Chat (Whombat docs/decisions/finance.md,
 * “Finance questions in Chat: the phone card”): the question's own words and answers are To do's; these say where it
 * stands and list the documents it is about.
 */
export const FINANCE_CHAT_EN = {
  'finance.chat.loading': 'Loading the question',
  'finance.chat.failed': 'The question didn’t load.',
  'finance.chat.answered': 'Answered',
  'finance.chat.web': 'You answer this one on the web.',
  'finance.chat.documentsLoading': 'Loading the documents',
  'finance.chat.documentsFailed': 'Not every document loaded.',
  'finance.chat.showAll': 'Show all {n}',
} as const;

export const FINANCE_CHAT_NL: Record<keyof typeof FINANCE_CHAT_EN, MessageValue> = {
  'finance.chat.loading': 'De vraag laden',
  'finance.chat.failed': 'De vraag is niet geladen.',
  'finance.chat.answered': 'Beantwoord',
  'finance.chat.web': 'Deze beantwoord je op het web.',
  'finance.chat.documentsLoading': 'De documenten laden',
  'finance.chat.documentsFailed': 'Niet elk document is geladen.',
  'finance.chat.showAll': 'Alle {n} tonen',
};
