/**
 * Invoices read again when the PDF reader improves (docs/architecture/finance.md). A dossier made from one PDF by an
 * older reader (`extractorVersion`), that nobody touched yet, is read again from its archived file in the hourly round,
 * a batch at a time, and saved by one short command signed by Finance's own signer: its fields, its kind, its
 * supplier or customer and its business, as if it came in now. That includes one waiting as a possible copy (Finance's
 * own copy is planned again, also when it reads the same) and one booking drafted by its own rules: when it reads
 * otherwise now, that draft goes and booking drafts it again. One a
 * person, the assistant or AI reading filled in, placed, set aside, called private or answered a question about stays
 * as it is; so does one with a draft a person made, approved or rejected, one that is booked, and one with a UBL copy,
 * whose fields don't come from the PDF's text.
 */
import { canonicalJson, FinanceDocumentId, FinanceDossierId } from '@whombat/core';
import { and, asc, eq, inArray, isNull, like, ne, notExists, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db, Tx } from '../../db/client';
import {
  financeDocuments,
  financeDossierDocuments,
  financeDossiers,
  financeModule,
  financeProposals,
  financeQuestions,
} from '../../db/schema/index';
import type { Services } from '../../services';
import { dossierNeedsAutoAiRead } from '../ai-reading/consent';
import { dayIn } from '../dates';
import type { KnownBusiness } from '../formats/pdf-parties';
import { emitFinanceHook } from '../hooks';
import { loggedError } from '../log';
import { financeCommand } from '../module';
import { financePrincipal } from '../principal';
import { routingAdministrations } from '../routing/facts';
import { letDraftGo, lockDossier, routed } from './commands';
import { ExtractionInput, invoiceFacts, withoutNul } from './intake';
import { creditedInvoice, linkWaitingCreditNotes } from './plan';
import { EXTRACTORS, knownBusinesses, type ReadDeps, readFinanceDocument } from './read';
import { sameRouting, sourcesToday } from './route-again';
import { planCopyAgain, saveDossier } from './save';
import type { DossierRow } from './views';

/** How many dossiers one round reads again, oldest first. */
export const READ_AGAIN_BATCH = 100;

/** Statuses read again: all but booked and set apart as no invoice. */
const OPEN = ['new', 'needs_review', 'ready', 'proposed', 'duplicate'];

type Reader = Pick<Db | Tx, 'select'>;

/** Whether a dossier is one to read again: see the header. The round and the command ask the same. */
function readsAgain(db: Reader) {
  return and(
    inArray(financeDossiers.status, OPEN),
    like(financeDossiers.extractorVersion, 'pdf-text-%'),
    ne(financeDossiers.extractorVersion, EXTRACTORS.pdf),
    isNull(financeDossiers.setAsideAt),
    isNull(financeDossiers.privateAt),
    isNull(financeDossiers.receipt),
    isNull(financeDossiers.aiRead),
    sql`coalesce(${financeDossiers.routing}->>'rule', '') not in ('person', 'assistant')`,
    sql`not exists (select 1 from jsonb_each(${financeDossiers.evidence}) e where e.value->>'source' in ('person', 'assistant', 'ai'))`,
    notExists(
      db
        .select({ one: sql`1` })
        .from(financeQuestions)
        .where(
          and(eq(financeQuestions.dossierId, financeDossiers.id), eq(financeQuestions.status, 'answered')),
        ),
    ),
    // Drafts booking's rules made are made again; any other draft, or one approved, posted or rejected, is someone's.
    notExists(
      db
        .select({ one: sql`1` })
        .from(financeProposals)
        .where(
          and(
            eq(financeProposals.dossierId, financeDossiers.id),
            ne(financeProposals.status, 'superseded'),
            sql`not (${financeProposals.status} = 'draft' and ${financeProposals.madeBy} = 'rule')`,
          ),
        ),
    ),
    sql`(select count(*) from ${financeDossierDocuments} dd where dd.dossier_id = ${financeDossiers.id}) = 1`,
  );
}

export const ReadAgainInput = ExtractionInput.omit({ pages: true, pageCount: true }).extend({
  dossierId: FinanceDossierId,
  documentId: FinanceDocumentId,
  expectedVersion: z.number().int().min(1),
});

export type ReadAgainOutcome = 'changed' | 'same' | 'skipped';

export const financeReadAgain = financeCommand({
  name: 'finance_read_again',
  schema: ReadAgainInput,
  async apply(tx, ctx, raw, { ownerId }): Promise<{ outcome: ReadAgainOutcome; moved: boolean }> {
    const input = withoutNul(raw);
    const row = await lockDossier(tx, ctx, input.dossierId);
    const [still] = await tx
      .select({ id: financeDossiers.id })
      .from(financeDossiers)
      .innerJoin(financeDossierDocuments, eq(financeDossierDocuments.dossierId, financeDossiers.id))
      .where(
        and(
          eq(financeDossiers.id, row.id),
          eq(financeDossierDocuments.documentId, input.documentId),
          readsAgain(tx),
        ),
      );
    if (!still || row.version !== input.expectedVersion) return { outcome: 'skipped', moved: false };
    const markRead = async () => {
      await tx
        .update(financeDossiers)
        .set({ extractorVersion: input.extractor })
        .where(eq(financeDossiers.id, row.id));
      // A copy that reads the same may still point to an invoice that changed: Finance's own is planned again.
      await planCopyAgain(tx, ctx, { ...row, extractorVersion: input.extractor }, ownerId);
      return { outcome: 'same' as const, moved: false };
    };
    // What can't be read now keeps what an earlier reader found.
    if (!input.fields) return markRead();

    const facts = await invoiceFacts(tx, ctx, input.fields, await sourcesToday(tx, row.id));
    const same =
      canonicalJson(input.fields) === canonicalJson(row.fields) &&
      canonicalJson(input.evidence) === canonicalJson(row.evidence) &&
      facts.kind === row.kind &&
      sameRouting(facts.routing, row.routing) &&
      facts.counterpartyId === row.counterpartyId &&
      facts.invoiceNumberNorm === row.invoiceNumberNorm;
    if (same) return markRead();

    // A draft booking's rules made goes with what it was made from; booking drafts again once the dossier is ready.
    await letDraftGo(tx, ctx, row, ownerId);
    let next: DossierRow = {
      ...row,
      kind: facts.kind,
      fields: input.fields,
      evidence: input.evidence,
      counterpartyId: facts.counterpartyId,
      invoiceNumberNorm: facts.invoiceNumberNorm,
      adminId: facts.adminId,
      routing: facts.routing,
      extractorVersion: input.extractor,
      problem: null,
      version: row.version + 1,
    };
    if (!next.relatedDossierId) next = { ...next, relatedDossierId: await creditedInvoice(tx, next) };
    const saved = await saveDossier(tx, ctx, next, {
      ownerId,
      plan: { today: dayIn(ctx.now, ctx.burrow.timeZone), promote: true, duplicates: 'keep' },
      settled: { by: null },
      from: row.adminId,
    });
    const moved = saved.row.adminId !== row.adminId;
    if (moved && saved.row.adminId) await routed(ctx, saved.row);
    await linkWaitingCreditNotes(tx, ctx, saved.row);
    if (dossierNeedsAutoAiRead(saved.row))
      emitFinanceHook(ctx, 'dossierNeedsAiRead', { burrowId: ctx.burrow.id, dossierId: saved.row.id });
    return { outcome: 'changed', moved };
  },
});

/**
 * Reads again, on boxes with Finance on, the dossiers an older PDF reader made that nobody touched (oldest first, at
 * most `READ_AGAIN_BATCH` a round). One that fails is logged and tried in the next round; one whose reading can't be
 * stored keeps its fields and isn't tried again.
 */
export async function readStoredAgain(
  services: Services,
  deps: ReadDeps = {},
  signal?: AbortSignal,
): Promise<{ looked: number; changed: number; moved: number; failed: number }> {
  const done = { looked: 0, changed: 0, moved: 0, failed: 0 };
  const rows = await services.db
    .select({
      id: financeDossiers.id,
      burrowId: financeDossiers.burrowId,
      version: financeDossiers.version,
      document: financeDocuments,
    })
    .from(financeDossiers)
    .innerJoin(financeModule, eq(financeModule.burrowId, financeDossiers.burrowId))
    .innerJoin(financeDossierDocuments, eq(financeDossierDocuments.dossierId, financeDossiers.id))
    .innerJoin(financeDocuments, eq(financeDocuments.id, financeDossierDocuments.documentId))
    .where(
      and(
        eq(financeModule.enabled, true),
        eq(financeDocuments.mediaType, 'application/pdf'),
        readsAgain(services.db),
      ),
    )
    .orderBy(asc(financeDossiers.createdAt), asc(financeDossiers.id))
    .limit(READ_AGAIN_BATCH);
  const known = new Map<string, KnownBusiness[]>();
  for (const row of rows) {
    if (signal?.aborted) break;
    done.looked++;
    try {
      let businesses = known.get(row.burrowId);
      if (!businesses) {
        businesses = knownBusinesses(await routingAdministrations(services.db, row.burrowId));
        known.set(row.burrowId, businesses);
      }
      const read = await readFinanceDocument(services, row.document, { ...deps, known: businesses });
      const actorId = await financePrincipal.ensure(services, row.burrowId);
      const store = (fields: typeof read.fields) =>
        services.pipeline.commit(
          financeReadAgain,
          {
            dossierId: row.id,
            documentId: row.document.id,
            expectedVersion: row.version,
            format: read.format,
            fields,
            evidence: fields ? read.evidence : {},
            problem: read.problem,
            extractor: read.extractor === EXTRACTORS.none ? EXTRACTORS.pdf : read.extractor,
          },
          { burrowId: row.burrowId, actorId },
        );
      let res: Awaited<ReturnType<typeof store>>;
      try {
        res = await store(read.fields);
      } catch (err) {
        if (!read.fields) throw err;
        // What was read couldn't be stored: the dossier keeps what it has, and isn't read again for this reader.
        services.log.warn(
          { err: loggedError(err), dossierId: row.id },
          'finance: what was read again could not be stored',
        );
        res = await store(null);
      }
      if (res.status !== 'ok') continue;
      if (res.result.outcome === 'changed') done.changed++;
      if (res.result.moved) done.moved++;
    } catch (err) {
      done.failed++;
      services.log.warn({ err: loggedError(err), dossierId: row.id }, 'finance: a dossier wasn’t read again');
    }
  }
  if (done.changed > 0 || done.failed > 0) services.log.info(done, 'finance: dossiers read again');
  return done;
}
