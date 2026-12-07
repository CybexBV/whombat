/**
 * A question from Finance's To do, shown in the owner's Chat (Whombat finance.md, “The assistant”): the assistant posts it
 * with `finance_show_question` when it asks the owner something about their books, so they see the invoices or payments
 * it is about and answer with the same buttons To do has. Server-made only, in a Finance answer of the owner's private
 * Chat; the same shape is stored and sent, and the apps read the live question from To do by its `entry`.
 *
 * - `entry`: To do's own key for the question (`@whombat/core/finance` `questionEntryKind`): a card's
 *   (`supplier:<business>|<supplier>`, `business_group:<key>`, `payment_group:<key>`, …) or a row's own key
 *   (`d:<dossier>`, `b:<bank line>`, `q:<question>`, …).
 * - `dossierIds`: the documents the question was about when it was asked, so the card still shows them once it is
 *   answered and has left To do.
 */
import { z } from 'zod';
import { FinanceDossierId } from './finance.js';

/** The most documents one card keeps to show. */
export const FINANCE_QUESTION_CARD_DOCUMENTS_MAX = 50;

/** To do's key for one question: a card's `<kind>:<key>` or a row's own key. */
export const FinanceQuestionEntry = z.string().min(1).max(450);
export type FinanceQuestionEntry = z.infer<typeof FinanceQuestionEntry>;

export const FinanceQuestionCard = z.object({
  kind: z.literal('finance_question'),
  entry: FinanceQuestionEntry,
  dossierIds: z.array(FinanceDossierId).max(FINANCE_QUESTION_CARD_DOCUMENTS_MAX),
});
export type FinanceQuestionCard = z.infer<typeof FinanceQuestionCard>;
