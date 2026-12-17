/**
 * The accountant's documents in the apps (Whombat docs/decisions/finance.md, “The accountant's documents”): whether a box
 * has them, what an added file is sent as and what came back, what a press on a finding sends, how the documents are
 * shown per year and filing, and a ZIP's review: the owner's choices, what they count and what Save, Add and Drop send.
 * Pure, so web and phone read it the same way. The hooks are `@whombat/client/finance/accountant-react`.
 *
 * Nothing here decides what a document is or which business it belongs to: the box does, and the owner. A file's words
 * are never read here either; only codes, numbers and the box's own fields.
 */
import {
  type AccountantBatchEntry,
  type AccountantBatchFolder,
  type AccountantDocKind,
  type AccountantFact,
  type AccountantFileRole,
  type AccountantTopic,
  FINANCE_ACCOUNTANT_ZIP_MAX_BYTES,
  FINANCE_DOCUMENT_MAX_BYTES,
  type FinanceAccountantBatch,
  type FinanceAccountantFile,
  type FinanceAccountantFinding,
  type FinanceAccountantGroup,
  type FinanceAdministration,
} from '@whombat/core';
import {
  type FinanceAccountantBatchDecideBody,
  FinanceAccountantBatchStored,
  type FinanceAccountantFindingActBody,
  type FinanceAccountantList,
  FinanceDocumentStored,
  type FinanceUploadView,
} from '@whombat/core/contracts';
import {
  ACCOUNTANT_VAT_BOXES_INFERRED,
  accountantIsPersonal,
  accountantIsPrint,
  accountantRoleOf,
} from '@whombat/core/finance';
import { FINANCE_ACCOUNTANT_MINOR, type ProtocolVersion, protocolAtLeast } from '@whombat/protocol/session';

/** Whether the box keeps the accountant's documents (session minor `FINANCE_ACCOUNTANT_MINOR`). */
export function financeAccountantOn(protocol: ProtocolVersion | null | undefined): boolean {
  return protocolAtLeast(protocol, FINANCE_ACCOUNTANT_MINOR);
}

// ---------------------------------------------------------------------------------------------------------------
// Adding files
// ---------------------------------------------------------------------------------------------------------------

/** What a file input offers: the filing formats, pages, mail and a portal's ZIP (the box decides what each is). */
export const ACCOUNTANT_UPLOAD_ACCEPT =
  '.pdf,.xml,.xbrl,.xbri,.html,.htm,.xhtml,.zip,.msg,.txt,application/pdf,application/xml,text/xml,text/html,application/zip,application/x-zip-compressed';

const ZIP_TYPES: ReadonlySet<string> = new Set([
  'application/zip',
  'application/x-zip',
  'application/x-zip-compressed',
]);

/**
 * Whether a file is a portal's ZIP: by its name, or by its declared type only when its name has no extension (the box
 * checks the bytes). A report package (`.xbri`) is a ZIP too, but one document: a browser may still call it a ZIP.
 */
export function isAccountantZip(file: { name: string; type?: string | undefined }): boolean {
  const name = file.name.trim();
  const extension = /\.([^./\\]+)$/.exec(name)?.[1];
  if (extension !== undefined) return extension.toLowerCase() === 'zip';
  return ZIP_TYPES.has((file.type ?? '').toLowerCase());
}

/** A ZIP is held apart for the owner's review (`accountant_zip`); anything else is one of the documents (`accountant`). */
export function accountantUploadPurpose(file: {
  name: string;
  type?: string | undefined;
}): 'accountant' | 'accountant_zip' {
  return isAccountantZip(file) ? 'accountant_zip' : 'accountant';
}

/** The largest file of its kind the box takes: a ZIP up to its own limit, any other file a document's. */
export function accountantUploadMax(file: { name: string; type?: string | undefined }): number {
  return isAccountantZip(file) ? FINANCE_ACCOUNTANT_ZIP_MAX_BYTES : FINANCE_DOCUMENT_MAX_BYTES;
}

/** What an added file became: one of the documents, or a ZIP waiting for review (null while the box hasn't said). */
export type AccountantUploaded =
  | { kind: 'file'; uploadId: string; documentId: string | null; duplicate: boolean }
  | { kind: 'zip'; uploadId: string; batchId: string | null };

/**
 * What an upload ended as, from the stream's last answer (`stream_done.output`) or else the reservation: a ZIP's review,
 * or the document in the archive. An answer that can't be read falls back to what the reservation said.
 */
export function accountantUploaded(
  purpose: 'accountant' | 'accountant_zip',
  upload: Pick<FinanceUploadView, 'id' | 'status' | 'documentId' | 'batchId'>,
  output: unknown,
): AccountantUploaded {
  if (purpose === 'accountant_zip') {
    const stored = FinanceAccountantBatchStored.safeParse(output);
    return {
      kind: 'zip',
      uploadId: upload.id,
      batchId: stored.success ? stored.data.batchId : (upload.batchId ?? null),
    };
  }
  const stored = FinanceDocumentStored.safeParse(output);
  return stored.success
    ? {
        kind: 'file',
        uploadId: upload.id,
        documentId: stored.data.document.id,
        duplicate: stored.data.duplicate,
      }
    : {
        kind: 'file',
        uploadId: upload.id,
        documentId: upload.documentId,
        duplicate: upload.status === 'stored',
      };
}

// ---------------------------------------------------------------------------------------------------------------
// Findings
// ---------------------------------------------------------------------------------------------------------------

/** What the owner saw, which a press sends back so a finding that changed since is refused as stale. */
export function findingExpected(
  finding: Pick<FinanceAccountantFinding, 'ours' | 'theirs' | 'digest'>,
): FinanceAccountantFindingActBody['expected'] {
  return { ours: finding.ours, theirs: finding.theirs, digest: finding.digest };
}

/** What one press on a finding sends. */
export function findingActBody(
  finding: Pick<FinanceAccountantFinding, 'administrationId' | 'key' | 'ours' | 'theirs' | 'digest'>,
  action: FinanceAccountantFindingActBody['action'],
): FinanceAccountantFindingActBody {
  return {
    administrationId: finding.administrationId,
    key: finding.key,
    action,
    expected: findingExpected(finding),
  };
}

/** The presses a finding offers now: its suggestion while open, putting it away while open, bringing it back after. */
export function findingPresses(
  finding: Pick<FinanceAccountantFinding, 'state' | 'suggestion'>,
): FinanceAccountantFindingActBody['action'][] {
  if (finding.state === 'dismissed') return ['reopen'];
  if (finding.state === 'done') return [];
  return finding.suggestion ? ['apply', 'dismiss'] : ['dismiss'];
}

/** The findings in the order the owner reads them: open first, then done, then put away; within each the newest period. */
export function sortFindings<
  F extends Pick<FinanceAccountantFinding, 'state' | 'period' | 'fiscalYear' | 'key'>,
>(findings: readonly F[]): F[] {
  const rank = { open: 0, done: 1, dismissed: 2 } as const;
  const day = (f: F) => f.period?.to ?? (f.fiscalYear ? `${f.fiscalYear}-12-31` : '');
  return [...findings].sort(
    (a, b) => rank[a.state] - rank[b.state] || day(b).localeCompare(day(a)) || a.key.localeCompare(b.key),
  );
}

/** A VAT box fact (`vat.1a.vat`, `vat.5g.vat`): its box is Whombat's reading of the return's labels. */
export function isVatBoxKey(key: string): boolean {
  return /^vat\.[1-5][a-g]\.(base|vat)$/.test(key);
}

/** Whether a fact's box was worked out by Whombat rather than published, and so is shown as one to check. */
export function factInferred(key: string): boolean {
  return ACCOUNTANT_VAT_BOXES_INFERRED && isVatBoxKey(key);
}

/**
 * Whether a fact on a file's page says “To check”: a VAT box Whombat worked out from the return's labels. It goes by
 * where the fact itself came from, not by what the file is: a filing the owner described keeps its filing's figures,
 * whose boxes are still Whombat's reading, and only a figure the owner gave is theirs.
 */
export function factToCheck(fact: Pick<AccountantFact, 'key' | 'evidence'>): boolean {
  return factInferred(fact.key) && fact.evidence.source !== 'owner';
}

/** Whether a finding compares VAT boxes Whombat worked out itself (shown beside its figures). */
export function findingInferred(finding: Pick<FinanceAccountantFinding, 'rows'>): boolean {
  return finding.rows.some((r) => factInferred(r.key));
}

// ---------------------------------------------------------------------------------------------------------------
// The documents per year and filing
// ---------------------------------------------------------------------------------------------------------------

/** Topics in the order a business's year reads: VAT first, the year's filings after it. */
export const ACCOUNTANT_TOPIC_ORDER: readonly AccountantTopic[] = [
  'vat',
  'icp',
  'annual_accounts',
  'minutes',
  'corporate_tax',
  'dividend_tax',
  'income_tax',
  'other',
];

/** A filing's papers in the order they came: the filing, its copies, the approval, the receipts, the rest. */
export const ACCOUNTANT_ROLE_ORDER: readonly AccountantFileRole[] = [
  'main',
  'copy',
  'approval',
  'evidence',
  'report',
  'audit_log',
  'attachment',
];

/** The year a group or file belongs to: its fiscal year, else its period's last day's year; null when it names neither. */
export function accountantYear(x: {
  fiscalYear: number | null;
  period: { from: string; to: string } | null;
}): number | null {
  if (x.fiscalYear) return x.fiscalYear;
  return x.period ? Number(x.period.to.slice(0, 4)) : null;
}

/** A group's current filing: the one it names, else its first `main`, else its first file. */
export function groupMain(
  group: Pick<FinanceAccountantGroup, 'mainFileId' | 'files'>,
): FinanceAccountantFile | null {
  return (
    group.files.find((x) => x.id === group.mainFileId) ??
    group.files.find((x) => x.role === 'main' && !x.supersededBy) ??
    group.files[0] ??
    null
  );
}

/** A group's other papers, in the order they came: by part, an older version after the current one, then by day. */
export function groupOthers(
  group: Pick<FinanceAccountantGroup, 'mainFileId' | 'files'>,
): FinanceAccountantFile[] {
  const main = groupMain(group);
  const role = (x: FinanceAccountantFile) => ACCOUNTANT_ROLE_ORDER.indexOf(x.role);
  return group.files
    .filter((x) => x !== main)
    .sort(
      (a, b) =>
        role(a) - role(b) ||
        Number(!!a.supersededBy) - Number(!!b.supersededBy) ||
        (b.madeAt ?? b.addedAt).localeCompare(a.madeAt ?? a.addedAt),
    );
}

/** One year of the documents, newest first: its groups by topic and period, and the files not sorted yet. */
export interface AccountantYear {
  /** Null for what names no year. */
  year: number | null;
  groups: FinanceAccountantGroup[];
  loose: FinanceAccountantFile[];
}

/** The documents per year, newest first, each year's groups in topic order and newest period first. */
export function accountantYears(list: Pick<FinanceAccountantList, 'groups' | 'loose'>): AccountantYear[] {
  const years = new Map<number | null, AccountantYear>();
  const at = (year: number | null) => {
    let y = years.get(year);
    if (!y) {
      y = { year, groups: [], loose: [] };
      years.set(year, y);
    }
    return y;
  };
  for (const g of list.groups) at(accountantYear(g)).groups.push(g);
  for (const x of list.loose) at(accountantYear(x)).loose.push(x);
  const topic = (g: FinanceAccountantGroup) => ACCOUNTANT_TOPIC_ORDER.indexOf(g.topic);
  for (const y of years.values()) {
    y.groups.sort(
      (a, b) =>
        topic(a) - topic(b) ||
        (b.period?.to ?? '').localeCompare(a.period?.to ?? '') ||
        a.id.localeCompare(b.id),
    );
    y.loose.sort((a, b) => b.addedAt.localeCompare(a.addedAt) || a.name.localeCompare(b.name));
  }
  return [...years.values()].sort((a, b) => (b.year ?? -1) - (a.year ?? -1));
}

/** Every file the list shows, grouped or not. */
export function accountantFiles(
  list: Pick<FinanceAccountantList, 'groups' | 'loose'>,
): FinanceAccountantFile[] {
  return [...list.groups.flatMap((g) => g.files), ...list.loose];
}

/** Whether the list has a file Finance is still reading (it is read again in a moment then). */
export function accountantReading(
  list: Pick<FinanceAccountantList, 'groups' | 'loose'> | undefined,
): boolean {
  return !!list && accountantFiles(list).some((x) => x.readState === 'reading');
}

/**
 * Whether the owner can ask AI to read a file now: the business allows it, the file waits for it or couldn't be read by
 * the rules, and it isn't a person's own (never read with AI) or unsafe.
 */
export function canReadWithAi(
  file: Pick<FinanceAccountantFile, 'readState' | 'problems' | 'administrationId'>,
  aiReading: boolean,
): boolean {
  if (!aiReading || !file.administrationId) return false;
  if (isOwnPapers(file) || file.problems.some((p) => p.code === 'unsafe')) return false;
  return file.readState === 'waits_for_ai' || file.readState === 'unread';
}

/**
 * The part a file plays once the owner says it is `kind`, until they pick a part themselves: its own while the kind
 * stays, else the part that kind has (a letter described as a VAT return becomes the return). A print of a filing stays
 * a print of the filing the owner names.
 */
export function describedRole(
  file: Pick<FinanceAccountantFile, 'kind' | 'role'>,
  kind: AccountantDocKind,
): AccountantFileRole {
  if (kind === file.kind) return file.role;
  return file.role === 'copy' && accountantIsPrint({ kind, role: 'copy' }) ? 'copy' : accountantRoleOf(kind);
}

/**
 * Whether a file is a person's own papers: the box says so with its `private_person` problem, whether its numbers showed
 * it or the owner marked it private. Such a file is in no business and never read with AI.
 */
export function isOwnPapers(file: Pick<FinanceAccountantFile, 'problems'>): boolean {
  return file.problems.some((p) => p.code === 'private_person');
}

/**
 * The businesses a file can be put in from the list of held files: a person's own papers only in an eenmanszaak, the
 * person's own business (the box refuses another); any business for the rest. A file is a person's own by what is in
 * it (a citizen service number, a paper of a person's income tax, its reader's mark); the owner's own mark alone
 * (`at: 'owner'`) leaves every business open.
 */
export function businessesFor<A extends Pick<FinanceAdministration, 'formKind'>>(
  file: Pick<FinanceAccountantFile, 'kind' | 'topic' | 'identifiers' | 'problems'>,
  admins: readonly A[],
): A[] {
  const found =
    file.identifiers.privatePerson ||
    accountantIsPersonal(file) ||
    file.problems.some((p) => p.code === 'private_person' && p.at !== 'owner');
  return found ? admins.filter((a) => a.formKind === 'eenmanszaak') : [...admins];
}

// ---------------------------------------------------------------------------------------------------------------
// A ZIP's review
// ---------------------------------------------------------------------------------------------------------------

/** Whether a ZIP's review is still being worked on by the box (read again every moment then). */
export function batchBusy(status: FinanceAccountantBatch['status']): boolean {
  return status === 'reading' || status === 'adding';
}

/** Whether a ZIP's review is over: added, dropped, refused or expired. Only then is there nothing left to come back to. */
export function batchOver(status: FinanceAccountantBatch['status']): boolean {
  return status === 'added' || status === 'dropped' || status === 'refused' || status === 'expired';
}

/** The owner's choices in a review, over what the box has saved: a folder's business and inclusion, a file's own. */
export interface BatchChoices {
  folders: Readonly<Record<string, { administrationId: string | null; include: boolean }>>;
  entries: Readonly<Record<string, boolean>>;
}

export const NO_BATCH_CHOICES: BatchChoices = { folders: {}, entries: {} };

/** A folder as the owner chose it: their change, else what the box has. A folder without a business is left out. */
export function folderChoice(
  folder: Pick<AccountantBatchFolder, 'key' | 'administrationId' | 'include'>,
  choices: BatchChoices,
): { administrationId: string | null; include: boolean } {
  const chosen = choices.folders[folder.key] ?? {
    administrationId: folder.administrationId,
    include: folder.include,
  };
  return {
    administrationId: chosen.administrationId,
    include: chosen.include && chosen.administrationId !== null,
  };
}

/** A file as the owner chose it on its own (its folder aside). */
export function entryChoice(
  entry: Pick<AccountantBatchEntry, 'path' | 'include'>,
  choices: BatchChoices,
): boolean {
  return choices.entries[entry.path] ?? entry.include;
}

/** Problems that keep a file of a ZIP out whatever the owner chooses (the box refuses to take one in). */
const NOT_ADDABLE: ReadonlySet<string> = new Set(['unsafe', 'too_large', 'same_content']);

/**
 * Whether a file of a ZIP can be added at all: its bytes were read (a skipped file or folder has none), nothing makes it
 * unsafe or too large, it isn't a second copy within the ZIP, and the box doesn't keep it already (that adds nothing).
 * Its checkbox is off for anything else.
 */
export function entryAddable(entry: Pick<AccountantBatchEntry, 'sha256' | 'problems' | 'known'>): boolean {
  return !!entry.sha256 && !entry.known && !entry.problems.some((p) => NOT_ADDABLE.has(p.code));
}

/** Whether a file is added on Add: it can be, its folder is in with a business, and it is in itself. */
export function entryIncluded(
  entry: Pick<AccountantBatchEntry, 'path' | 'include' | 'folderKey' | 'sha256' | 'problems' | 'known'>,
  folders: ReadonlyMap<string, AccountantBatchFolder>,
  choices: BatchChoices,
): boolean {
  const folder = folders.get(entry.folderKey);
  return (
    !!folder && entryAddable(entry) && folderChoice(folder, choices).include && entryChoice(entry, choices)
  );
}

/** What the review counts as the owner chooses; every file is in one of adds, known and left out. */
export interface BatchCounts {
  files: number;
  /** What Add adds. */
  adds: number;
  /** Files the box keeps already (same bytes), whatever the choices: they are never added again. */
  known: number;
  /** The rest: left out by the owner or with their folder, or files that can't be added. */
  leftOut: number;
}

export function batchCounts(
  batch: Pick<FinanceAccountantBatch, 'folders' | 'entries'>,
  choices: BatchChoices,
): BatchCounts {
  const folders = new Map(batch.folders.map((f) => [f.key, f]));
  let adds = 0;
  let known = 0;
  for (const e of batch.entries) {
    if (e.known) known += 1;
    else if (entryIncluded(e, folders, choices)) adds += 1;
  }
  return { files: batch.entries.length, adds, known, leftOut: batch.entries.length - adds - known };
}

/** Whether the owner changed anything the box hasn't saved yet. */
export function batchChoicesChanged(
  batch: Pick<FinanceAccountantBatch, 'folders' | 'entries'>,
  choices: BatchChoices,
): boolean {
  const folderChanged = batch.folders.some((f) => {
    const c = choices.folders[f.key];
    return !!c && (c.administrationId !== f.administrationId || c.include !== f.include);
  });
  return (
    folderChanged ||
    batch.entries.some((e) => e.path in choices.entries && choices.entries[e.path] !== e.include)
  );
}

/**
 * What Save, Add or Drop sends: every folder as chosen, and the files whose own choice changed (left out, or taken in
 * again, as a person's own file must be one by one), with the version the owner saw. A file that can't be added is
 * never asked in: the box would refuse the whole press.
 */
export function batchDecideBody(
  batch: Pick<FinanceAccountantBatch, 'folders' | 'entries' | 'version'>,
  choices: BatchChoices,
  decision: FinanceAccountantBatchDecideBody['decision'],
): FinanceAccountantBatchDecideBody {
  if (decision === 'drop') return { expectedVersion: batch.version, decision };
  const exclude: string[] = [];
  const include: string[] = [];
  for (const e of batch.entries) {
    const chosen = choices.entries[e.path];
    if (chosen === undefined || chosen === e.include || (chosen && !entryAddable(e))) continue;
    (chosen ? include : exclude).push(e.path);
  }
  return {
    expectedVersion: batch.version,
    decision,
    folders: batch.folders.map((f) => ({ key: f.key, ...folderChoice(f, choices) })),
    ...(exclude.length ? { exclude } : {}),
    ...(include.length ? { include } : {}),
  };
}

/** A folder's files, in the order the review lists them: by path. */
export function folderEntries(
  batch: Pick<FinanceAccountantBatch, 'entries'>,
  folderKey: string,
): AccountantBatchEntry[] {
  return batch.entries.filter((e) => e.folderKey === folderKey).sort((a, b) => a.path.localeCompare(b.path));
}

/** A file's name without its folders. */
export function entryName(path: string): string {
  const parts = path.split('/').filter(Boolean);
  return parts[parts.length - 1] ?? path;
}
