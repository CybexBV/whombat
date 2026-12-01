/**
 * Finance's background parts, started once with the server's other services (`index.ts`): the Inbox source, the
 * listener that reads each stored document into a dossier, the round that reads what a restart left unread, and the
 * cleanup of files abandoned uploads leave beside the archive. Other parts of Finance register their own listeners
 * here too. Returns what stops them, for tests.
 */
import type { Services } from '../services';
import { onFinanceDocumentStored } from './archive';
import { sweepFinanceUploads } from './documents/leftovers';
import { readStoredDocument, readWaitingDocuments } from './documents/process';
import type { ReadDeps } from './documents/read';
import { registerFinanceInboxSource } from './inbox';

/** How often the rounds run: documents left unread, and files abandoned uploads left. */
export const FINANCE_ROUND_MS = 3_600_000;

export function startFinance(services: Services, deps: ReadDeps = {}): () => void {
  registerFinanceInboxSource();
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
  ];
  return () => {
    for (const stop of stops) stop();
  };
}
