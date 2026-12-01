/**
 * Storing a draft booking proposal (docs/architecture/finance.md). Every part that proposes a booking (a ready
 * dossier, a bank line, a payroll run, an opening balance, the person, the assistant) stores it here, so the rule
 * "one draft per dossier or bank line at a time" holds in one place: a newer draft for the same dossier or bank line
 * supersedes the older one. Approving and posting is the ledger's (`ledger/approve.ts`).
 */
import { newId, type ProposalKind, type ProposalLine } from '@whombat/core';
import { and, eq, sql } from 'drizzle-orm';
import type { Tx } from '../../db/client';
import { financeProposals } from '../../db/schema/index';
import type { ProposalRow } from '../views';

export interface DraftProposalInput {
  burrowId: string;
  adminId: string;
  kind: ProposalKind;
  entryDate: string;
  description: string;
  lines: ProposalLine[];
  madeBy: ProposalRow['madeBy'];
  dossierId?: string | null;
  bankLineId?: string | null;
  counterpartyId?: string | null;
  invoiceNumber?: string | null;
}

/** Stores `input` as a new draft, superseding the current draft of the same dossier or bank line. Inside a command. */
export async function storeDraftProposal(tx: Tx, input: DraftProposalInput, now: Date): Promise<ProposalRow> {
  if (input.dossierId) await supersedeDraft(tx, eq(financeProposals.dossierId, input.dossierId), now);
  if (input.bankLineId) await supersedeDraft(tx, eq(financeProposals.bankLineId, input.bankLineId), now);
  const [row] = await tx
    .insert(financeProposals)
    .values({
      id: newId('financeProposal'),
      burrowId: input.burrowId,
      adminId: input.adminId,
      dossierId: input.dossierId ?? null,
      bankLineId: input.bankLineId ?? null,
      kind: input.kind,
      status: 'draft',
      version: 1,
      entryDate: input.entryDate,
      description: input.description,
      counterpartyId: input.counterpartyId ?? null,
      invoiceNumber: input.invoiceNumber ?? null,
      lines: input.lines,
      madeBy: input.madeBy,
      createdAt: now,
      updatedAt: now,
    })
    .returning();
  if (!row) throw new Error('proposal not stored');
  return row;
}

async function supersedeDraft(tx: Tx, which: ReturnType<typeof eq>, now: Date): Promise<void> {
  await tx
    .update(financeProposals)
    .set({ status: 'superseded', version: sql`${financeProposals.version} + 1`, updatedAt: now })
    .where(and(which, eq(financeProposals.status, 'draft')));
}
