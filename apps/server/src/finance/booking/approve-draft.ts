/**
 * Booking a draft as *Book* books it (docs/architecture/finance.md): posts it through the ledger port
 * (`ledger/approve.ts`), then what a booking changes besides: its dossier and bank line booked, defaults and the
 * payment's account learned, credit notes drafted again, the line's questions settled and the Inbox told. Shared by
 * `finance_approve_proposal` and by an invoice booked together with its payment (`book-pair.ts`).
 */
import type { ApplyContext } from '../../commit/types';
import type { Tx } from '../../db/client';
import { publishHomeChanged } from '../../home/notify';
import { redraftLinkedCredits } from '../fx/credit-redraft';
import { type ApproveInput, type ApproveResult, approveAndPost } from '../ledger/approve';
import { publishFinanceChanged } from '../module';
import { fuelVatOnApproval } from '../receipts/fuel';
import { endLineHold } from '../receipts/holds';
import { settleBankLineQuestions } from './bank-lines';
import { afterPosting } from './proposals';
import { emitItemsBooked } from './rematch';

/** Settles questions and tells the owner's apps and Inbox about the administrations whose questions closed. */
export async function settledQuestions(
  ctx: ApplyContext,
  ownerId: string,
  settle: () => Promise<string[]>,
): Promise<void> {
  const admins = await settle();
  for (const admin of admins) publishFinanceChanged(ctx, ownerId, admin, ['questions', 'bank', 'proposals']);
  if (admins.length > 0) publishHomeChanged(ctx, [ownerId], ['needsYou']);
}

/** Books one draft and what follows from it; the same key again answers the first booking (`replay`). */
export async function approveDraft(
  tx: Tx,
  ctx: ApplyContext,
  input: ApproveInput,
  ownerId: string,
): Promise<ApproveResult> {
  // Fuel paid with own money: its VAT goes out together with the payment, never before it is approved.
  await fuelVatOnApproval(tx, ctx, input, ownerId);
  const out = await approveAndPost(tx, ctx, input, ownerId);
  if (out.replay) return out;
  await afterPosting(tx, ctx, out.proposal, ownerId);
  // A booked invoice's credit notes Whombat drafted at another rate are drafted again at the booked one.
  await redraftLinkedCredits(tx, ctx, out.proposal.dossierId, ownerId);
  emitItemsBooked(ctx, out.proposal);
  const lineId = out.proposal.bankLineId;
  if (lineId) {
    // A line booked is done: a receipt added to it lets it go, so its reversal leaves the line free.
    await endLineHold(tx, ctx, lineId, ownerId, out.proposal.adminId);
    await settledQuestions(ctx, ownerId, () => settleBankLineQuestions(tx, ctx, lineId, 'booked'));
  }
  // Posting a bank line or an open-item line can change waiting-line or overdue-sales Inbox reminders.
  if (lineId || out.proposal.lines.some((l) => l.itemRef !== null)) {
    publishHomeChanged(ctx, [ownerId], ['needsYou']);
  }
  return out;
}
