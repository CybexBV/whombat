/**
 * Whombat's own journal as the ledger of record (`ledger/port.ts`, docs/architecture/finance.md): a posting writes a
 * `finance_postings` row, one `finance_entries` row numbered next in its administration (gapless: the number is the
 * highest plus one under the administration's lock, so a rolled-back posting leaves no hole) and its `finance_lines`,
 * in the command's transaction. A reversal is a new entry with every line's sides swapped, linked to the entry it
 * reverses (`reverses_entry_id`; the reversed entry finds it through the same column). Nothing is ever changed or
 * removed: the database refuses it (migration `0062_finance`).
 */
import { type FinanceErrorCode, newId, type ProposalLine } from '@whombat/core';
import { and, eq, sql } from 'drizzle-orm';
import type { ApplyContext } from '../../commit/types';
import type { Tx } from '../../db/client';
import {
  financeAccounts,
  financeAdministrations,
  financeEntries,
  financeLines,
  financePostings,
} from '../../db/schema/index';
import { conflict, notFound } from '../../lib/errors';
import { financeError } from '../module';
import type { LedgerPort, PostRequest, PostResult, ReverseRequest, ReverseResult } from './port';
import { problemFacts, proposalProblems } from './problems';

/** The advisory lock class of an administration's journal ("WHFL"): numbers are handed out one at a time. */
export const FINANCE_LEDGER_LOCK = 0x5748464c;

type PostingRow = typeof financePostings.$inferSelect;

async function postingByKey(tx: Tx, burrowId: string, key: string): Promise<PostingRow | null> {
  const [row] = await tx
    .select()
    .from(financePostings)
    .where(and(eq(financePostings.burrowId, burrowId), eq(financePostings.idempotencyKey, key)));
  return row ?? null;
}

/** The number the administration's next entry gets, with its journal locked until the transaction ends. */
async function nextNumber(tx: Tx, adminId: string): Promise<number> {
  await tx.execute(sql`select pg_advisory_xact_lock(${FINANCE_LEDGER_LOCK}::int, hashtext(${adminId}))`);
  const [row] = await tx
    .select({ last: sql<number>`coalesce(max(${financeEntries.number}), 0)::int` })
    .from(financeEntries)
    .where(eq(financeEntries.adminId, adminId));
  return (row?.last ?? 0) + 1;
}

async function administration(tx: Tx, burrowId: string, adminId: string) {
  const [row] = await tx
    .select({
      id: financeAdministrations.id,
      startDate: financeAdministrations.startDate,
      baseCurrency: financeAdministrations.baseCurrency,
      vatFiling: financeAdministrations.vatFiling,
    })
    .from(financeAdministrations)
    .where(and(eq(financeAdministrations.id, adminId), eq(financeAdministrations.burrowId, burrowId)));
  if (!row) throw notFound('Administration');
  return row;
}

function keyReused(): never {
  throw conflict('That key was used for something else.');
}

function refuse(problems: FinanceErrorCode, list: string[]): never {
  throw financeError(problems, 'This booking can’t be posted yet.', { problems: list });
}

/** The lines of a journal entry to write. */
interface LineDraft {
  accountId: string;
  debit: number;
  credit: number;
  line: Omit<ProposalLine, 'accountCode' | 'debit' | 'credit'>;
}

async function writeEntry(
  tx: Tx,
  ctx: ApplyContext,
  entry: {
    id: string;
    adminId: string;
    postingId: string;
    number: number;
    entryDate: string;
    kind: string;
    description: string;
    reversesEntryId: string | null;
    /** A reversal's reason, as the owner gave it. */
    reason?: string | null;
    importId: string | null;
  },
  lines: readonly LineDraft[],
): Promise<void> {
  await tx.insert(financeEntries).values({
    id: entry.id,
    burrowId: ctx.burrow.id,
    adminId: entry.adminId,
    postingId: entry.postingId,
    number: entry.number,
    entryDate: entry.entryDate,
    kind: entry.kind,
    description: entry.description,
    reversesEntryId: entry.reversesEntryId,
    reason: entry.reason ?? null,
    importId: entry.importId,
    lineCount: lines.length,
    at: ctx.now,
    by: ctx.actor.id,
  });
  await tx.insert(financeLines).values(
    lines.map((l, i) => ({
      id: newId('financeLine'),
      burrowId: ctx.burrow.id,
      entryId: entry.id,
      adminId: entry.adminId,
      lineNo: i + 1,
      accountId: l.accountId,
      debit: l.debit,
      credit: l.credit,
      description: l.line.description,
      vatCode: l.line.vatCode,
      vatRate: l.line.vatRate,
      vatBase: l.line.vatBase,
      sourceCurrency: l.line.sourceCurrency,
      sourceAmount: l.line.sourceAmount,
      fxRate: l.line.fxRate,
      fxSource: l.line.fxSource,
      counterpartyId: l.line.counterpartyId,
      itemRef: l.line.itemRef,
      documentId: l.line.documentId,
      bankLineId: l.line.bankLineId,
    })),
  );
}

export const whombatLedger: LedgerPort = {
  kind: 'whombat',

  async post(tx: Tx, ctx: ApplyContext, request: PostRequest): Promise<PostResult> {
    const burrowId = ctx.burrow.id;
    const earlier = await postingByKey(tx, burrowId, request.idempotencyKey);
    if (earlier) {
      if (earlier.proposalId !== request.proposalId || earlier.status !== 'succeeded' || !earlier.ledgerRef)
        keyReused();
      const [entry] = await tx
        .select({ id: financeEntries.id, number: financeEntries.number })
        .from(financeEntries)
        .where(eq(financeEntries.id, earlier.ledgerRef));
      if (!entry) keyReused();
      return { postingId: earlier.id, entryId: entry.id, entryNumber: entry.number, replay: true };
    }
    const admin = await administration(tx, burrowId, request.administrationId);
    const facts = await problemFacts(
      tx,
      admin,
      request.entryDate,
      request.lines.map((l) => l.accountCode),
      request.dossierId ?? null,
    );
    const problems = proposalProblems(request.lines, facts, request);
    if (problems.length > 0) refuse('proposal_problems', problems);
    const number = await nextNumber(tx, admin.id);
    const postingId = newId('financePosting');
    const entryId = newId('financeEntry');
    await tx.insert(financePostings).values({
      id: postingId,
      burrowId,
      adminId: admin.id,
      proposalId: request.proposalId,
      proposalVersion: request.proposalVersion,
      ledgerKind: 'whombat',
      ledgerRef: entryId,
      status: 'succeeded',
      idempotencyKey: request.idempotencyKey,
      receipt: { entryId, number },
      at: ctx.now,
    });
    await writeEntry(
      tx,
      ctx,
      {
        id: entryId,
        adminId: admin.id,
        postingId,
        number,
        entryDate: request.entryDate,
        kind: request.kind,
        description: request.description,
        reversesEntryId: null,
        importId: request.importId ?? null,
      },
      request.lines.map((l) => {
        const { accountCode, debit, credit, ...line } = l;
        return { accountId: facts.accounts.get(accountCode)?.id as string, debit, credit, line };
      }),
    );
    return { postingId, entryId, entryNumber: number, replay: false };
  },

  async reverse(tx: Tx, ctx: ApplyContext, request: ReverseRequest): Promise<ReverseResult> {
    const burrowId = ctx.burrow.id;
    const earlier = await postingByKey(tx, burrowId, request.idempotencyKey);
    if (earlier) {
      const receipt = earlier.receipt as { reverses?: string };
      if (receipt.reverses !== request.entryId || earlier.status !== 'succeeded' || !earlier.ledgerRef)
        keyReused();
      const [entry] = await tx
        .select({ id: financeEntries.id, number: financeEntries.number })
        .from(financeEntries)
        .where(eq(financeEntries.id, earlier.ledgerRef));
      if (!entry) keyReused();
      return {
        postingId: earlier.id,
        entryId: entry.id,
        entryNumber: entry.number,
        reversedEntryId: request.entryId,
        replay: true,
      };
    }
    const admin = await administration(tx, burrowId, request.administrationId);
    const [original] = await tx
      .select()
      .from(financeEntries)
      .where(and(eq(financeEntries.id, request.entryId), eq(financeEntries.adminId, admin.id)));
    if (!original) throw notFound('Entry');
    // Undoing a reversal would make an entry that is neither the original nor its undoing, and the open item it
    // touched would lose track of what it first came to: the original is booked again as a new entry instead.
    if (original.reversesEntryId)
      throw conflict('A reversal can’t be reversed. Book the original again instead.');
    const [already] = await tx
      .select({ id: financeEntries.id })
      .from(financeEntries)
      .where(eq(financeEntries.reversesEntryId, original.id));
    if (already) throw conflict('That entry is reversed already.');
    const lines = await tx
      .select({ row: financeLines, code: financeAccounts.code })
      .from(financeLines)
      .innerJoin(financeAccounts, eq(financeAccounts.id, financeLines.accountId))
      .where(eq(financeLines.entryId, original.id))
      .orderBy(financeLines.lineNo);
    const mirrored = lines.map(({ row, code }) => ({
      accountCode: code,
      accountId: row.accountId,
      // Both sides swap, so every sum over the journal by side cancels the original exactly, open items included. The
      // amounts kept beside a line (its VAT base, its foreign amount) are read with the line's side, as on any other
      // line, so they stay as the original has them.
      debit: row.credit,
      credit: row.debit,
      line: {
        description: row.description,
        vatCode: row.vatCode,
        vatRate: row.vatRate,
        vatBase: row.vatBase,
        sourceCurrency: row.sourceCurrency,
        sourceAmount: row.sourceAmount,
        fxRate: row.fxRate,
        fxSource: row.fxSource,
        counterpartyId: row.counterpartyId,
        itemRef: row.itemRef,
        documentId: row.documentId,
        bankLineId: row.bankLineId,
      } as LineDraft['line'],
    }));
    const facts = await problemFacts(
      tx,
      admin,
      request.entryDate,
      mirrored.map((l) => l.accountCode),
    );
    const problems = proposalProblems(
      mirrored.map((l) => ({ ...l, vatCode: null })),
      facts,
    );
    if (problems.length > 0) refuse('proposal_problems', problems);
    const number = await nextNumber(tx, admin.id);
    const postingId = newId('financePosting');
    const entryId = newId('financeEntry');
    await tx.insert(financePostings).values({
      id: postingId,
      burrowId,
      adminId: admin.id,
      proposalId: null,
      proposalVersion: null,
      ledgerKind: 'whombat',
      ledgerRef: entryId,
      status: 'succeeded',
      idempotencyKey: request.idempotencyKey,
      receipt: { entryId, number, reverses: original.id },
      at: ctx.now,
    });
    await writeEntry(
      tx,
      ctx,
      {
        id: entryId,
        adminId: admin.id,
        postingId,
        number,
        entryDate: request.entryDate,
        kind: original.kind,
        // What it undoes, as that entry says it; the apps say “Reverses N” from `reverses_entry_id` and show the
        // person's reason beside it.
        description: original.description,
        reversesEntryId: original.id,
        reason: request.reason.slice(0, 300),
        importId: null,
      },
      mirrored,
    );
    return { postingId, entryId, entryNumber: number, reversedEntryId: original.id, replay: false };
  },
};

/** The ledger an administration posts to. */
export function ledgerFor(ledgerOfRecord: { kind: 'whombat' }): LedgerPort {
  switch (ledgerOfRecord.kind) {
    case 'whombat':
      return whombatLedger;
  }
}
