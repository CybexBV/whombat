/**
 * To do's own key for each question (Whombat finance.md, “To do and the overview”): a row's own key (`d:<dossier>`,
 * `b:<bank line>`, `q:<question>`, …), and a card's kind and key (`<kind>:<key>`). The walk one card at a time keys its
 * steps by them, and a Finance question in the owner's Chat (`FinanceQuestionCard.entry`) names its question by them, so
 * the server, the web and the phone find the same question in To do. Pure.
 */

/** The kinds of To do's cards, as a key names them before its colon. */
export const FINANCE_QUESTION_CARD_KINDS = [
  'supplier',
  'business_group',
  'payment_group',
  'receipt_group',
  'invoice_group',
  'before_start',
  'setup',
] as const;
export type FinanceQuestionCardKind = (typeof FINANCE_QUESTION_CARD_KINDS)[number];

export const supplierEntryKey = (c: { administrationId: string; counterpartyId: string }) =>
  `supplier:${c.administrationId}|${c.counterpartyId}`;
export const groupEntryKey = (g: { key: string }) => `business_group:${g.key}`;
export const paymentGroupEntryKey = (g: { key: string }) => `payment_group:${g.key}`;
export const receiptGroupEntryKey = (g: { administrationId: string }) =>
  `receipt_group:${g.administrationId}`;
export const invoiceGroupEntryKey = (g: { administrationId: string; counterpartyId: string }) =>
  `invoice_group:${g.administrationId}|${g.counterpartyId}`;
export const beforeStartEntryKey = (g: { administrationId: string }) => `before_start:${g.administrationId}`;
export const setupEntryKey = (f: { administrationId: string; key: string }) =>
  `setup:${f.administrationId}|${f.key}`;
export const BOOK_ALL_KEY = 'book_all';

/**
 * What an entry key names: one of To do's cards (by its kind), or a row (its own key, which has no card kind before a
 * colon). *Book all* is no question, so it is `null`, and so is an empty key.
 */
export function questionEntryKind(entry: string): FinanceQuestionCardKind | 'row' | null {
  if (!entry || entry === BOOK_ALL_KEY || entry.startsWith(`${BOOK_ALL_KEY}:`)) return null;
  const colon = entry.indexOf(':');
  const head = colon > 0 ? entry.slice(0, colon) : '';
  return (FINANCE_QUESTION_CARD_KINDS as readonly string[]).includes(head)
    ? (head as FinanceQuestionCardKind)
    : 'row';
}
