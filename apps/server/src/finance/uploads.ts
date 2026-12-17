/**
 * A finance document over the session (docs/architecture/finance.md): the bytes of a reserved upload
 * (`finance.documentsUpload`) come as an `upload` stream to `{type: 'finance-document', uploadId}` into a partial file
 * beside the archive; at the end they are staged into the archive outside any transaction, checked against the size
 * (and the sha256, when one was given) and stored by `finance_store_upload`; a ZIP of the accountant's documents is
 * held apart for the owner's review instead (`accountant/batches.ts`). An archived original goes back out as a
 * `download` stream of `{type: 'finance-document', documentId}`. Both are the owner's, while Finance is on.
 */
import { createReadStream } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { FinanceDocumentStored } from '@whombat/core';
import { and, eq } from 'drizzle-orm';
import type { BurrowAccess } from '../auth/request';
import { financeDocuments, sessionUploads } from '../db/schema/index';
import { dbWrite } from '../db/writes';
import { conflict, notFound } from '../lib/errors';
import type { Services } from '../services';
import { completeAccountantZip } from './accountant/batches';
import { financeArchive, financeDir, toFinanceDocument } from './archive';
import { financeStoreUpload, liveUpload } from './commands/documents';
import { financeError, financeOwner, requireFinanceOn } from './module';
import { fileHead, isHeifPhoto, UNSUPPORTED_PHOTO } from './receipts/photo';

/** Where uploads wait for their last bytes: beside the archive, never inside its content-addressed folders. */
function partialDir(services: Pick<Services, 'config'>): string {
  return join(financeDir(services.config), '.partial');
}

/**
 * The session upload's target (see the header): checked, with the partial file it fills. What `complete` gives is the
 * stored document, or for a ZIP of the accountant's documents the review it became (`Out`, for callers that know).
 */
export async function financeUploadTarget<Out = FinanceDocumentStored>(
  services: Services,
  access: BurrowAccess,
  uploadId: string,
  spec: { size: number; sha256?: string },
): Promise<{
  key: string;
  size: number;
  path: string;
  complete: (sha256: string | undefined) => Promise<Out>;
}> {
  await financeOwner(services.db, access);
  await requireFinanceOn(services.db, access.burrow.id);
  const row = await liveUpload(
    services.db,
    access.burrow.id,
    access.principal.id,
    uploadId,
    services.clock(),
  );
  if (row.size !== spec.size || (row.sha256 && spec.sha256 && row.sha256 !== spec.sha256))
    throw financeError('upload_mismatch', 'The file doesn’t match what was reserved. Upload it again.');
  const dir = partialDir(services);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, row.id);
  return {
    key: row.id,
    size: row.size,
    path,
    complete: async (sha256) =>
      (row.purpose === 'accountant_zip'
        ? await completeAccountantZip(
            services,
            access,
            await liveUpload(services.db, access.burrow.id, access.principal.id, row.id, services.clock()),
            path,
            sha256,
            () => startOver(services, row.id, path),
          )
        : await completeFinanceUpload(services, access, row.id, path, sha256)) as Out,
  };
}

/** Forgets what arrived of an upload, so it starts again from the first byte. */
async function startOver(services: Services, uploadId: string, path: string): Promise<void> {
  await rm(path, { force: true });
  await dbWrite(services.db, (w) =>
    w.delete(sessionUploads).where(eq(sessionUploads.attachmentId, uploadId)),
  );
}

/**
 * Stores what arrived as the upload's document: staged into the archive, checked, then committed as the person. A
 * file that isn't the one reserved starts over; once stored, the partial file and its resume record go.
 */
export async function completeFinanceUpload(
  services: Services,
  access: BurrowAccess,
  uploadId: string,
  path: string,
  sha256: string | undefined,
): Promise<FinanceDocumentStored> {
  const row = await liveUpload(
    services.db,
    access.burrow.id,
    access.principal.id,
    uploadId,
    services.clock(),
  );
  const archive = financeArchive(services);
  const staged = await archive.stage(createReadStream(path), row.name, row.size);
  let stored = false;
  try {
    const got = staged.staged;
    if (
      got.size !== row.size ||
      (sha256 && got.sha256 !== sha256) ||
      (row.sha256 && got.sha256 !== row.sha256)
    ) {
      await startOver(services, uploadId, path);
      throw financeError('upload_mismatch', 'The file doesn’t match what was reserved. Upload it again.');
    }
    // A receipt photo browsers can't show never becomes an original nobody can open.
    if (row.purpose === 'receipt' && isHeifPhoto(await fileHead(path))) {
      await startOver(services, uploadId, path);
      throw financeError('unsupported_photo', UNSUPPORTED_PHOTO);
    }
    const result = await services.pipeline.commit(
      financeStoreUpload,
      {
        uploadId,
        staged: { token: got.token, size: got.size, sha256: got.sha256 },
        mediaType: staged.mediaType,
      },
      { burrowId: access.burrow.id, actorId: access.principal.id },
    );
    stored = result.status === 'ok';
    if (result.status !== 'ok') throw conflict('The upload could not be completed.');
    // The document is stored: tidying the partial file and its resume record up can't undo that. One that fails here
    // is left for the sweeper of expired uploads.
    try {
      await startOver(services, uploadId, path);
    } catch (err) {
      services.log.warn({ uploadId, err: String(err) }, 'finance upload: could not tidy up after storing it');
    }
    return {
      uploadId,
      document: toFinanceDocument(result.result.document),
      duplicate: result.result.duplicate,
    };
  } finally {
    if (!stored) await archive.discard(staged);
  }
}

/** The media types an original is served as; anything else goes out as plain bytes. */
const SERVED = new Set([
  'application/pdf',
  'application/xml',
  'text/csv',
  'text/plain',
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
]);

/** An archived original the owner may download: its row, size and served type. */
export async function financeDownloadable(
  services: Services,
  access: BurrowAccess,
  documentId: string,
): Promise<{ path: string; size: number; sha256: string; name: string; contentType: string }> {
  await financeOwner(services.db, access);
  await requireFinanceOn(services.db, access.burrow.id);
  const [row] = await services.db
    .select()
    .from(financeDocuments)
    .where(and(eq(financeDocuments.id, documentId), eq(financeDocuments.burrowId, access.burrow.id)));
  if (!row) throw notFound('Document');
  const size = await financeArchive(services).size(row.path);
  if (size === null) throw notFound('Document');
  return {
    path: row.path,
    size,
    sha256: row.sha256,
    name: row.originalName,
    contentType: SERVED.has(row.mediaType) ? row.mediaType : 'application/octet-stream',
  };
}
