/**
 * “Which business?” in bulk (session minor 91, `FINANCE_BUSINESS_GROUPS_MINOR`): To do puts the questions it can answer
 * many at a time in groups, by the person the documents are addressed to (none of the businesses) or else by their
 * supplier (`@whombat/core/finance` `whichBusinessGroups`).
 * - `businessGroups` on To do's first page: each group with its documents, oldest first.
 * - `finance.dossiersAnswerGroup`: the owner's answer for a group, a business or *Private*, for the documents they kept
 *   ticked. Each is answered as answering it alone would; one that changed since To do showed it is left as it is.
 * - `paidFrom` on a document's page: the business whose account paid an invoice that waits for “Which business?”.
 * - `why` on a group and `businessReasons` on a document's page (from session minor 108): Whombat's reasons for each
 *   choice and the likely one, from evidence the box has (`@whombat/core/finance` `whichBusinessReasons`).
 * Part of `financeEndpoints`, kept in its own file so `contracts/finance.ts` stays under the file-size cap.
 */
import { z } from 'zod';
import { Count } from '../domain/common.js';
import {
  CurrencyCode,
  FINANCE_ADMINISTRATIONS_MAX,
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

/**
 * What a reason for a choice rests on: the business's account paid them (`paid_from`), they are sent to its own address
 * (`billed_to`), the supplier's earlier ones went to it (`earlier_invoices`); for *Private*, they are addressed to a
 * person who is none of the businesses (`addressed_to_person`) or the supplier's earlier ones were private
 * (`earlier_private`).
 */
export const FinanceBusinessReasonWhy = z.enum([
  'paid_from',
  'billed_to',
  'earlier_invoices',
  'addressed_to_person',
  'earlier_private',
]);
export type FinanceBusinessReasonWhy = z.infer<typeof FinanceBusinessReasonWhy>;

export const FinanceBusinessReason = z.object({
  /** The business it speaks for; null for *Private*. */
  administrationId: FinanceAdministrationId.nullable(),
  why: FinanceBusinessReasonWhy,
  /** How many documents it rests on: of these, or of the supplier's earlier ones. */
  count: z.number().int().min(1),
});
export type FinanceBusinessReason = z.infer<typeof FinanceBusinessReason>;

/** Whombat's reasons for the choices of “Which business?”, the strongest first, and the answer they point to. */
export const FinanceBusinessReasons = z.object({
  reasons: z.array(FinanceBusinessReason).max(3 * FINANCE_ADMINISTRATIONS_MAX + 2),
  likely: FinanceSameSupplierAnswer.nullable(),
});
export type FinanceBusinessReasons = z.infer<typeof FinanceBusinessReasons>;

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
  /** The person's or the supplier's name as most of its documents write it; null when unknown. */
  name: z.string().max(200).nullable(),
  /** Oldest first, at most `FINANCE_BUSINESS_GROUP_MAX`. */
  dossiers: z.array(FinanceBusinessGroupDossier).min(1).max(FINANCE_BUSINESS_GROUP_MAX),
  /** How many wait in the group in all: more than `dossiers` holds when past the bound. */
  waiting: z.number().int().min(1),
  /** Whombat's reasons for each choice and the likely one (from session minor 108). */
  why: FinanceBusinessReasons.optional(),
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
