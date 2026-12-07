/**
 * A payment and the one invoice it pays, booked in one tap (`finance.bookPair`, docs/architecture/finance.md, To do).
 * To do offers it where a waiting payment and an invoice fit each other only (`todo-pairs.ts`); the tap books exactly
 * what the row showed, or refuses as `stale`. With the payment's line locked it weighs the payment again as To do
 * weighs it (`pairOfLine`): when the payment pairs with another invoice now, or with none (another invoice of the same
 * amount came in, its account turned out to be another supplier's), nothing is booked. Then:
 * - with the invoice's draft, the draft is booked with what *Book all* checks (its problems and what it still has to
 *   be looked at for), then the payment is drafted against the open item that booking made, as *Pays an invoice*
 *   drafts it (`payBankLineItem`), and booked with the same checks, but for another bill of the same amount: the pair
 *   weighed that already, among the supplier's own bills, where `look` counts every supplier's;
 * - with an invoice booked already, only the payment, drafted and booked the same way.
 * The payment settles what is open on the invoice exactly. It all runs in the command's one transaction, so when any
 * part refuses nothing is booked. The tap's key makes the invoice's booking `<key>-inv` and the payment's `<key>-pay`:
 * the same tap again answers the first one and books nothing more.
 */

import type { FinanceBookPairBody } from '@whombat/core';
import { isPaymentPairKind, type PaymentPairKind } from '@whombat/core/finance';
import { and, eq, inArray } from 'drizzle-orm';
import type { ApplyContext } from '../../commit/types';
import type { Tx } from '../../db/client';
import { financeBankLines, financeDossiers, financePostings, financeProposals } from '../../db/schema/index';
import { badRequest, notFound } from '../../lib/errors';
import type { BankLineRow } from '../bank/views';
import { financeError } from '../module';
import { pairOfLine } from '../todo-pairs';
import type { ProposalRow } from '../views';
import { approveDraft } from './approve-draft';
import { openItems } from './facts';
import { payBankLineItem } from './pays-item';

export interface BookPairResult {
  /** The invoice's booking; null when it was booked already. */
  invoice: ProposalRow | null;
  payment: ProposalRow;
  line: BankLineRow;
}

const SIDE: Readonly<Record<PaymentPairKind, 'receivable' | 'payable'>> = {
  purchase_invoice: 'payable',
  purchase_credit_note: 'payable',
  sales_invoice: 'receivable',
  sales_credit_note: 'receivable',
};

const MOVED = 'This invoice or its payment changed. Look at them again.';

/** What a payment of `amount` takes off an item on `side`: the money's way the item is owed. */
const settles = (side: 'receivable' | 'payable', amount: number) =>
  side === 'receivable' ? amount : -amount;

async function proposalRow(tx: Tx, burrowId: string, id: string): Promise<ProposalRow> {
  const [row] = await tx
    .select()
    .from(financeProposals)
    .where(and(eq(financeProposals.id, id), eq(financeProposals.burrowId, burrowId)));
  if (!row) throw notFound('Proposal');
  return row;
}

async function lineRow(tx: Tx, burrowId: string, id: string, lock: boolean): Promise<BankLineRow> {
  const q = tx
    .select()
    .from(financeBankLines)
    .where(and(eq(financeBankLines.id, id), eq(financeBankLines.burrowId, burrowId)));
  const [row] = lock ? await q.for('update') : await q;
  if (!row) throw notFound('Bank line');
  return row;
}

/** The first tap's bookings when its key was used before: the payment's is there only once all of it was booked. */
async function earlierTap(
  tx: Tx,
  burrowId: string,
  keys: { invoice: string; payment: string },
  bankLineId: string,
): Promise<BookPairResult | null> {
  const rows = await tx
    .select({ key: financePostings.idempotencyKey, proposalId: financePostings.proposalId })
    .from(financePostings)
    .where(
      and(
        eq(financePostings.burrowId, burrowId),
        inArray(financePostings.idempotencyKey, [keys.invoice, keys.payment]),
      ),
    );
  const paid = rows.find((r) => r.key === keys.payment);
  if (!paid?.proposalId) return null;
  const payment = await proposalRow(tx, burrowId, paid.proposalId);
  if (payment.bankLineId !== bankLineId) throw financeError('stale', 'That key was used for something else.');
  const booked = rows.find((r) => r.key === keys.invoice);
  return {
    invoice: booked?.proposalId ? await proposalRow(tx, burrowId, booked.proposalId) : null,
    payment,
    line: await lineRow(tx, burrowId, bankLineId, false),
  };
}

/** Books the pair (see the header). `ownerId` is the approver: only the owner books. */
export async function bookPair(
  tx: Tx,
  ctx: ApplyContext,
  input: FinanceBookPairBody & { bankLineId: string; protocolMinor?: number | undefined },
  ownerId: string,
): Promise<BookPairResult> {
  if ((input.proposal === null) === (input.item === null)) {
    throw badRequest('Give the invoice’s draft or its open item, not both.');
  }
  const burrowId = ctx.burrow.id;
  const keys = { invoice: `${input.idempotencyKey}-inv`, payment: `${input.idempotencyKey}-pay` };
  const earlier = await earlierTap(tx, burrowId, keys, input.bankLineId);
  if (earlier) return earlier;

  const line = await lineRow(tx, burrowId, input.bankLineId, true);
  if (line.status !== 'new' || line.proposalId !== null) throw financeError('stale', MOVED);
  const minor = input.protocolMinor !== undefined ? { protocolMinor: input.protocolMinor } : {};
  const pair = await pairOfLine(tx, burrowId, line);

  let invoice: ProposalRow | null = null;
  let item: { itemRef: string; side: 'receivable' | 'payable'; dossierId: string | null };
  if (input.proposal) {
    const draft = await proposalRow(tx, burrowId, input.proposal.id);
    const [dossier] = draft.dossierId
      ? await tx
          .select({ kind: financeDossiers.kind })
          .from(financeDossiers)
          .where(eq(financeDossiers.id, draft.dossierId))
      : [];
    // Only an invoice's own draft in the payment's business, the one the payment still pairs with: a payment's draft
    // or a receipt is another thing.
    if (!dossier || !isPaymentPairKind(dossier.kind) || draft.bankLineId || draft.adminId !== line.adminId) {
      throw financeError('stale', MOVED);
    }
    if (pair?.kind !== 'dossier' || pair.dossierId !== draft.dossierId) throw financeError('stale', MOVED);
    const out = await approveDraft(
      tx,
      ctx,
      {
        proposalId: draft.id,
        expectedVersion: input.proposal.expectedVersion,
        idempotencyKey: keys.invoice,
        checkAsBookAll: true,
        ...minor,
      },
      ownerId,
    );
    invoice = out.proposal;
    const refs = [...new Set(invoice.lines.flatMap((l) => (l.itemRef ? [l.itemRef] : [])))];
    const [itemRef] = refs;
    if (refs.length !== 1 || !itemRef) throw financeError('stale', MOVED);
    const side = SIDE[dossier.kind];
    // The item as the books hold it now: a credit note's item is its invoice's, whose document *Pays an invoice* names.
    const [open] = await openItems(tx, [line.adminId], { side, itemRefs: [itemRef] });
    if (!open || open.documentCount > 1) throw financeError('stale', MOVED);
    item = { itemRef, side, dossierId: open.dossierId };
  } else {
    const shown = input.item as NonNullable<FinanceBookPairBody['item']>;
    if (settles(shown.side, line.amount) !== shown.open) throw financeError('stale', MOVED);
    if (
      pair?.kind !== 'item' ||
      pair.itemRef !== shown.itemRef ||
      pair.side !== shown.side ||
      pair.open !== shown.open
    )
      throw financeError('stale', MOVED);
    const [open] = await openItems(tx, [line.adminId], { side: shown.side, itemRefs: [shown.itemRef] });
    if (!open) throw financeError('stale', MOVED);
    item = { itemRef: shown.itemRef, side: shown.side, dossierId: open.dossierId };
  }

  const payment = await bookItemPayment(tx, ctx, line, item, { key: keys.payment, ...minor }, ownerId);
  return { invoice, payment, line: await lineRow(tx, burrowId, line.id, false) };
}

/**
 * The payment's half of a pair: drafted against the item for exactly what is open, as *Pays an invoice* drafts it, and
 * booked with what *Book all* checks but for another bill of the same amount, which the pair weighed already. Shared by
 * the tap and by what Whombat pairs by itself (`sure-pairs.ts`, `pairedBy`), whose key is the drafted payment's own.
 */
export async function bookItemPayment(
  tx: Tx,
  ctx: ApplyContext,
  line: BankLineRow,
  item: { itemRef: string; side: 'receivable' | 'payable'; dossierId: string | null },
  opts: {
    key: string | ((proposalId: string) => string);
    protocolMinor?: number;
    pairedBy?: 'whombat';
  },
  ownerId: string,
): Promise<ProposalRow> {
  // The payment takes exactly what is open: *Pays an invoice* refuses as stale when the item holds more or less.
  const open = settles(item.side, line.amount);
  const drafted = await payBankLineItem(
    tx,
    ctx,
    {
      bankLineId: line.id,
      itemRef: item.itemRef,
      side: item.side,
      dossierId: item.dossierId,
      open,
      applied: open,
      replacesDraft: null,
    },
    ownerId,
    opts.pairedBy ? { pairedBy: opts.pairedBy } : {},
  );
  const paid = await approveDraft(
    tx,
    ctx,
    {
      proposalId: drafted.proposal.id,
      expectedVersion: drafted.proposal.version,
      idempotencyKey: typeof opts.key === 'string' ? opts.key : opts.key(drafted.proposal.id),
      checkAsBookAll: true,
      // Another supplier's bill of the same amount is no doubt here: the pair took this payment for this supplier's one
      // bill by its name or account, and set it apart from the supplier's own bills of that amount.
      weighed: ['same_amount_other_item'],
      ...(opts.protocolMinor !== undefined ? { protocolMinor: opts.protocolMinor } : {}),
    },
    ownerId,
  );
  return paid.proposal;
}
