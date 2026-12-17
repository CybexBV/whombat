/**
 * Finance's document uploads: what an upload is for, the reservation the app asks for, and what the box answers while
 * the bytes come over the session and once they are stored (`finance.documentsUpload`, session minor 30). Part of
 * `financeEndpoints`, kept in a file of its own so the Finance contract stays under the file-size cap.
 */
import { z } from 'zod';
import { Count, Sha256Hex } from '../domain/common.js';
import {
  FINANCE_DOCUMENT_MAX_BYTES,
  FinanceAdministrationId,
  FinanceDocument,
  FinanceDocumentId,
} from '../domain/finance.js';
import { FINANCE_ACCOUNTANT_ZIP_MAX_BYTES } from '../domain/finance-accountant.js';
import { FinanceAccountantBatchId } from '../domain/finance-types.js';
import { idSchema } from '../ids.js';

export const FinanceUploadId = idSchema('fup');

/**
 * What an uploaded document is for: an invoice or receipt becomes a dossier; a statement or audit file waits for an
 * import; a document only to keep (a contract, a letter from the tax office) is kept with its business, read but asked
 * nothing about (`keep`, session minor 32); a receipt the owner added (`receipt`, from FINANCE_RECEIPTS_MINOR) becomes
 * a receipt dossier in the business it was added in. From FINANCE_ACCOUNTANT_MINOR a document from the accountant
 * (`accountant`) is read among the business's accountant's documents, and a ZIP of them (`accountant_zip`, up to
 * `FINANCE_ACCOUNTANT_ZIP_MAX_BYTES`) is held apart for the owner's review, never archived itself.
 */
export const FinanceUploadPurpose = z.enum([
  'dossier',
  'import',
  'keep',
  'receipt',
  'accountant',
  'accountant_zip',
]);
export type FinanceUploadPurpose = z.infer<typeof FinanceUploadPurpose>;

export const FinanceDocumentUploadBody = z.strictObject({
  name: z.string().trim().min(1).max(255),
  /**
   * Up to `FINANCE_DOCUMENT_MAX_BYTES`; only an `accountant_zip` may be larger, up to `FINANCE_ACCOUNTANT_ZIP_MAX_BYTES`
   * (the box refuses a larger file of another purpose).
   */
  size: z.number().int().min(1).max(Math.max(FINANCE_DOCUMENT_MAX_BYTES, FINANCE_ACCOUNTANT_ZIP_MAX_BYTES)),
  /** The whole file's sha256, when the app has it; the box checks it and works it out itself otherwise. */
  sha256: Sha256Hex.optional(),
  /** The administration the person uploaded it in: a hint for routing, never a decision. */
  administrationId: FinanceAdministrationId.optional(),
  purpose: FinanceUploadPurpose.default('dossier'),
});
export type FinanceDocumentUploadBody = z.infer<typeof FinanceDocumentUploadBody>;

export const FinanceUploadView = z.object({
  id: FinanceUploadId,
  name: z.string().max(255),
  size: z.number().int().min(1),
  /** Bytes the box holds so far: send from here. */
  received: Count,
  status: z.enum(['uploading', 'stored']),
  /** The document it became, once stored. */
  documentId: FinanceDocumentId.nullable(),
  /** An `accountant_zip`'s review, once its bytes are in (from FINANCE_ACCOUNTANT_MINOR). */
  batchId: FinanceAccountantBatchId.nullable().optional(),
  expiresAt: z.string(),
});
export type FinanceUploadView = z.infer<typeof FinanceUploadView>;
export const FinanceDocumentUploadAnswer = z.object({ upload: FinanceUploadView });

/** A finance upload's `stream_done.output`: the document in the archive, and whether the box had those bytes already. */
export const FinanceDocumentStored = z.object({
  uploadId: FinanceUploadId,
  document: FinanceDocument,
  duplicate: z.boolean(),
});
export type FinanceDocumentStored = z.infer<typeof FinanceDocumentStored>;
