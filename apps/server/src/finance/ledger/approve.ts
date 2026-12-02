/**
 * Approving a booking proposal posts it, in one command (docs/architecture/finance.md): the proposal is frozen as
 * approved (`approved_snapshot`, the approver, the time), posted to the administration's ledger of record with the
 * approval's idempotency key, and marked posted with its entry. Pressing again with the same key answers the first
 * result and writes nothing; a stale version is refused with the proposal as it is now. Reversing a posted entry is the
 * only way to undo one. Both emit their event (ids and versions only) and tell the owner's apps.
 */
import type { AccountRole, JsonObject, ProposalLine } from '@whombat/core';
import {
  canHoldBankAccount,
  convertMinor,
  currencyExponent,
  isFxRate,
  settlesPastOpen,
  signedAmount,
  sumMinor,
} from '@whombat/core/finance';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { ApplyContext } from '../../commit/types';
import type { Db, Tx } from '../../db/client';
import {
  financeAccounts,
  financeAdministrations,
  financeBankAccounts,
  financeBankLines,
  financeDossiers,
  financeLines,
  financePostings,
  financeProposals,
  financeQuestions,
} from '../../db/schema/index';
import { conflict, notFound } from '../../lib/errors';
import { creditItem } from '../booking/facts';
import { financeError, publishFinanceChanged, staleError } from '../module';
import { exactCents } from '../reports/balances';
import { type ProposalRow, toFinanceProposal } from '../views';
import { lineLinkMisfit } from './links';
import { isBankBooking, problemFacts, proposalProblems } from './problems';
import { ledgerFor } from './whombat';

export interface ApproveInput {
  proposalId: string;
  expectedVersion: number;
  idempotencyKey: string;
  /** The card or decision the approval came through, when it came through one. */
  decisionRef?: string | null;
  /** The import whose booking this is (an opening balance), kept on the entry. */
  importId?: string | null;
}

export interface ApproveResult {
  proposal: ProposalRow;
  entryId: string;
  /** The key was used before: this is the first press's result. */
  replay: boolean;
}

/** What an approval freezes: the booking exactly as it is posted. */
export interface ApprovedSnapshot {
  version: number;
  kind: string;
  entryDate: string;
  description: string;
  counterpartyId: string | null;
  invoiceNumber: string | null;
  lines: ProposalLine[];
}

async function proposalFor(tx: Tx, burrowId: string, id: string, lock: boolean): Promise<ProposalRow> {
  const q = tx
    .select()
    .from(financeProposals)
    .where(and(eq(financeProposals.id, id), eq(financeProposals.burrowId, burrowId)));
  const [row] = lock ? await q.for('update') : await q;
  if (!row) throw notFound('Proposal');
  return row;
}

/** Approves and posts a proposal (see the header). `ownerId` is the approver: only the owner approves. */
export async function approveAndPost(
  tx: Tx,
  ctx: ApplyContext,
  input: ApproveInput,
  ownerId: string,
): Promise<ApproveResult> {
  const burrowId = ctx.burrow.id;
  const [earlier] = await tx
    .select({ proposalId: financePostings.proposalId, entryId: financePostings.ledgerRef })
    .from(financePostings)
    .where(
      and(eq(financePostings.burrowId, burrowId), eq(financePostings.idempotencyKey, input.idempotencyKey)),
    );
  if (earlier) {
    if (earlier.proposalId !== input.proposalId || !earlier.entryId)
      throw conflict('That key was used for something else.');
    return {
      proposal: await proposalFor(tx, burrowId, input.proposalId, false),
      entryId: earlier.entryId,
      replay: true,
    };
  }
  const row = await proposalFor(tx, burrowId, input.proposalId, true);
  const [admin] = await tx
    .select({
      id: financeAdministrations.id,
      startDate: financeAdministrations.startDate,
      baseCurrency: financeAdministrations.baseCurrency,
      ledgerOfRecord: financeAdministrations.ledgerOfRecord,
    })
    .from(financeAdministrations)
    .where(eq(financeAdministrations.id, row.adminId));
  if (!admin) throw notFound('Administration');
  if (row.version !== input.expectedVersion) {
    const facts = await problemFacts(
      tx,
      admin,
      row.entryDate,
      row.lines.map((l) => l.accountCode),
      row.dossierId,
    );
    throw staleError(
      toFinanceProposal(row, proposalProblems(row.lines, facts, row)) as unknown as JsonObject,
    );
  }
  if (row.status !== 'draft') throw conflict('Only a draft can be approved.');
  await checkDraftFits(tx, row, admin.baseCurrency, true);
  const snapshot: ApprovedSnapshot = {
    version: row.version,
    kind: row.kind,
    entryDate: row.entryDate,
    description: row.description,
    counterpartyId: row.counterpartyId,
    invoiceNumber: row.invoiceNumber,
    lines: row.lines,
  };
  const posted = await ledgerFor(admin.ledgerOfRecord).post(tx, ctx, {
    administrationId: admin.id,
    proposalId: row.id,
    proposalVersion: row.version,
    kind: snapshot.kind,
    bankLineId: row.bankLineId,
    dossierId: row.dossierId,
    entryDate: snapshot.entryDate,
    description: snapshot.description,
    lines: snapshot.lines,
    idempotencyKey: input.idempotencyKey,
    importId: input.importId ?? null,
  });
  const [proposal] = await tx
    .update(financeProposals)
    .set({
      status: 'posted',
      version: row.version + 1,
      approvedSnapshot: snapshot as unknown as JsonObject,
      approvedAt: ctx.now,
      approvedBy: ownerId,
      decisionRef: input.decisionRef ?? null,
      entryId: posted.entryId,
      updatedAt: ctx.now,
    })
    .where(eq(financeProposals.id, row.id))
    .returning();
  if (!proposal) throw notFound('Proposal');
  await ctx.emit({
    type: 'finance.proposal_posted',
    kind: 'System',
    text: null,
    where: null,
    payload: {
      administrationId: admin.id,
      proposalId: row.id,
      version: proposal.version,
      entryId: posted.entryId,
      entryNumber: posted.entryNumber,
      lineCount: snapshot.lines.length,
    },
  });
  publishFinanceChanged(ctx, ownerId, admin.id, [
    'proposals',
    'entries',
    'reports',
    ...(row.dossierId ? (['dossiers'] as const) : []),
    ...(row.bankLineId ? (['bank'] as const) : []),
  ]);
  return { proposal, entryId: posted.entryId, replay: false };
}

const OUTDATED =
  'This draft no longer fits: its invoice or what is still open changed since. Make the draft again.';

type Reader = Db | Tx;

/**
 * Whether a draft still fits what it books: its dossier, its bank line, what is open of the items it pays, and where
 * its lines point (`draft_outdated`, `bank_line_mismatch` otherwise). Approving checks it with the dossier locked; the assistant's
 * card checks it first, so the owner is never asked a yes that would only fail.
 */
export async function checkDraftFits(
  db: Reader,
  row: ProposalRow,
  baseCurrency: string,
  lock = false,
): Promise<void> {
  await checkDossier(db, row, lock);
  await checkCreditLink(db, row);
  await checkBankLine(db, row, baseCurrency, lock);
  await checkOpenItems(db, row);
  // Its lines still point only into its business. An import's lines are Whombat's own reading of the business's file.
  if (row.madeBy !== 'import' && (await lineLinkMisfit(db, row)))
    throw financeError('draft_outdated', OUTDATED);
}

/**
 * A draft for a dossier books it only while the dossier waits on it (`proposed`) in the draft's own business:
 * otherwise the dossier moved or changed after the draft was made, and posting would book the wrong thing. Nor while a
 * question about it is open (a draft made before drafts waited for the answers): a booked dossier takes no answer, so
 * the question would stay open for good.
 */
async function checkDossier(db: Reader, row: ProposalRow, lock: boolean): Promise<void> {
  if (!row.dossierId) return;
  const read = db
    .select({ adminId: financeDossiers.adminId, status: financeDossiers.status })
    .from(financeDossiers)
    .where(eq(financeDossiers.id, row.dossierId));
  const [dossier] = lock ? await read.for('update') : await read;
  if (dossier?.adminId !== row.adminId || dossier.status !== 'proposed')
    throw financeError('draft_outdated', OUTDATED);
  const [asks] = await db
    .select({ id: financeQuestions.id })
    .from(financeQuestions)
    .where(and(eq(financeQuestions.dossierId, row.dossierId), eq(financeQuestions.status, 'open')))
    .limit(1);
  if (asks) throw financeError('not_ready', 'Answer this document’s questions first, then post its booking.');
}

/**
 * A credit note linked to its invoice reduces that invoice and no other: every line of the draft on the receivables or
 * payables account names the invoice's item. Whoever made the draft (Whombat before the link changed, the assistant or
 * the owner by hand), one that names another item, or a link that can't settle its invoice any more (paid since, moved,
 * set aside), is outdated: posting it would leave the linked invoice open and reduce another.
 */
async function checkCreditLink(db: Reader, row: ProposalRow): Promise<void> {
  if (!row.dossierId) return;
  const [dossier] = await db
    .select({
      id: financeDossiers.id,
      kind: financeDossiers.kind,
      adminId: financeDossiers.adminId,
      counterpartyId: financeDossiers.counterpartyId,
      fields: financeDossiers.fields,
      relatedDossierId: financeDossiers.relatedDossierId,
    })
    .from(financeDossiers)
    .where(eq(financeDossiers.id, row.dossierId));
  if (!dossier) return;
  const credited = await creditItem(db, dossier);
  if (credited.link === 'none') return;
  if (credited.link === 'ask') throw financeError('draft_outdated', OUTDATED);
  const withItem = row.lines.filter((l) => l.itemRef);
  if (withItem.length === 0) return;
  const items = await db
    .select({ code: financeAccounts.code })
    .from(financeAccounts)
    .where(
      and(
        eq(financeAccounts.adminId, row.adminId),
        inArray(financeAccounts.code, [...new Set(withItem.map((l) => l.accountCode))]),
        inArray(financeAccounts.role, ['receivables', 'payables']),
      ),
    );
  const onItems = new Set(items.map((a) => a.code));
  if (withItem.some((l) => onItems.has(l.accountCode) && l.itemRef !== credited.itemRef))
    throw financeError('draft_outdated', OUTDATED);
}

/**
 * A bank line's draft books the line as the statement has it. The proposal's bank line is the one link to a statement:
 * a line naming another one would leave a trail to a statement line nobody checked or marked booked. The statement line
 * is the draft's business's and still waits on this very draft (`proposed`, pointing to it), read under lock when
 * approving, so a line another draft took over, or one booked or set aside since, is never booked twice. Its lines on
 * the bank account's ledger account add up to the statement line's signed amount. In another currency their amounts in
 * that currency do, and each one's amount in the books' currency is that amount at its own rate, rounded as drafting
 * rounds it, so a draft can't book other money than the bank moved. Approving marks the statement line booked, so a
 * draft changed to another amount, or off the bank account, would mark it booked for money that never moved. The bank
 * account's ledger account is still an asset with the bank role or none, as settings first allowed it.
 */
async function checkBankLine(
  db: Reader,
  row: ProposalRow,
  baseCurrency: string,
  lock = false,
): Promise<void> {
  const mismatch = () =>
    financeError(
      'bank_line_mismatch',
      'This draft doesn’t book the bank line as the statement has it. Put the bank account’s line back, or make the draft again.',
    );
  if (row.lines.some((l) => l.bankLineId && l.bankLineId !== row.bankLineId)) throw mismatch();
  if (!row.bankLineId) return;
  const read = db
    .select({
      adminId: financeBankLines.adminId,
      status: financeBankLines.status,
      proposalId: financeBankLines.proposalId,
      amount: financeBankLines.amount,
      currency: financeBankLines.currency,
      bankAccountId: financeBankLines.bankAccountId,
    })
    .from(financeBankLines)
    .where(eq(financeBankLines.id, row.bankLineId));
  const [line] = lock ? await read.for('update') : await read;
  if (!line || line.adminId !== row.adminId || line.status !== 'proposed' || line.proposalId !== row.id)
    throw financeError('draft_outdated', OUTDATED);
  const [account] = await db
    .select({
      code: financeAccounts.code,
      type: financeAccounts.type,
      role: financeAccounts.role,
      adminId: financeBankAccounts.adminId,
    })
    .from(financeBankAccounts)
    .innerJoin(financeAccounts, eq(financeAccounts.id, financeBankAccounts.accountId))
    .where(eq(financeBankAccounts.id, line.bankAccountId));
  if (!account || account.adminId !== row.adminId) throw mismatch();
  // The bank account's ledger account as it is now: a chart edit since the statement came in can have made it something
  // other than money in the bank, and the statement line would then be booked as that.
  if (!canHoldBankAccount({ type: account.type, role: account.role as AccountRole | null }))
    throw financeError(
      'bank_line_mismatch',
      'The bank account is booked on a ledger account that isn’t a bank account any more. Choose a bank account in the chart for it first.',
    );
  const onBank = row.lines.filter((l) => l.accountCode === account.code);
  const foreign = line.currency !== baseCurrency;
  const exponents = { from: currencyExponent(line.currency), to: currencyExponent(baseCurrency) };
  const amounts = onBank.map((l) => {
    if (!foreign) return signedAmount(l);
    if (l.sourceCurrency !== line.currency || l.sourceAmount === null) return null;
    const source = Math.sign(signedAmount(l)) * l.sourceAmount;
    // A rate of zero, or a base amount that isn't the source at the line's rate, is another amount than the bank's.
    if (!l.fxRate || !isFxRate(l.fxRate)) return null;
    return convertMinor(source, l.fxRate, exponents) === signedAmount(l) ? source : null;
  });
  if (onBank.length === 0 || amounts.some((a) => a === null) || sumMinor(amounts as number[]) !== line.amount)
    throw mismatch();
}

/**
 * A payment's draft fixed how much of each open item it settles when it was made. Another payment or a credit note
 * may have settled the item since; posting would then settle it twice, so the owner drafts again from what is open
 * now. An item the journal doesn't know yet (paid before its invoice is booked) has nothing to check. A payment is any
 * booking of a bank line, whatever kind it was saved as.
 */
async function checkOpenItems(db: Reader, row: ProposalRow): Promise<void> {
  if (!isBankBooking(row, row.lines)) return;
  const withItem = row.lines.filter((l) => l.itemRef);
  if (withItem.length === 0) return;
  const accounts = await db
    .select({ code: financeAccounts.code, role: financeAccounts.role })
    .from(financeAccounts)
    .where(
      and(
        eq(financeAccounts.adminId, row.adminId),
        inArray(financeAccounts.code, [...new Set(withItem.map((l) => l.accountCode))]),
      ),
    );
  const roleOf = new Map(accounts.map((a) => [a.code, a.role]));
  // What the draft settles of each item, in the item's own direction.
  const settles = new Map<string, number>();
  for (const l of withItem) {
    const role = roleOf.get(l.accountCode);
    if (role !== 'receivables' && role !== 'payables') continue;
    const key = `${role} ${l.itemRef}`;
    const by = role === 'receivables' ? l.credit - l.debit : l.debit - l.credit;
    settles.set(key, sumMinor([settles.get(key) ?? 0, by]));
  }
  if (settles.size === 0) return;
  const items = await db
    .select({
      itemRef: sql<string>`${financeLines.itemRef}`,
      role: sql<string>`${financeAccounts.role}`,
      // Exact or refused (`too_large`): a rounded sum could let a payment settle more than is open.
      balance: sql<number>`coalesce(sum(${financeLines.debit} - ${financeLines.credit}), 0)`.mapWith(
        exactCents,
      ),
    })
    .from(financeLines)
    .innerJoin(financeAccounts, eq(financeAccounts.id, financeLines.accountId))
    .where(
      and(
        eq(financeLines.adminId, row.adminId),
        inArray(financeLines.itemRef, [...new Set(withItem.map((l) => l.itemRef as string))]),
        inArray(financeAccounts.role, ['receivables', 'payables']),
      ),
    )
    .groupBy(financeLines.itemRef, financeAccounts.role);
  for (const item of items) {
    const take = settles.get(`${item.role} ${item.itemRef}`);
    if (take === undefined) continue;
    const open = item.role === 'receivables' ? item.balance : -item.balance;
    if (settlesPastOpen(open, take)) throw financeError('draft_outdated', OUTDATED);
  }
}

export interface ReverseInput {
  administrationId: string;
  entryId: string;
  entryDate: string;
  reason: string;
  idempotencyKey: string;
}

/** Reverses a posted entry with a new one dated `entryDate` (see the header). */
export async function reverseEntry(
  tx: Tx,
  ctx: ApplyContext,
  input: ReverseInput,
  ownerId: string,
): Promise<{ entryId: string; reversedEntryId: string; replay: boolean }> {
  const [admin] = await tx
    .select({ id: financeAdministrations.id, ledgerOfRecord: financeAdministrations.ledgerOfRecord })
    .from(financeAdministrations)
    .where(
      and(
        eq(financeAdministrations.id, input.administrationId),
        eq(financeAdministrations.burrowId, ctx.burrow.id),
      ),
    );
  if (!admin) throw notFound('Administration');
  const done = await ledgerFor(admin.ledgerOfRecord).reverse(tx, ctx, input);
  if (!done.replay) {
    await ctx.emit({
      type: 'finance.entry_reversed',
      kind: 'System',
      text: null,
      where: null,
      payload: {
        administrationId: admin.id,
        entryId: done.reversedEntryId,
        reversalId: done.entryId,
        reversalNumber: done.entryNumber,
      },
    });
    publishFinanceChanged(ctx, ownerId, admin.id, ['entries', 'reports']);
  }
  return { entryId: done.entryId, reversedEntryId: done.reversedEntryId, replay: done.replay };
}
