/**
 * A receipt photo *Add receipt* sent up early, for AI to read while the owner types, that the owner then cancelled or
 * replaced with another photo (`finance_drop_early_receipt`). Its read stops and its dossier goes, so nothing stays
 * behind in To do; the file stays in the archive, as every original does, and its upload is marked dropped so the
 * catch-up round doesn't read it into a dossier again. The same file sent up again later is a new upload, read anew.
 *
 * Only a receipt nobody typed, planned, paid or linked yet, made from an upload of the owner's, is dropped: anything
 * else is left as it is.
 */
import { FinanceDocumentId } from '@whombat/core';
import { and, eq, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  financeAcceptedTwinPairs,
  financeAiReads,
  financeDocumentSources,
  financeDossierDocuments,
  financeDossiers,
  financeProposals,
  financeQuestions,
} from '../../db/schema/index';
import { forbidden } from '../../lib/errors';
import { DROPPED_UPLOAD } from '../documents/intake';
import { financeCommand, publishFinanceChanged } from '../module';
import { paymentWaitsOn } from '../receipts/follow';
import { stopAiReads } from './consent';

export const financeDropEarlyReceipt = financeCommand({
  name: 'finance_drop_early_receipt',
  schema: z.object({ documentId: FinanceDocumentId }),
  async apply(tx, ctx, input, { ownerId }): Promise<{ dropped: boolean }> {
    if (ctx.actor.kind !== 'person') throw forbidden('Only the owner drops a receipt they didn’t save.');
    const sources = await tx
      .select({ source: financeDocumentSources.source, sourceRef: financeDocumentSources.sourceRef })
      .from(financeDocumentSources)
      .where(
        and(
          eq(financeDocumentSources.burrowId, ctx.burrow.id),
          eq(financeDocumentSources.documentId, input.documentId),
        ),
      );
    // Sent up as a receipt, and only that way: a file that also came by mail or as an invoice stays.
    const asReceipt = sources.filter((s) => s.source === 'upload' && s.sourceRef.purpose === 'receipt');
    if (asReceipt.length === 0 || asReceipt.length !== sources.length) return { dropped: false };

    const links = await tx
      .select({ dossierId: financeDossierDocuments.dossierId })
      .from(financeDossierDocuments)
      .where(eq(financeDossierDocuments.documentId, input.documentId));
    const dossierIds = [...new Set(links.map((l) => l.dossierId))];
    if (dossierIds.length > 1) return { dropped: false };
    const dossierId = dossierIds[0];
    if (dossierId) {
      const [row] = await tx
        .select()
        .from(financeDossiers)
        .where(and(eq(financeDossiers.id, dossierId), eq(financeDossiers.burrowId, ctx.burrow.id)))
        .for('update');
      if (row?.kind !== 'receipt' || row.receipt !== null || row.status === 'booked')
        return { dropped: false };
      const [others, proposals, twins, pointers] = await Promise.all([
        tx
          .select({ n: sql<number>`count(*)::int` })
          .from(financeDossierDocuments)
          .where(eq(financeDossierDocuments.dossierId, row.id)),
        tx
          .select({ id: financeProposals.id })
          .from(financeProposals)
          .where(eq(financeProposals.dossierId, row.id))
          .limit(1),
        tx
          .select({ one: sql`1` })
          .from(financeAcceptedTwinPairs)
          .where(
            or(
              eq(financeAcceptedTwinPairs.dossierAId, row.id),
              eq(financeAcceptedTwinPairs.dossierBId, row.id),
              eq(financeAcceptedTwinPairs.ordinaryDossierId, row.id),
            ),
          )
          .limit(1),
        tx
          .select({ id: financeDossiers.id })
          .from(financeDossiers)
          .where(or(eq(financeDossiers.duplicateOf, row.id), eq(financeDossiers.relatedDossierId, row.id)))
          .limit(1),
      ]);
      if (
        (others[0]?.n ?? 0) > 1 ||
        proposals.length > 0 ||
        twins.length > 0 ||
        pointers.length > 0 ||
        (await paymentWaitsOn(tx, ctx.burrow.id, row))
      )
        return { dropped: false };

      // Its read stops the way every read ends, then the dossier and what hangs on it go.
      await stopAiReads(tx, ctx, { dossierId: row.id }, 'stopped', { dossiers: false });
      await tx.delete(financeAiReads).where(eq(financeAiReads.dossierId, row.id));
      await tx.delete(financeQuestions).where(eq(financeQuestions.dossierId, row.id));
      await tx.delete(financeDossierDocuments).where(eq(financeDossierDocuments.dossierId, row.id));
      await tx.delete(financeDossiers).where(eq(financeDossiers.id, row.id));
      publishFinanceChanged(ctx, ownerId, row.adminId, ['dossiers', 'questions', 'documents']);
    }
    await tx
      .update(financeDocumentSources)
      .set({
        sourceRef: sql`${financeDocumentSources.sourceRef} || ${JSON.stringify({ [DROPPED_UPLOAD]: true })}::jsonb`,
      })
      .where(
        and(
          eq(financeDocumentSources.burrowId, ctx.burrow.id),
          eq(financeDocumentSources.documentId, input.documentId),
        ),
      );
    await ctx.emit({
      type: 'finance.receipt_dropped',
      kind: 'System',
      text: null,
      where: null,
      payload: { documentId: input.documentId, ...(dossierId ? { dossierId } : {}) },
    });
    return { dropped: true };
  },
});
