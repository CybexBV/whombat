/**
 * Whombat Finance's imports (an XAF file, an opening, a CAMT.053 statement, a payroll export, reference figures) and its
 * mail intake, apart from `finance.ts` so each file stays readable. Pure.
 */
import { z } from 'zod';
import {
  CurrencyCode,
  FinanceAdministrationId,
  FinanceDate,
  FinanceDocumentId,
  FinanceEntryId,
  FinanceImportId,
  FinanceMailSourceId,
  FinancePayrollRunId,
  FinanceProposalId,
  Iban,
  MinorAmount,
  PeriodKey,
} from './finance-types.js';

const Text = (max: number) => z.string().max(max);

// ---------------------------------------------------------------------------------------------------------------
// Imports
// ---------------------------------------------------------------------------------------------------------------

export const ImportKind = z.enum(['xaf', 'opening_csv', 'camt053', 'payroll_csv', 'reference_vat_csv']);
export type ImportKind = z.infer<typeof ImportKind>;

/** An import's problems: codes with where (`line 12`, `account 1300`), never text from the file as a sentence. */
export const ImportProblem = z.object({
  code: z.enum([
    'unreadable',
    'wrong_format',
    'unbalanced',
    'unknown_account',
    'duplicate',
    'other_administration',
    'other_currency',
    'before_start',
    'closed_period',
    'missing_field',
    'balance_mismatch',
    'too_large',
    // An opening balance dated on another day than the books' first day.
    'opening_date',
    // A bank line without a reference that says what a line imported before says, where Whombat can't tell whether
    // the two are one movement or two.
    'unclear_repeat',
  ]),
  at: Text(80).nullable(),
  /**
   * The line of the file the problem is about (where a payroll run starts), beside `at` rather than in its words: a
   * reference cut short to fit there, or one that reads like a cut one, never says two runs alike.
   */
  line: z.number().int().min(1).optional(),
  blocking: z.boolean(),
});
export type ImportProblem = z.infer<typeof ImportProblem>;

export const ImportPreview = z.object({
  /** The period the file covers. */
  from: FinanceDate.nullable(),
  to: FinanceDate.nullable(),
  counts: z.object({
    accounts: z.number().int().min(0),
    accountsNew: z.number().int().min(0),
    entries: z.number().int().min(0),
    lines: z.number().int().min(0),
    openItems: z.number().int().min(0),
    statements: z.number().int().min(0),
    bankLines: z.number().int().min(0),
    bankLinesNew: z.number().int().min(0),
    /**
     * Bank lines the file holds before already (a statement it holds twice, a line two overlapping statements share):
     * skipped as repeats, apart from the lines imported before. Absent in previews made before it was counted.
     */
    bankLinesRepeated: z.number().int().min(0).optional(),
    /**
     * Bank lines an earlier file brought in already, as far as the preview could tell: a line it can't tell
     * (`unclear_repeat`) is in none of the counts. Absent in previews made before it was counted.
     */
    bankLinesImportedBefore: z.number().int().min(0).optional(),
    payrollRuns: z.number().int().min(0),
  }),
  totals: z.object({
    debit: MinorAmount,
    credit: MinorAmount,
    /**
     * What the totals are in when the file says it: a bank statement file's own currency (its accounts'), or null when
     * its statements are in several, which have no one total (both are 0 then). Absent: the business's own currency.
     */
    currency: CurrencyCode.nullable().optional(),
  }),
  problems: z.array(ImportProblem).max(200),
  /** A bank statement file for one of the administration's accounts: its balances, as the preview's figures. */
  bank: z
    .object({
      iban: Iban,
      /** The opening balance of the statement that starts first, and the closing balance of the one that ends last. */
      opening: MinorAmount,
      closing: MinorAmount,
      linesIn: z.number().int().min(0),
      linesOut: z.number().int().min(0),
      /**
       * The opening balance is where the statement before it closed; null when there is none before it, or when which
       * one that is can't be told (`beforeUnknown`).
       */
      followsOn: z.boolean().nullable(),
      /**
       * The statement before one of the file's can't be told: statements ending that day with other closing balances,
       * which neither the bank's times nor their balances put in order. No gap is said for it. Absent when it is known.
       */
      beforeUnknown: z.boolean().optional(),
      /**
       * Each statement's opening balance plus its lines gives its closing balance, and so do the figures shown: the
       * opening plus the money in, less the money out (each repeat once), is the closing. False too when a statement of
       * the file other than the one that opens it opens elsewhere than where the one before it closed.
       */
      addsUp: z.boolean(),
      /**
       * Statements of one day whose order neither the bank's times nor their balances tell: which opens and which closes
       * the file can't be said, so `opening` and `closing` are 0 and nothing adds up. Absent when the order is known.
       */
      unordered: z.boolean().optional(),
    })
    .nullable()
    .optional(),
});
export type ImportPreview = z.infer<typeof ImportPreview>;

/** What an import did once it is done: counts, and the entries it posted. */
export const ImportSummary = z.object({
  /** Journal entries posted: an opening balance, or only its difference with what earlier imports posted. */
  entries: z.number().int().min(0),
  entryIds: z.array(FinanceEntryId).max(200),
  /** Earlier imports of the same opening balance whose figures this one changed (by its difference entry). */
  corrects: z.array(FinanceImportId).max(50),
  /** Accounts the file's chart added to the administration's. */
  accountsAdded: z.number().int().min(0),
  openItems: z.number().int().min(0),
  statements: z.number().int().min(0),
  /** Statements and lines that were there already (the same statement or line from an earlier file). */
  statementsSkipped: z.number().int().min(0),
  bankLines: z.number().int().min(0),
  bankLinesSkipped: z.number().int().min(0),
  payrollRuns: z.number().int().min(0),
  payrollRunsSkipped: z.number().int().min(0),
  /** Runs there already with other figures, which the preview said and the import left as they were (none before this count). */
  payrollRunsChanged: z.number().int().min(0).optional(),
  /** Draft booking proposals made (one per payroll run). */
  proposals: z.number().int().min(0),
  /** The accountant's figures stored: month-end balances or VAT rubrics. */
  referenceRows: z.number().int().min(0),
});
export type ImportSummary = z.infer<typeof ImportSummary>;

export const FinanceImport = z.object({
  id: FinanceImportId,
  administrationId: FinanceAdministrationId,
  kind: ImportKind,
  /** Into the books, or as the accountant's figures to compare with. */
  target: z.enum(['books', 'reference']),
  status: z.enum(['previewed', 'running', 'done', 'failed']),
  documentId: FinanceDocumentId,
  preview: ImportPreview.nullable(),
  progress: z.object({ done: z.number().int().min(0), total: z.number().int().min(0) }),
  /** Why it failed; `problems` names what kept it from running when that was the file (another business's, say). */
  error: z.object({ code: Text(60), problems: z.array(ImportProblem).max(200).optional() }).nullable(),
  /** Once done. */
  summary: ImportSummary.nullable(),
  createdAt: z.string(),
  finishedAt: z.string().nullable(),
});
export type FinanceImport = z.infer<typeof FinanceImport>;

export const FinancePayrollRun = z.object({
  id: FinancePayrollRunId,
  administrationId: FinanceAdministrationId,
  provider: Text(60),
  runRef: Text(80),
  period: PeriodKey,
  importId: FinanceImportId,
  proposalId: FinanceProposalId.nullable(),
});
export type FinancePayrollRun = z.infer<typeof FinancePayrollRun>;

// ---------------------------------------------------------------------------------------------------------------
// Mail intake
// ---------------------------------------------------------------------------------------------------------------

export const FinanceMailSource = z.object({
  id: FinanceMailSourceId,
  connectionId: z.string(),
  provider: z.enum(['google', 'microsoft', 'imap']),
  /** The label (Gmail), folder (Outlook) or mailbox (IMAP) Whombat reads invoices from. */
  folderId: Text(300),
  folderName: Text(200),
  administrationIds: z.array(FinanceAdministrationId).min(1).max(50),
  /** Mail received before this day is left alone unless a backfill asks for it. */
  activeFrom: FinanceDate,
  enabled: z.boolean(),
  lastAttemptAt: z.string().nullable(),
  lastSuccessAt: z.string().nullable(),
  /** What went wrong last, as a code. */
  problem: z.enum(['needs_reconnect', 'folder_gone', 'unavailable', 'read_failed']).nullable(),
  counts: z.object({
    stored: z.number().int().min(0),
    waiting: z.number().int().min(0),
    /**
     * Messages Finance couldn't read (they left the folder first, or their files were too large or refused): their
     * invoices may be missing.
     */
    gone: z.number().int().min(0).optional(),
  }),
  /**
   * While Finance looks through the folder's older mail (the first read, a backfill): when the oldest message it
   * reached so far arrived, or null before the first page. Absent or null when it isn't looking.
   */
  reading: z
    .object({ reachedAt: z.string().max(40).nullable() })
    .nullable()
    .optional(),
});
export type FinanceMailSource = z.infer<typeof FinanceMailSource>;

export const MailFolderChoice = z.object({ id: Text(300), name: Text(200) });
