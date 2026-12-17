/**
 * The accountant's documents as rows and as the apps see them: one file with its original's type and size and how many
 * facts it has, its facts, the businesses as their numbers name them, and whether a business lets AI read. Reads only.
 */
import type {
  AccountantFact,
  AccountantFileProblem,
  AccountantPeriod,
  FinanceAccountantFile,
  FinanceAiReadingSetting,
} from '@whombat/core';
import { type AccountantBusiness, accountantIsPersonal } from '@whombat/core/finance';
import { and, asc, eq, inArray, type SQL, sql } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import {
  financeAccountantFacts,
  financeAccountantFiles,
  financeAdministrations,
  financeDocuments,
} from '../../db/schema/index';
import { evaluateAiConsent } from '../ai-reading/consent';
import { routingAdministrations } from '../routing/facts';

export type Reader = Db | Tx;
export type AccountantFileRow = typeof financeAccountantFiles.$inferSelect;
export type AccountantFactRow = typeof financeAccountantFacts.$inferSelect;

/** A file's row with what the apps show of its original and its facts. */
export interface AccountantFileView {
  row: AccountantFileRow;
  mediaType: string;
  size: number;
  factCount: number;
}

const clip = (text: string | null, max: number): string | null =>
  text === null ? null : text.length <= max ? text : text.slice(0, max);

export function periodOfRow(
  row: Pick<AccountantFileRow, 'periodFrom' | 'periodTo'>,
): AccountantPeriod | null {
  return row.periodFrom && row.periodTo ? { from: row.periodFrom, to: row.periodTo } : null;
}

/**
 * Whether a file is a person's own by what it is: a citizen service number in it, an income tax return or another
 * paper of a person's income tax, or words of one in a file of another kind (an Outlook mail about it), which its
 * reader marks `private_person`. It goes only in an eenmanszaak. The owner's own mark (`at: 'owner'`) doesn't count
 * here: a file they made private is theirs to put back in any business.
 */
export function isOwnPersonFile(
  row: Pick<AccountantFileRow, 'kind' | 'topic' | 'identifiers' | 'problems'>,
): boolean {
  return (
    row.identifiers.privatePerson ||
    accountantIsPersonal(row) ||
    row.problems.some((p) => p.code === 'private_person' && p.at !== 'owner')
  );
}

/** Whether a file is a person's own: never read for a business, never with AI, no facts kept. */
export function isPrivateFile(
  row: Pick<AccountantFileRow, 'kind' | 'topic' | 'identifiers' | 'privateAt' | 'problems'>,
): boolean {
  return row.privateAt !== null || isOwnPersonFile(row);
}

/** The files `where` picks, oldest first, each with its original's type and size and its fact count. */
export async function loadAccountantFiles(db: Reader, where: SQL | undefined): Promise<AccountantFileView[]> {
  const rows = await db
    .select({
      row: financeAccountantFiles,
      mediaType: financeDocuments.mediaType,
      size: financeDocuments.size,
      factCount:
        sql<number>`(select count(*) from ${financeAccountantFacts} where ${financeAccountantFacts.fileId} = ${financeAccountantFiles.id})`.mapWith(
          Number,
        ),
    })
    .from(financeAccountantFiles)
    .innerJoin(financeDocuments, eq(financeDocuments.id, financeAccountantFiles.documentId))
    .where(where)
    .orderBy(asc(financeAccountantFiles.addedAt), asc(financeAccountantFiles.id));
  return rows;
}

/** One file of the burrow, live or not. */
export async function accountantFileOf(
  db: Reader,
  burrowId: string,
  fileId: string,
): Promise<AccountantFileView | undefined> {
  const [found] = await loadAccountantFiles(
    db,
    and(eq(financeAccountantFiles.burrowId, burrowId), eq(financeAccountantFiles.id, fileId)),
  );
  return found;
}

export function toAccountantFile(view: AccountantFileView): FinanceAccountantFile {
  const { row } = view;
  const problems: AccountantFileProblem[] = row.problems.slice(0, 20).map((p) => ({
    code: p.code,
    at: clip(p.at, 80),
  }));
  return {
    id: row.id as FinanceAccountantFile['id'],
    administrationId: row.adminId as FinanceAccountantFile['administrationId'],
    documentId: row.documentId as FinanceAccountantFile['documentId'],
    name: clip(row.name, 255) ?? '',
    path: clip(row.path, 500),
    mediaType: view.mediaType.slice(0, 100),
    size: view.size,
    kind: row.kind,
    role: row.role,
    topic: row.topic,
    readSource: row.readSource,
    readState: row.readState,
    period: periodOfRow(row),
    periodKey: row.periodKey,
    fiscalYear: row.fiscalYear,
    groupId: row.groupId as FinanceAccountantFile['groupId'],
    supersededBy: row.supersededBy as FinanceAccountantFile['supersededBy'],
    reference: clip(row.reference, 120),
    madeAt: clip(row.stampedAt, 40),
    identifiers: row.identifiers,
    problems,
    factCount: view.factCount,
    explanation: clip(row.explanation, 600),
    addedAt: row.addedAt.toISOString(),
    version: row.version,
  };
}

export function toAccountantFact(row: AccountantFactRow): AccountantFact {
  const value: AccountantFact['value'] =
    row.valueType === 'amount'
      ? { type: 'amount', amount: row.amount ?? 0, currency: row.currency ?? 'EUR' }
      : row.valueType === 'date'
        ? { type: 'date', date: row.day ?? '' }
        : { type: 'text', text: clip(row.text ?? '', 200) ?? '' };
  return { key: row.key, value, evidence: row.evidence };
}

/** The facts of some files, in the order they were read, by file. */
export async function factsOf(
  db: Reader,
  fileIds: readonly string[],
): Promise<Map<string, AccountantFactRow[]>> {
  const out = new Map<string, AccountantFactRow[]>();
  if (fileIds.length === 0) return out;
  const rows = await db
    .select()
    .from(financeAccountantFacts)
    .where(inArray(financeAccountantFacts.fileId, [...fileIds]))
    .orderBy(asc(financeAccountantFacts.id));
  for (const r of rows) {
    let list = out.get(r.fileId);
    if (!list) {
      list = [];
      out.set(r.fileId, list);
    }
    list.push(r);
  }
  return out;
}

/** The box's businesses as their numbers and names name them, with the VAT ids they had before. */
export async function accountantBusinesses(db: Reader, burrowId: string): Promise<AccountantBusiness[]> {
  const admins = await routingAdministrations(db, burrowId);
  const short = new Map(
    (
      await db
        .select({
          id: financeAdministrations.id,
          name: financeAdministrations.name,
          formKind: financeAdministrations.formKind,
        })
        .from(financeAdministrations)
        .where(eq(financeAdministrations.burrowId, burrowId))
    ).map((a) => [a.id, a]),
  );
  return admins.map((a) => ({
    id: a.id,
    vatIds: [a.vatId, a.vatTaxNumber, ...(a.earlierVatIds ?? []).map((e) => e.vatId)].map((v) => v ?? null),
    kvk: a.registrationId,
    soleTrader: short.get(a.id)?.formKind === 'eenmanszaak',
    names: [
      a.legalName,
      short.get(a.id)?.name ?? '',
      ...a.tradeNames,
      ...a.formerNames.map((f) => f.name),
    ].filter((n) => n.length > 0),
  }));
}

/** Whether a business lets AI read its documents, as its own setting says (a provider and a model chosen). */
export function aiReadingOn(setting: FinanceAiReadingSetting | null): boolean {
  return (
    evaluateAiConsent(['one'], new Map([['one', { id: 'one', aiReading: setting }]])).kind === 'consented'
  );
}

/** Which of the burrow's businesses let AI read (see `aiReadingOn`), by id. */
export async function aiReadingByAdmin(db: Reader, burrowId: string): Promise<Map<string, boolean>> {
  const rows = await db
    .select({ id: financeAdministrations.id, aiReading: financeAdministrations.aiReading })
    .from(financeAdministrations)
    .where(eq(financeAdministrations.burrowId, burrowId));
  return new Map(rows.map((r) => [r.id, aiReadingOn(r.aiReading)]));
}
