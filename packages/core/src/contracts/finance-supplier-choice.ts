/**
 * One plain choice per supplier (session minor 90, `FINANCE_SUPPLIER_CHOICE_MINOR`, owner only): To do's supplier cards
 * (`FinanceTodoList.supplierCards`) and `finance.supplierChoice`, the owner's answer to one. The choice becomes the
 * supplier's account and VAT in that business at once, and its waiting drafts that nobody changed are made again.
 * Part of `financeEndpoints`, kept in its own file so `contracts/finance.ts` stays under the file-size cap.
 */
import { z } from 'zod';
import { Count } from '../domain/common.js';
import { AccountCode } from '../domain/finance.js';
import { FinanceSupplierCard, SupplierChoiceKey } from '../domain/finance-supplier-choice.js';
import { FinanceAdministrationId, FinanceCounterpartyId } from '../domain/finance-types.js';
import { BurrowParam, endpoint } from './endpoint.js';

const B = z.object({ burrow: BurrowParam });
const P = '/burrows/:burrow/finance';

/** The owner's choice on a supplier card, against the card as it was shown. */
export const FinanceSupplierChoiceBody = z
  .strictObject({
    administrationId: FinanceAdministrationId,
    choice: SupplierChoiceKey,
    /** The account picked from the chart: only with `other`, and only there. */
    accountCode: AccountCode.optional(),
    /**
     * The card's choice as it was shown, with the account it showed (null while it waited): another choice or account
     * since refuses as `stale`, so two screens never overwrite each other's *Something else…* unseen.
     */
    expected: z
      .strictObject({
        choice: SupplierChoiceKey,
        accountCode: AccountCode.nullable(),
      })
      .nullable(),
  })
  .refine((b) => (b.choice === 'other') === (b.accountCode !== undefined), {
    message: 'An account goes with Something else, and only there.',
    path: ['accountCode'],
  });
export type FinanceSupplierChoiceBody = z.infer<typeof FinanceSupplierChoiceBody>;

/** What the choice did: how many drafts were made again, how many of those can be booked now, and the card now. */
export const FinanceSupplierChoiceDone = z.object({
  redrafted: Count,
  /** Of those, the drafts with nothing left to settle: *Book all* books them. */
  ready: Count,
  /** The card as it stands now (the choice made, changeable until something is booked with it); null once it's gone. */
  card: FinanceSupplierCard.nullable(),
});
export type FinanceSupplierChoiceDone = z.infer<typeof FinanceSupplierChoiceDone>;

export const financeSupplierChoiceEndpoints = {
  supplierChoice: endpoint({
    id: 'finance.supplierChoice',
    method: 'POST',
    path: `${P}/counterparties/:counterpartyId/choice`,
    summary:
      'Choose what a supplier’s invoices in one business are for (owner only): its account and VAT are learned at once and its waiting drafts nobody changed are made again.',
    params: B.extend({ counterpartyId: FinanceCounterpartyId }),
    body: FinanceSupplierChoiceBody,
    response: FinanceSupplierChoiceDone,
  }),
} as const;
