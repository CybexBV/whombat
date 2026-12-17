/**
 * A read document into a dossier (docs/architecture/finance.md), in one short command after the reading happened
 * outside it (`read.ts`). Its pages are kept for evidence; then it either joins the dossier of the same invoice in
 * the other format (a UBL file and its PDF) or becomes a dossier of its own: its kind, its administration (routing),
 * its supplier or customer, a link from a credit note to its invoice, and its checks and questions.
 *
 * The same invoice in the other format is found by the mail it came with, else by supplier, number and total. A UBL
 * file brings better fields than a PDF's text, so it takes over a PDF dossier's fields unless a person set them.
 *
 * A document the owner only wants kept (a contract, a letter: uploaded to keep, never by mail) becomes a dossier that
 * is no invoice, in the business it was added in, asking nothing: its text is still kept, so *Reopen* reads it as an
 * invoice if it turns out to be one.
 */
import {
  DossierProblem,
  FieldEvidence,
  FinanceDocumentId,
  type FinanceRouting,
  type InvoiceFields,
  InvoiceFields as InvoiceFieldsSchema,
  type JsonObject,
} from '@whombat/core';
import { emptyInvoiceFields, normalizeInvoiceNumber, routedAdministration } from '@whombat/core/finance';
import { and, eq, inArray, ne, notInArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { ApplyContext } from '../../commit/types';
import type { Tx } from '../../db/client';
import {
  financeDocumentPages,
  financeDocumentSources,
  financeDocuments,
  financeDossierDocuments,
  financeDossiers,
  financeProposals,
} from '../../db/schema/index';
import { notFound } from '../../lib/errors';
import { dossierNeedsAutoAiRead, stopAiReads } from '../ai-reading/consent';
import { dayIn } from '../dates';
import { emitFinanceHook } from '../hooks';
import { financeCommand } from '../module';
import { isReceiptUpload, receiptUploadDossier } from '../receipts/intake';
import { kindAndRouting, routingAdministrations } from '../routing/facts';
import { leavesAlone } from './leave-alone';
import { counterpartyFor, creditedInvoice, linkWaitingCreditNotes } from './plan';
import { PDF_TEXT_MAX_CHARS } from './read';
import { newDossierRow, saveDossier } from './save';
import type { DossierRow } from './views';

type Role = 'original' | 'ubl' | 'pdf';
type SourceRow = { source: string; sourceRef: JsonObject };

/** The mark of an upload the owner dropped before saving it (`ai-reading/early.ts`): never read into a dossier. */
export const DROPPED_UPLOAD = 'dropped';

/**
 * What an accountant's original carries beside its purpose: the mark a dropped upload has. A release from before the
 * accountant's documents reads every upload but an import's into a dossier and knows only that mark to leave one
 * alone, so a box rolled back to it never turns these into invoices (or sends them to AI).
 */
export const ACCOUNTANT_SOURCE_GUARD = { [DROPPED_UPLOAD]: true } as const;

/** Uploads read elsewhere: an import's file, and the accountant's documents (read among them, never as a dossier). */
export const NOT_FOR_DOSSIER = ['import', 'accountant', 'accountant_zip'] as const;

/** Whether a document that came this way is meant for a dossier: mail, or an upload not read elsewhere. */
export function meantForDossier(source: { source: string; sourceRef: JsonObject }): boolean {
  if (source.sourceRef[DROPPED_UPLOAD] === true) return false;
  if (source.source === 'mail') return true;
  const purpose = source.sourceRef.purpose;
  return source.source === 'upload' && !NOT_FOR_DOSSIER.some((p) => p === purpose);
}

/** Postgres keeps no NUL character in text or JSON: a file's stray ones go. */
export function withoutNul<T>(value: T): T {
  return JSON.parse(JSON.stringify(value).replace(/\\u0000/g, '')) as T;
}

export const ExtractionInput = z.object({
  documentId: FinanceDocumentId,
  format: z.enum(['ubl', 'pdf', 'image', 'other']),
  fields: InvoiceFieldsSchema.nullable(),
  evidence: z.record(z.string().max(60), FieldEvidence),
  pages: z.array(z.string().max(PDF_TEXT_MAX_CHARS)).max(50),
  pageCount: z.number().int().min(0).nullable(),
  problem: DossierProblem.nullable(),
  extractor: z.string().min(1).max(40),
});
export type ExtractionInput = z.infer<typeof ExtractionInput>;

const roleFor = (format: ExtractionInput['format']): Role =>
  format === 'ubl' ? 'ubl' : format === 'pdf' ? 'pdf' : 'original';

/** What the stored dossier is, and whether the document was already in one (nothing done then). */
export interface IntakeResult {
  dossierId: string | null;
  joined: boolean;
  skipped: boolean;
}

export const financeStoreExtraction = financeCommand({
  name: 'finance_store_extraction',
  schema: ExtractionInput,
  async apply(tx, ctx, raw, { ownerId }): Promise<IntakeResult> {
    const input = withoutNul(raw);
    const [document] = await tx
      .select()
      .from(financeDocuments)
      .where(and(eq(financeDocuments.id, input.documentId), eq(financeDocuments.burrowId, ctx.burrow.id)))
      .for('update');
    if (!document) throw notFound('Document');
    const [inDossier] = await tx
      .select({ id: financeDossierDocuments.dossierId })
      .from(financeDossierDocuments)
      .where(eq(financeDossierDocuments.documentId, document.id))
      .limit(1);
    if (inDossier) {
      // Typed before Finance read it (a receipt): its text is still kept, to search and to show.
      if (!document.textExtracted) await keepPages(tx, ctx, document.id, input);
      return { dossierId: inDossier.id, joined: false, skipped: true };
    }
    const sources = (
      await tx
        .select({ source: financeDocumentSources.source, sourceRef: financeDocumentSources.sourceRef })
        .from(financeDocumentSources)
        .where(eq(financeDocumentSources.documentId, document.id))
    ).filter(meantForDossier);
    if (sources.length === 0) return { dossierId: null, joined: false, skipped: true };

    await keepPages(tx, ctx, document.id, input);
    const role = roleFor(input.format);
    // The copy rules read the new dossier's document before it is attached (`copies.ts`).
    const plan = {
      today: dayIn(ctx.now, ctx.burrow.timeZone),
      promote: true,
      duplicates: 'keep' as const,
      documentIds: [document.id],
    };
    const settled = { by: null };
    // A new dossier's document is attached as soon as it is written, so what is planned from it reads its mail and text.
    const afterWrite = async (row: DossierRow) => attach(tx, ctx, row.id, document.id, role);

    if (sources.every(onlyToKeep)) {
      const next = keptDossier(ctx, input, keptIn(sources));
      const saved = await saveDossier(tx, ctx, next, { ownerId, plan, settled, create: true, afterWrite });
      return { dossierId: saved.row.id, joined: false, skipped: false };
    }
    if (sources.some(isReceiptUpload)) {
      const next = await receiptUploadDossier(tx, ctx, input, sources);
      const saved = await saveDossier(tx, ctx, next, {
        ownerId,
        plan: { ...plan, receiptUpload: true },
        settled,
        create: true,
        afterWrite,
      });
      if (dossierNeedsAutoAiRead(saved.row))
        emitFinanceHook(ctx, 'dossierNeedsAiRead', { burrowId: ctx.burrow.id, dossierId: saved.row.id });
      return { dossierId: saved.row.id, joined: false, skipped: false };
    }

    // What Finance leaves alone by mail is normally never stored (the mail intake asks first); one stored before the
    // answer changed is put aside here: no business, supplier, question or booking, and the owner's reopen brings it in.
    const leftAlone = await leavesAlone(tx, ctx.burrow.id, sources, input);
    if (leftAlone) {
      const next = newDossierRow(ctx, {
        kind: 'other',
        status: 'not_invoice',
        fields: input.fields ?? emptyInvoiceFields(),
        evidence: input.fields ? input.evidence : {},
        extractorVersion: input.extractor,
        problem: input.fields ? null : input.problem,
        setAsideAt: ctx.now,
        privateAt: leftAlone === 'private' ? ctx.now : null,
      });
      const saved = await saveDossier(tx, ctx, next, { ownerId, plan, settled, create: true, afterWrite });
      return { dossierId: saved.row.id, joined: false, skipped: false };
    }

    if (!input.fields) {
      const next = newDossierRow(ctx, {
        kind: 'other',
        fields: emptyInvoiceFields(),
        problem: input.problem ?? 'unsupported_type',
        extractorVersion: input.extractor,
      });
      const saved = await saveDossier(tx, ctx, next, { ownerId, plan, settled, create: true, afterWrite });
      if (dossierNeedsAutoAiRead(saved.row))
        emitFinanceHook(ctx, 'dossierNeedsAiRead', { burrowId: ctx.burrow.id, dossierId: saved.row.id });
      return { dossierId: saved.row.id, joined: false, skipped: false };
    }

    const fields = input.fields;
    const { kind, routing, adminId, counterpartyId, invoiceNumberNorm } = await invoiceFacts(
      tx,
      ctx,
      fields,
      sources,
    );
    const evidence = input.evidence;

    if (role !== 'original') {
      const partner = await partnerOf(tx, ctx.burrow.id, {
        documentId: document.id,
        sources,
        role,
        kind,
        counterpartyId,
        invoiceNumberNorm,
        fields,
        adminId,
      });
      if (partner) {
        await attach(tx, ctx, partner.id, document.id, role);
        let next: DossierRow = { ...partner, version: partner.version + 1 };
        const setByPerson = Object.values(partner.evidence).some(
          (e) => e.source === 'person' || e.source === 'assistant',
        );
        // The better copy takes over: a UBL file over a PDF's text, any readable copy over one that couldn't be read.
        const takesOver = !setByPerson && (role === 'ubl' || partner.problem !== null);
        if (takesOver) {
          const chosen = partner.routing?.rule === 'person' || partner.routing?.rule === 'assistant';
          // What AI read of the scan gives way too: a read going on stops, and its suggestions and notices go.
          if (partner.aiRead?.status === 'reading')
            await stopAiReads(tx, ctx, { dossierId: partner.id }, 'stopped', { dossiers: false });
          next = {
            ...next,
            kind,
            fields,
            evidence,
            counterpartyId,
            invoiceNumberNorm,
            extractorVersion: input.extractor,
            problem: null,
            aiRead: null,
            ...(chosen ? {} : { adminId, routing }),
          };
        }
        // A PDF and its UBL file usually arrive moments apart, so booking may already have drafted from the PDF's
        // text. A draft booking made by itself gives way to the better copy (it drafts again once the dossier is
        // ready); a draft a person or the assistant made, an approval or a booking holds the fields.
        const redraft =
          takesOver && partner.status === 'proposed' && (await onlyRuleDraft(tx, partner.id, ctx.now));
        if (!redraft && (partner.status === 'proposed' || partner.status === 'booked')) {
          // Booking holds its fields: the copy only joins the dossier.
          await tx
            .update(financeDossiers)
            .set({ version: partner.version + 1, updatedAt: ctx.now })
            .where(eq(financeDossiers.id, partner.id));
          return { dossierId: partner.id, joined: true, skipped: false };
        }
        const saved = await saveDossier(tx, ctx, next, { ownerId, plan, settled, from: partner.adminId });
        return { dossierId: saved.row.id, joined: true, skipped: false };
      }
    }

    let next = newDossierRow(ctx, {
      kind,
      fields,
      evidence,
      adminId,
      routing,
      counterpartyId,
      invoiceNumberNorm,
      extractorVersion: input.extractor,
    });
    next = { ...next, relatedDossierId: await creditedInvoice(tx, next) };
    const saved = await saveDossier(tx, ctx, next, { ownerId, plan, settled, create: true, afterWrite });
    await linkWaitingCreditNotes(tx, ctx, saved.row);
    if (dossierNeedsAutoAiRead(saved.row))
      emitFinanceHook(ctx, 'dossierNeedsAiRead', { burrowId: ctx.burrow.id, dossierId: saved.row.id });
    return { dossierId: saved.row.id, joined: false, skipped: false };
  },
});

/** An upload the owner meant only to keep. */
function onlyToKeep(source: SourceRow): boolean {
  return source.source === 'upload' && source.sourceRef.purpose === 'keep';
}

/** The business a kept document was added in: the first upload's that names one, else none (it waits in staging). */
function keptIn(sources: readonly SourceRow[]): string | null {
  for (const s of sources)
    if (typeof s.sourceRef.administrationId === 'string') return s.sourceRef.administrationId;
  return null;
}

/**
 * A kept document's dossier: no invoice, placed by the person who added it, with what was read so a *Reopen* starts
 * from it. No supplier is looked up or made: a contract's other side isn't a supplier until the owner says so.
 */
function keptDossier(ctx: ApplyContext, input: ExtractionInput, adminId: string | null): DossierRow {
  const routing: FinanceRouting | null = adminId
    ? { decision: 'assigned', rule: 'person', evidence: [], candidates: [adminId], reason: null }
    : null;
  return newDossierRow(ctx, {
    kind: 'other',
    status: 'not_invoice',
    fields: input.fields ?? emptyInvoiceFields(),
    evidence: input.fields ? input.evidence : {},
    adminId,
    routing,
    invoiceNumberNorm: input.fields ? normalizeInvoiceNumber(input.fields.invoiceNumber) : null,
    extractorVersion: input.extractor,
    problem: input.fields ? null : input.problem,
  });
}

/**
 * What a document's fields make of it as an invoice: its kind, its business (routing over the businesses its sources
 * allow), its supplier or customer (found or made) and its number as compared.
 */
export async function invoiceFacts(
  tx: Tx,
  ctx: Pick<ApplyContext, 'burrow' | 'now'>,
  fields: InvoiceFields,
  sources: readonly SourceRow[],
) {
  const admins = await routingAdministrations(tx, ctx.burrow.id);
  const { kind, routing } = kindAndRouting(fields, admins, sources);
  return {
    kind,
    routing,
    adminId: routedAdministration(routing),
    counterpartyId: await counterpartyFor(tx, ctx, kind, fields),
    invoiceNumberNorm: normalizeInvoiceNumber(fields.invoiceNumber),
  };
}

/** Where a dossier's documents came from that meant them for a dossier. */
export async function dossierSources(tx: Tx, dossierId: string): Promise<SourceRow[]> {
  const rows = await tx
    .select({ source: financeDocumentSources.source, sourceRef: financeDocumentSources.sourceRef })
    .from(financeDossierDocuments)
    .innerJoin(
      financeDocumentSources,
      eq(financeDocumentSources.documentId, financeDossierDocuments.documentId),
    )
    .where(eq(financeDossierDocuments.dossierId, dossierId));
  return rows.filter(meantForDossier);
}

/**
 * Whether the dossier's only live proposal is a draft booking made by itself (`rule`); when it is, that draft is
 * superseded here, in the same transaction, so booking drafts again from the better copy.
 */
async function onlyRuleDraft(tx: Tx, dossierId: string, now: Date): Promise<boolean> {
  const live = await tx
    .select({ id: financeProposals.id, status: financeProposals.status, madeBy: financeProposals.madeBy })
    .from(financeProposals)
    .where(
      and(
        eq(financeProposals.dossierId, dossierId),
        inArray(financeProposals.status, ['draft', 'approved', 'posted']),
      ),
    );
  if (live.length === 0 || live.some((p) => p.status !== 'draft' || p.madeBy !== 'rule')) return false;
  await tx
    .update(financeProposals)
    .set({ status: 'superseded', version: sql`${financeProposals.version} + 1`, updatedAt: now })
    .where(
      inArray(
        financeProposals.id,
        live.map((p) => p.id),
      ),
    );
  return true;
}

/** The text of each page that has some, and what was read of the document. */
async function keepPages(
  tx: Tx,
  ctx: Pick<ApplyContext, 'burrow' | 'now'>,
  documentId: string,
  input: ExtractionInput,
): Promise<void> {
  const pages = input.pages
    .map((text, i) => ({ page: i + 1, text }))
    .filter((p) => p.text.trim().length > 0)
    .map((p) => ({ burrowId: ctx.burrow.id, documentId, page: p.page, text: p.text, createdAt: ctx.now }));
  if (pages.length) await tx.insert(financeDocumentPages).values(pages).onConflictDoNothing();
  await tx
    .update(financeDocuments)
    .set({ textExtracted: true, pageCount: input.pageCount, updatedAt: ctx.now })
    .where(eq(financeDocuments.id, documentId));
}

export async function attach(
  tx: Tx,
  ctx: Pick<ApplyContext, 'burrow' | 'now'>,
  dossierId: string,
  documentId: string,
  role: Role,
): Promise<void> {
  await tx
    .insert(financeDossierDocuments)
    .values({ burrowId: ctx.burrow.id, dossierId, documentId, role, createdAt: ctx.now })
    .onConflictDoNothing();
}

interface PartnerQuery {
  documentId: string;
  sources: SourceRow[];
  role: 'ubl' | 'pdf';
  kind: string;
  counterpartyId: string | null;
  invoiceNumberNorm: string | null;
  fields: InvoiceFields;
  adminId: string | null;
}

/** The total a dossier's invoice comes to, for telling two copies of it apart from two invoices. */
const totalOf = (f: InvoiceFields): number | null => f.totalGross ?? f.amountDue;

/**
 * The dossier of the same invoice in the other format, if exactly one fits: one from the same mail (a mail with one
 * invoice as UBL and PDF), else one with the same supplier, kind, number and total. It must hold the other format and
 * not this one, and sit in the same administration (or in staging, or this copy's routing must ask). Nothing the two
 * say may differ: the party, the currency, the kind, the number and the total. Only the same number makes them the
 * same invoice; without it (a PDF without text, an invoice without a number) they are paired only when the mail holds
 * nothing else.
 */
async function partnerOf(tx: Tx, burrowId: string, q: PartnerQuery): Promise<DossierRow | null> {
  const other = q.role === 'ubl' ? 'pdf' : 'ubl';
  const differ = <T>(a: T | null, b: T | null) => a !== null && b !== null && a !== b;
  const fits = async (rows: DossierRow[], alone: boolean): Promise<DossierRow | null> => {
    const ok: DossierRow[] = [];
    for (const row of rows) {
      if (q.adminId && row.adminId && row.adminId !== q.adminId) continue;
      if (
        differ(row.counterpartyId, q.counterpartyId) ||
        differ(row.fields.currency, q.fields.currency) ||
        (row.kind !== 'other' && q.kind !== 'other' && row.kind !== q.kind) ||
        differ(row.invoiceNumberNorm, q.invoiceNumberNorm) ||
        differ(totalOf(row.fields), totalOf(q.fields))
      )
        continue;
      const sameNumber = row.invoiceNumberNorm !== null && row.invoiceNumberNorm === q.invoiceNumberNorm;
      if (!sameNumber && !alone) continue;
      const roles = await tx
        .select({ role: financeDossierDocuments.role })
        .from(financeDossierDocuments)
        .where(eq(financeDossierDocuments.dossierId, row.id));
      const has = new Set(roles.map((r) => r.role));
      if (has.has(other) && !has.has(q.role)) ok.push(row);
    }
    return ok.length === 1 ? (ok[0] ?? null) : null;
  };

  const message = q.sources
    .filter((s) => s.source === 'mail' && typeof s.sourceRef.messageId === 'string')
    .map((s) => ({
      messageId: s.sourceRef.messageId as string,
      connectionId: typeof s.sourceRef.connectionId === 'string' ? s.sourceRef.connectionId : null,
    }))[0];
  if (message) {
    const ofMail = and(
      eq(financeDocumentSources.burrowId, burrowId),
      eq(financeDocumentSources.source, 'mail'),
      ne(financeDocumentSources.documentId, q.documentId),
      sql`${financeDocumentSources.sourceRef}->>'messageId' = ${message.messageId}`,
      ...(message.connectionId
        ? [sql`${financeDocumentSources.sourceRef}->>'connectionId' = ${message.connectionId}`]
        : []),
    );
    const sameMail = await tx
      .selectDistinct({ dossierId: financeDossierDocuments.dossierId })
      .from(financeDocumentSources)
      .innerJoin(
        financeDossierDocuments,
        eq(financeDossierDocuments.documentId, financeDocumentSources.documentId),
      )
      .where(ofMail);
    // The mail's other documents, read or still waiting: its documents are all stored before any is read.
    const others = await tx
      .selectDistinct({ documentId: financeDocumentSources.documentId })
      .from(financeDocumentSources)
      .where(ofMail);
    if (sameMail.length) {
      const rows = await tx
        .select()
        .from(financeDossiers)
        .where(
          and(
            inArray(
              financeDossiers.id,
              sameMail.map((m) => m.dossierId),
            ),
            // A PDF that couldn't be read is still the invoice its mail's UBL file describes.
            notInArray(financeDossiers.status, ['duplicate', 'not_invoice']),
          ),
        );
      // The mail's one other document: a pair even without a number to compare.
      const found = await fits(rows, others.length === 1);
      if (found) return found;
    }
  }

  if (!q.counterpartyId || !q.invoiceNumberNorm || totalOf(q.fields) === null) return null;
  const rows = await tx
    .select()
    .from(financeDossiers)
    .where(
      and(
        eq(financeDossiers.burrowId, burrowId),
        eq(financeDossiers.counterpartyId, q.counterpartyId),
        eq(financeDossiers.kind, q.kind),
        eq(financeDossiers.invoiceNumberNorm, q.invoiceNumberNorm),
        notInArray(financeDossiers.status, ['duplicate', 'not_invoice', 'error']),
      ),
    );
  const total = totalOf(q.fields);
  return fits(
    rows.filter((r) => totalOf(r.fields) === total),
    false,
  );
}
