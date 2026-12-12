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
  type FinanceQuestion,
  type OpenItem,
} from '@whombat/core';
import type { FinanceDossierCounts } from '@whombat/core/contracts';
import { CURRENCY_EXPONENTS, searchedAmount } from '@whombat/core/finance';
import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  ne,
  not,
  notInArray,
  or,
  type SQL,
  sql,
} from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import {
  financeAccounts,
  financeAdministrations,
  financeBankAccounts,
  financeBankLines,
  financeCounterparties,
  financeDocumentPages,
  financeDocumentSources,
  financeDocuments,
  financeDossierDocuments,
  financeDossiers,
  financePeriods,
  financeProposals,
  financeQuestions,
} from '../db/schema/index';
import { badRequest, notFound } from '../lib/errors';
import { type BankLineRow, toFinanceBankLine } from './bank/views';
import { dossiersOfEntries } from './booking/entries';
import { openItems, toOpenItem } from './booking/facts';
import { fiscalYearMonths, fiscalYearOf } from './dates';
import { SALES_KINDS, toFinanceDossierSummary, toFinanceQuestion } from './documents/views';
import { afterPage, encodePage } from './imports/paging';
import { untypedReceiptUploads } from './receipts/untyped';
import { generalLedger, inSnapshot } from './reports/balances';
import { maskAccount } from './roles';
import {
  type AdministrationRow,
  readsFinanceRatesBeforeStart,
  toFinanceAccount,
  toFinanceBankAccount,
  toFinancePeriod,
} from './views';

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

/** Per dossier, how many questions are open and what the newest of them is about. */
async function openCounts(
  db: Db | Tx,
  ids: string[],
): Promise<Map<string, { n: number; reason: string | null }>> {
  if (ids.length === 0) return new Map();
  const rows = await db
    .select({
      dossierId: financeQuestions.dossierId,
      n: count(),
      reason: sql<
        string | null
      >`(array_agg(${financeQuestions.reason} order by ${financeQuestions.createdAt} desc, ${financeQuestions.id} desc))[1]`,
    })
    .from(financeQuestions)
    .where(and(inArray(financeQuestions.dossierId, ids), eq(financeQuestions.status, 'open')))
    .groupBy(financeQuestions.dossierId);
  return new Map(rows.map((r) => [r.dossierId ?? '', { n: Number(r.n), reason: r.reason }]));
}

const summaryOf = (
  r: { dossier: typeof financeDossiers.$inferSelect; counterparty: string | null },
  open: Map<string, { n: number; reason: string | null }>,
  aside: Map<string, AsideDetails> = new Map(),
  typeFirst: ReadonlySet<string> = new Set(),
  includeBeforeStart = true,
) => {
  const o = open.get(r.dossier.id);
  return toFinanceDossierSummary(
    r.dossier,
    r.counterparty,
    o?.n ?? 0,
    o?.reason ?? null,
    aside.get(r.dossier.id),
    typeFirst.has(r.dossier.id),
    includeBeforeStart,
  );
};

/** A dossier put aside (by Finance, or as private by the owner): “not an invoice” with its mark, not reopened. */
const PUT_ASIDE = and(
  eq(financeDossiers.status, 'not_invoice'),
  isNotNull(financeDossiers.setAsideAt),
) as SQL;
const NOT_PUT_ASIDE = or(
  ne(financeDossiers.status, 'not_invoice'),
  isNull(financeDossiers.setAsideAt),
) as SQL;

/** What a list says of a dossier put aside: its mail's sender and its file's name. */
export interface AsideDetails {
  sender: string | null;
  fileName: string | null;
}

/** The sender and file name of each put-aside dossier among `rows`, from its first document. */
async function asideDetails(
  db: Pick<Db, 'select'>,
  rows: readonly { dossier: typeof financeDossiers.$inferSelect }[],
): Promise<Map<string, AsideDetails>> {
  const ids = rows
    .filter((r) => r.dossier.status === 'not_invoice' && r.dossier.setAsideAt)
    .map((r) => r.dossier.id);
  const out = new Map<string, AsideDetails>();
  if (ids.length === 0) return out;
  const found = await db
    .select({
      dossierId: financeDossierDocuments.dossierId,
      fileName: financeDocuments.originalName,
      sender: sql<string | null>`${financeDocumentSources.sourceRef}->>'sender'`,
    })
    .from(financeDossierDocuments)
    .innerJoin(financeDocuments, eq(financeDocuments.id, financeDossierDocuments.documentId))
    .leftJoin(
      financeDocumentSources,
      and(
        eq(financeDocumentSources.documentId, financeDossierDocuments.documentId),
        eq(financeDocumentSources.source, 'mail'),
      ),
    )
    .where(inArray(financeDossierDocuments.dossierId, ids))
    .orderBy(asc(financeDossierDocuments.createdAt), asc(financeDocumentSources.seenAt));
  for (const f of found) {
    const had = out.get(f.dossierId);
    if (had?.sender) continue;
    out.set(f.dossierId, {
      sender: had?.sender ?? (typeof f.sender === 'string' && f.sender ? f.sender.slice(0, 320) : null),
      fileName: had?.fileName ?? (f.fileName ? f.fileName.slice(0, 255) : null),
    });
  }
  return out;
}

/** Where dossiers or questions are: staging only, one administration's, or all of the burrow's. */
interface FinanceScope {
  staging?: boolean | undefined;
  administrationId?: string | undefined;
}

const dossiersIn = (burrowId: string, scope: FinanceScope): SQL[] => [
  eq(financeDossiers.burrowId, burrowId),
  ...(scope.staging
    ? [isNull(financeDossiers.adminId)]
    : scope.administrationId
      ? [eq(financeDossiers.adminId, scope.administrationId)]
      : []),
];

/** A dossier that asks nothing more of the owner: booked, not an invoice, or a copy of another. */
const SETTLED_DOSSIER = ['booked', 'not_invoice', 'duplicate'];

/** The like-pattern for text as typed: its own `%`, `_` and `\` are matched as themselves. */
function containing(text: string): string {
  return `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/** Currencies by the decimals of their minor unit, other than two. */
const CURRENCIES_WITH = (decimals: number) =>
  Object.entries(CURRENCY_EXPONENTS)
    .filter(([, e]) => e === decimals)
    .map(([code]) => code);
const NO_DECIMALS = CURRENCIES_WITH(0);
const THREE_DECIMALS = CURRENCIES_WITH(3);

/**
 * What the owner typed, as the Documents list matches it: the supplier's or customer's name (as the list shows it) or
 * the invoice number holds it, or the total is that amount in the dossier's own currency.
 */
function dossierMatches(text: string): SQL {
  const f = financeDossiers.fields;
  const shownName = sql`coalesce(${financeCounterparties.name}, case when ${financeDossiers.kind} in (${sql.join(
    [...SALES_KINDS].map((k) => sql`${k}`),
    sql`, `,
  )}) then ${f}->'buyer'->>'name' else ${f}->'supplier'->>'name' end)`;
  const like = containing(text);
  const total = sql`abs(coalesce((${f}->>'totalGross')::bigint, (${f}->>'amountDue')::bigint))`;
  const currency = sql`upper(coalesce(${f}->>'currency', ''))`;
  const list = (codes: string[]) =>
    sql.join(
      codes.map((c) => sql`${c}`),
      sql`, `,
    );
  const amounts: SQL[] = [];
  const two = searchedAmount(text, 2);
  if (two !== null)
    amounts.push(
      sql`(${currency} not in (${list([...NO_DECIMALS, ...THREE_DECIMALS])}) and ${total} = ${two})`,
    );
  const none = searchedAmount(text, 0);
  if (none !== null) amounts.push(sql`(${currency} in (${list(NO_DECIMALS)}) and ${total} = ${none})`);
  const three = searchedAmount(text, 3);
  if (three !== null) amounts.push(sql`(${currency} in (${list(THREE_DECIMALS)}) and ${total} = ${three})`);
  return or(sql`${shownName} ilike ${like}`, sql`${f}->>'invoiceNumber' ilike ${like}`, ...amounts) as SQL;
}

/**
 * Dossiers, newest first: staging only, one administration's, or all. `todo` and `q` (what the owner typed) are taken
 * before the page is cut, so an old dossier still to do, or the one searched for, is on a page however many newer ones
 * there are.
 */
export async function listDossiers(
  db: Db,
  burrowId: string,
  query: FinanceScope & {
    status?: string | undefined;
    kind?: string | undefined;
    todo?: boolean | undefined;
    aside?: boolean | undefined;
    q?: string | undefined;
    cursor?: string | undefined;
    limit: number;
  },
  protocolMinor?: number,
): Promise<{ dossiers: FinanceDossierSummary[]; nextCursor: string | null }> {
  const after = pageAfter(query.cursor);
  const typed = query.q?.trim();
  const where = and(
    ...dossiersIn(burrowId, query),
    ...(query.status ? [eq(financeDossiers.status, query.status)] : []),
    ...(query.kind ? [eq(financeDossiers.kind, query.kind)] : []),
    ...(query.todo ? [notInArray(financeDossiers.status, SETTLED_DOSSIER)] : []),
    query.aside ? PUT_ASIDE : NOT_PUT_ASIDE,
    ...(typed ? [dossierMatches(typed)] : []),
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
  const aside = await asideDetails(db, page);
  const includeBeforeStart = readsFinanceRatesBeforeStart(protocolMinor);
  const dossiers = page.map((r) => summaryOf(r, open, aside, undefined, includeBeforeStart));
  const last = page.at(-1)?.dossier;
  return { dossiers, nextCursor: rows.length > query.limit && last ? cursorOf(last) : null };
}

/** How many dossiers each Documents filter holds in a scope, over all of them (`isToDo` on the web is the same rule). */
export async function dossierCounts(
  db: Db,
  burrowId: string,
  scope: FinanceScope,
): Promise<FinanceDossierCounts> {
  // Grouped by a plain column test (no bound value), so Postgres sees the select and the group as one expression.
  const marked = sql<boolean>`(${financeDossiers.setAsideAt} is not null)`;
  const rows = await db
    .select({ status: financeDossiers.status, marked, n: count() })
    .from(financeDossiers)
    .where(and(...dossiersIn(burrowId, scope)))
    .groupBy(financeDossiers.status, marked);
  const out: FinanceDossierCounts = { all: 0, todo: 0, booked: 0, not: 0, aside: 0 };
  for (const r of rows) {
    const n = Number(r.n);
    // What Finance put aside is counted on its own, in none of the other filters.
    if (r.status === 'not_invoice' && r.marked) {
      out.aside = (out.aside ?? 0) + n;
      continue;
    }
    out.all += n;
    if (!SETTLED_DOSSIER.includes(r.status)) out.todo += n;
    if (r.status === 'booked') out.booked += n;
    if (r.status === 'not_invoice') out.not += n;
  }
  return out;
}

/**
 * Dossiers by id, as a list shows them (with what each still asks). `receipts`: the caller reads receipts (from their
 * minor), so each says whether it is typed first.
 */
export async function dossierSummaries(
  db: Db | Tx,
  burrowId: string,
  ids: string[],
  options: { receipts?: boolean; beforeStart?: boolean; version?: boolean } = {},
): Promise<FinanceDossierSummary[]> {
  if (ids.length === 0) return [];
  const rows = await db
    .select({ dossier: financeDossiers, counterparty: financeCounterparties.name })
    .from(financeDossiers)
    .leftJoin(financeCounterparties, eq(financeCounterparties.id, financeDossiers.counterpartyId))
    .where(and(eq(financeDossiers.burrowId, burrowId), inArray(financeDossiers.id, ids)));
  const [open, typeFirst] = await Promise.all([
    openCounts(
      db,
      rows.map((r) => r.dossier.id),
    ),
    options.receipts
      ? untypedReceiptUploads(
          db,
          rows.map((r) => r.dossier),
        )
      : new Set<string>(),
  ]);
  const includeBeforeStart = options.beforeStart ?? true;
  return rows.map((r) => ({
    ...summaryOf(r, open, undefined, typeFirst, includeBeforeStart),
    ...(options.version ? { version: r.dossier.version } : {}),
  }));
}

/* Questions -------------------------------------------------------------------------------------------------------- */

interface QuestionsQuery extends FinanceScope {
  status: 'open' | 'answered' | 'withdrawn';
  reason?: string | undefined;
}

const questionsIn = (burrowId: string, query: QuestionsQuery): SQL[] => [
  eq(financeQuestions.burrowId, burrowId),
  eq(financeQuestions.status, query.status),
  ...(query.staging
    ? [isNull(financeQuestions.adminId)]
    : query.administrationId
      ? [eq(financeQuestions.adminId, query.administrationId)]
      : []),
  ...(query.reason ? [eq(financeQuestions.reason, query.reason)] : []),
];

/**
 * Finance's questions, newest first, a page at a time, each page with the dossiers and bank lines its questions are
 * about (so a list names every one of them, whatever page it is on); the first page also says how many match per
 * business, over every page.
 */
export async function listQuestions(
  db: Db,
  burrowId: string,
  query: QuestionsQuery & { cursor?: string | undefined; limit: number },
  protocolMinor?: number,
): Promise<{
  questions: FinanceQuestion[];
  nextCursor: string | null;
  bankLines: FinanceBankLine[];
  dossiers: FinanceDossierSummary[];
  counts?: { administrationId: string | null; count: number }[];
}> {
  const after = pageAfter(query.cursor);
  const rows = await db
    .select()
    .from(financeQuestions)
    .where(
      and(
        ...questionsIn(burrowId, query),
        ...(after ? [olderThan(financeQuestions.createdAt, financeQuestions.id, after)] : []),
      ),
    )
    .orderBy(desc(financeQuestions.createdAt), desc(financeQuestions.id))
    .limit(query.limit + 1);
  const page = rows.slice(0, query.limit);
  const last = page.at(-1);
  const lineIds = [...new Set(page.flatMap((q) => (q.bankLineId ? [q.bankLineId] : [])))];
  const dossierIds = [...new Set(page.flatMap((q) => (q.dossierId ? [q.dossierId] : [])))];
  const [lines, dossiers, counts] = await Promise.all([
    lineIds.length === 0
      ? []
      : db
          .select()
          .from(financeBankLines)
          .where(and(eq(financeBankLines.burrowId, burrowId), inArray(financeBankLines.id, lineIds))),
    dossierSummaries(db, burrowId, dossierIds, {
      beforeStart: readsFinanceRatesBeforeStart(protocolMinor),
    }),
    query.cursor
      ? null
      : db
          .select({ administrationId: financeQuestions.adminId, count: count() })
          .from(financeQuestions)
          .where(and(...questionsIn(burrowId, query)))
          .groupBy(financeQuestions.adminId)
          .orderBy(asc(financeQuestions.adminId))
          .limit(FINANCE_LIST_MAX),
  ]);
  return {
    questions: page.map(toFinanceQuestion),
    nextCursor: rows.length > query.limit && last ? cursorOf(last) : null,
    bankLines: lines.map((l) => toFinanceBankLine(l, protocolMinor)),
    dossiers,
    ...(counts ? { counts: counts.map((c) => ({ ...c, count: Number(c.count) })) } : {}),
  };
}

/* Drafts ----------------------------------------------------------------------------------------------------------- */

/** How many proposals `listProposals` finds for a query, over every page. */
export async function countProposals(
  db: Db | Tx,
  burrowId: string,
  query: {
    administrationId?: string | undefined;
    status?: string | undefined;
    dossierId?: string | undefined;
    bankLineId?: string | undefined;
  },
): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(financeProposals)
    .where(
      and(
        eq(financeProposals.burrowId, burrowId),
        ...(query.administrationId ? [eq(financeProposals.adminId, query.administrationId)] : []),
        ...(query.status ? [eq(financeProposals.status, query.status as 'draft')] : []),
        ...(query.dossierId ? [eq(financeProposals.dossierId, query.dossierId)] : []),
        ...(query.bankLineId ? [eq(financeProposals.bankLineId, query.bankLineId)] : []),
      ),
    );
  return Number(row?.n ?? 0);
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
 * Raw bank statement line rows for one page, newest booking day first. Shared by `listBankLines` and the
 * `finance.bankLines` route so the route can compute live line notes and draft `look` reasons in the same snapshot.
 */
export async function queryBankLinePage(
  db: Db | Tx,
  burrowId: string,
  query: BankLinesScope & {
    bankLineId?: string | undefined;
    status?: string | undefined;
    open?: boolean | undefined;
    cursor?: string | undefined;
    limit: number;
  },
): Promise<{ rows: BankLineRow[]; nextCursor: string | null }> {
  const rows = await db
    .select()
    .from(financeBankLines)
    .where(
      and(
        ...bankLinesIn(burrowId, query),
        ...(query.bankLineId ? [eq(financeBankLines.id, query.bankLineId)] : []),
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
    rows: page,
    nextCursor: rows.length > query.limit && last ? encodePage(last.bookingDate, last.id) : null,
  };
}

/**
 * Bank statement lines, newest booking day first. `open` takes only lines not booked yet (waiting, or set aside) before
 * the page is cut, so an old line still to book is on a page however many newer ones were booked.
 */
export async function listBankLines(
  db: Db | Tx,
  burrowId: string,
  query: BankLinesScope & {
    status?: string | undefined;
    open?: boolean | undefined;
    cursor?: string | undefined;
    limit: number;
  },
  protocolMinor?: number,
): Promise<{ lines: FinanceBankLine[]; nextCursor: string | null }> {
  const { rows, nextCursor } = await queryBankLinePage(db, burrowId, query);
  return {
    lines: rows.map((r) => toFinanceBankLine(r, protocolMinor)),
    nextCursor,
  };
}

/** Per bank account, the lines that wait to be booked (not booked, not set aside), counted over all of them. */
export async function waitingBankLines(
  db: Db | Tx,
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
  protocolMinor?: number,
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
    accounts: page.map((a) => maskAccount(toFinanceAccount(a), protocolMinor)),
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
  protocolMinor?: number,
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
    account: maskAccount(page.account, protocolMinor),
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
  protocolMinor?: number,
): Promise<{ items: OpenItem[]; nextCursor: string | null }> {
  const all = (
    await openItems(db, [admin.id], { at: query.at, ...(query.side ? { side: query.side } : {}) })
  ).sort(compareOpenItems);
  const after = query.cursor ? readOpenItemCursor(query.cursor) : null;
  const rest = after ? all.filter((i) => compareOpenItems(i, after) > 0) : all;
  const page = rest.slice(0, query.limit);
  const last = page.at(-1);
  return {
    items: page.map((item) => toOpenItem(item, protocolMinor)),
    nextCursor: rest.length > query.limit && last ? openItemCursor(last) : null,
  };
}
