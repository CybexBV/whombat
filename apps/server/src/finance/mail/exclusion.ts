/**
 * Mail Finance takes is Finance's alone: Looks ahead leaves out a message that carries a Finance source's label or sits
 * in its folder before it builds any list, so no triage pass, matter or check reads an invoice. Only enabled sources
 * of boxes with Finance on count.
 */
import type { MailSummary } from '@whombat/core';
import { and, eq, inArray } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import { financeMailSources, financeModule } from '../../db/schema/index';

/** Per connection, the folder ids and names (lower case) Finance reads there. */
export type FinanceMailFolders = ReadonlyMap<string, ReadonlySet<string>>;

export async function financeMailFolders(
  db: Db | Tx,
  connectionIds: readonly string[],
): Promise<FinanceMailFolders> {
  const out = new Map<string, Set<string>>();
  if (connectionIds.length === 0) return out;
  const rows = await db
    .select({
      connectionId: financeMailSources.connectionId,
      folderId: financeMailSources.folderId,
      folderName: financeMailSources.folderName,
    })
    .from(financeMailSources)
    .innerJoin(financeModule, eq(financeModule.burrowId, financeMailSources.burrowId))
    .where(
      and(
        inArray(financeMailSources.connectionId, [...connectionIds]),
        eq(financeMailSources.enabled, true),
        eq(financeModule.enabled, true),
      ),
    );
  for (const r of rows) {
    const set = out.get(r.connectionId) ?? new Set<string>();
    set.add(r.folderId.toLowerCase());
    set.add(r.folderName.toLowerCase());
    out.set(r.connectionId, set);
  }
  return out;
}

/**
 * Whether Finance takes a message: one of its labels (Gmail's label names and ids) or its folder (IMAP's path) is a
 * Finance source's on that connection.
 */
export function takenByFinance(
  folders: FinanceMailFolders,
  connectionId: string,
  message: Pick<MailSummary, 'labels'>,
): boolean {
  const set = folders.get(connectionId);
  if (!set || set.size === 0) return false;
  return message.labels.some((l) => set.has(l.toLowerCase()));
}
