/**
 * A typed receipt's VAT decided again. Typing decides it from the receipt's own evidence (its shop's VAT number, else
 * its address) and the VAT scheme of the receipt's day; a field edit that moves that evidence to another country, or
 * moves the receipt to another day, decides it again the same way, and so does a change of the business's dated VAT
 * schemes for an untouched draft (`receiptForSchemeChange`), so Dutch VAT never stays from where the shop was thought
 * to be or from a scheme the day no longer has.
 */
import type { FinanceReceiptFacts, InvoiceFields, VatFiling, VatSchemePeriod } from '@whombat/core';
import {
  receiptDecision,
  receiptParts,
  receiptShopCountry,
  receiptVatFiling,
  receiptVatGroups,
  shopAbroadByEvidence,
  withReceiptVat,
} from '@whombat/core/finance';
import { eq, sql } from 'drizzle-orm';
import type { ApplyContext } from '../../commit/types';
import type { Db, Tx } from '../../db/client';
import { financeAdministrations, financeDossiers } from '../../db/schema/index';
import type { DossierRow } from '../documents/views';
import { loadAdminVatSchemes } from '../vat-schemes';

/** A business's dated VAT schemes and its VAT filing, as a caller that just changed them has them. */
export interface ReceiptVatSchemes {
  schemes: readonly VatSchemePeriod[];
  vatFiling: VatFiling | null;
}

/** Whether the edit moved where the receipt's own evidence places its shop. */
export function shopMoved(before: InvoiceFields, after: InvoiceFields): boolean {
  return receiptShopCountry(before) !== receiptShopCountry(after);
}

/**
 * The receipt's facts and fields with its VAT decided again for `fields` as they are now, under the VAT scheme of its
 * day: the business's stored schemes, or `vat` when the caller has them.
 */
export async function receiptDecidedAgain(
  tx: Db | Tx,
  adminId: string,
  receipt: FinanceReceiptFacts,
  fields: InvoiceFields,
  vat?: ReceiptVatSchemes,
): Promise<{ receipt: FinanceReceiptFacts; fields: InvoiceFields }> {
  const [admin] = await tx
    .select({
      id: financeAdministrations.id,
      startDate: financeAdministrations.startDate,
      baseCurrency: financeAdministrations.baseCurrency,
      vatFiling: financeAdministrations.vatFiling,
    })
    .from(financeAdministrations)
    .where(eq(financeAdministrations.id, adminId));
  const parts = receiptParts(receipt);
  // Typing checked both: neither fails for a receipt that was typed.
  if (!admin || !parts.ok) throw new Error('finance: a typed receipt that can’t be decided again');
  const abroad = receipt.currency !== admin.baseCurrency || shopAbroadByEvidence(receiptShopCountry(fields));
  const filing = vat
    ? receiptVatFiling(vat.schemes, fields.issueDate ?? receipt.date, vat.vatFiling)
    : receiptVatFiling(
        await loadAdminVatSchemes(tx, admin),
        fields.issueDate ?? receipt.date,
        (admin.vatFiling as VatFiling | null) ?? null,
      );
  const decision = receiptDecision(receipt, filing, abroad);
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

/**
 * After the business's dated VAT schemes changed (`vat`, as they are now): a typed receipt's VAT decided again for its
 * day, stored on the dossier when the decision changed, so its draft is made again as typing it now would make it. Any
 * other dossier comes back as it is.
 */
export async function receiptForSchemeChange(
  tx: Tx,
  ctx: Pick<ApplyContext, 'now'>,
  dossier: DossierRow,
  vat: ReceiptVatSchemes,
): Promise<DossierRow> {
  const receipt = dossier.kind === 'receipt' ? dossier.receipt : null;
  if (!receipt || !dossier.adminId) return dossier;
  const decided = await receiptDecidedAgain(tx, dossier.adminId, receipt, dossier.fields, vat);
  if (
    decided.receipt.deductible === receipt.deductible &&
    decided.receipt.checks.join() === receipt.checks.join()
  )
    return dossier;
  const [row] = await tx
    .update(financeDossiers)
    .set({
      fields: decided.fields,
      receipt: decided.receipt,
      version: sql`${financeDossiers.version} + 1`,
      updatedAt: ctx.now,
    })
    .where(eq(financeDossiers.id, dossier.id))
    .returning();
  return row ?? dossier;
}
