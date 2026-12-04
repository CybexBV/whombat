/**
 * The same answer for a supplier's other invoices (session minor 74, `FINANCE_SAME_SUPPLIER_MINOR`): once the owner
 * answers “Which business?” for one invoice, Whombat offers to give the same answer to the other invoices from that
 * supplier that still wait for it.
 * - `sameSupplier` on a dossier's answer (`finance.dossiersRoute`, and `finance.dossiersAct` with `private`): the
 *   supplier, the side, the answer and the invoices counted, so the offer is the box's own.
 * - `finance.dossiersSameSupplier`: the owner's yes to that offer. It sends the offer back, and answers each invoice
 *   it listed that still waits as if the owner had answered it alone; nothing it didn't list.
 * Part of `financeEndpoints`, kept in its own file so `contracts/finance.ts` stays under the file-size cap.
 */
import { z } from 'zod';
import { Count } from '../domain/common.js';
import { FinanceAdministrationId, FinanceCounterpartyId, FinanceDossierId } from '../domain/index.js';
import { BurrowParam, endpoint } from './endpoint.js';

const B = z.object({ burrow: BurrowParam });
const P = '/burrows/:burrow/finance';

/** The most invoices one offer lists and one yes answers; the rest wait for the next yes. */
export const FINANCE_SAME_SUPPLIER_MAX = 200;

/** The answer given to one invoice, for the others: a business, or private (for none of the businesses). */
export const FinanceSameSupplierAnswer = z.discriminatedUnion('to', [
  z.strictObject({ to: z.literal('business'), administrationId: FinanceAdministrationId }),
  z.strictObject({ to: z.literal('private') }),
]);
export type FinanceSameSupplierAnswer = z.infer<typeof FinanceSameSupplierAnswer>;

/** What the owner buys from the supplier (or a document whose kind wasn't told), or what the owner sells them. */
export const FinanceSameSupplierSide = z.enum(['bought', 'sold']);
export type FinanceSameSupplierSide = z.infer<typeof FinanceSameSupplierSide>;

/** The invoices one offer counted, oldest first: a yes answers these and never one that came after. */
const OfferedIds = z.array(FinanceDossierId).min(1).max(FINANCE_SAME_SUPPLIER_MAX);

/**
 * After a person's answer to “Which business?”: the other invoices from the same supplier, on the same side, that still
 * wait for that question and may take that answer. Only when at least one waits.
 */
export const FinanceSameSupplier = z.object({
  counterpartyId: FinanceCounterpartyId,
  /** The supplier's name as Finance knows it; null when it has none. */
  name: z.string().max(200).nullable(),
  side: FinanceSameSupplierSide,
  /** The answer the owner gave the one invoice, which a yes gives the others. */
  answer: FinanceSameSupplierAnswer,
  /** The ones a yes answers, oldest first, at most `FINANCE_SAME_SUPPLIER_MAX`. */
  dossierIds: OfferedIds,
  /** How many wait in all: more than `dossierIds` holds when past the bound. */
  waiting: z.number().int().min(1),
});
export type FinanceSameSupplier = z.infer<typeof FinanceSameSupplier>;

/** The owner's yes: the offer as it was shown. */
export const FinanceSameSupplierBody = z.strictObject({
  counterpartyId: FinanceCounterpartyId,
  side: FinanceSameSupplierSide,
  answer: FinanceSameSupplierAnswer,
  dossierIds: OfferedIds,
});
export type FinanceSameSupplierBody = z.infer<typeof FinanceSameSupplierBody>;

/** What the yes did. Listed invoices that changed since the offer (placed, set aside, booked) were left as they are. */
export const FinanceSameSupplierDone = z.object({
  /** Answered now. */
  done: Count,
  /** Still waiting for the same answer afterwards (past the bound, or arrived since): another yes answers them. */
  left: Count,
  /** The offer for those left, when there are any. */
  next: FinanceSameSupplier.optional(),
});
export type FinanceSameSupplierDone = z.infer<typeof FinanceSameSupplierDone>;

export const financeSameSupplierEndpoints = {
  dossiersSameSupplier: endpoint({
    id: 'finance.dossiersSameSupplier',
    method: 'POST',
    path: `${P}/dossiers/:dossierId/same-supplier`,
    summary:
      'Give the invoices an offer listed, from this dossier’s supplier and still waiting for “Which business?”, the same answer (owner only).',
    params: B.extend({ dossierId: FinanceDossierId }),
    body: FinanceSameSupplierBody,
    response: FinanceSameSupplierDone,
  }),
} as const;
