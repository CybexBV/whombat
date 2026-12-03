/**
 * A credit note follows its invoice's rate (docs/architecture/finance.md, “ECB rates”). When an invoice in another
 * currency is booked, drafted at the owner's rate, or its draft changes, a draft Whombat made of a credit note linked to
 * it at another rate (`creditRateMoved`) goes, and the credit note is planned again: booking drafts it at the rate the
 * invoice holds now, or the owner is asked when that would credit more than is still open. A draft the owner or the
 * assistant made, with the rate they gave, stays theirs; approval and the live check refuse a stale one all the same.
 */
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { ApplyContext } from '../../commit/types';
import type { Tx } from '../../db/client';
import { financeDossiers, financeProposals } from '../../db/schema/index';
import { dayIn } from '../dates';
import { saveDossier } from '../documents/save';
import { publishFinanceChanged } from '../module';
import { creditRateMoved } from './credit-check';

export async function redraftLinkedCredits(
  tx: Tx,
  ctx: ApplyContext,
  invoiceId: string | null,
  ownerId: string,
): Promise<void> {
  if (!invoiceId) return;
  const notes = await tx
    .select()
    .from(financeDossiers)
    .where(
      and(
        eq(financeDossiers.relatedDossierId, invoiceId),
        eq(financeDossiers.status, 'proposed'),
        inArray(financeDossiers.kind, ['purchase_credit_note', 'sales_credit_note']),
      ),
    )
    .for('update');
  for (const note of notes) {
    const live = await tx
      .select({
        id: financeProposals.id,
        status: financeProposals.status,
        madeBy: financeProposals.madeBy,
        lines: financeProposals.lines,
      })
      .from(financeProposals)
      .where(
        and(eq(financeProposals.dossierId, note.id), inArray(financeProposals.status, ['draft', 'approved'])),
      );
    const [draft] = live;
    if (live.length !== 1 || draft?.status !== 'draft' || !(await creditRateMoved(tx, note, draft))) continue;
    await tx
      .update(financeProposals)
      .set({ status: 'superseded', version: sql`${financeProposals.version} + 1`, updatedAt: ctx.now })
      .where(eq(financeProposals.id, draft.id));
    // Planned as it stands: `ready` again, and booking drafts it, unless the credit now asks about its link.
    await saveDossier(
      tx,
      ctx,
      { ...note, version: note.version + 1 },
      {
        ownerId,
        plan: { today: dayIn(ctx.now, ctx.burrow.timeZone), promote: true, duplicates: 'keep' },
        settled: { by: null },
        from: note.adminId,
      },
    );
    publishFinanceChanged(ctx, ownerId, note.adminId, ['proposals']);
  }
}
