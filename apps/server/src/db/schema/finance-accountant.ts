/**
 * The accountant's documents in Finance (docs/architecture/finance.md, “The accountant's documents”): the files of a
 * business's accountant with what Finance read in them, the filings they group into, a ZIP waiting for the owner's
 * review, and the owner's marks on what Finance found. Made by migration `0143_finance_accountant`, expand-only: the
 * release before it never reads these tables. Changed only through the commit pipeline.
 *
 * A file's original is a `finance_documents` row like every other original, kept for good; removing a file from the
 * accountant's documents only marks its row (`removed_at`). A ZIP under review is not an original: its bytes stay in
 * the review's own folder until the owner adds or drops it, and only the files they choose become originals.
 */
import type {
  AccountantBatchEntry,
  AccountantBatchFolder,
  AccountantBatchProblemCode,
  AccountantDocKind,
  AccountantFactEvidence,
  AccountantFileProblem,
  AccountantFileRole,
  AccountantIdentifiers,
  AccountantReadSource,
  AccountantReadState,
  AccountantTopic,
  FinanceAccountantBatch,
} from '@whombat/core';
import { sql } from 'drizzle-orm';
import {
  bigint,
  bigserial,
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
import { financeAdministrations, financeDocuments } from './finance';
import { principals } from './principals';
import { burrows } from './tenancy';

const burrowId = () =>
  text('burrow_id')
    .notNull()
    .references(() => burrows.id, { onDelete: 'cascade' });
const day = (name: string) => date(name, { mode: 'string' });
const amount = (name: string) => bigint(name, { mode: 'number' });

/** What a ZIP under review holds, as the review shows it: its folders and files with the owner's choices. */
export interface AccountantBatchManifest {
  folders: AccountantBatchFolder[];
  entries: AccountantBatchEntry[];
}

/**
 * A ZIP of the accountant's documents under review. Its bytes are in the batch folder under Finance's own home, named by
 * the batch's id, and are removed when the owner adds or drops it or it expires; the row stays as its trail.
 */
export const financeAccountantBatches = pgTable(
  'finance_accountant_batches',
  {
    id: text('id').primaryKey(),
    burrowId: burrowId(),
    name: text('name').notNull(),
    size: bigint('size', { mode: 'number' }).notNull(),
    sha256: text('sha256').notNull(),
    /** The business the owner uploaded it in: a hint for the review, never a decision. */
    adminHint: text('admin_hint').references(() => financeAdministrations.id),
    status: text('status').$type<FinanceAccountantBatch['status']>().notNull(),
    problem: jsonb('problem').$type<{ code: AccountantBatchProblemCode; at: string | null }>(),
    manifest: jsonb('manifest').$type<AccountantBatchManifest>(),
    /** How many of its files were added to a business. */
    added: integer('added').notNull().default(0),
    version: integer('version').notNull().default(1),
    madeAt: ts('made_at').notNull(),
    madeBy: text('made_by').references(() => principals.id, { onDelete: 'set null' }),
    expiresAt: ts('expires_at').notNull(),
    decidedAt: ts('decided_at'),
    decidedBy: text('decided_by').references(() => principals.id, { onDelete: 'set null' }),
    updatedAt: ts('updated_at').notNull(),
  },
  (t) => [index('finance_accountant_batches_burrow_idx').on(t.burrowId, t.status)],
);

/**
 * One filing or event of a business (a period's VAT return, a year's annual accounts) that the accountant's files
 * about it share. `group_key` names it within the business (`vat:2026-Q3`, `annual_accounts:2025`).
 */
export const financeAccountantGroups = pgTable(
  'finance_accountant_groups',
  {
    id: text('id').primaryKey(),
    burrowId: burrowId(),
    adminId: text('admin_id')
      .notNull()
      .references(() => financeAdministrations.id),
    topic: text('topic').$type<AccountantTopic>().notNull(),
    groupKey: text('group_key').notNull(),
    periodFrom: day('period_from'),
    periodTo: day('period_to'),
    periodKey: text('period_key'),
    fiscalYear: integer('fiscal_year'),
    /** The current version of the filing itself; null while the group holds only papers around one. */
    mainFileId: text('main_file_id'),
    createdAt: ts('created_at').notNull(),
    updatedAt: ts('updated_at').notNull(),
  },
  (t) => [uniqueIndex('finance_accountant_groups_key_idx').on(t.adminId, t.groupKey)],
);

/**
 * One file from the accountant in one business (or in none while the owner chooses, `admin_id` null). The same bytes
 * are one live row per box: a second upload of them finds this one.
 */
export const financeAccountantFiles = pgTable(
  'finance_accountant_files',
  {
    id: text('id').primaryKey(),
    burrowId: burrowId(),
    adminId: text('admin_id').references(() => financeAdministrations.id),
    documentId: text('document_id')
      .notNull()
      .references(() => financeDocuments.id),
    /** The review it came in, when it came in a ZIP. */
    batchId: text('batch_id'),
    /** Its path in that ZIP, folders included. */
    path: text('path'),
    name: text('name').notNull(),
    kind: text('kind').$type<AccountantDocKind>().notNull(),
    role: text('role').$type<AccountantFileRole>().notNull(),
    topic: text('topic').$type<AccountantTopic>().notNull(),
    readSource: text('read_source').$type<AccountantReadSource>(),
    readState: text('read_state').$type<AccountantReadState>().notNull(),
    periodFrom: day('period_from'),
    periodTo: day('period_to'),
    periodKey: text('period_key'),
    fiscalYear: integer('fiscal_year'),
    groupId: text('group_id').references(() => financeAccountantGroups.id),
    supersededBy: text('superseded_by'),
    reference: text('reference'),
    /** When the file says it was made or answered, as it writes it (ISO time, or the filing's own stamp). */
    stampedAt: text('stamped_at'),
    identifiers: jsonb('identifiers').$type<AccountantIdentifiers>().notNull(),
    problems: jsonb('problems').$type<AccountantFileProblem[]>().notNull().default(sql`'[]'::jsonb`),
    /** AI's explanation of what the file is, for a file AI read. */
    explanation: text('explanation'),
    /** When the owner asked AI to read it (or Finance queued it for AI), until the read ends. */
    aiRequestedAt: ts('ai_requested_at'),
    aiAttempts: integer('ai_attempts').notNull().default(0),
    /** When the owner said this version of its filing is the current one (over a newer one). */
    madeCurrentAt: ts('made_current_at'),
    /** When the owner placed this file in its business themselves, so a later read keeps their choice. */
    placedAt: ts('placed_at'),
    privateAt: ts('private_at'),
    removedAt: ts('removed_at'),
    version: integer('version').notNull().default(1),
    addedAt: ts('added_at').notNull(),
    addedBy: text('added_by').references(() => principals.id, { onDelete: 'set null' }),
    updatedAt: ts('updated_at').notNull(),
  },
  (t) => [
    uniqueIndex('finance_accountant_files_document_idx')
      .on(t.burrowId, t.documentId)
      .where(sql`${t.removedAt} is null`),
    index('finance_accountant_files_admin_idx').on(t.adminId, t.groupId),
    index('finance_accountant_files_state_idx').on(t.burrowId, t.readState),
  ],
);

/**
 * What Finance read in a file: one row per fact, with where it stands. Written whole for a file each time it is read
 * (its earlier facts of the same source are replaced).
 */
export const financeAccountantFacts = pgTable(
  'finance_accountant_facts',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    burrowId: burrowId(),
    fileId: text('file_id')
      .notNull()
      .references(() => financeAccountantFiles.id),
    key: text('key').notNull(),
    valueType: text('value_type').$type<'amount' | 'date' | 'text'>().notNull(),
    amount: amount('amount'),
    currency: text('currency'),
    day: day('day'),
    text: text('text'),
    source: text('source').$type<AccountantReadSource>().notNull(),
    evidence: jsonb('evidence').$type<AccountantFactEvidence>().notNull(),
    createdAt: ts('created_at').notNull(),
  },
  (t) => [index('finance_accountant_facts_file_idx').on(t.fileId)],
);

/**
 * The owner's marks on a finding: dismissed (until what it shows changes) or done (its suggestion was applied), with
 * the figures it had then and its digest (every row and day it showed).
 */
export const financeAccountantFindingMarks = pgTable(
  'finance_accountant_finding_marks',
  {
    burrowId: burrowId(),
    adminId: text('admin_id')
      .notNull()
      .references(() => financeAdministrations.id),
    key: text('key').notNull(),
    state: text('state').$type<'dismissed' | 'done'>().notNull(),
    ours: amount('ours'),
    theirs: amount('theirs'),
    digest: text('digest').notNull(),
    markedAt: ts('marked_at').notNull(),
    markedBy: text('marked_by').references(() => principals.id, { onDelete: 'set null' }),
  },
  (t) => [primaryKey({ columns: [t.adminId, t.key] })],
);
