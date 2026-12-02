/**
 * Where the assistant read a value it sets in a dossier (docs/architecture/finance.md, Assistant): every value names
 * one of the dossier's own documents and the words there, and those words must be on the page it names (or on one of
 * the document's pages when it names none). A value without that, or words the document doesn't have, is refused, so a
 * value never replaces what was read before without the owner being able to see where it came from.
 */
import { and, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import type { Tx } from '../../db/client';
import { financeDocumentPages, financeDossierDocuments } from '../../db/schema/index';
import { badRequest } from '../../lib/errors';

/** Where the assistant read a value it set: a page of one of the dossier's documents, and the words there. */
export const FieldSource = z.object({
  documentId: z.string().min(1).max(64),
  page: z.number().int().min(1).nullable().default(null),
  text: z.string().trim().max(300).nullable().default(null),
});
export type FieldSource = z.infer<typeof FieldSource>;

/** The source given for a path or the nearest field it is inside. */
export function sourceOf<T>(sources: Record<string, T>, path: string): T | undefined {
  for (let at = path; at; at = at.includes('.') ? at.slice(0, at.lastIndexOf('.')) : '') {
    const found = sources[at];
    if (found) return found;
  }
  return undefined;
}

/** Words as a page is searched for them: case, spaces and line breaks don't count. */
const squeezed = (text: string) => text.toLowerCase().replace(/\s+/g, '');

/**
 * Refuses sources that aren't the dossier's documents, a page a document doesn't have and words that aren't on it, and
 * any of the `needed` paths without a source that names its words.
 */
export async function checkFieldSources(
  tx: Tx,
  dossierId: string,
  sources: Record<string, FieldSource>,
  needed: readonly string[],
): Promise<void> {
  const bare = needed.find((path) => !sourceOf(sources, path)?.text);
  if (bare)
    throw badRequest(
      `Say where ${bare} was read: one of this dossier’s documents, its page and the words there.`,
    );
  const given = Object.values(sources);
  const docs = [...new Set(given.map((s) => s.documentId))];
  if (docs.length === 0) return;
  const own = await tx
    .select({ id: financeDossierDocuments.documentId })
    .from(financeDossierDocuments)
    .where(
      and(
        eq(financeDossierDocuments.dossierId, dossierId),
        inArray(financeDossierDocuments.documentId, docs),
      ),
    );
  if (own.length !== docs.length) throw badRequest('A value can only come from this dossier’s documents.');
  const pages = await tx
    .select({
      documentId: financeDocumentPages.documentId,
      page: financeDocumentPages.page,
      text: financeDocumentPages.text,
    })
    .from(financeDocumentPages)
    .where(inArray(financeDocumentPages.documentId, docs));
  for (const s of given) {
    const of = pages.filter((p) => p.documentId === s.documentId && (s.page === null || p.page === s.page));
    if (s.page !== null && of.length === 0) throw badRequest(`That document has no page ${s.page}.`);
    if (s.text && !of.some((p) => squeezed(p.text).includes(squeezed(s.text as string))))
      throw badRequest(
        s.page === null
          ? 'Those words aren’t in that document. Quote them as they are there.'
          : `Those words aren’t on page ${s.page} of that document. Quote them as they are there.`,
      );
  }
}
