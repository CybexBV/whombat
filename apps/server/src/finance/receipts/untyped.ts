/**
 * A receipt the owner added (upload purpose `receipt`) is drafted only from what the owner typed or confirmed in the
 * receipt form: what reading found in it only fills that form in, so the receipt rules (the €100 limit, what the
 * accountant checks) always decide its VAT. A full invoice added as a receipt goes through Documents once its kind is
 * changed.
 */
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { Tx } from '../../db/client';
import { financeDocumentSources, financeDossierDocuments } from '../../db/schema/index';
import type { DossierRow } from '../documents/views';

type Row = Pick<DossierRow, 'id' | 'kind' | 'receipt'>;

/** Of these dossiers, the receipts the owner added that nobody typed yet, by id. */
export async function untypedReceiptUploads(
  db: Pick<Tx, 'select'>,
  rows: readonly Row[],
): Promise<Set<string>> {
  const ids = rows.filter((r) => r.kind === 'receipt' && r.receipt === null).map((r) => r.id);
  if (ids.length === 0) return new Set();
  const hits = await db
    .select({ id: financeDossierDocuments.dossierId })
    .from(financeDossierDocuments)
    .innerJoin(
      financeDocumentSources,
      eq(financeDocumentSources.documentId, financeDossierDocuments.documentId),
    )
    .where(
      and(
        inArray(financeDossierDocuments.dossierId, ids),
        eq(financeDocumentSources.source, 'upload'),
        sql`${financeDocumentSources.sourceRef} ->> 'purpose' = 'receipt'`,
      ),
    );
  return new Set(hits.map((h) => h.id));
}

/** Whether the dossier is a receipt the owner added that nobody typed yet. */
export async function untypedReceiptUpload(db: Pick<Tx, 'select'>, row: Row): Promise<boolean> {
  return (await untypedReceiptUploads(db, [row])).has(row.id);
}
