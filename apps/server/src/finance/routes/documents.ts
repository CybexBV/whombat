/**
 * Finance's document routes (docs/architecture/finance.md): reserving an upload (its bytes come over the session,
 * `finance/uploads.ts`), an archived document with its sources, and the text Whombat read from it; the archive as Files
 * shows it (`../shelf`); dossiers (staging included) with what the owner does with them and the payment Whombat sees for
 * one, and Finance's questions.
 */
import { api, type FinanceDossier } from '@whombat/core';
import { asc, desc, eq } from 'drizzle-orm';
import { financeDocumentSources, financeDossierDocuments, sessionUploads } from '../../db/schema/index';
import { commitAs } from '../../routes/burrows';
import type { RouteDef } from '../../routes/define';
import { toFinanceDocument } from '../archive';
import { dossierPayment } from '../booking/payment';
import { financeReserveUpload } from '../commands/documents';
import { financeActOnDossier, financeRouteDossier, financeUpdateDossierFields } from '../documents/commands';
import { dossierForMinor, toFinanceDossier } from '../documents/views';
import { dossierRates } from '../fx/page-rates';
import { financeRoute } from '../module';
import { documentContent, documentOf, dossierCounts, dossierOf, listDossiers, listQuestions } from '../reads';
import { archiveList, archiveTree } from '../shelf';
import { readsEcbRates, readsFinanceAiReading, routingFor } from '../views';

const F = api.finance;

/** The most text one `documentsContent` answer carries; the rest is cut and the answer says so. */

/**
 * A dossier as a session at `minor` reads it: a routing rule it doesn't know is sent as none, and a receipt's facts are
 * left out below the receipts minor.
 */
const dossierFor = (dossier: FinanceDossier, minor: number | undefined): FinanceDossier =>
  dossierForMinor({ ...dossier, routing: routingFor(dossier.routing, minor) }, minor);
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

  financeRoute(F.archiveTree, async ({ access, services }) =>
    archiveTree(services.db, access.burrow.id, access.burrow.timeZone),
  ),

  financeRoute(F.archiveList, async ({ access, services, query }) =>
    archiveList(services.db, access.burrow.id, access.burrow.timeZone, query),
  ),

  financeRoute(F.dossiersList, async ({ access, services, query }) => {
    const list = await listDossiers(services.db, access.burrow.id, query);
    // The first page says what each filter holds over every page, so the chips never count only what was read.
    return query.cursor
      ? list
      : { ...list, counts: await dossierCounts(services.db, access.burrow.id, query) };
  }),

  financeRoute(F.dossiersGet, async ({ access, services, params, protocolMinor }) => {
    const row = await dossierOf(services.db, access.burrow.id, params.dossierId);
    return {
      dossier: dossierFor(await toFinanceDossier(services.db, row), protocolMinor),
      payment: await dossierPayment(services.db, row, protocolMinor),
      ...(readsEcbRates(protocolMinor) ? await dossierRates(services.db, row) : {}),
    };
  }),

  financeRoute(F.dossiersUpdateFields, async (ctx) => ({
    dossier: dossierFor(
      await commitAs(ctx, financeUpdateDossierFields, { dossierId: ctx.params.dossierId, ...ctx.body }),
      ctx.protocolMinor,
    ),
  })),

  financeRoute(F.dossiersRoute, async (ctx) => ({
    dossier: dossierFor(
      await commitAs(ctx, financeRouteDossier, { dossierId: ctx.params.dossierId, ...ctx.body }),
      ctx.protocolMinor,
    ),
  })),

  financeRoute(F.dossiersAct, async (ctx) => ({
    dossier: dossierFor(
      await commitAs(ctx, financeActOnDossier, {
        dossierId: ctx.params.dossierId,
        act: ctx.body,
        seesAi: readsFinanceAiReading(ctx.protocolMinor),
      }),
      ctx.protocolMinor,
    ),
  })),

  financeRoute(F.questionsList, async ({ access, services, query, protocolMinor }) =>
    listQuestions(services.db, access.burrow.id, query, protocolMinor),
  ),
];
