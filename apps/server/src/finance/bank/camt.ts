/**
 * Bank statements from a CAMT.053 file (docs/architecture/finance.md, Imports): each statement belongs to the
 * administration's bank account with its IBAN, and is stored once with its lines.
 *
 * - The preview checks every statement: its IBAN is one of the administration's bank accounts (another
 *   administration's, or none, keeps the import from running), every amount is in the account's currency with that
 *   currency's decimals, its lines are booked on its own days, the opening balance plus the lines gives the closing
 *   balance, and it follows on from the statement before it, the one that ends last before it starts by the same order
 *   as below (on an earlier day, or on its first day by the bank's times: `order.ts`; a gap is only said; when that one
 *   can't be told, that is said instead). That is weighed once every statement of the file is known with the times all
 *   its copies give, against all of them wherever the file has them (`continuity`).
 * - The preview's figures for one account are those of its statements together: the opening of the one that starts
 *   first, the closing of the one that ends last (by days, then the bank's times, then their balances: `order.ts`), and
 *   the money in and out between them with each repeat once. They add up only when those reconcile and no statement but
 *   the first opens in a gap. When statements of one day can't be ordered, it says so and nothing adds up. Totals are in
 *   the statements' one currency; statements in several have none.
 * - A statement is known by what it says whole (`statementFingerprint`: its days, currency, balances and every line).
 *   One stored before under the same account and reference with the same fingerprint, and no time both give that
 *   differs, is the same statement: the lines of it still missing go in (an import stopped after its first chunk goes
 *   on), the rest are skipped. One with another fingerprint or other times is another statement under that reference,
 *   which keeps the import from running, in the preview and again under the lock when its chunk is stored. A line
 *   another statement brought already (the same movement in an overlapping statement) is skipped too: one with the
 *   bank's own reference by that reference, its day and its amount (the reference with another day or amount keeps the
 *   import from running); any other only when the two statements' days, times and balances say they overlap there,
 *   weighed against every line the other statement holds (its file says them, also those another statement brought
 *   before it), and the line keeps the import from running when they can't say (`repeats.ts`); so does a line another
 *   statement there may hold in other words (`otherWords`), and so does a statement that says other lines or balances
 *   than another of the same hours (`disagreements`). Importing the same statements again stores nothing.
 * - The preview decides each line, and keeps with its answers what it weighed (`evidenceOf`): the other statements over
 *   the statement's days. A chunk writes the preview's answers only while that is still so under the lock; a statement
 *   that came in since, or more lines of one, refuses the chunk, and the next run reads everything anew.
 * - Within one file it is the same: a statement the file holds twice is stored once and its copy counts as there
 *   already, and two different statements under one account and reference keep the import from running. The times its
 *   copies give are gathered (one may give only days): two that differ make them different statements, and the first
 *   copy carries every time they give, to compare with one stored before and to fill the ends that one lacks. The preview
 *   counts each line that would be new once per account, however many of the file's statements hold it; a line the
 *   file holds before is said as a repeat (apart from the lines imported before), and its money counts once.
 * - Every statement's own problems (a line its reader couldn't read and left out, a missing balance) are said before
 *   it is taken for a copy, for one stored before or for one an earlier run of the file stored part of: its lines can
 *   match those of the other while it says more, and it keeps the file from running as it would on its own.
 * - Each chunk stores its statements only in the bank account the preview read for their IBAN, with the ledger
 *   account and currency it had then (`ImportDepends`): a change in between asks for a new preview.
 * - After each chunk, the new lines go to booking (`bankLinesStored`), which matches them with open items.
 */

import { createHash } from 'node:crypto';
import type { ImportPreview, ImportProblem } from '@whombat/core';
import { newId } from '@whombat/core';
import { MoneyRangeError, sumMinor } from '@whombat/core/finance';
import { and, desc, eq, inArray, isNotNull, lt, lte, ne } from 'drizzle-orm';
import type { ApplyContext } from '../../commit/types';
import type { Db, Tx } from '../../db/client';
import { financeBankAccounts, financeBankLines, financeBankStatements } from '../../db/schema/index';
import type { Services } from '../../services';
import { isBankLinkFile, readBankLinkFile } from '../bank-link/envelope';
import { dayBlockedReason, lineAfterBusinessEnd, postingBounds } from '../booking/facts';
import {
  type CamtEntry,
  CamtError,
  type CamtFile,
  type CamtStatement,
  movementKey,
  ownReference,
  parseCamt053,
} from '../formats/camt053';
import { placeAt } from '../formats/place';
import { emitFinanceHook } from '../hooks';
import { documentBytes, documentOf } from '../imports/document';
import type { ImportRow } from '../imports/views';
import type { Chunk, ChunkWork, ImportCounts, ImportDepends } from '../imports/work';
import { BANK_CHUNK_LINES, BANK_CHUNK_STATEMENTS, previewOf } from '../imports/work';
import { financeError } from '../module';
import { fileMeetsLink, type MixedLine } from './mixed-sources';
import { type Bounds, firstOf, lastBefore, lastOf, rowBounds } from './order';
import {
  byDay,
  disagreements,
  evidenceOf,
  type Held,
  isReferenced,
  type Line,
  meets,
  NO_EVIDENCE,
  otherWords,
  ownLineHash,
  type Relation,
  refConflicts,
  relation,
  type Span,
  type StatementOver,
  sharedInOtherWords,
  sharedLines,
  spanOfRow,
  statementsOver,
  storedOn,
  storedWithRefs,
  type Verdict,
  verdicts,
} from './repeats';

/** A statement file, or the problem that keeps it from being read. */
export function readCamt(bytes: Uint8Array): { file: CamtFile | null; problems: ImportProblem[] } {
  try {
    return { file: parseCamt053(bytes), problems: [] };
  } catch (error) {
    if (error instanceof CamtError)
      return {
        file: null,
        problems: [
          {
            code:
              error.code === 'not_camt053' || error.code === 'no_statements' ? 'wrong_format' : 'unreadable',
            at: null,
            blocking: true,
          },
        ],
      };
    throw error;
  }
}

/** A stored statement's file read again: the bank link's own file by its own reader, any other as CAMT. */
function readStored(bytes: Uint8Array): CamtFile | null {
  return isBankLinkFile(bytes) ? readBankLinkFile(bytes) : readCamt(bytes).file;
}

const where = (s: CamtStatement) => placeAt`statement ${s.statementRef}`;

/**
 * The order a file's statements are checked and cut into chunks in: `times`, per account by their days, then the
 * bank's times; `days`, by their days only, as releases before the times were kept cut them. A run goes on in the order
 * its first chunks were cut in, or the chunk it resumes at would be another statement's (`imports/plan.ts`).
 */
export type StatementOrder = 'times' | 'days';

/** The statements in the order they are stored and checked. */
function ordered(file: CamtFile, order: StatementOrder = 'times'): CamtStatement[] {
  return [...file.statements].sort(
    (a, b) =>
      (a.iban ?? '').localeCompare(b.iban ?? '') ||
      (a.fromDate ?? '').localeCompare(b.fromDate ?? '') ||
      (order === 'times' ? (a.fromAt ?? '').localeCompare(b.fromAt ?? '') : 0) ||
      (a.toDate ?? '').localeCompare(b.toDate ?? '') ||
      (order === 'times' ? (a.toAt ?? '').localeCompare(b.toAt ?? '') : 0),
  );
}

type StatementHead = Omit<Extract<ChunkWork, { type: 'bank' }>['statements'][number], 'first'>;

/** What the preview found of a statement's lines, as its chunks take it (in `ordered` order). */
export interface Decided {
  /** What it weighed them against (`evidenceOf`). */
  evidence: string;
  /** Per line in the file's order: whether another statement brought that movement already. */
  repeats: boolean[];
}

const millis = (at: string | null): number | null => (at === null ? null : Date.parse(at));

/** A statement's days, times and balances, when it says them all (one that doesn't is refused for it). */
function spanOf(s: CamtStatement): Span | null {
  if (!s.fromDate || !s.toDate || s.openingBalance === null || s.closingBalance === null) return null;
  return {
    ref: s.statementRef,
    fromDate: s.fromDate,
    toDate: s.toDate,
    fromAt: millis(s.fromAt),
    toAt: millis(s.toAt),
    opening: s.openingBalance,
    closing: s.closingBalance,
  };
}

/** A statement's line as deciding a repeat needs it: the movement it is. */
function lineOf(s: CamtStatement, e: CamtEntry): Line {
  const bankRef = ownReference(e.bankReference);
  return {
    day: e.bookingDate ?? '',
    key: movementKey(s.iban, e.currency, e),
    occurrence: e.movementOccurrence,
    amount: e.amount,
    referenced: bankRef !== null,
    bankRef,
  };
}

/**
 * How statement `n` stands to other statements on the days of its `lines`: from their spans and every line each of
 * them holds (`members`; `unknown` names those whose every line can't be known, so only their times can tell). With
 * `inOtherWords`, lines of one day and amount that say it in other words count as lines both may hold
 * (`sharedInOtherWords`), as `otherWords` weighs them.
 */
function relating(
  n: Span | null,
  lines: readonly Line[],
  members: ReadonlyMap<string, readonly Held[]>,
  spans: ReadonlyMap<string, Span>,
  unknown: ReadonlySet<string> = new Set(),
): (statement: string, day: string, inOtherWords?: boolean) => Relation {
  const mine = byDay(lines);
  const known = new Map<string, Relation>();
  return (statement, day, inOtherWords = false) => {
    const key = JSON.stringify([statement, day, inOtherWords]);
    const q = spans.get(statement);
    // A statement missing its days or balances is refused for that already; its lines are taken as they read.
    if (!n || !q) return 'same';
    if (!meets(n, q, day)) return 'same';
    const said = known.get(key);
    if (said) return said;
    const theirs = unknown.has(statement)
      ? null
      : (members.get(statement) ?? []).filter((h) => h.day === day);
    const shared = inOtherWords ? sharedInOtherWords : sharedLines;
    const r = relation(n, q, day, theirs && shared(mine.get(day) ?? [], theirs), [...spans.values()]);
    known.set(key, r);
    return r;
  };
}

/**
 * Per line, whether another statement brought it already (`verdicts`), with a line called new made `unclear` where an
 * overlapping statement may hold it in other words (`otherWords`). `held` are the movements the other statements
 * brought, `members` every line each holds (a statement missing there is known by the movements it brought).
 */
function decide(
  lines: readonly Line[],
  own: readonly Line[],
  held: readonly Held[],
  members: ReadonlyMap<string, readonly Held[]>,
  relate: ReturnType<typeof relating>,
): Verdict[] {
  const others = new Map(members);
  for (const h of held)
    if (!members.has(h.statement)) others.set(h.statement, [...(others.get(h.statement) ?? []), h]);
  return otherWords(
    lines,
    verdicts(lines, held, relate, [...members.values()].flat()),
    own,
    others,
    (statement, day) => relate(statement, day, true),
  );
}

/** A file's statements as the movements they hold, by reference, for statements of one account. */
const linesOf = (s: CamtStatement): Held[] =>
  s.entries.map((e) => ({ ...lineOf(s, e), statement: s.statementRef }));

/** Reads a stored document's bytes: an earlier statement's file, to know every line it holds. */
export type StatementFiles = (documentId: string) => Promise<Uint8Array | null>;

/** The archive's files for a box's statements. */
export function statementFiles(services: Pick<Services, 'config' | 'db'>, burrowId: string): StatementFiles {
  return async (documentId) => {
    try {
      return await documentBytes(services, await documentOf(services.db, burrowId, documentId));
    } catch {
      return null;
    }
  };
}

/**
 * Every line the stored statements over a statement's days hold, by reference: the lines stored under one that stored
 * each of its file's lines, else the lines its own file says (read again, and only while it is that statement still).
 * One whose lines can't be known so is named in `unknown`.
 */
async function storedMembers(
  over: readonly StatementOver[],
  rows: readonly (Held & { statementId: string })[],
  iban: string,
  files: StatementFiles | undefined,
  current: { documentId: string; file: CamtFile },
): Promise<{ members: Map<string, Held[]>; unknown: Set<string> }> {
  const members = new Map<string, Held[]>();
  const unknown = new Set<string>();
  const read = new Map<string, Promise<CamtFile | null>>();
  for (const o of over) {
    if (o.linesInFile !== null && o.rows === o.linesInFile) {
      members.set(
        o.ref,
        rows.filter((r) => r.statementId === o.id),
      );
      continue;
    }
    if (!read.has(o.documentId))
      read.set(
        o.documentId,
        o.documentId === current.documentId
          ? Promise.resolve(current.file)
          : (files?.(o.documentId) ?? Promise.resolve(null)).then((bytes) =>
              bytes ? readStored(bytes) : null,
            ),
      );
    const file = await read.get(o.documentId);
    const found = file?.statements.find(
      (f) =>
        f.iban === iban &&
        f.statementRef === o.ref &&
        (o.fingerprint !== null
          ? statementFingerprint(f) === o.fingerprint
          : f.fromDate === o.fromDate &&
            f.toDate === o.toDate &&
            f.openingBalance === o.opening &&
            f.closingBalance === o.closing),
    );
    if (found) members.set(o.ref, linesOf(found));
    else unknown.add(o.ref);
  }
  return { members, unknown };
}

/**
 * What a statement says, whole, as one hash: its reference, account, currency, days and balances, and every one of its
 * lines in the file's order with all that is stored of it. Two statements with the same figures but other lines never
 * share it; the same statement in another file (another export of it) does.
 */
export function statementFingerprint(s: CamtStatement): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        s.statementRef,
        s.iban,
        s.currency,
        s.fromDate,
        s.toDate,
        s.openingBalance,
        s.closingBalance,
        s.entries.map((e) => [
          e.lineHash,
          e.bookingDate,
          e.valueDate,
          e.amount,
          e.currency,
          e.counterpartyName,
          e.counterpartyIban,
          e.description,
          e.endToEndId,
          e.bankReference,
        ]),
      ]),
    )
    .digest('hex');
}

/** A statement as its chunk carries it: what is stored of it and compared with one stored before. */
function statementHead(s: CamtStatement): StatementHead | null {
  let linesTotal: number;
  try {
    linesTotal = sumMinor(s.entries.map((e) => e.amount));
  } catch (error) {
    if (error instanceof MoneyRangeError) return null;
    throw error;
  }
  return {
    ref: s.statementRef,
    iban: s.iban ?? '',
    currency: s.currency ?? 'EUR',
    fromDate: s.fromDate ?? '',
    toDate: s.toDate ?? '',
    fromAt: s.fromAt,
    toAt: s.toAt,
    ...(s.toAt ? { toLocal: s.toLocal ?? null } : {}),
    openingBalance: s.openingBalance ?? 0,
    closingBalance: s.closingBalance ?? 0,
    linesInFile: s.entries.length,
    linesTotal,
    fingerprint: statementFingerprint(s),
  };
}

type StoredStatement = Pick<
  typeof financeBankStatements.$inferSelect,
  | 'id'
  | 'documentId'
  | 'fromDate'
  | 'toDate'
  | 'fromAt'
  | 'toAt'
  | 'toAtLocal'
  | 'currency'
  | 'openingBalance'
  | 'closingBalance'
  | 'linesInFile'
  | 'linesTotal'
  | 'fingerprint'
>;

async function storedStatement(
  db: Db | Tx,
  bankAccountId: string,
  ref: string,
): Promise<StoredStatement | null> {
  const t = financeBankStatements;
  const [row] = await db
    .select({
      id: t.id,
      documentId: t.documentId,
      fromDate: t.fromDate,
      toDate: t.toDate,
      fromAt: t.fromAt,
      toAt: t.toAt,
      toAtLocal: t.toAtLocal,
      currency: t.currency,
      openingBalance: t.openingBalance,
      closingBalance: t.closingBalance,
      linesInFile: t.linesInFile,
      linesTotal: t.linesTotal,
      fingerprint: t.fingerprint,
    })
    .from(t)
    .where(and(eq(t.bankAccountId, bankAccountId), eq(t.statementRef, ref)));
  return row ?? null;
}

type Times = { fromAt?: string | Date | null; toAt?: string | Date | null };

/**
 * The times two statements give together, each end from whichever gives it, in milliseconds: null when they can't be
 * one statement's, a time both give being another instant, or the start they give together coming after the end. One
 * that gives none (stored before times were kept, or a file that has only days) is no conflict.
 */
function joinTimes(a: Times, b: Times): { fromAt: number | null; toAt: number | null } | null {
  const ms = (at: string | Date | null | undefined) =>
    at == null ? null : typeof at === 'string' ? Date.parse(at) : at.getTime();
  const join = (x: number | null, y: number | null) =>
    x === null ? y : y === null || x === y ? x : undefined;
  const fromAt = join(ms(a.fromAt), ms(b.fromAt));
  const toAt = join(ms(a.toAt), ms(b.toAt));
  if (fromAt === undefined || toAt === undefined) return null;
  if (fromAt !== null && toAt !== null && fromAt > toAt) return null;
  return { fromAt, toAt };
}

/** Whether two statements' times can be one statement's (`joinTimes`). */
const timesAgree = (a: Times, b: Times): boolean => joinTimes(a, b) !== null;

/**
 * Whether a statement stored under a reference is this one. Times both give that differ make it another statement
 * under the bank's id, whatever else it says. With its fingerprint kept, only the same fingerprint is. One stored
 * before fingerprints were kept is compared on its figures (days, currency, balances, its lines counted and added up),
 * and only where `legacyLines` says its lines are this one's too: each one stored on the account, or the statement came
 * from this very file (the same bytes say the same).
 */
function sameStatement(known: StoredStatement, head: StatementHead | null, legacyLines: boolean): boolean {
  if (!head || !timesAgree(known, head)) return false;
  if (known.fingerprint !== null) return known.fingerprint === head.fingerprint;
  return (
    legacyLines &&
    known.fromDate === head.fromDate &&
    known.toDate === head.toDate &&
    known.currency === head.currency &&
    known.openingBalance === head.openingBalance &&
    known.closingBalance === head.closingBalance &&
    (known.linesInFile === null || known.linesInFile === head.linesInFile) &&
    (known.linesTotal === null || known.linesTotal === head.linesTotal)
  );
}

export type BankAccountBasis = NonNullable<ImportDepends['bankAccounts']>[number];

/** A statement's lines as the guard against the bank link's days weighs them (`mixed-sources.ts`). */
const mixedLines = (s: CamtStatement): MixedLine[] =>
  s.entries.flatMap((e) =>
    e.bookingDate
      ? [
          {
            day: e.bookingDate,
            amount: e.amount,
            bankRef: ownReference(e.bankReference),
            counterpartyIban: e.counterpartyIban,
          },
        ]
      : [],
  );

/** What a statement file would store, and the bank accounts it read (what running it needs unchanged). */
export interface CamtPreview {
  preview: ImportPreview;
  bankAccounts: BankAccountBasis[];
  /** Per statement in `ordered` order, what it decided of its lines and what against (absent: not decided). */
  decided: (Decided | undefined)[];
}

/**
 * What a statement file would store for an administration, and what keeps it from running. `documentId` is the file's
 * own document: a statement it stored part of before (an import that stopped) is this file's to finish. `files` reads
 * an earlier statement's file again, to know every line it holds; without it, a statement whose lines aren't all stored
 * under it is told only by its times. `order` is the order its chunks are cut in (`StatementOrder`).
 */
export async function previewCamt(
  db: Db,
  burrowId: string,
  adminId: string,
  documentId: string,
  bytes: Uint8Array,
  files?: StatementFiles,
  order: StatementOrder = 'times',
): Promise<CamtPreview> {
  const read = readCamt(bytes);
  if (!read.file) return { preview: previewOf({ problems: read.problems }), bankAccounts: [], decided: [] };
  return previewStatements(db, burrowId, adminId, documentId, read.file, files, order);
}

/**
 * What statements read already would store for an administration, and what keeps them from running: `previewCamt`'s
 * checks for a file's statements, and for the bank link's statements of the days it settled (`../bank-link`), which
 * come in by the same path with all its guards. A file's statements are also weighed against the days the link brought
 * (`mixed-sources.ts`); the link weighs its own first day against the file before it itself (`fromFile` false).
 */
export async function previewStatements(
  db: Db,
  burrowId: string,
  adminId: string,
  documentId: string,
  whole: CamtFile,
  files?: StatementFiles,
  order: StatementOrder = 'times',
  fromFile = true,
): Promise<CamtPreview> {
  const problems: ImportProblem[] = [];
  const { copies, statements } = fileCopies(ordered(whole, order));
  const ibans = [...new Set(statements.flatMap((s) => (s.iban ? [s.iban] : [])))];
  const accounts =
    ibans.length === 0
      ? []
      : await db
          .select()
          .from(financeBankAccounts)
          .where(and(eq(financeBankAccounts.burrowId, burrowId), inArray(financeBankAccounts.iban, ibans)));
  const byIban = new Map(accounts.map((a) => [a.iban, a]));
  let lines = 0;
  let fresh = 0;
  let repeated = 0;
  // Lines an earlier file brought in already, as far as the preview can tell: one it can't tell is in no count.
  let importedBefore = 0;
  // Per bank account (by id), each of the file's statements stored in it, with the times its copies and a statement
  // stored under its reference give together; `check` when it comes in now, so whether it follows on is said. Weighed
  // once all are known, never only against those checked before it (`continuity`).
  const distinct = new Map<string, Distinct[]>();
  // Per account (by IBAN), the movements the file's statements checked so far brought, every line each holds, and their
  // spans: a line two of its statements hold (a statement it holds twice, an overlapping export) is one movement of the
  // account, said as a repeat and counted new at most once.
  type Seen = { held: Held[]; members: Map<string, Held[]>; spans: Map<string, Span> };
  const seen = (): Seen => ({ held: [], members: new Map(), spans: new Map() });
  const inFile = new Map<string, Seen>();
  // Per account (by id), the lines the file's statements checked so far would store, as stored lines to later ones.
  const toStore = new Map<string, Seen>();
  const decided: (Decided | undefined)[] = [];
  // The amounts of the file's lines with each repeat left out: the money in and out between its balances.
  const movements: number[] = [];
  // What a statement says of itself is said once, however many copies of it the file holds.
  const said = new Set<string>();
  const say = (p: ImportProblem) => {
    const key = JSON.stringify([p.code, p.at, p.blocking]);
    if (said.has(key)) return;
    said.add(key);
    problems.push(p);
  };
  for (const [index, s] of statements.entries()) {
    decided.push(undefined);
    lines += s.entries.length;
    const at = where(s);
    const span = spanOf(s);
    const own = s.entries.map((e) => lineOf(s, e));
    const lineAt = (e: CamtEntry) => placeAt`statement ${s.statementRef} line ${e.position}`;
    const file = inFile.get(s.iban ?? '') ?? seen();
    inFile.set(s.iban ?? '', file);
    // A bank reference an earlier statement of the file holds with another day or amount: two movements' figures under
    // one reference, said once per line and never taken for either.
    if (copies[index] !== 'repeat')
      for (const [i, clash] of refConflicts(own, [...file.members.values()].flat()).entries()) {
        const e = s.entries[i] as CamtEntry;
        if (clash) say({ code: 'duplicate', at: lineAt(e), blocking: true });
      }
    // A copy of a statement the file holds before is that statement again, every line of it.
    const inFileVerdicts: Verdict[] =
      copies[index] === 'repeat'
        ? own.map(() => 'repeat')
        : decide(own, own, file.held, file.members, relating(span, own, file.members, file.spans));
    const firsts = s.entries.filter((e, i) => {
      if (inFileVerdicts[i] === 'unclear') say({ code: 'unclear_repeat', at: lineAt(e), blocking: true });
      if (inFileVerdicts[i] !== 'repeat') return true;
      repeated++;
      return false;
    });
    if (copies[index] !== 'repeat') {
      if (span) file.spans.set(s.statementRef, span);
      file.held.push(
        ...own.flatMap((l, i) =>
          inFileVerdicts[i] === 'repeat' ? [] : [{ ...l, statement: s.statementRef }],
        ),
      );
      file.members.set(s.statementRef, linesOf(s));
    }
    movements.push(...firsts.map((e) => e.amount));
    // Each statement's own problems are said before it is taken for a copy of one before it or for one stored already:
    // its lines can match those while it holds a line the reader couldn't read, which it leaves out of them.
    for (const p of s.problems) say({ code: p.code, at: p.at, blocking: true });
    for (const e of s.entries)
      if (!e.bookingDate)
        say({
          code: 'missing_field',
          at: placeAt`statement ${s.statementRef} line ${e.position}`,
          blocking: true,
        });
    if (s.balanced === false) say({ code: 'balance_mismatch', at, blocking: true });
    const head = statementHead(s);
    if (!head) say({ code: 'too_large', at, blocking: true });
    if (s.openingBalance === null || s.closingBalance === null || !s.fromDate || !s.toDate || !s.currency)
      say({ code: 'missing_field', at, blocking: true });
    // A copy of a statement the file holds before it is that statement again: nothing more of it comes in. Another
    // statement under the same account and reference can't be stored beside it, so it is refused now, not halfway.
    const copy = copies[index];
    if (copy === 'repeat') continue;
    if (copy === 'other') {
      problems.push({ code: 'duplicate', at, blocking: true });
      continue;
    }
    const account = s.iban ? byIban.get(s.iban) : undefined;
    if (!account) {
      problems.push({ code: 'unknown_account', at, blocking: true });
      fresh += firsts.length;
      continue;
    }
    if (account.adminId !== adminId) {
      problems.push({ code: 'other_administration', at, blocking: true });
      continue;
    }
    if (s.currency && s.currency !== account.currency)
      problems.push({ code: 'other_currency', at, blocking: true });
    const hashes = s.entries.map((e) => e.lineHash);
    const there =
      hashes.length === 0
        ? []
        : await db
            .select({ hash: financeBankLines.lineHash })
            .from(financeBankLines)
            .where(
              and(eq(financeBankLines.bankAccountId, account.id), inArray(financeBankLines.lineHash, hashes)),
            );
    // Days the bank link brought, or meeting them, while the two can't be told apart line by line.
    if (
      fromFile &&
      s.fromDate &&
      s.toDate &&
      (await fileMeetsLink(db, burrowId, account, {
        fromDate: s.fromDate,
        toDate: s.toDate,
        lines: mixedLines(s),
      }))
    )
      say({ code: 'unclear_repeat', at, blocking: true });
    const known = await storedStatement(db, account.id, s.statementRef);
    // The same statement again: its lines still missing go in (an import that stopped goes on), the rest are skipped.
    // Another one under its reference is a correction the owner looks at.
    const linesThere = there.length === new Set(hashes).size;
    if (known && !sameStatement(known, head, linesThere || known.documentId === documentId)) {
      problems.push({ code: 'duplicate', at, blocking: true });
      continue;
    }
    // A bank reference stored under another statement with another day or amount: refused, never one of the two.
    const refs = own.flatMap((l) => (l.bankRef ? [l.bankRef] : []));
    const underRefs = (await storedWithRefs(db, account, refs)).filter((l) => l.statementId !== known?.id);
    for (const [i, clash] of refConflicts(own, underRefs).entries()) {
      const e = s.entries[i] as CamtEntry;
      if (clash) say({ code: 'duplicate', at: lineAt(e), blocking: true });
    }
    // Which of its lines another statement brought already, stored or earlier in this file, and which are new: weighed
    // against every statement over its days, each with every line it holds.
    const pending = toStore.get(account.id) ?? seen();
    toStore.set(account.id, pending);
    // Every line stored on the statement's days: those of another statement over its days that it may hold, and those it
    // must hold or must not lack where the two hold the same hours (`disagreements`).
    const onItsDays = await storedOn(
      db,
      account,
      s.fromDate && s.toDate ? { from: s.fromDate, to: s.toDate } : own.map((l) => l.day),
    );
    const over = s.fromDate && s.toDate ? await statementsOver(db, account.id, s.fromDate, s.toDate) : [];
    const others = over.filter((o) => o.ref !== s.statementRef);
    const stored = await storedMembers(others, onItsDays.lines, account.iban, files, {
      documentId,
      file: whole,
    });
    // Its own lines, stored by an earlier run of an import of it: under the hash it says, or the one it was given.
    const mine = new Set(onItsDays.lines.filter((l) => l.statementId === known?.id).map((l) => l.lineHash));
    const held = [...onItsDays.lines.filter((l) => l.statementId !== known?.id), ...pending.held];
    const spans = new Map([...others.map((o) => [o.ref, spanOfRow(o)] as const), ...pending.spans]);
    const members = new Map([...stored.members, ...pending.members]);
    const left = s.entries.flatMap((e, i) =>
      mine.has(e.lineHash) || mine.has(ownLineHash(e.lineHash, s.statementRef)) ? [] : [i],
    );
    const said = decide(
      left.map((i) => own[i] as Line),
      own,
      held,
      members,
      relating(span, own, members, spans, stored.unknown),
    );
    // A statement whose file can't be read again is weighed by the lines stored under it, which are fewer than it holds.
    const partial = new Set([...stored.unknown].filter((ref) => !pending.members.has(ref)));
    const weighed = new Map(members);
    for (const ref of partial)
      weighed.set(
        ref,
        onItsDays.lines.filter((l) => l.statement === ref),
      );
    const differs = span
      ? disagreements(span, own, spans, weighed, partial)
      : { lines: new Set<number>(), statement: false };
    if (differs.statement && (!known || left.length > 0)) say({ code: 'unclear_repeat', at, blocking: true });
    const repeats = s.entries.map(() => false);
    for (const [n, i] of left.entries()) {
      const e = s.entries[i] as CamtEntry;
      const verdict = differs.lines.has(i) ? 'unclear' : said[n];
      if (verdict === 'unclear') say({ code: 'unclear_repeat', at: lineAt(e), blocking: true });
      if (verdict === 'repeat') {
        repeats[i] = true;
        if (inFileVerdicts[i] === 'new') importedBefore++;
      }
      if (verdict !== 'new') continue;
      fresh++;
      pending.held.push({ ...(own[i] as Line), statement: s.statementRef });
    }
    // Its lines stored under it before (from another file, or by an earlier run of this one) are there already too.
    const goesIn = new Set(left);
    importedBefore += s.entries.filter((_, i) => inFileVerdicts[i] === 'new' && !goesIn.has(i)).length;
    decided[index] = { evidence: evidenceOf(over, { ref: s.statementRef, documentId }), repeats };
    if (span) pending.spans.set(s.statementRef, span);
    pending.members.set(s.statementRef, linesOf(s));
    if (s.fromDate && s.toDate) {
      // One stored before keeps the times it was stored with where its file gives none.
      const times = (known && joinTimes(known, s)) || { fromAt: millis(s.fromAt), toAt: millis(s.toAt) };
      const list = distinct.get(account.id) ?? [];
      distinct.set(account.id, list);
      list.push({ s, bounds: { ...boundsOf(s, s.fromDate, s.toDate), ...times }, check: !known });
    }
  }
  const { followsOn: followsOnBy, beforeUnknown, gapInside } = await continuity(db, distinct, problems);
  // Money in and out over the file's lines, each repeat once, added up exactly, in the statements' one currency: a
  // file in several currencies has no one total to show, so it shows none.
  const currencies = new Set(statements.map((s) => s.currency));
  const currency = currencies.size === 1 ? ([...currencies][0] ?? null) : null;
  let totals: ImportPreview['totals'] = { debit: 0, credit: 0, currency };
  if (currency !== null) {
    try {
      totals = {
        debit: sumMinor(movements.filter((a) => a >= 0)),
        credit: -sumMinor(movements.filter((a) => a < 0)),
        currency,
      };
    } catch (error) {
      if (!(error instanceof MoneyRangeError)) throw error;
      problems.push({ code: 'too_large', at: 'lines', blocking: true });
      totals = { debit: 0, credit: 0, currency: null };
    }
  }
  const linesIn = movements.filter((a) => a >= 0).length;
  const days = statements
    .flatMap((s) => [s.fromDate, s.toDate])
    .filter((d): d is string => !!d)
    .sort();
  // The figures of one account's statements, as the preview shows them; a file for several accounts shows counts only.
  // A line that may be one another statement brought leaves the money in and out unknown: nothing adds up then.
  const unsure = problems.some((p) => p.code === 'unclear_repeat');
  const first = statements[0];
  const account = first?.iban ? byIban.get(first.iban) : undefined;
  const bank =
    first && account && account.adminId === adminId && statements.every((s) => s.iban === first.iban)
      ? accountFigures(statements, totals, {
          iban: account.iban,
          linesIn,
          linesOut: movements.length - linesIn,
          followsOn: followsOnBy.get(account.id) ?? null,
          ...(beforeUnknown ? { beforeUnknown } : {}),
        })
      : null;
  // Gaps between the file's own statements that cancel out would leave its figures adding up: they don't.
  if (bank && (unsure || gapInside)) bank.addsUp = false;
  return {
    preview: previewOf({
      from: days[0] ?? null,
      to: days.at(-1) ?? null,
      counts: {
        statements: statements.length,
        bankLines: lines,
        bankLinesNew: fresh,
        bankLinesRepeated: repeated,
        bankLinesImportedBefore: importedBefore,
      },
      totals,
      problems,
      bank,
    }),
    bankAccounts: accounts
      .filter((a) => a.adminId === adminId)
      .map((a) => ({ iban: a.iban, id: a.id, accountId: a.accountId, currency: a.currency }))
      .sort((a, b) => a.iban.localeCompare(b.iban)),
    decided,
  };
}

/** A statement's days, times and balances, as `order.ts` weighs them. */
function boundsOf(s: CamtStatement, fromDate: string, toDate: string): Bounds {
  return {
    fromDate,
    toDate,
    fromAt: millis(s.fromAt),
    toAt: millis(s.toAt),
    opening: s.openingBalance,
    closing: s.closingBalance,
  };
}

/**
 * The account's stored statements that end last before a statement starts, other than one under its own reference:
 * those the statement before it is chosen from (`lastBefore`). Those of its first day that end by the bank's times at
 * or before its start, when there are any; else those of the last day before its first day.
 */
async function endingBefore(db: Db, bankAccountId: string, s: CamtStatement) {
  if (!s.fromDate) return [];
  const t = financeBankStatements;
  const others = and(eq(t.bankAccountId, bankAccountId), ne(t.statementRef, s.statementRef));
  const columns = {
    statementRef: t.statementRef,
    fromDate: t.fromDate,
    toDate: t.toDate,
    fromAt: t.fromAt,
    toAt: t.toAt,
    openingBalance: t.openingBalance,
    closingBalance: t.closingBalance,
  };
  if (s.fromAt) {
    const sameDay = await db
      .select(columns)
      .from(t)
      .where(and(others, eq(t.toDate, s.fromDate), isNotNull(t.toAt), lte(t.toAt, new Date(s.fromAt))));
    if (sameDay.length > 0) return sameDay.map(rowBounds);
  }
  const [last] = await db
    .select({ toDate: t.toDate })
    .from(t)
    .where(and(others, lt(t.toDate, s.fromDate)))
    .orderBy(desc(t.toDate))
    .limit(1);
  if (!last) return [];
  const rows = await db
    .select(columns)
    .from(t)
    .where(and(others, eq(t.toDate, last.toDate)));
  return rows.map(rowBounds);
}

/** One of a file's statements stored in an account, as `continuity` weighs it. */
type Distinct = { s: CamtStatement; bounds: Bounds; check: boolean };

/**
 * Whether each of the file's statements that comes in now follows on from the statement before it: the one that ends
 * last before it starts (on an earlier day, or on its first day by the bank's times), of all the file's statements in
 * its account and of those stored there, of one day by the bank's times, else their balances (`order.ts`), wherever the
 * file has it. A statement it overlaps isn't before it (an overlapping export that starts on a day another statement
 * covers follows on from the one before both). Each is weighed with the times all its copies give, once they are all
 * gathered: a copy with days only that comes first in the file hides no statement before it. A gap is said, not
 * blocking; when the statement before can't be told, that is said instead (`beforeUnknown`) and no gap.
 *
 * Per account, whether the statement that opens the file follows on (absent: none before it, not known, or it was
 * stored before); `gapInside` when another of them opens elsewhere than where the one before it closed.
 */
async function continuity(
  db: Db,
  distinct: ReadonlyMap<string, readonly Distinct[]>,
  problems: ImportProblem[],
): Promise<{ followsOn: Map<string, boolean>; beforeUnknown: boolean; gapInside: boolean }> {
  const followsOn = new Map<string, boolean>();
  let beforeUnknown = false;
  let gapInside = false;
  for (const [accountId, list] of distinct) {
    // In the order of their days and times, so the gaps are said in the order they are in.
    const at = (ms: number | null) => ms ?? Number.NEGATIVE_INFINITY;
    const items = list
      .map((d) => ({ ...d.bounds, d }))
      .sort(
        (a, b) =>
          a.fromDate.localeCompare(b.fromDate) ||
          at(a.fromAt) - at(b.fromAt) ||
          a.toDate.localeCompare(b.toDate) ||
          at(a.toAt) - at(b.toAt),
      );
    const opens = firstOf(items);
    // A statement the file holds is weighed as the file says it, with every time known of it, not as stored before.
    const inFile = new Set(list.map((d) => d.s.statementRef));
    for (const item of items) {
      const { s, check } = item.d;
      if (!check) continue;
      const stored = (await endingBefore(db, accountId, s)).filter((r) => !inFile.has(r.row.statementRef));
      const before = lastBefore<Bounds>([...items.filter((o) => o !== item), ...stored], item);
      if (!before.known) beforeUnknown = true;
      const closedAt = before.known ? before.item?.closing : undefined;
      if (closedAt == null || s.openingBalance === null) continue;
      const first = opens.known && opens.item === item;
      if (first) followsOn.set(accountId, closedAt === s.openingBalance);
      if (closedAt === s.openingBalance) continue;
      problems.push({
        code: 'balance_mismatch',
        at: placeAt`statement ${s.statementRef} opening`,
        blocking: false,
      });
      if (!first) gapInside = true;
    }
  }
  return { followsOn, beforeUnknown, gapInside };
}

/**
 * One account's statements as the preview shows them: the opening balance of the one that starts first and the closing
 * balance of the one that ends last (an extract inside a longer statement neither opens nor closes the file; statements
 * of one day by the bank's times, else their balances: `order.ts`), and whether they add up: every statement on its
 * own, and the opening plus the money in less the money out (each repeat once) is the closing. Null when either balance
 * is missing. When statements of one day can't be ordered, `unordered`: no opening or closing is told, and nothing adds
 * up.
 */
export function accountFigures(
  statements: readonly CamtStatement[],
  totals: ImportPreview['totals'],
  rest: Pick<
    NonNullable<ImportPreview['bank']>,
    'iban' | 'linesIn' | 'linesOut' | 'followsOn' | 'beforeUnknown'
  >,
): NonNullable<ImportPreview['bank']> | null {
  const bounds = statements.map((s) => ({
    s,
    fromDate: s.fromDate ?? '',
    toDate: s.toDate ?? '',
    fromAt: millis(s.fromAt),
    toAt: millis(s.toAt),
    opening: s.openingBalance,
    closing: s.closingBalance,
  }));
  const first = firstOf(bounds);
  const last = lastOf(bounds);
  const opening = first.item?.s.openingBalance;
  const closing = last.item?.s.closingBalance;
  if (opening == null || closing == null) return null;
  if (!first.known || !last.known) return { ...rest, opening: 0, closing: 0, addsUp: false, unordered: true };
  let reconciles = false;
  try {
    reconciles = totals.currency !== null && sumMinor([opening, totals.debit, -totals.credit]) === closing;
  } catch (error) {
    if (!(error instanceof MoneyRangeError)) throw error;
  }
  return {
    ...rest,
    opening,
    closing,
    addsUp: reconciles && statements.every((s) => s.balanced === true),
  };
}

/**
 * Per statement in `ordered` order, whether the file holds it before already under the same account and reference
 * (`copies`): `repeat` for the same statement again (the same fingerprint, and times that agree with every time its
 * copies before it give together), `other` for another one, null for the first. A copy with days only can't stand
 * between two copies whose times differ: each is weighed against all the times known of that statement so far.
 * `statements` are the file's, each copy of one with the times its copies give together (`joinTimes`), so the first
 * copy, which is stored, carries them all; another statement under its reference keeps its own.
 */
function fileCopies(sorted: readonly CamtStatement[]): {
  copies: ('repeat' | 'other' | null)[];
  statements: CamtStatement[];
} {
  const iso = (at: number | null) => (at === null ? null : new Date(at).toISOString());
  const first = new Map<
    string,
    { fingerprint: string; fromAt: string | null; toAt: string | null; toLocal?: boolean | null }
  >();
  const keyOf = (s: CamtStatement) => JSON.stringify([s.iban, s.statementRef]);
  const copies = sorted.map((s) => {
    const earlier = first.get(keyOf(s));
    if (!earlier) {
      first.set(keyOf(s), {
        fingerprint: statementFingerprint(s),
        fromAt: s.fromAt,
        toAt: s.toAt,
        toLocal: s.toLocal,
      });
      return null;
    }
    const joined = earlier.fingerprint === statementFingerprint(s) ? joinTimes(earlier, s) : null;
    if (!joined) return 'other';
    // The end this copy gives where the one before gave none comes with how it was written.
    if (earlier.toAt === null && joined.toAt !== null) earlier.toLocal = s.toLocal;
    earlier.fromAt = iso(joined.fromAt);
    earlier.toAt = iso(joined.toAt);
    return 'repeat';
  });
  const statements = sorted.map((s, i) => {
    const known = first.get(keyOf(s));
    return copies[i] === 'other' || !known
      ? s
      : { ...s, fromAt: known.fromAt, toAt: known.toAt, toLocal: known.toLocal };
  });
  return { copies, statements };
}

/**
 * The file's statements and lines in chunks of at most `size` lines (never more than a chunk's command takes) and at
 * most as many statement heads as it takes; a statement's head rides with its lines. A copy of a statement the file
 * holds before it rides as a repeat, so its lines count as there already and never go in twice. `decided` is what the
 * preview found of each statement's lines and what it weighed (`CamtPreview`); a statement without it carries no
 * repeats and the evidence of no other statement.
 *
 * A chunk is cut before a statement's head only when the chunk holds as many heads as the command takes already, so
 * every chunk an earlier release cut that its command could store is cut the same: a run it started and that stopped
 * at a chunk with too many heads goes on from there.
 */
export function camtChunks(
  file: CamtFile,
  size: number,
  decided: readonly (Decided | undefined)[] = [],
  order: StatementOrder = 'times',
): Chunk[] {
  const chunks: Chunk[] = [];
  let statements: Extract<ChunkWork, { type: 'bank' }>['statements'] = [];
  let lines: Extract<ChunkWork, { type: 'bank' }>['lines'] = [];
  const close = () => {
    chunks.push({ work: { type: 'bank', statements, lines }, rows: lines.length });
    statements = [];
    lines = [];
  };
  const lineMax = Math.min(size, BANK_CHUNK_LINES);
  const { copies, statements: all } = fileCopies(ordered(file, order));
  for (const [index, s] of all.entries()) {
    // The preview refused a statement whose lines can't be added up exactly, so every head here has its sum.
    const found = decided[index];
    const head: StatementHead = {
      ...(statementHead(s) as StatementHead),
      ...(copies[index] === 'repeat' ? { repeat: true } : {}),
      ...(found ? { evidence: found.evidence } : {}),
    };
    if (statements.length >= BANK_CHUNK_STATEMENTS) close();
    statements.push({ ...head, first: true });
    for (const [i, e] of s.entries.entries()) {
      if (lines.length >= lineMax) {
        close();
        statements.push({ ...head, first: false });
      }
      lines.push({
        statement: statements.length - 1,
        bookingDate: e.bookingDate ?? '',
        valueDate: e.valueDate,
        amount: e.amount,
        currency: e.currency,
        counterpartyName: e.counterpartyName,
        counterpartyIban: e.counterpartyIban,
        description: e.description,
        endToEndId: e.endToEndId,
        bankRef: e.bankReference,
        lineHash: e.lineHash,
        occurrence: e.occurrence,
        movementOccurrence: e.movementOccurrence,
        position: e.position,
        ...(found?.repeats[i] ? { repeat: true } : {}),
        ...(e.transactionCount ? { transactionCount: e.transactionCount } : {}),
        ...(e.providerTxId ? { providerTxId: e.providerTxId, providerRef: e.providerRef ?? null } : {}),
      });
    }
  }
  if (statements.length > 0 || lines.length > 0) close();
  return chunks;
}

/** What a chunk needs of its import: the business and the stored file (the bank link stores without an import row). */
export type ChunkImport = Pick<ImportRow, 'adminId' | 'documentId'>;

/** The bank account a statement's IBAN names, refused unless it is kept in the statement's currency. */
async function accountAsPreviewed(tx: Tx, imp: ChunkImport, head: StatementHead) {
  const at = placeAt`statement ${head.ref}`;
  const [account] = await tx
    .select()
    .from(financeBankAccounts)
    .where(and(eq(financeBankAccounts.adminId, imp.adminId), eq(financeBankAccounts.iban, head.iban)));
  if (!account)
    throw financeError(
      'import_problems',
      'A statement belongs to a bank account this administration doesn’t have.',
      { problems: [{ code: 'unknown_account', at, blocking: true }] },
    );
  // Every amount was read in the statement's currency: only an account kept in that currency takes it. (A change to
  // the account since the preview is refused before any chunk is written: `dependsChanged`.)
  if (head.currency !== account.currency)
    throw financeError('import_problems', 'A statement isn’t in its bank account’s currency.', {
      problems: [{ code: 'other_currency', at, blocking: true }],
    });
  return account;
}

type BankLineIn = Extract<ChunkWork, { type: 'bank' }>['lines'][number];

/** Where a statement's lines go, or null when it came in with another file or the file holds it before. */
async function statementTarget(
  tx: Tx,
  ctx: ApplyContext,
  imp: ChunkImport,
  head: Extract<ChunkWork, { type: 'bank' }>['statements'][number],
  counts: { statements: number; statementsSkipped: number },
): Promise<{ statementId: string; account: { id: string; iban: string }; own: boolean } | null> {
  // A copy of a statement this file holds before it: that statement is stored (or refused) as the first copy.
  if (head.repeat) {
    if (head.first) counts.statementsSkipped++;
    return null;
  }
  const account = await accountAsPreviewed(tx, imp, head);
  const known = await storedStatement(tx, account.id, head.ref);
  const fromThisFile = known?.documentId === imp.documentId;
  // A corrected statement under a reference stored before is refused here too, under the lock: the preview may be
  // older than it, and another file may have stored it since.
  if (known && !sameStatement(known, head, true))
    throw financeError(
      'import_problems',
      'A statement with this reference was imported before with other figures.',
      {
        problems: [{ code: 'duplicate', at: placeAt`statement ${head.ref}`, blocking: true }],
      },
    );
  // Stored before its fingerprint was kept, from another file: only its figures could be compared, so it stays as it
  // came in, with its lines.
  if (known && known.fingerprint === null && !fromThisFile) {
    if (head.first) counts.statementsSkipped++;
    return null;
  }
  if (known) {
    // The same statement: the lines of it still missing go in, those there are skipped. Stored from this file before
    // its fingerprint was kept, it gets it now (the same bytes say the same); each end it was stored without a time
    // for gets the one its file gives, the start and the end each on their own; an end stored before how it was
    // written was kept learns that from a file that gives the same end.
    const sameEnd =
      known.toAt !== null && head.toAt != null && atOf(head.toAt)?.getTime() === known.toAt.getTime();
    const times = {
      ...(known.fromAt === null && head.fromAt ? { fromAt: atOf(head.fromAt) } : {}),
      ...(known.toAt === null && head.toAt ? { toAt: atOf(head.toAt), toAtLocal: head.toLocal ?? null } : {}),
      ...(sameEnd && known.toAtLocal === null && typeof head.toLocal === 'boolean'
        ? { toAtLocal: head.toLocal }
        : {}),
    };
    if (known.fingerprint === null || Object.keys(times).length > 0)
      await tx
        .update(financeBankStatements)
        .set({ ...(known.fingerprint === null ? { fingerprint: head.fingerprint } : {}), ...times })
        .where(eq(financeBankStatements.id, known.id));
    // This file's own statement, stored by an earlier run of this import (a new preview starts its counts over),
    // counts as what the import brought in, not as one that was there already.
    if (head.first) counts[fromThisFile ? 'statements' : 'statementsSkipped']++;
    return { statementId: known.id, account, own: fromThisFile };
  }
  const id = newId('financeStatement');
  await tx.insert(financeBankStatements).values({
    id,
    burrowId: ctx.burrow.id,
    adminId: imp.adminId,
    bankAccountId: account.id,
    documentId: imp.documentId,
    statementRef: head.ref,
    fromDate: head.fromDate,
    toDate: head.toDate,
    fromAt: atOf(head.fromAt),
    toAt: atOf(head.toAt),
    toAtLocal: head.toAt ? (head.toLocal ?? null) : null,
    openingBalance: head.openingBalance,
    closingBalance: head.closingBalance,
    currency: head.currency,
    linesInFile: head.linesInFile,
    linesTotal: head.linesTotal,
    fingerprint: head.fingerprint,
    createdAt: ctx.now,
  });
  counts.statements++;
  return { statementId: id, account, own: true };
}

const atOf = (at: string | null | undefined): Date | null => (at ? new Date(at) : null);

/** A refusal of a line, or of its statement, that may be one imported before and can't be told now. */
function unclear(head: StatementHead, position?: number): never {
  throw financeError('import_problems', 'A bank line may be one imported before, and that can’t be told.', {
    problems: [
      {
        code: 'unclear_repeat',
        at: position ? placeAt`statement ${head.ref} line ${position}` : placeAt`statement ${head.ref}`,
        blocking: true,
      },
    ],
  });
}

/**
 * Stores a chunk of statements and lines (inside the chunk's command), one statement after the other; new lines go to
 * booking after the commit. A line is skipped when it is there already: under its own statement (an earlier run of an
 * import of it), or as the movement another statement brought, as the preview decided (`repeats.ts`). The preview's
 * answers hold only while the other statements over the statement's days are those it weighed: one that came in since,
 * or more lines of one, refuses the chunk (`unclear_repeat`), and the next run reads the file and them anew. A bank
 * reference stored since with another day or amount refuses it too (`duplicate`), as the preview would.
 */
export async function applyBankChunk(
  tx: Tx,
  ctx: ApplyContext,
  imp: ChunkImport,
  work: Extract<ChunkWork, { type: 'bank' }>,
  source: 'file' | 'link' = 'file',
): Promise<Partial<ImportCounts>> {
  const counts = { statements: 0, statementsSkipped: 0, bankLines: 0, bankLinesSkipped: 0 };
  const insertedIds: string[] = [];
  const bounds = (await postingBounds(tx, [imp.adminId])).get(imp.adminId);
  const lookedAt = new Date(ctx.now.getTime() + 1);
  for (const [index, head] of work.statements.entries()) {
    const lines = work.lines.filter((l) => l.statement === index);
    const target = await statementTarget(tx, ctx, imp, head, counts);
    if (!target) {
      counts.bankLinesSkipped += lines.length;
      continue;
    }
    const over = await statementsOver(tx, target.account.id, head.fromDate, head.toDate);
    if (evidenceOf(over, { ref: head.ref, documentId: imp.documentId }) !== (head.evidence ?? NO_EVIDENCE))
      unclear(head);
    // A file over the bank link's days, or meeting them, is weighed again under the lock: the link may have stored since.
    if (
      source === 'file' &&
      (await fileMeetsLink(
        tx,
        ctx.burrow.id,
        { id: target.account.id, iban: head.iban, currency: head.currency },
        {
          fromDate: head.fromDate,
          toDate: head.toDate,
          lines: lines.map((l) => ({
            day: l.bookingDate,
            amount: l.amount,
            bankRef: ownReference(l.bankRef),
            counterpartyIban: l.counterpartyIban,
          })),
        },
      ))
    )
      unclear(head);
    const stored = await storedOn(
      tx,
      target.account,
      lines.map((l) => l.bookingDate),
    );
    const mine = new Set(
      stored.lines.filter((l) => l.statementId === target.statementId).map((l) => l.lineHash),
    );
    // How many times each movement is stored under the other statements.
    const others = new Map<string, number>();
    for (const l of stored.lines)
      if (l.statementId !== target.statementId) {
        const key = JSON.stringify([l.day, l.key]);
        others.set(key, (others.get(key) ?? 0) + 1);
      }
    const taken = new Set(stored.lines.map((l) => l.lineHash));
    const fresh = lines.filter((l) => !mine.has(l.lineHash) && !mine.has(ownLineHash(l.lineHash, head.ref)));
    const read = fresh.map((l) => lineIn(head.iban, l));
    const refs = read.flatMap((l) => (l.bankRef ? [l.bankRef] : []));
    const underRefs = (await storedWithRefs(tx, target.account, refs)).filter(
      (l) => l.statementId !== target.statementId,
    );
    const clash = refConflicts(read, underRefs).findIndex(Boolean);
    if (clash >= 0)
      throw financeError(
        'import_problems',
        'A bank reference was imported before with another day or amount.',
        {
          problems: [
            {
              code: 'duplicate',
              at: placeAt`statement ${head.ref} line ${fresh[clash]?.position ?? clash + 1}`,
              blocking: true,
            },
          ],
        },
      );
    const rows: { l: BankLineIn; lineHash: string }[] = [];
    for (const l of lines) {
      if (mine.has(l.lineHash) || mine.has(ownLineHash(l.lineHash, head.ref))) {
        // Stored by an earlier run of this import: what it brought in. Under the same statement from another file: there.
        counts[target.own ? 'bankLines' : 'bankLinesSkipped']++;
        continue;
      }
      const line = lineIn(head.iban, l);
      const there = others.get(JSON.stringify([line.day, line.key])) ?? 0;
      if (l.repeat) {
        // The movement another statement brought, as the preview found: it is there, or what it weighed has changed.
        if (there === 0) unclear(head, l.position);
        counts.bankLinesSkipped++;
        continue;
      }
      // A line with the bank's own reference whose movement is stored as often as its count is that one: the preview
      // would have said so.
      if (line.referenced && there > line.occurrence) unclear(head, l.position);
      // A movement of its own whose hash another statement's line has: stored under one of its own statement's.
      rows.push({ l, lineHash: taken.has(l.lineHash) ? ownLineHash(l.lineHash, head.ref) : l.lineHash });
    }
    const inserted =
      rows.length === 0
        ? []
        : await tx
            .insert(financeBankLines)
            .values(
              rows.map(({ l, lineHash }) => ({
                id: newId('financeBankLine'),
                burrowId: ctx.burrow.id,
                statementId: target.statementId,
                bankAccountId: target.account.id,
                adminId: imp.adminId,
                bookingDate: l.bookingDate,
                valueDate: l.valueDate,
                amount: l.amount,
                currency: l.currency,
                counterpartyName: l.counterpartyName,
                counterpartyIban: l.counterpartyIban,
                description: l.description,
                endToEndId: l.endToEndId,
                bankRef: l.bankRef,
                transactionCount: l.transactionCount ?? null,
                providerTxId: l.providerTxId ?? null,
                providerRef: l.providerRef ?? null,
                lineHash,
                status: 'new' as const,
                waitingSince: ctx.now,
                createdAt: ctx.now,
                // Lines before the business's first day, after its end day, or in a closed month are skipped by
                // matching and marked looked-at on arrival so they never fill the catch-up queue.
                updatedAt:
                  bounds &&
                  (dayBlockedReason(l.bookingDate, bounds) !== null ||
                    lineAfterBusinessEnd(l.bookingDate, bounds))
                    ? lookedAt
                    : ctx.now,
              })),
            )
            .onConflictDoNothing({ target: [financeBankLines.bankAccountId, financeBankLines.lineHash] })
            .returning({ id: financeBankLines.id, bookingDate: financeBankLines.bookingDate });
    counts.bankLines += inserted.length;
    counts.bankLinesSkipped += rows.length - inserted.length;
    for (const r of inserted) {
      if (
        !bounds ||
        (dayBlockedReason(r.bookingDate, bounds) === null && !lineAfterBusinessEnd(r.bookingDate, bounds))
      )
        insertedIds.push(r.id);
    }
  }
  if (insertedIds.length > 0)
    emitFinanceHook(ctx, 'bankLinesStored', { burrowId: ctx.burrow.id, bankLineIds: insertedIds });
  return counts;
}

/** A chunk's line as deciding a repeat needs it: the movement it is. */
function lineIn(iban: string, l: BankLineIn): Line {
  const bankRef = ownReference(l.bankRef);
  return {
    day: l.bookingDate,
    key: movementKey(iban, l.currency, { ...l, bankReference: l.bankRef }),
    occurrence: l.movementOccurrence ?? l.occurrence,
    amount: l.amount,
    referenced: isReferenced(l),
    bankRef,
  };
}
