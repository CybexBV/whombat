/**
 * The live `look`'s part for receipts with their payment (stage 1c): a payment whose item isn't in the journal yet
 * names the pending document draft that opens it (`waitsFor`), so *Book all* can book that draft first and the payment
 * right after it. Kept apart from `look.ts`, which is near the file-size cap.
 */
import { and, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import { financeProposals } from '../../db/schema/index';
import type { LookDraft, LookJournalItem } from './look-types';

type Reader = Db | Tx;

/** The key an item's opener is found by: its business and reference, either side. */
export function itemOpenerKey(adminId: string, itemRef: string): string {
  return `${adminId}\0${itemRef}`;
}

/**
 * Pending document drafts that open the items bank drafts pay while the journal doesn't have them yet, by
 * `itemOpenerKey`. Only the drafts' own items are read; none means none of them waits on a document.
 */
export async function loadItemOpeners(
  db: Reader,
  burrowId: string,
  drafts: readonly LookDraft[],
  journalItems: ReadonlyMap<string, LookJournalItem>,
): Promise<{ itemOpeners?: ReadonlyMap<string, string> }> {
  const inJournal = new Set([...journalItems.values()].map((j) => itemOpenerKey(j.adminId, j.itemRef)));
  const wanted = new Map<string, Set<string>>();
  for (const d of drafts) {
    if (!d.bankLineId) continue;
    for (const l of d.lines) {
      if (!l.itemRef || inJournal.has(itemOpenerKey(d.adminId, l.itemRef))) continue;
      const refs = wanted.get(d.adminId) ?? new Set<string>();
      refs.add(l.itemRef);
      wanted.set(d.adminId, refs);
    }
  }
  if (wanted.size === 0) return {};
  const refs = [...new Set([...wanted.values()].flatMap((s) => [...s]))];
  const rows = await db
    .select({ id: financeProposals.id, adminId: financeProposals.adminId, lines: financeProposals.lines })
    .from(financeProposals)
    .where(
      and(
        eq(financeProposals.burrowId, burrowId),
        inArray(financeProposals.adminId, [...wanted.keys()]),
        eq(financeProposals.status, 'draft'),
        isNotNull(financeProposals.dossierId),
        sql`exists (select 1 from jsonb_array_elements(${financeProposals.lines}) l where l ->> 'itemRef' in (${sql.join(
          refs.map((r) => sql`${r}`),
          sql`, `,
        )}))`,
      ),
    );
  const openers = new Map<string, string>();
  for (const row of rows) {
    for (const l of row.lines) {
      if (l.itemRef && wanted.get(row.adminId)?.has(l.itemRef))
        openers.set(itemOpenerKey(row.adminId, l.itemRef), row.id);
    }
  }
  return openers.size > 0 ? { itemOpeners: openers } : {};
}

/** The `waitsFor` an `item_not_in_books` reason carries, when a pending document draft opens the item. */
export function itemOpener(
  openers: ReadonlyMap<string, string> | undefined,
  adminId: string,
  itemRef: string,
): { waitsFor?: string } {
  const id = openers?.get(itemOpenerKey(adminId, itemRef));
  return id ? { waitsFor: id } : {};
}
