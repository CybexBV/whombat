/**
 * The journal as the apps read it (docs/architecture/finance.md): an administration's entries, newest number first,
 * and one entry with its trail, so every entry leads to its evidence and its decision: the proposal it posted (as
 * approved), the dossier and documents behind it (for a bank line, the statement it came in), the bank lines it
 * books, and who approved it when, through which card. Reads only.
 */
import type { FinanceEntry, FinanceEntryTrail } from '@whombat/core';
import { and, count, eq, gte, inArray, lt, lte, sql } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import {
  financeAccounts,
  financeBankLines,
  financeBankStatements,
  financeDossierDocuments,
  financeEntries,
  financeLines,
  financePostings,
  financeProposals,
} from '../../db/schema/index';
import { notFound } from '../../lib/errors';
import { loadEntries } from '../views';
import { proposalView } from './proposals';

interface EntriesQuery {
  administrationId: string;
  from?: string;
  to?: string;
  accountCode?: string;
}

/** The entries a journal query takes, on every page. */
const entriesIn = (burrowId: string, query: EntriesQuery) => [
  eq(financeEntries.burrowId, burrowId),
  eq(financeEntries.adminId, query.administrationId),
  query.from ? gte(financeEntries.entryDate, query.from) : undefined,
  query.to ? lte(financeEntries.entryDate, query.to) : undefined,
  query.accountCode
    ? sql`exists (select 1 from ${financeLines} join ${financeAccounts} on ${financeAccounts.id} = ${financeLines.accountId}
              where ${financeLines.entryId} = ${financeEntries.id} and ${financeAccounts.code} = ${query.accountCode})`
    : undefined,
];

/** How many entries a journal query takes, over every page. */
export async function countEntries(db: Db, burrowId: string, query: EntriesQuery): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(financeEntries)
    .where(and(...entriesIn(burrowId, query)));
  return Number(row?.n ?? 0);
}

export async function listEntries(
  db: Db,
  burrowId: string,
  query: EntriesQuery & { cursor?: string; limit: number },
): Promise<{ entries: FinanceEntry[]; nextCursor: string | null }> {
  const before = query.cursor && /^\d+$/.test(query.cursor) ? Number(query.cursor) : null;
  const rows = await db
    .select({ id: financeEntries.id, number: financeEntries.number })
    .from(financeEntries)
    .where(
      and(...entriesIn(burrowId, query), before !== null ? lt(financeEntries.number, before) : undefined),
    )
    .orderBy(sql`${financeEntries.number} desc`)
    .limit(query.limit + 1);
  const page = rows.slice(0, query.limit);
  const last = page.at(-1);
  return {
    entries: await loadEntries(
      db,
      page.map((r) => r.id),
    ),
    nextCursor: rows.length > query.limit && last ? String(last.number) : null,
  };
}

/** One entry of the burrow with its trail. */
export async function entryWithTrail(
  db: Db,
  burrowId: string,
  entryId: string,
  protocolMinor?: number,
): Promise<{ entry: FinanceEntry; trail: FinanceEntryTrail }> {
  const [head] = await db
    .select({ id: financeEntries.id, proposalId: financePostings.proposalId })
    .from(financeEntries)
    .leftJoin(financePostings, eq(financePostings.id, financeEntries.postingId))
    .where(and(eq(financeEntries.id, entryId), eq(financeEntries.burrowId, burrowId)));
  if (!head) throw notFound('Entry');
  const [entry] = await loadEntries(db, [entryId]);
  if (!entry) throw notFound('Entry');
  const [proposal] = head.proposalId
    ? await db.select().from(financeProposals).where(eq(financeProposals.id, head.proposalId))
    : [];
  const dossierDocs = proposal?.dossierId
    ? await db
        .select({ documentId: financeDossierDocuments.documentId })
        .from(financeDossierDocuments)
        .where(eq(financeDossierDocuments.dossierId, proposal.dossierId))
    : [];
  const documentIds = new Set<string>();
  for (const l of entry.lines) if (l.documentId) documentIds.add(l.documentId);
  for (const d of dossierDocs) documentIds.add(d.documentId);
  const bankLineIds = new Set<string>();
  if (proposal?.bankLineId) bankLineIds.add(proposal.bankLineId);
  for (const l of entry.lines) if (l.bankLineId) bankLineIds.add(l.bankLineId);
  if (bankLineIds.size > 0) {
    const statements = await db
      .select({ documentId: financeBankStatements.documentId })
      .from(financeBankLines)
      .innerJoin(financeBankStatements, eq(financeBankStatements.id, financeBankLines.statementId))
      .where(and(inArray(financeBankLines.id, [...bankLineIds]), eq(financeBankLines.burrowId, burrowId)));
    for (const s of statements) documentIds.add(s.documentId);
  }
  const snapshot = proposal?.approvedSnapshot as { version?: number } | null | undefined;
  return {
    entry,
    trail: {
      proposal: proposal ? await proposalView(db, proposal, protocolMinor) : null,
      dossierId: proposal?.dossierId ?? null,
      documentIds: [...documentIds],
      bankLineIds: [...bankLineIds],
      approval:
        proposal?.approvedAt && snapshot?.version
          ? {
              at: proposal.approvedAt.toISOString(),
              by: proposal.approvedBy,
              decisionRef: proposal.decisionRef,
              version: snapshot.version,
            }
          : null,
      importId: entry.importId,
    },
  };
}

/** The dossier each entry's proposal came from, for ledger rows (read in the snapshot the rows were read in). */
export async function dossiersOfEntries(
  db: Db | Tx,
  entryIds: readonly string[],
): Promise<Map<string, string>> {
  if (entryIds.length === 0) return new Map();
  const rows = await db
    .select({ entryId: financeEntries.id, dossierId: financeProposals.dossierId })
    .from(financeEntries)
    .innerJoin(financePostings, eq(financePostings.id, financeEntries.postingId))
    .innerJoin(financeProposals, eq(financeProposals.id, financePostings.proposalId))
    .where(inArray(financeEntries.id, [...entryIds]));
  return new Map(rows.flatMap((r) => (r.dossierId ? [[r.entryId, r.dossierId] as const] : [])));
}
