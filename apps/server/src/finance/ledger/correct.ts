/**
 * A posted line's VAT code, changed by the owner (`finance.entriesSetVat`, docs/architecture/finance.md). A posted entry
 * never changes, so in one command the entry is reversed on its own day and a corrected copy is posted beside it: the
 * same day, description, kind, links (document, bank line, open item, counterparty) and lines, with the new code on the
 * line (and on the VAT line beside it, `set-vat.ts`). Both go through the ledger of record with the owner's key: the
 * reversal under the key itself, the copy under `<key>.copy` (a key the apps can't send), so the same key again answers
 * the first correction and writes nothing.
 *
 * The copy is a proposal of the owner's, posted at once: its dossier and bank line stay booked, now by it, so the
 * entry's trail and the document's payment lead to the copy. The entry's month must be open (`closed_period`).
 */
import {
  type DraftOrigin,
  type JsonObject,
  newId,
  type ProposalKind,
  type ProposalLine,
  type VatCode,
} from '@whombat/core';
import { isCostAnswer } from '@whombat/core/finance';
import { and, eq } from 'drizzle-orm';
import type { ApplyContext } from '../../commit/types';
import type { Tx } from '../../db/client';
import {
  financeAccounts,
  financeAdministrations,
  financeBankLines,
  financeDossiers,
  financeEntries,
  financeLines,
  financePostings,
  financeProposals,
} from '../../db/schema/index';
import { conflict, notFound } from '../../lib/errors';
import { keptFxDate } from '../booking/fx-change';
import { redraftCreditNotesOf } from '../booking/vat-redraft';
import { financeError, publishFinanceChanged } from '../module';
import { afterVatBooksChanged } from '../vat-filing/refresh';
import { type ApprovedSnapshot, reverseEntry } from './approve';
import { bankLedgerAccountIds, checkedRole } from './bank-accounts';
import { inClosedPeriod } from './problems';
import { linesWithVat, type VatChangeRefusal } from './set-vat';
import { ledgerFor } from './whombat';

export interface SetVatInput {
  entryId: string;
  lineId: string;
  vatCode: Exclude<VatCode, 'review'>;
  idempotencyKey: string;
  /** The reversal's reason, in the box's words. */
  reason: string;
}

export interface SetVatResult {
  entryId: string;
  reversalId: string;
  correctionId: string;
  replay: boolean;
}

const VAT_ROLES: ReadonlySet<string> = new Set(['vat_receivable', 'vat_payable', 'vat_reverse_charge']);

/** The copy's own key: never one the apps send (theirs have no dot), so the two postings never meet. */
const copyKey = (key: string) => `${key}.copy`;

const REFUSED: Record<Exclude<VatChangeRefusal, 'unchanged'>, { problem: string; message: string }> = {
  rate: {
    problem: 'vat_review',
    message: 'That code has another rate than the VAT booked on this line. Book it again by hand.',
  },
  unbalanced: {
    problem: 'unbalanced',
    message: 'Without VAT this booking wouldn’t add up. Book it again by hand.',
  },
  ambiguous: {
    problem: 'vat_review',
    message:
      'This booking has more lines like this one, so its VAT can’t be told apart. Book it again by hand.',
  },
};

async function postingByKey(tx: Tx, burrowId: string, key: string) {
  const [row] = await tx
    .select()
    .from(financePostings)
    .where(and(eq(financePostings.burrowId, burrowId), eq(financePostings.idempotencyKey, key)));
  return row ?? null;
}

/** The first correction made with this key, or null when the key is new. */
async function replayOf(tx: Tx, burrowId: string, input: SetVatInput): Promise<SetVatResult | null> {
  const reversal = await postingByKey(tx, burrowId, input.idempotencyKey);
  if (!reversal) return null;
  const copy = await postingByKey(tx, burrowId, copyKey(input.idempotencyKey));
  const receipt = reversal.receipt as { reverses?: string };
  if (receipt.reverses !== input.entryId || !reversal.ledgerRef || !copy?.ledgerRef)
    throw conflict('That key was used for something else.');
  return {
    entryId: input.entryId,
    reversalId: reversal.ledgerRef,
    correctionId: copy.ledgerRef,
    replay: true,
  };
}

export async function setEntryVat(
  tx: Tx,
  ctx: ApplyContext,
  input: SetVatInput,
  ownerId: string,
): Promise<SetVatResult> {
  const burrowId = ctx.burrow.id;
  const replay = await replayOf(tx, burrowId, input);
  if (replay) return replay;
  const [entry] = await tx
    .select()
    .from(financeEntries)
    .where(and(eq(financeEntries.id, input.entryId), eq(financeEntries.burrowId, burrowId)));
  if (!entry) throw notFound('Entry');
  if (entry.reversesEntryId) throw conflict('A reversal can’t be changed. Change the entry it reverses.');
  const [reversed] = await tx
    .select({ id: financeEntries.id })
    .from(financeEntries)
    .where(eq(financeEntries.reversesEntryId, entry.id));
  if (reversed) throw conflict('That entry is reversed already.');
  const [admin] = await tx
    .select({ id: financeAdministrations.id, ledgerOfRecord: financeAdministrations.ledgerOfRecord })
    .from(financeAdministrations)
    .where(eq(financeAdministrations.id, entry.adminId));
  if (!admin) throw notFound('Administration');
  if (await inClosedPeriod(tx, admin.id, entry.entryDate))
    throw financeError('closed_period', 'This booking’s month is closed. Reopen it first.');

  const rows = await tx
    .select({
      row: financeLines,
      code: financeAccounts.code,
      role: financeAccounts.role,
      accountId: financeAccounts.id,
    })
    .from(financeLines)
    .innerJoin(financeAccounts, eq(financeAccounts.id, financeLines.accountId))
    .where(eq(financeLines.entryId, entry.id))
    .orderBy(financeLines.lineNo);
  const index = rows.findIndex((r) => r.row.id === input.lineId);
  if (index < 0) throw notFound('Line');
  const bank = await bankLedgerAccountIds(tx, [admin.id]);
  const vatAccounts = new Set(
    rows.flatMap((r) => {
      const role = checkedRole({ id: r.accountId, role: r.role }, bank);
      return role && VAT_ROLES.has(role) ? [r.code] : [];
    }),
  );
  const lines: ProposalLine[] = rows.map(({ row, code }) => ({
    accountCode: code,
    debit: row.debit,
    credit: row.credit,
    description: row.description,
    vatCode: row.vatCode as VatCode | null,
    vatRate: row.vatRate,
    vatBase: row.vatBase,
    sourceCurrency: row.sourceCurrency,
    sourceAmount: row.sourceAmount,
    fxRate: row.fxRate,
    fxSource: row.fxSource as ProposalLine['fxSource'],
    counterpartyId: row.counterpartyId,
    itemRef: row.itemRef,
    documentId: row.documentId,
    bankLineId: row.bankLineId,
  }));
  const changed = linesWithVat(lines, index, input.vatCode, (l) => vatAccounts.has(l.accountCode));
  if (!changed.ok) {
    if (changed.refusal === 'unchanged') throw conflict('That line has this VAT code already.');
    const refused = REFUSED[changed.refusal];
    throw financeError('proposal_problems', refused.message, { problems: [refused.problem] });
  }

  // What the entry booked: its proposal's dossier, bank line, counterparty and invoice number go with the copy. Its
  // origin stays only when the original was posted unedited at its first version (read from the posting, since approval
  // bumps the draft's version), so a draft edited onto something else and then corrected isn't listed under its old origin.
  // A cost without a receipt stays one however it was changed: the copy keeps that origin, and counts as changed.
  const [source] = entry.postingId
    ? await tx
        .select({ proposal: financeProposals, proposalVersion: financePostings.proposalVersion })
        .from(financePostings)
        .innerJoin(financeProposals, eq(financeProposals.id, financePostings.proposalId))
        .where(eq(financePostings.id, entry.postingId))
    : [];
  const original = source?.proposal ?? null;
  const answered = original?.origin as DraftOrigin | null | undefined;
  const costAnswer = answered?.kind === 'answer' && isCostAnswer(answered.answer);
  const copyOrigin =
    original?.origin && (costAnswer || (source?.proposalVersion === 1 && !original.edited))
      ? original.origin
      : null;

  const reversal = await reverseEntry(
    tx,
    ctx,
    {
      administrationId: admin.id,
      entryId: entry.id,
      entryDate: entry.entryDate,
      reason: input.reason,
      idempotencyKey: input.idempotencyKey,
    },
    ownerId,
    // The VAT returns are refreshed once, after the copy: a filed return never looks whole in between.
    { refreshVat: false },
  );

  const snapshot: ApprovedSnapshot = {
    version: 1,
    kind: entry.kind,
    entryDate: entry.entryDate,
    description: entry.description,
    counterpartyId: original?.counterpartyId ?? null,
    invoiceNumber: original?.invoiceNumber ?? null,
    lines: changed.lines,
  };
  const proposalId = newId('financeProposal');
  await tx.insert(financeProposals).values({
    id: proposalId,
    burrowId,
    adminId: admin.id,
    dossierId: original?.dossierId ?? null,
    bankLineId: original?.bankLineId ?? null,
    kind: entry.kind as ProposalKind,
    status: 'posted',
    version: 1,
    entryDate: entry.entryDate,
    description: entry.description,
    counterpartyId: snapshot.counterpartyId,
    invoiceNumber: snapshot.invoiceNumber,
    lines: changed.lines,
    madeBy: 'person',
    origin: copyOrigin,
    edited: costAnswer,
    linesBy: 'person',
    approvedSnapshot: snapshot as unknown as JsonObject,
    approvedAt: ctx.now,
    approvedBy: ownerId,
    // Its lines keep the ECB's rate, so the corrected booking keeps naming the ECB's day.
    fxDate: original ? keptFxDate(original, changed.lines) : null,
    createdAt: ctx.now,
    updatedAt: ctx.now,
  });
  const posted = await ledgerFor(admin.ledgerOfRecord).post(tx, ctx, {
    administrationId: admin.id,
    proposalId,
    proposalVersion: 1,
    kind: entry.kind,
    bankLineId: original?.bankLineId ?? null,
    dossierId: original?.dossierId ?? null,
    entryDate: entry.entryDate,
    description: entry.description,
    lines: changed.lines,
    idempotencyKey: copyKey(input.idempotencyKey),
    // An imported booking stays the import's, so what reads by import (an opening balance) reads the copy alike.
    importId: entry.importId,
  });
  await tx
    .update(financeProposals)
    .set({ entryId: posted.entryId })
    .where(eq(financeProposals.id, proposalId));
  // The bank line stays booked, now by the copy.
  if (original?.bankLineId)
    await tx
      .update(financeBankLines)
      .set({ proposalId, updatedAt: ctx.now })
      .where(
        and(
          eq(financeBankLines.id, original.bankLineId),
          eq(financeBankLines.status, 'booked'),
          eq(financeBankLines.proposalId, original.id),
        ),
      );
  await afterVatBooksChanged(tx, ctx, ownerId, admin.id, [entry.entryDate]);
  await ctx.emit({
    type: 'finance.proposal_posted',
    kind: 'System',
    text: null,
    where: null,
    payload: {
      administrationId: admin.id,
      proposalId,
      version: 1,
      entryId: posted.entryId,
      entryNumber: posted.entryNumber,
      lineCount: changed.lines.length,
      corrects: entry.id,
    },
  });
  // A purchase now booked another way takes its credit notes' untouched drafts along, as posting and reversing do.
  if (original?.dossierId) {
    const [dossier] = await tx
      .select({ id: financeDossiers.id, adminId: financeDossiers.adminId, kind: financeDossiers.kind })
      .from(financeDossiers)
      .where(eq(financeDossiers.id, original.dossierId));
    if (dossier) await redraftCreditNotesOf(tx, ctx, ownerId, dossier);
  }
  publishFinanceChanged(ctx, ownerId, admin.id, ['entries', 'reports', 'proposals']);
  return { entryId: entry.id, reversalId: reversal.entryId, correctionId: posted.entryId, replay: false };
}
