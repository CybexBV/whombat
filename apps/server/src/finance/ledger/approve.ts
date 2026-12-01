/**
 * Approving a booking proposal posts it, in one command (docs/architecture/finance.md): the proposal is frozen as
 * approved (`approved_snapshot`, the approver, the time), posted to the administration's ledger of record with the
 * approval's idempotency key, and marked posted with its entry. Pressing again with the same key answers the first
 * result and writes nothing; a stale version is refused with the proposal as it is now. Reversing a posted entry is the
 * only way to undo one. Both emit their event (ids and versions only) and tell the owner's apps.
 */
import type { JsonObject, ProposalLine } from '@whombat/core';
import { and, eq } from 'drizzle-orm';
import type { ApplyContext } from '../../commit/types';
import type { Tx } from '../../db/client';
import { financeAdministrations, financePostings, financeProposals } from '../../db/schema/index';
import { conflict, notFound } from '../../lib/errors';
import { publishFinanceChanged, staleError } from '../module';
import { type ProposalRow, toFinanceProposal } from '../views';
import { problemFacts, proposalProblems } from './problems';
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
    );
    throw staleError(toFinanceProposal(row, proposalProblems(row.lines, facts)) as unknown as JsonObject);
  }
  if (row.status !== 'draft') throw conflict('Only a draft can be approved.');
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
