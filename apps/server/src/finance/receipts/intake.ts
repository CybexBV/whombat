/**
 * A receipt the owner added (upload purpose `receipt`): it becomes a receipt dossier in the business it was added in,
 * placed by the owner, whatever its text says. A PDF's text is read and kept as for any document; a photo has no
 * fields and waits to be typed (`finance.receiptType`).
 */
import type { FinanceRouting, JsonObject } from '@whombat/core';
import { emptyInvoiceFields, normalizeInvoiceNumber } from '@whombat/core/finance';
import type { ApplyContext } from '../../commit/types';
import type { Tx } from '../../db/client';
import type { ExtractionInput } from '../documents/intake';
import { counterpartyFor } from '../documents/plan';
import { newDossierRow } from '../documents/save';
import type { DossierRow } from '../documents/views';

type SourceRow = { source: string; sourceRef: JsonObject };

/** An upload the owner meant as a receipt. */
export function isReceiptUpload(source: SourceRow): boolean {
  return source.source === 'upload' && source.sourceRef.purpose === 'receipt';
}

/** The routing of a receipt placed in a business by the owner. */
export function placedByOwner(adminId: string | null): FinanceRouting | null {
  return adminId
    ? { decision: 'assigned', rule: 'person', evidence: [], candidates: [adminId], reason: null }
    : null;
}

/** The business a receipt was added in: the first receipt upload's that names one, else none (it waits in staging). */
export function receiptAddedIn(sources: readonly SourceRow[]): string | null {
  for (const s of sources)
    if (isReceiptUpload(s) && typeof s.sourceRef.administrationId === 'string')
      return s.sourceRef.administrationId;
  return null;
}

/** A receipt upload's dossier, before it is planned. */
export async function receiptUploadDossier(
  tx: Tx,
  ctx: Pick<ApplyContext, 'burrow' | 'now'>,
  input: Pick<ExtractionInput, 'fields' | 'evidence' | 'extractor'>,
  sources: readonly SourceRow[],
): Promise<DossierRow> {
  const adminId = receiptAddedIn(sources);
  const fields = { ...(input.fields ?? emptyInvoiceFields()), documentType: 'receipt' as const };
  return newDossierRow(ctx, {
    kind: 'receipt',
    fields,
    evidence: input.fields ? input.evidence : {},
    adminId,
    routing: placedByOwner(adminId),
    counterpartyId: input.fields ? await counterpartyFor(tx, ctx, 'receipt', fields) : null,
    invoiceNumberNorm: normalizeInvoiceNumber(fields.invoiceNumber),
    extractorVersion: input.extractor,
  });
}
