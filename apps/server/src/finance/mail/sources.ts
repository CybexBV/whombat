/**
 * Finance's mail sources as the apps see them, and the owner's mail connections a source may read. Reads only.
 */
import type { FinanceMailSource } from '@whombat/core';
import { and, asc, count, eq, inArray } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import { connections, financeMailItems, financeMailSources } from '../../db/schema/index';
import { thePerson } from '../../domain/the-person';
import { notFound } from '../../lib/errors';
import { readCursor } from './cursor';

export type MailSourceRow = typeof financeMailSources.$inferSelect;
export type ConnectionRow = typeof connections.$inferSelect;

/** What went wrong with a source last, as the code the apps show. */
export type MailSourceProblem = NonNullable<FinanceMailSource['problem']>;

const PROBLEMS = new Set<MailSourceProblem>(['needs_reconnect', 'folder_gone', 'unavailable', 'read_failed']);

type MailCounts = FinanceMailSource['counts'];

/**
 * Stored and waiting messages per source, and those Finance couldn't read (`gone`: they left the folder first; or their
 * files couldn't be taken): each is a gap the owner should see until they say they dealt with it, not one that quietly
 * leaves the counts.
 */
export async function mailSourceCounts(
  db: Db | Tx,
  sourceIds: readonly string[],
): Promise<Map<string, MailCounts>> {
  const out = new Map<string, MailCounts>();
  if (sourceIds.length === 0) return out;
  const rows = await db
    .select({ sourceId: financeMailItems.sourceId, status: financeMailItems.status, n: count() })
    .from(financeMailItems)
    .where(
      and(
        inArray(financeMailItems.sourceId, [...sourceIds]),
        inArray(financeMailItems.status, ['stored', 'retry', 'gone', 'skipped']),
      ),
    )
    .groupBy(financeMailItems.sourceId, financeMailItems.status);
  for (const r of rows) {
    const c = out.get(r.sourceId) ?? { stored: 0, waiting: 0, gone: 0 };
    if (r.status === 'stored') c.stored = Number(r.n);
    else if (r.status === 'gone' || r.status === 'skipped') c.gone = (c.gone ?? 0) + Number(r.n);
    else c.waiting = Number(r.n);
    out.set(r.sourceId, c);
  }
  return out;
}

/** How far a look through the folder's older mail got, while one is going on. */
function readingOf(row: MailSourceRow): FinanceMailSource['reading'] {
  const scan = readCursor(row.cursor).scan;
  if (!row.enabled || !scan) return null;
  return { reachedAt: scan.reachedMs === undefined ? null : new Date(scan.reachedMs).toISOString() };
}

export function toFinanceMailSource(
  row: MailSourceRow,
  counts: MailCounts = { stored: 0, waiting: 0, gone: 0 },
): FinanceMailSource {
  const code = row.error?.code as MailSourceProblem | undefined;
  return {
    id: row.id as FinanceMailSource['id'],
    connectionId: row.connectionId,
    provider: row.provider,
    folderId: row.folderId.slice(0, 300),
    folderName: row.folderName.slice(0, 200),
    administrationIds: row.adminIds as FinanceMailSource['administrationIds'],
    activeFrom: row.activeFrom,
    enabled: row.enabled,
    lastAttemptAt: row.lastAttemptAt?.toISOString() ?? null,
    lastSuccessAt: row.lastSuccessAt?.toISOString() ?? null,
    problem: code && PROBLEMS.has(code) ? code : null,
    counts,
    reading: readingOf(row),
  };
}

/** Every source of the burrow, with its counts, in the order they were added. */
export async function listMailSources(db: Db | Tx, burrowId: string): Promise<FinanceMailSource[]> {
  const rows = await db
    .select()
    .from(financeMailSources)
    .where(eq(financeMailSources.burrowId, burrowId))
    .orderBy(asc(financeMailSources.createdAt), asc(financeMailSources.id));
  const counts = await mailSourceCounts(
    db,
    rows.map((r) => r.id),
  );
  return rows.map((r) => toFinanceMailSource(r, counts.get(r.id)));
}

/** One source of the burrow with its counts, or `not_found`. */
export async function mailSourceOf(db: Db | Tx, burrowId: string, id: string): Promise<FinanceMailSource> {
  const [row] = await db
    .select()
    .from(financeMailSources)
    .where(and(eq(financeMailSources.id, id), eq(financeMailSources.burrowId, burrowId)));
  if (!row) throw notFound('Mail source');
  const counts = await mailSourceCounts(db, [row.id]);
  return toFinanceMailSource(row, counts.get(row.id));
}

/**
 * A mail connection of the box's owner (connections belong to accounts): the owner's own, with mail among its
 * services. Anyone else's, or one without mail, is `not_found`, so a source never reads another person's mailbox.
 */
export async function ownerMailConnection(
  db: Db | Tx,
  burrowId: string,
  connectionId: string,
): Promise<ConnectionRow> {
  const owner = await thePerson(db, burrowId);
  const [row] = owner?.accountId
    ? await db
        .select()
        .from(connections)
        .where(and(eq(connections.id, connectionId), eq(connections.accountId, owner.accountId)))
    : [];
  if (!row?.services.includes('mail')) throw notFound('Mail connection');
  return row;
}

/** Every mail connection of the box's owner, in the order they were made. */
export async function ownerMailConnections(db: Db | Tx, burrowId: string): Promise<ConnectionRow[]> {
  const owner = await thePerson(db, burrowId);
  if (!owner?.accountId) return [];
  const rows = await db
    .select()
    .from(connections)
    .where(eq(connections.accountId, owner.accountId))
    .orderBy(asc(connections.createdAt), asc(connections.id));
  return rows.filter((r) => r.services.includes('mail'));
}
