/**
 * The assistant's Finance cards (`finance/module.ts`, `finance/assistant/cards.ts`): only the owner reads their words.
 * Their title, question, target and lines name the business, the supplier, amounts and invoice numbers, so everything
 * that leaves the card itself (the signed log, the Inbox, a push, the lock screen, search, a member's copy) says only
 * which act it was, or a fixed line in the owner's language.
 */
import type { Approval, ApprovalAction } from '@whombat/core';
import { tServer } from '../i18n/catalog';

/** Whether an approval is a Finance card: its action carries which Finance act it asks for (`data.finance`). */
export function isFinanceAction(action: ApprovalAction): boolean {
  return action.type === 'custom' && typeof action.params.data.finance === 'string';
}

/** The generic English act a Finance card names in the log (“post a booking in Finance”). */
export function financeAct(action: ApprovalAction): string {
  return action.type === 'custom' ? action.params.name : 'change Finance';
}

/** What the Inbox, a push and the lock screen say of a Finance card, in the owner's language. */
export function financeCardWaits(locale: string | null | undefined): string {
  return tServer(locale, 'finance.card.waits');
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
