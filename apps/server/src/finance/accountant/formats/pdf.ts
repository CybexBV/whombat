/**
 * Reading an accountant's PDF through the isolated PDF worker (`connectors/pdf-read.ts`) and sorting it by its own
 * words. Scanned PDFs without text stay unclassified (`other`, `pages: null`) with no error so AI or the owner can
 * handle them later; damaged or password-locked PDFs record a problem.
 */
import type { AccountantDocKind } from '@whombat/core';
import { classifyAccountantText, extractAccountantIdentifiersFromText } from '@whombat/core/finance';
import { type PdfRead, readPdf } from '../../../connectors/pdf-read';
import { emptyIdentifiers, emptyRead, personalByWords } from './common';
import type { AccountantRead } from './types';

export const PDF_TEXT_MAX_CHARS = 400_000;

export async function readAccountantPdf(
  bytes: Uint8Array,
  name: string,
  reader: (bytes: Uint8Array, maxChars: number) => Promise<PdfRead> = readPdf,
  describedAs?: AccountantDocKind,
): Promise<AccountantRead> {
  let reply: PdfRead;
  try {
    reply = await reader(bytes, PDF_TEXT_MAX_CHARS);
  } catch {
    reply = { ok: false, why: 'broken' };
  }

  if (!reply.ok) {
    if (reply.why === 'password') {
      return emptyRead({ problems: [{ code: 'unsafe', at: 'encrypted' }] });
    }
    return emptyRead({ problems: [{ code: 'unreadable', at: reply.why }] });
  }

  const pages = (reply.pageTexts ?? []).map((p) => p ?? '');
  if (!pages.some((p) => p.trim())) {
    return emptyRead({ pages: null });
  }

  // Also inspect visually aligned rows when present, so labels separated from numbers by columns still match.
  const rows = (reply.pageRows ?? []).filter((r) => r.trim().length > 0);
  const identifierInputs = rows.length > 0 ? [...pages, ...rows] : pages;
  const identifiers = extractAccountantIdentifiersFromText(identifierInputs);

  let classified = classifyAccountantText(pages, name);
  if (classified.kind === 'other' && rows.length > 0) {
    const fromRows = classifyAccountantText(rows, name);
    if (fromRows.kind !== 'other') classified = fromRows;
  }

  if (personalByWords(identifiers, classified.kind, describedAs)) {
    return emptyRead({
      kind: classified.kind,
      topic: classified.topic,
      role: classified.role,
      readSource: classified.kind === 'other' ? null : 'text',
      sure: false,
      period: classified.period,
      fiscalYear: classified.fiscalYear,
      identifiers: { ...emptyIdentifiers(), privatePerson: identifiers.privatePerson },
      problems: [{ code: 'private_person', at: null }],
      pages: null,
    });
  }

  return emptyRead({
    kind: classified.kind,
    topic: classified.topic,
    role: classified.role,
    readSource: classified.kind === 'other' ? null : 'text',
    sure: false,
    period: classified.period,
    fiscalYear: classified.fiscalYear,
    identifiers,
    pages,
  });
}
