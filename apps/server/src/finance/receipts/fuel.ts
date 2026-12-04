/**
 * Fuel paid with the owner's own money is often for a private car: when the owner books its payment (*Paid with my own
 * money*), the fuel's VAT goes out of the return in the same transaction, through the existing VAT correction, unless
 * they chose to keep it. Nothing changes at the tap, so rejecting the payment's draft leaves the books as they were. Kept
 * VAT, or VAT in a closed month, is listed for the accountant, who can split off the business share
 * (docs/decisions/finance.md, receipts with their payment, and own money).
 */
import type { FinanceReceiptFacts, VatCode } from '@whombat/core';
import { and, eq, inArray } from 'drizzle-orm';
import type { ApplyContext } from '../../commit/types';
import type { Tx } from '../../db/client';
import {
  financeAccounts,
  financeDossiers,
  financeLines,
  financePostings,
  financeProposals,
} from '../../db/schema/index';
import { openItems, postingBounds } from '../booking/facts';
import { lockDossier } from '../documents/commands';
import { setEntryVat } from '../ledger/correct';
import { publishFinanceChanged } from '../module';
import { bookedEntryOf, ownKey } from './items';

const DEDUCTED: ReadonlySet<VatCode> = new Set<VatCode>(['nl_high', 'nl_low']);

/** The receipt's facts with one more check for the accountant. */
async function listForAccountant(
  tx: Tx,
  ctx: Pick<ApplyContext, 'now'>,
  dossierId: string,
  receipt: FinanceReceiptFacts,
): Promise<void> {
  if (receipt.checks.includes('vat_kept_own_money')) return;
  await tx
    .update(financeDossiers)
    .set({ receipt: { ...receipt, checks: [...receipt.checks, 'vat_kept_own_money'] }, updatedAt: ctx.now })
    .where(eq(financeDossiers.id, dossierId));
}

/**
 * Before an own-money payment of a fuel receipt is posted: its VAT goes out (or is listed when kept or in a closed
 * month). Runs only for the draft about to be approved at its version; a replayed approval changes nothing again.
 */
export async function fuelVatOnApproval(
  tx: Tx,
  ctx: ApplyContext,
  input: { proposalId: string; expectedVersion: number; idempotencyKey: string },
  ownerId: string,
): Promise<void> {
  const [row] = await tx
    .select()
    .from(financeProposals)
    .where(and(eq(financeProposals.id, input.proposalId), eq(financeProposals.burrowId, ctx.burrow.id)));
  if (row?.status !== 'draft' || row.version !== input.expectedVersion) return;
  const origin = row.origin;
  if (origin?.kind !== 'item_answer' || origin.answer !== 'own_money' || !origin.fuelVat) return;
  const [replay] = await tx
    .select({ id: financePostings.id })
    .from(financePostings)
    .where(
      and(
        eq(financePostings.burrowId, ctx.burrow.id),
        eq(financePostings.idempotencyKey, input.idempotencyKey),
      ),
    );
  if (replay) return;
  const itemRef = row.lines.find((l) => l.itemRef !== null)?.itemRef;
  if (!itemRef) return;
  // The step belongs to a payment from the owner's own money: a draft that pays from another account (edited before
  // this check was made at the edit) leaves the fuel's VAT as it is.
  const from = row.lines.filter((l) => l.itemRef === null && l.credit > 0).map((l) => l.accountCode);
  const own = await tx
    .select({ code: financeAccounts.code })
    .from(financeAccounts)
    .where(
      and(
        eq(financeAccounts.adminId, row.adminId),
        inArray(financeAccounts.role, ['current_account', 'private_deposits']),
      ),
    );
  if (from.length === 0 || !from.every((code) => own.some((a) => a.code === code))) return;
  const [item] = await openItems(tx, [row.adminId], { side: 'payable', itemRefs: [itemRef] });
  if (!item?.dossierId) return;
  const dossier = await lockDossier(tx, ctx, item.dossierId);
  const receipt = dossier.kind === 'receipt' ? dossier.receipt : null;
  if (!receipt) return;
  // The receipt's facts change below: the owner's apps read its dossier again.
  publishFinanceChanged(ctx, ownerId, row.adminId, ['dossiers']);
  if (origin.fuelVat === 'kept') return listForAccountant(tx, ctx, dossier.id, receipt);

  const closed = (await postingBounds(tx, [row.adminId])).get(row.adminId)?.closedMonths ?? new Set<string>();
  let changed = false;
  // One correction per deducted line (a receipt has one cost line per VAT rate); each makes a new posted copy.
  for (let round = 0; round < 4; round++) {
    const entry = await bookedEntryOf(tx, dossier.id);
    if (!entry) break;
    if (closed.has(entry.entryDate.slice(0, 7))) return listForAccountant(tx, ctx, dossier.id, receipt);
    const lines = await tx
      .select({ id: financeLines.id, vatCode: financeLines.vatCode, role: financeAccounts.role })
      .from(financeLines)
      .innerJoin(financeAccounts, eq(financeAccounts.id, financeLines.accountId))
      .where(eq(financeLines.entryId, entry.id))
      .orderBy(financeLines.lineNo);
    const target = lines.find(
      (l) =>
        l.vatCode !== null &&
        DEDUCTED.has(l.vatCode as VatCode) &&
        l.role !== 'vat_receivable' &&
        l.role !== 'vat_payable',
    );
    if (!target) break;
    await setEntryVat(
      tx,
      ctx,
      {
        entryId: entry.id,
        lineId: target.id,
        vatCode: 'none',
        idempotencyKey: ownKey(),
        reason: 'Fuel paid with own money: its VAT is left out of the return.',
      },
      ownerId,
    );
    changed = true;
  }
  if (!changed) return;
  // Nothing of it is deducted now: the facts say so, and there is no share to split in a mixed return.
  await tx
    .update(financeDossiers)
    .set({
      receipt: { ...receipt, deductible: false, checks: receipt.checks.filter((c) => c !== 'mixed_split') },
      updatedAt: ctx.now,
    })
    .where(eq(financeDossiers.id, dossier.id));
}
