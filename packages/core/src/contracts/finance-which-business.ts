/**
 * “Which business?” in bulk (session minor 89, `FINANCE_BUSINESS_GROUPS_MINOR`): To do puts the questions it can answer
 * many at a time in groups, by the person the documents are addressed to (none of the businesses) or else by their
 * supplier (`@whombat/core/finance` `whichBusinessGroups`).
 * - `businessGroups` on To do's first page: each group with its documents, oldest first.
 * - `finance.dossiersAnswerGroup`: the owner's answer for a group, a business or *Private*, for the documents they kept
 *   ticked. Each is answered as answering it alone would; one that changed since To do showed it is left as it is.
 * - `paidFrom` on a document's page: the business whose account paid an invoice that waits for “Which business?”.
 * Part of `financeEndpoints`, kept in its own file so `contracts/finance.ts` stays under the file-size cap.
 */
import { z } from 'zod';
import { Count } from '../domain/common.js';
import {
  CurrencyCode,
  FinanceAdministrationId,
  FinanceBankLine,
  FinanceDate,
  FinanceDossierId,
  MinorAmount,
} from '../domain/finance.js';
import { FinanceCounterpartyId } from '../domain/finance-types.js';
import { BurrowParam, endpoint } from './endpoint.js';
import { FinanceSameSupplierAnswer } from './finance-same-supplier.js';

const B = z.object({ burrow: BurrowParam });
const P = '/burrows/:burrow/finance';

/** The most groups To do lists, largest first. */
export const FINANCE_BUSINESS_GROUPS_MAX = 50;
/** The most documents one group lists and one answer takes; the rest wait for the next answer. */
export const FINANCE_BUSINESS_GROUP_MAX = 200;

/** The payment of an invoice: the business whose account it came from, and the bank line. */
export const FinancePaidFrom = z.object({
  administrationId: FinanceAdministrationId,
  bankLine: FinanceBankLine,
});
export type FinancePaidFrom = z.infer<typeof FinancePaidFrom>;

/** One document in a group, as its list shows it, with the version the answer is given against. */
export const FinanceBusinessGroupDossier = z.object({
  id: FinanceDossierId,
  version: z.number().int().min(1),
  counterpartyId: FinanceCounterpartyId.nullable(),
  /** The supplier's name as Finance knows it, else as read; null when neither. */
  supplierName: z.string().max(200).nullable(),
  invoiceNumber: z.string().max(80).nullable(),
  issueDate: FinanceDate.nullable(),
  totalGross: MinorAmount.nullable(),
  currency: CurrencyCode.nullable(),
  /** The business whose account paid it, when To do knows its one payment. Evidence only: nothing is answered by it. */
  paidFromAdministrationId: FinanceAdministrationId.nullable(),
});
export type FinanceBusinessGroupDossier = z.infer<typeof FinanceBusinessGroupDossier>;

export const FinanceBusinessGroupBy = z.enum(['addressee', 'supplier']);
export type FinanceBusinessGroupBy = z.infer<typeof FinanceBusinessGroupBy>;

/**
 * Documents waiting for “Which business?” that one answer can settle: addressed to the same person who is none of the
 * businesses (`addressee`; answering never marks a supplier), or else from the same supplier (`supplier`). A document is
 * in one group at most; each group holds two or more.
 */
export const FinanceBusinessGroup = z.object({
  by: FinanceBusinessGroupBy,
  /** What the group is, as the box tells it again when the answer comes. */
  key: z.string().min(1).max(400),
  /** The person's name as the newest document gives it, or the supplier's name; null when unknown. */
  name: z.string().max(200).nullable(),
  /** Oldest first, at most `FINANCE_BUSINESS_GROUP_MAX`. */
  dossiers: z.array(FinanceBusinessGroupDossier).min(1).max(FINANCE_BUSINESS_GROUP_MAX),
  /** How many wait in the group in all: more than `dossiers` holds when past the bound. */
  waiting: z.number().int().min(1),
});
export type FinanceBusinessGroup = z.infer<typeof FinanceBusinessGroup>;

/** The owner's answer for a group: a business, or private, for the documents shown and kept ticked. */
export const FinanceAnswerGroupBody = z.strictObject({
  by: FinanceBusinessGroupBy,
  key: z.string().min(1).max(400),
  answer: FinanceSameSupplierAnswer,
  dossiers: z
    .array(z.strictObject({ id: FinanceDossierId, version: z.number().int().min(1) }))
    .min(1)
    .max(FINANCE_BUSINESS_GROUP_MAX)
    .refine((list) => new Set(list.map((d) => d.id)).size === list.length, 'Each document once.'),
});
export type FinanceAnswerGroupBody = z.infer<typeof FinanceAnswerGroupBody>;

export const FinanceAnswerGroupDone = z.object({
  /** Answered now. */
  done: Count,
  /** Listed but changed since To do showed them (answered elsewhere, edited, no longer in the group): left as they are. */
  changed: Count,
  /** Whether the supplier is now one whose next private-looking mail is left alone: *Private* for all it had waiting. */
  supplierPrivate: z.boolean(),
});
export type FinanceAnswerGroupDone = z.infer<typeof FinanceAnswerGroupDone>;

export const financeWhichBusinessEndpoints = {
  dossiersAnswerGroup: endpoint({
    id: 'finance.dossiersAnswerGroup',
    method: 'POST',
    path: `${P}/dossiers/answer-group`,
    summary:
      'Answer “Which business?” for a group To do showed (owner only): each listed document that still waits gets the answer as if answered alone.',
    params: B,
    body: FinanceAnswerGroupBody,
    response: FinanceAnswerGroupDone,
  }),
} as const;
