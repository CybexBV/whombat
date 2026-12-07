/**
 * The same answer for a supplier's other invoices (session minor 74, `FINANCE_SAME_SUPPLIER_MINOR`): once the owner
 * answers “Which business?” for one document bought from a supplier (an invoice, a credit note, a receipt), Whombat
 * offers to give the same answer to the other documents that supplier sent that still wait for it. A sale offers none.
 * - `sameSupplier` on a dossier's answer (`finance.dossiersRoute`, and `finance.dossiersAct` with `private`): the
 *   supplier, the answer and the invoices counted, so the offer is the box's own.
 * - `finance.dossiersSameSupplier`: the owner's yes to that offer. It sends the offer back, and answers each invoice
 *   it listed that still waits as if the owner had answered it alone; nothing it didn't list.
 * From session minor 108 (`FINANCE_DOCUMENT_GUESSES_MINOR`) the offer carries each invoice's version and the yes sends
 * them back: one changed since (read again, edited) is left as it is and offered again as it is now.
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

/** The invoices one offer counted, oldest first: a yes answers these and never one that came after. */
const OfferedIds = z.array(FinanceDossierId).min(1).max(FINANCE_SAME_SUPPLIER_MAX);

/** The version of each offered invoice, in the order of its ids, as the offer read it. */
const OfferedVersions = z.array(z.number().int().min(1)).min(1).max(FINANCE_SAME_SUPPLIER_MAX);

/**
 * After a person's answer to “Which business?” for something bought: the other documents bought from the same supplier
 * that still wait for that question and may take that answer. Only when at least one waits.
 */
export const FinanceSameSupplier = z.object({
  counterpartyId: FinanceCounterpartyId,
  /** The supplier's name as Finance knows it; null when it has none. */
  name: z.string().max(200).nullable(),
  /** The answer the owner gave the one invoice, which a yes gives the others. */
  answer: FinanceSameSupplierAnswer,
  /** The ones a yes answers, oldest first, at most `FINANCE_SAME_SUPPLIER_MAX`. */
  dossierIds: OfferedIds,
  /**
   * The version of each of `dossierIds`, in their order (from session minor 108), which the yes sends back. Without
   * them an app offers no *Private* for the others: it couldn't hold the yes to the invoices as it showed them.
   */
  versions: OfferedVersions.optional(),
  /** How many wait in all: more than `dossierIds` holds when past the bound. */
  waiting: z.number().int().min(1),
});
export type FinanceSameSupplier = z.infer<typeof FinanceSameSupplier>;

/** The owner's yes: the offer as it was shown, with its versions when it had them. */
export const FinanceSameSupplierBody = z
  .strictObject({
    counterpartyId: FinanceCounterpartyId,
    answer: FinanceSameSupplierAnswer,
    dossierIds: OfferedIds,
    versions: OfferedVersions.optional(),
  })
  .refine((b) => b.versions === undefined || b.versions.length === b.dossierIds.length, {
    message: 'One version for each invoice.',
    path: ['versions'],
  });
export type FinanceSameSupplierBody = z.infer<typeof FinanceSameSupplierBody>;

/**
 * What the yes did. Listed invoices that changed since the offer (placed, set aside, booked, or at another version than
 * the offer read) were left as they are; one that still waits is in `next` as it is now.
 */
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
