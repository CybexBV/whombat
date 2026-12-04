/**
 * The fuel VAT step of an own-money payment belongs to the payment as it was answered: the item it settles, how much,
 * and the owner's own-money account it comes from. An edit that changes any of those (the cash box instead, another
 * item, another amount) makes it another payment, so the step goes, keep-VAT included; an edit of its words or day
 * leaves it. What the payment says it was (own money or the cash box) follows the account it comes from after such an
 * edit; one from neither stays the answer's payment of its item, so approval keeps checking that item is open, and the
 * apps name it by its account (docs/decisions/finance.md, receipts with their payment, and own money).
 */
import type { AccountRole, DraftOrigin, ProposalLine } from '@whombat/core';

/** What a payment moves: each line's account, sides and item, in a fixed order. */
function terms(lines: readonly ProposalLine[]): string {
  return lines
    .map((l) => [l.accountCode, l.debit, l.credit, l.itemRef ?? ''].join('\0'))
    .sort()
    .join('\n');
}

/** The roles of the owner's own money: the BV's current account, the eenmanszaak's private deposits. */
const OWN_MONEY: ReadonlySet<string> = new Set(['current_account', 'private_deposits']);

/**
 * The draft's origin after its lines changed: when the payment's terms changed, without its fuel VAT step, saying
 * the cash box or own money by the account it now comes from (`roleOf` an account code), else keeping its answer.
 */
export function originAfterEdit(
  origin: DraftOrigin | null,
  before: readonly ProposalLine[],
  after: readonly ProposalLine[],
  roleOf: (code: string) => AccountRole | null,
): DraftOrigin | null {
  if (origin?.kind !== 'item_answer') return origin;
  if (terms(before) === terms(after)) return origin;
  const roles = after.filter((l) => l.itemRef === null).map((l) => roleOf(l.accountCode));
  if (roles.includes('cash')) return { kind: 'item_answer', answer: 'cash' };
  if (roles.some((r) => r !== null && OWN_MONEY.has(r))) return { kind: 'item_answer', answer: 'own_money' };
  return { kind: 'item_answer', answer: origin.answer };
}
