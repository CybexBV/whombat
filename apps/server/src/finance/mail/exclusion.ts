/**
 * Mail Finance takes is Finance's alone: Looks ahead leaves it out before it builds any list, so no triage pass, matter
 * or check reads an invoice. Only enabled sources of boxes with Finance on count.
 *
 * - A source on one of the person's own labels or folders takes every message that carries the label or sits in the
 *   folder.
 * - A source on the inbox, or on all received mail, would take the whole inbox that way. It decides per message by
 *   Finance's own record of it instead: mail Finance found no invoice in is Looks ahead's to read, and so is mail
 *   whose every document Finance put aside as not an invoice; mail it stored (or is still reading), will try again,
 *   lost or couldn't take stays out; mail it hasn't read yet waits for a later sweep (Finance reads within
 *   minutes), unless it came before the day the source reads from, which Finance never reads.
 *
 * Looks ahead and Finance name a message alike (Gmail's message id; an IMAP folder, its UIDVALIDITY and the UID), so a
 * record is found by the id Looks ahead has.
 */
import type { MailSummary } from '@whombat/core';
import { mailFolderKind } from '@whombat/core/finance';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { receivedAtOrAfter } from '../../connectors/types';
import type { Db, Tx } from '../../db/client';
import {
  burrows,
  financeDossierDocuments,
  financeDossiers,
  financeMailItems,
  financeMailSources,
  financeModule,
} from '../../db/schema/index';
import { dayStart } from '../../read/search';
import { readCursor } from './cursor';

/** A source on the inbox or all received mail, and the earliest mail Finance may read for it (ms). */
export interface BroadMailSource {
  id: string;
  fromMs: number;
}

export interface FinanceMailExclusion {
  /** Per connection, the folder ids and names (lower case) of its sources on one label or folder. */
  folders: ReadonlyMap<string, ReadonlySet<string>>;
  /** Per connection, its sources on the inbox or all received mail. */
  broad: ReadonlyMap<string, readonly BroadMailSource[]>;
}

/** Finance's record of a message, and `set_aside` for a stored one whose every document it put aside. */
export type FinanceMailStatus = (typeof financeMailItems.$inferSelect)['status'] | 'set_aside';

/** Per source, Finance's record of each message asked about, by message id. */
export type FinanceMailRecords = ReadonlyMap<string, ReadonlyMap<string, FinanceMailStatus>>;

export async function financeMailExclusion(
  db: Db | Tx,
  connectionIds: readonly string[],
): Promise<FinanceMailExclusion> {
  const folders = new Map<string, Set<string>>();
  const broad = new Map<string, BroadMailSource[]>();
  if (connectionIds.length === 0) return { folders, broad };
  const rows = await db
    .select({
      id: financeMailSources.id,
      connectionId: financeMailSources.connectionId,
      provider: financeMailSources.provider,
      folderId: financeMailSources.folderId,
      folderName: financeMailSources.folderName,
      activeFrom: financeMailSources.activeFrom,
      cursor: financeMailSources.cursor,
      timeZone: burrows.timeZone,
    })
    .from(financeMailSources)
    .innerJoin(financeModule, eq(financeModule.burrowId, financeMailSources.burrowId))
    .innerJoin(burrows, eq(burrows.id, financeMailSources.burrowId))
    .where(
      and(
        inArray(financeMailSources.connectionId, [...connectionIds]),
        eq(financeMailSources.enabled, true),
        eq(financeModule.enabled, true),
      ),
    );
  for (const r of rows) {
    if (mailFolderKind(r.provider, r.folderId)) {
      // A look the owner asked for further back (a backfill) reads from its own day while it goes on.
      const lookMs = readCursor(r.cursor).scan?.sinceMs ?? Number.POSITIVE_INFINITY;
      const list = broad.get(r.connectionId) ?? [];
      const dayMs = dayStart(r.activeFrom, r.timeZone || 'UTC').getTime();
      list.push({ id: r.id, fromMs: Math.min(dayMs, lookMs) });
      broad.set(r.connectionId, list);
      continue;
    }
    const set = folders.get(r.connectionId) ?? new Set<string>();
    set.add(r.folderId.toLowerCase());
    set.add(r.folderName.toLowerCase());
    folders.set(r.connectionId, set);
  }
  return { folders, broad };
}

/** Finance's records of `messageIds` under the sources on one connection's inbox or all received mail. */
export async function financeMailRecords(
  db: Db | Tx,
  sources: readonly BroadMailSource[],
  messageIds: readonly string[],
): Promise<FinanceMailRecords> {
  const out = new Map<string, Map<string, FinanceMailStatus>>();
  if (sources.length === 0 || messageIds.length === 0) return out;
  const rows = await db
    .select({
      sourceId: financeMailItems.sourceId,
      messageId: financeMailItems.messageId,
      status: financeMailItems.status,
      documentIds: financeMailItems.documentIds,
    })
    .from(financeMailItems)
    .where(
      and(
        inArray(
          financeMailItems.sourceId,
          sources.map((s) => s.id),
        ),
        inArray(financeMailItems.messageId, [...new Set(messageIds)]),
      ),
    );
  const aside = await putAsideDocuments(
    db,
    rows.filter((r) => r.status === 'stored').flatMap((r) => r.documentIds),
  );
  for (const r of rows) {
    const bySource = out.get(r.sourceId) ?? new Map<string, FinanceMailStatus>();
    const allAside =
      r.status === 'stored' && r.documentIds.length > 0 && r.documentIds.every((id) => aside.has(id));
    bySource.set(r.messageId, allAside ? 'set_aside' : r.status);
    out.set(r.sourceId, bySource);
  }
  return out;
}

/**
 * The documents among `ids` that Finance read and put aside, and kept nowhere: each is in a dossier, and every dossier
 * it is in is one Finance put aside. A document still being read is in none yet, so its mail stays out until it is.
 */
async function putAsideDocuments(db: Db | Tx, ids: readonly string[]): Promise<Set<string>> {
  const out = new Set<string>();
  if (ids.length === 0) return out;
  const rows = await db
    .select({
      documentId: financeDossierDocuments.documentId,
      aside: sql<boolean>`(${financeDossiers.status} = 'not_invoice' and ${financeDossiers.setAsideAt} is not null)`,
    })
    .from(financeDossierDocuments)
    .innerJoin(financeDossiers, eq(financeDossiers.id, financeDossierDocuments.dossierId))
    .where(inArray(financeDossierDocuments.documentId, [...new Set(ids)]));
  const kept = new Set(rows.filter((r) => !r.aside).map((r) => r.documentId));
  for (const r of rows) if (r.aside && !kept.has(r.documentId)) out.add(r.documentId);
  return out;
}

/** Whether a source on the inbox or all received mail keeps a message from Looks ahead, by Finance's record of it. */
function broadTakes(
  source: BroadMailSource,
  status: FinanceMailStatus | undefined,
  message: Pick<MailSummary, 'date'>,
): boolean {
  if (status === 'no_documents' || status === 'set_aside') return false;
  if (status) return true;
  // Not read yet: Finance will read it when it came on or after the source's day. A date that can't be read waits too.
  return receivedAtOrAfter(message.date, new Date(source.fromMs));
}

/**
 * Whether Finance takes a message from Looks ahead: one of its labels (Gmail's label names and ids) or its folder
 * (IMAP's path) is a Finance source's on that connection, or a source on the inbox or all received mail keeps it.
 */
export function takenByFinance(
  exclusion: FinanceMailExclusion,
  records: FinanceMailRecords,
  connectionId: string,
  message: Pick<MailSummary, 'id' | 'labels' | 'date'>,
): boolean {
  const set = exclusion.folders.get(connectionId);
  if (set && message.labels.some((l) => set.has(l.toLowerCase()))) return true;
  return (exclusion.broad.get(connectionId) ?? []).some((source) =>
    broadTakes(source, records.get(source.id)?.get(message.id), message),
  );
}
