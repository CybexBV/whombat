/**
 * A receipt the owner added (upload purpose `receipt`) is drafted only from what the owner typed or confirmed in the
 * receipt form: what reading found in it only fills that form in, so the receipt rules (the €100 limit, what the
 * accountant checks) always decide its VAT. A full invoice added as a receipt goes through Documents once its kind is
 * changed.
 */
import { and, eq, sql } from 'drizzle-orm';
import type { Tx } from '../../db/client';
import { financeDocumentSources, financeDossierDocuments } from '../../db/schema/index';
import type { DossierRow } from '../documents/views';

/** Whether the dossier is a receipt the owner added that nobody typed yet. */
export async function untypedReceiptUpload(
  tx: Pick<Tx, 'select'>,
  row: Pick<DossierRow, 'id' | 'kind' | 'receipt'>,
): Promise<boolean> {
  if (row.kind !== 'receipt' || row.receipt !== null) return false;
  const [hit] = await tx
    .select({ one: sql`1` })
    .from(financeDossierDocuments)
    .innerJoin(
      financeDocumentSources,
      eq(financeDocumentSources.documentId, financeDossierDocuments.documentId),
    )
    .where(
      and(
        eq(financeDossierDocuments.dossierId, row.id),
        eq(financeDocumentSources.source, 'upload'),
        sql`${financeDocumentSources.sourceRef} ->> 'purpose' = 'receipt'`,
      ),
    )
    .limit(1);
  return Boolean(hit);
}
