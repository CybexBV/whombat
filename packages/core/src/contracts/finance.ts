/**
 * Whombat Finance (Whombat docs/decisions/finance.md, docs/architecture/finance.md): the owner's REST contract for the
 * books of their businesses, kept on the box beside the accountant's. Session ops too (`finance.*`, session minor 30;
 * `finance.addressFind` from minor 31), for the box's owner only: a member's or an admin's session doesn't have them,
 * and every handler refuses anyone else.
 *
 * Ops are `finance.<part><Action>` (`finance.administrationsList` is the design's `administrations.list`). Changes to
 * an object with a version carry `expectedVersion`: a stale device gets `conflict` with `details: {code: 'stale',
 * current}`, the object as it is now. Approving a proposal carries an `idempotencyKey`, so pressing twice posts once.
 * Lists answer a page (`limit`, at most `FINANCE_LIST_MAX`) and `nextCursor` for the next. Amounts are integer cents.
 *
 * A document's bytes travel over the session: `finance.documentsUpload` reserves an upload, the app sends the bytes as
 * an `upload` stream to `{type: 'finance-document', burrow, uploadId}` (its `stream_done.output` is
 * `FinanceDocumentStored`), and an archived original comes back as a `download` stream of `{type: 'finance-document',
 * burrow, documentId}`, as attachments do.
 */
import { z } from 'zod';
import { Count, Cursor, JsonValue } from '../domain/common.js';
import {
  AccountCode,
  AccountRole,
  AccountType,
  BankLineStatus,
  CurrencyCode,
  DossierKind,
  DossierStatus,
  FINANCE_ADMINISTRATIONS_MAX,
  FINANCE_LIST_MAX,
  FinanceAccount,
  FinanceAdministration,
  FinanceAdministrationId,
  FinanceAdministrationInput,
  FinanceBankAccount,
  FinanceBankAccountId,
  FinanceBankLine,
  FinanceBankLineId,
  FinanceBankStatement,
  FinanceComparison,
  FinanceCounterpartyId,
  FinanceDate,
  FinanceDifference,
  FinanceDifferenceId,
  FinanceDocument,
  FinanceDocumentId,
  FinanceDossier,
  FinanceDossierAiConsent,
  FinanceDossierId,
  FinanceDossierSummary,
  FinanceEcbRate,
  FinanceEntry,
  FinanceEntryId,
  FinanceImport,
  FinanceImportId,
  FinanceInvoiceRate,
  FinanceLeftBehindBalance,
  FinanceLineId,
  FinancePaymentHint,
  FinancePayrollRun,
  FinancePeriod,
  FinanceProposal,
  FinanceProposalId,
  FinanceQuestion,
  FinanceSameWay,
  FinanceStatementId,
  FinanceStatus,
  FinanceSuggestedRate,
  FinanceSupplierHint,
  FxRate,
  Iban,
  ImportKind,
  InvoiceFields,
  KnownCurrencyCode,
  MinorAmount,
  PeriodKey,
  ProposalKind,
  ProposalLine,
  ProposalStatus,
  QuestionReason,
  RevenueKind,
  VatCode,
  VatReport,
  VatRubric,
} from '../domain/finance.js';
import { LedgerRow, OpenItem, TrialBalance } from '../domain/finance-ledger.js';
import { HOUSE_NUMBER_MAX } from '../finance/address.js';
import { CHART_TEMPLATE_IDS } from '../finance/chart-template.js';
import { idSchema } from '../ids.js';
import { BurrowParam, endpoint, limitQuery, QueryBool } from './endpoint.js';
import { financeAiReadingEndpoints } from './finance-ai-reading.js';
import { FinanceBankAnswerBody, financeAnswerEndpoints } from './finance-answers.js';
import { financeBankLinkEndpoints } from './finance-bank-link.js';
import { financeBeforeStartEndpoints } from './finance-before-start.js';
import { financeBookPairEndpoints } from './finance-book-pair.js';
import { financeDeadlineEndpoints } from './finance-deadlines.js';
import { financeIcpEndpoints } from './finance-icp-kor.js';
import { financeMailEndpoints } from './finance-mail.js';
import { financePackageEndpoints } from './finance-package.js';
import { financePairEndpoints } from './finance-pairs.js';
import { financePaysItemEndpoints } from './finance-pays-item.js';
import { financeReceiptEndpoints } from './finance-receipts.js';
import { FinanceSameSupplier, financeSameSupplierEndpoints } from './finance-same-supplier.js';
import { financePaymentRuleEndpoints } from './finance-payment-rules.js';
import { financeSameWayEndpoints } from './finance-same-way.js';
import { financeSupplierChoiceEndpoints } from './finance-supplier-choice.js';
import { financeTodoEndpoints } from './finance-todo.js';
import { FinanceDocumentUploadAnswer, FinanceDocumentUploadBody } from './finance-uploads.js';
import { financeVatFilingEndpoints } from './finance-vat-filing.js';
import { FinancePaidFrom, financeWhichBusinessEndpoints } from './finance-which-business.js';
import { financeYearEndEndpoints } from './finance-year-end.js';

/* Values ---------------------------------------------------------------------------------------------------------- */

export const FinanceAdminChangeId = idSchema('fch');

/** The version a change was made against; a stale one is `conflict` with the current object. */
export const ExpectedVersion = z.number().int().min(1);

/** The app's own key for one approval, the same for every try of it, so pressing twice posts once. */
export const IdempotencyKey = z.string().regex(/^[A-Za-z0-9_-]{16,64}$/);

/** One press of *Book all*, sent with every approval that press makes (session minor 36; kept in the signed event). */
export const BookAllPressId = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/);
export type BookAllPressId = z.infer<typeof BookAllPressId>;

/** A month, `2027-01`. */
export const MonthKey = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);

/** The parts of Finance a `finance.changed` event says moved; the client reads its Finance queries again. */
export const FINANCE_CHANGE_AREAS = [
  'module',
  'administrations',
  'accounts',
  'bank_accounts',
  'periods',
  'documents',
  'dossiers',
  'questions',
  'proposals',
  'entries',
  'bank',
  'imports',
  'reports',
  'mail',
] as const;
export const FinanceChangeArea = z.enum(FINANCE_CHANGE_AREAS);
export type FinanceChangeArea = z.infer<typeof FinanceChangeArea>;

/* Paths ----------------------------------------------------------------------------------------------------------- */

const B = z.object({ burrow: BurrowParam });
const BA = B.extend({ administrationId: FinanceAdministrationId });
const Page = { cursor: Cursor.optional(), limit: limitQuery(50, FINANCE_LIST_MAX) };
const NextCursor = Cursor.nullable();

/* Module and settings --------------------------------------------------------------------------------------------- */

export const FinanceSetEnabledBody = z.strictObject({ enabled: z.boolean() });

export const FinanceAdministrationsList = z.object({
  administrations: z.array(FinanceAdministration).max(FINANCE_ADMINISTRATIONS_MAX),
});

/** One change to settings that affect bookings, kept for history with the day it counts from. */
export const FinanceAdministrationChange = z.object({
  id: FinanceAdminChangeId,
  administrationId: FinanceAdministrationId,
  /** The administration's version this change made. */
  version: z.number().int().min(1),
  /** The day it counts from, for VAT settings and the chart; null when it counts from the start. */
  effectiveFrom: FinanceDate.nullable(),
  /** Per field (`vatPeriod`, `accounts.4100`), what it was and what it became. */
  changed: z.record(z.string(), z.object({ from: JsonValue, to: JsonValue })),
  at: z.string(),
});
export type FinanceAdministrationChange = z.infer<typeof FinanceAdministrationChange>;

export const FinanceAdministrationAnswer = z.object({
  administration: FinanceAdministration,
  /** Unedited pending answer drafts superseded because they no longer fit after a form change (from FINANCE_FORMS_MINOR). */
  freedAnswerDrafts: z.number().int().min(0).optional(),
});
export type FinanceAdministrationAnswer = z.infer<typeof FinanceAdministrationAnswer>;

/** A Dutch postcode and house number to look up (`1234 AB`, `12A`); the number may carry a letter and an addition. */
export const FinanceAddressFindQuery = z.object({
  postcode: z
    .string()
    .trim()
    .regex(/^[1-9]\d{3} ?[a-zA-Z]{2}$/),
  number: z
    .string()
    .trim()
    .max(HOUSE_NUMBER_MAX)
    .regex(/^[1-9]\d{0,4}[a-zA-Z0-9]*(?:[ -][a-zA-Z0-9]+)*$/),
});
export type FinanceAddressFindQuery = z.infer<typeof FinanceAddressFindQuery>;

/** The address the Dutch register has at a postcode and house number: the street line with the number, and the town. */
export const FinanceAddressFound = z.object({
  street: z.string().min(1).max(200),
  postcode: z.string().min(1).max(20),
  city: z.string().min(1).max(100),
});
export type FinanceAddressFound = z.infer<typeof FinanceAddressFound>;

/** Null when the register has no address at that postcode and number. */
export const FinanceAddressFindResult = z.object({ address: FinanceAddressFound.nullable() });
export type FinanceAddressFindResult = z.infer<typeof FinanceAddressFindResult>;

export const FinanceAdministrationDetail = z.object({
  administration: FinanceAdministration,
  /** Newest first. */
  changes: z.array(FinanceAdministrationChange).max(FINANCE_LIST_MAX),
});
export type FinanceAdministrationDetail = z.infer<typeof FinanceAdministrationDetail>;

export const FinanceChartTemplateId = z.enum(CHART_TEMPLATE_IDS);

export const FinanceAdministrationCreateBody = FinanceAdministrationInput.extend({
  /** The chart to start from; `empty` starts without accounts; absent picks the template for `formKind`. */
  chart: z.union([FinanceChartTemplateId, z.literal('empty')]).optional(),
});
export type FinanceAdministrationCreateBody = z.infer<typeof FinanceAdministrationCreateBody>;

export const FinanceAdministrationUpdateBody = z.strictObject({
  expectedVersion: ExpectedVersion,
  changes: FinanceAdministrationInput.partial(),
  /** The day VAT settings count from; today when they change without one. */
  effectiveFrom: FinanceDate.optional(),
});
export type FinanceAdministrationUpdateBody = z.infer<typeof FinanceAdministrationUpdateBody>;

export const FinanceAccountInput = z.strictObject({
  code: AccountCode,
  name: z.string().trim().min(1).max(200),
  type: AccountType,
  rgsCode: z.string().max(40).nullable().default(null),
  /** What a revenue account holds; left out (an app below `FINANCE_ICP_MINOR`) keeps what is saved. */
  revenueKind: RevenueKind.nullable().optional(),
  defaultVatCode: VatCode.nullable().default(null),
  role: AccountRole.nullable().default(null),
  activeFrom: FinanceDate.nullable().default(null),
  activeUntil: FinanceDate.nullable().default(null),
});
export type FinanceAccountInput = z.infer<typeof FinanceAccountInput>;

export const FinanceAccountsQuery = z.object({
  /** Only accounts open (or closed) today. */
  active: QueryBool.optional(),
  /** Codes after this one. */
  cursor: Cursor.optional(),
  limit: limitQuery(FINANCE_LIST_MAX, FINANCE_LIST_MAX),
});

export const FinanceAccountsList = z.object({
  /** The administration's version: what a chart change sends as `expectedVersion`. */
  administrationVersion: z.number().int().min(1),
  /** In code order. */
  accounts: z.array(FinanceAccount).max(FINANCE_LIST_MAX),
  nextCursor: NextCursor,
});
export type FinanceAccountsList = z.infer<typeof FinanceAccountsList>;

/** Accounts added or changed by their code; a chart change is the administration's, with its own version. */
export const FinanceAccountsUpsertBody = z.strictObject({
  expectedVersion: ExpectedVersion,
  accounts: z.array(FinanceAccountInput).min(1).max(FINANCE_LIST_MAX),
  effectiveFrom: FinanceDate.optional(),
});
export type FinanceAccountsUpsertBody = z.infer<typeof FinanceAccountsUpsertBody>;

export const FinanceApplyTemplateBody = z.strictObject({
  expectedVersion: ExpectedVersion,
  template: FinanceChartTemplateId,
  effectiveFrom: FinanceDate.optional(),
});

export const FinanceAccountsAnswer = z.object({
  administrationVersion: z.number().int().min(1),
  /** The accounts added or changed. */
  accounts: z.array(FinanceAccount).max(FINANCE_LIST_MAX),
  /** Unedited pending answer drafts superseded because they no longer fit the chart (from FINANCE_FORMS_MINOR). */
  freedAnswerDrafts: z.number().int().min(0).optional(),
  /** Non-zero posted balances left on accounts that lost `current_account`, `vat_settlement` or `transit` (from FINANCE_FORMS_MINOR). */
  leftBehindBalances: z.array(FinanceLeftBehindBalance).max(20).optional(),
});
export type FinanceAccountsAnswer = z.infer<typeof FinanceAccountsAnswer>;

export const FinanceBankAccountsQuery = z.object({ administrationId: FinanceAdministrationId.optional() });
export const FinanceBankAccountsList = z.object({
  bankAccounts: z.array(FinanceBankAccount).max(FINANCE_LIST_MAX),
});

export const FinanceBankAccountUpsertBody = z.strictObject({
  /** The bank account to change; absent adds one. */
  id: FinanceBankAccountId.optional(),
  iban: Iban,
  name: z.string().trim().min(1).max(80),
  currency: KnownCurrencyCode.default('EUR'),
  /** The ledger account its lines are booked on: an asset account with the `bank` role, or with no role. */
  accountCode: AccountCode,
  /**
   * The bank account as the device showed it, when it changes one: a change another device made meanwhile is refused
   * as `stale` (with the bank account as it is now) rather than overwritten. Older apps leave it out.
   */
  expected: z
    .object({ iban: Iban, name: z.string().trim().max(80), currency: CurrencyCode, accountCode: AccountCode })
    .optional(),
});
export type FinanceBankAccountUpsertBody = z.infer<typeof FinanceBankAccountUpsertBody>;
export const FinanceBankAccountAnswer = z.object({ bankAccount: FinanceBankAccount });

export const FinancePeriodsQuery = z.object({
  /** The calendar year the fiscal year starts in; the current one when absent. */
  year: z.coerce.number().int().min(1900).max(2200).optional(),
});
export const FinancePeriodsList = z.object({
  administrationId: FinanceAdministrationId,
  year: z.number().int(),
  /** The fiscal year's months, in order. */
  periods: z.array(FinancePeriod).max(12),
});
export type FinancePeriodsList = z.infer<typeof FinancePeriodsList>;

export const FinancePeriodReopenBody = z.strictObject({ reason: z.string().trim().min(1).max(300) });
/**
 * Closing a month (body optional; from session minor 65): `evenIfLinkBehind` closes it although a bank link hasn't
 * brought in its last days yet, after the owner saw that (`bank_link_behind_month`). The body was ignored before, so
 * other keys are left out rather than refused, and an app sends none unless it carries the confirmation.
 */
export const FinancePeriodCloseBody = z.object({ evenIfLinkBehind: z.boolean().optional() });
export type FinancePeriodCloseBody = z.infer<typeof FinancePeriodCloseBody>;
export const FinancePeriodAnswer = z.object({
  period: FinancePeriod,
  /** Proposals dated in the month that went back to draft (reopening only). */
  proposalsToDraft: Count,
});
export type FinancePeriodAnswer = z.infer<typeof FinancePeriodAnswer>;

/* Documents and dossiers ------------------------------------------------------------------------------------------ */

/** Where a document came from (a copy by mail and one uploaded are one document with two sources). */
export const FinanceDocumentSource = z.object({
  source: z.enum(['upload', 'mail', 'import']),
  /** The file's name as it came. */
  name: z.string().max(255).nullable(),
  seenAt: z.string(),
});
export type FinanceDocumentSource = z.infer<typeof FinanceDocumentSource>;

export const FinanceDocumentDetail = z.object({
  document: FinanceDocument,
  sources: z.array(FinanceDocumentSource).max(50),
  dossierIds: z.array(FinanceDossierId).max(50),
});
export type FinanceDocumentDetail = z.infer<typeof FinanceDocumentDetail>;

export const FinanceDocumentContentQuery = z.object({
  fromPage: z.coerce.number().int().min(1).default(1),
  pages: z.coerce.number().int().min(1).max(50).default(50),
});

/** The text Whombat read from a document, page by page, as the dossier's evidence points into it. */
export const FinanceDocumentContent = z.object({
  documentId: FinanceDocumentId,
  /** `pending` until it was read; `none` for a file without text (a photo); `unreadable` when reading failed. */
  status: z.enum(['pending', 'read', 'none', 'unreadable']),
  pageCount: z.number().int().min(0).nullable(),
  pages: z.array(z.object({ page: z.number().int().min(1), text: z.string() })).max(50),
  /** Some text was cut to keep the answer small. */
  truncated: z.boolean(),
});
export type FinanceDocumentContent = z.infer<typeof FinanceDocumentContent>;

/* The archive in Files ------------------------------------------------------------------------------------------- */

/**
 * The folders of a business's year in Files → Finance, by what a document is: purchase invoices and their credit notes,
 * sales invoices and theirs, receipts, other documents (kept ones and those the owner said aren't an invoice) and the
 * files imports read.
 */
export const FinanceArchiveFolder = z.enum(['purchases', 'sales', 'receipts', 'other', 'imports']);
export type FinanceArchiveFolder = z.infer<typeof FinanceArchiveFolder>;

/** How many documents a place holds, their size and when the newest arrived. */
const ArchiveCounts = { count: Count, bytes: Count, lastAddedAt: z.string() };

export const FinanceArchiveFolderCount = z.object({ folder: FinanceArchiveFolder, ...ArchiveCounts });
export type FinanceArchiveFolderCount = z.infer<typeof FinanceArchiveFolderCount>;

export const FinanceArchiveYear = z.object({
  year: z.number().int().min(1000).max(9999),
  ...ArchiveCounts,
  folders: z.array(FinanceArchiveFolderCount).max(FinanceArchiveFolder.options.length),
});
export type FinanceArchiveYear = z.infer<typeof FinanceArchiveYear>;

export const FinanceArchiveBusiness = z.object({
  /** Null: the documents that wait for their business (staging). */
  administrationId: FinanceAdministrationId.nullable(),
  /** The business's short name; null for staging. */
  name: z.string().max(60).nullable(),
  count: Count,
  bytes: Count,
  /** Null for a business without documents yet. */
  lastAddedAt: z.string().nullable(),
  /** Newest year first. */
  years: z.array(FinanceArchiveYear).max(200),
});
export type FinanceArchiveBusiness = z.infer<typeof FinanceArchiveBusiness>;

/**
 * Files → Finance: every business (one without documents too, so a first one can be added there) and staging when it
 * holds any, last; each by year and folder. Documents counted, not listed.
 */
export const FinanceArchiveTree = z.object({
  businesses: z.array(FinanceArchiveBusiness).max(FINANCE_ADMINISTRATIONS_MAX + 1),
});
export type FinanceArchiveTree = z.infer<typeof FinanceArchiveTree>;

export const FinanceArchiveQuery = z.object({
  /** The business; leave it out with `staging` for the documents waiting for theirs. */
  administrationId: FinanceAdministrationId.optional(),
  staging: QueryBool.optional(),
  year: z.coerce.number().int().min(1000).max(9999),
  folder: FinanceArchiveFolder,
  ...Page,
});

/** One document in a folder of Files → Finance: the original, and what Finance made of it. */
export const FinanceArchiveEntry = z.object({
  document: FinanceDocument,
  /** The day it is filed by: the invoice's date when Finance read one, else the day it arrived (`YYYY-MM-DD`). */
  day: FinanceDate,
  /** The dossier it is in (an invoice, a receipt, a kept document); null for an import's file. */
  dossierId: FinanceDossierId.nullable(),
  /** The import that read it; null for a dossier's document. */
  importId: FinanceImportId.nullable(),
  /** Who the invoice is from or to, and its number, when Finance knows them. */
  counterpartyName: z.string().max(200).nullable(),
  invoiceNumber: z.string().max(80).nullable(),
  /** Set aside as dated before the business's books start; kept in Files with this mark (from minor 94). */
  beforeStart: z.boolean().optional(),
});
export type FinanceArchiveEntry = z.infer<typeof FinanceArchiveEntry>;

export const FinanceArchiveList = z.object({
  /** Newest day first. */
  documents: z.array(FinanceArchiveEntry).max(FINANCE_LIST_MAX),
  nextCursor: NextCursor,
});
export type FinanceArchiveList = z.infer<typeof FinanceArchiveList>;

/** The longest search the Documents list and the “same as” picker send; the screens cut what was typed to it. */
export const FINANCE_SEARCH_MAX = 100;

export const FinanceDossiersQuery = z.object({
  administrationId: FinanceAdministrationId.optional(),
  /** Only the dossiers waiting for an administration. */
  staging: QueryBool.optional(),
  status: DossierStatus.optional(),
  kind: DossierKind.optional(),
  /**
   * Only the dossiers that still ask something of the owner (not booked, not “not an invoice”, not a duplicate), taken
   * before the page is cut, so an old one still to do is on a page however many newer ones were booked.
   */
  todo: QueryBool.optional(),
  /** Only what is put aside (private, or by Finance itself), which every other list leaves out, “Not an invoice” too. */
  aside: QueryBool.optional(),
  /**
   * What the owner typed: only dossiers whose supplier or customer or invoice number holds it, or whose total is that
   * amount (`1391,50`, `1.391,50`, `1391.50`), taken before the page is cut.
   */
  q: z.string().trim().max(FINANCE_SEARCH_MAX).optional(),
  ...Page,
});
/** How many dossiers each Documents filter holds, over every page. */
export const FinanceDossierCounts = z.object({
  all: Count,
  todo: Count,
  booked: Count,
  not: Count,
  /** What is put aside (see `aside` on the query); absent on an older box, which keeps no such list. */
  aside: Count.optional(),
});
export type FinanceDossierCounts = z.infer<typeof FinanceDossierCounts>;
export const FinanceDossiersList = z.object({
  dossiers: z.array(FinanceDossierSummary).max(FINANCE_LIST_MAX),
  nextCursor: NextCursor,
  /** On the first page: the counts of the business (or staging) asked for, whatever the status, `todo` or `q`. */
  counts: FinanceDossierCounts.optional(),
});
export const FinanceDossierAnswer = z.object({
  dossier: FinanceDossier,
  /**
   * The bank line that pays it, when Whombat sees exactly one: matched by a draft or a booking, or waiting for the
   * invoice to be booked first. With that line's draft or booked proposal when there is one. Absent from older servers.
   */
  payment: z
    .object({ bankLine: FinanceBankLine, proposal: FinanceProposal.nullable() })
    .nullable()
    .optional(),
  /** The ECB rate an invoice in another currency than the books' euros is booked at, when one is known (ECB minor). */
  ecbRate: FinanceEcbRate.nullable().optional(),
  /**
   * The rate a credit note linked to its invoice takes from it, so Propose needs none typed; `ecbRate` names it too when
   * it is an ECB rate (ECB minor).
   */
  invoiceRate: FinanceInvoiceRate.nullable().optional(),
  /**
   * Why the rate the document takes by itself can't book it (it would come to nothing, or be too large to hold), so the
   * owner gives one; `ecbRate` and `invoiceRate` are then null (ECB minor).
   */
  rateRefused: z.enum(['fx_too_small', 'fx_too_large']).nullable().optional(),
  /**
   * One-tap rate suggestion on a foreign receipt (linked euro bank line first, else stored ECB rate); the tap stores it
   * as the owner's own rate (`fx_from: 'person'`). Absent below `FINANCE_RATES_BEFORE_START_MINOR`.
   */
  suggestedRate: FinanceSuggestedRate.nullable().optional(),
  /**
   * After the owner's answer to “Which business?” (a business, or private) for something bought: the box's offer for
   * the other invoices from the same supplier that still wait for it, for *Do the same?* (`finance.dossiersSameSupplier`
   * sends it back). Absent for a sale, when none wait, on other changes and reads, and below
   * `FINANCE_SAME_SUPPLIER_MINOR`.
   */
  sameSupplier: FinanceSameSupplier.optional(),
  /**
   * On a read of an invoice that waits for “Which business?”: its one waiting payment, from a business's bank account,
   * as To do pairs them. Evidence only, never an answer. Absent otherwise and below `FINANCE_BUSINESS_GROUPS_MINOR`.
   */
  paidFrom: FinancePaidFrom.optional(),
  /**
   * AI-reading consent state from the document's source businesses while it still waits for a business: consented
   * across every business the source serves, off for named businesses, or differing in model or place (omitted once
   * routed, when no source names businesses, and below `FINANCE_AI_SHARED_MAIL_MINOR`).
   */
  aiConsent: FinanceDossierAiConsent.optional(),
  /**
   * On a read of a purchase without a supplier name: Finance's suggestion of who it is from, from the business's payment
   * of it or the mail it came in (*Use {name}* saves it as the owner's). Absent otherwise and below
   * `FINANCE_SUPPLIER_HINT_MINOR`.
   */
  supplierHint: FinanceSupplierHint.optional(),
});
export type FinanceDossierAnswer = z.infer<typeof FinanceDossierAnswer>;

export const FinanceDossierFieldsBody = z.strictObject({
  expectedVersion: ExpectedVersion,
  fields: InvoiceFields,
  kind: DossierKind.optional(),
  /** Confirm remaining AI-read fields on this dossier (owner only; omitted below FINANCE_AI_READING_MINOR). */
  confirmAi: z.boolean().optional(),
});
export type FinanceDossierFieldsBody = z.infer<typeof FinanceDossierFieldsBody>;

export const FinanceDossierRouteBody = z.strictObject({
  expectedVersion: ExpectedVersion,
  administrationId: FinanceAdministrationId,
});

/** What the owner decides on a dossier besides its fields and its administration. */
export const FinanceDossierActBody = z.discriminatedUnion('action', [
  /**
   * The fields are checked: it may become a booking proposal. An invoice in another currency than the books' is drafted
   * only at a rate: `fxRate` (books' currency per unit of the invoice's) drafts it at once, as the owner's own (the
   * assistant's when the yes was to its card). `confirmAi`: said on the document's page, where what AI read is shown;
   * without it a yes never takes AI's suggestions (from FINANCE_AI_READING_MINOR; `ai_unconfirmed` while they wait).
   */
  z.strictObject({
    action: z.literal('ready'),
    expectedVersion: ExpectedVersion,
    fxRate: FxRate.optional(),
    confirmAi: z.literal(true).optional(),
  }),
  z.strictObject({ action: z.literal('not_invoice'), expectedVersion: ExpectedVersion }),
  /** For none of the businesses: put aside, its supplier's next such invoices left alone (`FINANCE_PRIVATE_MINOR`). */
  z.strictObject({ action: z.literal('private'), expectedVersion: ExpectedVersion }),
  z.strictObject({ action: z.literal('duplicate'), expectedVersion: ExpectedVersion, of: FinanceDossierId }),
  z.strictObject({ action: z.literal('not_duplicate'), expectedVersion: ExpectedVersion }),
  /** A credit note and the invoice it corrects, or null to undo the link. */
  z.strictObject({
    action: z.literal('link'),
    expectedVersion: ExpectedVersion,
    relatedDossierId: FinanceDossierId.nullable(),
  }),
  z.strictObject({ action: z.literal('reopen'), expectedVersion: ExpectedVersion }),
]);
export type FinanceDossierActBody = z.infer<typeof FinanceDossierActBody>;

export const FinanceQuestionsQuery = z.object({
  administrationId: FinanceAdministrationId.optional(),
  staging: QueryBool.optional(),
  status: z.enum(['open', 'answered', 'withdrawn']).default('open'),
  /** Only the questions for this reason (what one Inbox item opens). */
  reason: QuestionReason.optional(),
  ...Page,
});
export const FinanceQuestionsList = z.object({
  questions: z.array(FinanceQuestion).max(FINANCE_LIST_MAX),
  nextCursor: NextCursor,
  /** The bank lines these questions name (`bankLineId`), so a list shows each payment without asking again. */
  bankLines: z.array(FinanceBankLine).max(FINANCE_LIST_MAX).optional(),
  /** The dossiers these questions are about (`dossierId`), so a list names each document without asking again. */
  dossiers: z.array(FinanceDossierSummary).max(FINANCE_LIST_MAX).optional(),
  /** On the first page: how many questions match, per business (null: waiting for one), over every page. */
  counts: z
    .array(z.object({ administrationId: FinanceAdministrationId.nullable(), count: Count }))
    .max(FINANCE_LIST_MAX)
    .optional(),
});

/* Booking --------------------------------------------------------------------------------------------------------- */

export const FinanceProposalsQuery = z.object({
  administrationId: FinanceAdministrationId.optional(),
  status: ProposalStatus.optional(),
  dossierId: FinanceDossierId.optional(),
  bankLineId: FinanceBankLineId.optional(),
  ...Page,
});
export const FinanceProposalsList = z.object({
  proposals: z.array(FinanceProposal).max(FINANCE_LIST_MAX),
  nextCursor: NextCursor,
  /** On the first page: how many proposals match, over every page. */
  total: Count.optional(),
});
export const FinanceProposalAnswer = z.object({ proposal: FinanceProposal });
export type FinanceProposalAnswer = z.infer<typeof FinanceProposalAnswer>;

const ProposalLines = z.array(ProposalLine).min(1).max(500);

export const FinanceProposalCreateBody = z.strictObject({
  administrationId: FinanceAdministrationId,
  kind: ProposalKind,
  entryDate: FinanceDate,
  description: z.string().max(200),
  counterpartyId: FinanceCounterpartyId.nullable().default(null),
  invoiceNumber: z.string().max(80).nullable().default(null),
  lines: ProposalLines,
  dossierId: FinanceDossierId.nullable().default(null),
  bankLineId: FinanceBankLineId.nullable().default(null),
});
export type FinanceProposalCreateBody = z.infer<typeof FinanceProposalCreateBody>;

export const FinanceProposalUpdateBody = z.strictObject({
  expectedVersion: ExpectedVersion,
  entryDate: FinanceDate.optional(),
  description: z.string().max(200).optional(),
  counterpartyId: FinanceCounterpartyId.nullable().optional(),
  invoiceNumber: z.string().max(80).nullable().optional(),
  lines: ProposalLines.optional(),
  /** Its lines in another currency converted again at this rate, books' currency per unit (ECB rates minor). */
  fxRate: FxRate.optional(),
  /**
   * The owner keeps the lines' VAT as it is for the draft's day now (sent from FINANCE_VAT_SCHEME_MINOR): a draft at the
   * full amount, its VAT set for a KOR or exempt day, is no longer held on a standard day.
   */
  keepVat: z.literal(true).optional(),
});
export type FinanceProposalUpdateBody = z.infer<typeof FinanceProposalUpdateBody>;

export const FinanceProposalApproveBody = z.strictObject({
  expectedVersion: ExpectedVersion,
  idempotencyKey: IdempotencyKey,
  /**
   * Sent by *Book all* from session minor 36: one id per press, kept in the approval's signed event. With it, approval
   * checks the draft's live `look` reasons under the write lock and refuses with `needs_look` when any holds.
   */
  bookAll: z.strictObject({ pressId: BookAllPressId }).optional(),
});
export type FinanceProposalApproveBody = z.infer<typeof FinanceProposalApproveBody>;

/** The approved proposal and the journal entry it became. */
export const FinanceProposalPosted = z.object({ proposal: FinanceProposal, entry: FinanceEntry });
export type FinanceProposalPosted = z.infer<typeof FinanceProposalPosted>;

export const FinanceProposalRejectBody = z.strictObject({
  expectedVersion: ExpectedVersion,
  /** Kept on the proposal (`rejectReason`), never in an event. */
  reason: z.string().trim().max(300).optional(),
});

export const FinanceEntriesQuery = z.object({
  administrationId: FinanceAdministrationId,
  from: FinanceDate.optional(),
  to: FinanceDate.optional(),
  /** Only entries with a line on this account. */
  accountCode: AccountCode.optional(),
  ...Page,
});
export const FinanceEntriesList = z.object({
  /** Newest number first. */
  entries: z.array(FinanceEntry).max(FINANCE_LIST_MAX),
  nextCursor: NextCursor,
  /** On the first page: how many entries match, over every page. */
  total: Count.optional(),
});
/**
 * Where an entry came from and who decided it, for the click-through from the journal: the proposal it posted (as
 * approved), its dossier, the documents and bank lines its lines rest on, and the approval (when, by whom, through
 * which card). An entry an import brought names the import instead.
 */
export const FinanceEntryTrail = z.object({
  proposal: FinanceProposal.nullable(),
  dossierId: FinanceDossierId.nullable(),
  documentIds: z.array(FinanceDocumentId).max(500),
  bankLineIds: z.array(FinanceBankLineId).max(500),
  approval: z
    .object({
      at: z.string(),
      /** The principal who approved: the owner, or the assistant through the owner's card. */
      by: z.string().nullable(),
      decisionRef: z.string().nullable(),
      /** The proposal's version that was approved and posted. */
      version: z.number().int().min(1),
    })
    .nullable(),
  importId: FinanceImportId.nullable(),
});
export type FinanceEntryTrail = z.infer<typeof FinanceEntryTrail>;

export const FinanceEntryAnswer = z.object({ entry: FinanceEntry, trail: FinanceEntryTrail.optional() });
export type FinanceEntryAnswer = z.infer<typeof FinanceEntryAnswer>;

export const FinanceEntryReverseBody = z.strictObject({
  /** The day the reversal is booked on (in an open month). */
  entryDate: FinanceDate,
  reason: z.string().trim().min(1).max(300),
  idempotencyKey: IdempotencyKey,
});
export type FinanceEntryReverseBody = z.infer<typeof FinanceEntryReverseBody>;

/** The entry as it is now (`reversedByEntryId` set) and the reversal that undoes it. */
export const FinanceEntryReversed = z.object({ entry: FinanceEntry, reversal: FinanceEntry });
export type FinanceEntryReversed = z.infer<typeof FinanceEntryReversed>;

/**
 * The owner's answer to a line the VAT return waits on: the line's VAT code is this one. A posted entry never changes,
 * so this posts a reversal of the entry and a copy of it with the line's new code, both on the entry's own day (its
 * month must be open: `closed_period` otherwise). The same `idempotencyKey` again answers the first correction.
 */
export const FinanceEntrySetVatBody = z.strictObject({
  lineId: FinanceLineId,
  vatCode: VatCode.exclude(['review']),
  idempotencyKey: IdempotencyKey,
});
export type FinanceEntrySetVatBody = z.infer<typeof FinanceEntrySetVatBody>;
/** The entry as it is now (reversed), its reversal and the corrected copy. */
export const FinanceEntryVatSet = z.object({
  entry: FinanceEntry,
  reversal: FinanceEntry,
  correction: FinanceEntry,
});
export type FinanceEntryVatSet = z.infer<typeof FinanceEntryVatSet>;

/* Bank ------------------------------------------------------------------------------------------------------------ */

export const FinanceStatementsQuery = z.object({
  administrationId: FinanceAdministrationId.optional(),
  bankAccountId: FinanceBankAccountId.optional(),
  /**
   * Only each bank account's latest statement (the one that ends last, chosen among all its statements before any
   * paging), accounts in the order the bank accounts list has them; one page, no cursor.
   */
  latest: QueryBool.optional(),
  ...Page,
});
export const FinanceStatementsList = z.object({
  statements: z.array(FinanceBankStatement).max(FINANCE_LIST_MAX),
  nextCursor: NextCursor,
});

export const FinanceBankLinesQuery = z.object({
  administrationId: FinanceAdministrationId.optional(),
  bankAccountId: FinanceBankAccountId.optional(),
  statementId: FinanceStatementId.optional(),
  status: BankLineStatus.optional(),
  /** Only lines not booked yet (waiting, or set aside): the page is taken from those, with their counts and drafts. */
  open: QueryBool.optional(),
  ...Page,
});
export const FinanceBankLinesList = z.object({
  lines: z.array(FinanceBankLine).max(FINANCE_LIST_MAX),
  nextCursor: NextCursor,
  /** With `open`: per bank account, the lines that wait to be booked (not booked, not set aside), over every page. */
  waiting: z
    .array(z.object({ bankAccountId: FinanceBankAccountId, count: Count }))
    .max(FINANCE_LIST_MAX)
    .optional(),
  /** With `open`: the draft booking proposals of the page's lines. */
  proposals: z.array(FinanceProposal).max(FINANCE_LIST_MAX).optional(),
  /** What Whombat knows of the page's waiting lines: a party's last answer, a rule's, a likely invoice (minor 107). */
  hints: z.array(FinancePaymentHint).max(FINANCE_LIST_MAX).optional(),
});

export const FinanceBankActBody = z.discriminatedUnion('action', [
  /** Not something to book (a transfer between the owner's own accounts that is booked elsewhere). */
  z.strictObject({ action: z.literal('ignore') }),
  z.strictObject({ action: z.literal('restore') }),
  /**
   * Make a draft booking proposal from the line. A line in another currency than the books' is booked only at a rate:
   * `fxRate` (books' currency per unit of the line's), as the owner gives it.
   * `expectedDraft` checks the line's current draft under the lock: `null` refuses when a draft appeared, `{ id,
   * version }` refuses when another draft or version is there, and absent skips the check.
   */
  z.strictObject({
    action: z.literal('propose'),
    fxRate: FxRate.optional(),
    expectedDraft: z.strictObject({ id: FinanceProposalId, version: ExpectedVersion }).nullable().optional(),
  }),
]);
export type FinanceBankActBody = z.infer<typeof FinanceBankActBody>;
export const FinanceBankActAnswer = z.object({
  line: FinanceBankLine,
  proposal: FinanceProposal.nullable(),
  /** After a quick answer: the party's other lines that may take it too (from FINANCE_SAME_WAY_MINOR). */
  sameWay: FinanceSameWay.optional(),
});

export { FinanceBankAnswerBody } from './finance-answers.js';

/* Imports --------------------------------------------------------------------------------------------------------- */

export const FinanceImportsQuery = z.object({
  administrationId: FinanceAdministrationId.optional(),
  kind: ImportKind.optional(),
  ...Page,
});
export const FinanceImportsList = z.object({
  imports: z.array(FinanceImport).max(FINANCE_LIST_MAX),
  nextCursor: NextCursor,
});
export const FinanceImportAnswer = z.object({ import: FinanceImport });
export type FinanceImportAnswer = z.infer<typeof FinanceImportAnswer>;

export const FinanceImportPreviewBody = z.strictObject({
  administrationId: FinanceAdministrationId,
  kind: ImportKind,
  documentId: FinanceDocumentId,
  target: z.enum(['books', 'reference']).default('books'),
  /** The VAT period the accountant's return covers (`reference_vat_csv`, whose file doesn't say). */
  period: PeriodKey.optional(),
});
export type FinanceImportPreviewBody = z.infer<typeof FinanceImportPreviewBody>;

export const FinancePayrollRunsQuery = z.object({
  administrationId: FinanceAdministrationId.optional(),
  ...Page,
});
export const FinancePayrollRunsList = z.object({
  runs: z.array(FinancePayrollRun).max(FINANCE_LIST_MAX),
  nextCursor: NextCursor,
});

/* Reports --------------------------------------------------------------------------------------------------------- */

export const FinanceTrialBalanceQuery = z.object({
  administrationId: FinanceAdministrationId,
  from: FinanceDate,
  to: FinanceDate,
});

export const FinanceLedgerQuery = z.object({
  administrationId: FinanceAdministrationId,
  accountCode: AccountCode,
  from: FinanceDate,
  to: FinanceDate,
  ...Page,
});
export const FinanceLedger = z.object({
  account: FinanceAccount,
  /** The balance before `from`. */
  opening: MinorAmount,
  rows: z.array(LedgerRow).max(FINANCE_LIST_MAX),
  nextCursor: NextCursor,
});
export type FinanceLedger = z.infer<typeof FinanceLedger>;

export const FinanceOpenItemsQuery = z.object({
  administrationId: FinanceAdministrationId,
  side: z.enum(['receivable', 'payable']).optional(),
  /** Open on this day; today when absent. */
  at: FinanceDate.optional(),
  ...Page,
});
export const FinanceOpenItemsList = z.object({
  items: z.array(OpenItem).max(FINANCE_LIST_MAX),
  nextCursor: NextCursor,
});

export const FinanceVatQuery = z.object({
  administrationId: FinanceAdministrationId,
  period: PeriodKey,
  /** Where the lines to review go on (`toReviewNext`); the return's figures are the same on every page. */
  cursor: Cursor.optional(),
});

export const FinanceComparisonQuery = z.object({
  administrationId: FinanceAdministrationId,
  period: PeriodKey,
  scope: z.enum(['account', 'vat_rubric']).optional(),
});

/** The amounts the explanation is about: a difference whose amounts changed since is `conflict` (it opened again). */
export const FinanceDifferenceExplainBody = z.strictObject({
  ours: MinorAmount,
  theirs: MinorAmount,
  explanation: z.string().trim().min(1).max(500),
});
export const FinanceDifferenceAnswer = z.object({ difference: FinanceDifference });

export const FinanceReferenceVatRow = z.object({
  rubric: VatRubric,
  base: MinorAmount.nullable(),
  vat: MinorAmount.nullable(),
});
export const FinanceReferenceVatBody = z.strictObject({
  administrationId: FinanceAdministrationId,
  period: PeriodKey,
  rubrics: z.array(FinanceReferenceVatRow).max(VatRubric.options.length),
});
export type FinanceReferenceVatBody = z.infer<typeof FinanceReferenceVatBody>;
export const FinanceReferenceVat = z.object({
  administrationId: FinanceAdministrationId,
  period: PeriodKey,
  rubrics: z.array(FinanceReferenceVatRow).max(VatRubric.options.length),
});

export const FinanceCsvReport = z.enum([
  'profit_loss',
  'journal',
  'ledger',
  'trial_balance',
  'open_items',
  'vat',
  'comparison',
  'accountant',
  'icp',
  'eu_kor',
]);
export const FinanceCsvQuery = z.object({
  administrationId: FinanceAdministrationId,
  report: FinanceCsvReport,
  from: FinanceDate.optional(),
  to: FinanceDate.optional(),
  period: PeriodKey.optional(),
  accountCode: AccountCode.optional(),
});

/* Endpoints ------------------------------------------------------------------------------------------------------- */

const P = '/burrows/:burrow/finance';
const DOC = B.extend({ documentId: FinanceDocumentId });
const DOS = B.extend({ dossierId: FinanceDossierId });
const PRO = B.extend({ proposalId: FinanceProposalId });
const ENT = B.extend({ entryId: FinanceEntryId });
const IMP = B.extend({ importId: FinanceImportId });
const PER = BA.extend({ period: MonthKey });

export const financeEndpoints = {
  // Module and settings.
  status: endpoint({
    id: 'finance.status',
    method: 'GET',
    path: P,
    summary:
      'Finance on this Whombat: whether it is on, whether the disk is encrypted, each administration with what waits there, and staging. The owner only.',
    params: B,
    response: FinanceStatus,
  }),
  setEnabled: endpoint({
    id: 'finance.setEnabled',
    method: 'PUT',
    path: `${P}/enabled`,
    summary:
      'Turn Finance on or off. Off keeps everything; nothing is read, stored or booked while it is off.',
    params: B,
    body: FinanceSetEnabledBody,
    response: FinanceStatus,
  }),
  administrationsList: endpoint({
    id: 'finance.administrationsList',
    method: 'GET',
    path: `${P}/administrations`,
    summary: 'Every administration (the books of one legal entity), by short name.',
    params: B,
    response: FinanceAdministrationsList,
  }),
  administrationsGet: endpoint({
    id: 'finance.administrationsGet',
    method: 'GET',
    path: `${P}/administrations/:administrationId`,
    summary: 'One administration and the history of its settings that affect bookings, newest first.',
    params: BA,
    response: FinanceAdministrationDetail,
  }),
  administrationsCreate: endpoint({
    id: 'finance.administrationsCreate',
    method: 'POST',
    path: `${P}/administrations`,
    summary: 'Add an administration with its entity’s facts, starting from a chart template (or none).',
    params: B,
    body: FinanceAdministrationCreateBody,
    response: FinanceAdministrationAnswer,
    status: 201,
  }),
  administrationsUpdate: endpoint({
    id: 'finance.administrationsUpdate',
    method: 'PATCH',
    path: `${P}/administrations/:administrationId`,
    summary:
      'Change an administration’s facts. A change to its VAT settings is kept with the day it counts from. Stale `expectedVersion`: `conflict` with the current one.',
    params: BA,
    body: FinanceAdministrationUpdateBody,
    response: FinanceAdministrationAnswer,
  }),
  addressFind: endpoint({
    id: 'finance.addressFind',
    method: 'GET',
    path: `${P}/address`,
    summary:
      'A Dutch address from its postcode and house number, as the Dutch address register (BAG, through PDOK) has it: the street with the number, the postcode and the town, or null when there is none. Only the postcode and number leave the box; answers are kept for a day.',
    params: B,
    query: FinanceAddressFindQuery,
    response: FinanceAddressFindResult,
  }),
  accountsList: endpoint({
    id: 'finance.accountsList',
    method: 'GET',
    path: `${P}/administrations/:administrationId/accounts`,
    summary: 'An administration’s chart of accounts in code order, with its version for a change.',
    params: BA,
    query: FinanceAccountsQuery,
    response: FinanceAccountsList,
  }),
  accountsUpsert: endpoint({
    id: 'finance.accountsUpsert',
    method: 'PUT',
    path: `${P}/administrations/:administrationId/accounts`,
    summary:
      'Add or change accounts by their code, kept with the day the change counts from. An account is closed with `activeUntil`, never removed.',
    params: BA,
    body: FinanceAccountsUpsertBody,
    response: FinanceAccountsAnswer,
  }),
  accountsApplyTemplate: endpoint({
    id: 'finance.accountsApplyTemplate',
    method: 'POST',
    path: `${P}/administrations/:administrationId/accounts/template`,
    summary:
      'Add a template’s accounts the chart doesn’t have yet; accounts already there and roles already given stay as they are.',
    params: BA,
    body: FinanceApplyTemplateBody,
    response: FinanceAccountsAnswer,
  }),
  bankAccountsList: endpoint({
    id: 'finance.bankAccountsList',
    method: 'GET',
    path: `${P}/bank-accounts`,
    summary: 'The bank accounts of every administration, or of one.',
    params: B,
    query: FinanceBankAccountsQuery,
    response: FinanceBankAccountsList,
  }),
  bankAccountsUpsert: endpoint({
    id: 'finance.bankAccountsUpsert',
    method: 'PUT',
    path: `${P}/administrations/:administrationId/bank-accounts`,
    summary:
      'Add or change a bank account of an administration. An IBAN belongs to one administration (`conflict`, `iban_taken`).',
    params: BA,
    body: FinanceBankAccountUpsertBody,
    response: FinanceBankAccountAnswer,
  }),
  periodsList: endpoint({
    id: 'finance.periodsList',
    method: 'GET',
    path: `${P}/administrations/:administrationId/periods`,
    summary: 'The months of a fiscal year, each open, closed or reopened.',
    params: BA,
    query: FinancePeriodsQuery,
    response: FinancePeriodsList,
  }),
  periodsClose: endpoint({
    id: 'finance.periodsClose',
    method: 'POST',
    path: `${P}/administrations/:administrationId/periods/:period/close`,
    summary:
      'Close a month: nothing is booked in it any more until it is reopened. Refused (`bank_link_behind_month`) while a bank link hasn’t brought in its last days, unless `evenIfLinkBehind`.',
    params: PER,
    body: FinancePeriodCloseBody.optional(),
    response: FinancePeriodAnswer,
  }),
  periodsReopen: endpoint({
    id: 'finance.periodsReopen',
    method: 'POST',
    path: `${P}/administrations/:administrationId/periods/:period/reopen`,
    summary: 'Reopen a closed month, with the reason. Approved proposals dated in it go back to draft.',
    params: PER,
    body: FinancePeriodReopenBody,
    response: FinancePeriodAnswer,
  }),

  // Documents.
  documentsUpload: endpoint({
    id: 'finance.documentsUpload',
    method: 'POST',
    path: `${P}/document-uploads`,
    summary:
      'Reserve the upload of a document (an invoice, a receipt, a statement, an audit file) up to `FINANCE_DOCUMENT_MAX_BYTES`; the bytes follow as a session `upload` stream to `{type: finance-document}`.',
    params: B,
    body: FinanceDocumentUploadBody,
    response: FinanceDocumentUploadAnswer,
    status: 201,
  }),
  documentsGet: endpoint({
    id: 'finance.documentsGet',
    method: 'GET',
    path: `${P}/documents/:documentId`,
    summary: 'An archived document: what it is, where it came from and the dossiers it is in.',
    params: DOC,
    response: FinanceDocumentDetail,
  }),
  documentsContent: endpoint({
    id: 'finance.documentsContent',
    method: 'GET',
    path: `${P}/documents/:documentId/content`,
    summary:
      'The text Whombat read from a document, page by page. The original itself comes as a session `download` stream of `{type: finance-document}`.',
    params: DOC,
    query: FinanceDocumentContentQuery,
    response: FinanceDocumentContent,
  }),
  archiveTree: endpoint({
    id: 'finance.archiveTree',
    method: 'GET',
    path: `${P}/archive`,
    summary:
      'Files → Finance: each business with documents (and staging), by year and folder, with counts and sizes (session minor 32).',
    params: B,
    response: FinanceArchiveTree,
  }),
  archiveList: endpoint({
    id: 'finance.archiveList',
    method: 'GET',
    path: `${P}/archive/documents`,
    summary:
      'One folder of a year of a business in Files → Finance: its documents, newest day first (session minor 32).',
    params: B,
    query: FinanceArchiveQuery,
    response: FinanceArchiveList,
  }),
  dossiersList: endpoint({
    id: 'finance.dossiersList',
    method: 'GET',
    path: `${P}/dossiers`,
    summary: 'Dossiers (an invoice with its documents), newest first, of an administration or in staging.',
    params: B,
    query: FinanceDossiersQuery,
    response: FinanceDossiersList,
  }),
  dossiersGet: endpoint({
    id: 'finance.dossiersGet',
    method: 'GET',
    path: `${P}/dossiers/:dossierId`,
    summary: 'One dossier: its fields with their evidence, checks, routing, documents and open questions.',
    params: DOS,
    response: FinanceDossierAnswer,
  }),
  dossiersUpdateFields: endpoint({
    id: 'finance.dossiersUpdateFields',
    method: 'PATCH',
    path: `${P}/dossiers/:dossierId/fields`,
    summary: 'Set a dossier’s fields as the person checked them; the checks run again.',
    params: DOS,
    body: FinanceDossierFieldsBody,
    response: FinanceDossierAnswer,
  }),
  dossiersRoute: endpoint({
    id: 'finance.dossiersRoute',
    method: 'POST',
    path: `${P}/dossiers/:dossierId/route`,
    summary: 'Put a dossier in an administration (the answer to “Which administration is this for?”).',
    params: DOS,
    body: FinanceDossierRouteBody,
    response: FinanceDossierAnswer,
  }),
  dossiersAct: endpoint({
    id: 'finance.dossiersAct',
    method: 'POST',
    path: `${P}/dossiers/:dossierId/act`,
    summary: 'Ready, not an invoice, a duplicate or not, link a credit note, or reopen.',
    params: DOS,
    body: FinanceDossierActBody,
    response: FinanceDossierAnswer,
  }),
  questionsList: endpoint({
    id: 'finance.questionsList',
    method: 'GET',
    path: `${P}/questions`,
    summary: 'The questions Finance has for the owner, of an administration or in staging.',
    params: B,
    query: FinanceQuestionsQuery,
    response: FinanceQuestionsList,
  }),

  // To do and the overview (session minor 33).
  ...financeTodoEndpoints,

  // Booking.
  proposalsList: endpoint({
    id: 'finance.proposalsList',
    method: 'GET',
    path: `${P}/proposals`,
    summary: 'Booking proposals, newest first.',
    params: B,
    query: FinanceProposalsQuery,
    response: FinanceProposalsList,
  }),
  proposalsGet: endpoint({
    id: 'finance.proposalsGet',
    method: 'GET',
    path: `${P}/proposals/:proposalId`,
    summary: 'One booking proposal, with what keeps it from being approved.',
    params: PRO,
    response: FinanceProposalAnswer,
  }),
  proposalsCreate: endpoint({
    id: 'finance.proposalsCreate',
    method: 'POST',
    path: `${P}/proposals`,
    summary: 'Make a draft booking proposal (a memorial entry, or one for a dossier or a bank line).',
    params: B,
    body: FinanceProposalCreateBody,
    response: FinanceProposalAnswer,
    status: 201,
  }),
  proposalsUpdate: endpoint({
    id: 'finance.proposalsUpdate',
    method: 'PATCH',
    path: `${P}/proposals/:proposalId`,
    summary: 'Change a draft proposal.',
    params: PRO,
    body: FinanceProposalUpdateBody,
    response: FinanceProposalAnswer,
  }),
  proposalsApprove: endpoint({
    id: 'finance.proposalsApprove',
    method: 'POST',
    path: `${P}/proposals/:proposalId/approve`,
    summary:
      'Approve a proposal and post it to the journal in one step; the same `idempotencyKey` again answers the first posting.',
    params: PRO,
    body: FinanceProposalApproveBody,
    response: FinanceProposalPosted,
  }),
  proposalsReject: endpoint({
    id: 'finance.proposalsReject',
    method: 'POST',
    path: `${P}/proposals/:proposalId/reject`,
    summary: 'Reject a draft proposal.',
    params: PRO,
    body: FinanceProposalRejectBody,
    response: FinanceProposalAnswer,
  }),
  entriesList: endpoint({
    id: 'finance.entriesList',
    method: 'GET',
    path: `${P}/entries`,
    summary: 'The journal of an administration, newest number first.',
    params: B,
    query: FinanceEntriesQuery,
    response: FinanceEntriesList,
  }),
  entriesGet: endpoint({
    id: 'finance.entriesGet',
    method: 'GET',
    path: `${P}/entries/:entryId`,
    summary: 'One journal entry with its lines.',
    params: ENT,
    response: FinanceEntryAnswer,
  }),
  entriesReverse: endpoint({
    id: 'finance.entriesReverse',
    method: 'POST',
    path: `${P}/entries/:entryId/reverse`,
    summary:
      'Undo a posted entry with a reversal linked to it (a posted entry is never changed); the same `idempotencyKey` again answers the first reversal.',
    params: ENT,
    body: FinanceEntryReverseBody,
    response: FinanceEntryReversed,
  }),
  entriesSetVat: endpoint({
    id: 'finance.entriesSetVat',
    method: 'POST',
    path: `${P}/entries/:entryId/vat`,
    summary:
      'Give a posted line the VAT code the owner chose: a reversal and a corrected copy on the entry’s own day, in an open month (session minor 33).',
    params: ENT,
    body: FinanceEntrySetVatBody,
    response: FinanceEntryVatSet,
  }),

  // Bank.
  bankStatements: endpoint({
    id: 'finance.bankStatements',
    method: 'GET',
    path: `${P}/bank/statements`,
    summary: 'Imported bank statements, newest first, with whether they balance.',
    params: B,
    query: FinanceStatementsQuery,
    response: FinanceStatementsList,
  }),
  bankLines: endpoint({
    id: 'finance.bankLines',
    method: 'GET',
    path: `${P}/bank/lines`,
    summary: 'Bank lines, newest first, by account, statement or status.',
    params: B,
    query: FinanceBankLinesQuery,
    response: FinanceBankLinesList,
  }),
  bankAct: endpoint({
    id: 'finance.bankAct',
    method: 'POST',
    path: `${P}/bank/lines/:bankLineId/act`,
    summary: 'Ignore a bank line, bring it back, or make a draft booking proposal from it.',
    params: B.extend({ bankLineId: FinanceBankLineId }),
    body: FinanceBankActBody,
    response: FinanceBankActAnswer,
  }),
  ...financePaysItemEndpoints,
  ...financeBookPairEndpoints,
  ...financeSupplierChoiceEndpoints,
  ...financeReceiptEndpoints,
  ...financePairEndpoints,
  ...financeAnswerEndpoints,
  ...financeYearEndEndpoints,
  bankAnswer: endpoint({
    id: 'finance.bankAnswer',
    method: 'POST',
    path: `${P}/bank/lines/:bankLineId/answer`,
    summary: 'Answer a bank line with a quick-answer draft (owner only, from FINANCE_FORMS_MINOR).',
    params: B.extend({ bankLineId: FinanceBankLineId }),
    body: FinanceBankAnswerBody,
    response: FinanceBankActAnswer,
  }),

  // Imports.
  importsList: endpoint({
    id: 'finance.importsList',
    method: 'GET',
    path: `${P}/imports`,
    summary:
      'Imports (opening balances, audit files, bank statements, payroll, the accountant’s VAT), newest first.',
    params: B,
    query: FinanceImportsQuery,
    response: FinanceImportsList,
  }),
  importsGet: endpoint({
    id: 'finance.importsGet',
    method: 'GET',
    path: `${P}/imports/:importId`,
    summary: 'One import: its preview, progress and outcome.',
    params: IMP,
    response: FinanceImportAnswer,
  }),
  importsPreview: endpoint({
    id: 'finance.importsPreview',
    method: 'POST',
    path: `${P}/imports`,
    summary: 'Read an uploaded document as an import and say what it would do; changes nothing in the books.',
    params: B,
    body: FinanceImportPreviewBody,
    response: FinanceImportAnswer,
    status: 201,
  }),
  importsRun: endpoint({
    id: 'finance.importsRun',
    method: 'POST',
    path: `${P}/imports/:importId/run`,
    summary: 'Run a previewed import, in chunks; follow it with `finance.importsGet` or `finance.changed`.',
    params: IMP,
    response: FinanceImportAnswer,
  }),
  payrollRuns: endpoint({
    id: 'finance.payrollRuns',
    method: 'GET',
    path: `${P}/payroll-runs`,
    summary: 'Payroll runs imported from the payroll provider’s file, newest first.',
    params: B,
    query: FinancePayrollRunsQuery,
    response: FinancePayrollRunsList,
  }),

  // Reports.
  reportsTrialBalance: endpoint({
    id: 'finance.reportsTrialBalance',
    method: 'GET',
    path: `${P}/reports/trial-balance`,
    summary: 'The trial balance of an administration over a span of days.',
    params: B,
    query: FinanceTrialBalanceQuery,
    response: TrialBalance,
  }),
  reportsLedger: endpoint({
    id: 'finance.reportsLedger',
    method: 'GET',
    path: `${P}/reports/ledger`,
    summary: 'One account’s lines over a span of days, with the running balance.',
    params: B,
    query: FinanceLedgerQuery,
    response: FinanceLedger,
  }),
  reportsOpenItems: endpoint({
    id: 'finance.reportsOpenItems',
    method: 'GET',
    path: `${P}/reports/open-items`,
    summary: 'Invoices still to be paid or received on a day, with what is open of each.',
    params: B,
    query: FinanceOpenItemsQuery,
    response: FinanceOpenItemsList,
  }),
  reportsVat: endpoint({
    id: 'finance.reportsVat',
    method: 'GET',
    path: `${P}/reports/vat`,
    summary:
      'The VAT return as Whombat’s books give it for a period, per rubric, with the lines still to review.',
    params: B,
    query: FinanceVatQuery,
    response: VatReport,
  }),
  reportsComparison: endpoint({
    id: 'finance.reportsComparison',
    method: 'GET',
    path: `${P}/reports/comparison`,
    summary:
      'Whombat’s books beside the accountant’s for a period, per account and VAT rubric, with each difference.',
    params: B,
    query: FinanceComparisonQuery,
    response: FinanceComparison,
  }),
  differencesExplain: endpoint({
    id: 'finance.differencesExplain',
    method: 'POST',
    path: `${P}/differences/:differenceId/explain`,
    summary: 'Explain a difference with the accountant’s figures; it opens again when its amounts change.',
    params: B.extend({ differenceId: FinanceDifferenceId }),
    body: FinanceDifferenceExplainBody,
    response: FinanceDifferenceAnswer,
  }),
  referenceSetVat: endpoint({
    id: 'finance.referenceSetVat',
    method: 'PUT',
    path: `${P}/reference/vat`,
    summary: 'Set the VAT return as the accountant filed it for a period, to compare with.',
    params: B,
    body: FinanceReferenceVatBody,
    response: FinanceReferenceVat,
  }),
  exportsCsv: endpoint({
    id: 'finance.exportsCsv',
    method: 'GET',
    path: `${P}/exports/csv`,
    summary:
      'A report as CSV: profit and loss, the journal, a ledger, the trial balance, open items, VAT or the comparison.',
    params: B,
    query: FinanceCsvQuery,
    response: z.string(),
    contentType: 'text/csv',
  }),
  ...financePackageEndpoints,
  ...financeVatFilingEndpoints,
  ...financeIcpEndpoints,

  // Mail intake and its test run (session minor 35).
  ...financeMailEndpoints,

  // Tax, KVK and handover deadlines (session minor FINANCE_DEADLINES_MINOR).
  ...financeDeadlineEndpoints,

  // The bank link (session minor 65).
  ...financeBankLinkEndpoints,
  // Reading receipt photos and unreadable PDFs with AI, opt-in per business (session minor 71).
  ...financeAiReadingEndpoints,
  // The same answer for a supplier's other invoices that wait for “Which business?” (session minor 74).
  ...financeSameSupplierEndpoints,
  ...financeSameWayEndpoints,
  ...financePaymentRuleEndpoints,
  ...financeWhichBusinessEndpoints,
  // Setting aside documents dated before a business's first day in one tap (session minor 94).
  ...financeBeforeStartEndpoints,
} as const;

/** Every Finance op name, for the tables that list them. */
export type FinanceOpName = `finance.${keyof typeof financeEndpoints & string}`;
