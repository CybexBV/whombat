/**
 * The accountant's documents in Finance (session minor `FINANCE_ACCOUNTANT_MINOR`): reading a business's documents from
 * its accountant with what Finance found in them, one file with its facts, the owner's answers about a file, the owner's
 * press on a finding, and a ZIP under review. Owner only, with no assistant form: what is kept, which business a file
 * belongs to and what a finding changes are the owner's own calls. Kept in its own file so `finance.ts` stays under the
 * file-size cap.
 *
 * Files arrive through `finance.documentsUpload` with purpose `accountant` (one file, archived like any document) or
 * `accountant_zip` (a ZIP held apart for review, never archived itself; its `stream_done.output` is
 * `FinanceAccountantBatchStored`).
 */
import { z } from 'zod';
import {
  AccountantDocKind,
  AccountantFact,
  AccountantFileRole,
  AccountantPeriod,
  FinanceAccountantBatch,
  FinanceAccountantFile,
  FinanceAccountantFinding,
  FinanceAccountantGroup,
} from '../domain/finance-accountant.js';
import {
  FinanceAccountantBatchId,
  FinanceAccountantFileId,
  FinanceAdministrationId,
  MinorAmount,
} from '../domain/finance-types.js';
import { BurrowParam, endpoint } from './endpoint.js';
import { FinanceUploadId } from './finance-uploads.js';

const B = z.object({ burrow: BurrowParam });
const P = '/burrows/:burrow/finance';

/** A ZIP upload's `stream_done.output`: the review it became. */
export const FinanceAccountantBatchStored = z.object({
  uploadId: FinanceUploadId,
  batchId: FinanceAccountantBatchId,
});
export type FinanceAccountantBatchStored = z.infer<typeof FinanceAccountantBatchStored>;

export const FinanceAccountantQuery = z.object({
  administrationId: FinanceAdministrationId,
  /** One fiscal year (by the year it starts in); left out: every year. */
  fiscalYear: z.coerce.number().int().min(1900).max(2999).optional(),
});
export type FinanceAccountantQuery = z.infer<typeof FinanceAccountantQuery>;

export const FinanceAccountantList = z.object({
  groups: z.array(FinanceAccountantGroup).max(1000),
  /** Files without a group yet: still being read, or waiting for the owner. */
  loose: z.array(FinanceAccountantFile).max(1000),
  findings: z.array(FinanceAccountantFinding).max(500),
  /** The fiscal years the business has documents of, newest first, for the year picker. */
  years: z.array(z.number().int().min(1900).max(2999)).max(100),
  /** Files on the box that wait for the owner to choose their business (in no business yet). */
  heldElsewhere: z.number().int().min(0),
  /** Whether AI may read this business's documents (its own setting): what `waits_for_ai` and `unread` mean. */
  aiReading: z.boolean(),
  /** The box's ZIPs still being read, reviewed or added, newest first, so any device can open their review. */
  reviews: z
    .array(FinanceAccountantBatch.pick({ id: true, name: true, status: true, expiresAt: true }))
    .max(20),
});
export type FinanceAccountantList = z.infer<typeof FinanceAccountantList>;

export const FinanceAccountantHeldQuery = z.object({
  limit: z.coerce.number().int().min(1).max(500).optional(),
});
export const FinanceAccountantHeld = z.object({ files: z.array(FinanceAccountantFile).max(500) });
export type FinanceAccountantHeld = z.infer<typeof FinanceAccountantHeld>;

export const FinanceAccountantFileView = z.object({
  file: FinanceAccountantFile,
  facts: z.array(AccountantFact).max(400),
  /** Other files of the same filing: earlier and later versions, its copies, approval and receipts. */
  related: z.array(FinanceAccountantFile).max(200),
  findings: z.array(FinanceAccountantFinding).max(50),
});
export type FinanceAccountantFileView = z.infer<typeof FinanceAccountantFileView>;

/**
 * The owner's answer about one file:
 * - `assign`: the business it belongs to (a held file, or one in the wrong business); null keeps it in none;
 * - `describe`: what it is and its part in its filing, when the rules or AI got it wrong or couldn't tell;
 * - `set_period`: the period it is about (an `ambiguous_period`);
 * - `make_current`: this version of the filing is the current one (an earlier one the accountant meant after all);
 * - `read_with_ai`: read it with AI now (only where the business allows it);
 * - `private`: a person's own file, never read for a business or with AI, kept in no business;
 * - `remove`: no longer among the accountant's documents. The original stays in the archive, as every original does.
 */
export const FinanceAccountantFileActBody = z.strictObject({
  expectedVersion: z.number().int().min(1),
  action: z.discriminatedUnion('type', [
    z.strictObject({ type: z.literal('assign'), administrationId: FinanceAdministrationId.nullable() }),
    z.strictObject({
      type: z.literal('describe'),
      kind: AccountantDocKind,
      role: AccountantFileRole.optional(),
    }),
    z.strictObject({ type: z.literal('set_period'), period: AccountantPeriod }),
    z.strictObject({ type: z.literal('make_current') }),
    z.strictObject({ type: z.literal('read_with_ai') }),
    z.strictObject({ type: z.literal('private') }),
    z.strictObject({ type: z.literal('remove') }),
  ]),
});
export type FinanceAccountantFileActBody = z.infer<typeof FinanceAccountantFileActBody>;

export const FinanceAccountantFileActAnswer = z.object({ file: FinanceAccountantFile });

/**
 * The owner's press on a finding, with what they saw (its figures and its `digest`): `apply` runs its suggestion through
 * Finance's own change for it (refused as stale when anything it shows changed since), `dismiss` puts it away until it
 * changes, `reopen` brings a dismissed one back.
 */
export const FinanceAccountantFindingActBody = z.strictObject({
  administrationId: FinanceAdministrationId,
  key: z.string().min(1).max(60),
  action: z.enum(['apply', 'dismiss', 'reopen']),
  expected: z.strictObject({
    ours: MinorAmount.nullable(),
    theirs: MinorAmount.nullable(),
    digest: z.string().min(1).max(32),
  }),
});
export type FinanceAccountantFindingActBody = z.infer<typeof FinanceAccountantFindingActBody>;

export const FinanceAccountantFindingActAnswer = z.object({ finding: FinanceAccountantFinding });

/**
 * The owner's decision on a ZIP under review: each folder's business (null or `include: false` leaves it out), the
 * files left out one by one, then `add` (the chosen files are read into their businesses) or `drop` (nothing of it is
 * kept). A ZIP's choices can be saved without deciding (`save`), so a long review survives a reload.
 */
export const FinanceAccountantBatchDecideBody = z.strictObject({
  expectedVersion: z.number().int().min(1),
  decision: z.enum(['save', 'add', 'drop']),
  folders: z
    .array(
      z.strictObject({
        key: z.string().max(500),
        administrationId: FinanceAdministrationId.nullable(),
        include: z.boolean(),
      }),
    )
    .max(200)
    .optional(),
  /** Files left out on their own, by their path in the ZIP. */
  exclude: z.array(z.string().max(500)).max(3000).optional(),
  /** Files taken in again after they were left out (a private-person file needs this, one by one). */
  include: z.array(z.string().max(500)).max(3000).optional(),
});
export type FinanceAccountantBatchDecideBody = z.infer<typeof FinanceAccountantBatchDecideBody>;

export const FinanceAccountantBatchAnswer = z.object({ batch: FinanceAccountantBatch });

export const financeAccountantEndpoints = {
  accountant: endpoint({
    id: 'finance.accountant',
    method: 'GET',
    path: `${P}/accountant`,
    summary:
      'A business’s documents from its accountant, grouped per filing, with what Finance found comparing them with the books (owner only, session minor FINANCE_ACCOUNTANT_MINOR).',
    params: B,
    query: FinanceAccountantQuery,
    response: FinanceAccountantList,
  }),
  accountantHeld: endpoint({
    id: 'finance.accountantHeld',
    method: 'GET',
    path: `${P}/accountant/held`,
    summary: 'The accountant’s documents that wait for the owner to choose their business.',
    params: B,
    query: FinanceAccountantHeldQuery,
    response: FinanceAccountantHeld,
  }),
  accountantFile: endpoint({
    id: 'finance.accountantFile',
    method: 'GET',
    path: `${P}/accountant/files/:fileId`,
    summary:
      'One of the accountant’s documents: its facts with where each stands, its related files and findings.',
    params: B.extend({ fileId: FinanceAccountantFileId }),
    response: FinanceAccountantFileView,
  }),
  accountantFileAct: endpoint({
    id: 'finance.accountantFileAct',
    method: 'POST',
    path: `${P}/accountant/files/:fileId`,
    summary:
      'The owner’s answer about one of the accountant’s documents: its business, what it is, its period, the current version, AI reading, private or removed.',
    params: B.extend({ fileId: FinanceAccountantFileId }),
    body: FinanceAccountantFileActBody,
    response: FinanceAccountantFileActAnswer,
  }),
  accountantFindingAct: endpoint({
    id: 'finance.accountantFindingAct',
    method: 'POST',
    path: `${P}/accountant/findings`,
    summary:
      'The owner’s press on a finding: apply its suggestion through Finance’s own change, dismiss it, or bring it back. Nothing is booked, filed or marked otherwise.',
    params: B,
    body: FinanceAccountantFindingActBody,
    response: FinanceAccountantFindingActAnswer,
  }),
  accountantBatch: endpoint({
    id: 'finance.accountantBatch',
    method: 'GET',
    path: `${P}/accountant/batches/:batchId`,
    summary:
      'A ZIP of the accountant’s documents under review: its folders, files and the owner’s choices so far.',
    params: B.extend({ batchId: FinanceAccountantBatchId }),
    response: FinanceAccountantBatchAnswer,
  }),
  accountantBatchDecide: endpoint({
    id: 'finance.accountantBatchDecide',
    method: 'POST',
    path: `${P}/accountant/batches/:batchId`,
    summary:
      'The owner’s choices for a ZIP under review, and adding the chosen files to their businesses or dropping the ZIP.',
    params: B.extend({ batchId: FinanceAccountantBatchId }),
    body: FinanceAccountantBatchDecideBody,
    response: FinanceAccountantBatchAnswer,
  }),
} as const;
