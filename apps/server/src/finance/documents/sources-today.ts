/**
 * Where a dossier's documents came from, with each mail source's businesses as its mail folder has them today. Routing
 * and the owner's consent to AI reading both read sources this way, so a document goes to a model only when every
 * business routing could still give it to agreed.
 */
import type { JsonObject } from '@whombat/core';
import { eq, inArray } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import { financeDocumentSources, financeDossierDocuments, financeMailSources } from '../../db/schema/index';
import { meantForDossier } from './intake';

type Reader = Pick<Db | Tx, 'select'>;
type Source = { source: string; sourceRef: JsonObject };

/** A mail source as Finance reads it now: the connection and folder it reads, and the businesses it reads for. */
export interface FolderToday {
  connectionId: string;
  folderId: string;
  adminIds: readonly string[];
}

/** The mail source a source came from, when it came by mail. */
const mailSourceIdOf = (s: Source): string | null =>
  s.source === 'mail' && typeof s.sourceRef.mailSourceId === 'string' ? s.sourceRef.mailSourceId : null;

/**
 * Each mail source with its folder's businesses today (pure): the owner who adds a business to a folder means its waiting
 * mail too. Only while the mail source still reads the folder the document came from, through the same connection: a
 * source the owner pointed at another folder keeps its id, and that folder's businesses say nothing about mail from the
 * old one. A document from a folder Finance no longer reads keeps the list it came in with.
 */
export function withFolderBusinesses<T extends Source>(
  rows: readonly T[],
  folders: ReadonlyMap<string, FolderToday>,
): T[] {
  return rows.map((r) => {
    const id = mailSourceIdOf(r);
    const today = id === null ? undefined : folders.get(id);
    if (!today || r.sourceRef.connectionId !== today.connectionId || r.sourceRef.folderId !== today.folderId)
      return r;
    return { ...r, sourceRef: { ...r.sourceRef, adminIds: [...today.adminIds] } as JsonObject };
  });
}

/** Sources with their mail folders' businesses today (`withFolderBusinesses`), in one query for any number of them. */
export async function withBusinessesToday<T extends Source>(db: Reader, rows: readonly T[]): Promise<T[]> {
  const sourceIds = [...new Set(rows.flatMap((r) => mailSourceIdOf(r) ?? []))];
  if (sourceIds.length === 0) return [...rows];
  const folders = await db
    .select({
      id: financeMailSources.id,
      connectionId: financeMailSources.connectionId,
      folderId: financeMailSources.folderId,
      adminIds: financeMailSources.adminIds,
    })
    .from(financeMailSources)
    .where(inArray(financeMailSources.id, sourceIds));
  return withFolderBusinesses(rows, new Map(folders.map((f) => [f.id, f])));
}

/** Where a dossier's documents came from that meant them for a dossier, with their folders' businesses today. */
export async function sourcesToday(db: Reader, dossierId: string): Promise<Source[]> {
  const rows = (
    await db
      .select({ source: financeDocumentSources.source, sourceRef: financeDocumentSources.sourceRef })
      .from(financeDossierDocuments)
      .innerJoin(
        financeDocumentSources,
        eq(financeDocumentSources.documentId, financeDossierDocuments.documentId),
      )
      .where(eq(financeDossierDocuments.dossierId, dossierId))
  ).filter(meantForDossier);
  return withBusinessesToday(db, rows);
}
