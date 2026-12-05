/**
 * Finance's documents as Files shows them (docs/architecture/finance.md, “Documents in Files”): every original sorted
 * into its business, year and folder. Nothing is stored for it: where a document sits follows from the dossier it is in
 * (its business, kind and invoice day) or the import that read it (its business and the day it arrived), so a dossier
 * the owner moves or marks moves in Files too. A duplicate's copy stays out (its invoice is there already), so does mail
 * Finance put aside as no invoice (until the owner keeps it), and so does a document nothing has placed yet (one still
 * being read, or a file for an import that was never previewed).
 */
import type {
  FinanceArchiveEntry,
  FinanceArchiveFolder,
  FinanceArchiveFolderCount,
  FinanceArchiveTree,
  FinanceArchiveYear,
} from '@whombat/core';
import { and, eq, inArray, type SQL, sql } from 'drizzle-orm';
import type { Db } from '../db/client';
import { financeAdministrations, financeDocuments } from '../db/schema/index';
import { badRequest } from '../lib/errors';
import { toFinanceDocument } from './archive';
import { readsFinanceRatesBeforeStart } from './views';

/** The order a business's folders are listed in. */
export const FOLDER_ORDER: readonly FinanceArchiveFolder[] = [
  'purchases',
  'sales',
  'receipts',
  'other',
  'imports',
];

/**
 * Where a dossier's documents sit, for Files and for the period package (`reports/package-originals.ts`), so the two
 * can't place a document differently. `x` is the dossier table's alias in the query, `c` the counterparty's.
 */
export const dossierShelf = {
  /** A duplicate's copy stays out (its invoice is there already), and so does mail put aside as no invoice. */
  kept: (x: string): SQL =>
    sql.raw(
      `${x}.status <> 'duplicate' and not (${x}.status = 'not_invoice' and ${x}.set_aside_at is not null)`,
    ),
  folder: (x: string): SQL =>
    sql.raw(`case
          when (${x}.status = 'not_invoice' and ${x}.before_start_at is null) or ${x}.kind = 'other' then 'other'
          when ${x}.kind in ('purchase_invoice', 'purchase_credit_note') then 'purchases'
          when ${x}.kind in ('sales_invoice', 'sales_credit_note') then 'sales'
          when ${x}.kind = 'receipt' then 'receipts'
          else 'other'
        end`),
  /** The invoice's day when Finance read a whole one; otherwise the day it arrived counts. */
  issueDay: (x: string): SQL =>
    sql.raw(
      `case when ${x}.fields->>'issueDate' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then ${x}.fields->>'issueDate' end`,
    ),
  party: (x: string, c: string): SQL =>
    sql.raw(`coalesce(${c}.name, case when ${x}.kind like 'sales%' then ${x}.fields->'buyer'->>'name'
          else ${x}.fields->'supplier'->>'name' end)`),
};

/**
 * The query's two parts after its `with`: one row per document, business and folder, from the dossiers' documents (a
 * copy marked duplicate, and mail put aside, left out) and each import's file once per business. The day is the
 * invoice's when Finance read a whole one, else the day it arrived on the box's clock.
 */
function placed(burrowId: string, timeZone: string): SQL {
  return sql`
    placed as (
      select dd.document_id, x.admin_id, x.id as dossier_id, null::text as import_id,
        ${dossierShelf.folder('x')} as folder,
        ${dossierShelf.issueDay('x')} as issue_day,
        ${dossierShelf.party('x', 'c')} as party,
        x.fields->>'invoiceNumber' as invoice_number,
        (x.status = 'not_invoice' and x.before_start_at is not null) as before_start
      from finance_dossier_documents dd
      join finance_dossiers x on x.id = dd.dossier_id
      left join finance_counterparties c on c.id = x.counterparty_id
      where dd.burrow_id = ${burrowId} and ${dossierShelf.kept('x')}
      union all
      select i.document_id, i.admin_id, null::text, i.id, 'imports', null::text, null::text, null::text, false
      from finance_imports i
      where i.burrow_id = ${burrowId}
    ),
    filed as (
      select distinct on (p.admin_id, p.folder, p.document_id)
        p.*, d.size, d.received_at,
        coalesce(p.issue_day, to_char(d.received_at at time zone ${timeZone}, 'YYYY-MM-DD')) as day
      from placed p
      join finance_documents d on d.id = p.document_id
      order by p.admin_id, p.folder, p.document_id, p.dossier_id nulls last, p.import_id desc
    )`;
}

interface TreeRow extends Record<string, unknown> {
  admin_id: string | null;
  year: number;
  folder: FinanceArchiveFolder;
  n: number;
  bytes: number;
  last: Date | string;
}

const iso = (v: Date | string): string => (v instanceof Date ? v : new Date(v)).toISOString();

/** Every business (one without documents too), staging last when it holds any, each by year (newest first) and folder. */
export async function archiveTree(db: Db, burrowId: string, timeZone: string): Promise<FinanceArchiveTree> {
  const rows = await db.execute<TreeRow>(sql`
    with ${placed(burrowId, timeZone)}
    select admin_id, substr(day, 1, 4)::int as year, folder, count(*)::int as n,
      coalesce(sum(size), 0)::bigint as bytes, max(received_at) as last
    from filed
    group by admin_id, substr(day, 1, 4), folder`);
  // Every business shows, one without documents too, so a first document can be kept there from Files.
  const admins = await db
    .select({ id: financeAdministrations.id, name: financeAdministrations.name })
    .from(financeAdministrations)
    .where(eq(financeAdministrations.burrowId, burrowId));
  const names = new Map(admins.map((a) => [a.id, a.name]));

  const byAdmin = new Map<string | null, TreeRow[]>(admins.map((a) => [a.id, []]));
  for (const r of rows) byAdmin.set(r.admin_id, [...(byAdmin.get(r.admin_id) ?? []), r]);
  const sum = (list: { count: number; bytes: number; lastAddedAt: string }[]) => ({
    count: list.reduce((n, x) => n + x.count, 0),
    bytes: list.reduce((n, x) => n + x.bytes, 0),
    lastAddedAt: list.reduce((at, x) => (x.lastAddedAt > at ? x.lastAddedAt : at), ''),
  });
  const business = (list: FinanceArchiveYear[]) => {
    const total = sum(list);
    return { ...total, lastAddedAt: total.lastAddedAt || null };
  };
  const businesses = [...byAdmin.entries()].map(([adminId, list]) => {
    const years = [...new Set(list.map((r) => Number(r.year)))]
      .sort((a, b) => b - a)
      .map((year): FinanceArchiveYear => {
        const folders = list
          .filter((r) => Number(r.year) === year)
          .map(
            (r): FinanceArchiveFolderCount => ({
              folder: r.folder,
              count: Number(r.n),
              bytes: Number(r.bytes),
              lastAddedAt: iso(r.last),
            }),
          )
          .sort((a, b) => FOLDER_ORDER.indexOf(a.folder) - FOLDER_ORDER.indexOf(b.folder));
        return { year, ...sum(folders), folders };
      });
    return {
      administrationId: adminId,
      name: adminId ? (names.get(adminId) ?? null) : null,
      ...business(years),
      years,
    };
  });
  businesses.sort((a, b) => {
    if (!a.administrationId) return 1;
    if (!b.administrationId) return -1;
    return (a.name ?? '').localeCompare(b.name ?? '');
  });
  return { businesses };
}

interface EntryRow extends Record<string, unknown> {
  document_id: string;
  dossier_id: string | null;
  import_id: string | null;
  day: string;
  party: string | null;
  invoice_number: string | null;
  before_start: boolean;
}

/** A page's cursor: the last row's day and document. */
const cursorOf = (row: EntryRow): string => `${row.day}~${row.document_id}`;

function after(cursor: string | undefined): { day: string; id: string } | null {
  if (!cursor) return null;
  const [day, id] = cursor.split('~');
  if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day) || !id) throw badRequest('That page doesn’t exist.');
  return { day, id };
}

/** One folder of a business's year (or staging's), newest day first. */
export async function archiveList(
  db: Db,
  burrowId: string,
  timeZone: string,
  query: {
    administrationId?: string | undefined;
    staging?: boolean | undefined;
    year: number;
    folder: FinanceArchiveFolder;
    cursor?: string | undefined;
    limit: number;
  },
  protocolMinor?: number,
): Promise<{ documents: FinanceArchiveEntry[]; nextCursor: string | null }> {
  if (!query.administrationId && !query.staging)
    throw badRequest('Say which business, or staging for the documents waiting for theirs.');
  const from = after(query.cursor);
  const found = await db.execute<EntryRow>(sql`
    with ${placed(burrowId, timeZone)}
    select document_id, dossier_id, import_id, day, party, invoice_number, before_start
    from filed
    where ${query.administrationId ? sql`admin_id = ${query.administrationId}` : sql`admin_id is null`}
      and folder = ${query.folder}
      and substr(day, 1, 4) = ${String(query.year)}
      ${from ? sql`and (day < ${from.day} or (day = ${from.day} and document_id < ${from.id}))` : sql``}
    order by day desc, document_id desc
    limit ${query.limit + 1}`);
  const rows = found.slice(0, query.limit);
  const ids = rows.map((r) => r.document_id);
  const docs = ids.length
    ? await db
        .select()
        .from(financeDocuments)
        .where(and(eq(financeDocuments.burrowId, burrowId), inArray(financeDocuments.id, ids)))
    : [];
  const byId = new Map(docs.map((d) => [d.id, d]));
  const knowsBeforeStart = readsFinanceRatesBeforeStart(protocolMinor);
  const documents = rows.flatMap((r): FinanceArchiveEntry[] => {
    const doc = byId.get(r.document_id);
    if (!doc) return [];
    return [
      {
        document: toFinanceDocument(doc),
        day: r.day,
        dossierId: r.dossier_id,
        importId: r.import_id,
        counterpartyName: r.party?.slice(0, 200) ?? null,
        invoiceNumber: r.invoice_number?.slice(0, 80) ?? null,
        ...(knowsBeforeStart && r.before_start ? { beforeStart: true } : {}),
      },
    ];
  });
  const last = rows[rows.length - 1];
  return { documents, nextCursor: found.length > query.limit && last ? cursorOf(last) : null };
}
