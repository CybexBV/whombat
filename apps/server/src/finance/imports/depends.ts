/**
 * Whether what an import's preview read besides the business's version is still so (docs/architecture/finance.md,
 * Imports): the bank accounts its statements go to (each one's ledger account and currency), and the opening of the
 * books' first day it compared its file with, its receivables' due dates included. Neither moves the business's version, so the preview keeps them itself
 * (`ImportDepends`) and running the import, each of its chunks and a new preview of a failed one look again. A payroll
 * preview kept before the exact references, whose list said two changed runs in the same words, counts as changed too:
 * only a new preview says which run each warning is about. A read; inside a chunk's transaction it reads under the
 * box's lock.
 */
import { and, eq, inArray } from 'drizzle-orm';
import type { Db } from '../../db/client';
import { financeBankAccounts } from '../../db/schema/index';
import { openingDatesRevision } from './opening-dates';
import { earlierWordsAmbiguous } from './payroll-said';
import { openingRevision } from './posted';
import type { ImportRow } from './views';
import { importNext } from './work';

export async function dependsChanged(db: Db, row: ImportRow): Promise<boolean> {
  const depends = importNext(row.progress.next).depends;
  if (!depends) return false;
  if (earlierWordsAmbiguous(depends)) return true;
  const seen = depends.bankAccounts ?? [];
  if (seen.length > 0) {
    const now = await db
      .select({
        iban: financeBankAccounts.iban,
        id: financeBankAccounts.id,
        accountId: financeBankAccounts.accountId,
        currency: financeBankAccounts.currency,
      })
      .from(financeBankAccounts)
      .where(
        and(
          eq(financeBankAccounts.adminId, row.adminId),
          inArray(
            financeBankAccounts.iban,
            seen.map((b) => b.iban),
          ),
        ),
      );
    const byIban = new Map(now.map((a) => [a.iban, a]));
    for (const b of seen) {
      const a = byIban.get(b.iban);
      if (!a || a.id !== b.id || a.accountId !== b.accountId || a.currency !== b.currency) return true;
    }
  }
  if (depends.opening) {
    const revision = await openingRevision(db, row.adminId, depends.opening.date, row.id);
    if (revision !== depends.opening.revision) return true;
    if (
      depends.opening.dates !== undefined &&
      (await openingDatesRevision(db, row.adminId, row.id)) !== depends.opening.dates
    )
      return true;
  }
  return false;
}
