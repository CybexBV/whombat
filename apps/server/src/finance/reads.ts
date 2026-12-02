/**
 * Finance's reads that the owner's screens (`routes/`) and the assistant's tools (`assistant/tools.ts`) share: one
 * query each, so the assistant sees exactly what the owner's screen shows. Owner checks stay with the callers
 * (`financeRoute`, the tools' turn check); these only read.
 */
import {
  FINANCE_LIST_MAX,
  type FinanceAccount,
  type FinanceBankAccount,
  type FinanceBankLine,
  type FinanceDocumentContent,
  type FinanceDossierSummary,
  type FinancePeriod,
  type OpenItem,
} from '@whombat/core';
import { and, asc, count, desc, eq, gt, gte, inArray, isNull, lt, lte, not, or, type SQL } from 'drizzle-orm';
import type { Db } from '../db/client';
import {
  financeAccounts,
  financeAdministrations,
  financeBankAccounts,
  financeBankLines,
  financeCounterparties,
  financeDocumentPages,
  financeDocuments,
  financeDossiers,
  financePeriods,
  financeQuestions,
} from '../db/schema/index';
import { badRequest, notFound } from '../lib/errors';
import { toFinanceBankLine } from './bank/views';
import { dossiersOfEntries } from './booking/entries';
import { openItems, toOpenItem } from './booking/facts';
import { fiscalYearMonths, fiscalYearOf } from './dates';
import { toFinanceDossierSummary } from './documents/views';
import { afterPage, encodePage } from './imports/paging';
import { generalLedger, inSnapshot } from './reports/balances';
import { type AdministrationRow, toFinanceAccount, toFinanceBankAccount, toFinancePeriod } from './views';

/** An administration of the burrow, or `not_found`. */
export async function administrationOf(db: Db, burrowId: string, id: string): Promise<AdministrationRow> {
  const [row] = await db
    .select()
    .from(financeAdministrations)
    .where(and(eq(financeAdministrations.id, id), eq(financeAdministrations.burrowId, burrowId)));
  if (!row) throw notFound('Administration');
  return row;
}

/* Documents -------------------------------------------------------------------------------------------------------- */

export async function documentOf(
  db: Db,
  burrowId: string,
  id: string,
): Promise<typeof financeDocuments.$inferSelect> {
  const [row] = await db
    .select()
    .from(financeDocuments)
    .where(and(eq(financeDocuments.id, id), eq(financeDocuments.burrowId, burrowId)));
  if (!row) throw notFound('Document');
  return row;
}

/** The text Whombat read from a document's pages, at most `maxChars` of it (the answer says when it cut some). */
export async function documentContent(
  db: Db,
  burrowId: string,
  documentId: string,
  query: { fromPage: number; pages: number },
  maxChars: number,
): Promise<FinanceDocumentContent> {
  const row = await documentOf(db, burrowId, documentId);
  const last = query.fromPage + query.pages - 1;
  const pages = await db
    .select({ page: financeDocumentPages.page, text: financeDocumentPages.text })
    .from(financeDocumentPages)
    .where(
      and(
        eq(financeDocumentPages.documentId, row.id),
        gte(financeDocumentPages.page, query.fromPage),
        lte(financeDocumentPages.page, last),
      ),
    )
    .orderBy(asc(financeDocumentPages.page));
  let room = maxChars;
  let truncated = false;
  const out: FinanceDocumentContent['pages'] = [];
  for (const p of pages) {
    if (room <= 0) {
      truncated = true;
      break;
    }
    const text = p.text.length > room ? p.text.slice(0, room) : p.text;
    if (text.length < p.text.length) truncated = true;
    room -= text.length;
    out.push({ page: p.page, text });
  }
  // Read and without pages is a file without text (a photo) when it says it has no pages, and unreadable otherwise.
  const status: FinanceDocumentContent['status'] = !row.textExtracted
    ? 'pending'
    : pages.length > 0 || (row.pageCount ?? 0) > 0
      ? 'read'
      : row.pageCount === 0
        ? 'none'
        : 'unreadable';
  return { documentId: row.id, status, pageCount: row.pageCount, pages: out, truncated };
}

/** A page's cursor: the last row's time and id, newest first. */
export function cursorOf(row: { createdAt: Date; id: string }): string {
  return `${row.createdAt.toISOString()}~${row.id}`;
}

export function pageAfter(cursor: string | undefined): { at: Date; id: string } | null {
  if (!cursor) return null;
  const [at, id] = cursor.split('~');
  const when = at ? new Date(at) : null;
  if (!when || Number.isNaN(when.getTime()) || !id) throw badRequest('That page doesn’t exist.');
  return { at: when, id };
}

/** Rows after the cursor, newest first: older, or as old with a smaller id. */
export function olderThan(
  at: typeof financeDossiers.createdAt | typeof financeQuestions.createdAt,
  id: typeof financeDossiers.id | typeof financeQuestions.id,
  after: { at: Date; id: string },
): SQL {
  return or(lt(at, after.at), and(eq(at, after.at), lt(id, after.id))) as SQL;
}

/** Open questions per dossier. */
async function openCounts(db: Db, ids: string[]): Promise<Map<string, number>> {
  if (ids.length === 0) return new Map();
  const rows = await db
    .select({ dossierId: financeQuestions.dossierId, n: count() })
    .from(financeQuestions)
    .where(and(inArray(financeQuestions.dossierId, ids), eq(financeQuestions.status, 'open')))
    .groupBy(financeQuestions.dossierId);
  return new Map(rows.map((r) => [r.dossierId ?? '', Number(r.n)]));
}

/** Dossiers, newest first: staging only, one administration's, or all. */
export async function listDossiers(
  db: Db,
  burrowId: string,
  query: {
    staging?: boolean | undefined;
    administrationId?: string | undefined;
    status?: string | undefined;
    kind?: string | undefined;
    cursor?: string | undefined;
    limit: number;
  },
): Promise<{ dossiers: FinanceDossierSummary[]; nextCursor: string | null }> {
  const after = pageAfter(query.cursor);
  const where = and(
    eq(financeDossiers.burrowId, burrowId),
    ...(query.staging
      ? [isNull(financeDossiers.adminId)]
      : query.administrationId
        ? [eq(financeDossiers.adminId, query.administrationId)]
        : []),
    ...(query.status ? [eq(financeDossiers.status, query.status)] : []),
    ...(query.kind ? [eq(financeDossiers.kind, query.kind)] : []),
    ...(after ? [olderThan(financeDossiers.createdAt, financeDossiers.id, after)] : []),
  );
  const rows = await db
    .select({ dossier: financeDossiers, counterparty: financeCounterparties.name })
    .from(financeDossiers)
    .leftJoin(financeCounterparties, eq(financeCounterparties.id, financeDossiers.counterpartyId))
    .where(where)
    .orderBy(desc(financeDossiers.createdAt), desc(financeDossiers.id))
    .limit(query.limit + 1);
  const page = rows.slice(0, query.limit);
  const open = await openCounts(
    db,
    page.map((r) => r.dossier.id),
  );
  const dossiers = page.map((r) =>
    toFinanceDossierSummary(r.dossier, r.counterparty, open.get(r.dossier.id) ?? 0),
  );
  const last = page.at(-1)?.dossier;
  return { dossiers, nextCursor: rows.length > query.limit && last ? cursorOf(last) : null };
}

/** A dossier of the burrow, or `not_found`. */
export async function dossierOf(
  db: Db,
  burrowId: string,
  id: string,
): Promise<typeof financeDossiers.$inferSelect> {
  const [row] = await db
    .select()
    .from(financeDossiers)
    .where(and(eq(financeDossiers.id, id), eq(financeDossiers.burrowId, burrowId)));
  if (!row) throw notFound('Dossier');
  return row;
}

/* Bank ------------------------------------------------------------------------------------------------------------- */

interface BankLinesScope {
  administrationId?: string | undefined;
  bankAccountId?: string | undefined;
  statementId?: string | undefined;
}

const bankLinesIn = (burrowId: string, scope: BankLinesScope): SQL[] => [
  eq(financeBankLines.burrowId, burrowId),
  ...(scope.administrationId ? [eq(financeBankLines.adminId, scope.administrationId)] : []),
  ...(scope.bankAccountId ? [eq(financeBankLines.bankAccountId, scope.bankAccountId)] : []),
  ...(scope.statementId ? [eq(financeBankLines.statementId, scope.statementId)] : []),
];

/**
 * Bank statement lines, newest booking day first. `open` takes only lines not booked yet (waiting, or set aside) before
 * the page is cut, so an old line still to book is on a page however many newer ones were booked.
 */
export async function listBankLines(
  db: Db,
  burrowId: string,
  query: BankLinesScope & {
    status?: string | undefined;
    open?: boolean | undefined;
    cursor?: string | undefined;
    limit: number;
  },
): Promise<{ lines: FinanceBankLine[]; nextCursor: string | null }> {
  const rows = await db
    .select()
    .from(financeBankLines)
    .where(
      and(
        ...bankLinesIn(burrowId, query),
        ...(query.status ? [eq(financeBankLines.status, query.status as 'new')] : []),
        ...(query.open ? [inArray(financeBankLines.status, ['new', 'proposed', 'ignored'])] : []),
        ...afterPage(query.cursor, financeBankLines.bookingDate, financeBankLines.id),
      ),
    )
    .orderBy(desc(financeBankLines.bookingDate), desc(financeBankLines.id))
    .limit(query.limit + 1);
  const page = rows.slice(0, query.limit);
  const last = page.at(-1);
  return {
    lines: page.map(toFinanceBankLine),
    nextCursor: rows.length > query.limit && last ? encodePage(last.bookingDate, last.id) : null,
  };
}

/** Per bank account, the lines that wait to be booked (not booked, not set aside), counted over all of them. */
export async function waitingBankLines(
  db: Db,
  burrowId: string,
  scope: BankLinesScope,
): Promise<{ bankAccountId: string; count: number }[]> {
  return db
    .select({ bankAccountId: financeBankLines.bankAccountId, count: count() })
    .from(financeBankLines)
    .where(and(...bankLinesIn(burrowId, scope), inArray(financeBankLines.status, ['new', 'proposed'])))
    .groupBy(financeBankLines.bankAccountId)
    .orderBy(asc(financeBankLines.bankAccountId));
}

/* Settings --------------------------------------------------------------------------------------------------------- */

/** An administration's accounts by code; `active` narrows to those open (or closed) on `today`. */
export async function listAccounts(
  db: Db,
  admin: AdministrationRow,
  today: string,
  query: { active?: boolean | undefined; cursor?: string | undefined; limit: number },
): Promise<{ accounts: FinanceAccount[]; nextCursor: string | null }> {
  const open = and(
    or(isNull(financeAccounts.activeFrom), lte(financeAccounts.activeFrom, today)),
    or(isNull(financeAccounts.activeUntil), gte(financeAccounts.activeUntil, today)),
  ) as SQL;
  const rows = await db
    .select()
    .from(financeAccounts)
    .where(
      and(
        eq(financeAccounts.adminId, admin.id),
        ...(query.cursor ? [gt(financeAccounts.code, query.cursor)] : []),
        ...(query.active === true ? [open] : query.active === false ? [not(open)] : []),
      ),
    )
    .orderBy(asc(financeAccounts.code))
    .limit(query.limit + 1);
  const page = rows.slice(0, query.limit);
  return {
    accounts: page.map(toFinanceAccount),
    nextCursor: rows.length > query.limit ? (page.at(-1)?.code ?? null) : null,
  };
}

/** The burrow's bank accounts, or one administration's, by name. */
export async function listBankAccounts(
  db: Db,
  burrowId: string,
  administrationId?: string,
): Promise<FinanceBankAccount[]> {
  const rows = await db
    .select({ bank: financeBankAccounts, code: financeAccounts.code })
    .from(financeBankAccounts)
    .innerJoin(financeAccounts, eq(financeAccounts.id, financeBankAccounts.accountId))
    .where(
      and(
        eq(financeBankAccounts.burrowId, burrowId),
        ...(administrationId ? [eq(financeBankAccounts.adminId, administrationId)] : []),
      ),
    )
    .orderBy(asc(financeBankAccounts.name), asc(financeBankAccounts.id))
    .limit(FINANCE_LIST_MAX);
  return rows.map((r) => toFinanceBankAccount(r.bank, r.code));
}

/** The months of one fiscal year (the one `today` is in unless `year` says), open or closed. */
export async function listPeriods(
  db: Db,
  admin: AdministrationRow,
  today: string,
  year?: number,
): Promise<{ year: number; periods: FinancePeriod[] }> {
  const fiscal = year ?? fiscalYearOf(today, admin.fiscalYearStartMonth);
  const months = fiscalYearMonths(fiscal, admin.fiscalYearStartMonth);
  const rows = await db
    .select()
    .from(financePeriods)
    .where(
      and(
        eq(financePeriods.adminId, admin.id),
        gte(financePeriods.startsOn, months[0]?.startsOn as string),
        lte(financePeriods.startsOn, months.at(-1)?.startsOn as string),
      ),
    );
  const byStart = new Map(rows.map((r) => [r.startsOn, r]));
  return {
    year: fiscal,
    periods: months.map((m) => toFinancePeriod(admin.id, m, byStart.get(m.startsOn) ?? null)),
  };
}

/* Reports ---------------------------------------------------------------------------------------------------------- */

/**
 * One account's general ledger, a page at a time. The account, its lines and the dossiers they came from are read in
 * one snapshot, so a chart change or a posting that lands meanwhile is in all of the page or in none of it.
 */
export async function ledgerOf(
  db: Db,
  admin: AdministrationRow,
  query: { accountCode: string; from: string; to: string; cursor?: string | undefined; limit: number },
) {
  const span = {
    from: query.from,
    to: query.to,
    limit: query.limit,
    ...(query.cursor ? { cursor: query.cursor } : {}),
  };
  const page = await inSnapshot(db, async (snapshot) => {
    const [account] = await snapshot
      .select()
      .from(financeAccounts)
      .where(and(eq(financeAccounts.adminId, admin.id), eq(financeAccounts.code, query.accountCode)));
    if (!account) throw notFound('Account');
    return generalLedger(snapshot, admin, account, span, dossiersOfEntries);
  });
  return {
    account: page.account,
    opening: page.opening,
    rows: page.rows.map(({ entryDescription: _, ...row }) => row),
    nextCursor: page.nextCursor,
  };
}

/** Where an open item stands in the pages: its day, its key, then its side (one key can be open on both sides). */
interface OpenItemKey {
  entryDate: string;
  itemRef: string;
  side: string;
}

/** Plain code-unit order, the same for sorting and for the cursor, so a page boundary never skips or repeats an item. */
function compareOpenItems(a: OpenItemKey, b: OpenItemKey): number {
  for (const k of ['entryDate', 'itemRef', 'side'] as const) if (a[k] !== b[k]) return a[k] < b[k] ? -1 : 1;
  return 0;
}

/** `day|side|key`; a cursor from before the side was in it (`day|key`) reads with no side. */
export function openItemCursor(key: OpenItemKey): string {
  return `${key.entryDate}|${key.side}|${key.itemRef}`;
}

function readOpenItemCursor(cursor: string): OpenItemKey {
  const entryDate = cursor.slice(0, 10);
  const rest = cursor.slice(11);
  const bar = rest.indexOf('|');
  const side = bar > 0 ? rest.slice(0, bar) : '';
  return side === 'receivable' || side === 'payable'
    ? { entryDate, side, itemRef: rest.slice(bar + 1) }
    : { entryDate, side: '', itemRef: rest };
}

/** Open receivables and payables on a day, a page at a time. */
export async function openItemsOf(
  db: Db,
  admin: AdministrationRow,
  query: {
    at: string;
    side?: 'receivable' | 'payable' | undefined;
    cursor?: string | undefined;
    limit: number;
  },
): Promise<{ items: OpenItem[]; nextCursor: string | null }> {
  const all = (
    await openItems(db, [admin.id], { at: query.at, ...(query.side ? { side: query.side } : {}) })
  ).sort(compareOpenItems);
  const after = query.cursor ? readOpenItemCursor(query.cursor) : null;
  const rest = after ? all.filter((i) => compareOpenItems(i, after) > 0) : all;
  const page = rest.slice(0, query.limit);
  const last = page.at(-1);
  return {
    items: page.map(toOpenItem),
    nextCursor: rest.length > query.limit && last ? openItemCursor(last) : null,
  };
}
