/**
 * Originals and their evidence links for Finance's period package (`package.ts`), read inside its snapshot:
 *
 * 1. The business's dossiers whose document day falls in `[from, to]` (the invoice's day, else the day it arrived),
 *    placed as Files places them (`shelf.ts`: a duplicate's copy and mail put aside stay out).
 * 2. Every document the journal entries of `[from, to]` cite: on a line, through the entry's dossier, through a bank
 *    line's statement, or through the import that posted it, so every document `reports/journal.csv` names is there.
 * 3. Bank statements overlapping `[from, to]` and imports done for `[from, to]`.
 *
 * Each query is bounded by the business and the dates, never by a list of ids, so a year of 70,000 entries is no
 * different to read than a quarter of ten, and only the dossiers of the period (with the fields the package names,
 * not their whole read) come back. Each document is placed once in its folder (`purchases`, `sales`, `receipts`,
 * `other`, `imports`) under a name that is unique in the archive even ignoring case.
 *
 * The same bytes stored for two businesses are one document in the archive, with a source per time they came in. The
 * package names and traces a file only through this business's sources: a document whose first name came with another
 * business's upload or mail gets this business's own name for it, or a neutral one.
 */
import {
  type DossierKind,
  type DossierStatus,
  type FinanceArchiveFolder,
  type FinanceDate,
  toCsv,
} from '@whombat/core';
import type { FinancePackageEvidence, FinancePackageFileSource } from '@whombat/core/contracts';
import { type SQL, sql } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import { dayIn } from '../dates';
import { dossierShelf, FOLDER_ORDER } from '../shelf';
import type { AdministrationRow } from '../views';

type Reader = Db | Tx;
type SourceKind = 'upload' | 'mail' | 'import';

export interface PackagedOriginalPlan {
  documentId: string;
  archivePath: string;
  /** The name the package uses: this business's own name for the file, or a neutral one (see the header). */
  originalName: string;
  mediaType: string;
  originalSha256: string;
  originalSize: number;
  firstSource: SourceKind | null;
  receivedAt: string | null;
  folder: FinanceArchiveFolder;
  day: FinanceDate;
  packagePath: string;
  sources: Extract<FinancePackageFileSource, { kind: 'archive_document' }>['sources'];
  evidence: FinancePackageEvidence;
}

export interface PackagedOriginalOutcome {
  plan: PackagedOriginalPlan;
  packagedSha256: string;
  packagedSize: number;
  exifStripped: boolean;
}

function folderRank(folder: FinanceArchiveFolder): number {
  const i = FOLDER_ORDER.indexOf(folder);
  return i >= 0 ? i : FOLDER_ORDER.length;
}

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
/** The longest name kept, in characters, before the package's own limits. */
const NAME_MAX_CHARS = 120;
/** The most a file system takes in one name: 255 bytes of UTF-8 (ext4, APFS, and NTFS's 255 characters at most). */
const SEGMENT_MAX_BYTES = 255;

/** A name's extension (`.pdf`), when it has a short one. */
function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 && name.length - dot <= 16 ? name.slice(dot) : '';
}

/** `text` cut to at most `max` characters (code points, never half of one). */
function cutChars(text: string, max: number): string {
  const chars = [...text];
  return chars.length <= max ? text : chars.slice(0, max).join('');
}

/** `text` cut to at most `max` bytes of UTF-8, between characters. */
function cutBytes(text: string, max: number): string {
  if (Buffer.byteLength(text, 'utf8') <= max) return text;
  let out = '';
  let used = 0;
  for (const ch of text) {
    const n = Buffer.byteLength(ch, 'utf8');
    if (used + n > max) break;
    out += ch;
    used += n;
  }
  return out;
}

/** An original's name as one safe path segment, keeping its extension. */
export function sanitizeFileName(raw: string): string {
  let clean = (raw.replace(/\\/g, '/').split('/').pop() ?? '')
    .replace(/[\p{Cc}<>:"|?*]/gu, '_')
    .replace(/\s+/g, ' ')
    .trim()
    // A leading dot hides a file; a trailing dot or space is dropped by Windows.
    .replace(/^\.+/, '')
    .replace(/[. ]+$/, '');
  if (!clean) return 'document';
  const dot = clean.lastIndexOf('.');
  const stem = dot > 0 ? clean.slice(0, dot) : clean;
  if (WINDOWS_RESERVED.test(stem)) clean = `_${clean}`;
  const ext = extensionOf(clean);
  if (!ext) return cutChars(clean, NAME_MAX_CHARS);
  const kept = cutChars(clean.slice(0, -ext.length), NAME_MAX_CHARS - [...ext].length);
  return `${kept}${ext}`;
}

/**
 * One original's file name in the package: `<day>_<name>`, with `_<suffix>` before its extension when given, its name
 * cut so the whole of it fits in `SEGMENT_MAX_BYTES`: every file system and unzip tool can then make the file.
 */
function packageFileSegment(day: string, name: string, suffix?: string): string {
  const ext = extensionOf(name);
  const stem = ext ? name.slice(0, -ext.length) : name;
  const tail = `${suffix ? `_${suffix}` : ''}${ext}`;
  const room = SEGMENT_MAX_BYTES - Buffer.byteLength(`${day}_${tail}`, 'utf8');
  const cut = cutBytes(stem, room);
  // A cut name doesn't end in a dot or space, which Windows would drop.
  const kept = cut === stem ? stem : cut.replace(/[. ]+$/, '');
  return `${day}_${kept || 'document'}${tail}`;
}

/**
 * The package paths of originals in their order: `originals/<folder>/<day>_<name>`, then with the start of the
 * document's id, then with a counter after that, until the path is unique ignoring case.
 */
export function packagePaths(
  plans: readonly { folder: FinanceArchiveFolder; day: string; originalName: string; documentId: string }[],
): string[] {
  const used = new Set<string>();
  return plans.map((p) => {
    const name = sanitizeFileName(p.originalName);
    const short = p.documentId.replace(/^[a-z]+_/, '').slice(0, 8) || p.documentId.slice(-8);
    const at = (suffix?: string) => `originals/${p.folder}/${packageFileSegment(p.day, name, suffix)}`;
    let candidate = at();
    if (used.has(candidate.toLowerCase())) candidate = at(short);
    for (let n = 2; used.has(candidate.toLowerCase()); n++) candidate = at(`${short}-${n}`);
    used.add(candidate.toLowerCase());
    return candidate;
  });
}

const EXTENSIONS: Record<string, string> = {
  'application/pdf': '.pdf',
  'application/xml': '.xml',
  'text/xml': '.xml',
  'text/csv': '.csv',
  'text/plain': '.txt',
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/avif': '.avif',
  'image/heic': '.heic',
};

/** A name that says nothing but what the file is. */
function neutralName(mediaType: string, originalName: string): string {
  const base = mediaType.split(';')[0]?.trim().toLowerCase() ?? '';
  const ext = EXTENSIONS[base] ?? /\.[a-z0-9]{1,5}$/i.exec(originalName)?.[0]?.toLowerCase() ?? '';
  return `document${ext}`;
}

/** The businesses a source names: an upload's business, a mail folder's businesses; null when it names none. */
function sourceBusinesses(ref: Record<string, unknown> | null): string[] | null {
  if (!ref) return null;
  if (Array.isArray(ref.adminIds)) return ref.adminIds.filter((x): x is string => typeof x === 'string');
  if (typeof ref.administrationId === 'string') return [ref.administrationId];
  return null;
}

/** Whether a source belongs to `adminId`: it names that business, or no business at all. */
function sourceOf(adminId: string, ref: Record<string, unknown> | null): boolean {
  const named = sourceBusinesses(ref);
  return named === null || named.length === 0 || named.includes(adminId);
}

interface EntryLink {
  entryId: string;
  entryNumber: number;
  entryDate: FinanceDate;
  link: 'line' | 'dossier' | 'bank_statement' | 'import';
}

interface DossierRow extends Record<string, unknown> {
  document_id: string;
  role: FinancePackageEvidence['dossiers'][number]['role'];
  dossier_id: string;
  kind: string;
  status: string;
  related_dossier_id: string | null;
  folder: FinanceArchiveFolder;
  issue_day: string | null;
  party: string | null;
  invoice_number: string | null;
  received_at: Date | string;
}

interface EntryRow extends Record<string, unknown> {
  entry_id: string;
  number: number;
  entry_date: string;
  dossier_id: string | null;
  import_id: string | null;
}

interface LineRow extends Record<string, unknown> {
  entry_id: string;
  number: number;
  entry_date: string;
  document_id: string | null;
  statement_id: string | null;
  statement_doc_id: string | null;
  statement_ref: string | null;
  statement_from: string | null;
  statement_to: string | null;
}

interface StatementRow extends Record<string, unknown> {
  id: string;
  document_id: string;
  statement_ref: string;
  from_date: string;
  to_date: string;
}

interface ImportRow extends Record<string, unknown> {
  id: string;
  kind: string;
  document_id: string;
  target: 'books' | 'reference';
  status: string;
  preview: Record<string, unknown> | null;
  created_at: Date | string;
}

interface DocumentRow extends Record<string, unknown> {
  id: string;
  path: string;
  original_name: string;
  media_type: string;
  sha256: string;
  size: number;
  first_source: SourceKind;
  received_at: Date | string;
}

interface SourceRow extends Record<string, unknown> {
  document_id: string;
  source: SourceKind;
  source_ref: Record<string, unknown> | null;
  seen_at: Date | string;
}

/** Adds `value` to the list under `key`, in place. */
function pushTo<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

const asDate = (v: Date | string): Date => (v instanceof Date ? v : new Date(v));
const dateText = (v: unknown): string =>
  v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10);
const DAY_MS = 86_400_000;

/**
 * Loads the originals of `admin` for `[from, to]` with their folder, name, provenance and evidence links. Runs inside
 * the caller's snapshot transaction.
 */
export async function loadPackageOriginals(
  db: Reader,
  burrowId: string,
  admin: AdministrationRow,
  from: FinanceDate,
  to: FinanceDate,
  subPeriods: readonly string[],
  timeZone: string,
): Promise<PackagedOriginalPlan[]> {
  const subPeriodSet = new Set(subPeriods);
  const a = admin.id;
  // A day the box's clock gives is at most a day from UTC's: arrival times a day either side are read, then sorted
  // out by the box's day here.
  const arrivedFrom = new Date(Date.parse(`${from}T00:00:00Z`) - DAY_MS).toISOString();
  const arrivedTo = new Date(Date.parse(`${to}T00:00:00Z`) + 2 * DAY_MS).toISOString();

  // Matches `sourceOf(a, s.source_ref)`: this business's own source, or one naming no business.
  const sourceBelongsTo = (alias: string): SQL => {
    const ref = sql.raw(`${alias}.source_ref`);
    return sql`(${ref} is null
      or (jsonb_typeof(${ref}->'adminIds') = 'array'
        and (jsonb_array_length(${ref}->'adminIds') = 0 or ${ref}->'adminIds' ? ${a}))
      or (coalesce(jsonb_typeof(${ref}->'adminIds'), '') <> 'array'
        and (coalesce(jsonb_typeof(${ref}->'administrationId'), '') <> 'string'
          or ${ref}->>'administrationId' = ${a})))`;
  };
  // Arrival time for this business alone: its earliest own source, else its dossier link when another business
  // received the file first, else the archive row's receipt time only when no source rows exist at all.
  const ownArrival = (docAlias: string, linkAlias: string): SQL => {
    const dId = sql.raw(`${docAlias}.id`);
    const dRec = sql.raw(`${docAlias}.received_at`);
    const ddAt = sql.raw(`${linkAlias}.created_at`);
    return sql`coalesce(
      (select min(s.seen_at) from finance_document_sources s
        where s.burrow_id = ${burrowId} and s.document_id = ${dId} and ${sourceBelongsTo('s')}),
      case
        when exists (select 1 from finance_document_sources s where s.burrow_id = ${burrowId} and s.document_id = ${dId})
          then ${ddAt}
        else ${dRec}
      end
    )`;
  };

  const entriesIn: SQL = sql`select e.id, e.posting_id from finance_entries e
    where e.admin_id = ${a} and e.entry_date >= ${from} and e.entry_date <= ${to}`;
  const linesIn: SQL = sql`select l.document_id, l.bank_line_id from finance_lines l
    join finance_entries e on e.id = l.entry_id
    where l.admin_id = ${a} and e.entry_date >= ${from} and e.entry_date <= ${to}`;
  // Documents of the period's dossiers, of the dossiers its entries posted, and on its entries' lines.
  const dossierDocs: SQL = sql`(
    select dd.document_id from finance_dossier_documents dd
      join finance_dossiers x on x.id = dd.dossier_id
      join finance_documents d on d.id = dd.document_id
      where dd.burrow_id = ${burrowId} and x.admin_id = ${a} and ${dossierShelf.kept('x')}
        and ((${dossierShelf.issueDay('x')} >= ${from} and ${dossierShelf.issueDay('x')} <= ${to})
          or (${dossierShelf.issueDay('x')} is null and ${ownArrival('d', 'dd')} >= ${arrivedFrom}::timestamptz and ${ownArrival('d', 'dd')} < ${arrivedTo}::timestamptz))
    union
    select dd.document_id from (${entriesIn}) e
      join finance_postings p on p.id = e.posting_id
      join finance_proposals pr on pr.id = p.proposal_id
      join finance_dossier_documents dd on dd.dossier_id = pr.dossier_id
    union
    select l.document_id from (${linesIn}) l where l.document_id is not null)`;
  // Everything the package may hold: those, the statements' files and the business's imports' files.
  const candidateDocs: SQL = sql`(
    select document_id from ${dossierDocs} dossier_docs
    union
    select s.document_id from finance_bank_statements s
      where s.admin_id = ${a} and s.from_date <= ${to} and s.to_date >= ${from}
    union
    select s.document_id from (${linesIn}) l
      join finance_bank_lines bl on bl.id = l.bank_line_id
      join finance_bank_statements s on s.id = bl.statement_id
    union
    select i.document_id from finance_imports i where i.admin_id = ${a})`;

  // 1. The dossiers (this business's, kept) of every document that may be in the period: all of a document's dossiers
  // count for its folder and its links, as in Files.
  const dossierRows = await db.execute<DossierRow>(sql`
    select dd.document_id, dd.role, x.id as dossier_id, x.kind, x.status, x.related_dossier_id,
      ${dossierShelf.folder('x')} as folder, ${dossierShelf.issueDay('x')} as issue_day,
      left(${dossierShelf.party('x', 'c')}, 200) as party, left(x.fields->>'invoiceNumber', 80) as invoice_number,
      ${ownArrival('d', 'dd')} as received_at
    from finance_dossier_documents dd
    join finance_dossiers x on x.id = dd.dossier_id
    join finance_documents d on d.id = dd.document_id
    left join finance_counterparties c on c.id = x.counterparty_id
    where dd.burrow_id = ${burrowId} and x.admin_id = ${a} and ${dossierShelf.kept('x')}
      and dd.document_id in ${dossierDocs}`);

  const dossiersByDoc = new Map<string, FinancePackageEvidence['dossiers']>();
  const docsByDossier = new Map<string, string[]>();
  const dossierDocMeta = new Map<string, { folder: FinanceArchiveFolder; day: FinanceDate }>();
  const includedDocIds = new Set<string>();

  for (const row of dossierRows) {
    const issueDate = row.issue_day;
    const day = issueDate ?? dayIn(asDate(row.received_at), timeZone);
    const list = dossiersByDoc.get(row.document_id) ?? [];
    list.push({
      dossierId: row.dossier_id,
      kind: row.kind as DossierKind,
      status: row.status as DossierStatus,
      role: row.role,
      counterpartyName: row.party,
      invoiceNumber: row.invoice_number,
      issueDate,
      relatedDossierId: row.related_dossier_id,
    });
    dossiersByDoc.set(row.document_id, list);
    pushTo(docsByDossier, row.dossier_id, row.document_id);
    const prev = dossierDocMeta.get(row.document_id);
    if (
      !prev ||
      folderRank(row.folder) < folderRank(prev.folder) ||
      (row.folder === prev.folder && day < prev.day)
    ) {
      dossierDocMeta.set(row.document_id, { folder: row.folder, day });
    }
    if (day >= from && day <= to) includedDocIds.add(row.document_id);
  }

  // One document can be cited by every entry of a year (an import's file, a statement): links are told apart by key,
  // not by searching the document's list each time.
  const entriesByDoc = new Map<string, EntryLink[]>();
  const entryLinkKeys = new Set<string>();
  const addEntryLink = (docId: string, link: EntryLink) => {
    includedDocIds.add(docId);
    const key = `${docId}\u0000${link.entryId}\u0000${link.link}`;
    if (entryLinkKeys.has(key)) return;
    entryLinkKeys.add(key);
    pushTo(entriesByDoc, docId, link);
  };

  // 2. The period's entries that posted a dossier or came from an import: only those, with what links them.
  const entryRows = await db.execute<EntryRow>(sql`
    select e.id as entry_id, e.number, e.entry_date, pr.dossier_id, e.import_id
    from finance_entries e
    left join finance_postings p on p.id = e.posting_id
    left join finance_proposals pr on pr.id = p.proposal_id
    where e.admin_id = ${a} and e.entry_date >= ${from} and e.entry_date <= ${to}
      and (pr.dossier_id is not null or e.import_id is not null)
    order by e.number`);
  const entriesByImport = new Map<string, EntryLink[]>();
  for (const e of entryRows) {
    const link = { entryId: e.entry_id, entryNumber: Number(e.number), entryDate: dateText(e.entry_date) };
    for (const docId of e.dossier_id ? (docsByDossier.get(e.dossier_id) ?? []) : [])
      addEntryLink(docId, { ...link, link: 'dossier' });
    if (e.import_id) pushTo(entriesByImport, e.import_id, { ...link, link: 'import' });
  }

  // The period's lines that cite a document or a bank line, with the bank line's statement.
  const statementsByDoc = new Map<string, FinancePackageEvidence['bankStatements']>();
  const addStatement = (docId: string, s: FinancePackageEvidence['bankStatements'][number]) => {
    includedDocIds.add(docId);
    const list = statementsByDoc.get(docId) ?? [];
    if (!list.some((x) => x.statementId === s.statementId)) {
      list.push(s);
      statementsByDoc.set(docId, list);
    }
  };
  const lineRows = await db.execute<LineRow>(sql`
    select l.entry_id, e.number, e.entry_date, l.document_id, s.id as statement_id,
      s.document_id as statement_doc_id, s.statement_ref, s.from_date as statement_from, s.to_date as statement_to
    from finance_lines l
    join finance_entries e on e.id = l.entry_id
    left join finance_bank_lines bl on bl.id = l.bank_line_id
    left join finance_bank_statements s on s.id = bl.statement_id
    where l.admin_id = ${a} and e.entry_date >= ${from} and e.entry_date <= ${to}
      and (l.document_id is not null or l.bank_line_id is not null)
    order by e.number, l.line_no`);
  for (const row of lineRows) {
    const link = {
      entryId: row.entry_id,
      entryNumber: Number(row.number),
      entryDate: dateText(row.entry_date),
    };
    if (row.document_id) addEntryLink(row.document_id, { ...link, link: 'line' });
    if (row.statement_doc_id && row.statement_id && row.statement_ref) {
      addEntryLink(row.statement_doc_id, { ...link, link: 'bank_statement' });
      addStatement(row.statement_doc_id, {
        statementId: row.statement_id,
        statementRef: row.statement_ref,
        fromDate: dateText(row.statement_from),
        toDate: dateText(row.statement_to),
      });
    }
  }

  // 3. Bank statements overlapping the period.
  const statements = await db.execute<StatementRow>(sql`
    select s.id, s.document_id, s.statement_ref, s.from_date, s.to_date from finance_bank_statements s
    where s.admin_id = ${a} and s.from_date <= ${to} and s.to_date >= ${from}
    order by s.from_date, s.statement_ref`);
  for (const s of statements) {
    addStatement(s.document_id, {
      statementId: s.id,
      statementRef: s.statement_ref,
      fromDate: dateText(s.from_date),
      toDate: dateText(s.to_date),
    });
  }

  // 4. Imports done for the period, or that posted its entries.
  const imports = await db.execute<ImportRow>(sql`
    select i.id, i.kind, i.document_id, i.target, i.status, i.preview, i.created_at from finance_imports i
    where i.admin_id = ${a} order by i.created_at`);
  const importsByDoc = new Map<string, FinancePackageEvidence['imports']>();
  const importDayByDoc = new Map<string, FinanceDate>();
  for (const imp of imports) {
    const cited = entriesByImport.get(imp.id) ?? [];
    const preview = imp.preview;
    const day = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
    const pFrom = day(preview?.from);
    const pTo = day(preview?.to);
    const pPeriod = typeof preview?.period === 'string' ? preview.period : null;
    const createdDay = dayIn(asDate(imp.created_at), timeZone);
    const overlapsSpan = pFrom && pTo ? pFrom <= to && pTo >= from : false;
    const matchesPeriod = pPeriod ? subPeriodSet.has(pPeriod) : false;
    const matchesStartDate =
      (imp.kind === 'opening_csv' || imp.kind === 'xaf') &&
      imp.target === 'books' &&
      admin.startDate >= from &&
      admin.startDate <= to;
    const matchesCreated = !pFrom && !pTo && !pPeriod && createdDay >= from && createdDay <= to;
    const inPeriod =
      cited.length > 0 ||
      (imp.status === 'done' && (overlapsSpan || matchesPeriod || matchesStartDate || matchesCreated));
    if (!inPeriod) continue;
    includedDocIds.add(imp.document_id);
    pushTo(importsByDoc, imp.document_id, { importId: imp.id, kind: imp.kind, target: imp.target });
    if (!importDayByDoc.has(imp.document_id))
      importDayByDoc.set(imp.document_id, pFrom && pFrom >= from && pFrom <= to ? pFrom : createdDay);
    for (const link of cited) addEntryLink(imp.document_id, link);
  }

  if (includedDocIds.size === 0) return [];

  // The documents and their sources: read for everything the package may hold, kept for what it does hold.
  const docRows = (
    await db.execute<DocumentRow>(sql`
      select d.id, d.path, d.original_name, d.media_type, d.sha256, d.size, d.first_source, d.received_at
      from finance_documents d
      where d.burrow_id = ${burrowId} and d.id in ${candidateDocs}`)
  ).filter((d) => includedDocIds.has(d.id));
  const sourceRows = await db.execute<SourceRow>(sql`
    select s.document_id, s.source, s.source_ref, s.seen_at from finance_document_sources s
    where s.burrow_id = ${burrowId} and s.document_id in ${candidateDocs}
    order by s.seen_at, s.id`);
  const sourcesByDoc = new Map<string, SourceRow[]>();
  for (const s of sourceRows) {
    if (includedDocIds.has(s.document_id)) pushTo(sourcesByDoc, s.document_id, s);
  }

  const drafts = docRows.map((doc) => {
    const all = sourcesByDoc.get(doc.id) ?? [];
    const own = all.filter((s) => sourceOf(a, s.source_ref));
    const nameOf = (s: SourceRow | undefined) =>
      typeof s?.source_ref?.name === 'string' && s.source_ref.name.trim() ? s.source_ref.name : null;
    // The archive keeps the name the file first came with; when that was another business's, it isn't used here.
    const firstIsOwn = all.length === 0 || (all[0] !== undefined && own.includes(all[0]));
    const originalName = firstIsOwn
      ? doc.original_name
      : (own.map(nameOf).find((n) => n !== null) ?? neutralName(doc.media_type, doc.original_name));
    const stmts = statementsByDoc.get(doc.id) ?? [];
    const imps = importsByDoc.get(doc.id) ?? [];
    const entries = (entriesByDoc.get(doc.id) ?? []).sort(
      (x, y) => x.entryNumber - y.entryNumber || x.link.localeCompare(y.link),
    );
    const dMeta = dossierDocMeta.get(doc.id);
    // A file that isn't in a dossier is a statement or an import's file, or one attached straight to a line.
    const folder: FinanceArchiveFolder =
      dMeta?.folder ??
      (stmts.length > 0 ||
      imps.length > 0 ||
      entries.some((e) => e.link === 'bank_statement' || e.link === 'import')
        ? 'imports'
        : 'other');
    const ownReceivedAt = own[0] ? asDate(own[0].seen_at) : all.length === 0 ? asDate(doc.received_at) : null;
    const firstSource: SourceKind | null = own[0]?.source ?? (all.length === 0 ? doc.first_source : null);
    const day: FinanceDate =
      dMeta?.day ??
      stmts.map((s) => s.fromDate).sort()[0] ??
      importDayByDoc.get(doc.id) ??
      entries[0]?.entryDate ??
      (ownReceivedAt ? dayIn(ownReceivedAt, timeZone) : from);
    return {
      documentId: doc.id,
      archivePath: doc.path,
      originalName: originalName.slice(0, 255),
      mediaType: doc.media_type,
      originalSha256: doc.sha256,
      originalSize: Number(doc.size),
      firstSource,
      receivedAt: ownReceivedAt ? ownReceivedAt.toISOString() : null,
      folder,
      day,
      sources: own.map((s) => ({
        source: s.source,
        name: nameOf(s)?.slice(0, 255) ?? null,
        seenAt: asDate(s.seen_at).toISOString(),
      })),
      evidence: {
        dossiers: (dossiersByDoc.get(doc.id) ?? []).sort((x, y) => x.dossierId.localeCompare(y.dossierId)),
        entries,
        imports: imps,
        bankStatements: stmts,
      },
    };
  });

  drafts.sort(
    (x, y) =>
      folderRank(x.folder) - folderRank(y.folder) ||
      x.day.localeCompare(y.day) ||
      x.originalName.localeCompare(y.originalName) ||
      x.documentId.localeCompare(y.documentId),
  );
  const paths = packagePaths(drafts);
  return drafts.map((p, i) => ({ ...p, packagePath: paths[i] as string }));
}

const EVIDENCE_CELL_MAX_ITEMS = 200;
const EVIDENCE_CELL_MAX_CHARS = 16_000;

/** Joins unique non-empty values into one CSV cell, capped well under Excel's 32,767-character limit. */
function cappedList(values: readonly (string | null | undefined)[]): string {
  const all = [...new Set(values.filter((v): v is string => Boolean(v)))];
  if (all.length === 0) return '';
  const kept: string[] = [];
  let chars = 0;
  for (const item of all) {
    const add = kept.length === 0 ? item.length : 2 + item.length;
    if (
      kept.length >= EVIDENCE_CELL_MAX_ITEMS ||
      (kept.length > 0 && chars + add > EVIDENCE_CELL_MAX_CHARS)
    ) {
      const rest = all.length - kept.length;
      return `${kept.join('; ')}; (+${rest} more; see manifest.json)`;
    }
    kept.push(item);
    chars += add;
  }
  return kept.join('; ');
}

/** Formats `originals/evidence.csv` linking every packaged original to its dossiers, entries, imports and hashes. */
export function formatEvidenceCsv(outcomes: readonly PackagedOriginalOutcome[]): string {
  const header = [
    'package path',
    'folder',
    'document id',
    'original name',
    'media type',
    'date',
    'dossier ids',
    'dossier kinds',
    'dossier statuses',
    'document roles',
    'counterparties',
    'invoice numbers',
    'entry numbers',
    'entry ids',
    'import ids',
    'statement refs',
    'first source',
    'exif stripped',
    'original sha256',
    'packaged sha256',
  ];
  const rows = outcomes.map(({ plan, packagedSha256, exifStripped }) => [
    plan.packagePath,
    plan.folder,
    plan.documentId,
    plan.originalName,
    plan.mediaType,
    plan.day,
    cappedList(plan.evidence.dossiers.map((d) => d.dossierId)),
    cappedList(plan.evidence.dossiers.map((d) => d.kind)),
    cappedList(plan.evidence.dossiers.map((d) => d.status)),
    cappedList(plan.evidence.dossiers.map((d) => d.role)),
    cappedList(plan.evidence.dossiers.map((d) => d.counterpartyName)),
    cappedList(plan.evidence.dossiers.map((d) => d.invoiceNumber)),
    cappedList(plan.evidence.entries.map((e) => String(e.entryNumber))),
    cappedList(plan.evidence.entries.map((e) => e.entryId)),
    cappedList(plan.evidence.imports.map((i) => `${i.importId} (${i.kind})`)),
    cappedList(plan.evidence.bankStatements.map((s) => s.statementRef)),
    plan.firstSource ?? '',
    exifStripped ? 'yes' : 'no',
    plan.originalSha256,
    packagedSha256,
  ]);
  return toCsv([header, ...rows]);
}
