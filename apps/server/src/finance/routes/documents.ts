/**
 * Finance's document routes (docs/architecture/finance.md): reserving an upload (its bytes come over the session,
 * `finance/uploads.ts`), an archived document with its sources, and the text Whombat read from it. Dossiers and their
 * questions are a later part's: they answer `not_built` until then.
 */
import { api, type FinanceDocumentContent } from '@whombat/core';
import { and, asc, desc, eq, gte, lte } from 'drizzle-orm';
import type { Db } from '../../db/client';
import {
  financeDocumentPages,
  financeDocumentSources,
  financeDocuments,
  financeDossierDocuments,
  sessionUploads,
} from '../../db/schema/index';
import { notFound } from '../../lib/errors';
import { commitAs } from '../../routes/burrows';
import type { RouteDef } from '../../routes/define';
import { toFinanceDocument } from '../archive';
import { financeReserveUpload } from '../commands/documents';
import { financeNotBuilt, financeRoute } from '../module';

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

  financeNotBuilt(F.dossiersList),
  financeNotBuilt(F.dossiersGet),
  financeNotBuilt(F.dossiersUpdateFields),
  financeNotBuilt(F.dossiersRoute),
  financeNotBuilt(F.dossiersAct),
  financeNotBuilt(F.questionsList),
];
