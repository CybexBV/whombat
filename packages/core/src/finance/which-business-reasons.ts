/**
 * Why Whombat leans to an answer of “Which business?” (docs/architecture/finance.md, To do): a few words beside each
 * choice, from evidence the box has already. The business whose bank account paid the documents; the business whose
 * own address they are sent to; where the supplier's earlier documents went (a business, or *Private*); and, for
 * *Private*, documents addressed to a person who is none of the businesses. The likely answer is the best evidenced
 * one: the business that paid most of them, else the one business they were sent to, else the one business (or
 * *Private*) all the supplier's earlier documents went to. Only ever a reason beside a choice: nothing is answered by
 * it. Pure.
 */
import type { InvoiceParty, PostalAddress } from '../domain/finance.js';
import { addressKey, type GroupingBusiness, personAddressee } from './which-business.js';

/** What a reason rests on. */
export type BusinessReasonWhy =
  | 'paid_from'
  | 'billed_to'
  | 'earlier_invoices'
  | 'addressed_to_person'
  | 'earlier_private';

/** One reason, for a business (`administrationId`) or for *Private* (null), and how many documents it rests on. */
export interface BusinessReason {
  administrationId: string | null;
  why: BusinessReasonWhy;
  count: number;
}

export type LikelyAnswer = { to: 'business'; administrationId: string } | { to: 'private' };

/** A business as the reasons read it: what it is known by, and its own addresses. */
export type ReasonBusiness = GroupingBusiness & { id: string; addresses: readonly PostalAddress[] };

/** The evidence of one document or one group of them. */
export interface WhichBusinessEvidence {
  /** Per business, how many of the documents its bank account paid. */
  paidFrom: Readonly<Record<string, number>>;
  /** Per business, how many of the supplier's earlier documents went to it. */
  earlier: Readonly<Record<string, number>>;
  /** How many of the supplier's earlier documents the owner said were private. */
  earlierPrivate: number;
  /** The documents' buyers as read. */
  buyers: readonly Pick<InvoiceParty, 'name' | 'vatId' | 'registrationId' | 'address'>[];
}

/** The one key with the highest count, or null on a tie or when there is none. */
function top(counts: Readonly<Record<string, number>>): string | null {
  const sorted = Object.entries(counts)
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1]);
  const [first, second] = sorted;
  return first && (!second || second[1] < first[1]) ? first[0] : null;
}

/** The reasons for each choice, the strongest first, and the likely answer when the evidence points to one. */
export function whichBusinessReasons(
  evidence: WhichBusinessEvidence,
  businesses: readonly ReasonBusiness[],
): { reasons: BusinessReason[]; likely: LikelyAnswer | null } {
  const known = new Set(businesses.map((b) => b.id));
  const counted = (counts: Readonly<Record<string, number>>) =>
    Object.fromEntries(Object.entries(counts).filter(([id, n]) => known.has(id) && n > 0));
  const paid = counted(evidence.paidFrom);
  const earlier = counted(evidence.earlier);

  // Sent to a business's own address (a sole trader's home is often the business's address too).
  const billed: Record<string, number> = {};
  const keysOf = new Map(
    businesses.map((b) => [b.id, new Set(b.addresses.flatMap((a) => addressKey(a) ?? []))] as const),
  );
  let persons = 0;
  for (const buyer of evidence.buyers) {
    const key = addressKey(buyer.address);
    if (key) for (const [id, keys] of keysOf) if (keys.has(key)) billed[id] = (billed[id] ?? 0) + 1;
    if (personAddressee(buyer, businesses)) persons++;
  }

  const reasons: BusinessReason[] = [];
  const add = (why: BusinessReasonWhy, counts: Readonly<Record<string, number>>) => {
    for (const [administrationId, count] of Object.entries(counts).sort((a, b) => b[1] - a[1]))
      reasons.push({ administrationId, why, count });
  };
  add('paid_from', paid);
  add('billed_to', billed);
  add('earlier_invoices', earlier);
  if (persons > 0) reasons.push({ administrationId: null, why: 'addressed_to_person', count: persons });
  if (evidence.earlierPrivate > 0)
    reasons.push({ administrationId: null, why: 'earlier_private', count: evidence.earlierPrivate });

  const business = (id: string | null): LikelyAnswer | null =>
    id ? { to: 'business', administrationId: id } : null;
  const billedTo = Object.keys(billed);
  const earlierTo = Object.keys(earlier);
  const likely =
    business(top(paid)) ??
    (Object.keys(paid).length === 0 && billedTo.length === 1 ? business(billedTo[0] ?? null) : null) ??
    (Object.keys(paid).length === 0 && billedTo.length === 0
      ? earlierTo.length === 1 && evidence.earlierPrivate === 0
        ? business(earlierTo[0] ?? null)
        : earlierTo.length === 0 && evidence.earlierPrivate > 0
          ? ({ to: 'private' } as const)
          : null
      : null);
  return { reasons, likely };
}
