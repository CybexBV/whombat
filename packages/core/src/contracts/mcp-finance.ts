/**
 * Whombat Finance for the assistant (Whombat finance.md, the “Assistant” section of its architecture page). Spread into
 * `MCP_TOOLS` (`./mcp`); `personal: true`, and served only in the owner's own turns while Finance is on: never in a
 * turn a member asked for, a capped, outsiders', Looks ahead, triage or update-note turn, an automation's step or a
 * channel's turn (`FINANCE_TOOL_NAMES`, the server's `served.ts`).
 *
 * Three kinds of tool. Reads answer what the owner's Finance screens show. Proposals (`finance_set_fields`,
 * `finance_propose`) change only drafts and a dossier's fields, marked as the assistant's, with no card. Acts (posting,
 * rejecting, routing, a dossier's or a bank line's action, a reversal, explaining a difference and Finance's settings)
 * always put a card in front of the owner with exactly what would happen; only their yes runs it. Each runs the same
 * command the owner's own tap runs. The assistant's help with To do (two short reads, saving the owner's answers, a file
 * from the owner's Chat) is in `./mcp-finance-help`.
 */
import { z } from 'zod';
import { Cursor, IsoDate, JsonValue } from '../domain/common.js';
import {
  AccountCode,
  AccountType,
  BankLineStatus,
  CountryCode,
  CurrencyCode,
  DossierKind,
  DossierStatus,
  FINANCE_LIST_MAX,
  FinanceAccount,
  FinanceAdministration,
  FinanceAdministrationId,
  FinanceAdministrationSummary,
  FinanceBankAccount,
  FinanceBankLineId,
  FinanceComparison,
  FinanceCounterpartyId,
  FinanceDifference,
  FinanceDifferenceId,
  FinanceDocumentId,
  FinanceDossier,
  FinanceDossierId,
  FinanceEntry,
  FinanceEntryId,
  FinancePeriod,
  FinanceProposal,
  FinanceProposalId,
  FormKind,
  FxRate,
  FxSource,
  IcpReport,
  MinorAmount,
  NonNegativeAmount,
  OfficialFiler,
  PeriodKey,
  ProposalKind,
  ProposalStatus,
  QuarterKey,
  QuestionReason,
  RevenueKind,
  VatCode,
  VatFiling,
  VatPeriod,
  VatPeriodScheme,
  VatRate,
  VatReport,
  VatScheme,
  VatThresholdsReport,
} from '../domain/finance.js';
import { FinanceAccountantReport } from '../domain/finance-answers.js';
import { TrialBalance } from '../domain/finance-ledger.js';
import { commitOutcome } from './errors.js';
import {
  FinanceBankAccountUpsertBody,
  FinanceDocumentContent,
  FinanceDossierActBody,
  FinanceDossiersList,
  FinanceEntryTrail,
  FinanceLedger,
  FinanceOpenItemsList,
  MonthKey,
} from './finance.js';
import { FinanceBankLinesList } from './finance-bank-lines.js';
import { FinanceMailTrial, FinanceMailTrialId } from './finance-mail.js';
import type { McpTool } from './mcp.js';
import { FINANCE_HELP_MCP_TOOLS } from './mcp-finance-help.js';

/* Words every Finance tool shares ---------------------------------------------------------------------------------- */

/** How amounts travel and how to say them. */
const MONEY =
  'Amounts are whole cents (12100 is €121,00): say them in euros as Whombat writes them (€121,00), never as cents.';
/** Finance stays in Finance. */
const NO_MEMORY = 'Finance’s figures, names and numbers never go into memory notes.';
/** What an act answers, and what to say about it. */
const CARD =
  'Always a card first: it shows the owner exactly what would happen, and only their yes does it. Answers pending_approval: say in one line that it waits for their yes.';

/** The most text `finance_document_text` gives at once. */
export const FINANCE_TOOL_TEXT_MAX = 20_000;
/** The most rows a Finance read gives at once. */
export const FINANCE_TOOL_PAGE_MAX = 50;

const Limit = z.number().int().min(1).max(FINANCE_TOOL_PAGE_MAX).optional().describe('Rows, at most 50');
const After = Cursor.optional().describe('nextCursor of the page before');
/** A day (`2027-01-31`): named as a date, so the served schema needs no pattern for it. */
const Day = IsoDate;
const Version = z
  .number()
  .int()
  .min(1)
  .describe('The version you read; a change since is refused as stale with the current one');

/* Reads ------------------------------------------------------------------------------------------------------------ */

export const FinanceOverviewInput = z.object({
  administrationId: FinanceAdministrationId.optional().describe(
    'One business: its facts, chart of accounts, bank accounts and this fiscal year’s months',
  ),
});
export type FinanceOverviewInput = z.infer<typeof FinanceOverviewInput>;

export const FinanceOverviewOutput = z.object({
  administrations: z.array(FinanceAdministrationSummary),
  /** Documents waiting for a business. */
  staging: z.object({ dossiers: z.number().int().min(0), openQuestions: z.number().int().min(0) }),
  /** Open questions per business (null: staging) and reason. */
  openQuestions: z.array(
    z.object({
      administrationId: FinanceAdministrationId.nullable(),
      reason: QuestionReason,
      count: z.number().int().min(1),
    }),
  ),
  administration: z
    .object({
      administration: FinanceAdministration,
      accounts: z.array(FinanceAccount).max(FINANCE_LIST_MAX),
      bankAccounts: z.array(FinanceBankAccount).max(FINANCE_LIST_MAX),
      periods: z.array(FinancePeriod).max(12),
    })
    .nullable(),
});
export type FinanceOverviewOutput = z.infer<typeof FinanceOverviewOutput>;

export const FinanceMailTestInput = z.object({
  trialId: FinanceMailTrialId.optional().describe(
    'A test run that answered reading: wait for the rest of it',
  ),
  mailbox: z
    .string()
    .trim()
    .min(3)
    .max(320)
    .optional()
    .describe('The mailbox’s address; needed only when the owner has more than one'),
});
export type FinanceMailTestInput = z.infer<typeof FinanceMailTestInput>;

export const FinanceMailTestOutput = z.object({
  mailbox: z.string(),
  /** Whether Finance reads this mailbox already; when it doesn't, the test read its suggested folder for every business. */
  added: z.boolean(),
  /** The folders read, by name. */
  folders: z.array(z.string()).max(20),
  businesses: z.array(z.object({ id: FinanceAdministrationId, name: z.string() })),
  trial: FinanceMailTrial,
});
export type FinanceMailTestOutput = z.infer<typeof FinanceMailTestOutput>;

export const FinanceDossiersInput = z.object({
  administrationId: FinanceAdministrationId.optional(),
  staging: z.boolean().optional().describe('Only the documents waiting for a business'),
  status: DossierStatus.optional(),
  kind: DossierKind.optional(),
  limit: Limit,
  cursor: After,
});
export type FinanceDossiersInput = z.infer<typeof FinanceDossiersInput>;

export const FinanceDossierInput = z.object({ dossierId: FinanceDossierId });
export const FinanceDossierOutput = z.object({
  dossier: FinanceDossier,
  /** Its draft or posted booking, with what keeps a draft from being posted. */
  proposal: FinanceProposal.nullable(),
});
export type FinanceDossierOutput = z.infer<typeof FinanceDossierOutput>;

export const FinanceDocumentTextInput = z.object({
  documentId: FinanceDocumentId,
  fromPage: z.number().int().min(1).optional(),
  pages: z.number().int().min(1).max(10).optional().describe('Pages, at most 10 (3 when left out)'),
});
export type FinanceDocumentTextInput = z.infer<typeof FinanceDocumentTextInput>;

export const FinanceProposalsInput = z.object({
  proposalId: FinanceProposalId.optional().describe('One booking'),
  administrationId: FinanceAdministrationId.optional(),
  status: ProposalStatus.optional(),
  dossierId: FinanceDossierId.optional(),
  bankLineId: FinanceBankLineId.optional(),
  limit: Limit,
  cursor: After,
});
export type FinanceProposalsInput = z.infer<typeof FinanceProposalsInput>;
export const FinanceProposalsOutput = z.object({
  proposals: z.array(FinanceProposal).max(FINANCE_TOOL_PAGE_MAX),
  nextCursor: Cursor.nullable(),
});
export type FinanceProposalsOutput = z.infer<typeof FinanceProposalsOutput>;

export const FinanceEntriesInput = z.object({
  administrationId: FinanceAdministrationId.optional().describe('Needed unless entryId is given'),
  entryId: FinanceEntryId.optional().describe('One entry, with its trail'),
  from: Day.optional(),
  to: Day.optional(),
  accountCode: AccountCode.optional(),
  limit: Limit,
  cursor: After,
});
export type FinanceEntriesInput = z.infer<typeof FinanceEntriesInput>;
export const FinanceEntriesOutput = z.object({
  entries: z.array(FinanceEntry).max(FINANCE_TOOL_PAGE_MAX),
  nextCursor: Cursor.nullable(),
  /** With `entryId`: where the entry came from and who approved it. */
  trail: FinanceEntryTrail.nullable(),
});
export type FinanceEntriesOutput = z.infer<typeof FinanceEntriesOutput>;

export const FinanceBankLinesInput = z.object({
  administrationId: FinanceAdministrationId.optional(),
  status: BankLineStatus.optional(),
  limit: Limit,
  cursor: After,
});
export type FinanceBankLinesInput = z.infer<typeof FinanceBankLinesInput>;

export const FINANCE_REPORTS = [
  'trial_balance',
  'ledger',
  'open_items',
  'vat',
  'comparison',
  'accountant',
  'icp',
  'thresholds',
] as const;
export const FinanceReportInput = z.object({
  report: z.enum(FINANCE_REPORTS),
  administrationId: FinanceAdministrationId,
  from: Day.optional().describe('trial_balance, ledger, accountant; this fiscal year when left out'),
  to: Day.optional().describe('trial_balance, ledger, accountant; today when left out'),
  accountCode: AccountCode.optional().describe('ledger'),
  period: PeriodKey.optional().describe('vat, comparison, accountant, icp: 2027-Q1, 2027-01 or 2027'),
  year: z
    .number()
    .int()
    .min(1900)
    .max(2999)
    .optional()
    .describe('thresholds: calendar year (this year when left out)'),
  quarter: QuarterKey.optional().describe(
    'thresholds: quarter for EU-KOR quarterly report (current quarter when left out)',
  ),
  at: Day.optional().describe('open_items: open on this day (today when left out)'),
  side: z.enum(['receivable', 'payable']).optional().describe('open_items'),
  limit: Limit,
  cursor: After,
});
export type FinanceReportInput = z.infer<typeof FinanceReportInput>;
export const FinanceReportOutput = z.discriminatedUnion('report', [
  z.object({ report: z.literal('trial_balance'), trialBalance: TrialBalance }),
  z.object({ report: z.literal('ledger'), ledger: FinanceLedger }),
  z.object({
    report: z.literal('open_items'),
    openItems: FinanceOpenItemsList,
    /** Present when open receipts are included: explain them as receipts without a payment yet, not unpaid bills. */
    note: z.string().optional(),
  }),
  z.object({
    report: z.literal('vat'),
    vat: VatReport,
    /** How this business files VAT returns (null while unconfirmed). */
    vatFiling: VatFiling.nullable().optional(),
    /** Dated VAT scheme covering this period (`standard`, `kor`, `exempt`, `changed`, or null while unconfirmed). */
    vatScheme: VatPeriodScheme.nullable().optional(),
    /** Present when `vatFiling` is kor/exempt/mixed/unity, `vatScheme` is kor/exempt/changed, or cash scheme is on: carry this note when explaining the return. */
    note: z.string().optional(),
  }),
  z.object({ report: z.literal('comparison'), comparison: FinanceComparison }),
  z.object({ report: z.literal('accountant'), accountant: FinanceAccountantReport }),
  z.object({ report: z.literal('icp'), icp: IcpReport }),
  z.object({ report: z.literal('thresholds'), thresholds: VatThresholdsReport }),
]);
export type FinanceReportOutput = z.infer<typeof FinanceReportOutput>;

/* Proposals -------------------------------------------------------------------------------------------------------- */

/** Where the assistant found a value: a place in one of the dossier's documents. */
export const FinanceFieldEvidenceInput = z.object({
  documentId: FinanceDocumentId,
  page: z.number().int().min(1).optional(),
  text: z
    .string()
    .trim()
    .min(1)
    .max(300)
    .optional()
    .describe('The words on the page it comes from, as they are there: needed for every value you set'),
});

export const FinanceSetFieldsInput = z.object({
  dossierId: FinanceDossierId,
  expectedVersion: Version,
  kind: DossierKind.optional(),
  values: z
    .array(
      z.object({
        field: z
          .string()
          .regex(/^[A-Za-z]+(\.(\d{1,3}|[A-Za-z]+))*$/)
          .max(60)
          .describe(
            'A field path as in the dossier: invoiceNumber, issueDate, supplyDate (when the document says when it was supplied), supplier.name, totalGross, vat.0.base',
          ),
        value: JsonValue.describe('The new value (null empties it); amounts in cents'),
        evidence: FinanceFieldEvidenceInput.optional(),
      }),
    )
    .min(1)
    .max(40),
});
export type FinanceSetFieldsInput = z.infer<typeof FinanceSetFieldsInput>;

/** A booking line as the assistant writes it: one side above zero, the rest left out when it doesn't apply. */
export const FinanceProposalLineInput = z.object({
  accountCode: AccountCode,
  debit: NonNegativeAmount.default(0),
  credit: NonNegativeAmount.default(0),
  description: z.string().max(200).default(''),
  vatCode: VatCode.nullable().default(null),
  vatRate: VatRate.nullable().default(null),
  vatBase: MinorAmount.nullable().default(null),
  sourceCurrency: CurrencyCode.nullable().default(null),
  sourceAmount: MinorAmount.nullable().default(null),
  fxRate: FxRate.nullable().default(null),
  fxSource: FxSource.nullable().default(null),
  counterpartyId: FinanceCounterpartyId.nullable().default(null),
  itemRef: z
    .string()
    .max(140)
    .nullable()
    .default(null)
    .describe('Open item: <counterpartyId>:<invoice number>'),
  documentId: FinanceDocumentId.nullable().default(null),
  bankLineId: FinanceBankLineId.nullable().default(null),
});

export const FinanceProposeInput = z.object({
  proposalId: FinanceProposalId.optional().describe('A draft to change; left out, a new draft'),
  expectedVersion: Version.optional().describe('With proposalId'),
  administrationId: FinanceAdministrationId.optional().describe('For a new draft'),
  kind: ProposalKind.optional().describe('For a new draft; memorial for a booking of its own'),
  entryDate: Day.optional(),
  description: z.string().max(200).optional(),
  counterpartyId: FinanceCounterpartyId.nullable().optional(),
  invoiceNumber: z.string().max(80).nullable().optional(),
  dossierId: FinanceDossierId.nullable().optional().describe('For a new draft of a dossier'),
  bankLineId: FinanceBankLineId.nullable().optional().describe('For a new draft of a bank line'),
  lines: z.array(FinanceProposalLineInput).min(1).max(100).optional(),
});
export type FinanceProposeInput = z.infer<typeof FinanceProposeInput>;

/* Acts ------------------------------------------------------------------------------------------------------------- */

export const FinancePostInput = z.object({
  proposalId: FinanceProposalId,
  expectedVersion: Version,
  decision: z.enum(['post', 'reject']).default('post'),
  reason: z.string().trim().max(300).optional().describe('Why, for a reject'),
});
export type FinancePostInput = z.infer<typeof FinancePostInput>;

export const FinanceRouteInput = z.object({
  dossierId: FinanceDossierId,
  expectedVersion: Version,
  administrationId: FinanceAdministrationId,
});
export type FinanceRouteInput = z.infer<typeof FinanceRouteInput>;

export const FinanceDossierActInput = z.object({ dossierId: FinanceDossierId, act: FinanceDossierActBody });
export type FinanceDossierActInput = z.infer<typeof FinanceDossierActInput>;

export const FinanceBankActInput = z.object({
  bankLineId: FinanceBankLineId,
  action: z.enum(['propose', 'ignore', 'restore']),
});
export type FinanceBankActInput = z.infer<typeof FinanceBankActInput>;

export const FinanceReverseInput = z.object({
  entryId: FinanceEntryId,
  entryDate: Day.describe('The day the reversal is booked on, in an open month'),
  reason: z.string().trim().min(1).max(300),
});
export type FinanceReverseInput = z.infer<typeof FinanceReverseInput>;

export const FinanceExplainDifferenceInput = z.object({
  differenceId: FinanceDifferenceId,
  ours: MinorAmount.describe('As the comparison shows it'),
  theirs: MinorAmount.describe('As the comparison shows it'),
  explanation: z.string().trim().min(1).max(500),
});
export type FinanceExplainDifferenceInput = z.infer<typeof FinanceExplainDifferenceInput>;

/**
 * A business's facts the assistant may set: its names, numbers, fiscal year, first day and VAT return. Its addresses,
 * trade names and former names stay the owner's, on Finance's settings screen.
 */
export const FinanceAdministrationFacts = z.object({
  name: z.string().trim().min(1).max(60).describe('Short name people use (“Holding”)'),
  legalName: z.string().trim().min(1).max(200),
  legalForm: z.string().max(60).nullable().optional(),
  registrationId: z.string().max(40).nullable().optional().describe('KVK number'),
  vatId: z.string().max(20).nullable().optional(),
  vatTaxNumber: z.string().max(20).nullable().optional(),
  fiscalYearStartMonth: z.number().int().min(1).max(12).optional().describe('1 is January (the default)'),
  startDate: Day.optional().describe('First day Whombat keeps these books; today when left out'),
  endedOn: Day.nullable().optional().describe('Last day this business trades in Whombat; null when active'),
  vatPeriod: VatPeriod.optional().describe('quarter when left out'),
  formKind: FormKind.nullable().optional(),
  vatFiling: VatFiling.nullable().optional().describe('unity = fiscale eenheid'),
  vatSchemes: z
    .array(z.object({ startsOn: Day, endsOn: Day.nullable(), scheme: VatScheme }))
    .max(50)
    .optional()
    .describe('Dated VAT scheme periods (standard, kor, exempt)'),
  vatCashScheme: z.boolean().optional().describe('kasstelsel (VAT by payment date)'),
  icpPeriod: VatPeriod.nullable()
    .optional()
    .describe('ICP listing cadence (quarter by default; year needs permit)'),
  icpYearlyPermit: z.boolean().optional().describe('Holds a written Belastingdienst permit for yearly ICP'),
  icpYearlyPermitDue: Day.nullable().optional().describe('Due date named on the yearly ICP permit'),
  euKor: z.boolean().optional().describe('Participates in EU-wide KOR (EU-KOR, €100,000 EU limit)'),
  euKorCountries: z.array(CountryCode).max(30).optional().describe('Other EU countries where EU-KOR applies'),
  distanceSalesForeignVat: z
    .boolean()
    .optional()
    .describe(
      "Charges the customer's country's VAT on goods sent to private customers in other EU countries",
    ),
  distanceSalesOptedForeign: z
    .boolean()
    .optional()
    .describe("Chose to charge the customer's country's VAT below €10,000 (a choice for at least 2 years)"),
  officialFiler: OfficialFiler.optional().describe('Who files: accountant when left out'),
});
export type FinanceAdministrationFacts = z.infer<typeof FinanceAdministrationFacts>;

/** An account as the assistant adds or renames it; its role and dates stay as they are (none for a new one). */
export const FinanceAccountFacts = z.object({
  code: AccountCode,
  name: z.string().trim().min(1).max(200),
  type: AccountType,
  defaultVatCode: VatCode.nullable().optional(),
  revenueKind: RevenueKind.nullable()
    .optional()
    .describe(
      'What a revenue account holds, for the VAT limits; null when the owner does not say; left out keeps it',
    ),
});

/** The Finance settings the assistant may change, each on the owner's card (Finance's own switch is never one). */
export const FinanceSettingsInput = z.discriminatedUnion('change', [
  z.object({ change: z.literal('add_administration'), administration: FinanceAdministrationFacts }),
  z.object({
    change: z.literal('update_administration'),
    administrationId: FinanceAdministrationId,
    expectedVersion: Version,
    changes: FinanceAdministrationFacts.partial(),
    effectiveFrom: Day.optional().describe('When VAT settings change: the day they count from'),
  }),
  z.object({
    change: z.literal('upsert_accounts'),
    administrationId: FinanceAdministrationId,
    expectedVersion: Version,
    accounts: z.array(FinanceAccountFacts).min(1).max(50),
  }),
  z.object({
    change: z.literal('upsert_bank_account'),
    administrationId: FinanceAdministrationId,
    bankAccount: FinanceBankAccountUpsertBody,
  }),
  z.object({ change: z.literal('close_month'), administrationId: FinanceAdministrationId, month: MonthKey }),
  z.object({
    change: z.literal('reopen_month'),
    administrationId: FinanceAdministrationId,
    month: MonthKey,
    reason: z.string().trim().min(1).max(300),
  }),
]);
export type FinanceSettingsInput = z.infer<typeof FinanceSettingsInput>;

/* The tools -------------------------------------------------------------------------------------------------------- */

type Personal<I extends z.ZodObject, O extends z.ZodType> = McpTool<I, O> & { personal: true };

const read = <I extends z.ZodObject, O extends z.ZodType>(t: {
  name: string;
  title: string;
  description: string;
  input: I;
  output: O;
}) =>
  ({ ...t, requiredKey: null, readOnly: true as const, personal: true as const }) satisfies Personal<I, O>;

const write = <I extends z.ZodObject, O extends z.ZodType>(t: {
  name: string;
  title: string;
  description: string;
  input: I;
  output: O;
}) =>
  ({ ...t, requiredKey: null, readOnly: false as const, personal: true as const }) satisfies Personal<I, O>;

/** A discriminated union as a tool's input: MCP inputs are objects, so it goes in one field. */
export const FinanceSettingsToolInput = z.object({ setting: FinanceSettingsInput });
export type FinanceSettingsToolInput = z.infer<typeof FinanceSettingsToolInput>;

export const FINANCE_MCP_TOOLS = {
  finance_overview: read({
    name: 'finance_overview',
    title: 'Finance at a glance',
    description: `The owner’s books: each business with what waits there (open questions per reason, documents to check, bank lines to book, draft bookings, differences with the accountant), and the documents still waiting for a business. With administrationId: that business’s facts, chart of accounts, bank accounts and this year’s months. ${NO_MEMORY}`,
    input: FinanceOverviewInput,
    output: FinanceOverviewOutput,
  }),
  finance_dossiers: read({
    name: 'finance_dossiers',
    title: 'Finance documents',
    description: `Invoices, credit notes and receipts (dossiers), newest first: supplier or customer, number, date, total and open questions. ${MONEY} ${NO_MEMORY}`,
    input: FinanceDossiersInput,
    output: FinanceDossiersList,
  }),
  finance_dossier: read({
    name: 'finance_dossier',
    title: 'One Finance document',
    description: `One dossier: its fields with where each came from, the checks, its questions, its documents and its booking. ${MONEY} ${NO_MEMORY}`,
    input: FinanceDossierInput,
    output: FinanceDossierOutput,
  }),
  finance_document_text: read({
    name: 'finance_document_text',
    title: 'A Finance document’s text',
    description: `The text Whombat read from a document, page by page, a few pages at a time (truncated says some was cut). Read it to check or fill in a dossier’s fields. ${NO_MEMORY}`,
    input: FinanceDocumentTextInput,
    output: FinanceDocumentContent,
  }),
  finance_proposals: read({
    name: 'finance_proposals',
    title: 'Finance bookings',
    description: `Booking proposals, newest first, or one: lines, status, who made it, and problems that keep a draft from being posted. ${MONEY} ${NO_MEMORY}`,
    input: FinanceProposalsInput,
    output: FinanceProposalsOutput,
  }),
  finance_entries: read({
    name: 'finance_entries',
    title: 'Finance journal',
    description: `A business’s journal, newest number first (filter by dates or account), or one entry with its trail: the booking as approved, its documents, bank lines and who approved it. ${MONEY} ${NO_MEMORY}`,
    input: FinanceEntriesInput,
    output: FinanceEntriesOutput,
  }),
  finance_bank_lines: read({
    name: 'finance_bank_lines',
    title: 'Finance bank lines',
    description: `Bank statement lines, newest first: amount (money in above zero), date, counterparty, words and status (new ones still need a booking). ${MONEY} ${NO_MEMORY}`,
    input: FinanceBankLinesInput,
    output: FinanceBankLinesList,
  }),
  finance_report: read({
    name: 'finance_report',
    title: 'Finance report',
    description: `A report of one business: trial_balance (from, to), ledger (accountCode, from, to), open_items (receipts aren’t unpaid bills), vat (period, whole euros), comparison (period), accountant (from/to or period: open suspense lines, tax/payroll/current-account items, anomalies and gaps; read before proposing a memorial to clear suspense), icp (period: Opgaaf ICP per EU customer VAT id, goods and services apart, matched to box 3b) or thresholds (year, quarter: KOR €20,000, EU-KOR €100,000 + quarterly turnover report, €10,000 distance sales, €50,000 ICP goods). ${MONEY} ${NO_MEMORY}`,
    input: FinanceReportInput,
    output: FinanceReportOutput,
  }),
  finance_mail_test: read({
    name: 'finance_mail_test',
    title: 'Test a mailbox for Finance',
    description: `A test run: reads a mailbox’s 100 newest mails the way Finance would and keeps nothing. For each PDF or XML file it says whether Finance would take it in (and for which business), ask which business, leave it alone (and why), see it is in Finance already, or couldn’t take it. It uses the folders Finance reads of that mailbox with their businesses, or, for a mailbox not added yet, all its received mail (Gmail) or its inbox, for every business. Takes a minute or two: when it answers reading, call it again with its trialId. Tell the owner the gist in a line or two (how many would come in and where, and anything that looks wrong), not every row. ${MONEY} ${NO_MEMORY}`,
    input: FinanceMailTestInput,
    output: FinanceMailTestOutput,
  }),
  finance_set_fields: write({
    name: 'finance_set_fields',
    title: 'Fill in a Finance document’s fields',
    description: `Sets fields of a dossier that the owner hasn’t settled, as yours. Each value needs its evidence: one of the dossier’s documents, the page and the words there, quoted as they are (Whombat checks they are there). A value the owner tells you that no document shows, they fill in themselves. A new currency keeps the amounts you don’t give with it at the same value in its decimals. The checks run again and the document carries on by itself. No card: it books nothing. ${MONEY}`,
    input: FinanceSetFieldsInput,
    output: commitOutcome({ dossier: FinanceDossier }),
  }),
  finance_propose: write({
    name: 'finance_propose',
    title: 'Draft a Finance booking',
    description: `Makes a draft booking, or changes a draft, marked as yours: any kind, memorial included. Lines must balance (debits equal credits), each with one side above zero and an account of the business’s chart. No card: nothing is booked until the owner posts it (finance_post). Answers the draft with its problems. ${MONEY}`,
    input: FinanceProposeInput,
    output: commitOutcome({ proposal: FinanceProposal }),
  }),
  finance_post: write({
    name: 'finance_post',
    title: 'Post a Finance booking',
    description: `Asks the owner to post a draft booking into the journal (decision post), or to reject the draft (decision reject). A posted booking is only undone by a reversal. ${CARD}`,
    input: FinancePostInput,
    output: commitOutcome({ proposal: FinanceProposal, entryId: FinanceEntryId.nullable() }),
  }),
  finance_route: write({
    name: 'finance_route',
    title: 'Choose a document’s business',
    description: `Asks the owner to put a dossier in one of their businesses. ${CARD}`,
    input: FinanceRouteInput,
    output: commitOutcome({ dossier: FinanceDossier }),
  }),
  finance_dossier_act: write({
    name: 'finance_dossier_act',
    title: 'Decide on a Finance document',
    description: `Asks the owner to mark a dossier ready to book, not an invoice, private (for none of their businesses: Finance then leaves alone its supplier's later invoices that name none of them), a duplicate (of) or not, link a credit note to its invoice, or reopen it. An invoice or credit note in another currency than euro books is drafted at the ECB's rate when Finance has one (a linked credit note at its invoice's rate); give fxRate with ready (above zero, books' currency per 1 of the document's) only for a receipt, a currency without one, or when the owner names another rate: the card names it, and the draft it makes is yours. ${CARD}`,
    input: FinanceDossierActInput,
    output: commitOutcome({ dossier: FinanceDossier }),
  }),
  finance_bank_act: write({
    name: 'finance_bank_act',
    title: 'Decide on a bank line',
    description: `propose: Whombat drafts a booking from a new bank line, as yours, with no card. ignore (set aside, its draft rejected) and restore (back to new) ask the owner. ${CARD}`,
    input: FinanceBankActInput,
    output: commitOutcome({ proposal: FinanceProposal.nullable() }),
  }),
  finance_reverse: write({
    name: 'finance_reverse',
    title: 'Reverse a Finance entry',
    description: `Asks the owner to reverse a posted entry with a new one that swaps its sides, on a day in an open month; its document and bank line can be booked again. ${CARD}`,
    input: FinanceReverseInput,
    output: commitOutcome({ entryId: FinanceEntryId, reversedEntryId: FinanceEntryId }),
  }),
  finance_explain_difference: write({
    name: 'finance_explain_difference',
    title: 'Explain a difference with the accountant',
    description: `Asks the owner to mark a difference from the comparison as explained, in your words, with the amounts the comparison shows. ${MONEY} ${CARD}`,
    input: FinanceExplainDifferenceInput,
    output: commitOutcome({ difference: FinanceDifference }),
  }),
  finance_settings: write({
    name: 'finance_settings',
    title: 'Change Finance settings',
    description: `Asks the owner to add a business (in the Netherlands, in euros, with the Dutch chart of accounts), change its facts, add or rename accounts, add or change a bank account, or close or reopen a month. Turning Finance on or off, addresses and trade names, account roles, mail folders and imports stay the owner’s, in Finance and its settings. ${CARD}`,
    input: FinanceSettingsToolInput,
    output: commitOutcome({ administrationId: FinanceAdministrationId.nullable() }),
  }),
  // The short reads, the owner's answers saved at once, a file from the owner's Chat and To do's questions shown there as
  // cards (`./mcp-finance-help`).
  ...FINANCE_HELP_MCP_TOOLS,
} as const;

export type FinanceToolName = keyof typeof FINANCE_MCP_TOOLS;
/** Every Finance tool: served together, in the owner's own turns while Finance is on. */
export const FINANCE_TOOL_NAMES = Object.keys(FINANCE_MCP_TOOLS) as FinanceToolName[];
