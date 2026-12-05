/**
 * Invoices read again when the PDF reader improves (docs/architecture/finance.md). A dossier made from one PDF by an
 * older reader (`extractorVersion`), that nobody touched yet, is read again from its archived file in the hourly round,
 * a batch at a time (a mail's invoice before its payment receipt), and saved by one short command signed by Finance's
 * own signer: its fields, its kind, its supplier or customer and its business, as if it came in now. That includes one
 * waiting as a possible copy (Finance's own copy is planned again, also when it reads the same) and one booking drafted
 * by its own rules: when it reads otherwise now, that draft goes and booking drafts it again. One a
 * person, the assistant or AI reading filled in, placed, set aside, called private or answered a question about stays
 * as it is; so does one with a draft a person made, approved or rejected, one that is booked, and one with a UBL copy,
 * whose fields don't come from the PDF's text.
 */
import { canonicalJson, FinanceDocumentId, FinanceDossierId } from '@whombat/core';
import { and, asc, eq, inArray, isNull, like, ne, notExists, type SQL, sql } from 'drizzle-orm';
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
import type { FinanceDocumentRow } from '../archive';
import { dayIn } from '../dates';
import type { KnownBusiness } from '../formats/pdf-parties';
import { emitFinanceHook } from '../hooks';
import { loggedError } from '../log';
import { financeCommand } from '../module';
import { financePrincipal } from '../principal';
import { routingAdministrations } from '../routing/facts';
import { letDraftGo, lockDossier } from './commands';
import { copySide, mailCopies } from './copies';
import { ExtractionInput, invoiceFacts, withoutNul } from './intake';
import { creditedInvoice, linkWaitingCreditNotes } from './plan';
import { EXTRACTORS, knownBusinesses, type ReadDeps, readFinanceDocument } from './read';
import { sameRouting } from './route-again';
import { planCopyAgain, routed, saveDossier } from './save';
import { sourcesToday } from './sources-today';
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

/** A dossier to read again, with its one PDF. */
interface Stale {
  id: string;
  burrowId: string;
  version: number;
  document: FinanceDocumentRow;
}

/**
 * Reads again, on boxes with Finance on, the dossiers an older PDF reader made that nobody touched (oldest first, about
 * `READ_AGAIN_BATCH` a round). A payment receipt's turn reads its mail's invoice first, also one past the batch, so the
 * receipt finds its invoice live and settles as its copy rather than going live, and being booked, between two rounds;
 * none is read twice in a round. One that fails is logged and tried in the next round; one whose reading can't be
 * stored keeps its fields and isn't tried again.
 */
export async function readStoredAgain(
  services: Services,
  deps: ReadDeps = {},
  signal?: AbortSignal,
  options: { batch?: number } = {},
): Promise<{ looked: number; changed: number; moved: number; failed: number }> {
  const done = { looked: 0, changed: 0, moved: 0, failed: 0 };
  const stale = (only?: SQL) =>
    services.db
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
          only,
        ),
      )
      .orderBy(asc(financeDossiers.createdAt), asc(financeDossiers.id));
  const rows = await stale().limit(options.batch ?? READ_AGAIN_BATCH);
  const known = new Map<string, KnownBusiness[]>();
  const read = new Set<string>();

  const readOne = async (row: Stale) => {
    done.looked++;
    try {
      let businesses = known.get(row.burrowId);
      if (!businesses) {
        businesses = knownBusinesses(await routingAdministrations(services.db, row.burrowId));
        known.set(row.burrowId, businesses);
      }
      const reading = await readFinanceDocument(services, row.document, { ...deps, known: businesses });
      const actorId = await financePrincipal.ensure(services, row.burrowId);
      const store = (fields: typeof reading.fields) =>
        services.pipeline.commit(
          financeReadAgain,
          {
            dossierId: row.id,
            documentId: row.document.id,
            expectedVersion: row.version,
            format: reading.format,
            fields,
            evidence: fields ? reading.evidence : {},
            problem: reading.problem,
            extractor: reading.extractor === EXTRACTORS.none ? EXTRACTORS.pdf : reading.extractor,
          },
          { burrowId: row.burrowId, actorId },
        );
      let res: Awaited<ReturnType<typeof store>>;
      try {
        res = await store(reading.fields);
      } catch (err) {
        if (!reading.fields) throw err;
        // What was read couldn't be stored: the dossier keeps what it has, and isn't read again for this reader.
        services.log.warn(
          { err: loggedError(err), dossierId: row.id },
          'finance: what was read again could not be stored',
        );
        res = await store(null);
      }
      if (res.status !== 'ok') return;
      if (res.result.outcome === 'changed') done.changed++;
      if (res.result.moved) done.moved++;
    } catch (err) {
      done.failed++;
      services.log.warn({ err: loggedError(err), dossierId: row.id }, 'finance: a dossier wasn’t read again');
    }
  };

  for (const row of rows) {
    for (const next of await invoicesFirst(services, row, stale)) {
      if (signal?.aborted) break;
      if (read.has(next.id)) continue;
      read.add(next.id);
      await readOne(next);
    }
    if (signal?.aborted) break;
  }
  if (done.changed > 0 || done.failed > 0) services.log.info(done, 'finance: dossiers read again');
  return done;
}

/**
 * What one turn reads: `row`, and when it reads as a payment receipt that came by mail, first the dossiers from its mail
 * that are read again too and don't read as one (its invoice). Reads only; one whose mail can't be read is read alone.
 */
async function invoicesFirst(
  services: Services,
  row: Stale,
  stale: (only?: SQL) => Promise<Stale[]>,
): Promise<Stale[]> {
  try {
    const [dossier] = await services.db.select().from(financeDossiers).where(eq(financeDossiers.id, row.id));
    if (!dossier) return [row];
    const side = await copySide(services.db, dossier);
    if (!side.paymentReceipt || side.mails.length === 0) return [row];
    const invoices: string[] = [];
    for (const other of await mailCopies(services.db, dossier, side.mails, {
      which: readsAgain(services.db),
    }))
      if (!(await copySide(services.db, other)).paymentReceipt) invoices.push(other.id);
    if (invoices.length === 0) return [row];
    return [...(await stale(inArray(financeDossiers.id, invoices))), row];
  } catch (err) {
    services.log.warn({ err: loggedError(err), dossierId: row.id }, 'finance: a receipt’s mail wasn’t read');
    return [row];
  }
}
