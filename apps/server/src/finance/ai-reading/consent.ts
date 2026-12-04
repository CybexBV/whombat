/**
 * The owner's consent to one Finance AI read, checked whenever it matters (docs/decisions/finance.md): before the turn
 * starts, before each file of the document goes to the runner, and before what the model reported counts. A read holds
 * only while the dossier still belongs to the business it was started for, that business still has AI reading on with
 * the same model, the place a document goes is still the one the owner agreed to (`route`), the document is still on
 * the dossier and the owner didn't make it private. Changing any of those stops the business's reads (`stopAiReads`),
 * and every read that ends without a report ends the same way (`endAiReads`).
 */
import {
  type DossierStatus,
  type FinanceAiModelWhere,
  type FinanceAiReadProblem,
  sameAiRoute,
} from '@whombat/core';
import { requiredMissing } from '@whombat/core/finance';
import { and, asc, eq, inArray, ne } from 'drizzle-orm';
import type { ApplyContext } from '../../commit/types';
import type { Db, Tx } from '../../db/client';
import {
  dispatches,
  financeAdministrations,
  financeAiReads,
  financeDocumentSources,
  financeDocuments,
  financeDossierDocuments,
  financeDossiers,
} from '../../db/schema/index';
import { interruptActivity, publishDispatch } from '../../runtime/activity';
import { meantForDossier } from '../documents/intake';
import type { DossierRow } from '../documents/views';
import { financeEnabled } from '../module';
import { disposeReadScan } from './scan-cache';

export type FinanceAiReadRow = typeof financeAiReads.$inferSelect;

/** Statuses that never run AI reading. */
export const SKIP_STATUSES: ReadonlySet<DossierStatus> = new Set([
  'booked',
  'proposed',
  'not_invoice',
  'duplicate',
]);

/**
 * Whether a dossier needs AI reading automatically when its business has AI reading turned on:
 * - A receipt photo or receipt PDF missing required receipt fields (and without an owner-typed receipt yet).
 * - A document the PDF reader couldn't read (`problem === 'no_text'`), or a PDF whose deterministic reader left
 *   any required invoice field missing (`requiredMissing`: document type, invoice number, issue date, currency,
 *   total, or supplier name).
 */
export function dossierNeedsAutoAiRead(row: DossierRow): boolean {
  if (SKIP_STATUSES.has(row.status as DossierStatus) || row.privateAt || row.setAsideAt) return false;
  if (row.receipt) return false;
  if (row.aiRead?.status === 'reading' || row.aiRead?.status === 'done') return false;
  if (Object.values(row.evidence).some((e) => e.source === 'ubl' || e.source === 'person')) return false;

  if (row.kind === 'receipt') {
    if (row.problem === 'no_text') return true;
    if (row.problem !== null) return false;
    return requiredMissing({ ...row.fields, documentType: 'receipt' }).length > 0;
  }
  if (row.problem === 'no_text') return true;
  if (row.problem !== null) return false;
  // A PDF that had text, yet the PDF reader left a required invoice field missing.
  return row.extractorVersion?.startsWith('pdf-') === true && requiredMissing(row.fields).length > 0;
}

/** Resolves the unambiguous business id governing a dossier (its own `adminId`, or a single explicit upload/mail source). */
export async function governingAdminIdOf(
  tx: Db | Tx,
  row: Pick<DossierRow, 'id' | 'adminId'>,
): Promise<string | null> {
  if (row.adminId) return row.adminId;
  const sources = (
    await tx
      .select({ source: financeDocumentSources.source, sourceRef: financeDocumentSources.sourceRef })
      .from(financeDossierDocuments)
      .innerJoin(
        financeDocumentSources,
        eq(financeDocumentSources.documentId, financeDossierDocuments.documentId),
      )
      .where(eq(financeDossierDocuments.dossierId, row.id))
  ).filter(meantForDossier);

  const uploadAdmins = new Set<string>();
  for (const s of sources) {
    if (s.source === 'upload' && typeof s.sourceRef.administrationId === 'string') {
      uploadAdmins.add(s.sourceRef.administrationId);
    }
  }
  if (uploadAdmins.size === 1) return [...uploadAdmins][0] ?? null;
  if (uploadAdmins.size > 1) return null;

  const mailAdmins = new Set<string>();
  for (const s of sources) {
    if (s.source === 'mail' && Array.isArray(s.sourceRef.adminIds) && s.sourceRef.adminIds.length === 1) {
      const only = s.sourceRef.adminIds[0];
      if (typeof only === 'string') mailAdmins.add(only);
    }
  }
  return mailAdmins.size === 1 ? ([...mailAdmins][0] ?? null) : null;
}

/** Picks the primary readable image or PDF document attached to a dossier (never XML/UBL). */
export async function readableDocumentOf(
  tx: Db | Tx,
  dossierId: string,
): Promise<{ id: string; mediaType: string } | null> {
  const docs = await tx
    .select({
      id: financeDocuments.id,
      mediaType: financeDocuments.mediaType,
      role: financeDossierDocuments.role,
    })
    .from(financeDossierDocuments)
    .innerJoin(financeDocuments, eq(financeDocuments.id, financeDossierDocuments.documentId))
    .where(eq(financeDossierDocuments.dossierId, dossierId))
    .orderBy(asc(financeDossierDocuments.createdAt), asc(financeDocuments.id));

  // If a UBL copy is already on this dossier, deterministic UBL wins — no AI reading.
  if (docs.some((d) => d.role === 'ubl' || d.mediaType.toLowerCase().includes('xml'))) return null;
  const hit = docs.find((d) => {
    const mt = d.mediaType.toLowerCase();
    return mt.startsWith('image/') || mt === 'application/pdf';
  });
  return hit ? { id: hit.id, mediaType: hit.mediaType } : null;
}

/**
 * Why this read may not go on now, or null when it may: `stopped` (the read ended, Finance or the business's AI reading
 * is off, another model was picked, the dossier moved to another business, was made private or finished, its receipt
 * was typed, or the document left it), `route_changed` (where the model runs is not where the owner agreed a document goes), or
 * `provider_not_ready` (the model can't be reached where it is set up). `route` is where a document would go right now
 * (`currentAiRoute`), worked out outside the transaction.
 */
export async function aiReadRefusal(
  db: Db | Tx,
  read: FinanceAiReadRow,
  route: FinanceAiModelWhere | null,
): Promise<FinanceAiReadProblem | null> {
  if (read.state !== 'reading') return 'stopped';
  if (!(await financeEnabled(db, read.burrowId))) return 'stopped';
  const [[dossier], [attached], [admin]] = await Promise.all([
    db
      .select({
        id: financeDossiers.id,
        adminId: financeDossiers.adminId,
        status: financeDossiers.status,
        privateAt: financeDossiers.privateAt,
        receipt: financeDossiers.receipt,
      })
      .from(financeDossiers)
      .where(and(eq(financeDossiers.id, read.dossierId), eq(financeDossiers.burrowId, read.burrowId))),
    db
      .select({ documentId: financeDossierDocuments.documentId })
      .from(financeDossierDocuments)
      .where(
        and(
          eq(financeDossierDocuments.dossierId, read.dossierId),
          eq(financeDossierDocuments.documentId, read.documentId),
        ),
      )
      .limit(1),
    db
      .select({ aiReading: financeAdministrations.aiReading })
      .from(financeAdministrations)
      .where(
        and(eq(financeAdministrations.id, read.adminId), eq(financeAdministrations.burrowId, read.burrowId)),
      ),
  ]);
  // A typed receipt is what the owner says it is: nothing more of it goes to a model.
  if (
    !dossier ||
    !attached ||
    dossier.privateAt ||
    dossier.receipt !== null ||
    SKIP_STATUSES.has(dossier.status as DossierStatus)
  )
    return 'stopped';
  if ((await governingAdminIdOf(db, dossier)) !== read.adminId) return 'stopped';
  const setting = admin?.aiReading;
  if (!setting?.enabled || setting.provider !== read.provider || setting.model !== read.model)
    return 'stopped';
  if (!read.route || !sameAiRoute(setting.where, read.route)) return 'route_changed';
  if (!route) return 'provider_not_ready';
  if (!sameAiRoute(route, read.route)) return 'route_changed';
  return null;
}

/**
 * The one way a Finance read ends without a report — switched off, another model, moved, private, put aside, timed out,
 * its turn ended, or refused at its start or at a file: its turn is cancelled if it is still queued or running (a model
 * still working is stopped) unless the caller ends it itself (`turns: false`), the read fails with its problem, its
 * dossier says so unless the caller writes the dossier itself (`dossiers: false`), the read's scan is forgotten, and a
 * `finance.ai_read_failed` event says which read and why (never what was in the document). Returns the dossiers it
 * touched.
 */
export async function endAiReads(
  tx: Tx,
  ctx: ApplyContext,
  ends: readonly { read: FinanceAiReadRow; problem: FinanceAiReadProblem }[],
  options: { dossiers?: boolean; turns?: boolean } = {},
): Promise<string[]> {
  if (ends.length === 0) return [];
  const dispatchIds =
    options.turns === false ? [] : ends.map((e) => e.read.dispatchId).filter((id): id is string => !!id);
  if (dispatchIds.length > 0) {
    const stopped = await tx
      .update(dispatches)
      .set({ state: 'cancelled', cancelReason: 'cancelled', error: 'stopped', finishedAt: ctx.now })
      .where(
        and(inArray(dispatches.id, dispatchIds), inArray(dispatches.state, ['queued', 'claimed', 'running'])),
      )
      .returning();
    const live = stopped.filter((d) => d.claimedAt !== null).map((d) => d.id);
    if (live.length > 0) await interruptActivity(tx, ctx, live, ctx.now);
    for (const row of stopped) publishDispatch(ctx, row);
    const services = ctx.services;
    ctx.after(async () => {
      for (const row of stopped) services.runtime.stopThinking(row);
    });
  }
  for (const { read, problem } of ends) {
    await tx
      .update(financeAiReads)
      .set({ state: 'failed', problem, finishedAt: ctx.now })
      .where(eq(financeAiReads.id, read.id));
    await ctx.emit({
      type: 'finance.ai_read_failed',
      kind: 'System',
      text: null,
      where: null,
      payload: { aiReadId: read.id, dossierId: read.dossierId, problem },
    });
  }
  ctx.after(async () => {
    for (const { read } of ends) disposeReadScan(read.id);
  });
  const dossierIds = [...new Set(ends.map((e) => e.read.dossierId))];
  if (options.dossiers === false) return dossierIds;
  for (const dossierId of dossierIds) {
    const problem = ends.find((e) => e.read.dossierId === dossierId)?.problem ?? 'stopped';
    const [d] = await tx
      .select()
      .from(financeDossiers)
      .where(eq(financeDossiers.id, dossierId))
      .for('update');
    if (d?.aiRead?.status !== 'reading') continue;
    await tx
      .update(financeDossiers)
      .set({
        aiRead: { ...d.aiRead, status: 'failed', problem, finishedAt: ctx.now.toISOString() },
        version: d.version + 1,
        updatedAt: ctx.now,
      })
      .where(eq(financeDossiers.id, d.id));
  }
  return dossierIds;
}

/**
 * Stops a business's or a dossier's Finance reads that are still going (`endAiReads`): nothing the turns fetch or report
 * afterwards is served or counts (`aiReadRefusal`). Returns the dossiers it touched.
 */
export async function stopAiReads(
  tx: Tx,
  ctx: ApplyContext,
  filter: { adminId: string } | { dossierId: string; notAdminId?: string },
  problem: FinanceAiReadProblem = 'stopped',
  options: { dossiers?: boolean } = {},
): Promise<string[]> {
  const active = await tx
    .select()
    .from(financeAiReads)
    .where(
      and(
        eq(financeAiReads.burrowId, ctx.burrow.id),
        eq(financeAiReads.state, 'reading'),
        'adminId' in filter
          ? eq(financeAiReads.adminId, filter.adminId)
          : eq(financeAiReads.dossierId, filter.dossierId),
        'notAdminId' in filter && filter.notAdminId
          ? ne(financeAiReads.adminId, filter.notAdminId)
          : undefined,
      ),
    );
  return endAiReads(
    tx,
    ctx,
    active.map((read) => ({ read, problem })),
    options,
  );
}
