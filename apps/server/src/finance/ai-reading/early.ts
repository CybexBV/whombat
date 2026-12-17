/**
 * A receipt photo *Add receipt* sent up early, for AI to read while the owner types, that the owner then cancelled or
 * replaced with another photo (`finance_drop_early_receipt`). The archive keeps one document per file, so the drop
 * names the upload: only that upload is marked dropped, and the catch-up round doesn't read it into a dossier again.
 * Its receipt goes, read stopped, only when nothing else wants the file: no other upload or mail of the same file
 * still counts, and nobody typed, edited, answered, planned, paid or linked the receipt yet. The file stays in the archive, as every
 * original does; the same file sent up again later is a new upload, read anew.
 */
import { FinanceDocumentId, FinanceUploadId } from '@whombat/core';
import { and, eq, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  financeAcceptedTwinPairs,
  financeAiReads,
  financeDocumentSources,
  financeDocuments,
  financeDossierDocuments,
  financeDossiers,
  financeProposals,
  financeQuestions,
} from '../../db/schema/index';
import { publishHomeChanged } from '../../home/notify';
import { forbidden } from '../../lib/errors';
import { DROPPED_UPLOAD } from '../documents/intake';
import { financeCommand, publishFinanceChanged } from '../module';
import { paymentWaitsOn } from '../receipts/follow';
import { stopAiReads } from './consent';

export const financeDropEarlyReceipt = financeCommand({
  name: 'finance_drop_early_receipt',
  schema: z.object({ documentId: FinanceDocumentId, uploadId: FinanceUploadId }),
  async apply(tx, ctx, input, { ownerId }): Promise<{ dropped: boolean }> {
    if (ctx.actor.kind !== 'person') throw forbidden('Only the owner drops a receipt they didn’t save.');
    // The document first, as storing what was read takes it, so the two always meet in the same order.
    const [document] = await tx
      .select({ id: financeDocuments.id })
      .from(financeDocuments)
      .where(and(eq(financeDocuments.id, input.documentId), eq(financeDocuments.burrowId, ctx.burrow.id)))
      .for('update');
    if (!document) return { dropped: false };
    const sources = await tx
      .select({
        id: financeDocumentSources.id,
        source: financeDocumentSources.source,
        sourceRef: financeDocumentSources.sourceRef,
      })
      .from(financeDocumentSources)
      .where(
        and(
          eq(financeDocumentSources.burrowId, ctx.burrow.id),
          eq(financeDocumentSources.documentId, document.id),
        ),
      );
    const mine = sources.find(
      (s) =>
        s.source === 'upload' && s.sourceRef.purpose === 'receipt' && s.sourceRef.uploadId === input.uploadId,
    );
    if (!mine) return { dropped: false };
    const markDropped = () =>
      tx
        .update(financeDocumentSources)
        .set({
          sourceRef: sql`${financeDocumentSources.sourceRef} || ${JSON.stringify({ [DROPPED_UPLOAD]: true })}::jsonb`,
        })
        .where(eq(financeDocumentSources.id, mine.id));
    // The same file also came another way (picked again from To do, sent up twice, by mail): its receipt is that
    // way's, and stays. This upload no longer counts, so a later drop of the other one isn't held up by it.
    // An accountant's original carries the dropped mark only for older releases' sake: it still keeps the file.
    if (
      sources.some(
        (s) =>
          s.id !== mine.id && (s.sourceRef[DROPPED_UPLOAD] !== true || s.sourceRef.purpose === 'accountant'),
      )
    ) {
      await markDropped();
      return { dropped: false };
    }

    const links = await tx
      .select({ dossierId: financeDossierDocuments.dossierId })
      .from(financeDossierDocuments)
      .where(eq(financeDossierDocuments.documentId, document.id));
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
      const [others, proposals, twins, pointers, answered] = await Promise.all([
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
        tx
          .select({ id: financeQuestions.id })
          .from(financeQuestions)
          .where(and(eq(financeQuestions.dossierId, row.id), eq(financeQuestions.status, 'answered')))
          .limit(1),
      ]);
      // What someone saved on its page (a field edited, a question answered) is theirs: it stays.
      const saved =
        answered.length > 0 ||
        Object.values(row.evidence).some((e) => e.source === 'person' || e.source === 'assistant');
      if (
        saved ||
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
      // Its questions were in the owner's Needs you on Home too.
      publishHomeChanged(ctx, [ownerId], ['needsYou']);
    }
    await markDropped();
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
