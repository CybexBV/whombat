/**
 * Bank statements from a CAMT.053 file (docs/architecture/finance.md, Imports): each statement belongs to the
 * administration's bank account with its IBAN, and is stored once with its lines.
 *
 * - The preview checks every statement: its IBAN is one of the administration's bank accounts (another
 *   administration's, or none, keeps the import from running), every amount is in the account's currency with that
 *   currency's decimals, its lines are booked on its own days, the opening balance plus the lines gives the closing
 *   balance, and it follows on from the statement before it (a gap is only said).
 * - A statement already there from another file (same account and reference) is skipped with its lines when it says
 *   the same (days, balances, currency and lines); one that says something else under that reference is a corrected
 *   statement, which keeps the import from running, in the preview and again when its chunk is stored. A line already
 *   there (same account and line hash, so the same line in an overlapping statement) is skipped too. Importing the
 *   same statements again stores nothing.
 * - After each chunk, the new lines go to booking (`bankLinesStored`), which matches them with open items.
 */

import type { ImportPreview, ImportProblem } from '@whombat/core';
import { newId } from '@whombat/core';
import { MoneyRangeError, sumMinor } from '@whombat/core/finance';
import { and, desc, eq, inArray, lt, ne } from 'drizzle-orm';
import type { ApplyContext } from '../../commit/types';
import type { Db, Tx } from '../../db/client';
import { financeBankAccounts, financeBankLines, financeBankStatements } from '../../db/schema/index';
import { CamtError, type CamtFile, type CamtStatement, parseCamt053 } from '../formats/camt053';
import { emitFinanceHook } from '../hooks';
import type { ImportRow } from '../imports/views';
import type { Chunk, ChunkWork, ImportCounts } from '../imports/work';
import { previewOf } from '../imports/work';
import { financeError } from '../module';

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

const where = (s: CamtStatement) => `statement ${s.statementRef}`.slice(0, 80);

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
    })
    .from(t)
    .where(and(eq(t.bankAccountId, bankAccountId), eq(t.statementRef, ref)));
  return row ?? null;
}

/**
 * Whether a statement stored under a reference says what this one says: the same days, currency and balances, and
 * the same lines (as many, adding up to the same, and, where the caller knows, each one stored on the account). A
 * statement stored before its lines were counted is compared on the rest.
 */
function sameStatement(known: StoredStatement, head: StatementHead | null, linesThere = true): boolean {
  if (!head || !linesThere) return false;
  return (
    known.fromDate === head.fromDate &&
    known.toDate === head.toDate &&
    known.currency === head.currency &&
    known.openingBalance === head.openingBalance &&
    known.closingBalance === head.closingBalance &&
    (known.linesInFile === null || known.linesInFile === head.linesInFile) &&
    (known.linesTotal === null || known.linesTotal === head.linesTotal)
  );
}

/** What a statement file would store for an administration, and what keeps it from running. */
export async function previewCamt(
  db: Db,
  burrowId: string,
  adminId: string,
  bytes: Uint8Array,
): Promise<ImportPreview> {
  const read = readCamt(bytes);
  if (!read.file) return previewOf({ problems: read.problems });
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
  let linesIn = 0;
  const closingBefore = new Map<string, number>();
  // Whether the file's first statement follows on from the one stored before it (null: none before, or not known).
  let followsOn: boolean | null = null;
  for (const [index, s] of statements.entries()) {
    lines += s.entries.length;
    linesIn += s.entries.filter((e) => e.amount >= 0).length;
    const at = where(s);
    for (const p of s.problems) problems.push({ code: p.code, at: p.at, blocking: true });
    for (const [i, e] of s.entries.entries())
      if (!e.bookingDate)
        problems.push({ code: 'missing_field', at: `${at} line ${i + 1}`.slice(0, 80), blocking: true });
    if (s.balanced === false) problems.push({ code: 'balance_mismatch', at, blocking: true });
    const head = statementHead(s);
    if (!head) problems.push({ code: 'too_large', at, blocking: true });
    if (s.openingBalance === null || s.closingBalance === null || !s.fromDate || !s.toDate || !s.currency)
      problems.push({ code: 'missing_field', at, blocking: true });
    const account = s.iban ? byIban.get(s.iban) : undefined;
    if (!account) {
      problems.push({ code: 'unknown_account', at, blocking: true });
      fresh += s.entries.length;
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
    if (known) {
      // The same statement again is skipped; another one under its reference is a correction the owner looks at.
      if (!sameStatement(known, head, there.length === new Set(hashes).size))
        problems.push({ code: 'duplicate', at, blocking: true });
      continue;
    }
    fresh += hashes.length - there.length;
    // The statement before it: earlier in this file, else the last one stored for the account that ends before its
    // first day (an overlapping export that starts on a day a stored statement covers follows on from the one before).
    let before = closingBefore.get(account.id);
    if (before === undefined && s.fromDate) {
      const [last] = await db
        .select({ closing: financeBankStatements.closingBalance })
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
      before = last?.closing;
    }
    if (index === 0 && before !== undefined && s.openingBalance !== null)
      followsOn = before === s.openingBalance;
    if (before !== undefined && s.openingBalance !== null && before !== s.openingBalance)
      problems.push({ code: 'balance_mismatch', at: `${at} opening`.slice(0, 80), blocking: false });
    if (s.closingBalance !== null) closingBefore.set(account.id, s.closingBalance);
  }
  // Money in and out over the file's lines, added up exactly; a file in several currencies has no one total to show.
  const currencies = new Set(statements.map((s) => s.currency));
  let totals = { debit: 0, credit: 0 };
  if (currencies.size === 1) {
    const amounts = statements.flatMap((s) => s.entries.map((e) => e.amount));
    try {
      totals = {
        debit: sumMinor(amounts.filter((a) => a >= 0)),
        credit: -sumMinor(amounts.filter((a) => a < 0)),
      };
    } catch (error) {
      if (!(error instanceof MoneyRangeError)) throw error;
      problems.push({ code: 'too_large', at: 'lines', blocking: true });
    }
  }
  const days = statements
    .flatMap((s) => [s.fromDate, s.toDate])
    .filter((d): d is string => !!d)
    .sort();
  // The figures of one account's statements, as the preview shows them; a file for several accounts shows counts only.
  const first = statements[0];
  const last = statements.at(-1);
  const account = first?.iban ? byIban.get(first.iban) : undefined;
  const bank =
    first && last && account && account.adminId === adminId && statements.every((s) => s.iban === first.iban)
      ? first.openingBalance !== null && last.closingBalance !== null
        ? {
            iban: account.iban,
            opening: first.openingBalance,
            closing: last.closingBalance,
            linesIn,
            linesOut: lines - linesIn,
            followsOn,
            addsUp: statements.every((s) => s.balanced === true),
          }
        : null
      : null;
  return previewOf({
    from: days[0] ?? null,
    to: days.at(-1) ?? null,
    counts: { statements: statements.length, bankLines: lines, bankLinesNew: fresh },
    totals,
    problems,
    bank,
  });
}

/** The file's statements and lines in chunks of at most `size` lines; a statement's head rides with its lines. */
export function camtChunks(file: CamtFile, size: number): Chunk[] {
  const chunks: Chunk[] = [];
  let statements: Extract<ChunkWork, { type: 'bank' }>['statements'] = [];
  let lines: Extract<ChunkWork, { type: 'bank' }>['lines'] = [];
  const close = () => {
    chunks.push({ work: { type: 'bank', statements, lines }, rows: lines.length });
    statements = [];
    lines = [];
  };
  for (const s of ordered(file)) {
    // The preview refused a statement whose lines can't be added up exactly, so every head here has its sum.
    const head = statementHead(s) as StatementHead;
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
      });
    }
  }
  if (statements.length > 0 || lines.length > 0) close();
  return chunks;
}

/** Stores a chunk of statements and lines (inside the chunk's command); new lines go to booking after the commit. */
export async function applyBankChunk(
  tx: Tx,
  ctx: ApplyContext,
  imp: ImportRow,
  work: Extract<ChunkWork, { type: 'bank' }>,
): Promise<Partial<ImportCounts>> {
  const counts = { statements: 0, statementsSkipped: 0, bankLines: 0, bankLinesSkipped: 0 };
  // Per statement head: where its lines go, or null when the statement came in with another file.
  const targets: ({ statementId: string; bankAccountId: string } | null)[] = [];
  for (const head of work.statements) {
    const [account] = await tx
      .select()
      .from(financeBankAccounts)
      .where(and(eq(financeBankAccounts.adminId, imp.adminId), eq(financeBankAccounts.iban, head.iban)));
    if (!account)
      throw financeError(
        'import_problems',
        'A statement belongs to a bank account this administration doesn’t have.',
        {
          problems: [{ code: 'unknown_account', at: `statement ${head.ref}`.slice(0, 80), blocking: true }],
        },
      );
    const known = await storedStatement(tx, account.id, head.ref);
    // A corrected statement under a reference stored before is refused here too: the preview may be older than it.
    if (known && !sameStatement(known, head))
      throw financeError(
        'import_problems',
        'A statement with this reference was imported before with other figures.',
        {
          problems: [{ code: 'duplicate', at: `statement ${head.ref}`.slice(0, 80), blocking: true }],
        },
      );
    // A statement this import's file stored in an earlier chunk takes the rest of its lines; one from another file
    // was imported before, and its lines with it.
    if (known && known.documentId !== imp.documentId) {
      if (head.first) counts.statementsSkipped++;
      targets.push(null);
      continue;
    }
    if (known) {
      targets.push({ statementId: known.id, bankAccountId: account.id });
      continue;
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
      createdAt: ctx.now,
    });
    counts.statements++;
    targets.push({ statementId: id, bankAccountId: account.id });
  }
  const rows = work.lines.flatMap((l) => {
    const target = targets[l.statement] ?? null;
    if (!target) {
      counts.bankLinesSkipped++;
      return [];
    }
    return [{ l, ...target }];
  });
  const inserted =
    rows.length === 0
      ? []
      : await tx
          .insert(financeBankLines)
          .values(
            rows.map(({ l, statementId, bankAccountId }) => ({
              id: newId('financeBankLine'),
              burrowId: ctx.burrow.id,
              statementId,
              bankAccountId,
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
              lineHash: l.lineHash,
              status: 'new' as const,
              createdAt: ctx.now,
              updatedAt: ctx.now,
            })),
          )
          .onConflictDoNothing({ target: [financeBankLines.bankAccountId, financeBankLines.lineHash] })
          .returning({ id: financeBankLines.id });
  counts.bankLines = inserted.length;
  counts.bankLinesSkipped += rows.length - inserted.length;
  if (inserted.length > 0)
    emitFinanceHook(ctx, 'bankLinesStored', {
      burrowId: ctx.burrow.id,
      bankLineIds: inserted.map((r) => r.id),
    });
  return counts;
}
