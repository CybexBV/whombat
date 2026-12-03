/**
 * Context and document attachment serving for a `finance_read` quiet turn:
 * - Only THAT single Finance document is attached or described — never other books, businesses, conversations,
 *   memory, Vault, connections, or workspace files.
 * - Images (receipt photos, scans) are sent directly as `kind: 'image'`.
 * - Scanned PDFs extract embedded JPEG/PNG page images as `kind: 'image'` so every engine and vision provider
 *   (Hermes, Digger, Claude, ChatGPT, Local) can read them; vector-only PDFs also attach as `kind: 'document'` and
 *   include bounded extracted text when available.
 * - `financeReadAttachment` serves bytes strictly for the active `finance_read` dispatch, re-checking that Finance
 *   and that business's `aiReading.enabled` switch are still on.
 */
import { createHash } from 'node:crypto';
import {
  type AttachmentRef,
  FINANCE_DOCUMENT_MAX_BYTES,
  type FinanceReadDispatchContext,
  newId,
} from '@whombat/core';
import { and, asc, eq } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import {
  financeAdministrations,
  financeAiReads,
  financeDocumentPages,
  financeDocuments,
  financeDossiers,
} from '../../db/schema/index';
import type { DispatchRow } from '../../runtime/context';
import type { Services } from '../../services';
import { financeArchive } from '../archive';
import { financeEnabled } from '../module';
import { extractPdfImages } from './pdf-images';

export type FinanceAiReadRow = typeof financeAiReads.$inferSelect;

/** Max extracted PDF text characters included in the quiet turn's context when a PDF had text. */
const EXTRACTED_TEXT_MAX = 40_000;

/** Attachment id scheme for Finance AI reading turns (never collides with public `att_...` message attachments). */
export function financeReadOriginalAttId(runId: string): string {
  return `att_fin_${runId}_orig`;
}

export function financeReadPageAttId(runId: string, pageIndex: number): string {
  return `att_fin_${runId}_p${pageIndex}`;
}

/** Looks up the `finance_ai_reads` row owned by this dispatch, or null. */
export async function aiReadOfTurn(
  db: Db | Tx,
  burrowId: string,
  dispatchId: string,
): Promise<FinanceAiReadRow | null> {
  const [row] = await db
    .select()
    .from(financeAiReads)
    .where(and(eq(financeAiReads.burrowId, burrowId), eq(financeAiReads.dispatchId, dispatchId)))
    .limit(1);
  return row ?? null;
}

/** Reads archived document bytes (bounded by `FINANCE_DOCUMENT_MAX_BYTES`). */
async function readArchivedBytes(services: Services, path: string): Promise<Buffer | null> {
  const stream = await financeArchive(services).open(path);
  if (!stream) return null;
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for await (const chunk of stream) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
      total += buf.byteLength;
      if (total > FINANCE_DOCUMENT_MAX_BYTES) return null;
      chunks.push(buf);
    }
  } finally {
    stream.destroy();
  }
  return Buffer.concat(chunks);
}

/**
 * Builds the `financeRead` context and `AttachmentRef[]` for one `finance_read` dispatch.
 * Returns null if Finance or that business's AI reading switch was turned off meanwhile.
 */
export async function financeReadContextOf(
  services: Services,
  db: Db,
  row: Pick<DispatchRow, 'id' | 'burrowId' | 'trigger' | 'conversationId' | 'threadRootId'>,
): Promise<{ financeRead: FinanceReadDispatchContext; attachments: AttachmentRef[] } | null> {
  if (row.trigger !== 'finance_read') return null;
  if (!(await financeEnabled(db, row.burrowId))) return null;
  const readRow = await aiReadOfTurn(db, row.burrowId, row.id);
  if (readRow?.state !== 'reading') return null;

  const [[admin], [dossier], [doc]] = await Promise.all([
    db
      .select({
        aiReading: financeAdministrations.aiReading,
        baseCurrency: financeAdministrations.baseCurrency,
      })
      .from(financeAdministrations)
      .where(
        and(
          eq(financeAdministrations.id, readRow.adminId),
          eq(financeAdministrations.burrowId, row.burrowId),
        ),
      ),
    db
      .select({ kind: financeDossiers.kind })
      .from(financeDossiers)
      .where(and(eq(financeDossiers.id, readRow.dossierId), eq(financeDossiers.burrowId, row.burrowId))),
    db
      .select()
      .from(financeDocuments)
      .where(and(eq(financeDocuments.id, readRow.documentId), eq(financeDocuments.burrowId, row.burrowId))),
  ]);
  if (!admin?.aiReading?.enabled || !dossier || !doc) return null;

  const mediaType = doc.mediaType.toLowerCase();
  const attachments: AttachmentRef[] = [];
  const messageId = row.threadRootId ?? newId('message');
  const conversationId = row.conversationId;
  let extractedText: string | null = null;

  if (mediaType.startsWith('image/')) {
    attachments.push({
      id: financeReadOriginalAttId(readRow.id),
      messageId,
      conversationId,
      name: doc.originalName,
      contentType: doc.mediaType,
      size: doc.size,
      kind: 'image',
      width: null,
      height: null,
      sha256: doc.sha256,
    });
  } else if (mediaType === 'application/pdf') {
    const pages = await db
      .select({ page: financeDocumentPages.page, text: financeDocumentPages.text })
      .from(financeDocumentPages)
      .where(eq(financeDocumentPages.documentId, doc.id))
      .orderBy(asc(financeDocumentPages.page));
    if (pages.length > 0) {
      extractedText = pages
        .map((p) => `--- Page ${p.page} ---\n${p.text}`)
        .join('\n\n')
        .slice(0, EXTRACTED_TEXT_MAX);
    }
    const bytes = await readArchivedBytes(services, doc.path);
    const images = bytes ? extractPdfImages(bytes) : [];
    for (const img of images) {
      attachments.push({
        id: financeReadPageAttId(readRow.id, img.index),
        messageId,
        conversationId,
        name: `page-${img.index}.${img.ext}`,
        contentType: img.mediaType,
        size: img.bytes.byteLength,
        kind: 'image',
        width: null,
        height: null,
        sha256: createHash('sha256').update(img.bytes).digest('hex'),
      });
    }
    // Always include the raw PDF when no raster scan images were found (for providers that take PDF documents directly).
    if (images.length === 0) {
      attachments.push({
        id: financeReadOriginalAttId(readRow.id),
        messageId,
        conversationId,
        name: doc.originalName,
        contentType: doc.mediaType,
        size: doc.size,
        kind: 'document',
        width: null,
        height: null,
        sha256: doc.sha256,
      });
    }
  }

  return {
    financeRead: {
      runId: readRow.id,
      dossierId: readRow.dossierId,
      documentId: readRow.documentId,
      isReceipt: dossier.kind === 'receipt',
      fileName: doc.originalName,
      mediaType: doc.mediaType,
      pageCount: doc.pageCount,
      baseCurrency: admin.baseCurrency,
      ...(extractedText ? { extractedText } : {}),
    },
    attachments,
  };
}

/**
 * Serves one attachment for an active `finance_read` dispatch (`runnerFetch` in `files/routes.ts`).
 * Re-checks Finance and the business's opt-in switch on every fetch and never serves anything outside that one document.
 */
export async function financeReadAttachment(
  services: Services,
  dispatch: Pick<DispatchRow, 'id' | 'burrowId' | 'trigger'>,
  attachmentId: string,
): Promise<{ bytes: Buffer; contentType: string; filename: string } | null> {
  if (dispatch.trigger !== 'finance_read') return null;
  if (!(await financeEnabled(services.db, dispatch.burrowId))) return null;
  const readRow = await aiReadOfTurn(services.db, dispatch.burrowId, dispatch.id);
  if (readRow?.state !== 'reading') return null;

  const [[admin], [doc]] = await Promise.all([
    services.db
      .select({ aiReading: financeAdministrations.aiReading })
      .from(financeAdministrations)
      .where(
        and(
          eq(financeAdministrations.id, readRow.adminId),
          eq(financeAdministrations.burrowId, dispatch.burrowId),
        ),
      ),
    services.db
      .select()
      .from(financeDocuments)
      .where(
        and(eq(financeDocuments.id, readRow.documentId), eq(financeDocuments.burrowId, dispatch.burrowId)),
      ),
  ]);
  if (!admin?.aiReading?.enabled || !doc) return null;

  const origId = financeReadOriginalAttId(readRow.id);
  if (attachmentId === origId) {
    const bytes = await readArchivedBytes(services, doc.path);
    if (!bytes) return null;
    return { bytes, contentType: doc.mediaType, filename: doc.originalName };
  }

  const prefix = `att_fin_${readRow.id}_p`;
  if (attachmentId.startsWith(prefix)) {
    const idx = Number(attachmentId.slice(prefix.length));
    if (!Number.isSafeInteger(idx) || idx < 1) return null;
    const bytes = await readArchivedBytes(services, doc.path);
    if (!bytes) return null;
    const img = extractPdfImages(bytes).find((p) => p.index === idx);
    if (!img) return null;
    return { bytes: img.bytes, contentType: img.mediaType, filename: `page-${img.index}.${img.ext}` };
  }

  return null;
}
