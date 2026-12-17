/**
 * Documents into Finance's archive (docs/architecture/finance.md): an upload is reserved (`finance_reserve_upload`),
 * its bytes come over the session into a partial file and are staged into the archive outside any transaction
 * (`finance/uploads.ts`), then `finance_store_upload` stores them as a document (the same bytes again become a second
 * source of the document already there) and marks the upload stored. Reading it into a dossier and what the owner does
 * with dossiers are in `../documents/`.
 */
import {
  FINANCE_DOCUMENT_MAX_BYTES,
  FinanceDocumentUploadBody,
  FinanceUploadId,
  newId,
  Sha256Hex,
} from '@whombat/core';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import type { Tx } from '../../db/client';
import { financeAdministrations, financeUploads } from '../../db/schema/index';
import { badRequest, conflict, notFound } from '../../lib/errors';
import { FINANCE_ACCOUNTANT_COMMANDS } from '../accountant/all';
import { addAccountantUpload } from '../accountant/store';
import { storeDocument } from '../archive';
import { financeNameCounterpartyAgain } from '../counterparty-names';
import { financeSetAsideBeforeStart } from '../documents/before-start';
import { FINANCE_DOSSIER_COMMANDS } from '../documents/commands';
import { financePlanCopyAgain } from '../documents/copies-again';
import { ACCOUNTANT_SOURCE_GUARD, financeStoreExtraction } from '../documents/intake';
import { financeReadAgain } from '../documents/read-again';
import { financeRouteAgain } from '../documents/route-again';
import { financeSameSupplier } from '../documents/same-supplier';
import { financeFillSupplier } from '../documents/supplier-fill';
import { financeAnswerGroup } from '../documents/which-business';
import { financeCommand, financeError, publishFinanceChanged } from '../module';

export type FinanceUploadRow = typeof financeUploads.$inferSelect;

/** How long a reserved upload waits for its bytes. */
export const FINANCE_UPLOAD_TTL_MS = 24 * 60 * 60 * 1000;

export const financeReserveUpload = financeCommand({
  name: 'finance_reserve_upload',
  schema: FinanceDocumentUploadBody,
  async apply(tx, ctx, input) {
    // Only a ZIP of the accountant's documents may pass the archive's own limit: it is held for review, never archived.
    if (input.purpose !== 'accountant_zip' && input.size > FINANCE_DOCUMENT_MAX_BYTES)
      throw badRequest('This file is larger than Finance keeps.');
    if (input.administrationId) {
      const [admin] = await tx
        .select({ id: financeAdministrations.id })
        .from(financeAdministrations)
        .where(
          and(
            eq(financeAdministrations.id, input.administrationId),
            eq(financeAdministrations.burrowId, ctx.burrow.id),
          ),
        );
      if (!admin) throw notFound('Administration');
    }
    const [row] = await tx
      .insert(financeUploads)
      .values({
        id: newId('financeUpload'),
        burrowId: ctx.burrow.id,
        personId: ctx.actor.id,
        name: input.name,
        size: input.size,
        sha256: input.sha256 ?? null,
        adminId: input.administrationId ?? null,
        purpose: input.purpose,
        status: 'uploading',
        createdAt: ctx.now,
        expiresAt: new Date(ctx.now.getTime() + FINANCE_UPLOAD_TTL_MS),
      })
      .returning();
    if (!row) throw new Error('upload not reserved');
    return row;
  },
});

/** A reserved upload of this burrow's person that still waits for its bytes. */
export async function liveUpload(
  db: Pick<Tx, 'select'>,
  burrowId: string,
  personId: string,
  uploadId: string,
  now: Date,
): Promise<FinanceUploadRow> {
  const [row] = await db
    .select()
    .from(financeUploads)
    .where(and(eq(financeUploads.id, uploadId), eq(financeUploads.burrowId, burrowId)));
  if (!row || row.personId !== personId) throw notFound('Upload');
  if (row.status === 'stored') throw conflict('That document is stored already.');
  if (row.expiresAt.getTime() < now.getTime())
    throw financeError('upload_mismatch', 'That upload waited too long. Start it again.');
  return row;
}

export const financeStoreUpload = financeCommand({
  name: 'finance_store_upload',
  schema: z.object({
    uploadId: FinanceUploadId,
    staged: z.object({
      token: z.string().regex(/^[0-9a-f-]{36}$/),
      size: z.number().int().positive(),
      sha256: Sha256Hex,
    }),
    mediaType: z.string().min(1).max(100),
  }),
  async apply(tx, ctx, input, { ownerId }) {
    const [row] = await tx
      .select()
      .from(financeUploads)
      .where(and(eq(financeUploads.id, input.uploadId), eq(financeUploads.burrowId, ctx.burrow.id)))
      .for('update');
    if (!row || row.personId !== ctx.actor.id) throw notFound('Upload');
    if (row.status === 'stored') throw conflict('That document is stored already.');
    // A ZIP of the accountant's documents is held for review, never archived itself.
    if (row.purpose === 'accountant_zip')
      throw badRequest('A ZIP from the accountant is reviewed before anything is kept.');
    // Staging a large file takes time; a reservation that ran out meanwhile is swept, so it can't be stored now.
    if (row.expiresAt.getTime() < ctx.now.getTime())
      throw financeError('upload_mismatch', 'That upload waited too long. Start it again.');
    if (row.size !== input.staged.size || (row.sha256 && row.sha256 !== input.staged.sha256))
      throw badRequest('The file doesn’t match what was reserved. Upload it again.');
    const { document, duplicate } = await storeDocument(
      tx,
      ctx,
      { staged: input.staged, mediaType: input.mediaType, name: row.name },
      {
        kind: 'upload',
        ref: {
          uploadId: row.id,
          purpose: row.purpose,
          administrationId: row.adminId,
          ...(row.purpose === 'accountant' ? ACCOUNTANT_SOURCE_GUARD : {}),
        },
      },
    );
    const [upload] = await tx
      .update(financeUploads)
      .set({ status: 'stored', documentId: document.id, storedAt: ctx.now })
      .where(eq(financeUploads.id, row.id))
      .returning();
    // One of the accountant's documents: read among the business's accountant's documents, never into a dossier.
    if (row.purpose === 'accountant')
      await addAccountantUpload(tx, ctx, { documentId: document.id, name: row.name, adminId: row.adminId });
    publishFinanceChanged(ctx, ownerId, row.adminId, ['documents']);
    return { upload: upload ?? row, document, duplicate };
  },
});

export const FINANCE_DOCUMENT_COMMANDS = [
  financeReserveUpload,
  financeStoreUpload,
  financeStoreExtraction,
  financeRouteAgain,
  financeReadAgain,
  financePlanCopyAgain,
  financeNameCounterpartyAgain,
  financeFillSupplier,
  ...FINANCE_DOSSIER_COMMANDS,
  financeSameSupplier,
  financeAnswerGroup,
  financeSetAsideBeforeStart,
  ...FINANCE_ACCOUNTANT_COMMANDS,
];
