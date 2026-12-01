/**
 * Finance's document routes (docs/architecture/finance.md): reserving an upload (its bytes come over the session,
 * `finance/uploads.ts`), an archived document with its sources, and the text Whombat read from it; dossiers (staging
 * included) with what the owner does with them, and Finance's questions.
 */
import { api, type FinanceDocumentContent, type FinanceDossierSummary } from '@whombat/core';
import { and, asc, count, desc, eq, gte, inArray, isNull, lt, lte, or, type SQL } from 'drizzle-orm';
import type { Db } from '../../db/client';
import {
  financeCounterparties,
  financeDocumentPages,
  financeDocumentSources,
  financeDocuments,
  financeDossierDocuments,
  financeDossiers,
  financeQuestions,
  sessionUploads,
} from '../../db/schema/index';
import { badRequest, notFound } from '../../lib/errors';
import { commitAs } from '../../routes/burrows';
import type { RouteDef } from '../../routes/define';
import { toFinanceDocument } from '../archive';
import { financeReserveUpload } from '../commands/documents';
import { financeActOnDossier, financeRouteDossier, financeUpdateDossierFields } from '../documents/commands';
import { toFinanceDossier, toFinanceDossierSummary, toFinanceQuestion } from '../documents/views';
import { financeRoute } from '../module';

const F = api.finance;

/** The most text one `documentsContent` answer carries; the rest is cut and the answer says so. */
export const DOCUMENT_TEXT_MAX_CHARS = 400_000;

async function documentOf(
  db: Db,
  burrowId: string,
  id: string,
): Promise<typeof financeDocuments.$inferSelect> {
  const [row] = await db
    .select()
    .from(financeDocuments)
    .where(and(eq(financeDocuments.id, id), eq(financeDocuments.burrowId, burrowId)));
  if (!row) throw notFound('Document');
  return row;
}

export const financeDocumentRoutes: RouteDef[] = [
  financeRoute(F.documentsUpload, async (ctx) => {
    const row = await commitAs(ctx, financeReserveUpload, ctx.body);
    const [resume] = await ctx.services.db
      .select({ received: sessionUploads.receivedBytes })
      .from(sessionUploads)
      .where(eq(sessionUploads.attachmentId, row.id));
    return {
      upload: {
        id: row.id,
        name: row.name,
        size: row.size,
        received: resume?.received ?? 0,
        status: row.status,
        documentId: row.documentId,
        expiresAt: row.expiresAt.toISOString(),
      },
    };
  }),

  financeRoute(F.documentsGet, async ({ access, services, params }) => {
    const row = await documentOf(services.db, access.burrow.id, params.documentId);
    const [sources, dossiers] = await Promise.all([
      services.db
        .select()
        .from(financeDocumentSources)
        .where(eq(financeDocumentSources.documentId, row.id))
        .orderBy(desc(financeDocumentSources.seenAt), desc(financeDocumentSources.id))
        .limit(50),
      services.db
        .select({ id: financeDossierDocuments.dossierId })
        .from(financeDossierDocuments)
        .where(eq(financeDossierDocuments.documentId, row.id))
        .orderBy(asc(financeDossierDocuments.createdAt))
        .limit(50),
    ]);
    return {
      document: toFinanceDocument(row),
      sources: sources.map((s) => {
        const name = (s.sourceRef as { name?: unknown }).name;
        return {
          source: s.source,
          name: typeof name === 'string' ? name.slice(0, 255) : null,
          seenAt: s.seenAt.toISOString(),
        };
      }),
      dossierIds: dossiers.map((d) => d.id),
    };
  }),

  financeRoute(F.documentsContent, async ({ access, services, params, query }) => {
    const row = await documentOf(services.db, access.burrow.id, params.documentId);
    const last = query.fromPage + query.pages - 1;
    const pages = await services.db
      .select({ page: financeDocumentPages.page, text: financeDocumentPages.text })
      .from(financeDocumentPages)
      .where(
        and(
          eq(financeDocumentPages.documentId, row.id),
          gte(financeDocumentPages.page, query.fromPage),
          lte(financeDocumentPages.page, last),
        ),
      )
      .orderBy(asc(financeDocumentPages.page));
    let room = DOCUMENT_TEXT_MAX_CHARS;
    let truncated = false;
    const out: FinanceDocumentContent['pages'] = [];
    for (const p of pages) {
      if (room <= 0) {
        truncated = true;
        break;
      }
      const text = p.text.length > room ? p.text.slice(0, room) : p.text;
      if (text.length < p.text.length) truncated = true;
      room -= text.length;
      out.push({ page: p.page, text });
    }
    // Read and without pages is a file without text (a photo) when it says it has no pages, and unreadable otherwise.
    const status: FinanceDocumentContent['status'] = !row.textExtracted
      ? 'pending'
      : pages.length > 0 || (row.pageCount ?? 0) > 0
        ? 'read'
        : row.pageCount === 0
          ? 'none'
          : 'unreadable';
    return { documentId: row.id, status, pageCount: row.pageCount, pages: out, truncated };
  }),

  financeRoute(F.dossiersList, async ({ access, services, query }) => {
    const after = pageAfter(query.cursor);
    const where = and(
      eq(financeDossiers.burrowId, access.burrow.id),
      ...(query.staging
        ? [isNull(financeDossiers.adminId)]
        : query.administrationId
          ? [eq(financeDossiers.adminId, query.administrationId)]
          : []),
      ...(query.status ? [eq(financeDossiers.status, query.status)] : []),
      ...(query.kind ? [eq(financeDossiers.kind, query.kind)] : []),
      ...(after ? [olderThan(financeDossiers.createdAt, financeDossiers.id, after)] : []),
    );
    const rows = await services.db
      .select({ dossier: financeDossiers, counterparty: financeCounterparties.name })
      .from(financeDossiers)
      .leftJoin(financeCounterparties, eq(financeCounterparties.id, financeDossiers.counterpartyId))
      .where(where)
      .orderBy(desc(financeDossiers.createdAt), desc(financeDossiers.id))
      .limit(query.limit + 1);
    const page = rows.slice(0, query.limit);
    const open = await openCounts(
      services.db,
      page.map((r) => r.dossier.id),
    );
    const dossiers: FinanceDossierSummary[] = page.map((r) =>
      toFinanceDossierSummary(r.dossier, r.counterparty, open.get(r.dossier.id) ?? 0),
    );
    const last = page.at(-1)?.dossier;
    return { dossiers, nextCursor: rows.length > query.limit && last ? cursorOf(last) : null };
  }),

  financeRoute(F.dossiersGet, async ({ access, services, params }) => {
    const [row] = await services.db
      .select()
      .from(financeDossiers)
      .where(and(eq(financeDossiers.id, params.dossierId), eq(financeDossiers.burrowId, access.burrow.id)));
    if (!row) throw notFound('Dossier');
    return { dossier: await toFinanceDossier(services.db, row) };
  }),

  financeRoute(F.dossiersUpdateFields, async (ctx) => ({
    dossier: await commitAs(ctx, financeUpdateDossierFields, {
      dossierId: ctx.params.dossierId,
      ...ctx.body,
    }),
  })),

  financeRoute(F.dossiersRoute, async (ctx) => ({
    dossier: await commitAs(ctx, financeRouteDossier, { dossierId: ctx.params.dossierId, ...ctx.body }),
  })),

  financeRoute(F.dossiersAct, async (ctx) => ({
    dossier: await commitAs(ctx, financeActOnDossier, { dossierId: ctx.params.dossierId, act: ctx.body }),
  })),

  financeRoute(F.questionsList, async ({ access, services, query }) => {
    const after = pageAfter(query.cursor);
    const rows = await services.db
      .select()
      .from(financeQuestions)
      .where(
        and(
          eq(financeQuestions.burrowId, access.burrow.id),
          eq(financeQuestions.status, query.status),
          ...(query.staging
            ? [isNull(financeQuestions.adminId)]
            : query.administrationId
              ? [eq(financeQuestions.adminId, query.administrationId)]
              : []),
          ...(query.reason ? [eq(financeQuestions.reason, query.reason)] : []),
          ...(after ? [olderThan(financeQuestions.createdAt, financeQuestions.id, after)] : []),
        ),
      )
      .orderBy(desc(financeQuestions.createdAt), desc(financeQuestions.id))
      .limit(query.limit + 1);
    const page = rows.slice(0, query.limit);
    const last = page.at(-1);
    return {
      questions: page.map(toFinanceQuestion),
      nextCursor: rows.length > query.limit && last ? cursorOf(last) : null,
    };
  }),
];

/** A page's cursor: the last row's time and id, newest first. */
function cursorOf(row: { createdAt: Date; id: string }): string {
  return `${row.createdAt.toISOString()}~${row.id}`;
}

function pageAfter(cursor: string | undefined): { at: Date; id: string } | null {
  if (!cursor) return null;
  const [at, id] = cursor.split('~');
  const when = at ? new Date(at) : null;
  if (!when || Number.isNaN(when.getTime()) || !id) throw badRequest('That page doesn’t exist.');
  return { at: when, id };
}

/** Rows after the cursor, newest first: older, or as old with a smaller id. */
function olderThan(
  at: typeof financeDossiers.createdAt | typeof financeQuestions.createdAt,
  id: typeof financeDossiers.id | typeof financeQuestions.id,
  after: { at: Date; id: string },
): SQL {
  return or(lt(at, after.at), and(eq(at, after.at), lt(id, after.id))) as SQL;
}

/** Open questions per dossier. */
async function openCounts(db: Db, ids: string[]): Promise<Map<string, number>> {
  if (ids.length === 0) return new Map();
  const rows = await db
    .select({ dossierId: financeQuestions.dossierId, n: count() })
    .from(financeQuestions)
    .where(and(inArray(financeQuestions.dossierId, ids), eq(financeQuestions.status, 'open')))
    .groupBy(financeQuestions.dossierId);
  return new Map(rows.map((r) => [r.dossierId ?? '', Number(r.n)]));
}
