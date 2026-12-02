/**
 * Bank statements from a CAMT.053 file (docs/architecture/finance.md, Imports): each statement belongs to the
 * administration's bank account with its IBAN, and is stored once with its lines.
 *
 * - The preview checks every statement: its IBAN is one of the administration's bank accounts (another
 *   administration's, or none, keeps the import from running), every amount is in the account's currency with that
 *   currency's decimals, its lines are booked on its own days, the opening balance plus the lines gives the closing
 *   balance, and it follows on from the statement before it, the one that ends last before its first day (a gap is
 *   only said).
 * - The preview's figures for one account are those of its statements together: the opening of the one that starts
 *   first, the closing of the one that ends last, and the money in and out between them with each repeat once. They
 *   add up only when those reconcile. Totals are in the statements' one currency; statements in several have none.
 * - A statement is known by what it says whole (`statementFingerprint`: its days, currency, balances and every line).
 *   One stored before under the same account and reference with the same fingerprint is the same statement: the lines
 *   of it still missing go in (an import stopped after its first chunk goes on), the rest are skipped. One with
 *   another fingerprint is a corrected statement, which keeps the import from running, in the preview and again under
 *   the lock when its chunk is stored. A line another statement brought already (the same line in an overlapping
 *   statement) is skipped too; one without a bank reference or end-to-end id only when the two statements' days and
 *   balances say they overlap there, and the line keeps the import from running when they can't say (`repeats.ts`).
 *   Importing the same statements again stores nothing.
 * - Within one file it is the same: a statement the file holds twice is stored once and its copy counts as there
 *   already, and two different statements under one account and reference keep the import from running. The preview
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
import { and, desc, eq, inArray, lt, ne } from 'drizzle-orm';
import type { ApplyContext } from '../../commit/types';
import type { Db, Tx } from '../../db/client';
import { financeBankAccounts, financeBankLines, financeBankStatements } from '../../db/schema/index';
import {
  type CamtEntry,
  CamtError,
  type CamtFile,
  type CamtStatement,
  lineKey,
  parseCamt053,
} from '../formats/camt053';
import { placeAt } from '../formats/place';
import { emitFinanceHook } from '../hooks';
import type { ImportRow } from '../imports/views';
import type { Chunk, ChunkWork, ImportCounts, ImportDepends } from '../imports/work';
import { previewOf } from '../imports/work';
import { financeError } from '../module';
import {
  byDay,
  type Held,
  isReferenced,
  type Line,
  meets,
  ownLineHash,
  type Relation,
  relation,
  type Span,
  sharedLines,
  storedOn,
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

const where = (s: CamtStatement) => placeAt`statement ${s.statementRef}`;

/** The statements in the order they are stored and checked: per account, by their days. */
function ordered(file: CamtFile): CamtStatement[] {
  return [...file.statements].sort(
    (a, b) =>
      (a.iban ?? '').localeCompare(b.iban ?? '') ||
      (a.fromDate ?? '').localeCompare(b.fromDate ?? '') ||
      (a.toDate ?? '').localeCompare(b.toDate ?? ''),
  );
}

type StatementHead = Omit<Extract<ChunkWork, { type: 'bank' }>['statements'][number], 'first'>;
type Besides = NonNullable<StatementHead['besides']>;

/** A statement's days and balances, when it says them all (one that doesn't is refused for it). */
function spanOf(s: CamtStatement): Span | null {
  if (!s.fromDate || !s.toDate || s.openingBalance === null || s.closingBalance === null) return null;
  return {
    ref: s.statementRef,
    fromDate: s.fromDate,
    toDate: s.toDate,
    opening: s.openingBalance,
    closing: s.closingBalance,
  };
}

/** A statement's line as deciding a repeat needs it. */
function lineOf(s: CamtStatement, e: CamtEntry): Line {
  return {
    day: e.bookingDate ?? '',
    key: lineKey(s.iban, e.currency, e),
    occurrence: e.occurrence,
    amount: e.amount,
    referenced: isReferenced({ bankRef: e.bankReference, endToEndId: e.endToEndId }),
  };
}

/**
 * How statement `n` stands to the statements whose lines `held` has, on the days of its `lines`: from their spans and
 * the money of the lines both have that day. Each answer on a day where one ends and the other starts goes into
 * `besides` (when it is one), as its chunk takes it.
 */
function relating(
  n: Span | null,
  lines: readonly Line[],
  held: readonly Held[],
  spans: ReadonlyMap<string, Span>,
  besides?: Besides,
): (statement: string, day: string) => Relation {
  const mine = byDay(lines);
  const theirs = new Map<string, Held[]>();
  for (const h of held) {
    const key = JSON.stringify([h.statement, h.day]);
    theirs.set(key, [...(theirs.get(key) ?? []), h]);
  }
  const known = new Map<string, Relation>();
  return (statement, day) => {
    const key = JSON.stringify([statement, day]);
    const q = spans.get(statement);
    // A statement missing its days or balances is refused for that already; its lines are taken as they read.
    if (!n || !q) return 'same';
    if (!meets(n, q, day)) return 'same';
    const said = known.get(key);
    if (said) return said;
    const r = relation(n, q, day, sharedLines(mine.get(day) ?? [], theirs.get(key) ?? []), [
      ...spans.values(),
    ]);
    known.set(key, r);
    if (r !== 'unclear') besides?.push({ ref: statement, day, apart: r === 'apart' });
    return r;
  };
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

/**
 * Whether a statement stored under a reference is this one. With its fingerprint kept, only the same fingerprint is.
 * One stored before fingerprints were kept is compared on its figures (days, currency, balances, its lines counted and
 * added up), and only where `legacyLines` says its lines are this one's too: each one stored on the account, or the
 * statement came from this very file (the same bytes say the same).
 */
function sameStatement(known: StoredStatement, head: StatementHead | null, legacyLines: boolean): boolean {
  if (!head) return false;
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

/** What a statement file would store, and the bank accounts it read (what running it needs unchanged). */
export interface CamtPreview {
  preview: ImportPreview;
  bankAccounts: BankAccountBasis[];
  /** Per statement in `ordered` order, how it stands to others on the days one ends and the other starts. */
  besides: Besides[];
}

/**
 * What a statement file would store for an administration, and what keeps it from running. `documentId` is the file's
 * own document: a statement it stored part of before (an import that stopped) is this file's to finish.
 */
export async function previewCamt(
  db: Db,
  burrowId: string,
  adminId: string,
  documentId: string,
  bytes: Uint8Array,
): Promise<CamtPreview> {
  const read = readCamt(bytes);
  if (!read.file) return { preview: previewOf({ problems: read.problems }), bankAccounts: [], besides: [] };
  const problems: ImportProblem[] = [];
  const statements = ordered(read.file);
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
  // Per bank account, the last day and closing balance of each of the file's statements checked so far.
  const endedInFile = new Map<string, { toDate: string; closing: number }[]>();
  // Whether the file's first statement follows on from the one stored before it (null: none before, or not known).
  let followsOn: boolean | null = null;
  // Per account (by IBAN), the movements the file's statements checked so far brought, and their spans: a line two of
  // its statements hold (a statement it holds twice, an overlapping export) is one movement of the account, said as a
  // repeat and counted new at most once.
  const inFile = new Map<string, { held: Held[]; spans: Map<string, Span> }>();
  // Per account (by id), the lines the file's statements checked so far would store, as stored lines to later ones.
  const toStore = new Map<string, { held: Held[]; spans: Map<string, Span> }>();
  const besides: Besides[] = [];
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
  const copies = fileCopies(statements);
  for (const [index, s] of statements.entries()) {
    besides.push([]);
    lines += s.entries.length;
    const at = where(s);
    const span = spanOf(s);
    const own = s.entries.map((e) => lineOf(s, e));
    const lineAt = (e: CamtEntry) => placeAt`statement ${s.statementRef} line ${e.position}`;
    const file = inFile.get(s.iban ?? '') ?? { held: [], spans: new Map<string, Span>() };
    inFile.set(s.iban ?? '', file);
    // A copy of a statement the file holds before is that statement again, every line of it.
    const inFileVerdicts: Verdict[] =
      copies[index] === 'repeat'
        ? own.map(() => 'repeat')
        : verdicts(own, file.held, relating(span, own, file.held, file.spans));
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
    const known = await storedStatement(db, account.id, s.statementRef);
    // The same statement again: its lines still missing go in (an import that stopped goes on), the rest are skipped.
    // Another one under its reference is a correction the owner looks at.
    const linesThere = there.length === new Set(hashes).size;
    if (known && !sameStatement(known, head, linesThere || known.documentId === documentId)) {
      problems.push({ code: 'duplicate', at, blocking: true });
      continue;
    }
    // Which of its lines another statement brought already, stored or earlier in this file, and which are new.
    const pending = toStore.get(account.id) ?? { held: [], spans: new Map<string, Span>() };
    toStore.set(account.id, pending);
    const onItsDays = await storedOn(
      db,
      account,
      own.map((l) => l.day),
    );
    // Its own lines, stored by an earlier run of an import of it: under the hash it says, or the one it was given.
    const mine = new Set(onItsDays.lines.filter((l) => l.statementId === known?.id).map((l) => l.lineHash));
    const held = [...onItsDays.lines.filter((l) => l.statementId !== known?.id), ...pending.held];
    const spans = new Map([...onItsDays.spans, ...pending.spans]);
    const left = s.entries.flatMap((e, i) =>
      mine.has(e.lineHash) || mine.has(ownLineHash(e.lineHash, s.statementRef)) ? [] : [i],
    );
    const decided = verdicts(
      left.map((i) => own[i] as Line),
      held,
      relating(span, own, held, spans, besides[index]),
    );
    for (const [n, i] of left.entries()) {
      const e = s.entries[i] as CamtEntry;
      if (decided[n] === 'unclear') say({ code: 'unclear_repeat', at: lineAt(e), blocking: true });
      if (decided[n] !== 'new') continue;
      fresh++;
      pending.held.push({ ...(own[i] as Line), statement: s.statementRef });
    }
    if (span) pending.spans.set(s.statementRef, span);
    if (known) continue;
    // The statement before it is the one that ends last before its first day, of the file's and of those stored for
    // the account: a statement it overlaps isn't before it, wherever the file has it (an overlapping export that starts
    // on a day another statement covers follows on from the one before both).
    let before: { toDate: string; closing: number } | undefined;
    if (s.fromDate) {
      for (const ended of endedInFile.get(account.id) ?? [])
        if (ended.toDate < s.fromDate && (!before || ended.toDate >= before.toDate)) before = ended;
      const [last] = await db
        .select({ toDate: financeBankStatements.toDate, closing: financeBankStatements.closingBalance })
        .from(financeBankStatements)
        .where(
          and(
            eq(financeBankStatements.bankAccountId, account.id),
            lt(financeBankStatements.toDate, s.fromDate),
            ne(financeBankStatements.statementRef, s.statementRef),
          ),
        )
        .orderBy(desc(financeBankStatements.toDate), desc(financeBankStatements.createdAt))
        .limit(1);
      if (last && (!before || last.toDate > before.toDate)) before = last;
    }
    if (index === 0 && before !== undefined && s.openingBalance !== null)
      followsOn = before.closing === s.openingBalance;
    if (before !== undefined && s.openingBalance !== null && before.closing !== s.openingBalance)
      problems.push({
        code: 'balance_mismatch',
        at: placeAt`statement ${s.statementRef} opening`,
        blocking: false,
      });
    if (s.toDate && s.closingBalance !== null)
      endedInFile.set(account.id, [
        ...(endedInFile.get(account.id) ?? []),
        { toDate: s.toDate, closing: s.closingBalance },
      ]);
  }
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
  const first = statements[0];
  const account = first?.iban ? byIban.get(first.iban) : undefined;
  const bank =
    first && account && account.adminId === adminId && statements.every((s) => s.iban === first.iban)
      ? accountFigures(statements, totals, {
          iban: account.iban,
          linesIn,
          linesOut: movements.length - linesIn,
          followsOn,
        })
      : null;
  return {
    preview: previewOf({
      from: days[0] ?? null,
      to: days.at(-1) ?? null,
      counts: {
        statements: statements.length,
        bankLines: lines,
        bankLinesNew: fresh,
        bankLinesRepeated: repeated,
      },
      totals,
      problems,
      bank,
    }),
    bankAccounts: accounts
      .filter((a) => a.adminId === adminId)
      .map((a) => ({ iban: a.iban, id: a.id, accountId: a.accountId, currency: a.currency }))
      .sort((a, b) => a.iban.localeCompare(b.iban)),
    besides,
  };
}

/**
 * One account's statements as the preview shows them: the opening balance of the one that starts first and the closing
 * balance of the one that ends last (an extract inside a longer statement neither opens nor closes the file), and
 * whether they add up: every statement on its own, and the opening plus the money in less the money out (each repeat
 * once) is the closing. Null when either balance is missing. `statements` are in `ordered` order.
 */
export function accountFigures(
  statements: readonly CamtStatement[],
  totals: ImportPreview['totals'],
  rest: Pick<NonNullable<ImportPreview['bank']>, 'iban' | 'linesIn' | 'linesOut' | 'followsOn'>,
): NonNullable<ImportPreview['bank']> | null {
  const first = statements[0];
  const last = statements.reduce<CamtStatement | undefined>(
    (latest, s) => (!latest || (s.toDate ?? '') >= (latest.toDate ?? '') ? s : latest),
    undefined,
  );
  if (first?.openingBalance == null || last?.closingBalance == null) return null;
  let reconciles = false;
  try {
    reconciles =
      totals.currency !== null &&
      sumMinor([first.openingBalance, totals.debit, -totals.credit]) === last.closingBalance;
  } catch (error) {
    if (!(error instanceof MoneyRangeError)) throw error;
  }
  return {
    ...rest,
    opening: first.openingBalance,
    closing: last.closingBalance,
    addsUp: reconciles && statements.every((s) => s.balanced === true),
  };
}

/**
 * Per statement in `ordered` order, whether the file holds it before already under the same account and reference:
 * `repeat` for the same statement again (the same fingerprint), `other` for another one, null for the first.
 */
function fileCopies(statements: readonly CamtStatement[]): ('repeat' | 'other' | null)[] {
  const first = new Map<string, string>();
  return statements.map((s) => {
    const key = JSON.stringify([s.iban, s.statementRef]);
    const fingerprint = statementFingerprint(s);
    if (!first.has(key)) {
      first.set(key, fingerprint);
      return null;
    }
    return first.get(key) === fingerprint ? 'repeat' : 'other';
  });
}

/**
 * The file's statements and lines in chunks of at most `size` lines; a statement's head rides with its lines. A copy
 * of a statement the file holds before it rides as a repeat, so its lines count as there already and never go in twice.
 * `besides` is what the preview found of how each statement stands to others (`CamtPreview`).
 */
export function camtChunks(file: CamtFile, size: number, besides: readonly Besides[] = []): Chunk[] {
  const chunks: Chunk[] = [];
  let statements: Extract<ChunkWork, { type: 'bank' }>['statements'] = [];
  let lines: Extract<ChunkWork, { type: 'bank' }>['lines'] = [];
  const close = () => {
    chunks.push({ work: { type: 'bank', statements, lines }, rows: lines.length });
    statements = [];
    lines = [];
  };
  const all = ordered(file);
  const copies = fileCopies(all);
  for (const [index, s] of all.entries()) {
    // The preview refused a statement whose lines can't be added up exactly, so every head here has its sum.
    const found = besides[index] ?? [];
    const head: StatementHead = {
      ...(statementHead(s) as StatementHead),
      ...(copies[index] === 'repeat' ? { repeat: true } : {}),
      ...(found.length > 0 ? { besides: found } : {}),
    };
    statements.push({ ...head, first: true });
    for (const e of s.entries) {
      if (lines.length >= size) {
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
        position: e.position,
      });
    }
  }
  if (statements.length > 0 || lines.length > 0) close();
  return chunks;
}

/** The bank account a statement's IBAN names, refused unless it is kept in the statement's currency. */
async function accountAsPreviewed(tx: Tx, imp: ImportRow, head: StatementHead) {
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
  imp: ImportRow,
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
    // its fingerprint was kept, it gets it now (the same bytes say the same).
    if (known.fingerprint === null)
      await tx
        .update(financeBankStatements)
        .set({ fingerprint: head.fingerprint })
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

/**
 * Stores a chunk of statements and lines (inside the chunk's command), one statement after the other so each sees the
 * lines the one before it brought; new lines go to booking after the commit. A line is skipped when it is there
 * already: under its own statement (an earlier run of an import of it), or another statement's that is the same
 * movement (`repeats.ts`, with what the preview found of the statements' balances). One that can't be told is refused.
 */
export async function applyBankChunk(
  tx: Tx,
  ctx: ApplyContext,
  imp: ImportRow,
  work: Extract<ChunkWork, { type: 'bank' }>,
): Promise<Partial<ImportCounts>> {
  const counts = { statements: 0, statementsSkipped: 0, bankLines: 0, bankLinesSkipped: 0 };
  const insertedIds: string[] = [];
  for (const [index, head] of work.statements.entries()) {
    const lines = work.lines.filter((l) => l.statement === index);
    const target = await statementTarget(tx, ctx, imp, head, counts);
    if (!target) {
      counts.bankLinesSkipped += lines.length;
      continue;
    }
    const stored = await storedOn(
      tx,
      target.account,
      lines.map((l) => l.bookingDate),
    );
    const mine = new Set(
      stored.lines.filter((l) => l.statementId === target.statementId).map((l) => l.lineHash),
    );
    const taken = new Set(stored.lines.map((l) => l.lineHash));
    const left = lines.filter((l) => {
      if (!mine.has(l.lineHash) && !mine.has(ownLineHash(l.lineHash, head.ref))) return true;
      // Stored by an earlier run of this import: what it brought in. Under the same statement from another file: there.
      counts[target.own ? 'bankLines' : 'bankLinesSkipped']++;
      return false;
    });
    const span: Span = {
      ref: head.ref,
      fromDate: head.fromDate,
      toDate: head.toDate,
      opening: head.openingBalance,
      closing: head.closingBalance,
    };
    // How the statement stands to another on a day one ends and the other starts is what the preview found from their
    // balances (the chunk holds only some of its lines); another statement it didn't see there can't be told.
    const relate = (statement: string, day: string): Relation => {
      const q = stored.spans.get(statement);
      if (!q) return 'unclear';
      if (!meets(span, q, day)) return 'same';
      const found = head.besides?.find((b) => b.ref === statement && b.day === day);
      return found ? (found.apart ? 'apart' : 'same') : 'unclear';
    };
    const decided = verdicts(
      left.map((l) => lineIn(head.iban, l)),
      stored.lines.filter((l) => l.statementId !== target.statementId),
      relate,
    );
    const rows: { l: BankLineIn; lineHash: string }[] = [];
    for (const [i, l] of left.entries()) {
      if (decided[i] === 'unclear')
        throw financeError(
          'import_problems',
          'A bank line may be one imported before, and that can’t be told.',
          {
            problems: [
              {
                code: 'unclear_repeat',
                at: l.position
                  ? placeAt`statement ${head.ref} line ${l.position}`
                  : placeAt`statement ${head.ref}`,
                blocking: true,
              },
            ],
          },
        );
      if (decided[i] === 'repeat') {
        counts.bankLinesSkipped++;
        continue;
      }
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
                lineHash,
                status: 'new' as const,
                createdAt: ctx.now,
                updatedAt: ctx.now,
              })),
            )
            .onConflictDoNothing({ target: [financeBankLines.bankAccountId, financeBankLines.lineHash] })
            .returning({ id: financeBankLines.id });
    counts.bankLines += inserted.length;
    counts.bankLinesSkipped += rows.length - inserted.length;
    insertedIds.push(...inserted.map((r) => r.id));
  }
  if (insertedIds.length > 0)
    emitFinanceHook(ctx, 'bankLinesStored', { burrowId: ctx.burrow.id, bankLineIds: insertedIds });
  return counts;
}

/** A chunk's line as deciding a repeat needs it. */
function lineIn(iban: string, l: BankLineIn): Line {
  return {
    day: l.bookingDate,
    key: lineKey(iban, l.currency, { ...l, bankReference: l.bankRef }),
    occurrence: l.occurrence,
    amount: l.amount,
    referenced: isReferenced(l),
  };
}
