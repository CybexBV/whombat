/**
 * Once after an update that changed what reads like an invoice (docs/architecture/finance.md, "Mail intake"): the
 * documents from the inbox or all received mail that were stored before it, that nobody touched and that don't read like
 * an invoice now, are put aside as the intake puts such a document aside today: kept in the archive, out of To do, without
 * business, supplier, questions or booking, and back with the owner's *Reopen*.
 *
 * Nobody touched it: it still waits (not booked, set aside, private or set aside as before the books), it is one PDF with
 * text that is no receipt the owner added, nothing in it was filled in or chosen by a person, the assistant or AI reading,
 * no question about it was answered, its only draft is Whombat's own untouched one, and the audit log holds no change of
 * it by the owner or the assistant (which covers a *Reopen* of one put aside before).
 *
 * One command per box and version of the rules (`finance_milestones`), in one transaction signed by Finance's own signer:
 * at the start, and when Finance is switched on.
 */
import { and, asc, eq, inArray, isNull, notExists, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { ApplyContext } from '../../commit/types';
import type { Tx } from '../../db/client';
import {
  events,
  financeDocumentPages,
  financeDocumentSources,
  financeDocuments,
  financeDossierDocuments,
  financeDossiers,
  financeMilestones,
  financeModule,
  financeProposals,
  financeQuestions,
  principals,
} from '../../db/schema/index';
import type { Services } from '../../services';
import { dayIn } from '../dates';
import { loggedError } from '../log';
import { financeCommand } from '../module';
import { financeSigner } from '../principal';
import { letDraftGo, lockDossier } from './commands';
import { meantForDossier } from './intake';
import { type SourceRow, unknownDocument } from './leave-alone';
import { saveDossier } from './save';
import type { DossierRow } from './views';

/**
 * The version of what Finance leaves alone from mail. Raise it with a change that leaves alone more, so the documents
 * stored before it are judged again once.
 */
export const LEAVE_ALONE_RULES = 2;

const MILESTONE_PREFIX = `left_alone:${LEAVE_ALONE_RULES}:`;

/** The `finance_milestones.key` that marks a box's documents judged by these rules. */
export const leftAloneMilestoneKey = (burrowId: string): string => `${MILESTONE_PREFIX}${burrowId}`;

/** Statuses of a document that still waits: all but booked, put aside, an error and one only to keep. */
const WAITING = ['new', 'needs_review', 'ready', 'proposed', 'duplicate'];

/** What the pass did on one box. */
export interface AsideAfterUpdate {
  looked: number;
  setAside: number;
}

/** The untouched waiting dossiers of one PDF on this box, oldest first, with that PDF (see the header). */
async function untouched(tx: Tx, burrowId: string) {
  return tx
    .select({ dossier: financeDossiers, documentId: financeDossierDocuments.documentId })
    .from(financeDossiers)
    .innerJoin(financeDossierDocuments, eq(financeDossierDocuments.dossierId, financeDossiers.id))
    .innerJoin(financeDocuments, eq(financeDocuments.id, financeDossierDocuments.documentId))
    .where(
      and(
        eq(financeDossiers.burrowId, burrowId),
        inArray(financeDossiers.status, WAITING),
        isNull(financeDossiers.setAsideAt),
        isNull(financeDossiers.privateAt),
        isNull(financeDossiers.beforeStartAt),
        isNull(financeDossiers.receipt),
        isNull(financeDossiers.aiRead),
        isNull(financeDossiers.problem),
        eq(financeDocuments.mediaType, 'application/pdf'),
        sql`coalesce(${financeDossiers.routing}->>'rule', '') not in ('person', 'assistant')`,
        sql`not exists (select 1 from jsonb_each(${financeDossiers.evidence}) e where e.value->>'source' in ('person', 'assistant', 'ai'))`,
        notExists(
          tx
            .select({ one: sql`1` })
            .from(financeQuestions)
            .where(
              and(
                eq(financeQuestions.dossierId, financeDossiers.id),
                eq(financeQuestions.status, 'answered'),
              ),
            ),
        ),
        // Whombat's own untouched draft goes with it; any other draft, or one approved, posted or rejected, is someone's.
        notExists(
          tx
            .select({ one: sql`1` })
            .from(financeProposals)
            .where(
              and(
                eq(financeProposals.dossierId, financeDossiers.id),
                sql`${financeProposals.status} <> 'superseded'`,
                sql`not (${financeProposals.status} = 'draft' and ${financeProposals.madeBy} = 'rule' and ${financeProposals.edited} = false)`,
              ),
            ),
        ),
        sql`(select count(*) from ${financeDossierDocuments} dd where dd.dossier_id = ${financeDossiers.id}) = 1`,
      ),
    )
    .orderBy(asc(financeDossiers.createdAt), asc(financeDossiers.id));
}

/** The pages of these documents' text, in order, by document. */
async function pagesOf(tx: Tx, documentIds: readonly string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (documentIds.length === 0) return out;
  const rows = await tx
    .select({ documentId: financeDocumentPages.documentId, text: financeDocumentPages.text })
    .from(financeDocumentPages)
    .where(inArray(financeDocumentPages.documentId, [...documentIds]))
    .orderBy(asc(financeDocumentPages.documentId), asc(financeDocumentPages.page));
  for (const r of rows) out.set(r.documentId, [...(out.get(r.documentId) ?? []), r.text]);
  return out;
}

/** The mail and uploads each of these documents came by, as the intake stores them, by document. */
async function sourcesOf(tx: Tx, documentIds: readonly string[]) {
  const out = new Map<string, SourceRow[]>();
  if (documentIds.length === 0) return out;
  const rows = await tx
    .select({
      documentId: financeDocumentSources.documentId,
      source: financeDocumentSources.source,
      sourceRef: financeDocumentSources.sourceRef,
    })
    .from(financeDocumentSources)
    .where(inArray(financeDocumentSources.documentId, [...documentIds]));
  for (const r of rows) {
    const source = { source: r.source, sourceRef: r.sourceRef };
    if (meantForDossier(source)) out.set(r.documentId, [...(out.get(r.documentId) ?? []), source]);
  }
  return out;
}

/** Which of these dossiers the owner or the assistant changed at some time, by the audit log. */
async function changedBySomeone(tx: Tx, burrowId: string, ids: readonly string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const dossierId = sql<string>`${events.payload}->>'dossierId'`;
  const rows = await tx
    .selectDistinct({ id: dossierId })
    .from(events)
    .innerJoin(principals, eq(principals.id, events.actorId))
    .where(
      and(
        eq(events.burrowId, burrowId),
        eq(events.type, 'finance.dossier_changed'),
        inArray(principals.kind, ['person', 'agent']),
        inArray(dossierId, [...ids]),
      ),
    );
  return new Set(rows.map((r) => r.id));
}

/** Puts one dossier aside as the intake does: no business, supplier, kind, questions or booking; *Reopen* reads it again. */
async function putAside(tx: Tx, ctx: ApplyContext, row: DossierRow, ownerId: string): Promise<void> {
  await letDraftGo(tx, ctx, row, ownerId);
  await saveDossier(
    tx,
    ctx,
    {
      ...row,
      version: row.version + 1,
      kind: 'other',
      status: 'not_invoice',
      adminId: null,
      counterpartyId: null,
      invoiceNumberNorm: null,
      routing: null,
      relatedDossierId: null,
      duplicateOf: null,
      setAsideAt: ctx.now,
    },
    {
      ownerId,
      plan: { today: dayIn(ctx.now, ctx.burrow.timeZone), promote: false, duplicates: 'keep' },
      settled: { by: null },
      from: row.adminId,
    },
  );
}

export const financePutAsideAfterUpdate = financeCommand({
  name: 'finance_put_aside_after_update',
  schema: z.object({}),
  async apply(tx, ctx, _input, { ownerId }): Promise<AsideAfterUpdate> {
    const key = leftAloneMilestoneKey(ctx.burrow.id);
    const [done] = await tx
      .select({ key: financeMilestones.key })
      .from(financeMilestones)
      .where(eq(financeMilestones.key, key));
    if (done) return { looked: 0, setAside: 0 };
    const rows = await untouched(tx, ctx.burrow.id);
    const documentIds = rows.map((r) => r.documentId);
    const [sources, pages] = await Promise.all([sourcesOf(tx, documentIds), pagesOf(tx, documentIds)]);
    const unlike: { id: string; version: number }[] = [];
    for (const { dossier, documentId } of rows) {
      const read = { format: 'pdf' as const, fields: dossier.fields, pages: pages.get(documentId) ?? [] };
      if (read.pages.length === 0) continue;
      if (await unknownDocument(tx, ctx.burrow.id, sources.get(documentId) ?? [], read))
        unlike.push({ id: dossier.id, version: dossier.version });
    }
    const touched = await changedBySomeone(
      tx,
      ctx.burrow.id,
      unlike.map((d) => d.id),
    );
    let setAside = 0;
    for (const { id, version } of unlike) {
      if (touched.has(id)) continue;
      // Putting one aside lets Finance's own copies of it go their own way: one that changed since is left as it is.
      const row = await lockDossier(tx, ctx, id);
      if (row.version !== version || row.setAsideAt !== null || !WAITING.includes(row.status)) continue;
      await putAside(tx, ctx, row, ownerId);
      setAside++;
    }
    await tx.insert(financeMilestones).values({ key, at: ctx.now }).onConflictDoNothing();
    return { looked: rows.length, setAside };
  },
});

/**
 * Schedules `finance_put_aside_after_update` for every box with Finance on whose documents these rules didn't judge yet
 * (only `burrowId`'s when given), each on its box's serial Finance lane. Returns how many boxes it scheduled.
 */
export async function putAsideAfterUpdate(services: Services, burrowId?: string): Promise<number> {
  const rows = await services.db
    .select({ burrowId: financeModule.burrowId })
    .from(financeModule)
    .where(
      and(
        eq(financeModule.enabled, true),
        notExists(
          services.db
            .select({ one: sql`1` })
            .from(financeMilestones)
            .where(eq(financeMilestones.key, sql`${MILESTONE_PREFIX} || ${financeModule.burrowId}`)),
        ),
        burrowId === undefined ? undefined : eq(financeModule.burrowId, burrowId),
      ),
    );
  for (const { burrowId: box } of rows) {
    services.background.serial(`finance-hook:${box}`, 'finance mail put aside after the update', async () => {
      try {
        const signer = await financeSigner(services, box);
        const res = await services.pipeline.commit(
          financePutAsideAfterUpdate,
          {},
          { burrowId: box, actorId: signer },
        );
        if (res.status === 'ok' && res.result.setAside > 0)
          services.log.info(
            { burrowId: box, ...res.result },
            'finance put aside mail that doesn’t read like an invoice',
          );
      } catch (err) {
        services.log.warn(
          { err: loggedError(err), burrowId: box },
          'finance mail not judged again after the update',
        );
      }
    });
  }
  return rows.length;
}
