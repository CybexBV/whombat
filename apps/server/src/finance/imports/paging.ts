/**
 * Paging Finance's newest-first lists: the cursor is the last row's sort value and id, so a page starts right after it
 * whatever was added meanwhile.
 */
import { and, eq, lt, or, type SQL } from 'drizzle-orm';
import type { PgColumn } from 'drizzle-orm/pg-core';

export function encodePage(sortValue: string, id: string): string {
  return Buffer.from(JSON.stringify([sortValue, id]), 'utf8').toString('base64url');
}

/** The sort value and id of a cursor; null for one this server didn't make. */
export function decodePage(cursor: string | undefined): [string, string] | null {
  if (!cursor) return null;
  try {
    const value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    return Array.isArray(value) && value.length === 2 && value.every((v) => typeof v === 'string')
      ? (value as [string, string])
      : null;
  } catch {
    return null;
  }
}

/** Rows after the cursor in newest-first order: an older sort value, or the same one with a lower id. */
export function afterPage(
  cursor: string | undefined,
  sort: PgColumn,
  id: PgColumn,
  toValue = (v: string) => v as unknown,
): SQL[] {
  const page = decodePage(cursor);
  if (!page) return [];
  const value = toValue(page[0]);
  return [or(lt(sort, value), and(eq(sort, value), lt(id, page[1]))) as SQL];
}
