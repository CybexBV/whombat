/** An archived document's bytes for an import to read, outside any transaction, and whose import it may be. */
import type { ImportKind, ImportProblem } from '@whombat/core';
import { and, eq, sql } from 'drizzle-orm';
import type { Db } from '../../db/client';
import { financeDocumentSources, financeDocuments } from '../../db/schema/index';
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

/** The kinds whose file names no business: a CSV says nothing about whose figures it holds. */
const UNNAMED: readonly ImportKind[] = ['opening_csv', 'payroll_csv', 'reference_vat_csv'];

/**
 * Why a document can't be imported into a business, for a file that can't say whose it is itself: it must have been
 * uploaded for an import in that business. Picking the business and dropping the file there is the owner's word that
 * the file is that business's; a file uploaded for another business, or as a document to book, isn't. An audit file
 * and a bank statement name their business (its identifiers, the account's IBAN) and are checked by those.
 */
export async function uploadProblems(
  db: Pick<Db, 'select'>,
  kind: ImportKind,
  documentId: string,
  adminId: string,
): Promise<ImportProblem[]> {
  if (!UNNAMED.includes(kind)) return [];
  const s = financeDocumentSources;
  const [found] = await db
    .select({ id: s.id })
    .from(s)
    .where(
      and(
        eq(s.documentId, documentId),
        eq(s.source, 'upload'),
        sql`${s.sourceRef} ->> 'purpose' = 'import'`,
        sql`${s.sourceRef} ->> 'administrationId' = ${adminId}`,
      ),
    )
    .limit(1);
  return found ? [] : [{ code: 'other_administration', at: 'upload', blocking: true }];
}
