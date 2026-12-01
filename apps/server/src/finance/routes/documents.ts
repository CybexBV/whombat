/**
 * Finance's document routes (docs/architecture/finance.md): reserving an upload (its bytes come over the session,
 * `finance/uploads.ts`), an archived document with its sources, and the text Whombat read from it; dossiers (staging
 * included) with what the owner does with them, and Finance's questions.
 */
import { api } from '@whombat/core';
import { and, asc, desc, eq, inArray, isNull } from 'drizzle-orm';
import {
  financeBankLines,
  financeDocumentSources,
  financeDossierDocuments,
  financeQuestions,
  sessionUploads,
} from '../../db/schema/index';
import { commitAs } from '../../routes/burrows';
import type { RouteDef } from '../../routes/define';
import { toFinanceDocument } from '../archive';
import { toFinanceBankLine } from '../bank/views';
import { financeReserveUpload } from '../commands/documents';
import { financeActOnDossier, financeRouteDossier, financeUpdateDossierFields } from '../documents/commands';
import { toFinanceDossier, toFinanceQuestion } from '../documents/views';
import { financeRoute } from '../module';
import {
  cursorOf,
  documentContent,
  documentOf,
  dossierOf,
  listDossiers,
  olderThan,
  pageAfter,
} from '../reads';

const F = api.finance;

/** The most text one `documentsContent` answer carries; the rest is cut and the answer says so. */
export const DOCUMENT_TEXT_MAX_CHARS = 400_000;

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

  financeRoute(F.documentsContent, async ({ access, services, params, query }) =>
    documentContent(services.db, access.burrow.id, params.documentId, query, DOCUMENT_TEXT_MAX_CHARS),
  ),

  financeRoute(F.dossiersList, async ({ access, services, query }) =>
    listDossiers(services.db, access.burrow.id, query),
  ),

  financeRoute(F.dossiersGet, async ({ access, services, params }) => ({
    dossier: await toFinanceDossier(
      services.db,
      await dossierOf(services.db, access.burrow.id, params.dossierId),
    ),
  })),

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
    // The payments the page's questions name, read once for the whole page.
    const lineIds = [...new Set(page.flatMap((q) => (q.bankLineId ? [q.bankLineId] : [])))];
    const lines =
      lineIds.length === 0
        ? []
        : await services.db
            .select()
            .from(financeBankLines)
            .where(
              and(eq(financeBankLines.burrowId, access.burrow.id), inArray(financeBankLines.id, lineIds)),
            );
    return {
      questions: page.map(toFinanceQuestion),
      nextCursor: rows.length > query.limit && last ? cursorOf(last) : null,
      bankLines: lines.map(toFinanceBankLine),
    };
  }),
];
