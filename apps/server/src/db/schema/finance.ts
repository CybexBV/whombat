/**
 * Whombat Finance (docs/architecture/finance.md, docs/decisions/finance.md): the owner's books, one administration per
 * legal entity, the original documents they rest on, the journal, the bank, imports and mail intake. Changed only
 * through the commit pipeline.
 *
 * What only SQL says (migration `0062_finance`): the journal (`finance_entries`, `finance_lines`) refuses UPDATE,
 * DELETE and TRUNCATE; a deferred constraint trigger refuses an entry whose lines don't balance or that has fewer than
 * two lines; a trigger refuses an entry (or a line of one) dated in a closed month. The ledger checks the same first,
 * so a person sees a reason instead of a database error; the database is there for any path that forgets.
 *
 * Amounts are integer minor units (cents for the euro) in `bigint`; dates of the books are `date`; rates are decimal
 * strings. The journal's rows have no cascading keys: nothing removes a burrow's books by removing something else.
 */
import type {
  AgentProvider,
  DossierProblem,
  DraftOrigin,
  FieldCheck,
  FieldEvidence,
  FinanceAiModelWhere,
  FinanceAiReadingSetting,
  FinanceAiReadProblem,
  FinanceAiReadState,
  FinanceReceiptFacts,
  FinanceRouting,
  ImportPreview,
  ImportProblem,
  InvoiceFields,
  JsonObject,
  LedgerOfRecord,
  PostalAddress,
  ProposalLine,
  RevenueKind,
  SupplierChoiceKey,
  VatCode,
  VatManualFigure,
  VatRubricRow,
  VatScheme,
  YearEndAnswers,
} from '@whombat/core/domain';
import { sql } from 'drizzle-orm';
import {
  bigint,
  bigserial,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import { ts } from './common';
import { principals } from './principals';
import { burrows } from './tenancy';

const burrowId = () =>
  text('burrow_id')
    .notNull()
    .references(() => burrows.id, { onDelete: 'cascade' });

/** For the journal: a burrow with books is never removed by a cascade. */
const keptBurrowId = () =>
  text('burrow_id')
    .notNull()
    .references(() => burrows.id);

const day = (name: string) => date(name, { mode: 'string' });
const amount = (name: string) => bigint(name, { mode: 'number' });

// ---------------------------------------------------------------------------------------------------------------
// The module and the administrations
// ---------------------------------------------------------------------------------------------------------------

/** The switch: Finance is off until the owner turns it on. No row means off. */
export const financeModule = pgTable('finance_module', {
  burrowId: text('burrow_id')
    .primaryKey()
    .references(() => burrows.id, { onDelete: 'cascade' }),
  enabled: boolean('enabled').notNull().default(false),
  changedAt: ts('changed_at').notNull(),
  changedBy: text('changed_by').references(() => principals.id, { onDelete: 'set null' }),
  /**
   * Whether this box is in the bank link's pilot (the owner's own Ponto integration until Ponto Connect): only then
   * does Settings offer a new link. Support turns it on through the runtime's root socket; links already made keep
   * reading either way.
   */
  bankLinkPilot: boolean('bank_link_pilot').notNull().default(false),
});

/** The books of one legal entity, with the entity's facts. */
export const financeAdministrations = pgTable(
  'finance_administrations',
  {
    id: text('id').primaryKey(),
    burrowId: burrowId(),
    /** A short label people use (“Holding”). */
    name: text('name').notNull(),
    legalName: text('legal_name').notNull(),
    legalForm: text('legal_form'),
    country: text('country').notNull(),
    registrationId: text('registration_id'),
    vatId: text('vat_id'),
    vatTaxNumber: text('vat_tax_number'),
    tradeNames: jsonb('trade_names').$type<string[]>().notNull().default([]),
    addresses: jsonb('addresses').$type<PostalAddress[]>().notNull().default([]),
    /** Whether an invoice sent to one of its addresses is its own without naming it (the owner turns it on). */
    matchByAddress: boolean('match_by_address').notNull().default(false),
    formerNames: jsonb('former_names').$type<{ name: string; until: string }[]>().notNull().default([]),
    baseCurrency: text('base_currency').notNull().default('EUR'),
    fiscalYearStartMonth: integer('fiscal_year_start_month').notNull().default(1),
    startDate: day('start_date').notNull(),
    /** Last day this business trades in Whombat; null while active. */
    endedOn: day('ended_on'),
    vatPeriod: text('vat_period').$type<'month' | 'quarter' | 'year'>().notNull(),
    ledgerOfRecord: jsonb('ledger_of_record').$type<LedgerOfRecord>().notNull().default({ kind: 'whombat' }),
    officialFiler: text('official_filer').$type<'accountant' | 'whombat' | 'other'>().notNull(),
    officialFilerNote: text('official_filer_note'),
    /** The chart template its accounts started from; null when the chart started empty (or before this was kept). */
    chartTemplate: text('chart_template'),
    /** Legal form confirmed by the owner (`bv`, `eenmanszaak`, `other`); null until confirmed. */
    formKind: text('form_kind').$type<'bv' | 'eenmanszaak' | 'other'>(),
    /** How this business files VAT returns; null until confirmed. */
    vatFiling: text('vat_filing').$type<'returns' | 'mixed' | 'unity' | 'kor' | 'exempt'>(),
    /** Whether the tax office lets this business count VAT by payment date (kasstelsel); null until set. */
    vatCashScheme: boolean('vat_cash_scheme'),
    /** Roles the owner skipped on the chart setup strip; null until set. */
    skippedRoles: jsonb('skipped_roles').$type<string[]>(),
    /**
     * When the purchase drafts an older release left were made again for the dated VAT schemes, once; null until then.
     * Kept apart from the stored periods, which a Settings save can write before that ran.
     */
    vatSchemesCaughtUpAt: ts('vat_schemes_caught_up_at'),
    /** Per-business opt-in AI reading for receipt photos and unreadable PDFs; null means off. */
    aiReading: jsonb('ai_reading').$type<FinanceAiReadingSetting>(),
    /** ICP filing cadence (`month`, `quarter`, `year`); null uses quarterly until changed or €50,000 goods forces monthly. */
    icpPeriod: text('icp_period').$type<'month' | 'quarter' | 'year'>(),
    /** Whether the Belastingdienst granted a written permit for yearly Opgaaf ICP; null treated as false. */
    icpYearlyPermit: boolean('icp_yearly_permit'),
    /** The filing date named on the yearly ICP permit (`YYYY-MM-DD`); null until entered. */
    icpYearlyPermitDue: day('icp_yearly_permit_due'),
    /** Whether this business takes part in the EU-wide small-business VAT scheme (EU-KOR, since 1 Jan 2025); null treated as false. */
    euKor: boolean('eu_kor'),
    /** Other EU member states in which this business applies EU-KOR (ISO codes, excluding `NL`); null treated as []. */
    euKorCountries: jsonb('eu_kor_countries').$type<string[]>(),
    /** Whether this business charges the customer's country's VAT on goods sent to private customers elsewhere in the EU. */
    distanceSalesForeignVat: boolean('distance_sales_foreign_vat'),
    /** Whether it chose that below €10,000 (a choice that lasts at least two years). */
    distanceSalesOptedForeign: boolean('distance_sales_opted_foreign'),
    /**
     * The day KOR ended from the sale that passed €20,000 (End KOR), kept even when no KOR day is left before it: sales
     * without VAT from it on, in its year and the next, need VAT. Null when KOR never ended that way.
     */
    korEndedOn: day('kor_ended_on'),
    status: text('status').$type<'active'>().notNull().default('active'),
    /** Goes up with every change to the administration or its chart of accounts. */
    version: integer('version').notNull().default(1),
    createdAt: ts('created_at').notNull(),
    updatedAt: ts('updated_at').notNull(),
  },
  (t) => [
    uniqueIndex('finance_administrations_name_idx').on(t.burrowId, t.name),
    check('finance_administrations_fiscal_month', sql`${t.fiscalYearStartMonth} between 1 and 12`),
  ],
);

/** One change to settings that affect bookings (VAT period, VAT ids, the chart), with the day it counts from. */
export const financeAdminChanges = pgTable(
  'finance_admin_changes',
  {
    id: text('id').primaryKey(),
    burrowId: burrowId(),
    adminId: text('admin_id')
      .notNull()
      .references(() => financeAdministrations.id),
    /** The administration's version this change made. */
    version: integer('version').notNull(),
    effectiveFrom: day('effective_from'),
    /** Field → `{ from, to }`. */
    changed: jsonb('changed').$type<JsonObject>().notNull(),
    at: ts('at').notNull(),
    by: text('by').references(() => principals.id, { onDelete: 'set null' }),
  },
  (t) => [index('finance_admin_changes_admin_idx').on(t.adminId, t.version)],
);

export const financeAccounts = pgTable(
  'finance_accounts',
  {
    id: text('id').primaryKey(),
    burrowId: burrowId(),
    adminId: text('admin_id')
      .notNull()
      .references(() => financeAdministrations.id),
    code: text('code').notNull(),
    name: text('name').notNull(),
    type: text('type').$type<'asset' | 'liability' | 'equity' | 'revenue' | 'expense'>().notNull(),
    rgsCode: text('rgs_code'),
    /** What a revenue account holds, as the owner said (goods, services, rent, …); null when not said. */
    revenueKind: text('revenue_kind').$type<RevenueKind>(),
    defaultVatCode: text('default_vat_code').$type<VatCode>(),
    role: text('role'),
    activeFrom: day('active_from'),
    activeUntil: day('active_until'),
    createdAt: ts('created_at').notNull(),
    updatedAt: ts('updated_at').notNull(),
  },
  (t) => [
    uniqueIndex('finance_accounts_code_idx').on(t.adminId, t.code),
    // One account per role, except that a business can have several bank accounts.
    uniqueIndex('finance_accounts_role_idx')
      .on(t.adminId, t.role)
      .where(sql`${t.role} is not null and ${t.role} <> 'bank'`),
  ],
);

export const financeBankAccounts = pgTable(
  'finance_bank_accounts',
  {
    id: text('id').primaryKey(),
    burrowId: burrowId(),
    adminId: text('admin_id')
      .notNull()
      .references(() => financeAdministrations.id),
    iban: text('iban').notNull(),
    name: text('name').notNull(),
    currency: text('currency').notNull().default('EUR'),
    /** The ledger account its lines are booked on. */
    accountId: text('account_id')
      .notNull()
      .references(() => financeAccounts.id),
    createdAt: ts('created_at').notNull(),
    updatedAt: ts('updated_at').notNull(),
  },
  // An IBAN belongs to one administration.
  (t) => [uniqueIndex('finance_bank_accounts_iban_idx').on(t.burrowId, t.iban)],
);

/** Suppliers and customers, shared by the burrow's administrations (one supplier can bill several). */
/** The owner's choice on a supplier's card in one business, and what it set (`finance_counterparties.supplier_choice`). */
export interface SupplierChoiceRecord {
  choice: SupplierChoiceKey;
  /** The account it books on; null for *Let my accountant decide*, which books on the suspense account. */
  accountCode: string | null;
  /** The VAT it teaches (null: each invoice keeps its own) and the reverse-charge rate with it. */
  vatCode: VatCode | null;
  reverseChargeRate: string | null;
  /** When the owner chose it (ISO time): something booked with it after that makes it the books' own. */
  at: string;
}

export const financeCounterparties = pgTable(
  'finance_counterparties',
  {
    id: text('id').primaryKey(),
    burrowId: burrowId(),
    name: text('name').notNull(),
    /** The name as compared: lower case, legal-form words and punctuation left out (`normalizeCounterpartyName`). */
    nameNorm: text('name_norm').notNull(),
    vatId: text('vat_id'),
    registrationId: text('registration_id'),
    ibans: jsonb('ibans').$type<string[]>().notNull().default([]),
    country: text('country'),
    /** Administration id → the account code its bookings usually go to. */
    defaultAccountCode: jsonb('default_account_code').$type<Record<string, string>>().notNull().default({}),
    /** Administration id → the VAT code its bookings usually have. */
    defaultVatCode: jsonb('default_vat_code').$type<Record<string, VatCode>>().notNull().default({}),
    /**
     * Administration id → the Dutch rate (`21`, `9`) it charges itself under reverse charge, kept beside a
     * reverse-charge `defaultVatCode` there: an invoice that shows none (0%) drafts at that rate.
     */
    defaultVatRate: jsonb('default_vat_rate').$type<Record<string, string>>().notNull().default({}),
    /**
     * Administration id → the owner's choice on its supplier card there (what its invoices are for), which drafts its
     * invoices and credit notes and can be changed on the card until something is booked with it.
     */
    supplierChoice: jsonb('supplier_choice')
      .$type<Record<string, SupplierChoiceRecord>>()
      .notNull()
      .default({}),
    /**
     * When the owner said an invoice of theirs is private: Finance leaves alone the next ones from them by mail that name
     * none of the owner's businesses. The owner's reopen of that invoice clears it.
     */
    privateAt: ts('private_at'),
    createdAt: ts('created_at').notNull(),
    updatedAt: ts('updated_at').notNull(),
  },
  (t) => [
    index('finance_counterparties_vat_idx').on(t.burrowId, t.vatId).where(sql`${t.vatId} is not null`),
    index('finance_counterparties_registration_idx')
      .on(t.burrowId, t.registrationId)
      .where(sql`${t.registrationId} is not null`),
    index('finance_counterparties_name_idx').on(t.burrowId, t.nameNorm),
    index('finance_counterparties_ibans_idx').using('gin', t.ibans.op('jsonb_path_ops')),
  ],
);

// ---------------------------------------------------------------------------------------------------------------
// Documents and dossiers
// ---------------------------------------------------------------------------------------------------------------

/** An original file in the finance archive (`$WHOMBAT_HOME/finance/`). Whombat never deletes one. */
export const financeDocuments = pgTable(
  'finance_documents',
  {
    id: text('id').primaryKey(),
    burrowId: keptBurrowId(),
    sha256: text('sha256').notNull(),
    size: bigint('size', { mode: 'number' }).notNull(),
    mediaType: text('media_type').notNull(),
    originalName: text('original_name').notNull(),
    /** Its place under the archive's folder (`sha256/ab/cd/<sha>`), never a path a request chose. */
    path: text('path').notNull(),
    firstSource: text('first_source').$type<'upload' | 'mail' | 'import'>().notNull(),
    receivedAt: ts('received_at').notNull(),
    textExtracted: boolean('text_extracted').notNull().default(false),
    pageCount: integer('page_count'),
    createdAt: ts('created_at').notNull(),
    updatedAt: ts('updated_at').notNull(),
  },
  (t) => [
    uniqueIndex('finance_documents_sha_idx').on(t.burrowId, t.sha256),
    index('finance_documents_received_idx').on(t.burrowId, t.receivedAt),
  ],
);

/** Every place a document came from: the same bytes by mail and by upload are one document with two sources. */
export const financeDocumentSources = pgTable(
  'finance_document_sources',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    burrowId: keptBurrowId(),
    documentId: text('document_id')
      .notNull()
      .references(() => financeDocuments.id),
    source: text('source').$type<'upload' | 'mail' | 'import'>().notNull(),
    /** Where exactly: the upload, the connection and message, the import; ids and the file's name. */
    sourceRef: jsonb('source_ref').$type<JsonObject>().notNull().default({}),
    seenAt: ts('seen_at').notNull(),
  },
  (t) => [index('finance_document_sources_document_idx').on(t.documentId, t.seenAt)],
);

/** The text Whombat read from a document, page by page (what `finance.documentsContent` answers). */
export const financeDocumentPages = pgTable(
  'finance_document_pages',
  {
    burrowId: burrowId(),
    documentId: text('document_id')
      .notNull()
      .references(() => financeDocuments.id),
    page: integer('page').notNull(),
    text: text('text').notNull(),
    createdAt: ts('created_at').notNull(),
  },
  (t) => [primaryKey({ name: 'finance_document_pages_pk', columns: [t.documentId, t.page] })],
);

/** A document upload in flight: reserved by `finance.documentsUpload`, filled over the session, then archived. */
export const financeUploads = pgTable(
  'finance_uploads',
  {
    id: text('id').primaryKey(),
    burrowId: burrowId(),
    personId: text('person_id')
      .notNull()
      .references(() => principals.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    size: bigint('size', { mode: 'number' }).notNull(),
    /** The hash the app said, if it said one; the box hashes what arrives either way. */
    sha256: text('sha256'),
    /** The administration the person uploaded it in, as a hint for routing. */
    adminId: text('admin_id').references(() => financeAdministrations.id),
    purpose: text('purpose').$type<'dossier' | 'import' | 'keep' | 'receipt'>().notNull(),
    status: text('status').$type<'uploading' | 'stored'>().notNull().default('uploading'),
    documentId: text('document_id').references(() => financeDocuments.id),
    createdAt: ts('created_at').notNull(),
    expiresAt: ts('expires_at').notNull(),
    storedAt: ts('stored_at'),
  },
  (t) => [index('finance_uploads_burrow_idx').on(t.burrowId, t.createdAt)],
);

export const financeDossiers = pgTable(
  'finance_dossiers',
  {
    id: text('id').primaryKey(),
    burrowId: burrowId(),
    /** Null while it waits in staging for an administration. */
    adminId: text('admin_id').references(() => financeAdministrations.id),
    kind: text('kind').notNull(),
    status: text('status').notNull(),
    version: integer('version').notNull().default(1),
    fields: jsonb('fields').$type<InvoiceFields>().notNull(),
    evidence: jsonb('evidence').$type<Record<string, FieldEvidence>>().notNull().default({}),
    checks: jsonb('checks').$type<FieldCheck[]>().notNull().default([]),
    counterpartyId: text('counterparty_id').references(() => financeCounterparties.id),
    /** The invoice number as compared for duplicates. */
    invoiceNumberNorm: text('invoice_number_norm'),
    routing: jsonb('routing').$type<FinanceRouting>(),
    relatedDossierId: text('related_dossier_id'),
    duplicateOf: text('duplicate_of'),
    extractorVersion: text('extractor_version'),
    /** Why its document couldn't be read (`DossierProblem`), while that holds. */
    problem: text('problem').$type<DossierProblem>(),
    /**
     * When Finance put it aside by itself: a document from the inbox or all received mail that doesn't read like an
     * invoice. It counts only while the status is `not_invoice`; the owner's reopen clears it.
     */
    setAsideAt: ts('set_aside_at'),
    /**
     * When the owner said it is private, for none of their businesses: it is put aside then (`set_aside_at` with it).
     * It counts only while the status is `not_invoice`; the owner's reopen clears both.
     */
    privateAt: ts('private_at'),
    /**
     * The day the business received it, as the owner gave it on the document's page: asked for a purchase Whombat stored
     * only after its invoice's VAT period ended, since the return its input VAT goes in follows that day.
     */
    arrivedOn: day('arrived_on'),
    /** A receipt the owner typed: what they typed, whether its VAT is deducted, its checks and typing seconds. */
    receipt: jsonb('receipt').$type<FinanceReceiptFacts>(),
    /** Quiet AI reading state and unconfirmed receipt suggestions; null until AI reading runs. */
    aiRead: jsonb('ai_read').$type<FinanceAiReadState>(),
    createdAt: ts('created_at').notNull(),
    updatedAt: ts('updated_at').notNull(),
  },
  (t) => [
    index('finance_dossiers_list_idx').on(t.burrowId, t.status, t.createdAt),
    index('finance_dossiers_admin_idx').on(t.adminId, t.createdAt),
    // One live dossier per invoice: a second copy becomes a duplicate.
    uniqueIndex('finance_dossiers_invoice_idx')
      .on(t.adminId, t.counterpartyId, t.kind, t.invoiceNumberNorm)
      .where(sql`${t.status} not in ('duplicate', 'not_invoice')`),
  ],
);

export const financeDossierDocuments = pgTable(
  'finance_dossier_documents',
  {
    burrowId: burrowId(),
    dossierId: text('dossier_id')
      .notNull()
      .references(() => financeDossiers.id),
    documentId: text('document_id')
      .notNull()
      .references(() => financeDocuments.id),
    role: text('role').$type<'original' | 'ubl' | 'pdf' | 'copy' | 'attachment'>().notNull(),
    createdAt: ts('created_at').notNull(),
  },
  (t) => [
    primaryKey({ name: 'finance_dossier_documents_pk', columns: [t.dossierId, t.documentId] }),
    index('finance_dossier_documents_document_idx').on(t.documentId),
  ],
);

export const financeQuestions = pgTable(
  'finance_questions',
  {
    id: text('id').primaryKey(),
    burrowId: burrowId(),
    dossierId: text('dossier_id').references(() => financeDossiers.id),
    adminId: text('admin_id').references(() => financeAdministrations.id),
    reason: text('reason').notNull(),
    status: text('status').$type<'open' | 'answered' | 'withdrawn'>().notNull().default('open'),
    /** The dossier's version the question was asked about. */
    dossierVersion: integer('dossier_version'),
    /** The bank line it is about (`paid_by_other`). */
    bankLineId: text('bank_line_id'),
    answer: jsonb('answer').$type<JsonObject>(),
    createdAt: ts('created_at').notNull(),
    answeredAt: ts('answered_at'),
    answeredBy: text('answered_by').references(() => principals.id, { onDelete: 'set null' }),
  },
  (t) => [
    index('finance_questions_open_idx').on(t.burrowId, t.adminId).where(sql`${t.status} = 'open'`),
    uniqueIndex('finance_questions_one_open_idx').on(t.dossierId, t.reason).where(sql`${t.status} = 'open'`),
    // A question about a payment without a dossier is asked once per bank line.
    uniqueIndex('finance_questions_one_open_line_idx')
      .on(t.bankLineId, t.reason)
      .where(sql`${t.status} = 'open' and ${t.dossierId} is null and ${t.bankLineId} is not null`),
  ],
);

/**
 * Pairs of live dossiers the owner accepted as not duplicates of each other (either a numbered + numberless look-alike
 * on the same supplier, kind group, currency, total and date, or a cross-kind numbered pair such as a receipt and a
 * purchase invoice sharing one number). Canonicalized with `dossier_a_id < dossier_b_id` so the pair counts symmetrically
 * for both dossiers until either's kind or compared fields change. Never overrides two numbered documents of the same
 * kind. For a cross-kind numbered pair, `ordinary_dossier_id` records which side keeps the ordinary key; the other opens
 * its own item on `<counterpartyId>:~<dossierId>`.
 */
export const financeAcceptedTwinPairs = pgTable(
  'finance_accepted_twin_pairs',
  {
    burrowId: burrowId(),
    adminId: text('admin_id')
      .notNull()
      .references(() => financeAdministrations.id),
    dossierAId: text('dossier_a_id')
      .notNull()
      .references(() => financeDossiers.id),
    dossierBId: text('dossier_b_id')
      .notNull()
      .references(() => financeDossiers.id),
    kindA: text('kind_a').notNull(),
    kindB: text('kind_b').notNull(),
    counterpartyId: text('counterparty_id')
      .notNull()
      .references(() => financeCounterparties.id),
    invoiceNumberNormA: text('invoice_number_norm_a'),
    invoiceNumberNormB: text('invoice_number_norm_b'),
    currency: text('currency'),
    totalGross: amount('total_gross'),
    issueDate: day('issue_date'),
    /** For a cross-kind numbered pair: whichever side keeps the ordinary item key (`null` for numberless pairs). */
    ordinaryDossierId: text('ordinary_dossier_id').references(() => financeDossiers.id),
    createdAt: ts('created_at').notNull(),
    createdBy: text('created_by').references(() => principals.id, { onDelete: 'set null' }),
  },
  (t) => [
    primaryKey({ name: 'finance_accepted_twin_pairs_pk', columns: [t.dossierAId, t.dossierBId] }),
    check(
      'finance_accepted_twin_pairs_order',
      sql`${t.dossierAId} COLLATE "C" < ${t.dossierBId} COLLATE "C"`,
    ),
    index('finance_accepted_twin_pairs_a_idx').on(t.adminId, t.dossierAId),
    index('finance_accepted_twin_pairs_b_idx').on(t.adminId, t.dossierBId),
  ],
);

// ---------------------------------------------------------------------------------------------------------------
// Booking proposals, postings and the journal
// ---------------------------------------------------------------------------------------------------------------

/** The VAT scheme of a draft's day when its VAT was set (null while VAT filing wasn't confirmed), and that day. */
export interface VatSetUnder {
  scheme: VatScheme | null;
  day: string;
}

export const financeProposals = pgTable(
  'finance_proposals',
  {
    id: text('id').primaryKey(),
    burrowId: burrowId(),
    adminId: text('admin_id')
      .notNull()
      .references(() => financeAdministrations.id),
    dossierId: text('dossier_id').references(() => financeDossiers.id),
    bankLineId: text('bank_line_id'),
    kind: text('kind').notNull(),
    status: text('status').$type<'draft' | 'approved' | 'posted' | 'rejected' | 'superseded'>().notNull(),
    version: integer('version').notNull().default(1),
    entryDate: day('entry_date').notNull(),
    description: text('description').notNull(),
    counterpartyId: text('counterparty_id').references(() => financeCounterparties.id),
    invoiceNumber: text('invoice_number'),
    lines: jsonb('lines').$type<ProposalLine[]>().notNull(),
    madeBy: text('made_by').$type<'person' | 'assistant' | 'rule' | 'import'>().notNull(),
    /** Why Finance built this bank-line draft; written once when it is stored, null on other drafts and older ones. */
    origin: jsonb('origin').$type<DraftOrigin>(),
    /** Someone changed what the draft books (its lines, date, counterparty or invoice number) since it was built. */
    edited: boolean('edited').notNull().default(false),
    /** Who last set the draft's lines: Finance's signer for what Finance builds, the maker for a hand-made draft. */
    linesBy: text('lines_by').$type<'person' | 'assistant' | 'rule' | 'import'>(),
    /** The day of the ECB rate its lines in another currency were converted at, while they keep it. */
    fxDate: day('fx_date'),
    /**
     * Where the rate its lines in another currency hold came from: the ECB's, its invoice's (a credit note linked to
     * one follows that rate), or one a person gave (Change rate, or Propose a booking at their rate), which stays theirs.
     */
    fxFrom: text('fx_from').$type<'ecb' | 'invoice' | 'person'>(),
    /**
     * The VAT scheme and day a document draft's VAT was set under: when Finance drafted it, or when a save changed the
     * VAT of its lines. Null on other drafts and older ones.
     */
    vatSetUnder: jsonb('vat_set_under').$type<VatSetUnder>(),
    /**
     * The day Whombat's rules dated this draft on, kept when the owner or the assistant first changes it: while the
     * draft keeps that day, the rules' dating checks still hold (a late purchase's arrival); a day they pick is theirs.
     * Null while the rules' own draft is unchanged, and on a draft the rules didn't date.
     */
    ruleDay: day('rule_day'),
    /** The proposal exactly as approved: what was posted, whatever changes later. */
    approvedSnapshot: jsonb('approved_snapshot').$type<JsonObject>(),
    approvedAt: ts('approved_at'),
    approvedBy: text('approved_by').references(() => principals.id, { onDelete: 'set null' }),
    /** The card or decision the approval came through, when it came through one. */
    decisionRef: text('decision_ref'),
    /** The owner's reason for rejecting it, when they gave one. */
    rejectReason: text('reject_reason'),
    /** The entry it became, once posted. */
    entryId: text('entry_id'),
    createdAt: ts('created_at').notNull(),
    updatedAt: ts('updated_at').notNull(),
  },
  (t) => [
    index('finance_proposals_list_idx').on(t.adminId, t.status, t.entryDate),
    // One draft per dossier or bank line at a time.
    uniqueIndex('finance_proposals_dossier_draft_idx')
      .on(t.dossierId)
      .where(sql`${t.status} = 'draft' and ${t.dossierId} is not null`),
    uniqueIndex('finance_proposals_bank_line_draft_idx')
      .on(t.bankLineId)
      .where(sql`${t.status} = 'draft' and ${t.bankLineId} is not null`),
  ],
);

/** One attempt to post a proposal to the ledger of record; its key makes a second press post nothing. */
export const financePostings = pgTable(
  'finance_postings',
  {
    id: text('id').primaryKey(),
    burrowId: keptBurrowId(),
    adminId: text('admin_id')
      .notNull()
      .references(() => financeAdministrations.id),
    /** The proposal it posted; null for a reversal, which posts an entry back. */
    proposalId: text('proposal_id').references(() => financeProposals.id),
    proposalVersion: integer('proposal_version'),
    ledgerKind: text('ledger_kind').$type<'whombat'>().notNull(),
    /** The ledger's own reference: the entry's id for Whombat's ledger. */
    ledgerRef: text('ledger_ref'),
    status: text('status').$type<'succeeded' | 'failed' | 'uncertain'>().notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    receipt: jsonb('receipt').$type<JsonObject>().notNull().default({}),
    at: ts('at').notNull(),
  },
  (t) => [
    uniqueIndex('finance_postings_key_idx').on(t.burrowId, t.idempotencyKey),
    index('finance_postings_proposal_idx').on(t.proposalId),
  ],
);

/** The journal: append-only (migration `0062_finance`), numbered without gaps per administration. */
export const financeEntries = pgTable(
  'finance_entries',
  {
    id: text('id').primaryKey(),
    burrowId: keptBurrowId(),
    adminId: text('admin_id')
      .notNull()
      .references(() => financeAdministrations.id),
    /** Null for an entry an import brought. */
    postingId: text('posting_id').references(() => financePostings.id),
    number: integer('number').notNull(),
    entryDate: day('entry_date').notNull(),
    kind: text('kind').notNull(),
    description: text('description').notNull(),
    /** The entry this one reverses; the reversed entry finds its reversal through this column. */
    reversesEntryId: text('reverses_entry_id'),
    /** On a reversal: the owner's reason for it. */
    reason: text('reason'),
    importId: text('import_id'),
    /**
     * How many lines it was posted with. The database holds the entry to it at commit, so no later transaction can
     * add lines to a posted entry, balanced or not.
     */
    lineCount: integer('line_count').notNull(),
    at: ts('at').notNull(),
    /** Who posted it (a principal id), kept as written: a journal row never changes. */
    by: text('by'),
  },
  (t) => [
    uniqueIndex('finance_entries_number_idx').on(t.adminId, t.number),
    index('finance_entries_date_idx').on(t.adminId, t.entryDate, t.number),
    // An entry is reversed at most once.
    uniqueIndex('finance_entries_reverses_idx')
      .on(t.reversesEntryId)
      .where(sql`${t.reversesEntryId} is not null`),
    index('finance_entries_import_idx').on(t.importId).where(sql`${t.importId} is not null`),
  ],
);

/** The journal's lines: append-only; per entry the debits equal the credits (migration `0062_finance`). */
export const financeLines = pgTable(
  'finance_lines',
  {
    id: text('id').primaryKey(),
    burrowId: keptBurrowId(),
    entryId: text('entry_id')
      .notNull()
      .references(() => financeEntries.id),
    adminId: text('admin_id')
      .notNull()
      .references(() => financeAdministrations.id),
    lineNo: integer('line_no').notNull(),
    accountId: text('account_id')
      .notNull()
      .references(() => financeAccounts.id),
    debit: amount('debit').notNull().default(0),
    credit: amount('credit').notNull().default(0),
    description: text('description').notNull(),
    vatCode: text('vat_code').$type<VatCode>(),
    vatRate: text('vat_rate'),
    vatBase: amount('vat_base'),
    sourceCurrency: text('source_currency'),
    sourceAmount: amount('source_amount'),
    fxRate: text('fx_rate'),
    fxSource: text('fx_source'),
    counterpartyId: text('counterparty_id'),
    /** The open item it belongs to: `<counterparty id>:<invoice number>`. */
    itemRef: text('item_ref'),
    documentId: text('document_id'),
    bankLineId: text('bank_line_id'),
  },
  (t) => [
    uniqueIndex('finance_lines_entry_idx').on(t.entryId, t.lineNo),
    index('finance_lines_account_idx').on(t.adminId, t.accountId),
    index('finance_lines_item_idx').on(t.adminId, t.itemRef).where(sql`${t.itemRef} is not null`),
    check(
      'finance_lines_one_side',
      sql`${t.debit} >= 0 and ${t.credit} >= 0 and (${t.debit} = 0 or ${t.credit} = 0)`,
    ),
  ],
);

/** A month that was closed (and maybe reopened). No row means open. */
export const financePeriods = pgTable(
  'finance_periods',
  {
    burrowId: burrowId(),
    adminId: text('admin_id')
      .notNull()
      .references(() => financeAdministrations.id),
    startsOn: day('starts_on').notNull(),
    endsOn: day('ends_on').notNull(),
    status: text('status').$type<'closed' | 'reopened'>().notNull(),
    closedAt: ts('closed_at').notNull(),
    closedBy: text('closed_by').references(() => principals.id, { onDelete: 'set null' }),
    reopenedAt: ts('reopened_at'),
    reopenedBy: text('reopened_by').references(() => principals.id, { onDelete: 'set null' }),
    reason: text('reason'),
  },
  (t) => [
    primaryKey({ name: 'finance_periods_pk', columns: [t.adminId, t.startsOn] }),
    check('finance_periods_range', sql`${t.endsOn} >= ${t.startsOn}`),
  ],
);

// ---------------------------------------------------------------------------------------------------------------
// Bank
// ---------------------------------------------------------------------------------------------------------------

export const financeBankStatements = pgTable(
  'finance_bank_statements',
  {
    id: text('id').primaryKey(),
    burrowId: burrowId(),
    adminId: text('admin_id')
      .notNull()
      .references(() => financeAdministrations.id),
    bankAccountId: text('bank_account_id')
      .notNull()
      .references(() => financeBankAccounts.id),
    documentId: text('document_id')
      .notNull()
      .references(() => financeDocuments.id),
    statementRef: text('statement_ref').notNull(),
    fromDate: day('from_date').notNull(),
    toDate: day('to_date').notNull(),
    /**
     * The statement's own start and end times, when its file gives them (`FrDtTm`, `ToDtTm`): they order statements of
     * the same day. Null when the file gives days only, and for statements stored before they were kept.
     */
    fromAt: ts('from_at'),
    toAt: ts('to_at'),
    /**
     * Whether the file wrote `to_at` without a zone (kept as if UTC: a clock reading, Brussels' for the bank link). Null
     * without a time, and for statements stored before it was kept.
     */
    toAtLocal: boolean('to_at_local'),
    openingBalance: amount('opening_balance').notNull(),
    closingBalance: amount('closing_balance').notNull(),
    currency: text('currency').notNull(),
    /**
     * The statement's own lines as its file lists them, counted and added up, whether or not an earlier statement
     * brought some of them already: whether it balances is said from these. Null for statements stored before.
     */
    linesInFile: integer('lines_in_file'),
    linesTotal: amount('lines_total'),
    /**
     * What the statement says, whole: a hash of its days, currency, balances and every line as its file lists them.
     * The same statement under its reference again is this one (its lines still missing go in); another under it is a
     * corrected statement. Null for statements stored before it was kept: those are compared on their figures.
     */
    fingerprint: text('fingerprint'),
    createdAt: ts('created_at').notNull(),
  },
  (t) => [uniqueIndex('finance_bank_statements_ref_idx').on(t.bankAccountId, t.statementRef)],
);

export const financeBankLines = pgTable(
  'finance_bank_lines',
  {
    id: text('id').primaryKey(),
    burrowId: burrowId(),
    statementId: text('statement_id')
      .notNull()
      .references(() => financeBankStatements.id),
    bankAccountId: text('bank_account_id')
      .notNull()
      .references(() => financeBankAccounts.id),
    adminId: text('admin_id')
      .notNull()
      .references(() => financeAdministrations.id),
    bookingDate: day('booking_date').notNull(),
    valueDate: day('value_date'),
    /** Signed: positive is money in. */
    amount: amount('amount').notNull(),
    currency: text('currency').notNull(),
    counterpartyName: text('counterparty_name'),
    counterpartyIban: text('counterparty_iban'),
    description: text('description').notNull().default(''),
    endToEndId: text('end_to_end_id'),
    bankRef: text('bank_ref'),
    /**
     * How many payments the entry holds (a batch), when the statement says: the larger of its declared count and its
     * transaction details. Null for one payment's details or a line stored before it was read. Not part of the line's
     * identity.
     */
    transactionCount: integer('transaction_count'),
    /** What makes a line the same line in an overlapping statement. */
    lineHash: text('line_hash').notNull(),
    status: text('status').$type<'new' | 'proposed' | 'booked' | 'ignored'>().notNull().default('new'),
    proposalId: text('proposal_id'),
    /** When the owner set this bank line aside; null while not ignored or before it was tracked. */
    ignoredAt: ts('ignored_at'),
    /**
     * When this bank line started waiting for an answer or approval (set on arrival and whenever it returns to `new`
     * after a rejection, reversal, supersede or restore; never backfilled for earlier lines).
     */
    waitingSince: ts('waiting_since'),
    /**
     * A line the bank link brought: the provider's own id for the transaction, and the bank's reference as the
     * provider gives it (Ponto's `internalReference`, kept apart from `bank_ref` until it is known to be the bank's
     * own `AcctSvcrRef`). Neither is part of the line's identity. Null for a line from a statement file.
     */
    providerTxId: text('provider_tx_id'),
    providerRef: text('provider_ref'),
    createdAt: ts('created_at').notNull(),
    updatedAt: ts('updated_at').notNull(),
  },
  (t) => [
    uniqueIndex('finance_bank_lines_hash_idx').on(t.bankAccountId, t.lineHash),
    index('finance_bank_lines_list_idx').on(t.adminId, t.status, t.bookingDate),
  ],
);

// ---------------------------------------------------------------------------------------------------------------
// The bank link (stage 1b)
// ---------------------------------------------------------------------------------------------------------------

/**
 * The owner's own read-only link to their bank through a provider (Ponto's custom integration): its client ID and
 * secret, each sealed under the master key bound to this row (`finance_bank_link:<id>:client_id`, `…:client_secret`),
 * like every other connection the box signs into and never in the Vault. Removing the link removes them.
 */
export const financeBankLinks = pgTable('finance_bank_links', {
  id: text('id').primaryKey(),
  burrowId: burrowId(),
  provider: text('provider').$type<'ponto'>().notNull(),
  clientIdEnc: text('client_id_enc').notNull(),
  clientSecretEnc: text('client_secret_enc').notNull(),
  /** The client ID's last characters, so the owner can find the integration on the provider's site. */
  clientIdEnd: text('client_id_end').notNull(),
  /** What keeps the whole link from reading (`refused`, `can_pay`, `unavailable`, `failed`), or null. */
  problem: text('problem').$type<'refused' | 'can_pay' | 'unavailable' | 'failed'>(),
  /** Since when that problem has kept it from reading (a provider that doesn't answer for a day needs the owner). */
  problemSince: ts('problem_since'),
  lastReadAt: ts('last_read_at'),
  nextReadAt: ts('next_read_at'),
  /**
   * What the last read that stored something brought in, over all its accounts and passes, counts only, and whether
   * the bank's balance agreed as it is or less its pending lines (`with_pending` when any store took them off).
   */
  lastStored: jsonb('last_stored').$type<{
    at: string;
    statements: number;
    lines: number;
    balance?: 'booked' | 'with_pending';
  }>(),
  createdAt: ts('created_at').notNull(),
  updatedAt: ts('updated_at').notNull(),
});

/** Each account a link's provider gives, as the last read saw it, and how far its settled days are in the books. */
export const financeBankLinkAccounts = pgTable(
  'finance_bank_link_accounts',
  {
    linkId: text('link_id')
      .notNull()
      .references(() => financeBankLinks.id, { onDelete: 'cascade' }),
    burrowId: burrowId(),
    /** The provider's own id for the account. */
    providerAccountId: text('provider_account_id').notNull(),
    iban: text('iban'),
    name: text('name').notNull().default(''),
    subtype: text('subtype'),
    currency: text('currency'),
    /** When the bank's consent ends, as the provider expects it. */
    consentEndsAt: ts('consent_ends_at'),
    /** The provider's last fetch from the bank said the consent is no longer valid. */
    consentInvalid: boolean('consent_invalid').notNull().default(false),
    status: text('status').$type<'current' | 'behind' | 'waiting' | 'not_in_books'>().notNull(),
    behind: text('behind').$type<
      | 'balance'
      | 'overlap'
      | 'unreadable'
      | 'consent'
      | 'stale'
      | 'gone'
      | 'unfinished'
      | 'partial'
      | 'stalled'
      | 'too_many'
    >(),
    behindSince: ts('behind_since'),
    /** The last settled day read: its lines up to this day are in the books. */
    through: day('through'),
    /** The provider's last successful fetch from the bank for it (not the box's last read of the provider). */
    fetchedAt: ts('fetched_at'),
    /**
     * Where the link started without a statement before it: the bank's balance proved `start_closing` (minor units) at
     * the end of `start_day`, and the link's days begin the day after. The reader opens from it only while the account
     * has no statement; the apps say the link's days begin there while no statement ends on or before it.
     */
    startDay: day('start_day'),
    startClosing: amount('start_closing'),
    /**
     * Why a read last waited for it (nothing proved, nothing wrong: `balance_time`, `pending`, `cutoff` with how many
     * minutes the lines' fetch was after the balance's time, …) and when; kept for support until the next wait.
     */
    lastWait: jsonb('last_wait').$type<{ reason: string; gapMinutes?: number; at: string }>(),
    lastReadAt: ts('last_read_at'),
    createdAt: ts('created_at').notNull(),
    updatedAt: ts('updated_at').notNull(),
  },
  (t) => [primaryKey({ name: 'finance_bank_link_accounts_pk', columns: [t.linkId, t.providerAccountId] })],
);

// ---------------------------------------------------------------------------------------------------------------
// Imports and the accountant's figures
// ---------------------------------------------------------------------------------------------------------------

export interface FinanceImportProgress {
  done: number;
  total: number;
  /** Where the next chunk starts, in the import's own terms. */
  next?: JsonObject | null;
}

export const financeImports = pgTable(
  'finance_imports',
  {
    id: text('id').primaryKey(),
    burrowId: burrowId(),
    adminId: text('admin_id')
      .notNull()
      .references(() => financeAdministrations.id),
    kind: text('kind').notNull(),
    documentId: text('document_id')
      .notNull()
      .references(() => financeDocuments.id),
    target: text('target').$type<'books' | 'reference'>().notNull(),
    status: text('status').$type<'previewed' | 'running' | 'done' | 'failed'>().notNull(),
    preview: jsonb('preview').$type<ImportPreview>(),
    progress: jsonb('progress').$type<FinanceImportProgress>().notNull().default({ done: 0, total: 0 }),
    summary: jsonb('summary').$type<JsonObject>(),
    error: jsonb('error').$type<{ code: string; problems?: ImportProblem[] }>(),
    createdBy: text('created_by').references(() => principals.id, { onDelete: 'set null' }),
    createdAt: ts('created_at').notNull(),
    updatedAt: ts('updated_at').notNull(),
    finishedAt: ts('finished_at'),
    /**
     * Set when this release finished the opening import, which makes its receivables' due dates the ones read
     * (`finance_opening_item_dates`): one more than the business's highest so far when it changed them, else the
     * highest. Another import's preview keeps the highest of the others', so a date-only correction in between makes
     * it stale, as a journal entry would. Null: no due dates of it are read (it isn't finished, holds no open items,
     * or a release that kept no dates finished it).
     */
    openingDatesRevision: integer('opening_dates_revision'),
  },
  (t) => [index('finance_imports_admin_idx').on(t.adminId, t.createdAt)],
);

/** The accountant's books per month end (from an audit file or a CSV), to compare with. */
export const financeReferenceBalances = pgTable(
  'finance_reference_balances',
  {
    burrowId: burrowId(),
    adminId: text('admin_id')
      .notNull()
      .references(() => financeAdministrations.id),
    importId: text('import_id').references(() => financeImports.id),
    periodEnd: day('period_end').notNull(),
    accountCode: text('account_code').notNull(),
    accountName: text('account_name'),
    rgsCode: text('rgs_code'),
    balance: amount('balance').notNull(),
    createdAt: ts('created_at').notNull(),
  },
  (t) => [
    primaryKey({ name: 'finance_reference_balances_pk', columns: [t.adminId, t.periodEnd, t.accountCode] }),
  ],
);

/** The VAT return as the accountant filed it. */
export const financeReferenceVat = pgTable(
  'finance_reference_vat',
  {
    burrowId: burrowId(),
    adminId: text('admin_id')
      .notNull()
      .references(() => financeAdministrations.id),
    /** `2027-Q1`, `2027-01` or `2027`. */
    periodKey: text('period_key').notNull(),
    rubric: text('rubric').notNull(),
    base: amount('base'),
    vat: amount('vat'),
    source: text('source').$type<'manual' | 'import'>().notNull(),
    importId: text('import_id').references(() => financeImports.id),
    updatedAt: ts('updated_at').notNull(),
    updatedBy: text('updated_by').references(() => principals.id, { onDelete: 'set null' }),
  },
  (t) => [primaryKey({ name: 'finance_reference_vat_pk', columns: [t.adminId, t.periodKey, t.rubric] })],
);

/** A difference between Whombat's figures and the accountant's, kept until someone explains it. */
export const financeDifferences = pgTable(
  'finance_differences',
  {
    id: text('id').primaryKey(),
    burrowId: burrowId(),
    adminId: text('admin_id')
      .notNull()
      .references(() => financeAdministrations.id),
    periodKey: text('period_key').notNull(),
    scope: text('scope').$type<'account' | 'vat_rubric'>().notNull(),
    key: text('key').notNull(),
    ours: amount('ours').notNull(),
    theirs: amount('theirs').notNull(),
    status: text('status').$type<'open' | 'explained'>().notNull().default('open'),
    explanation: text('explanation'),
    /**
     * The figures the owner explained when saving `explanation` (kept even when Compare later refreshes `ours`/`theirs`).
     * A trigger (migration 0088) fills them from the row's figures whenever an explanation is written, by any release.
     */
    explainedOurs: amount('explained_ours'),
    explainedTheirs: amount('explained_theirs'),
    explainedAt: ts('explained_at'),
    explainedBy: text('explained_by').references(() => principals.id, { onDelete: 'set null' }),
    createdAt: ts('created_at').notNull(),
    updatedAt: ts('updated_at').notNull(),
  },
  (t) => [uniqueIndex('finance_differences_key_idx').on(t.adminId, t.periodKey, t.scope, t.key)],
);

export const financePayrollRuns = pgTable(
  'finance_payroll_runs',
  {
    id: text('id').primaryKey(),
    burrowId: burrowId(),
    adminId: text('admin_id')
      .notNull()
      .references(() => financeAdministrations.id),
    provider: text('provider').notNull(),
    runRef: text('run_ref').notNull(),
    periodKey: text('period_key').notNull(),
    importId: text('import_id')
      .notNull()
      .references(() => financeImports.id),
    proposalId: text('proposal_id').references(() => financeProposals.id),
    /**
     * The run as it was stored (`payrollRunHash`: its period and lines): a later file with the same reference but
     * another fingerprint is a corrected run, which is said rather than passed off as a repeat. Null for runs stored
     * before it was kept on the run itself.
     */
    fingerprint: text('fingerprint'),
    createdAt: ts('created_at').notNull(),
  },
  (t) => [uniqueIndex('finance_payroll_runs_ref_idx').on(t.adminId, t.provider, t.runRef)],
);

/**
 * A part of the opening balance (`balances` or `items`) that an import left unfinished: something of its opening went
 * in while ranges of this part were still to come, a part it hadn't started yet included. While one is here no month
 * closes and the books' first day stays. It goes when an import of that part posts its last range (the whole part is
 * then that file's), whichever import that is; a new preview of the file that left it doesn't take it away.
 */
export const financeOpeningGaps = pgTable(
  'finance_opening_gaps',
  {
    burrowId: burrowId(),
    adminId: text('admin_id')
      .notNull()
      .references(() => financeAdministrations.id),
    part: text('part').$type<'balances' | 'items'>().notNull(),
    /** The import that left it partly posted, most recently. */
    importId: text('import_id')
      .notNull()
      .references(() => financeImports.id),
    since: ts('since').notNull(),
  },
  (t) => [
    primaryKey({ name: 'finance_opening_gaps_pk', columns: [t.adminId, t.part] }),
    check('finance_opening_gaps_part', sql`${t.part} in ('balances', 'items')`),
  ],
);

// ---------------------------------------------------------------------------------------------------------------
// Mail intake
// ---------------------------------------------------------------------------------------------------------------

/** A mail folder Whombat reads invoices from, one per connection and folder. */
export const financeMailSources = pgTable(
  'finance_mail_sources',
  {
    id: text('id').primaryKey(),
    burrowId: burrowId(),
    connectionId: text('connection_id').notNull(),
    provider: text('provider').$type<'google' | 'microsoft' | 'imap'>().notNull(),
    folderId: text('folder_id').notNull(),
    folderName: text('folder_name').notNull(),
    adminIds: jsonb('admin_ids').$type<string[]>().notNull(),
    activeFrom: day('active_from').notNull(),
    enabled: boolean('enabled').notNull().default(true),
    /** Where reading continues, in the provider's terms. */
    cursor: jsonb('cursor').$type<JsonObject>(),
    lastAttemptAt: ts('last_attempt_at'),
    lastSuccessAt: ts('last_success_at'),
    error: jsonb('error').$type<{ code: string }>(),
    createdAt: ts('created_at').notNull(),
    updatedAt: ts('updated_at').notNull(),
  },
  (t) => [uniqueIndex('finance_mail_sources_folder_idx').on(t.burrowId, t.connectionId, t.folderId)],
);

/** Each message a mail source saw. Never pruned by a timer: it is how a message is read once. */
export const financeMailItems = pgTable(
  'finance_mail_items',
  {
    burrowId: burrowId(),
    sourceId: text('source_id')
      .notNull()
      .references(() => financeMailSources.id),
    messageId: text('message_id').notNull(),
    /** `skipped`: it had documents, but none could be taken (too large, refused by the provider). */
    status: text('status').$type<'stored' | 'retry' | 'gone' | 'no_documents' | 'skipped'>().notNull(),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: ts('next_attempt_at'),
    documentIds: jsonb('document_ids').$type<string[]>().notNull().default([]),
    seenAt: ts('seen_at').notNull(),
    updatedAt: ts('updated_at').notNull(),
  },
  (t) => [
    primaryKey({ name: 'finance_mail_items_pk', columns: [t.sourceId, t.messageId] }),
    index('finance_mail_items_retry_idx').on(t.nextAttemptAt).where(sql`${t.status} = 'retry'`),
  ],
);

/**
 * Finance release milestone dates and per-business one-time catch-up marks (e.g. `c1_answers`, the floor for the
 * 14-day waiting reminder and fallback floor for non-bank `transit` entries when chart history has no placement date,
 * and `learned_drafts:<adminId>` once a business's waiting suspense drafts were caught up after the update).
 */
export const financeMilestones = pgTable('finance_milestones', {
  key: text('key').primaryKey(),
  at: ts('at').notNull().defaultNow(),
});

/**
 * The owner's year-end checklist per business and fiscal year (plan item 18; docs/architecture/finance.md): their
 * answers as stored (only the form's own questions, follow-ups under their answer), when they said the year went to the
 * accountant, and a version a save is checked against. Owner only; nothing else reads or writes it.
 */
export const financeYearEnds = pgTable(
  'finance_year_ends',
  {
    burrowId: burrowId(),
    adminId: text('admin_id')
      .notNull()
      .references(() => financeAdministrations.id),
    /** Named by the calendar year it starts in (`fiscalYearOf`). */
    fiscalYear: integer('fiscal_year').notNull(),
    answers: jsonb('answers').$type<YearEndAnswers>().notNull(),
    handedOverAt: ts('handed_over_at'),
    version: integer('version').notNull(),
    createdAt: ts('created_at').notNull(),
    updatedAt: ts('updated_at').notNull(),
    updatedBy: text('updated_by').references(() => principals.id, { onDelete: 'set null' }),
  },
  (t) => [primaryKey({ columns: [t.adminId, t.fiscalYear] })],
);

// ---------------------------------------------------------------------------------------------------------------
// Tax, KVK and accountant-handover deadlines (item 13)
// ---------------------------------------------------------------------------------------------------------------

/**
 * Per-period filing or accountant-handover date entered by the owner (or marked handled).
 * For VAT, `due_date` (from the tax office's notice) wins over the standard computed date; null `due_date` lets an
 * untouched standard VAT period be marked done without overriding its standard date. Whombat never files anything.
 */
export const financeDeadlines = pgTable(
  'finance_deadlines',
  {
    id: text('id').primaryKey(),
    burrowId: burrowId(),
    adminId: text('admin_id')
      .notNull()
      .references(() => financeAdministrations.id),
    kind: text('kind').$type<'vat' | 'handover' | 'ib' | 'vpb' | 'kvk'>().notNull(),
    /** `2026-Q4`, `2026-11` or `2026`. */
    period: text('period').notNull(),
    /** Date from the tax office notice, KVK/adoption or accountant handover; null keeps standard VAT date. */
    dueDate: day('due_date'),
    /** Optional short owner note (never in Inbox, pushes or signed events). */
    note: text('note'),
    /** When the owner marked this period done / handled. */
    doneAt: ts('done_at'),
    createdAt: ts('created_at').notNull(),
    updatedAt: ts('updated_at').notNull(),
  },
  (t) => [
    uniqueIndex('finance_deadlines_admin_kind_period_idx').on(t.adminId, t.kind, t.period),
    index('finance_deadlines_burrow_idx').on(t.burrowId, t.adminId),
  ],
);

/** Per-obligation filer override (`who files it`); absent inherits `finance_administrations.official_filer`. */
export const financeDeadlineFilers = pgTable(
  'finance_deadline_filers',
  {
    burrowId: burrowId(),
    adminId: text('admin_id')
      .notNull()
      .references(() => financeAdministrations.id),
    kind: text('kind').$type<'vat' | 'handover' | 'ib' | 'vpb' | 'kvk'>().notNull(),
    filer: text('filer').$type<'accountant' | 'whombat' | 'other'>().notNull(),
    updatedAt: ts('updated_at').notNull(),
  },
  (t) => [primaryKey({ name: 'finance_deadline_filers_pk', columns: [t.adminId, t.kind] })],
);

/**
 * Payment due date an opening-balance import (CSV or XAF) gives a receivable, per `(import_id, item_ref)`: each import
 * keeps its own while it runs. Used by `openItems` when no dossier exists for the item so imported unpaid sales
 * invoices join To do and Inbox, and only for the import that is the opening in force (`openingDatesInForce`): an
 * import's dates become the ones read when it finishes, a stopped or failed one never hides them, and a later opening
 * file run by a release that kept no dates makes them stale, so they are never read again.
 */
export const financeOpeningItemDates = pgTable(
  'finance_opening_item_dates',
  {
    burrowId: burrowId(),
    adminId: text('admin_id')
      .notNull()
      .references(() => financeAdministrations.id),
    itemRef: text('item_ref').notNull(),
    dueDate: day('due_date').notNull(),
    importId: text('import_id')
      .notNull()
      .references(() => financeImports.id),
    updatedAt: ts('updated_at').notNull(),
  },
  (t) => [
    primaryKey({ name: 'finance_opening_item_dates_pk', columns: [t.importId, t.itemRef] }),
    index('finance_opening_item_dates_admin_idx').on(t.adminId, t.itemRef),
  ],
);

/**
 * An open receipt's or invoice's own-money question the owner put off (*Later*): it asks again once the business's
 * statements cover `until`. Gone once the item is settled or answered.
 */
export const financeItemWaits = pgTable(
  'finance_item_waits',
  {
    adminId: text('admin_id')
      .notNull()
      .references(() => financeAdministrations.id),
    itemRef: text('item_ref').notNull(),
    burrowId: burrowId(),
    until: day('until').notNull(),
    createdAt: ts('created_at').notNull(),
    createdBy: text('created_by').references(() => principals.id, { onDelete: 'set null' }),
  },
  (t) => [primaryKey({ name: 'finance_item_waits_pk', columns: [t.adminId, t.itemRef] })],
);

/**
 * Dated VAT scheme periods of a business (`standard`, `kor`, `exempt`), ordered by `starts_on`. `ends_on` is null
 * while the period runs open-ended. Non-overlap is enforced by the commit pipeline; `finance_administrations.vat_filing`
 * mirrors the scheme active today so older runtimes stay consistent.
 */
export const financeVatSchemes = pgTable(
  'finance_vat_schemes',
  {
    burrowId: burrowId(),
    adminId: text('admin_id')
      .notNull()
      .references(() => financeAdministrations.id),
    startsOn: day('starts_on').notNull(),
    endsOn: day('ends_on'),
    scheme: text('scheme').$type<VatScheme>().notNull(),
    createdAt: ts('created_at').notNull(),
    updatedAt: ts('updated_at').notNull(),
  },
  (t) => [
    primaryKey({ name: 'finance_vat_schemes_pk', columns: [t.adminId, t.startsOn] }),
    index('finance_vat_schemes_burrow_idx').on(t.burrowId, t.adminId),
    check('finance_vat_schemes_scheme', sql`${t.scheme} in ('standard', 'kor', 'exempt')`),
    check('finance_vat_schemes_span', sql`${t.endsOn} is null or ${t.endsOn} >= ${t.startsOn}`),
  ],
);

/**
 * Quiet AI reading turns run for one Finance document (`trigger: 'finance_read'`). At most one `reading` pass runs per
 * dossier at a time; finished rows stay as a compact trace of which model read the document and whether it succeeded.
 */
export const financeAiReads = pgTable(
  'finance_ai_reads',
  {
    id: text('id').primaryKey(),
    burrowId: burrowId(),
    adminId: text('admin_id')
      .notNull()
      .references(() => financeAdministrations.id),
    dossierId: text('dossier_id')
      .notNull()
      .references(() => financeDossiers.id),
    documentId: text('document_id')
      .notNull()
      .references(() => financeDocuments.id),
    dispatchId: text('dispatch_id'),
    state: text('state').$type<'reading' | 'done' | 'failed'>().notNull(),
    provider: text('provider').$type<AgentProvider>().notNull(),
    model: text('model').notNull(),
    /** Where the document goes for this read, as the owner agreed to for the business (`FinanceAiReadingSetting.where`). */
    route: jsonb('route').$type<FinanceAiModelWhere>(),
    problem: text('problem').$type<FinanceAiReadProblem>(),
    startedAt: ts('started_at').notNull(),
    finishedAt: ts('finished_at'),
  },
  (t) => [
    index('finance_ai_reads_dossier_idx').on(t.dossierId, t.startedAt),
    index('finance_ai_reads_dispatch_idx')
      .on(t.burrowId, t.dispatchId)
      .where(sql`${t.dispatchId} is not null`),
    uniqueIndex('finance_ai_reads_active_idx').on(t.dossierId).where(sql`${t.state} = 'reading'`),
  ],
);

/**
 * The owner's answer to Finance's double check on costs: a payment booked as a cost (`bank_line_id`) and a purchase
 * document (`dossier_id`) of the same party with exactly the same amount are two purchases (`different`), or one booked
 * twice (`same`, after which the cost booking was undone). Either answer ends the hold on both sides for good. The
 * versions the owner saw are kept with the answer.
 */
export const financePurchasePairs = pgTable(
  'finance_purchase_pairs',
  {
    dossierId: text('dossier_id')
      .notNull()
      .references(() => financeDossiers.id),
    bankLineId: text('bank_line_id')
      .notNull()
      .references(() => financeBankLines.id),
    burrowId: burrowId(),
    adminId: text('admin_id')
      .notNull()
      .references(() => financeAdministrations.id),
    answer: text('answer').$type<'different' | 'same'>().notNull(),
    dossierVersion: integer('dossier_version').notNull(),
    costProposalId: text('cost_proposal_id').notNull(),
    costVersion: integer('cost_version').notNull(),
    /** What *Different purchase* answered: both sides' facts as the owner saw them (`pairFactsKey`). */
    factsKey: text('facts_key').notNull(),
    createdAt: ts('created_at').notNull(),
    createdBy: text('created_by').references(() => principals.id, { onDelete: 'set null' }),
  },
  (t) => [
    primaryKey({ name: 'finance_purchase_pairs_pk', columns: [t.dossierId, t.bankLineId] }),
    index('finance_purchase_pairs_line_idx').on(t.bankLineId),
  ],
);

/**
 * A VAT return the owner or the accountant marked *Filed* (Whombat files nothing): its figures as they stood then,
 * frozen with the journal's cut-off, and the settlement drafted for it. A row is never deleted: taking *Filed* back sets
 * `withdrawn_at`, and at most one row per period is live.
 */
export const financeVatFilings = pgTable(
  'finance_vat_filings',
  {
    id: text('id').primaryKey(),
    burrowId: burrowId(),
    adminId: text('admin_id')
      .notNull()
      .references(() => financeAdministrations.id),
    /** `2027-Q1`, `2027-01` or `2027`. */
    periodKey: text('period_key').notNull(),
    filedOn: day('filed_on').notNull(),
    filedBy: text('filed_by').$type<'owner' | 'accountant'>().notNull(),
    /** 5g as filed, in whole euros (cents); null when the return was marked filed without one. */
    fiveG: amount('five_g'),
    /** 5g as the books gave it when filed, whole euros (cents); null when the return had none. */
    computedFiveG: amount('computed_five_g'),
    /** The same in cents, before rounding to whole euros. */
    computedFiveGCents: amount('computed_five_g_cents'),
    rubrics: jsonb('rubrics').$type<VatRubricRow[]>().notNull(),
    manual: jsonb('manual').$type<VatManualFigure[]>().notNull(),
    /** The last entry number the frozen figures include. */
    cutoffEntryNumber: integer('cutoff_entry_number').notNull(),
    /** The settlement drafted when filed; null when nothing was needed. */
    settlementProposalId: text('settlement_proposal_id').references(() => financeProposals.id),
    /** Bank accounts the owner confirmed had no movement up to the period's end, as they stood then. */
    quietAccounts: jsonb('quiet_accounts')
      .$type<{ bankAccountId: string; bankAccountName: string; lastDay: string | null }[]>()
      .notNull()
      .default([]),
    /**
     * The day the first booking made after filing that changes the return's figures was posted, set once: the day the
     * mistake was found, from which a correction's eight weeks count.
     */
    changeFoundOn: day('change_found_on'),
    /**
     * The corrections of earlier returns marked filed this return took in when it was filed (up to €1,000, which the
     * panel says go in the next return): each return's period and the VAT in cents, so they count once.
     */
    includedCorrections: jsonb('included_corrections')
      .$type<{ period: string; vat: number }[]>()
      .notNull()
      .default([]),
    createdAt: ts('created_at').notNull(),
    createdBy: text('created_by').references(() => principals.id, { onDelete: 'set null' }),
    withdrawnAt: ts('withdrawn_at'),
  },
  (t) => [
    uniqueIndex('finance_vat_filings_live_idx')
      .on(t.adminId, t.periodKey)
      .where(sql`${t.withdrawnAt} is null`),
    index('finance_vat_filings_burrow_idx').on(t.burrowId, t.adminId),
    check('finance_vat_filings_filed_by', sql`${t.filedBy} in ('owner', 'accountant')`),
  ],
);

/**
 * The VAT period a settlement booked by hand counts for, stored the first time it is counted (`vat-filing/
 * attribution.ts`), so a later change of cadence never moves it to another period. `opening` for the balance from
 * before the books.
 */
export const financeVatSettledPeriods = pgTable(
  'finance_vat_settled_periods',
  {
    entryId: text('entry_id')
      .primaryKey()
      .references(() => financeEntries.id),
    burrowId: keptBurrowId(),
    adminId: text('admin_id')
      .notNull()
      .references(() => financeAdministrations.id),
    periodKey: text('period_key').notNull(),
    countedAt: ts('counted_at').notNull(),
  },
  (t) => [index('finance_vat_settled_periods_admin_idx').on(t.adminId, t.periodKey)],
);

/** A provisional tax assessment the owner entered, for *Set aside*: one per business, tax and year. */
export const financeTaxAssessments = pgTable(
  'finance_tax_assessments',
  {
    id: text('id').primaryKey(),
    burrowId: burrowId(),
    adminId: text('admin_id')
      .notNull()
      .references(() => financeAdministrations.id),
    kind: text('kind').$type<'vpb' | 'income_tax'>().notNull(),
    periodFrom: day('period_from').notNull(),
    periodTo: day('period_to').notNull(),
    amount: amount('amount').notNull(),
    /** For income tax: what the owner paid on it, as they entered it. Corporate tax reads the books. */
    paid: amount('paid'),
    updatedAt: ts('updated_at').notNull(),
    updatedBy: text('updated_by').references(() => principals.id, { onDelete: 'set null' }),
  },
  (t) => [
    uniqueIndex('finance_tax_assessments_year_idx').on(t.adminId, t.kind, t.periodFrom),
    index('finance_tax_assessments_burrow_idx').on(t.burrowId, t.adminId),
    check('finance_tax_assessments_kind', sql`${t.kind} in ('vpb', 'income_tax')`),
    check('finance_tax_assessments_span', sql`${t.periodTo} >= ${t.periodFrom}`),
  ],
);
