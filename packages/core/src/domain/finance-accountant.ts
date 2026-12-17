/**
 * The accountant's documents in Whombat Finance (docs/architecture/finance.md, “The accountant's documents”): what the
 * owner's accountant made or filed for a business (VAT returns and their corrections, the EU sales list, corporate and
 * dividend tax returns, annual accounts, minutes) together with what came with it (the owner's approval, the filing
 * receipt, an audit log). Finance reads them, groups them per filing, and compares them with its own books. It never
 * books, files or marks anything by itself: what it finds are suggestions the owner presses. Pure.
 *
 * Amounts are integers in the currency's minor unit, like everywhere in Finance. Nothing here carries text from a file as
 * a sentence of Whombat's own: a fact's quote is shown as a quote, and a file's words never become an instruction.
 */
import { z } from 'zod';
import { Sha256Hex } from './common.js';
import {
  CurrencyCode,
  FinanceAccountantBatchId,
  FinanceAccountantFileId,
  FinanceAccountantGroupId,
  FinanceAdministrationId,
  FinanceBankLineId,
  FinanceDate,
  FinanceDocumentId,
  MinorAmount,
  PeriodKey,
} from './finance-types.js';

const Text = (max: number) => z.string().max(max);

// ---------------------------------------------------------------------------------------------------------------
// Limits
// ---------------------------------------------------------------------------------------------------------------

/** The largest ZIP of accountant's documents the box takes for review (the ZIP itself, as uploaded). */
export const FINANCE_ACCOUNTANT_ZIP_MAX_BYTES = 512 * 1024 * 1024;
/** Files one ZIP may hold; a ZIP with more is refused whole (`too_many_files`). */
export const FINANCE_ACCOUNTANT_ZIP_MAX_ENTRIES = 3000;
/** What all files of one ZIP may unpack to together; past it the ZIP is refused whole (`too_large`). */
export const FINANCE_ACCOUNTANT_ZIP_MAX_UNPACKED = 2 * 1024 * 1024 * 1024;
/** How many times larger than its packed size one file of a ZIP may unpack to (a ZIP bomb otherwise, `unsafe`). */
export const FINANCE_ACCOUNTANT_ZIP_MAX_RATIO = 200;
/** How long a ZIP waits for the owner's review before it is dropped unread. */
export const FINANCE_ACCOUNTANT_BATCH_HOURS = 72;
/** Facts one file may give; the rest are left out and the file says so (`too_many_facts`). */
export const FINANCE_ACCOUNTANT_FACTS_MAX = 400;

// ---------------------------------------------------------------------------------------------------------------
// What a document is
// ---------------------------------------------------------------------------------------------------------------

/**
 * What one accountant's file is. The filing formats (`xbrl`, inline XBRL, the filing gateway's XML) say it themselves;
 * a PDF or an HTML page is sorted by its own words, or by AI where the business allowed it, or by the owner.
 *
 * - `vat_return` / `vat_correction`: a VAT return of a period and a correction of one (the tax office's *suppletie*);
 * - `icp_return`: the EU sales list (*opgaaf ICP*);
 * - `corporate_tax_return` and `corporate_tax_other` (a request to change a provisional assessment, a service message);
 * - `dividend_tax_return`;
 * - `income_tax_return`: a person's own income tax. Never read for a business unless the owner puts it in an
 *   eenmanszaak, and never read with AI;
 * - `annual_accounts` (the full accounts) and `annual_accounts_public` (the shortened set filed for the trade register);
 * - `accountant_report`: the accountant's compilation, review or audit report on the accounts;
 * - `minutes`: minutes or a resolution (adopting the accounts, paying a dividend);
 * - `client_approval`: the owner's approval of a return or the accounts before the accountant files it;
 * - `submission_receipt`: what the filing gateway or the tax office answered (received, accepted, rejected);
 * - `audit_log`: the accountant portal's log of who did what;
 * - `tax_assessment`: a letter from the tax office (a provisional or final assessment);
 * - `correspondence`: a mail or letter about the work;
 * - `export_index`: the portal export's own list of its files, kept, never relied on;
 * - `other`: anything else.
 */
export const AccountantDocKind = z.enum([
  'vat_return',
  'vat_correction',
  'icp_return',
  'corporate_tax_return',
  'corporate_tax_other',
  'dividend_tax_return',
  'income_tax_return',
  'annual_accounts',
  'annual_accounts_public',
  'accountant_report',
  'minutes',
  'client_approval',
  'submission_receipt',
  'audit_log',
  'tax_assessment',
  'correspondence',
  'export_index',
  'other',
]);
export type AccountantDocKind = z.infer<typeof AccountantDocKind>;

/** What a group of the accountant's documents is about: one filing or event of a business. */
export const AccountantTopic = z.enum([
  'vat',
  'icp',
  'corporate_tax',
  'dividend_tax',
  'income_tax',
  'annual_accounts',
  'minutes',
  'other',
]);
export type AccountantTopic = z.infer<typeof AccountantTopic>;

/**
 * A file's part in its group: the filing itself (`main`), a printed or HTML copy of it (`copy`), the owner's approval
 * (`approval`), what the gateway or the tax office answered (`evidence`), the portal's log (`audit_log`), the
 * accountant's report (`report`), anything else that came with it (`attachment`).
 */
export const AccountantFileRole = z.enum([
  'main',
  'copy',
  'approval',
  'evidence',
  'audit_log',
  'report',
  'attachment',
]);
export type AccountantFileRole = z.infer<typeof AccountantFileRole>;

/**
 * Where what Finance knows of a file came from: the filing's own facts (`xbrl`, `ixbrl`), the filing gateway's answer
 * (`digipoort`), rules on the file's own words (`text`), AI reading the business allowed (`ai`), or the owner (`owner`).
 */
export const AccountantReadSource = z.enum(['xbrl', 'ixbrl', 'digipoort', 'text', 'ai', 'owner']);
export type AccountantReadSource = z.infer<typeof AccountantReadSource>;

/**
 * How far reading a file got:
 * - `reading`: Finance reads it now;
 * - `read`: it knows what it is (from the file, AI or the owner);
 * - `waits_for_ai`: the rules couldn't tell and the business allows AI reading: it waits for that read;
 * - `unread`: the rules couldn't tell and no AI may read it (not allowed, a private file, no business yet): the owner
 *   says what it is, or leaves it as `other`;
 * - `refused`: unreadable or unsafe; kept as the original only.
 */
export const AccountantReadState = z.enum(['reading', 'read', 'waits_for_ai', 'unread', 'refused']);
export type AccountantReadState = z.infer<typeof AccountantReadState>;

/**
 * Something about one file, as a code with where (`at`, at most 80 characters, never a sentence from the file):
 * - `unreadable`, `unsafe` (a document type declaration, a script, an encrypted part), `too_large`;
 * - `other_business`: its tax or trade-register number is another business's on this box (held until the owner says);
 * - `unknown_business`: its numbers are none of the box's businesses;
 * - `private_person`: it is a person's own (a citizen service number in it): never read for a business or with AI;
 * - `ambiguous_period`: its period isn't one of the business's own (a VAT period that doesn't match how it files);
 * - `same_content`: the same bytes as another file of the business (kept once);
 * - `same_filing`: another file is the same filing (same message reference), kept beside it;
 * - `superseded`: a newer version of the same filing is the current one;
 * - `too_many_facts`: only the first facts were kept;
 * - `unchecked_fact`: an AI fact whose quote isn't on the page it named was dropped.
 */
export const AccountantFileProblemCode = z.enum([
  'unreadable',
  'unsafe',
  'too_large',
  'other_business',
  'unknown_business',
  'private_person',
  'ambiguous_period',
  'same_content',
  'same_filing',
  'superseded',
  'too_many_facts',
  'unchecked_fact',
]);
export type AccountantFileProblemCode = z.infer<typeof AccountantFileProblemCode>;

export const AccountantFileProblem = z.object({ code: AccountantFileProblemCode, at: Text(80).nullable() });
export type AccountantFileProblem = z.infer<typeof AccountantFileProblem>;

/**
 * The numbers a file names its business by. A citizen service number is never kept, only that one was seen
 * (`privatePerson`).
 */
export const AccountantIdentifiers = z.object({
  /** Dutch VAT numbers (`NL123456789B01`) and other EU VAT ids, as written without spaces. */
  vatNumbers: z.array(Text(20)).max(10),
  /** RSIN / tax numbers of a legal entity (nine digits). */
  rsins: z.array(z.string().regex(/^\d{9}$/)).max(10),
  /** Trade-register (KVK) numbers (eight digits). */
  kvks: z.array(z.string().regex(/^\d{8}$/)).max(10),
  /** Legal names as the file writes them, for a hint only. */
  names: z.array(Text(200)).max(5),
  privatePerson: z.boolean(),
});
export type AccountantIdentifiers = z.infer<typeof AccountantIdentifiers>;

// ---------------------------------------------------------------------------------------------------------------
// Facts
// ---------------------------------------------------------------------------------------------------------------

/**
 * The facts Finance compares, by key. VAT boxes are `vat.<box>.base` and `vat.<box>.vat` (`vat.1a.vat`), as the
 * accountant's figures keep them (`finance_reference_vat`), with the total to pay as `vat.5g.vat` (negative: to claim
 * back); a correction gives the boxes it corrects and `vatcorr.total_old`, `vatcorr.total_new`, `vatcorr.difference`.
 * The other keys are listed in core's `ACCOUNTANT_FACT_KEYS`; a key outside it is kept and shown but compared with
 * nothing.
 */
export const AccountantFactKey = z
  .string()
  .regex(/^[a-z0-9_]+(\.[a-z0-9_]+){0,3}$/)
  .max(60);
export type AccountantFactKey = z.infer<typeof AccountantFactKey>;

export const AccountantFactValue = z.discriminatedUnion('type', [
  z.object({ type: z.literal('amount'), amount: MinorAmount, currency: CurrencyCode }),
  z.object({ type: z.literal('date'), date: FinanceDate }),
  z.object({ type: z.literal('text'), text: Text(200) }),
]);
export type AccountantFactValue = z.infer<typeof AccountantFactValue>;

/**
 * Where a fact is in its file: a filing's fact by its concept and context, the gateway's answer by its element, or a
 * page of a PDF or an HTML page with the words it stands in (a quote of at most 300 characters, shown as a quote). An AI
 * fact keeps only a quote found on the page it named.
 */
export const AccountantFactEvidence = z.discriminatedUnion('source', [
  z.object({ source: z.enum(['xbrl', 'ixbrl']), concept: Text(200), context: Text(200).nullable() }),
  z.object({ source: z.literal('digipoort'), element: Text(120) }),
  z.object({ source: z.enum(['text', 'ai']), page: z.number().int().min(1).nullable(), quote: Text(300) }),
  z.object({ source: z.literal('owner') }),
]);
export type AccountantFactEvidence = z.infer<typeof AccountantFactEvidence>;

export const AccountantFact = z.object({
  key: AccountantFactKey,
  value: AccountantFactValue,
  evidence: AccountantFactEvidence,
});
export type AccountantFact = z.infer<typeof AccountantFact>;

// ---------------------------------------------------------------------------------------------------------------
// Files and groups
// ---------------------------------------------------------------------------------------------------------------

/** A period a document is about: a VAT period, a fiscal year, or the day of an event (`from` = `to`). */
export const AccountantPeriod = z.object({ from: FinanceDate, to: FinanceDate });
export type AccountantPeriod = z.infer<typeof AccountantPeriod>;

export const FinanceAccountantFile = z.object({
  id: FinanceAccountantFileId,
  /** Null while the owner still chooses its business (`other_business`, `unknown_business`). */
  administrationId: FinanceAdministrationId.nullable(),
  documentId: FinanceDocumentId,
  name: Text(255),
  /** Where it was in the ZIP it came in, folders included; null for a file uploaded on its own. */
  path: Text(500).nullable(),
  mediaType: Text(100),
  size: z.number().int().min(0),
  kind: AccountantDocKind,
  role: AccountantFileRole,
  topic: AccountantTopic,
  readSource: AccountantReadSource.nullable(),
  readState: AccountantReadState,
  period: AccountantPeriod.nullable(),
  /** The business's own VAT period it is (`2026-Q3`), for a VAT return or correction whose period is one. */
  periodKey: PeriodKey.nullable(),
  /** The fiscal year it is about (annual accounts, corporate tax), by the year it starts in. */
  fiscalYear: z.number().int().min(1900).max(2999).nullable(),
  groupId: FinanceAccountantGroupId.nullable(),
  /** The newer version of the same filing that is current instead of this one. */
  supersededBy: FinanceAccountantFileId.nullable(),
  /** The filing's own reference (a VAT return's message reference, a gateway receipt's), when it has one. */
  reference: Text(120).nullable(),
  /** When the file says it was made or answered (a gateway's time stamp, a return's creation time). */
  madeAt: z.string().max(40).nullable(),
  identifiers: AccountantIdentifiers,
  problems: z.array(AccountantFileProblem).max(20),
  factCount: z.number().int().min(0),
  /** AI's one-paragraph explanation of what the file is, shown as AI's words, for a file AI read. */
  explanation: Text(600).nullable(),
  addedAt: z.string(),
  /** Changes on every change of the file's row: the owner's actions carry it so two screens never overwrite unseen. */
  version: z.number().int().min(1),
});
export type FinanceAccountantFile = z.infer<typeof FinanceAccountantFile>;

export const FinanceAccountantGroup = z.object({
  id: FinanceAccountantGroupId,
  administrationId: FinanceAdministrationId,
  topic: AccountantTopic,
  period: AccountantPeriod.nullable(),
  periodKey: PeriodKey.nullable(),
  fiscalYear: z.number().int().min(1900).max(2999).nullable(),
  /** The current filing of the group (its newest version); null when the group has only papers around one. */
  mainFileId: FinanceAccountantFileId.nullable(),
  files: z.array(FinanceAccountantFile).max(200),
});
export type FinanceAccountantGroup = z.infer<typeof FinanceAccountantGroup>;

// ---------------------------------------------------------------------------------------------------------------
// What Finance finds
// ---------------------------------------------------------------------------------------------------------------

/**
 * What a comparison found, per business and period:
 * - `vat_differs`: the accountant's VAT return differs from the books' in one or more boxes;
 * - `vat_reference_missing`: the accountant's return isn't the figures Reports compares with yet;
 * - `vat_not_marked_filed`: the gateway accepted the return but the period isn't marked filed in Finance;
 * - `vat_correction`: a correction changed a return's total (shown with what it changed);
 * - `vat_rejected`: the gateway or the tax office refused a filing, and no later one of that period was accepted;
 * - `return_without_receipt`: a filed return with no receipt among the documents;
 * - `receipt_without_return`: a receipt or approval whose filing isn't among the documents;
 * - `annual_differs`: the annual accounts' totals differ from the books at the year's end;
 * - `opening_differs`: the next year's opening in the books differs from the annual accounts' closing figures;
 * - `annual_not_adopted`: annual accounts without a day they were adopted;
 * - `corporate_tax_differs`: the corporate tax return's tax differs from the tax bills recorded for that year;
 * - `dividend_differs` / `dividend_answer_missing`: the dividend tax return against the year-end checklist's answer;
 * - `dividend_tax_unpaid` / `dividend_tax_paid_differs`: the dividend tax return against the dividend tax payments
 *   recognised in the bank (from `FINANCE_ACCOUNTANT_DIVIDEND_MINOR`);
 * - `ambiguous_period`, `business_unclear`: documents that wait for the owner before anything is compared.
 */
export const AccountantFindingKind = z.enum([
  'vat_differs',
  'vat_reference_missing',
  'vat_not_marked_filed',
  'vat_correction',
  'vat_rejected',
  'return_without_receipt',
  'receipt_without_return',
  'annual_differs',
  'opening_differs',
  'annual_not_adopted',
  'corporate_tax_differs',
  'dividend_differs',
  'dividend_answer_missing',
  'dividend_tax_unpaid',
  'dividend_tax_paid_differs',
  'ambiguous_period',
  'business_unclear',
]);
export type AccountantFindingKind = z.infer<typeof AccountantFindingKind>;

/**
 * What one press of a finding does, always through Finance's own owner-only change with what the owner saw:
 * - `use_reference_vat`: the return's boxes become the accountant's figures of that period (`finance.referenceSetVat`);
 * - `mark_vat_filed`: the period is marked filed by the accountant on the receipt's day (`finance.vatFile`);
 * - `save_dividend_answer`: the year-end checklist's dividend day and amount (`finance.yearEndSave`);
 * - `add_tax_assessment`: the corporate tax as a tax bill for *Keep aside* (`finance.taxAssessmentSet`).
 */
export const AccountantSuggestionAction = z.enum([
  'use_reference_vat',
  'mark_vat_filed',
  'save_dividend_answer',
  'add_tax_assessment',
]);
export type AccountantSuggestionAction = z.infer<typeof AccountantSuggestionAction>;

/** One row of a finding's comparison: a VAT box, a total of the accounts. */
export const AccountantFindingRow = z.object({
  /** `vat.1a.vat`, `annual.equity`, … (the fact key the row compares). */
  key: AccountantFactKey,
  ours: MinorAmount.nullable(),
  theirs: MinorAmount.nullable(),
  difference: MinorAmount.nullable(),
});
export type AccountantFindingRow = z.infer<typeof AccountantFindingRow>;

export const FinanceAccountantFinding = z.object({
  /**
   * Stable per subject and period within its business (`vat_differs:2026-Q3`, at most 60 characters), so a dismissal
   * holds until its figures move. To do names it `a:<administration>:<key>`.
   */
  key: Text(60),
  administrationId: FinanceAdministrationId,
  kind: AccountantFindingKind,
  topic: AccountantTopic,
  period: AccountantPeriod.nullable(),
  periodKey: PeriodKey.nullable(),
  fiscalYear: z.number().int().min(1900).max(2999).nullable(),
  /**
   * The books' and the accountant's figure of the finding's main row, and the difference (the books' minus the
   * accountant's, as every comparison with the accountant in Finance); null where none is.
   */
  ours: MinorAmount.nullable(),
  theirs: MinorAmount.nullable(),
  difference: MinorAmount.nullable(),
  currency: CurrencyCode.nullable(),
  rows: z.array(AccountantFindingRow).max(60),
  /** The files the finding stands on, for “Show the document”. */
  fileIds: z.array(FinanceAccountantFileId).max(20),
  /**
   * The bank lines the finding stands on, for opening the payment (from `FINANCE_ACCOUNTANT_DIVIDEND_MINOR`; omitted
   * when none and below that minor).
   */
  bankLineIds: z.array(FinanceBankLineId).max(20).optional(),
  groupId: FinanceAccountantGroupId.nullable(),
  /** The one press the finding offers; null when it only asks the owner to look. */
  suggestion: AccountantSuggestionAction.nullable(),
  /**
   * A short fingerprint of everything the finding shows (its rows, its figures and the days it stands on): a press
   * carries it, so one made on rows the owner didn't see is refused, and a dismissal holds only while it is the same.
   */
  digest: z.string().min(1).max(32),
  /** `open` until the owner dismisses it or its press is done; a dismissed one opens again when its figures move. */
  state: z.enum(['open', 'dismissed', 'done']),
});
export type FinanceAccountantFinding = z.infer<typeof FinanceAccountantFinding>;

// ---------------------------------------------------------------------------------------------------------------
// A ZIP under review
// ---------------------------------------------------------------------------------------------------------------

/** Why a whole ZIP is refused. Nothing of a refused ZIP is kept. */
export const AccountantBatchProblemCode = z.enum([
  'not_zip',
  'encrypted',
  'too_many_files',
  'too_large',
  'unsafe',
  'unreadable',
]);
export type AccountantBatchProblemCode = z.infer<typeof AccountantBatchProblemCode>;

/**
 * One folder of a ZIP as the review shows it: the business it seems to be (from the numbers inside its files, never from
 * its name alone), and the owner's choice. A folder of a private person is left out unless the owner chooses otherwise.
 */
export const AccountantBatchFolder = z.object({
  /** The folder's path in the ZIP (`Acme BV/`), the key the owner's choice names it by. */
  key: Text(500),
  label: Text(200),
  suggestedAdministrationId: FinanceAdministrationId.nullable(),
  /** What the suggestion stands on; null when nothing in the folder names a business on the box. */
  matchedBy: z.enum(['vat', 'rsin', 'kvk', 'name']).nullable(),
  privatePerson: z.boolean(),
  /** The owner's choice (the suggestion until they change it); null leaves the folder out. */
  administrationId: FinanceAdministrationId.nullable(),
  include: z.boolean(),
  files: z.number().int().min(0),
  years: z.array(z.number().int().min(1900).max(2999)).max(50),
  /** How many of its files carry a business's numbers that aren't the chosen business's. */
  conflicts: z.number().int().min(0),
});
export type AccountantBatchFolder = z.infer<typeof AccountantBatchFolder>;

export const AccountantBatchEntry = z.object({
  path: Text(500),
  folderKey: Text(500),
  size: z.number().int().min(0),
  sha256: Sha256Hex.nullable(),
  kind: AccountantDocKind,
  topic: AccountantTopic,
  period: AccountantPeriod.nullable(),
  /** Files that seem to be one filing share a key (`vat:2026-Q3`), so the review shows them together. */
  groupKey: Text(120).nullable(),
  identifiers: AccountantIdentifiers,
  problems: z.array(AccountantFileProblem).max(10),
  /** Already among the business's accountant's documents (same bytes): adding it again adds nothing. */
  known: z.boolean(),
  include: z.boolean(),
});
export type AccountantBatchEntry = z.infer<typeof AccountantBatchEntry>;

export const FinanceAccountantBatch = z.object({
  id: FinanceAccountantBatchId,
  name: Text(255),
  size: z.number().int().min(0),
  /**
   * `reading`: the box reads the ZIP; `review`: it waits for the owner; `adding`: the chosen files are being added;
   * `added`, `dropped`, `refused` (with `problem`), `expired` (not reviewed in time).
   */
  status: z.enum(['reading', 'review', 'adding', 'added', 'dropped', 'refused', 'expired']),
  problem: z.object({ code: AccountantBatchProblemCode, at: Text(80).nullable() }).nullable(),
  folders: z.array(AccountantBatchFolder).max(200),
  entries: z.array(AccountantBatchEntry).max(FINANCE_ACCOUNTANT_ZIP_MAX_ENTRIES),
  counts: z.object({
    files: z.number().int().min(0),
    included: z.number().int().min(0),
    groups: z.number().int().min(0),
    added: z.number().int().min(0),
    known: z.number().int().min(0),
  }),
  expiresAt: z.string(),
  version: z.number().int().min(1),
});
export type FinanceAccountantBatch = z.infer<typeof FinanceAccountantBatch>;
