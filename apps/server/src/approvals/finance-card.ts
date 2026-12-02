/**
 * The assistant's Finance cards (`finance/module.ts`, `finance/assistant/cards.ts`): only the owner reads their words.
 * Their title, question, target and lines name the business, the supplier, amounts and invoice numbers, so everything
 * that leaves the card itself (the signed log, the Inbox, a push, the lock screen, search, a member's copy, the reply
 * a no posts) says only which act it was, or a fixed line in the owner's language.
 */
import type { Approval, ApprovalAction } from '@whombat/core';
import { tServer } from '../i18n/catalog';

/** Whether an approval is a Finance card: its action carries which Finance act it asks for (`data.finance`). */
export function isFinanceAction(action: ApprovalAction): boolean {
  return action.type === 'custom' && isFinanceData(action.params.data);
}

/** Whether a custom action's data is a Finance card's (for reads that select only the data). */
export function isFinanceData(data: unknown): boolean {
  return (
    typeof data === 'object' && data !== null && typeof (data as { finance?: unknown }).finance === 'string'
  );
}

/**
 * Where a Finance card is opened from anywhere else (the Inbox, the Desk Display, the work overview): the approval over
 * the owner's Chat, which shows every line the yes would book. Only there is it approved; elsewhere it shows only how to
 * get there, since a yes from a summary would book what the owner hasn't seen.
 */
export function financeCardHref(number: number): string {
  return `/chat?approval=${number}`;
}

/** The generic English act a Finance card names in the log (“post a booking in Finance”). */
export function financeAct(action: ApprovalAction): string {
  return action.type === 'custom' ? action.params.name : 'change Finance';
}

/** What the Inbox, a push and the lock screen say of a Finance card, in the owner's language. */
export function financeCardWaits(locale: string | null | undefined): string {
  return tServer(locale, 'finance.card.waits');
}

/**
 * What the owner's no to a Finance card says in its thread, in their language, to `to` (the assistant that asked, as
 * “@Dusty”): that they declined a Finance step, naming nothing of the books. A note of theirs goes after it, and makes
 * the reply a Finance message.
 */
export function financeCardDeclined(locale: string | null | undefined, to: string | null = null): string {
  return to ? tServer(locale, 'finance.card.declinedTo', { to }) : tServer(locale, 'finance.card.declined');
}

/** A Finance card as the lock screen may show it: the fixed line in place of its own words. */
export function financeCardOutside(approval: Approval, locale: string | null | undefined): Approval {
  if (!isFinanceAction(approval.action)) return approval;
  const waits = financeCardWaits(locale);
  return {
    ...approval,
    title: waits,
    question: waits,
    target: '',
    whatHappens: [],
    explainer: '',
    summary: '',
  };
}
