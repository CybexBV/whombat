/** An archived document's bytes for an import to read, outside any transaction. */
import { and, eq } from 'drizzle-orm';
import type { Db } from '../../db/client';
import { financeDocuments } from '../../db/schema/index';
import { notFound } from '../../lib/errors';
import type { Services } from '../../services';
import { type FinanceDocumentRow, financeArchive } from '../archive';

export async function documentOf(db: Db, burrowId: string, documentId: string): Promise<FinanceDocumentRow> {
  const [row] = await db
    .select()
    .from(financeDocuments)
    .where(and(eq(financeDocuments.id, documentId), eq(financeDocuments.burrowId, burrowId)));
  if (!row) throw notFound('Document');
  return row;
}

/** The original's bytes, or null when its file is missing from the archive. */
export async function documentBytes(
  services: Pick<Services, 'config'>,
  document: FinanceDocumentRow,
): Promise<Buffer | null> {
  const readable = await financeArchive(services).open(document.path);
  if (!readable) return null;
  const parts: Buffer[] = [];
  for await (const chunk of readable)
    parts.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array));
  return Buffer.concat(parts);
}
