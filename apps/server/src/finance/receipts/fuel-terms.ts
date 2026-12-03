/**
 * The fuel VAT step of an own-money payment belongs to the payment as it was answered: the item it settles, how much,
 * and the owner's own-money account it comes from. An edit that changes any of those (the cash box instead, another
 * item, another amount) makes it another payment, so the step goes, keep-VAT included; an edit of its words or day
 * leaves it (docs/decisions/finance.md, receipts with their payment, and own money).
 */
import type { DraftOrigin, ProposalLine } from '@whombat/core';

/** What a payment moves: each line's account, sides and item, in a fixed order. */
function terms(lines: readonly ProposalLine[]): string {
  return lines
    .map((l) => [l.accountCode, l.debit, l.credit, l.itemRef ?? ''].join('\0'))
    .sort()
    .join('\n');
}

/** The draft's origin after its lines changed: without its fuel VAT step when the payment's terms changed. */
export function originAfterEdit(
  origin: DraftOrigin | null,
  before: readonly ProposalLine[],
  after: readonly ProposalLine[],
): DraftOrigin | null {
  if (origin?.kind !== 'item_answer' || !origin.fuelVat) return origin;
  if (terms(before) === terms(after)) return origin;
  return { kind: 'item_answer', answer: origin.answer };
}
