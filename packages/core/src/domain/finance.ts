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
import { isKnownCurrency } from '../finance/money.js';
import { idSchema } from '../ids.js';

// ---------------------------------------------------------------------------------------------------------------
// Ids
// ---------------------------------------------------------------------------------------------------------------

export const FinanceAdministrationId = idSchema('fad');
export const FinanceAccountId = idSchema('fac');
export const FinanceBankAccountId = idSchema('fbk');
export const FinanceCounterpartyId = idSchema('fcp');
export const FinanceDocumentId = idSchema('fdc');
export const FinanceDossierId = idSchema('fds');
export const FinanceQuestionId = idSchema('fqs');
export const FinanceProposalId = idSchema('fpp');
export const FinancePostingId = idSchema('fps');
export const FinanceEntryId = idSchema('fen');
export const FinanceLineId = idSchema('fln');
export const FinanceStatementId = idSchema('fsm');
export const FinanceBankLineId = idSchema('fbn');
export const FinanceImportId = idSchema('fim');
export const FinanceDifferenceId = idSchema('fdf');
export const FinancePayrollRunId = idSchema('fpr');
export const FinanceMailSourceId = idSchema('fml');

// ---------------------------------------------------------------------------------------------------------------
// Values
// ---------------------------------------------------------------------------------------------------------------

/** An amount in the currency's minor unit (cents for EUR), signed where the field says so. */
export const MinorAmount = z.number().int().safe();
export type MinorAmount = z.infer<typeof MinorAmount>;

/** An amount that is never negative (a debit or a credit on a line). */
export const NonNegativeAmount = MinorAmount.min(0);

/** ISO 4217 currency code. */
export const CurrencyCode = z.string().regex(/^[A-Z]{3}$/);
export type CurrencyCode = z.infer<typeof CurrencyCode>;

/**
 * A currency whose decimals Whombat knows (`CURRENCY_EXPONENTS`): what a person may set for books or a bank account.
 * Amounts are read and shown with a currency's own decimals, so a code without known decimals can't hold money.
 */
export const KnownCurrencyCode = CurrencyCode.refine(isKnownCurrency, 'unknown currency');

/** ISO 3166-1 alpha-2 country code. */
export const CountryCode = z.string().regex(/^[A-Z]{2}$/);

/** A calendar date, `YYYY-MM-DD`. */
export const FinanceDate = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/);
export type FinanceDate = z.infer<typeof FinanceDate>;

/** A month (`2027-01`), a quarter (`2027-Q1`) or a year (`2027`). */
export const PeriodKey = z.string().regex(/^\d{4}(-(0[1-9]|1[0-2]|Q[1-4]))?$/);
export type PeriodKey = z.infer<typeof PeriodKey>;

/** An exchange rate as a decimal string (base currency per unit of the source currency), up to 10 decimals. */
export const FxRate = z.string().regex(/^\d{1,9}(\.\d{1,10})?$/);

/** Where an exchange rate came from; a rate is never fetched again later. */
export const FxSource = z.enum(['document', 'bank', 'manual', 'ecb']);

/** A VAT percentage as written (`21`, `9`, `0`, `5.5`). */
export const VatRate = z.string().regex(/^\d{1,2}(\.\d{1,2})?$/);

/** The owner's IBAN or a counterparty's, upper case without spaces. */
export const Iban = z.string().regex(/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/);

const Name = z.string().trim().min(1).max(200);
const Text = (max: number) => z.string().max(max);

// ---------------------------------------------------------------------------------------------------------------
// The module
// ---------------------------------------------------------------------------------------------------------------

/** How often VAT is filed for an administration. */
export const VatPeriod = z.enum(['month', 'quarter', 'year']);
export type VatPeriod = z.infer<typeof VatPeriod>;

/** Who files the official returns for an administration while Whombat keeps its books in shadow. */
export const OfficialFiler = z.enum(['accountant', 'whombat', 'other']);
export type OfficialFiler = z.infer<typeof OfficialFiler>;

/**
 * Which books are the official ones. Only Whombat's own ledger exists today; an outside package (a later variant
 * with its connection) will post through the same ledger port. An older app skips an administration whose variant it
 * doesn't know (tolerant decoding).
 */
export const LedgerOfRecord = z.discriminatedUnion('kind', [z.object({ kind: z.literal('whombat') })]);
export type LedgerOfRecord = z.infer<typeof LedgerOfRecord>;

/** A name an entity had until a date, so an invoice to its old name still finds it. */
export const FormerName = z.object({ name: Name, until: FinanceDate });

export const PostalAddress = z.object({
  street: Text(200).nullable(),
  postcode: Text(20).nullable(),
  city: Text(100).nullable(),
  country: CountryCode.nullable(),
});
export type PostalAddress = z.infer<typeof PostalAddress>;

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
   * The chart template its accounts started from (`nl_small_business`), or null when the chart started empty or the
   * box doesn't know. Free text, so an app knows a template a newer box adds by its code.
   */
  chartTemplate: Text(40).nullable().optional(),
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
]);
export type AccountRole = z.infer<typeof AccountRole>;

export const AccountCode = z.string().regex(/^[A-Za-z0-9._-]{1,20}$/);

export const FinanceAccount = z.object({
  id: FinanceAccountId,
  administrationId: FinanceAdministrationId,
  code: AccountCode,
  name: Name,
  type: AccountType,
  /** The Dutch reference chart's code (RGS), when the owner or an import set it. */
  rgsCode: Text(40).nullable(),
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
 * `dossier_not_ready`, `own_account_line`) also mean approval would refuse the draft now, while the rest are `look`
 * notes where explicit *Book* posts and *Book all* skips with `needs_look`.
 */
export const DraftLookReason = z.discriminatedUnion('code', [
  z.object({
    code: z.literal('item_not_in_books'),
    itemRef: Text(140),
    side: z.enum(['receivable', 'payable']),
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
  /** Live `look` reasons for a draft, refusal reasons first (from the Finance guards minor). */
  lookReasons: z.array(DraftLookReason).optional(),
  /** Non-blocking notes on a draft that keep it `ready` (from the *Pays an invoice* minor). */
  readyNotes: z.array(DraftReadyNote).optional(),
  /** Whether approval would refuse this draft right now (from the Finance guards minor). */
  refuses: z.boolean().optional(),
  /** Display facts for open items named on this draft's receivables/payables lines (from the Finance guards minor). */
  items: z.array(ProposalItemInfo).optional(),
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

// ---------------------------------------------------------------------------------------------------------------
// Reports
// ---------------------------------------------------------------------------------------------------------------

export const TrialBalanceRow = z.object({
  accountId: FinanceAccountId,
  code: AccountCode,
  name: Name,
  type: AccountType,
  rgsCode: Text(40).nullable(),
  opening: MinorAmount,
  debit: NonNegativeAmount,
  credit: NonNegativeAmount,
  closing: MinorAmount,
});
export type TrialBalanceRow = z.infer<typeof TrialBalanceRow>;

export const TrialBalance = z.object({
  administrationId: FinanceAdministrationId,
  from: FinanceDate,
  to: FinanceDate,
  rows: z.array(TrialBalanceRow),
  totals: z.object({ debit: NonNegativeAmount, credit: NonNegativeAmount }),
});
export type TrialBalance = z.infer<typeof TrialBalance>;

export const LedgerRow = z.object({
  entryId: FinanceEntryId,
  entryNumber: z.number().int().min(1),
  entryDate: FinanceDate,
  lineId: FinanceLineId,
  description: Text(200),
  debit: NonNegativeAmount,
  credit: NonNegativeAmount,
  balance: MinorAmount,
  documentId: FinanceDocumentId.nullable(),
  dossierId: FinanceDossierId.nullable(),
  bankLineId: FinanceBankLineId.nullable(),
});
export type LedgerRow = z.infer<typeof LedgerRow>;

export const OpenItem = z.object({
  /** `<counterpartyId>:<invoiceNumber>` or `<counterpartyId>:~<dossierId>` for numberless / secondary cross-kind items. */
  itemRef: Text(140),
  side: z.enum(['receivable', 'payable']),
  counterpartyId: FinanceCounterpartyId.nullable(),
  counterpartyName: Text(200).nullable(),
  invoiceNumber: Text(80).nullable(),
  entryDate: FinanceDate,
  original: MinorAmount,
  open: MinorAmount,
  dossierId: FinanceDossierId.nullable(),
  /** The day it is due, from its invoice (the dossier's fields), when there is one. */
  dueDate: FinanceDate.nullable().optional(),
  /**
   * The kind of the document the item came from (`receipt`, `purchase_invoice`, …), when there is one.
   * Items with `documentKind === 'receipt'` are kept apart as receipts without a payment yet rather than unpaid bills.
   */
  documentKind: DossierKind.nullable().optional(),
  /** The date on that document (the dossier's `issueDate`), when there is one. */
  documentDate: FinanceDate.nullable().optional(),
});
export type OpenItem = z.infer<typeof OpenItem>;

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
export const TodoKind = z.enum(['question', 'dossier', 'bank_line', 'draft', 'difference']);
export type TodoKind = z.infer<typeof TodoKind>;

export const FinanceTodoItem = z.object({
  /** Stable per subject (`q:<question>`, `d:<dossier>`, `b:<bank line>`, `p:<proposal>`, `f:<difference>`). */
  key: Text(80),
  group: TodoGroup,
  kind: TodoKind,
  administrationId: FinanceAdministrationId.nullable(),
  /** The day it is about (the invoice's, the bank line's, the draft's), for its order and its row. */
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
  }),
  /** The VAT period that holds today. Null for books not kept in euros. */
  vat: z
    .object({
      period: PeriodKey,
      /** VAT to pay so far (box 5g, in cents); negative is VAT to claim back. */
      amount: MinorAmount,
      /** The last day to file and pay. */
      due: FinanceDate,
      /** Lines the return still waits on. */
      toReview: z.number().int().min(0),
    })
    .nullable(),
  /** Owed to the business (receivables) today. */
  receivable: FinanceOwed,
  /** The business owes (payables) today. */
  payable: FinanceOwed,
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
