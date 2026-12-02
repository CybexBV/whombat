/**
 * Finance's mail intake (Whombat finance.md, docs/architecture/finance.md, "Mail intake"): the folders Finance reads
 * invoices from, and a test run of a mailbox before it is added (session minor 35). Part of `financeEndpoints`, kept in
 * a file of its own so the Finance contract stays readable.
 *
 * A test run reads a mailbox's newest mail the way Finance would and keeps nothing: no document, no supplier, no
 * record of a message. It says per document what Finance would do with it. `finance.mailSourcesTrial` starts one for
 * settings not saved yet, `finance.mailSourcesTrialGet` reads how it goes (read it again while it is `reading`), and
 * `finance.mailSourcesTrialStop` stops it. The box keeps a run's answer a while in memory only.
 */
import { z } from 'zod';
import {
  CurrencyCode,
  DossierKind,
  FINANCE_ADMINISTRATIONS_MAX,
  FINANCE_LIST_MAX,
  FinanceAdministrationId,
  FinanceDate,
  FinanceMailSource,
  FinanceMailSourceId,
  MailFolderChoice,
  MinorAmount,
} from '../domain/finance.js';
import { idSchema } from '../ids.js';
import { BurrowParam, endpoint } from './endpoint.js';
import { OkResponse } from './errors.js';

// The same path as the rest of Finance's contract.
const B = z.object({ burrow: BurrowParam });
const P = '/burrows/:burrow/finance';

/* The folders Finance reads ---------------------------------------------------------------------------------------- */

export const FinanceMailSourcesList = z.object({ sources: z.array(FinanceMailSource).max(FINANCE_LIST_MAX) });
export const FinanceMailFoldersQuery = z.object({ connectionId: z.string().min(1).max(64) });
export const FinanceMailFolders = z.object({ folders: z.array(MailFolderChoice).max(1000) });

export const FinanceMailSourceUpsertBody = z.strictObject({
  /** The source to change; absent adds one. */
  id: FinanceMailSourceId.optional(),
  connectionId: z.string().min(1).max(64),
  folderId: z.string().min(1).max(300),
  folderName: z.string().min(1).max(200),
  administrationIds: z.array(FinanceAdministrationId).min(1).max(FINANCE_ADMINISTRATIONS_MAX),
  activeFrom: FinanceDate,
  enabled: z.boolean().default(true),
  /** Forget the messages Finance couldn't read (gone first, or files it couldn't take): the owner dealt with them. */
  forgetGone: z.literal(true).optional(),
});
export type FinanceMailSourceUpsertBody = z.infer<typeof FinanceMailSourceUpsertBody>;
export const FinanceMailSourceAnswer = z.object({ source: FinanceMailSource });

export const FinanceMailBackfillBody = z.strictObject({ from: FinanceDate });

/* A test run ------------------------------------------------------------------------------------------------------- */

/** How many of a mailbox's newest mails a test run reads, over the folders it is given. */
export const FINANCE_MAIL_TRIAL_MAILS = 100;
/** The most folders one test run reads. */
export const FINANCE_MAIL_TRIAL_FOLDERS_MAX = 20;
/** The most documents a test run lists; past it, only counted (`more`). */
export const FINANCE_MAIL_TRIAL_ITEMS_MAX = 200;

export const FinanceMailTrialId = idSchema('fmt');
export type FinanceMailTrialId = z.infer<typeof FinanceMailTrialId>;

export const FinanceMailTrialBody = z.strictObject({
  connectionId: z.string().min(1).max(64),
  /** Each folder with the businesses its invoices may be for, as the source would have them. */
  folders: z
    .array(
      z.strictObject({
        folderId: z.string().min(1).max(300),
        administrationIds: z.array(FinanceAdministrationId).min(1).max(FINANCE_ADMINISTRATIONS_MAX),
      }),
    )
    .min(1)
    .max(FINANCE_MAIL_TRIAL_FOLDERS_MAX),
});
export type FinanceMailTrialBody = z.infer<typeof FinanceMailTrialBody>;
export const FinanceMailTrialStarted = z.object({ trialId: FinanceMailTrialId });

/**
 * What Finance would do with a document: take it `in` (into its business, or waiting to be read by hand when it can't
 * be read), `ask` which business, leave it alone, see it is `known` already, or not be able to take it.
 */
export const FinanceMailTrialOutcome = z.enum(['in', 'ask', 'left_alone', 'known', 'not_taken']);
export type FinanceMailTrialOutcome = z.infer<typeof FinanceMailTrialOutcome>;

/**
 * Why. `ask`: routing's reasons. `in`: `unreadable` when Finance can't read it (it waits for the owner). Left alone:
 * `not_invoice` (its text doesn't read like an invoice), `no_text` (nothing to read, from a sender Finance kept nothing
 * from), `private` (its supplier's invoices are private). `known`: the same file, or the same invoice (a copy). Not
 * taken: `too_large`, `refused` (the mailbox wouldn't hand it over), `failed` (reading it failed just now).
 */
export const FinanceMailTrialReason = z.enum([
  'no_evidence',
  'conflict',
  'several',
  'weak_only',
  'not_ours',
  'unreadable',
  'not_invoice',
  'no_text',
  'private',
  'same_file',
  'same_invoice',
  'too_large',
  'refused',
  'failed',
]);
export type FinanceMailTrialReason = z.infer<typeof FinanceMailTrialReason>;

/** One document of a mail, and what Finance would do with it. Mail words are cut short; amounts are minor units. */
export const FinanceMailTrialItem = z.object({
  outcome: FinanceMailTrialOutcome,
  reason: FinanceMailTrialReason.nullable(),
  /** When the mail arrived. */
  receivedAt: z.string().nullable(),
  /** The address it came from. */
  sender: z.string().max(200).nullable(),
  subject: z.string().max(200),
  fileName: z.string().max(200),
  kind: DossierKind.nullable(),
  /** The other side as read: the supplier of a purchase, the customer of a sale. */
  party: z.string().max(200).nullable(),
  invoiceNumber: z.string().max(100).nullable(),
  issueDate: FinanceDate.nullable(),
  total: MinorAmount.nullable(),
  currency: CurrencyCode.nullable(),
  /** The business it would go to (`in`), or those Finance would ask between (`ask`). */
  administrationIds: z.array(FinanceAdministrationId).max(FINANCE_ADMINISTRATIONS_MAX),
});
export type FinanceMailTrialItem = z.infer<typeof FinanceMailTrialItem>;

const Tally = z.number().int().min(0);

export const FinanceMailTrial = z.object({
  id: FinanceMailTrialId,
  /** `failed` with a `problem` when the mailbox couldn't be read. */
  status: z.enum(['reading', 'done', 'stopped', 'failed']),
  problem: z.enum(['needs_reconnect', 'folder_gone', 'unavailable']).nullable(),
  /** The mails it reads (the newest, at most `FINANCE_MAIL_TRIAL_MAILS`), once the folders are listed; null before. */
  mails: Tally.nullable(),
  /** The mails read so far. */
  read: Tally,
  /** Mails read that had no PDF or XML file. */
  withoutDocuments: Tally,
  /** When the oldest and the newest of its mails arrived. */
  oldest: z.string().nullable(),
  newest: z.string().nullable(),
  counts: z.object({ in: Tally, ask: Tally, leftAlone: Tally, known: Tally, notTaken: Tally }),
  /** The documents so far, the newest mail first. */
  items: z.array(FinanceMailTrialItem).max(FINANCE_MAIL_TRIAL_ITEMS_MAX),
  /** Documents counted past the last item listed. */
  more: Tally,
});
export type FinanceMailTrial = z.infer<typeof FinanceMailTrial>;
export const FinanceMailTrialAnswer = z.object({ trial: FinanceMailTrial });

/* Endpoints -------------------------------------------------------------------------------------------------------- */

const SRC = B.extend({ mailSourceId: FinanceMailSourceId });
const TRIAL = B.extend({ trialId: FinanceMailTrialId });

export const financeMailEndpoints = {
  mailSourcesList: endpoint({
    id: 'finance.mailSourcesList',
    method: 'GET',
    path: `${P}/mail-sources`,
    summary: 'The mail folders Finance reads invoices from, with how each is doing.',
    params: B,
    response: FinanceMailSourcesList,
  }),
  mailSourcesFolders: endpoint({
    id: 'finance.mailSourcesFolders',
    method: 'GET',
    path: `${P}/mail-sources/folders`,
    summary: 'The folders or labels of a mail connection to choose from.',
    params: B,
    query: FinanceMailFoldersQuery,
    response: FinanceMailFolders,
  }),
  mailSourcesUpsert: endpoint({
    id: 'finance.mailSourcesUpsert',
    method: 'PUT',
    path: `${P}/mail-sources`,
    summary:
      'Add or change a mail folder Finance reads, and the administrations its invoices may be for. Finance never sends, marks or moves mail.',
    params: B,
    body: FinanceMailSourceUpsertBody,
    response: FinanceMailSourceAnswer,
  }),
  mailSourcesRemove: endpoint({
    id: 'finance.mailSourcesRemove',
    method: 'DELETE',
    path: `${P}/mail-sources/:mailSourceId`,
    summary: 'Stop reading a mail folder; the documents stored from it stay.',
    params: SRC,
    response: OkResponse,
  }),
  mailSourcesBackfill: endpoint({
    id: 'finance.mailSourcesBackfill',
    method: 'POST',
    path: `${P}/mail-sources/:mailSourceId/backfill`,
    summary: 'Read a mail folder’s older mail back to a day, too.',
    params: SRC,
    body: FinanceMailBackfillBody,
    response: FinanceMailSourceAnswer,
  }),
  // A test run (session minor 35).
  mailSourcesTrial: endpoint({
    id: 'finance.mailSourcesTrial',
    method: 'POST',
    path: `${P}/mail-sources/trials`,
    summary:
      'Read a mailbox’s newest mail the way Finance would, for settings not saved yet, and keep nothing. Answers the run to read.',
    params: B,
    body: FinanceMailTrialBody,
    response: FinanceMailTrialStarted,
  }),
  mailSourcesTrialGet: endpoint({
    id: 'finance.mailSourcesTrialGet',
    method: 'GET',
    path: `${P}/mail-sources/trials/:trialId`,
    summary: 'How a test run goes, and what Finance would do with each document it read.',
    params: TRIAL,
    response: FinanceMailTrialAnswer,
  }),
  mailSourcesTrialStop: endpoint({
    id: 'finance.mailSourcesTrialStop',
    method: 'POST',
    path: `${P}/mail-sources/trials/:trialId/stop`,
    summary: 'Stop a test run; what it read so far stays to see.',
    params: TRIAL,
    response: OkResponse,
  }),
} as const;
