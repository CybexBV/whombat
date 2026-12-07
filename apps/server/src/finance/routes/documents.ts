/**
 * Finance's document routes (docs/architecture/finance.md): reserving an upload (its bytes come over the session,
 * `finance/uploads.ts`), an archived document with its sources, and the text Whombat read from it; the archive as Files
 * shows it (`../shelf`); dossiers (staging included) with what the owner does with them and the payment Whombat sees for
 * one, and Finance's questions.
 */
import { type AnyEndpoint, api, type FinanceDossier, type JsonValue } from '@whombat/core';
import { FINANCE_ICP_MINOR } from '@whombat/protocol/session';
import { and, asc, desc, eq } from 'drizzle-orm';
import type { z } from 'zod';
import type { CommandDef } from '../../commit/types';
import {
  financeBankLines,
  financeDocumentSources,
  financeDossierDocuments,
  sessionUploads,
} from '../../db/schema/index';
import { ApiError } from '../../lib/errors';
import { commitAs } from '../../routes/burrows';
import type { HandlerContext, RouteDef } from '../../routes/define';
import { dossierAiConsentFor } from '../ai-reading/waiting';
import { toFinanceDocument } from '../archive';
import { toFinanceBankLine } from '../bank/views';
import { dossierItem } from '../booking/dossier-item';
import { dossierPayment } from '../booking/payment';
import { financeReserveUpload } from '../commands/documents';
import { dayIn } from '../dates';
import { financeSetAsideBeforeStart } from '../documents/before-start';
import { financeActOnDossier, financeRouteDossier, financeUpdateDossierFields } from '../documents/commands';
import {
  type AnsweredWithOffer,
  financeActOnDossierOffering,
  financeRouteDossierOffering,
  financeSameSupplier,
  readsSameSupplier,
  sameSupplierDoneFor,
  sameSupplierFor,
} from '../documents/same-supplier';
import { supplierHintOn } from '../documents/supplier-hint';
import { dossierForMinor, dossierWithoutSupplyDate, toFinanceDossier } from '../documents/views';
import { dossierBusinessReasons, financeAnswerGroup, readsBusinessGroups } from '../documents/which-business';
import { dossierRates } from '../fx/page-rates';
import { financeRoute, staleError } from '../module';
import { documentContent, documentOf, dossierCounts, dossierOf, listDossiers, listQuestions } from '../reads';
import { archiveList, archiveTree } from '../shelf';
import { paymentOfDossier } from '../todo-pairs';
import {
  readsEcbRates,
  readsFinanceAiReading,
  readsFinanceAiSharedMail,
  readsFinanceDocumentGuesses,
  readsFinanceDocumentStanding,
  readsFinanceRatesBeforeStart,
  readsFinanceSupplierHint,
  routingFor,
} from '../views';

const F = api.finance;

/**
 * A dossier as a session at `minor` reads it: a routing rule it doesn't know is sent as none, a receipt's facts are left
 * out below the receipts minor, and an app from before the supply date reads it without.
 */
function dossierFor(dossier: FinanceDossier, minor: number | undefined): FinanceDossier {
  const routed = dossierForMinor({ ...dossier, routing: routingFor(dossier.routing, minor) }, minor);
  return minor !== undefined && minor < FINANCE_ICP_MINOR ? dossierWithoutSupplyDate(routed) : routed;
}

/** A change to a dossier, answered as the app reads it; refused as stale, it carries the dossier read that way too. */
async function dossierChange(minor: number | undefined, change: () => Promise<FinanceDossier>) {
  try {
    return { dossier: dossierFor(await change(), minor) };
  } catch (err) {
    const current =
      err instanceof ApiError ? (err.extra.details as { current?: unknown } | undefined)?.current : null;
    if (current && typeof current === 'object' && 'fields' in current)
      throw staleError(dossierFor(current as FinanceDossier, minor) as unknown as JsonValue);
    throw err;
  }
}

/**
 * The owner's answer to “Which business?” for one invoice (a business, or private): when it was that question, the
 * answer's own command also lists the other invoices from the supplier that still wait for it, so the app can offer the
 * same for them. An app from before the offer gets the answer alone.
 */
async function answerForBusiness<S extends z.ZodType>(
  ctx: Pick<HandlerContext<AnyEndpoint>, 'services' | 'access' | 'protocolMinor'>,
  command: CommandDef<S, FinanceDossier>,
  offering: CommandDef<S, AnsweredWithOffer>,
  input: z.input<S>,
) {
  if (!readsSameSupplier(ctx.protocolMinor))
    return dossierChange(ctx.protocolMinor, () => commitAs(ctx, command, input));
  const made: Pick<AnsweredWithOffer, 'sameSupplier'> = { sameSupplier: null };
  const answer = await dossierChange(ctx.protocolMinor, async () => {
    const answered = await commitAs(ctx, offering, input);
    made.sameSupplier = answered.sameSupplier;
    return answered.dossier;
  });
  const sameSupplier = made.sameSupplier && sameSupplierFor(made.sameSupplier, ctx.protocolMinor);
  return sameSupplier ? { ...answer, sameSupplier } : answer;
}

/**
 * The one waiting payment of an invoice that waits for “Which business?”, as To do pairs them: the business whose account
 * paid it, as evidence on its page. Null for any other document, or when no payment fits it alone.
 */
async function waitingPayment(
  db: Parameters<typeof paymentOfDossier>[0],
  burrowId: string,
  dossier: FinanceDossier,
  minor: number | undefined,
) {
  if (!dossier.questions.some((q) => q.status === 'open' && q.reason === 'choose_administration'))
    return null;
  const pay = await paymentOfDossier(db, burrowId, dossier.id);
  if (!pay) return null;
  const [line] = await db
    .select()
    .from(financeBankLines)
    .where(and(eq(financeBankLines.burrowId, burrowId), eq(financeBankLines.id, pay.bankLineId)));
  return line ? { administrationId: pay.administrationId, bankLine: toFinanceBankLine(line, minor) } : null;
}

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

  financeRoute(F.archiveTree, async ({ access, services }) =>
    archiveTree(services.db, access.burrow.id, access.burrow.timeZone),
  ),

  financeRoute(F.archiveList, async ({ access, services, query, protocolMinor }) =>
    archiveList(services.db, access.burrow.id, access.burrow.timeZone, query, protocolMinor),
  ),

  financeRoute(F.dossiersList, async ({ access, services, query, protocolMinor }) => {
    const list = await listDossiers(services.db, access.burrow.id, query, protocolMinor);
    // The first page says what each filter holds over every page, so the chips never count only what was read.
    return query.cursor
      ? list
      : { ...list, counts: await dossierCounts(services.db, access.burrow.id, query) };
  }),

  financeRoute(F.dossiersGet, async ({ access, services, params, protocolMinor }) => {
    const row = await dossierOf(services.db, access.burrow.id, params.dossierId);
    const dossier = await toFinanceDossier(services.db, row);
    const paidFrom = readsBusinessGroups(protocolMinor)
      ? await waitingPayment(services.db, access.burrow.id, dossier, protocolMinor)
      : null;
    // Why each answer of “Which business?” may be the one, while the document waits for it.
    const asks = dossier.questions.some((q) => q.status === 'open' && q.reason === 'choose_administration');
    const businessReasons =
      asks && readsFinanceDocumentGuesses(protocolMinor)
        ? await dossierBusinessReasons(
            services.db,
            access.burrow.id,
            { counterpartyId: row.counterpartyId, buyer: row.fields.buyer },
            paidFrom?.administrationId ?? null,
          )
        : null;
    const aiConsent = readsFinanceAiSharedMail(protocolMinor)
      ? await dossierAiConsentFor(services.db, access.burrow.id, row)
      : null;
    const rates = readsEcbRates(protocolMinor) ? await dossierRates(services.db, row) : null;
    // Who it may be from when its text doesn't say: read live, for the page's one-tap suggestion.
    const supplierHint = readsFinanceSupplierHint(protocolMinor)
      ? await supplierHintOn(services.db, row)
      : null;
    // A booked invoice's or receipt's money, for the plain sentence at the top of its page.
    const item = readsFinanceDocumentStanding(protocolMinor)
      ? await dossierItem(services.db, row, dayIn(services.clock(), access.burrow.timeZone), protocolMinor)
      : null;
    const rateFields = rates
      ? {
          ecbRate: rates.ecbRate,
          invoiceRate: rates.invoiceRate,
          ...(rates.rateRefused !== undefined ? { rateRefused: rates.rateRefused } : {}),
          ...(readsFinanceRatesBeforeStart(protocolMinor)
            ? { suggestedRate: rates.suggestedRate ?? null }
            : {}),
        }
      : {};
    return {
      dossier: dossierFor(dossier, protocolMinor),
      payment: await dossierPayment(services.db, row, protocolMinor),
      ...rateFields,
      ...(paidFrom ? { paidFrom } : {}),
      ...(businessReasons ? { businessReasons } : {}),
      ...(aiConsent ? { aiConsent } : {}),
      ...(supplierHint ? { supplierHint } : {}),
      ...(item ? { item } : {}),
    };
  }),

  financeRoute(F.dossiersUpdateFields, (ctx) =>
    dossierChange(ctx.protocolMinor, () =>
      commitAs(ctx, financeUpdateDossierFields, { dossierId: ctx.params.dossierId, ...ctx.body }),
    ),
  ),

  financeRoute(F.dossiersRoute, (ctx) =>
    answerForBusiness(ctx, financeRouteDossier, financeRouteDossierOffering, {
      dossierId: ctx.params.dossierId,
      ...ctx.body,
    }),
  ),

  financeRoute(F.dossiersAct, (ctx) => {
    const input = {
      dossierId: ctx.params.dossierId,
      act: ctx.body,
      seesAi: readsFinanceAiReading(ctx.protocolMinor),
    };
    // Private is an answer to “Which business?” too: for none of them.
    return ctx.body.action === 'private'
      ? answerForBusiness(ctx, financeActOnDossier, financeActOnDossierOffering, input)
      : dossierChange(ctx.protocolMinor, () => commitAs(ctx, financeActOnDossier, input));
  }),

  financeRoute(F.dossiersSameSupplier, async (ctx) =>
    sameSupplierDoneFor(
      await commitAs(ctx, financeSameSupplier, { dossierId: ctx.params.dossierId, ...ctx.body }),
      ctx.protocolMinor,
    ),
  ),

  financeRoute(F.dossiersAnswerGroup, (ctx) => commitAs(ctx, financeAnswerGroup, ctx.body)),
  financeRoute(F.dossiersSetAsideBeforeStart, (ctx) =>
    commitAs(ctx, financeSetAsideBeforeStart, {
      administrationId: ctx.params.administrationId,
      ...ctx.body,
    }),
  ),

  financeRoute(F.questionsList, async ({ access, services, query, protocolMinor }) =>
    listQuestions(services.db, access.burrow.id, query, protocolMinor),
  ),
];
