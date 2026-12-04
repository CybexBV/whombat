/**
 * The same answer for a supplier's other invoices (session minor 74, `FINANCE_SAME_SUPPLIER_MINOR`): once the owner
 * answers “Which business?” for one invoice, Whombat offers to give the same answer to the other invoices from that
 * supplier that still wait for it.
 * - `sameSupplier` on a dossier's answer (`finance.dossiersRoute`, and `finance.dossiersAct` with `private`): how many
 *   wait, and the supplier's name, so the offer's count is the box's own.
 * - `finance.dossiersSameSupplier`: the owner's yes. It answers each of them as if the owner had answered it alone.
 * Part of `financeEndpoints`, kept in its own file so `contracts/finance.ts` stays under the file-size cap.
 */
import { z } from 'zod';
import { Count } from '../domain/common.js';
import { FinanceAdministrationId, FinanceCounterpartyId, FinanceDossierId } from '../domain/index.js';
import { BurrowParam, endpoint } from './endpoint.js';

const B = z.object({ burrow: BurrowParam });
const P = '/burrows/:burrow/finance';

/** The most invoices one yes answers; the rest wait for the next yes. */
export const FINANCE_SAME_SUPPLIER_MAX = 200;

/**
 * After a person's answer to “Which business?”: the other invoices from the same supplier that still wait for that
 * question (in no business, routing asking, nobody's choice on them yet). Only when at least one waits.
 */
export const FinanceSameSupplier = z.object({
  counterpartyId: FinanceCounterpartyId,
  /** The supplier's name as Finance knows it; null when it has none. */
  name: z.string().max(200).nullable(),
  waiting: z.number().int().min(1),
});
export type FinanceSameSupplier = z.infer<typeof FinanceSameSupplier>;

/** The answer given to one invoice, for the others: a business, or private (for none of the businesses). */
export const FinanceSameSupplierAnswer = z.discriminatedUnion('to', [
  z.strictObject({ to: z.literal('business'), administrationId: FinanceAdministrationId }),
  z.strictObject({ to: z.literal('private') }),
]);
export type FinanceSameSupplierAnswer = z.infer<typeof FinanceSameSupplierAnswer>;

export const FinanceSameSupplierBody = z.strictObject({ answer: FinanceSameSupplierAnswer });
export type FinanceSameSupplierBody = z.infer<typeof FinanceSameSupplierBody>;

/** What the yes did. Invoices that changed since the offer (placed, set aside, booked) were left as they are. */
export const FinanceSameSupplierDone = z.object({
  /** Answered now. */
  done: Count,
  /** Still waiting past the bound: another yes answers them. */
  left: Count,
});
export type FinanceSameSupplierDone = z.infer<typeof FinanceSameSupplierDone>;

export const financeSameSupplierEndpoints = {
  dossiersSameSupplier: endpoint({
    id: 'finance.dossiersSameSupplier',
    method: 'POST',
    path: `${P}/dossiers/:dossierId/same-supplier`,
    summary:
      'Give the other invoices from this dossier’s supplier that wait for “Which business?” the same answer (owner only).',
    params: B.extend({ dossierId: FinanceDossierId }),
    body: FinanceSameSupplierBody,
    response: FinanceSameSupplierDone,
  }),
} as const;
