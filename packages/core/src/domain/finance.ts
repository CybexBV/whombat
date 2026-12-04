/**
 * Whombat Finance (docs/decisions/finance.md, docs/architecture/finance.md): the books of the owner's businesses, kept on
 * the box next to the accountant's, from the invoice and the bank line to a closed period and a VAT return to compare.
 * These are the shapes the server, the apps and the assistant's tools share. Pure.
 *
 * Amounts are integers in the currency's minor unit (cents for EUR), as everywhere in Whombat (`formatEuro(cents)`):
 * a safe JavaScript integer reaches about €90 trillion, far past any business this serves, and stays plain JSON for
 * the contracts and the signed form. Dates are calendar dates (`YYYY-MM-DD`) in the administration's own reckoning.
 */

import { z } from 'zod';
import {
  FinanceDeadlineReminder,
  FinanceDeadlineSummary,
  FinanceOverdueInvoice,
} from './finance-deadlines.js';
import { SamePurchaseReason } from './finance-pairs.js';
import { FinanceItemAsk, FinanceReceiptFacts } from './finance-receipt-types.js';
import {
  KorEndedNoVatReason,
  KorThresholdCrossedReason,
  OverviewThresholdNote,
  RevenueKind,
} from './finance-icp-kor.js';
import {
  CountryCode,
  CurrencyCode,
  FinanceAccountId,
  FinanceAdministrationId,
  FinanceBankAccountId,
  FinanceBankLineId,
  FinanceCounterpartyId,
  FinanceDate,
  FinanceDifferenceId,
  FinanceDocumentId,
  FinanceDossierId,
  FinanceEntryId,
  FinanceImportId,
  FinanceLineId,
  FinanceProposalId,
  FinanceQuestionId,
  FinanceStatementId,
  FormerName,
  FormKind,
  FxRate,
  FxSource,
  Iban,
  KnownCurrencyCode,
  LedgerOfRecord,
  MinorAmount,
  NonNegativeAmount,
  OfficialFiler,
  PeriodKey,
  PostalAddress,
  VatFiling,
  VatPeriod,
  VatPeriodScheme,
  VatRate,
  VatReturnSplit,
  VatSchemePeriod,
} from './finance-types.js';

export * from './finance-icp-kor.js';
export * from './finance-imports.js';
export * from './finance-pairs.js';
export * from './finance-receipt-types.js';
export * from './finance-types.js';

const Name = z.string().trim().min(1).max(200);
const Text = (max: number) => z.string().max(max);

// ---------------------------------------------------------------------------------------------------------------
// The module
// ---------------------------------------------------------------------------------------------------------------

/** The books of one legal entity, with the entity's facts. */
export const FinanceAdministration = z.object({
  id: FinanceAdministrationId,
  /** A short label people use (“Holding”). */
  name: Name.max(60),
  legalName: Name,
  legalForm: Text(60).nullable(),
  country: CountryCode,
  /** KVK number in the Netherlands. */
  registrationId: Text(40).nullable(),
  /** The VAT identification number printed on invoices (`NL…B01`). */
  vatId: Text(20).nullable(),
  /** The VAT tax number for the tax office (omzetbelastingnummer), apart from the VAT id. */
  vatTaxNumber: Text(20).nullable(),
  tradeNames: z.array(Name).max(20),
  addresses: z.array(PostalAddress).max(5),
  formerNames: z.array(FormerName).max(10),
  baseCurrency: CurrencyCode,
  /** The month the fiscal year starts (1 = January). */
  fiscalYearStartMonth: z.number().int().min(1).max(12),
  /** The first day Whombat keeps these books. */
  startDate: FinanceDate,
  vatPeriod: VatPeriod,
  ledgerOfRecord: LedgerOfRecord,
  officialFiler: OfficialFiler,
  officialFilerNote: Text(200).nullable(),
  /**
   * The chart template its accounts started from (`nl_small_business`, `nl_eenmanszaak`), or null when the chart
   * started empty or the box doesn't know. Free text, so an app knows a template a newer box adds by its code.
   */
  chartTemplate: Text(40).nullable().optional(),
  /** Confirmed legal form; null while not confirmed yet (omitted below FINANCE_FORMS_MINOR). */
  formKind: FormKind.nullable().optional(),
  /** Confirmed VAT filing status; null while not confirmed yet (omitted below FINANCE_FORMS_MINOR). */
  vatFiling: VatFiling.nullable().optional(),
  /** Dated VAT scheme periods ordered by `startsOn` (omitted below FINANCE_VAT_SCHEME_MINOR). */
  vatSchemes: z.array(VatSchemePeriod).max(50).optional(),
  /** Counts VAT by payment date (kasstelsel); false by default (omitted below FINANCE_FORMS_MINOR). */
  vatCashScheme: z.boolean().optional(),
  /** Roles the owner chose to skip on the setup strip (omitted below FINANCE_FORMS_MINOR). */
  skippedRoles: z
    .array(z.lazy(() => AccountRole))
    .max(20)
    .optional(),
  /** Chosen ICP listing cadence (omitted below FINANCE_ICP_MINOR; defaults to `quarter`). */
  icpPeriod: VatPeriod.nullable().optional(),
  /** Whether the business holds a written Belastingdienst permit for yearly ICP (omitted below FINANCE_ICP_MINOR). */
  icpYearlyPermit: z.boolean().optional(),
  /** Due date named on the yearly ICP permit (omitted below FINANCE_ICP_MINOR). */
  icpYearlyPermitDue: FinanceDate.nullable().optional(),
  /** Whether the business participates in EU-wide KOR (EU-KOR, €100,000 limit; omitted below FINANCE_ICP_MINOR). */
  euKor: z.boolean().optional(),
  /** Other EU countries where the business applies EU-KOR (omitted below FINANCE_ICP_MINOR). */
  euKorCountries: z.array(CountryCode).max(30).optional(),
  /** Charges the customer's country's VAT on goods sent to private customers elsewhere in the EU (FINANCE_ICP_MINOR). */
  distanceSalesForeignVat: z.boolean().optional(),
  /** Chose that below €10,000, a choice that lasts at least two years (omitted below FINANCE_ICP_MINOR). */
  distanceSalesOptedForeign: z.boolean().optional(),
  /**
   * Whether an invoice sent to one of its addresses is its own, also when the invoice doesn't name it (off by default;
   * omitted below FINANCE_ADDRESS_MATCH_MINOR).
   */
  matchByAddress: z.boolean().optional(),
  version: z.number().int().min(1),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type FinanceAdministration = z.infer<typeof FinanceAdministration>;

/** What a person sets when adding or changing an administration. */
export const FinanceAdministrationInput = FinanceAdministration.omit({
  id: true,
  version: true,
  createdAt: true,
  updatedAt: true,
  ledgerOfRecord: true,
}).extend({ baseCurrency: KnownCurrencyCode });
export type FinanceAdministrationInput = z.infer<typeof FinanceAdministrationInput>;

/** The work waiting in one administration (or in staging, `administrationId: null`). */
export const FinanceCounts = z.object({
  openQuestions: z.number().int().min(0),
  dossiersToReview: z.number().int().min(0),
  bankLinesToBook: z.number().int().min(0),
  draftProposals: z.number().int().min(0),
  openDifferences: z.number().int().min(0),
});
export type FinanceCounts = z.infer<typeof FinanceCounts>;

export const FinanceAdministrationSummary = z.object({
  id: FinanceAdministrationId,
  name: Name.max(60),
  legalName: Name,
  baseCurrency: CurrencyCode,
  officialFiler: OfficialFiler,
  /** The last month that is closed, if any (`2027-01`). */
  closedThrough: PeriodKey.nullable(),
  counts: FinanceCounts,
});
export type FinanceAdministrationSummary = z.infer<typeof FinanceAdministrationSummary>;

/** Finance on this Whombat: whether it is on and what waits where. */
export const FinanceStatus = z.object({
  enabled: z.boolean(),
  /** Whether the box's disk is encrypted underneath (null when the box can't tell). Shown as a note, never refused. */
  diskEncrypted: z.boolean().nullable(),
  administrations: z.array(FinanceAdministrationSummary),
  /** Documents that wait for an administration. */
  staging: z.object({ dossiers: z.number().int().min(0), openQuestions: z.number().int().min(0) }),
});
export type FinanceStatus = z.infer<typeof FinanceStatus>;

// ---------------------------------------------------------------------------------------------------------------
// Chart of accounts and bank accounts
// ---------------------------------------------------------------------------------------------------------------

export const AccountType = z.enum(['asset', 'liability', 'equity', 'revenue', 'expense']);
export type AccountType = z.infer<typeof AccountType>;

/** The role an account plays in bookings Whombat builds itself; at most one account per role, except `bank`. */
export const AccountRole = z.enum([
  'bank',
  'receivables',
  'payables',
  'vat_payable',
  'vat_receivable',
  'vat_reverse_charge',
  'suspense',
  'opening_balance',
  'rounding',
  'current_account',
  'payroll_payable',
  'retained_earnings',
  // Where the bank's own costs go when Whombat books a bank line by itself.
  'bank_costs',
  // Where a payroll run's parts go: wage tax and pension premiums to pay, gross wages, employer charges, pension costs.
  'wage_tax_payable',
  'pension_payable',
  'wages',
  'employer_charges',
  'pension_costs',
  // Release B roles (from FINANCE_FORMS_MINOR): own transfers in transit, VAT settlement and corporate tax payable.
  'transit',
  'vat_settlement',
  'vpb_payable',
  // Eenmanszaak private roles (from FINANCE_EENMANSZAAK_MINOR): private withdrawals and private deposits.
  'private_withdrawals',
  'private_deposits',
  // The business's cash box (from FINANCE_RECEIPTS_MINOR): what *Paid from the business's cash* books against.
  'cash',
]);
export type AccountRole = z.infer<typeof AccountRole>;

export const AccountCode = z.string().regex(/^[A-Za-z0-9._-]{1,20}$/);

export const FinanceAccount = z.object({
  id: FinanceAccountId,
  administrationId: FinanceAdministrationId,
  code: AccountCode,
  name: Name,
  type: AccountType,
  /** The Dutch reference chart's code (RGS), when an import set it. */
  rgsCode: Text(40).nullable(),
  /** What a revenue account holds, as the owner said; left out below `FINANCE_ICP_MINOR`. */
  revenueKind: RevenueKind.nullable().optional(),
  defaultVatCode: z.lazy(() => VatCode).nullable(),
  role: AccountRole.nullable(),
  activeFrom: FinanceDate.nullable(),
  activeUntil: FinanceDate.nullable(),
});
export type FinanceAccount = z.infer<typeof FinanceAccount>;

export const FinanceBankAccount = z.object({
  id: FinanceBankAccountId,
  administrationId: FinanceAdministrationId,
  iban: Iban,
  name: Name.max(80),
  currency: CurrencyCode,
  /** The ledger account the bank's lines are booked on. */
  accountCode: AccountCode,
});
export type FinanceBankAccount = z.infer<typeof FinanceBankAccount>;

export const FinanceCounterparty = z.object({
  id: FinanceCounterpartyId,
  name: Name,
  vatId: Text(20).nullable(),
  registrationId: Text(40).nullable(),
  ibans: z.array(Iban).max(10),
  country: CountryCode.nullable(),
});
export type FinanceCounterparty = z.infer<typeof FinanceCounterparty>;

// ---------------------------------------------------------------------------------------------------------------
// VAT (the Netherlands first; other countries add codes and rubrics through the same names)
// ---------------------------------------------------------------------------------------------------------------

/**
 * How VAT applies to a line. The rubric a line counts in follows from its code and whether it is a sale or a
 * purchase (`packages/core/src/finance/vat-nl.ts`). `review` means Whombat doesn't decide it: the line stays open for
 * the owner before a return can be called complete.
 */
export const VatCode = z.enum([
  'nl_high',
  'nl_low',
  'nl_other',
  'nl_zero',
  'nl_exempt',
  'nl_reverse_charge',
  'nl_private_use',
  'eu_goods',
  'eu_services',
  'non_eu_goods',
  'non_eu_services',
  'none',
  'review',
]);
export type VatCode = z.infer<typeof VatCode>;

/** The boxes of the Dutch VAT return. */
export const VatRubric = z.enum([
  '1a',
  '1b',
  '1c',
  '1d',
  '1e',
  '2a',
  '3a',
  '3b',
  '3c',
  '4a',
  '4b',
  '5a',
  '5b',
  '5c',
  '5d',
  '5e',
  '5f',
  '5g',
]);
export type VatRubric = z.infer<typeof VatRubric>;

// ---------------------------------------------------------------------------------------------------------------
// Documents and dossiers
// ---------------------------------------------------------------------------------------------------------------

/** An original file in the finance archive. Whombat never deletes one by itself. */
export const FinanceDocument = z.object({
  id: FinanceDocumentId,
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  size: z.number().int().min(0),
  mediaType: Text(100),
  name: Text(255),
  /** Where it came from first; every later source is kept too. */
  source: z.enum(['upload', 'mail', 'import']),
  receivedAt: z.string(),
  pageCount: z.number().int().min(0).nullable(),
});
export type FinanceDocument = z.infer<typeof FinanceDocument>;

export const DossierKind = z.enum([
  'purchase_invoice',
  'sales_invoice',
  'purchase_credit_note',
  'sales_credit_note',
  'receipt',
  'other',
]);
export type DossierKind = z.infer<typeof DossierKind>;

export const DossierStatus = z.enum([
  'new',
  'needs_review',
  'ready',
  'proposed',
  'booked',
  'not_invoice',
  'duplicate',
  'error',
]);
export type DossierStatus = z.infer<typeof DossierStatus>;

export const InvoiceParty = z.object({
  name: Text(200).nullable(),
  vatId: Text(20).nullable(),
  registrationId: Text(40).nullable(),
  address: PostalAddress.nullable(),
  iban: Iban.nullable(),
  email: Text(200).nullable(),
});
export type InvoiceParty = z.infer<typeof InvoiceParty>;

export const InvoiceVatAmount = z.object({
  vatCode: VatCode.nullable(),
  rate: VatRate.nullable(),
  base: MinorAmount,
  vat: MinorAmount,
});
export type InvoiceVatAmount = z.infer<typeof InvoiceVatAmount>;

export const InvoiceLineItem = z.object({
  description: Text(300),
  quantity: Text(20).nullable(),
  net: MinorAmount,
  rate: VatRate.nullable(),
});
export type InvoiceLineItem = z.infer<typeof InvoiceLineItem>;

/** What an invoice, credit note or receipt says, as read from it or set by a person. Amounts in the invoice currency. */
export const InvoiceFields = z.object({
  documentType: z.enum(['invoice', 'credit_note', 'receipt', 'unknown']),
  invoiceNumber: Text(80).nullable(),
  issueDate: FinanceDate.nullable(),
  dueDate: FinanceDate.nullable(),
  currency: CurrencyCode.nullable(),
  supplier: InvoiceParty,
  buyer: InvoiceParty,
  totalNet: MinorAmount.nullable(),
  totalVat: MinorAmount.nullable(),
  totalGross: MinorAmount.nullable(),
  amountDue: MinorAmount.nullable(),
  vat: z.array(InvoiceVatAmount).max(10),
  lines: z.array(InvoiceLineItem).max(200),
  paymentReference: Text(140).nullable(),
  /** The invoice a credit note corrects. */
  creditedInvoiceNumber: Text(80).nullable(),
  /** When the goods or services were supplied, when the document says so (from FINANCE_ICP_MINOR). */
  supplyDate: FinanceDate.nullable().optional(),
});
export type InvoiceFields = z.infer<typeof InvoiceFields>;

/** Where a field's value came from: a place in a document, or who set it. */
export const FieldEvidence = z.object({
  source: z.enum(['ubl', 'pdf_text', 'person', 'assistant', 'import']),
  documentId: FinanceDocumentId.nullable(),
  page: z.number().int().min(1).nullable(),
  /** The element in a UBL file. */
  path: Text(300).nullable(),
  /** The words it was read from. */
  text: Text(300).nullable(),
});
export type FieldEvidence = z.infer<typeof FieldEvidence>;

/** A check on the fields (sums add up, VAT per rate, dates, a credit note's sign, VAT id and IBAN format). */
export const FieldCheck = z.object({
  id: z.enum(['required', 'sums', 'vat_per_rate', 'credit_sign', 'dates', 'vat_id', 'iban', 'currency']),
  ok: z.boolean(),
  /** The field paths it concerns. */
  fields: z.array(Text(60)).max(20),
});
export type FieldCheck = z.infer<typeof FieldCheck>;

/** How Whombat decided which administration a document belongs to. */
export const RoutingRule = z.enum([
  'buyer_vat_id',
  'buyer_registration_id',
  'legal_name_and_address',
  'former_name_and_address',
  'seller_vat_id',
  'seller_registration_id',
  'seller_legal_name_and_address',
  /** Sent to one of the business's addresses, which it lets decide (`matchByAddress`); minor 41 and later. */
  'buyer_address',
  /** Billed to the business's full legal name with its legal form, at another address; minor 66 and later. */
  'buyer_legal_name',
  'mail_source',
  'person',
  'assistant',
]);
export type RoutingRule = z.infer<typeof RoutingRule>;

export const FinanceRouting = z.object({
  decision: z.enum(['assigned', 'ask']),
  rule: RoutingRule.nullable(),
  /** The fields that decided it. */
  evidence: z.array(z.object({ field: Text(60), value: Text(200) })).max(10),
  /** The administrations it could be (all allowed ones when nothing points anywhere). */
  candidates: z.array(FinanceAdministrationId).max(50),
  /** Why it asks. */
  reason: z.enum(['no_evidence', 'conflict', 'several', 'weak_only', 'not_ours']).nullable(),
});
export type FinanceRouting = z.infer<typeof FinanceRouting>;

export const QuestionReason = z.enum([
  'choose_administration',
  'unreadable',
  'amounts_mismatch',
  'possible_duplicate',
  'unknown_vat',
  'check_fields',
  'paid_by_other',
  // A credit note whose linked invoice it can't settle: another party or currency, not a live invoice, or paid.
  'credit_link',
]);
export type QuestionReason = z.infer<typeof QuestionReason>;

export const FinanceQuestion = z.object({
  id: FinanceQuestionId,
  dossierId: FinanceDossierId.nullable(),
  administrationId: FinanceAdministrationId.nullable(),
  /** The bank line it is about (`paid_by_other`: the payment another administration's bank made). */
  bankLineId: FinanceBankLineId.nullable().optional(),
  reason: QuestionReason,
  status: z.enum(['open', 'answered', 'withdrawn']),
  dossierVersion: z.number().int().min(1).nullable(),
  createdAt: z.string(),
  answeredAt: z.string().nullable(),
});
export type FinanceQuestion = z.infer<typeof FinanceQuestion>;

/**
 * Why Whombat couldn't read a dossier's document, in fixed words: a broken or locked PDF, one that took too long, an
 * XML file that is malformed or isn't an e-invoice, a type it doesn't read, a scan or picture without text (`no_text`,
 * which waits for a person instead of failing), or an original missing from the archive.
 */
export const DossierProblem = z.enum([
  'pdf_broken',
  'pdf_password',
  'pdf_too_slow',
  'xml_malformed',
  'not_ubl',
  'unsupported_type',
  'no_text',
  'too_large',
  'missing_file',
]);
export type DossierProblem = z.infer<typeof DossierProblem>;

export const DossierDocument = z.object({
  document: FinanceDocument,
  role: z.enum(['original', 'ubl', 'pdf', 'copy', 'attachment']),
});

export const FinanceDossier = z.object({
  id: FinanceDossierId,
  /** Null while it waits in staging for an administration. */
  administrationId: FinanceAdministrationId.nullable(),
  kind: DossierKind,
  status: DossierStatus,
  version: z.number().int().min(1),
  fields: InvoiceFields,
  /** Keyed by field path (`buyer.vatId`, `totalGross`, `vat.0.base`). */
  evidence: z.record(z.string(), FieldEvidence),
  checks: z.array(FieldCheck),
  counterpartyId: FinanceCounterpartyId.nullable(),
  routing: FinanceRouting.nullable(),
  relatedDossierId: FinanceDossierId.nullable(),
  duplicateOf: FinanceDossierId.nullable(),
  documents: z.array(DossierDocument).max(50),
  questions: z.array(FinanceQuestion).max(20),
  /** The current draft or the posted proposal, if any. */
  proposalId: FinanceProposalId.nullable(),
  /** Put aside (see `FinanceDossierSummary.setAside`); the owner's reopen reads it as an invoice. */
  setAside: z.boolean().optional(),
  /** The owner said it is private, for none of their businesses (see `FinanceDossierSummary.private`). */
  private: z.boolean().optional(),
  /** Why its document couldn't be read, while that holds (status `error`, or `needs_review` for `no_text`). */
  problem: DossierProblem.nullable().optional(),
  /** A receipt the owner typed: what they typed, its VAT decision and checks (from FINANCE_RECEIPTS_MINOR). */
  receipt: FinanceReceiptFacts.optional(),
  /** See `FinanceDossierSummary.typeFirst`. */
  typeFirst: z.boolean().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type FinanceDossier = z.infer<typeof FinanceDossier>;

export const FinanceDossierSummary = z.object({
  id: FinanceDossierId,
  administrationId: FinanceAdministrationId.nullable(),
  kind: DossierKind,
  status: DossierStatus,
  counterpartyName: Text(200).nullable(),
  invoiceNumber: Text(80).nullable(),
  issueDate: FinanceDate.nullable(),
  totalGross: MinorAmount.nullable(),
  currency: CurrencyCode.nullable(),
  openQuestions: z.number().int().min(0),
  /** What its newest open question is about, so a list says what it waits on without reading every question. */
  openReason: QuestionReason.nullable().optional(),
  /**
   * Put aside: the owner said it is private (`private`), or Finance put it aside by itself (it came from the inbox or
   * all received mail and didn't read like an invoice). Its mail's sender and its file's name come with it, so the list
   * says what it is. Absent on an older box.
   */
  setAside: z.boolean().optional(),
  /**
   * Put aside because the owner said it is private, for none of their businesses (`setAside` is true with it). Finance
   * leaves alone the next invoices of its supplier that name none of the businesses either. Absent on an older box.
   */
  private: z.boolean().optional(),
  sender: Text(320).nullable().optional(),
  fileName: Text(255).nullable().optional(),
  /**
   * A receipt the owner added that nobody typed yet: its fields are checked by typing it (*Type receipt*), and the box
   * refuses *The fields are right* for it (from FINANCE_RECEIPTS_MINOR; absent otherwise).
   */
  typeFirst: z.boolean().optional(),
  createdAt: z.string(),
});
export type FinanceDossierSummary = z.infer<typeof FinanceDossierSummary>;

// ---------------------------------------------------------------------------------------------------------------
// Booking proposals, postings and the journal
// ---------------------------------------------------------------------------------------------------------------

export const ProposalKind = z.enum([
  'purchase',
  'sales',
  'credit_note',
  'bank',
  'memorial',
  'opening',
  'payroll',
]);
export type ProposalKind = z.infer<typeof ProposalKind>;

export const ProposalStatus = z.enum(['draft', 'approved', 'posted', 'rejected', 'superseded']);
export type ProposalStatus = z.infer<typeof ProposalStatus>;

/** One line of a booking: one side is zero. Amounts in the base currency; a foreign amount is kept beside it. */
export const ProposalLine = z.object({
  accountCode: AccountCode,
  debit: NonNegativeAmount,
  credit: NonNegativeAmount,
  description: Text(200),
  vatCode: VatCode.nullable(),
  vatRate: VatRate.nullable(),
  /** The amount the VAT on this line was computed over. */
  vatBase: MinorAmount.nullable(),
  sourceCurrency: CurrencyCode.nullable(),
  sourceAmount: MinorAmount.nullable(),
  fxRate: FxRate.nullable(),
  fxSource: FxSource.nullable(),
  counterpartyId: FinanceCounterpartyId.nullable(),
  /**
   * The open item this line belongs to (`<counterparty id>:<invoice number>`, or `<counterparty id>:~<dossier id>` for
   * a document without a number or the secondary side of an accepted cross-kind twin pair), on receivables and payables.
   */
  itemRef: Text(140).nullable(),
  documentId: FinanceDocumentId.nullable(),
  bankLineId: FinanceBankLineId.nullable(),
  /**
   * Whombat put this line on the suspense account because it couldn't tell where it belongs. While it stays there,
   * the draft can't be approved; a person saving the draft with an account chosen (suspense too) leaves it out.
   */
  placeholder: z.boolean().optional(),
});
export type ProposalLine = z.infer<typeof ProposalLine>;

/** What is wrong with a proposal that keeps it from being approved. */
export const ProposalProblem = z.enum([
  'unbalanced',
  'too_few_lines',
  'unknown_account',
  'inactive_account',
  // A line Whombat put on the suspense account still waits for an account.
  'choose_account',
  'closed_period',
  'before_start',
  'vat_review',
  'both_sides',
  'zero_line',
]);
export type ProposalProblem = z.infer<typeof ProposalProblem>;

/** A quick answer on a bank line (built from release C1; every stage 1 value is here from release A1). */
export const DraftAnswer = z.enum([
  'own_transfer',
  'vat',
  'vpb',
  'payroll',
  'money_to_you',
  'money_from_you',
  'current_account',
  'for_accountant',
  'decide_later',
  // The cost answers (offered from FINANCE_COST_ANSWERS_MINOR; known from FINANCE_REMATCH_MINOR, so a box gone back
  // one release reads them).
  'receipt_lost',
  'no_receipt_kind',
]);
export type DraftAnswer = z.infer<typeof DraftAnswer>;

/** The part of a payroll run a *Payroll* answer pays. */
export const PayrollPart = z.enum(['net_salary', 'payroll_tax', 'pension']);
export type PayrollPart = z.infer<typeof PayrollPart>;

/** A payroll-tax return period: a month (`2027-03`) or a four-week period (`2027-P01` to `2027-P13`). */
export const PayrollPeriod = z.string().regex(/^\d{4}-(0[1-9]|1[0-2]|P(0[1-9]|1[0-3]))$/);
export type PayrollPeriod = z.infer<typeof PayrollPeriod>;

/**
 * Why Finance built a bank-line draft, set by the server when it stores the draft and never changed after. Drafts of
 * documents, payroll runs, opening imports and the assistant's memorials, and drafts from before it, have none.
 * `match`: matched to an open item (the import, the catch-up or *Make a booking*); `pays_item`: the owner's *Pays an
 * invoice*; `bank_fee`: a bank's own fee; `own_transfer`: paired with the other leg of a transfer between the
 * business's own accounts; `answer`: a quick answer, with the period the owner picked; `fallback`: a suspense
 * placeholder because nothing matched; `manual`: a draft made by hand.
 */
export const DraftOrigin = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('match') }),
  z.object({ kind: z.literal('pays_item') }),
  z.object({ kind: z.literal('bank_fee') }),
  z.object({ kind: z.literal('own_transfer') }),
  z.object({ kind: z.literal('fallback') }),
  z.object({ kind: z.literal('manual') }),
  // The owner's answer to how an open receipt or invoice was paid (from FINANCE_RECEIPTS_MINOR). `fuelVat`: a fuel
  // receipt whose booking deducted VAT, paid with own money: its VAT goes out of the return when this draft is booked,
  // or is kept and listed for the accountant.
  z.object({
    kind: z.literal('item_answer'),
    answer: z.enum(['own_money', 'cash']),
    fuelVat: z.enum(['out', 'kept']).optional(),
  }),
  z.object({
    kind: z.literal('answer'),
    answer: DraftAnswer,
    /** *VAT*: the return period it pays, as the VAT return's period key. */
    vatPeriod: PeriodKey.optional(),
    /** *Payroll*: the part and the payroll-tax return period it pays. */
    payroll: z.object({ part: PayrollPart, period: PayrollPeriod }).optional(),
    /** *Corporate tax (VPB)*: the fiscal year, first and last day, so a broken or long first year fits. */
    fiscalYear: z.object({ from: FinanceDate, to: FinanceDate }).optional(),
  }),
]);
export type DraftOrigin = z.infer<typeof DraftOrigin>;

/**
 * Why a live draft needs the owner's look before booking (from the Finance guards minor). Carries a code and the facts
 * the apps' words need; refusal reasons (`item_not_in_books`, `item_not_open`, `bank_line_mismatch`, `draft_outdated`,
 * `dossier_not_ready`, `own_account_line`, `invoice_not_booked`) also mean approval would refuse the draft now, while
 * the rest are `look` notes where explicit *Book* posts and *Book all* skips with `needs_look`.
 */
export const DraftLookReason = z.discriminatedUnion('code', [
  z.object({
    code: z.literal('item_not_in_books'),
    itemRef: Text(140),
    side: z.enum(['receivable', 'payable']),
    /** The pending document draft that opens the item; *Book all* books it first (from FINANCE_RECEIPTS_MINOR). */
    waitsFor: FinanceProposalId.optional(),
  }),
  z.object({
    code: z.literal('item_not_open'),
    itemRef: Text(140),
    side: z.enum(['receivable', 'payable']),
  }),
  z.object({ code: z.literal('bank_line_mismatch') }),
  z.object({ code: z.literal('draft_outdated') }),
  z.object({ code: z.literal('dossier_not_ready') }),
  z.object({
    code: z.literal('own_account_line'),
    bankAccountId: FinanceBankAccountId,
    bankAccountName: Text(80),
    hasStatements: z.boolean(),
  }),
  z.object({
    code: z.literal('another_draft_first'),
    itemRef: Text(140),
    side: z.enum(['receivable', 'payable']),
    byProposalId: FinanceProposalId,
    byEntryDate: FinanceDate,
  }),
  z.object({
    code: z.literal('two_documents'),
    itemRef: Text(140),
    side: z.enum(['receivable', 'payable']),
    documentCount: z.number().int().min(2),
  }),
  z.object({
    code: z.literal('batch_line'),
    transactionCount: z.number().int().min(2),
  }),
  z.object({
    code: z.literal('fee_names_party'),
    partyName: Text(200),
  }),
  z.object({
    code: z.literal('other_counterparty_iban'),
    counterpartyId: FinanceCounterpartyId,
    counterpartyName: Text(200),
  }),
  z.object({
    code: z.literal('pending_twin'),
    twinDossierId: FinanceDossierId,
  }),
  z.object({
    code: z.literal('other_counterparty_name'),
    counterpartyId: FinanceCounterpartyId,
    counterpartyName: Text(200),
  }),
  z.object({ code: z.literal('same_amount_other_item') }),
  z.object({ code: z.literal('part_payment_unlinked') }),
  z.object({ code: z.literal('overpayment_suspense') }),
  // Release B VAT-filing and own-transfer live `look` reasons (from FINANCE_FORMS_MINOR).
  z.object({ code: z.literal('vat_unconfirmed') }),
  z.object({
    code: z.literal('vat_no_returns'),
    vatFiling: z.enum(['kor', 'exempt']),
  }),
  z.object({
    code: z.literal('vat_before_returns'),
    effectiveFrom: FinanceDate,
  }),
  z.object({ code: z.literal('vat_unity') }),
  z.object({ code: z.literal('vat_cash_scheme') }),
  z.object({
    code: z.literal('transfer_already_booked'),
    bankAccountName: Text(80),
    entryNumber: z.number().int().min(1),
  }),
  z.object({
    code: z.literal('transfer_other_leg_booked'),
    bankAccountName: Text(80),
    entryNumber: z.number().int().min(1),
  }),
  // Release C1 quick-answer live `look` reasons (from FINANCE_ANSWERS_MINOR).
  z.object({
    code: z.literal('document_unbooked'),
    dossierId: FinanceDossierId,
    counterpartyName: Text(200).nullable(),
    invoiceNumber: Text(80).nullable(),
  }),
  z.object({
    code: z.literal('invoice_booked_use_pays'),
    itemRef: Text(140),
    side: z.enum(['receivable', 'payable']),
    dossierId: FinanceDossierId.nullable(),
    invoiceNumber: Text(80).nullable(),
    counterpartyName: Text(200).nullable(),
  }),
  z.object({ code: z.literal('vat_not_eur') }),
  z.object({
    code: z.literal('vat_no_returns_answer'),
    vatFiling: z.enum(['kor', 'exempt']),
  }),
  z.object({
    code: z.literal('vat_period_before_start'),
    period: PeriodKey,
  }),
  z.object({
    code: z.literal('vat_incomplete'),
    period: PeriodKey,
  }),
  z.object({
    code: z.literal('vat_already_paid'),
    period: PeriodKey,
  }),
  z.object({
    code: z.literal('vat_amount_differs'),
    period: PeriodKey,
    expected: MinorAmount,
    actual: MinorAmount,
  }),
  z.object({
    code: z.literal('current_account_limit'),
    limit: MinorAmount,
    balanceAfter: MinorAmount,
    currency: CurrencyCode,
  }),
  z.object({
    code: z.literal('payroll_exceeds_balance'),
    part: PayrollPart,
    room: NonNegativeAmount,
    currency: CurrencyCode,
  }),
  z.object({
    code: z.literal('payroll_another_draft_first'),
    part: PayrollPart,
    byProposalId: FinanceProposalId,
    byEntryDate: FinanceDate,
    roomAfterPending: NonNegativeAmount,
    currency: CurrencyCode,
  }),
  z.object({
    code: z.literal('payroll_period_paid'),
    part: PayrollPart,
    period: PayrollPeriod,
  }),
  z.object({
    code: z.literal('payroll_period_exceeds'),
    part: PayrollPart,
    period: PayrollPeriod,
    remaining: NonNegativeAmount,
    currency: CurrencyCode,
  }),
  // From the ECB rates minor: a credit note in another currency waits until its invoice (`dossierId`) is booked.
  z.object({ code: z.literal('invoice_not_booked'), dossierId: FinanceDossierId }),
  // Dated VAT scheme live `look` reasons (from FINANCE_VAT_SCHEME_MINOR; mapped to `vat_no_returns` on minors 39–60).
  z.object({
    code: z.literal('vat_sale_in_no_returns'),
    vatScheme: z.enum(['kor', 'exempt']),
  }),
  z.object({
    code: z.literal('vat_eu_goods_threshold'),
    vatScheme: z.enum(['kor', 'exempt']),
  }),
  z.object({
    code: z.literal('vat_credit_note_scheme'),
    vatScheme: z.enum(['kor', 'exempt']),
    why: z.enum(['booked_with_vat', 'unknown_invoice']),
  }),
  // A purchase at the full amount (VAT as cost) on a standard VAT day, its VAT set for a KOR or exempt day (left out
  // below FINANCE_VAT_SCHEME_MINOR).
  z.object({ code: z.literal('vat_gross_in_returns') }),
  // KOR turnover passing €20,000, and a no-VAT sale after KOR ended (from FINANCE_ICP_MINOR).
  KorThresholdCrossedReason,
  KorEndedNoVatReason,
  // A purchase credit note whose VAT differs from how the invoice it credits is booked now, on any day (left out below
  // FINANCE_VAT_SCHEME_MINOR).
  z.object({
    code: z.literal('vat_credit_note_booking'),
    why: z.enum(['booked_with_vat', 'booked_without_vat', 'vat_due']),
  }),
  // A cost booking and a document of the same party with the same amount: held until the owner says whether they are
  // the same purchase (from FINANCE_REMATCH_MINOR; `finance-pairs.ts`).
  SamePurchaseReason,
]);
export type DraftLookReason = z.infer<typeof DraftLookReason>;
export type DraftLookReasonCode = DraftLookReason['code'];

/**
 * Non-blocking informational note on a bank-line draft that keeps the draft `ready` (session minor 37, *Pays an
 * invoice*): the payment used an account the supplier or customer hasn't used before (`unseen_account`).
 */
export const DraftReadyNote = z.discriminatedUnion('code', [
  z.object({
    code: z.literal('unseen_account'),
    side: z.enum(['receivable', 'payable']),
    /** `'to'` for money out (`amount < 0`), `'from'` for money in (`amount > 0`). */
    direction: z.enum(['to', 'from']),
  }),
  /** BV current account balance before and after this draft (signed `debit - credit`: >0 owner owes BV). */
  z.object({
    code: z.literal('current_account_balance'),
    before: MinorAmount,
    after: MinorAmount,
    currency: CurrencyCode,
    /** True when books are in EUR and `|after| > €17,500`: tax office expects interest for the whole year. */
    interestNote: z.boolean(),
  }),
  /** Incoming line answered to suspense or current account when the business files VAT or hasn't confirmed yet. */
  z.object({
    code: z.literal('incoming_not_counted_vat'),
  }),
  /** A document's draft at the ECB's reference rate (euros per unit) of the day `date` (from the ECB rates minor). */
  z.object({ code: z.literal('ecb_rate'), currency: CurrencyCode, rate: FxRate, date: FinanceDate }),
  /** Reverse-charged purchase in a KOR/exempt period booked with VAT owed and no input VAT for an incidental return. */
  z.object({
    code: z.literal('incidental_vat_return'),
    vatScheme: z.enum(['kor', 'exempt']),
    kind: z.enum(['reverse_charge']),
  }),
]);
export type DraftReadyNote = z.infer<typeof DraftReadyNote>;

/** Display facts for an open item named on a draft's receivables or payables line (from the Finance guards minor). */
export const ProposalItemInfo = z.object({
  itemRef: Text(140),
  side: z.enum(['receivable', 'payable']),
  invoiceNumber: Text(80).nullable(),
  counterpartyName: Text(200).nullable(),
  inBooks: z.boolean(),
});
export type ProposalItemInfo = z.infer<typeof ProposalItemInfo>;

/**
 * Two live documents the owner confirmed are not duplicates of each other (either a numbered + numberless pair on the
 * same supplier, kind group, currency, total and date, or a cross-kind numbered pair such as a receipt and a purchase
 * invoice with the same number). Valid only while both documents keep these compared fields and kinds; never overrides
 * two numbered documents of the same kind.
 */
export const FinanceAcceptedTwinPair = z.object({
  administrationId: FinanceAdministrationId,
  dossierAId: FinanceDossierId,
  dossierBId: FinanceDossierId,
  kindA: DossierKind,
  kindB: DossierKind,
  counterpartyId: FinanceCounterpartyId,
  invoiceNumberNormA: Text(80).nullable(),
  invoiceNumberNormB: Text(80).nullable(),
  currency: CurrencyCode.nullable(),
  totalGross: MinorAmount.nullable(),
  issueDate: FinanceDate.nullable(),
  /** For a cross-kind numbered pair: which of the two keeps the ordinary key; the other opens on `~<dossierId>`. */
  ordinaryDossierId: FinanceDossierId.nullable(),
});
export type FinanceAcceptedTwinPair = z.infer<typeof FinanceAcceptedTwinPair>;

export const FinanceProposal = z.object({
  id: FinanceProposalId,
  administrationId: FinanceAdministrationId,
  dossierId: FinanceDossierId.nullable(),
  bankLineId: FinanceBankLineId.nullable(),
  kind: ProposalKind,
  status: ProposalStatus,
  version: z.number().int().min(1),
  entryDate: FinanceDate,
  description: Text(200),
  counterpartyId: FinanceCounterpartyId.nullable(),
  invoiceNumber: Text(80).nullable(),
  lines: z.array(ProposalLine).min(1).max(500),
  madeBy: z.enum(['person', 'assistant', 'rule', 'import']),
  /** Why Finance built this bank-line draft (from the Finance guards minor; none on other drafts). */
  origin: DraftOrigin.nullable().optional(),
  /** Someone changed what it books since Finance built it (from the Finance guards minor). */
  edited: z.boolean().optional(),
  /** The day of the ECB rate its lines were converted at, while they keep it (from the ECB rates minor). */
  fxDate: FinanceDate.nullable().optional(),
  /** Live `look` reasons for a draft, refusal reasons first (from the Finance guards minor). */
  lookReasons: z.array(DraftLookReason).optional(),
  /** Non-blocking notes on a draft that keep it `ready` (from the *Pays an invoice* minor). */
  readyNotes: z.array(DraftReadyNote).optional(),
  /** Whether approval would refuse this draft right now (from the Finance guards minor). */
  refuses: z.boolean().optional(),
  /** Display facts for open items named on this draft's receivables/payables lines (from the Finance guards minor). */
  items: z.array(ProposalItemInfo).optional(),
  /**
   * How the invoice a purchase credit note's draft credits is booked now, so its VAT is edited the same way (`unknown`
   * while unlinked or unbooked; purchase credit notes only, omitted below FINANCE_VAT_SCHEME_MINOR).
   */
  creditedBooking: z.enum(['gross', 'standard', 'reverse_charge_no_input', 'no_vat', 'unknown']).optional(),
  problems: z.array(ProposalProblem),
  /** The owner's reason, once rejected with one (rejected at `updatedAt`). */
  rejectReason: Text(300).nullable().optional(),
  approvedAt: z.string().nullable(),
  /** The entry it became, once posted. */
  entryId: FinanceEntryId.nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type FinanceProposal = z.infer<typeof FinanceProposal>;

export const FinanceLine = z.object({
  id: FinanceLineId,
  lineNo: z.number().int().min(1),
  accountId: FinanceAccountId,
  accountCode: AccountCode,
  accountName: Name,
  debit: NonNegativeAmount,
  credit: NonNegativeAmount,
  description: Text(200),
  vatCode: VatCode.nullable(),
  vatRate: VatRate.nullable(),
  vatBase: MinorAmount.nullable(),
  sourceCurrency: CurrencyCode.nullable(),
  sourceAmount: MinorAmount.nullable(),
  fxRate: FxRate.nullable(),
  fxSource: FxSource.nullable(),
  counterpartyId: FinanceCounterpartyId.nullable(),
  itemRef: Text(140).nullable(),
  documentId: FinanceDocumentId.nullable(),
  bankLineId: FinanceBankLineId.nullable(),
});
export type FinanceLine = z.infer<typeof FinanceLine>;

export const FinanceEntry = z.object({
  id: FinanceEntryId,
  administrationId: FinanceAdministrationId,
  /** Gapless per administration. */
  number: z.number().int().min(1),
  entryDate: FinanceDate,
  kind: ProposalKind,
  description: Text(200),
  reversesEntryId: FinanceEntryId.nullable(),
  reversedByEntryId: FinanceEntryId.nullable(),
  /** The numbers of those two entries, so a list of one month names one in another. */
  reversesNumber: z.number().int().min(1).nullable().optional(),
  reversedByNumber: z.number().int().min(1).nullable().optional(),
  /** On a reversal: the owner's reason for it. */
  reason: Text(300).nullable().optional(),
  proposalId: FinanceProposalId.nullable(),
  importId: FinanceImportId.nullable(),
  createdAt: z.string(),
  lines: z.array(FinanceLine).min(2).max(500),
});
export type FinanceEntry = z.infer<typeof FinanceEntry>;

export const FinancePeriod = z.object({
  administrationId: FinanceAdministrationId,
  /** The month (`2027-01`). */
  period: PeriodKey,
  startsOn: FinanceDate,
  endsOn: FinanceDate,
  status: z.enum(['open', 'closed', 'reopened']),
  closedAt: z.string().nullable(),
  reopenedAt: z.string().nullable(),
  reason: Text(300).nullable(),
});
export type FinancePeriod = z.infer<typeof FinancePeriod>;

// ---------------------------------------------------------------------------------------------------------------
// Bank
// ---------------------------------------------------------------------------------------------------------------

export const FinanceBankStatement = z.object({
  id: FinanceStatementId,
  administrationId: FinanceAdministrationId,
  bankAccountId: FinanceBankAccountId,
  documentId: FinanceDocumentId,
  statementRef: Text(80),
  fromDate: FinanceDate,
  toDate: FinanceDate,
  openingBalance: MinorAmount,
  closingBalance: MinorAmount,
  currency: CurrencyCode,
  /** Whether the opening balance plus the statement's lines (as its file lists them) gives the closing balance. */
  balanced: z.boolean(),
  /** The lines stored with it. */
  lineCount: z.number().int().min(0),
  /** The lines its file listed: more than `lineCount` when an earlier, overlapping statement brought some of them. */
  linesInFile: z.number().int().min(0).nullable().optional(),
  /**
   * When its opening balance isn't the closing balance of the account's statement before it: the opening minus that
   * closing, and the last day of that statement. A statement in between is probably missing.
   */
  gap: z.object({ amount: MinorAmount, after: FinanceDate }).nullable().optional(),
  /**
   * Another statement of its account ends on the same day with other figures, and neither the bank's times nor their
   * balances say which ends last: which is the account's latest can't be told. Absent when it can.
   */
  orderUnknown: z.boolean().optional(),
  /**
   * Which of the account's statements comes before it can't be told: more than one ends on that day with other closing
   * balances, and neither the bank's times nor their balances say which ends last. No `gap` is said. Absent when it can.
   */
  beforeUnknown: z.boolean().optional(),
});
export type FinanceBankStatement = z.infer<typeof FinanceBankStatement>;

export const BankLineStatus = z.enum(['new', 'proposed', 'booked', 'ignored']);

/** Live note on a bank statement line (from the Finance guards minor). */
export const BankLineNote = z.discriminatedUnion('code', [
  z.object({
    code: z.literal('before_start'),
    canChangeStartDate: z.boolean(),
  }),
  z.object({ code: z.literal('closed_period') }),
  z.object({
    code: z.literal('settled_reference'),
    itemRef: Text(140),
  }),
  z.object({
    code: z.literal('batch_line'),
    transactionCount: z.number().int().min(2),
  }),
  // Release B bank-line notes (from FINANCE_FORMS_MINOR).
  z.object({
    code: z.literal('own_account_transfer'),
    bankAccountId: FinanceBankAccountId,
    bankAccountName: Text(80),
    hasStatements: z.boolean(),
  }),
  z.object({
    code: z.literal('transfer_already_booked'),
    bankAccountId: FinanceBankAccountId,
    bankAccountName: Text(80),
    entryNumber: z.number().int().min(1),
  }),
  z.object({
    code: z.literal('other_business_account'),
    administrationName: Name.max(60),
  }),
  z.object({
    code: z.literal('missing_transit_role'),
    skipped: z.boolean(),
  }),
]);
export type BankLineNote = z.infer<typeof BankLineNote>;

export const FinanceBankLine = z.object({
  id: FinanceBankLineId,
  administrationId: FinanceAdministrationId,
  bankAccountId: FinanceBankAccountId,
  statementId: FinanceStatementId,
  bookingDate: FinanceDate,
  valueDate: FinanceDate.nullable(),
  /** Positive is money in. */
  amount: MinorAmount,
  currency: CurrencyCode,
  counterpartyName: Text(200).nullable(),
  counterpartyIban: Iban.nullable(),
  description: Text(500),
  endToEndId: Text(80).nullable(),
  status: BankLineStatus,
  proposalId: FinanceProposalId.nullable(),
  /** Transactions held in a CAMT batch entry (`> 1` for a batch; null when single or unknown; from the Finance guards minor). */
  transactionCount: z.number().int().min(1).nullable().optional(),
  /** Live notes for this bank line (before first day, closed month, settled reference, batch; from the Finance guards minor). */
  notes: z.array(BankLineNote).optional(),
  /** Whether this line offers *Pays an invoice* (from the *Pays an invoice* minor; absent below it). */
  canPaysItem: z.boolean().optional(),
  /** When this line started waiting for an answer or approval (null before tracked; omitted below FINANCE_ANSWERS_MINOR). */
  waitingSince: z.string().nullable().optional(),
  /** Whether this line offers quick answers (omitted below FINANCE_ANSWERS_MINOR). */
  canAnswer: z.boolean().optional(),
  /** True when this line has an open `paid_by_other` question and can take *For my accountant* / *Decide later* (omitted below FINANCE_ANSWERS_MINOR). */
  paidByOtherAnswer: z.boolean().optional(),
});
export type FinanceBankLine = z.infer<typeof FinanceBankLine>;

/**
 * One open item offered in the *Pays an invoice* picker for a bank line (session minor 37): carries its remaining open
 * amount after pending drafts, what this line would apply, any greyed-out reservation holder and pre-tap warnings/notes.
 */
export const BankPayItemChoice = z.object({
  itemRef: Text(140),
  side: z.enum(['receivable', 'payable']),
  counterpartyId: FinanceCounterpartyId.nullable(),
  counterpartyName: Text(200).nullable(),
  invoiceNumber: Text(80).nullable(),
  dossierId: FinanceDossierId.nullable(),
  documentKind: DossierKind.nullable(),
  documentDate: FinanceDate.nullable(),
  entryDate: FinanceDate,
  dueDate: FinanceDate.nullable(),
  /** Open amount in the journal before pending drafts reserve, signed in the item's direction. */
  journalOpen: MinorAmount,
  /** Open amount remaining after pending drafts reserve (0 when taken in full), signed in the item's direction. */
  open: MinorAmount,
  /** Amount this bank line would apply to the item (0 when taken in full), signed in the item's direction. */
  applied: MinorAmount,
  /** Amount left on suspense if the line pays above `open` (0 otherwise), positive minor units. */
  overpayment: NonNegativeAmount,
  /** Distinct active opening documents sharing this item (`>= 2` shows `two_documents`). */
  documentCount: z.number().int().min(0),
  /** Non-null when pending drafts take this item in full: shown greyed and can't be picked. */
  takenByDraft: z
    .object({
      proposalId: FinanceProposalId,
      entryDate: FinanceDate,
    })
    .nullable(),
  /** Live `look` reasons the draft would carry if tapped. */
  lookReasons: z.array(DraftLookReason),
  /** Non-blocking notes that keep the draft `ready` (e.g. `unseen_account`). */
  readyNotes: z.array(DraftReadyNote),
});
export type BankPayItemChoice = z.infer<typeof BankPayItemChoice>;

// ---------------------------------------------------------------------------------------------------------------
// Reports
// ---------------------------------------------------------------------------------------------------------------

export const VatRubricRow = z.object({
  rubric: VatRubric,
  base: MinorAmount.nullable(),
  vat: MinorAmount.nullable(),
  /** As on the return: whole euros, turnover and VAT due rounded down, input VAT rounded up. */
  baseWhole: z.number().int().nullable(),
  vatWhole: z.number().int().nullable(),
  lineCount: z.number().int().min(0),
  /**
   * How much of the rubric Whombat works out from the books: `computed` (every case of it), `partial` (the common
   * cases; the rest shows up as lines to review), `not_covered` (Whombat leaves it to the owner and the accountant).
   */
  coverage: z.enum(['computed', 'partial', 'not_covered']).optional(),
});
export type VatRubricRow = z.infer<typeof VatRubricRow>;

export const VatReport = z.object({
  administrationId: FinanceAdministrationId,
  period: PeriodKey,
  from: FinanceDate,
  to: FinanceDate,
  rubrics: z.array(VatRubricRow),
  /**
   * Lines Whombat can't place in a rubric (`review` codes, a missing rate): the return isn't complete while any stay.
   * At most 500 at a time, in the journal's order: `toReviewNext` reads the ones after them.
   */
  toReview: z.array(z.object({ lineId: FinanceLineId, entryId: FinanceEntryId, reason: Text(40) })).max(500),
  /** How many lines there are to review in all, also those past this page. Absent from older servers. */
  toReviewCount: z.number().int().min(0).optional(),
  /** The cursor that reads the lines to review after this page; null when there are no more. */
  toReviewNext: z.string().min(1).max(512).nullable().optional(),
  /** Whether every month of the period is closed. */
  closed: z.boolean(),
  /** Incoming bank lines in this period not booked yet or on uncleared suspense (omitted below FINANCE_ANSWERS_MINOR). */
  incomingWaiting: z.number().int().min(0).optional(),
  /** Incoming bank lines in this period booked as private, current account or external own transfer (omitted below FINANCE_ANSWERS_MINOR). */
  incomingOtherAnswers: z.number().int().min(0).optional(),
  /** Dated VAT scheme covering this period (`standard`, `kor`, `exempt`, `changed`, or null while unconfirmed; omitted below FINANCE_VAT_SCHEME_MINOR). */
  vatScheme: VatPeriodScheme.nullable().optional(),
  /** A `changed` period's regular return and incidental VAT apart (only for such a period; omitted below FINANCE_VAT_SCHEME_MINOR). */
  split: VatReturnSplit.optional(),
});
export type VatReport = z.infer<typeof VatReport>;

export const FinanceDifference = z.object({
  id: FinanceDifferenceId,
  administrationId: FinanceAdministrationId,
  period: PeriodKey,
  scope: z.enum(['account', 'vat_rubric']),
  /** The account code or the rubric (`1a`); the turnover beside a rubric's VAT is `1a.base`. */
  key: Text(40),
  ours: MinorAmount,
  theirs: MinorAmount,
  status: z.enum(['open', 'explained']),
  explanation: Text(500).nullable(),
  explainedAt: z.string().nullable(),
});
export type FinanceDifference = z.infer<typeof FinanceDifference>;

export const ComparisonRow = z.object({
  scope: z.enum(['account', 'vat_rubric']),
  /** The account code, or the rubric (`1a`); the turnover beside a rubric's VAT is `1a.base`. */
  key: Text(40),
  /** Which of a VAT rubric's columns the row compares. */
  column: z.enum(['base', 'vat']).optional(),
  name: Text(200).nullable(),
  ours: MinorAmount,
  theirs: MinorAmount.nullable(),
  difference: MinorAmount,
  differenceId: FinanceDifferenceId.nullable(),
  status: z.enum(['same', 'open', 'explained', 'no_reference']),
  /** The owner's explanation of the difference and when it was given (kept when the difference opens again). */
  explanation: Text(500).nullable().optional(),
  explainedAt: z.string().nullable().optional(),
});
export type ComparisonRow = z.infer<typeof ComparisonRow>;

/** The import that stored one side of the accountant's figures for a period: its file, and when it stored them. */
export const ComparisonSource = z.object({
  importId: FinanceImportId,
  documentId: FinanceDocumentId,
  importedAt: z.string(),
});
export type ComparisonSource = z.infer<typeof ComparisonSource>;

export const FinanceComparison = z.object({
  administrationId: FinanceAdministrationId,
  period: PeriodKey,
  hasReference: z.object({ balances: z.boolean(), vat: z.boolean() }),
  /**
   * An import of the accountant's balances that has replaced part of the period's figures and isn't done (it runs, or
   * stopped or failed): nothing is compared until it is, so `rows` is empty.
   */
  waiting: z
    .object({ importId: FinanceImportId, status: z.enum(['running', 'failed']) })
    .nullable()
    .optional(),
  rows: z.array(ComparisonRow),
  /**
   * The lines the period's VAT return from the books still waits on (to review): while any stay, its figures can still
   * change, also where they match the accountant's now. Absent from older servers and while the comparison waits.
   */
  vatToReview: z.number().int().min(0).optional(),
  /**
   * The import that stored each side of the period's accountant's figures: null for a side with no figures, figures
   * typed in, or figures more than one import stored. Absent from older servers and while the comparison waits.
   */
  sources: z.object({ vat: ComparisonSource.nullable(), balances: ComparisonSource.nullable() }).optional(),
});
export type FinanceComparison = z.infer<typeof FinanceComparison>;

// ---------------------------------------------------------------------------------------------------------------
// To do and the overview's figures
// ---------------------------------------------------------------------------------------------------------------

/**
 * Where a To do item goes, by the effort it asks: `ready` is checked and balanced, one press books it; `choice` is
 * answered with one of two or three buttons in its row; `look` needs its page opened.
 */
export const TodoGroup = z.enum(['ready', 'choice', 'look']);
export type TodoGroup = z.infer<typeof TodoGroup>;

/** What a To do item is about. One item per subject: a question about a dossier hides the dossier's own item. */
export const TodoKind = z.enum([
  'question',
  'dossier',
  'bank_line',
  'draft',
  'difference',
  'overdue_invoice',
  'deadline',
  'item',
]);
export type TodoKind = z.infer<typeof TodoKind>;

export const FinanceTodoItem = z.object({
  /** Stable per subject (`q:<question>`, `d:<dossier>`, `b:<bank line>`, `p:<proposal>`, `f:<difference>`, `o:<overdue>`, `l:<deadline>`, `i:<dossier>`). */
  key: Text(80),
  group: TodoGroup,
  kind: TodoKind,
  administrationId: FinanceAdministrationId.nullable(),
  /** The day it is about (the invoice's, the bank line's, the draft's, the due date), for its order and its row. */
  date: FinanceDate.nullable(),
  question: FinanceQuestion.nullable(),
  dossier: FinanceDossierSummary.nullable(),
  bankLine: FinanceBankLine.nullable(),
  /** The draft one press books (`ready`), or the draft that waits on a problem (`look`). */
  proposal: FinanceProposal.nullable(),
  difference: FinanceDifference.nullable(),
  /** A dossier's: whether every check of its fields passes. Null for anything else. */
  checksOk: z.boolean().nullable(),
  /** `choose_administration`: the business the evidence leans to, a hint only; null when it leans to none. */
  suggestedAdministrationId: FinanceAdministrationId.nullable(),
  /** `possible_duplicate`: the dossier it may be a copy of. */
  duplicateOf: FinanceDossierSummary.nullable(),
  /**
   * The other half Whombat sees, when there is exactly one: for a bank line, the invoice it pays that isn't booked yet
   * (it has a question, or waits to be checked); for a dossier, the payment that waits for it.
   */
  related: z
    .object({ dossier: FinanceDossierSummary.nullable(), bankLine: FinanceBankLine.nullable() })
    .nullable(),
  /** The draft's main account (code and name), so To do names it without loading charts (from the Finance guards minor). */
  draftAccount: z.object({ code: AccountCode, name: Name }).nullable().optional(),
  /** Unpaid sales invoice past its term (omitted below FINANCE_DEADLINES_MINOR). */
  overdueInvoice: FinanceOverdueInvoice.nullable().optional(),
  /** Upcoming or overdue tax, KVK or handover deadline (omitted below FINANCE_DEADLINES_MINOR). */
  deadline: FinanceDeadlineReminder.nullable().optional(),
  /** Kind `item`: the open receipt or invoice the bank shows no payment of (from FINANCE_RECEIPTS_MINOR). */
  itemAsk: FinanceItemAsk.optional(),
  /**
   * A document draft's payments that wait only for it to be booked: *Book all* books each right after it, wherever it is
   * listed (from FINANCE_RECEIPTS_MINOR).
   */
  bookAfter: z
    .array(z.object({ id: FinanceProposalId, version: z.number().int().min(1), description: Text(200) }))
    .max(20)
    .optional(),
});
export type FinanceTodoItem = z.infer<typeof FinanceTodoItem>;

/** How many To do items each group holds, and the documents still being read (not To do yet). */
export const FinanceTodoCounts = z.object({
  ready: z.number().int().min(0),
  choice: z.number().int().min(0),
  look: z.number().int().min(0),
  reading: z.number().int().min(0),
});
export type FinanceTodoCounts = z.infer<typeof FinanceTodoCounts>;

/** A business setup strip shown at the top of To do while form, VAT filing or strip roles still wait (from FINANCE_FORMS_MINOR). */
export const FinanceTodoStrip = z.object({
  administrationId: FinanceAdministrationId,
  name: Name.max(60),
  /** Needs formKind and/or vatFiling confirmed. */
  needsForm: z.boolean(),
  /** Pending drafts of this business held in `look` because `vatFiling` isn't confirmed yet. */
  vatHeldCount: z.number().int().min(0),
  /** Roles from `stripRolesFor(formKind)` that are neither set on an account nor skipped (empty while `needsForm`). */
  missingRoles: z.array(AccountRole).max(20),
  /** Whether the release gate permits writing release B's new roles. */
  rolesReady: z.boolean(),
  /** Asset account codes holding posted VAT-coded lines (cannot take transit/vat_settlement/current_account). */
  vatBlockedCodes: z.array(AccountCode).max(200),
  /** Account codes a bank account books on (cannot take non-bank roles). */
  bankMappedCodes: z.array(AccountCode).max(200),
  /** Non-zero posted balance on code `0700` to name for the accountant when confirming an eenmanszaak, if any. */
  balance0700: MinorAmount.nullable().optional(),
  /**
   * Whether a purchase is booked already, so a first KOR or exempt answer asks from which day it counts (while VAT filing
   * waits; omitted below FINANCE_VAT_SCHEME_MINOR).
   */
  purchasePosted: z.boolean().optional(),
});
export type FinanceTodoStrip = z.infer<typeof FinanceTodoStrip>;

/** A non-zero balance left behind on an account when `current_account`, `vat_settlement` or `transit` moved off it. */
export const FinanceLeftBehindBalance = z.object({
  role: AccountRole,
  accountCode: AccountCode,
  accountName: Name,
  balance: MinorAmount,
});
export type FinanceLeftBehindBalance = z.infer<typeof FinanceLeftBehindBalance>;

/** Money owed on a day: the open amount, how many invoices and how many parties. */
export const FinanceOwed = z.object({
  amount: MinorAmount,
  invoices: z.number().int().min(0),
  counterparties: z.number().int().min(0),
});
export type FinanceOwed = z.infer<typeof FinanceOwed>;

/**
 * How one business is doing, from its own books: the money in the bank, the result so far this year, the VAT of the
 * current period and what is owed both ways. Amounts in the books' currency.
 */
export const FinanceBusinessFigures = z.object({
  administrationId: FinanceAdministrationId,
  currency: CurrencyCode,
  /** Null: the business has no bank account yet. */
  bank: z
    .object({
      /** Each bank account's latest closing balance added up, or the books' balance for one without a statement. */
      amount: MinorAmount,
      /** The earliest of those statements' last days; null when no statement is in yet (the books' balance today). */
      at: FinanceDate.nullable(),
      /** The bank accounts added up (only those in the books' currency). */
      accounts: z.number().int().min(0),
      /** What the latest statements leave unexplained after the one before (a statement is missing); null if none. */
      unexplained: MinorAmount.nullable(),
    })
    .nullable(),
  /** Revenue minus expenses from the fiscal year's first day through today (or through the books' last entry). */
  result: z.object({
    from: FinanceDate,
    to: FinanceDate,
    amount: MinorAmount,
    /** The same days a year earlier; null when the books don't go back that far. */
    lastYear: MinorAmount.nullable(),
    /** Fiscal-year bank lines on uncleared suspense or not booked yet (omitted below FINANCE_ANSWERS_MINOR). */
    waitingPayments: z.number().int().min(0).optional(),
    /** True for a BV before any posted corporate-tax expense on account 9000 in the fiscal year (omitted below FINANCE_ANSWERS_MINOR). */
    beforeCorporateTax: z.boolean().optional(),
  }),
  /** The VAT period that holds today (the books' first day for a business set up ahead of it). Null for books not kept in euros, or businesses that don't file returns (and fiscal unity below FINANCE_FORMS_MINOR). */
  vat: z
    .object({
      period: PeriodKey,
      /** VAT to pay so far (box 5g, in cents); negative is VAT to claim back. */
      amount: MinorAmount,
      /** The last day to file and pay; omitted for a business in a fiscal unity. */
      due: FinanceDate.optional(),
      /** Lines the return still waits on. */
      toReview: z.number().int().min(0),
      /** Incoming bank lines in this VAT period not booked yet or on uncleared suspense (omitted below FINANCE_ANSWERS_MINOR). */
      incomingWaiting: z.number().int().min(0).optional(),
      /** Incoming bank lines in this VAT period booked as private, current account or external own transfer (omitted below FINANCE_ANSWERS_MINOR). */
      incomingOtherAnswers: z.number().int().min(0).optional(),
      /** Dated VAT scheme covering this VAT period (`standard`, `kor`, `exempt`, `changed`, or null while unconfirmed; omitted below FINANCE_VAT_SCHEME_MINOR). */
      scheme: VatPeriodScheme.nullable().optional(),
      /** Input VAT deducted in a `kor` or `exempt` period (rubric 5b), so its figure isn't read as an incidental return when bookings deduct VAT (only for such a period; omitted below FINANCE_VAT_SCHEME_MINOR). */
      inputVat: MinorAmount.optional(),
      /** A `changed` period's regular return and incidental VAT apart, so `amount` (all of its 5g) isn't shown as what is due by `due` (omitted below FINANCE_VAT_SCHEME_MINOR). */
      split: VatReturnSplit.optional(),
    })
    .nullable(),
  /** Owed to the business (receivables) today. */
  receivable: FinanceOwed,
  /** The business owes (payables) today. */
  payable: FinanceOwed,
  /** VAT thresholds near or above their limit (omitted below FINANCE_ICP_MINOR or when none apply). */
  thresholds: z.array(OverviewThresholdNote).max(10).optional(),
  /** Count of unpaid sales invoices past their due date today (omitted below FINANCE_DEADLINES_MINOR). */
  overdueSalesCount: z.number().int().min(0).optional(),
  /** Next upcoming or overdue tax, KVK or handover date (omitted below FINANCE_DEADLINES_MINOR). */
  nextDeadline: FinanceDeadlineSummary.nullable().optional(),
});
export type FinanceBusinessFigures = z.infer<typeof FinanceBusinessFigures>;

// ---------------------------------------------------------------------------------------------------------------
// Limits
// ---------------------------------------------------------------------------------------------------------------

/** The largest file the finance archive takes (an invoice, a statement, an audit file). */
export const FINANCE_DOCUMENT_MAX_BYTES = 50 * 1024 * 1024;
/** Administrations on one Whombat. */
export const FINANCE_ADMINISTRATIONS_MAX = 50;
/** Rows a list answers at once. */
export const FINANCE_LIST_MAX = 200;
