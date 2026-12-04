/**
 * Reading documents into dossiers in the background (docs/architecture/finance.md): after every commit that stored a
 * document meant for a dossier (`onFinanceDocumentStored`), and in a catch-up round for documents a restart left
 * unread. Reading happens outside any transaction; the result is stored by one short command signed by Finance's own
 * signer. A document already in a dossier is left alone, so the round and the listener can meet without harm.
 */
import { and, asc, eq, exists, notExists, or, sql } from 'drizzle-orm';
import {
  financeDocumentSources,
  financeDocuments,
  financeDossierDocuments,
  financeModule,
} from '../../db/schema/index';
import type { Services } from '../../services';
import type { FinanceDocumentStoredEvent } from '../archive';
import { loggedError } from '../log';
import { financeEnabled } from '../module';
import { financePrincipal } from '../principal';
import { DROPPED_UPLOAD, financeStoreExtraction, meantForDossier } from './intake';
import { type Extraction, type ReadDeps, readFinanceDocument } from './read';

/** How many unread documents one catch-up round reads, oldest first. */
export const CATCH_UP_BATCH = 100;

export type ReadOutcome = 'stored' | 'skipped' | 'off' | 'failed';

/** Reads one document into a dossier, unless Finance is off or it is in one already. */
export async function readIntoDossier(
  services: Services,
  burrowId: string,
  documentId: string,
  deps: ReadDeps = {},
): Promise<ReadOutcome> {
  if (!(await financeEnabled(services.db, burrowId))) return 'off';
  const [row] = await services.db
    .select()
    .from(financeDocuments)
    .where(and(eq(financeDocuments.id, documentId), eq(financeDocuments.burrowId, burrowId)));
  if (!row) return 'skipped';
  const [inDossier] = await services.db
    .select({ id: financeDossierDocuments.dossierId })
    .from(financeDossierDocuments)
    .where(eq(financeDossierDocuments.documentId, documentId))
    .limit(1);
  if (inDossier) return 'skipped';
  const sources = await services.db
    .select({ source: financeDocumentSources.source, sourceRef: financeDocumentSources.sourceRef })
    .from(financeDocumentSources)
    .where(eq(financeDocumentSources.documentId, documentId));
  if (!sources.some(meantForDossier)) return 'skipped';
  const extraction = await readFinanceDocument(services, row, deps);
  const actorId = await financePrincipal.ensure(services, burrowId);
  const store = (input: Extraction) =>
    services.pipeline.commit(financeStoreExtraction, { documentId, ...input }, { burrowId, actorId });
  let result: Awaited<ReturnType<typeof store>>;
  try {
    result = await store(extraction);
  } catch (err) {
    if (!extraction.fields) throw err;
    // What was read couldn't be stored (something in the file the contract doesn't take): the document still gets
    // its dossier, as one to fill in by hand, so it never waits in every later round.
    services.log.warn({ err: loggedError(err), documentId }, 'finance: what was read could not be stored');
    result = await store({ ...extraction, fields: null, evidence: {}, problem: 'unsupported_type' });
  }
  if (result.status !== 'ok') return 'failed';
  return result.result.skipped ? 'skipped' : 'stored';
}

/** The listener for stored documents: one meant for a dossier is read now. */
export function readStoredDocument(deps: ReadDeps = {}) {
  return async (services: Services, event: FinanceDocumentStoredEvent): Promise<void> => {
    if (!meantForDossier({ source: event.source.kind, sourceRef: event.source.ref })) return;
    await readIntoDossier(services, event.burrowId, event.documentId, deps);
  };
}

/**
 * Documents meant for a dossier that aren't in one, on boxes with Finance on, oldest first: what a restart between
 * storing and reading left behind. Each is read in turn; one that fails is logged and tried in the next round.
 */
export async function readWaitingDocuments(
  services: Services,
  deps: ReadDeps = {},
  signal?: AbortSignal,
): Promise<{ read: number; failed: number }> {
  const waiting = await services.db
    .select({ id: financeDocuments.id, burrowId: financeDocuments.burrowId })
    .from(financeDocuments)
    .innerJoin(financeModule, eq(financeModule.burrowId, financeDocuments.burrowId))
    .where(
      and(
        eq(financeModule.enabled, true),
        notExists(
          services.db
            .select({ one: sql`1` })
            .from(financeDossierDocuments)
            .where(eq(financeDossierDocuments.documentId, financeDocuments.id)),
        ),
        exists(
          services.db
            .select({ one: sql`1` })
            .from(financeDocumentSources)
            .where(
              and(
                eq(financeDocumentSources.documentId, financeDocuments.id),
                or(
                  eq(financeDocumentSources.source, 'mail'),
                  and(
                    eq(financeDocumentSources.source, 'upload'),
                    sql`coalesce(${financeDocumentSources.sourceRef}->>'purpose', 'dossier') <> 'import'`,
                    sql`coalesce(${financeDocumentSources.sourceRef}->>${DROPPED_UPLOAD}, 'false') <> 'true'`,
                  ),
                ),
              ),
            ),
        ),
      ),
    )
    .orderBy(asc(financeDocuments.receivedAt), asc(financeDocuments.id))
    .limit(CATCH_UP_BATCH);
  let read = 0;
  let failed = 0;
  for (const doc of waiting) {
    if (signal?.aborted) break;
    try {
      const outcome = await readIntoDossier(services, doc.burrowId, doc.id, deps);
      if (outcome === 'stored') read++;
      if (outcome === 'failed') failed++;
    } catch (err) {
      failed++;
      services.log.warn(
        { err: loggedError(err), documentId: doc.id },
        'finance: a document could not be read',
      );
    }
  }
  return { read, failed };
}
