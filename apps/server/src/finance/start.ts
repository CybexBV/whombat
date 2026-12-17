/**
 * Finance's background parts, started once with the server's other services (`index.ts`, docs/architecture/finance.md):
 * - the Inbox source for Finance's questions;
 * - the listener that reads each stored document into a dossier, the round that reads what a restart left unread, the
 *   round that reads again what an older PDF reader read and nobody touched, the one that routes again the
 *   documents that wait for a business (after an update, routing may place more), the one that plans Finance's own
 *   copies again (an update may tell more of them apart), the one that gives suppliers and customers the name their
 *   documents give, and the one (with a listener for stored bank lines) that fills in who a purchase is from when its
 *   payment or its mail says so;
 * - once after an update that changed what reads like an invoice, putting aside the mail stored before it that doesn't
 *   any more and that nobody touched;
 * - the cleanup of files abandoned uploads leave beside the archive;
 * - the mail intake, which reads the folders the owner picked, and the round that looks up in the mailbox the day
 *   mail stored before Finance kept it came in, which dates its drafts again;
 * - the bank link's reader, which reads the owner's bank link after each of the provider's fetches from the bank;
 * - booking, which listens for dossiers that became ready and bank lines an import stored, and makes their drafts,
 *   drafts the ready dossiers a restart left without one, matches the bank lines a restart or a failed hand-off
 *   left unmatched and then books the payments that surely pay a booked invoice and the tax payments whose answer is
 *   certain (at the start and every hour), drafts
 *   the payments that arrived before the invoice they name, and once makes again the purchase drafts an older release
 *   made before dated VAT schemes;
 * - the ECB's reference rates for invoices in another currency, every hour when one is due and soon after booking
 *   found a document waiting for one;
 * - imports that were running when the server stopped, which go on from their next chunk;
 * - AI reading of the accountant's files that wait for it, in the businesses that read with AI (every minute, and
 *   when a file says it waits).
 * Each part checks the switch itself, so a box with Finance off reads and drafts nothing. Returns what stops the
 * listeners and rounds, for tests.
 */
import type { Services } from '../services';
import { startAccountantAiReading } from './accountant/ai';
import { listenForAiReadDossiers, tidyFinanceAiReads } from './ai-reading/watch';
import { onFinanceDocumentStored } from './archive';
import { closeOwnAccountQuestions } from './bank/own-accounts';
import { financeBankLinkReaderFor } from './bank-link/reader';
import { listenForBankLines, matchStrandedBankLines } from './booking/bank-lines';
import { draftStrandedDossiers, listenForReadyDossiers } from './booking/dossiers';
import { listenForBookedItems } from './booking/items-booked';
import { redraftForLearnedDefaultsOnce } from './booking/learned-update-redraft';
import { bookSureEverywhere } from './booking/sure-pairs';
import { redraftForVatSchemesOnce } from './booking/vat-update-redraft';
import { nameCounterpartiesAgain } from './counterparty-names';
import { putAsideAfterUpdate } from './documents/aside-after-update';
import { planCopiesAgain } from './documents/copies-again';
import { sweepFinanceUploads } from './documents/leftovers';
import { readStoredDocument, readWaitingDocuments } from './documents/process';
import type { ReadDeps } from './documents/read';
import { readStoredAgain } from './documents/read-again';
import { routeWaitingAgainEverywhere } from './documents/route-again';
import { fillSuppliersEverywhere, listenForSupplierPayments } from './documents/supplier-fill';
import { listenForRatesWanted, refreshAllFxRates } from './fx/refresh';
import { resumeFinanceImports } from './imports/runner';
import { createWaitingReminderRefresher, registerFinanceInboxSource } from './inbox';
import { loggedError } from './log';
import { financeMailIntakeFor } from './mail/intake';
import { dateStoredMail } from './mail/received-days';

/** How often the rounds run: documents left unread, and files abandoned uploads left. */
export const FINANCE_ROUND_MS = 3_600_000;

export function startFinance(services: Services, deps: ReadDeps = {}): () => void {
  registerFinanceInboxSource();
  financeMailIntakeFor(services).start();
  const refreshWaiting = createWaitingReminderRefresher();
  const stops = [
    onFinanceDocumentStored(readStoredDocument(deps)),
    services.housekeeping.add(
      'finance documents to read',
      FINANCE_ROUND_MS,
      (signal) => readWaitingDocuments(services, deps, signal),
      { first: 'tick' },
    ),
    services.housekeeping.add(
      'finance waiting documents routed again',
      FINANCE_ROUND_MS,
      (signal) => routeWaitingAgainEverywhere(services, signal),
      { first: 'tick' },
    ),
    services.housekeeping.add(
      'finance documents to read again',
      FINANCE_ROUND_MS,
      (signal) => readStoredAgain(services, deps, signal),
      { first: 'tick' },
    ),
    services.housekeeping.add(
      'finance copies planned again',
      FINANCE_ROUND_MS,
      (signal) => planCopiesAgain(services, signal),
      { first: 'tick' },
    ),
    services.housekeeping.add(
      'finance suppliers from payments and mail',
      FINANCE_ROUND_MS,
      (signal) => fillSuppliersEverywhere(services, signal),
      { first: 'tick' },
    ),
    services.housekeeping.add(
      'finance names from documents',
      FINANCE_ROUND_MS,
      (signal) => nameCounterpartiesAgain(services, signal),
      { first: 'tick' },
    ),
    services.housekeeping.add(
      'finance stored mail dated',
      FINANCE_ROUND_MS,
      (signal) => dateStoredMail(services, signal),
      { first: 'tick' },
    ),
    services.housekeeping.add('finance leftover uploads', FINANCE_ROUND_MS, () =>
      sweepFinanceUploads(services),
    ),
    // Matching's catch-up, then the payments that surely pay a booked invoice and the tax payments whose answer is
    // certain, waiting since before this release too.
    services.housekeeping.add('finance bank lines to match', FINANCE_ROUND_MS, async () => {
      await matchStrandedBankLines(services);
      await bookSureEverywhere(services);
    }),
    services.housekeeping.add('finance waiting payments reminder', FINANCE_ROUND_MS, () =>
      refreshWaiting(services),
    ),
    services.housekeeping.add('finance exchange rates', FINANCE_ROUND_MS, () => refreshAllFxRates(services), {
      first: 'tick',
    }),
    services.housekeeping.add('finance ai reading tidy', 60_000, () => tidyFinanceAiReads(services)),
    listenForReadyDossiers(),
    listenForBankLines(),
    listenForSupplierPayments(),
    listenForRatesWanted(),
    financeBankLinkReaderFor(services).start(),
    listenForBookedItems(),
    listenForAiReadDossiers(),
    startAccountantAiReading(services),
  ];
  void draftStrandedDossiers(services)
    .then((n) => n && services.log.info({ dossiers: n }, 'finance drafts ready dossiers a restart left'))
    .catch((err) => services.log.warn({ err: loggedError(err) }, 'finance stranded dossiers not drafted'));
  void matchStrandedBankLines(services)
    .then((n) => n && services.log.info({ bankLines: n }, 'finance matches bank lines a restart left'))
    .catch((err) => services.log.warn({ err: loggedError(err) }, 'finance stranded bank lines not matched'))
    .then(() => bookSureEverywhere(services))
    .then((n) => n && services.log.info({ payments: n }, 'finance books the payments it is sure of'))
    .catch((err) => services.log.warn({ err: loggedError(err) }, 'finance sure payments not booked'));
  void closeOwnAccountQuestions(services)
    .then((n) => n && services.log.info({ boxes: n }, 'finance closes own-account paid_by_other questions'))
    .catch((err) => services.log.warn({ err: loggedError(err) }, 'finance own-account questions not closed'));
  void redraftForVatSchemesOnce(services)
    .then((n) => n && services.log.info({ businesses: n }, 'finance drafts follow the dated VAT schemes'))
    .catch((err) =>
      services.log.warn({ err: loggedError(err) }, 'finance drafts not made again for VAT schemes'),
    );
  void redraftForLearnedDefaultsOnce(services)
    .then((n) => n && services.log.info({ businesses: n }, 'finance suspense drafts follow learned accounts'))
    .catch((err) =>
      services.log.warn(
        { err: loggedError(err) },
        'finance suspense drafts not made again for learned accounts',
      ),
    );
  void putAsideAfterUpdate(services).catch((err) =>
    services.log.warn({ err: loggedError(err) }, 'finance mail not judged again after the update'),
  );
  void resumeFinanceImports(services)
    .then((n) => n && services.log.info({ imports: n }, 'finance imports go on where they stopped'))
    .catch((err) => services.log.warn({ err: loggedError(err) }, 'finance imports did not go on'));
  return () => {
    for (const stop of stops) stop();
  };
}
