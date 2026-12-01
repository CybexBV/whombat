/**
 * Finance's background parts, started once with the server's other services (`index.ts`, docs/architecture/finance.md):
 * - the Inbox source for Finance's questions;
 * - the listener that reads each stored document into a dossier, and the round that reads what a restart left unread;
 * - the cleanup of files abandoned uploads leave beside the archive;
 * - the mail intake, which reads the folders the owner picked;
 * - booking, which listens for dossiers that became ready and bank lines an import stored, and makes their drafts,
 *   and drafts the ready dossiers a restart left without one;
 * - imports that were running when the server stopped, which go on from their next chunk.
 * Each part checks the switch itself, so a box with Finance off reads and drafts nothing. Returns what stops the
 * listeners and rounds, for tests.
 */
import type { Services } from '../services';
import { onFinanceDocumentStored } from './archive';
import { listenForBankLines } from './booking/bank-lines';
import { draftStrandedDossiers, listenForReadyDossiers } from './booking/dossiers';
import { sweepFinanceUploads } from './documents/leftovers';
import { readStoredDocument, readWaitingDocuments } from './documents/process';
import type { ReadDeps } from './documents/read';
import { resumeFinanceImports } from './imports/runner';
import { registerFinanceInboxSource } from './inbox';
import { loggedError } from './log';
import { financeMailIntakeFor } from './mail/intake';

/** How often the rounds run: documents left unread, and files abandoned uploads left. */
export const FINANCE_ROUND_MS = 3_600_000;

export function startFinance(services: Services, deps: ReadDeps = {}): () => void {
  registerFinanceInboxSource();
  financeMailIntakeFor(services).start();
  const stops = [
    onFinanceDocumentStored(readStoredDocument(deps)),
    services.housekeeping.add(
      'finance documents to read',
      FINANCE_ROUND_MS,
      (signal) => readWaitingDocuments(services, deps, signal),
      { first: 'tick' },
    ),
    services.housekeeping.add('finance leftover uploads', FINANCE_ROUND_MS, () =>
      sweepFinanceUploads(services),
    ),
    listenForReadyDossiers(),
    listenForBankLines(),
  ];
  void draftStrandedDossiers(services)
    .then((n) => n && services.log.info({ dossiers: n }, 'finance drafts ready dossiers a restart left'))
    .catch((err) => services.log.warn({ err: loggedError(err) }, 'finance stranded dossiers not drafted'));
  void resumeFinanceImports(services)
    .then((n) => n && services.log.info({ imports: n }, 'finance imports go on where they stopped'))
    .catch((err) => services.log.warn({ err: loggedError(err) }, 'finance imports did not go on'));
  return () => {
    for (const stop of stops) stop();
  };
}
