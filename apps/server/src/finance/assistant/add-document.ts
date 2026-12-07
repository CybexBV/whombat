/**
 * A file the owner sent the assistant in their Chat goes into Finance (`finance_add_document`, docs/architecture/
 * finance.md, “The assistant”): a photo or a till receipt as a receipt they type in Finance, an invoice as a document
 * Finance reads with the business they named as a hint. It is stored as their own upload is (an upload row of theirs, the
 * same source and archive, the same checks on photos browsers can't show), so everything after it (reading, routing, a
 * receipt to type) is what their own upload gets. Nothing is booked, so it needs no card.
 */
import { AttachmentId, FinanceAdministrationId, newId, Sha256Hex } from '@whombat/core';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import type { Tx } from '../../db/client';
import { financeAdministrations, financeUploads } from '../../db/schema/index';
import { thePerson } from '../../domain/the-person';
import { dispatchReadableAttachment } from '../../files/access';
import { badRequest, notFound } from '../../lib/errors';
import type { ToolContext } from '../../mcp/tools';
import { WINDOW_SIZE } from '../../runtime/context';
import { financeTurnNow } from '../../runtime/finance-view';
import { financeArchive, storeDocument } from '../archive';
import { financeCommand, financeError, publishFinanceChanged } from '../module';
import { isHeifPhoto, UNSUPPORTED_PHOTO } from '../receipts/photo';

/**
 * The business a receipt goes in. A receipt added in a business is placed there as the owner's own choice, so the
 * assistant places one only where there is nothing to choose: the owner's only business. With more, it waits for the
 * owner's answer, which only they give (on To do, or on the assistant's card). An invoice's business is a hint routing
 * weighs, as a mail folder's is.
 */
async function onlyBusiness(tx: Tx, burrowId: string): Promise<string | null> {
  const found = await tx
    .select({ id: financeAdministrations.id })
    .from(financeAdministrations)
    .where(eq(financeAdministrations.burrowId, burrowId))
    .limit(2);
  return found.length === 1 ? (found[0]?.id ?? null) : null;
}

/** What a stored upload is for: a receipt to type, or a document Finance reads. */
const PURPOSE = { receipt: 'receipt', document: 'dossier' } as const;

export const financeAddDocument = financeCommand({
  name: 'finance_add_document',
  schema: z.object({
    attachmentId: AttachmentId,
    administrationId: FinanceAdministrationId.optional(),
    as: z.enum(['receipt', 'document']),
    staged: z.object({
      token: z.string().regex(/^[0-9a-f-]{36}$/),
      size: z.number().int().positive(),
      sha256: Sha256Hex,
    }),
    mediaType: z.string().min(1).max(100),
    name: z.string().min(1).max(255),
  }),
  // In the owner's own turn only, and it books nothing: their file goes where their own upload of it would.
  assistant: 'direct',
  async apply(tx: Tx, ctx, input, { ownerId }): Promise<{ duplicate: boolean; waitsForBusiness: boolean }> {
    const adminId =
      input.as === 'receipt' ? await onlyBusiness(tx, ctx.burrow.id) : (input.administrationId ?? null);
    if (adminId) {
      const [admin] = await tx
        .select({ id: financeAdministrations.id })
        .from(financeAdministrations)
        .where(
          and(eq(financeAdministrations.id, adminId), eq(financeAdministrations.burrowId, ctx.burrow.id)),
        );
      if (!admin) throw notFound('Business');
    }
    const purpose = PURPOSE[input.as];
    const [upload] = await tx
      .insert(financeUploads)
      .values({
        id: newId('financeUpload'),
        burrowId: ctx.burrow.id,
        personId: ownerId,
        name: input.name,
        size: input.staged.size,
        sha256: input.staged.sha256,
        adminId,
        purpose,
        status: 'uploading',
        createdAt: ctx.now,
        expiresAt: ctx.now,
      })
      .returning();
    if (!upload) throw new Error('upload not made');
    const { document, duplicate } = await storeDocument(
      tx,
      ctx,
      { staged: input.staged, mediaType: input.mediaType, name: input.name },
      { kind: 'upload', ref: { uploadId: upload.id, purpose, administrationId: adminId } },
    );
    await tx
      .update(financeUploads)
      .set({ status: 'stored', documentId: document.id, storedAt: ctx.now })
      .where(eq(financeUploads.id, upload.id));
    publishFinanceChanged(ctx, ownerId, adminId, ['documents']);
    return { duplicate, waitsForBusiness: input.as === 'receipt' && !adminId };
  },
});

/** The files Finance takes: photos and scans, PDFs and e-invoices. */
function takes(contentType: string): boolean {
  const type = contentType.toLowerCase();
  return (
    type.startsWith('image/') ||
    type === 'application/pdf' ||
    type === 'application/xml' ||
    type === 'text/xml'
  );
}

async function headOf(ctx: ToolContext, blobKey: string): Promise<Uint8Array> {
  const stream = await ctx.services.files.store.open(blobKey, { start: 0, end: 63 });
  if (!stream) return new Uint8Array();
  const parts: Buffer[] = [];
  for await (const chunk of stream) parts.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string));
  return Buffer.concat(parts);
}

/**
 * The tool's work: the file must be one the owner sent in this turn's own Chat (the same check as reading it), then its
 * bytes are staged outside any transaction and stored by the command. Answers what Finance has now and as what.
 */
export async function addDocument(
  ctx: ToolContext,
  input: {
    attachmentId: string;
    administrationId?: string | undefined;
    as?: 'receipt' | 'document' | undefined;
  },
) {
  const db = ctx.services.db;
  const row = await dispatchReadableAttachment(db, ctx.dispatch, WINDOW_SIZE, input.attachmentId, () =>
    financeTurnNow(ctx.services, ctx.dispatch),
  );
  const owner = await thePerson(db, ctx.burrowId);
  if (!row?.blobKey || !owner) throw notFound('Attachment');
  if (row.uploadedById !== owner.id) throw badRequest('Only a file the owner sent you goes into Finance.');
  if (!takes(row.contentType)) throw badRequest('Only a photo, a PDF or an e-invoice goes into Finance.');
  const as = input.as ?? (row.contentType.toLowerCase().startsWith('image/') ? 'receipt' : 'document');
  // A receipt photo browsers can't show never becomes an original nobody can open (as their own upload).
  if (as === 'receipt' && isHeifPhoto(await headOf(ctx, row.blobKey)))
    throw financeError('unsupported_photo', UNSUPPORTED_PHOTO);
  const stream = await ctx.services.files.store.open(row.blobKey);
  if (!stream) throw notFound('Attachment');
  const archive = financeArchive(ctx.services);
  const staged = await archive.stage(stream, row.name);
  let stored = false;
  try {
    const res = await ctx.services.pipeline.commit(
      financeAddDocument,
      {
        attachmentId: row.id,
        ...(input.administrationId ? { administrationId: input.administrationId } : {}),
        as,
        staged: { token: staged.staged.token, size: staged.staged.size, sha256: staged.staged.sha256 },
        mediaType: staged.mediaType,
        name: row.name.slice(0, 255),
      },
      { burrowId: ctx.burrowId, actorId: ctx.agentId, onBehalfOf: ctx.onBehalfOf },
    );
    stored = res.status === 'ok';
    return { res, as };
  } finally {
    if (!stored) await archive.discard(staged);
  }
}
