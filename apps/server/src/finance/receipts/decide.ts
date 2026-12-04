/**
 * A typed receipt's VAT decided again from what it now says of its shop. Typing decides it from the receipt's own
 * evidence (its shop's VAT number, else its address); a field edit that moves that evidence to another country decides
 * it again the same way, so Dutch VAT never stays from where the shop was thought to be.
 */
import type { FinanceReceiptFacts, InvoiceFields } from '@whombat/core';
import {
  receiptDecision,
  receiptParts,
  receiptShopCountry,
  receiptVatGroups,
  shopAbroadByEvidence,
  withReceiptVat,
} from '@whombat/core/finance';
import { eq } from 'drizzle-orm';
import type { Tx } from '../../db/client';
import { financeAdministrations } from '../../db/schema/index';

/** Whether the edit moved where the receipt's own evidence places its shop. */
export function shopMoved(before: InvoiceFields, after: InvoiceFields): boolean {
  return receiptShopCountry(before) !== receiptShopCountry(after);
}

/** The receipt's facts and fields with its VAT decided again for `fields` as they are now. */
export async function receiptDecidedAgain(
  tx: Pick<Tx, 'select'>,
  adminId: string,
  receipt: FinanceReceiptFacts,
  fields: InvoiceFields,
): Promise<{ receipt: FinanceReceiptFacts; fields: InvoiceFields }> {
  const [admin] = await tx
    .select({
      baseCurrency: financeAdministrations.baseCurrency,
      vatFiling: financeAdministrations.vatFiling,
    })
    .from(financeAdministrations)
    .where(eq(financeAdministrations.id, adminId));
  const parts = receiptParts(receipt);
  // Typing checked both: neither fails for a receipt that was typed.
  if (!admin || !parts.ok) throw new Error('finance: a typed receipt that can’t be decided again');
  const abroad = receipt.currency !== admin.baseCurrency || shopAbroadByEvidence(receiptShopCountry(fields));
  const decision = receiptDecision(receipt, admin.vatFiling ?? null, abroad);
  const late = receipt.checks.includes('late_month');
  return {
    receipt: {
      ...receipt,
      deductible: decision.deductible,
      checks: late ? [...decision.checks, 'late_month'] : decision.checks,
    },
    fields: withReceiptVat(fields, receipt.total, receiptVatGroups(parts.parts, decision.deductible)),
  };
}
