/**
 * The answers to the own-money question (`finance.itemAnswer`, owner only, no assistant form): which items ask is
 * `asks.ts`, read again here under the write lock, so a tab that showed an old question (or a *Later* given in another
 * tab) is refused as stale. *Paid with my own money* and *Paid from the business's cash* draft its payment as a memorial
 * for the owner to book (a fuel receipt's VAT goes out of the return only when that draft is booked, `fuel.ts`); *Not a
 * receipt* reverses the receipt's booking; *Later* puts the question off past what statements cover now
 * (docs/decisions/finance.md, receipts with their payment, and own money).
 */
import { randomBytes } from 'node:crypto';
import {
  type DraftOrigin,
  FinanceItemAnswerBody,
  type FormKind,
  type OwnMoneyBlocked,
  type ProposalLine,
} from '@whombat/core';
import { itemLaterUntil, openReceiptDay } from '@whombat/core/finance';
import { and, desc, eq, isNull, notExists, sql } from 'drizzle-orm';
import type { Tx } from '../../db/client';
import { financeEntries, financeItemWaits, financePostings, financeProposals } from '../../db/schema/index';
import { publishHomeChanged } from '../../home/notify';
import { storeDraftProposal } from '../booking/drafts';
import { bookingChart, openItems, postingBounds } from '../booking/facts';
import { afterReversal } from '../booking/proposals';
import { dayIn } from '../dates';
import { lockDossier } from '../documents/commands';
import { saveDossier } from '../documents/save';
import { reverseEntry } from '../ledger/approve';
import { financeCommand, financeError, publishFinanceChanged, staleError } from '../module';
import type { ProposalRow } from '../views';
import { cashAccount, ownMoneyAccount } from './accounts';
import { ASKING_KINDS, loadItemAsks, notReceiptAllowed } from './asks';
import { receiptRefusal } from './refusals';

/** The posted, unreversed entry that booked a dossier. */
export async function bookedEntryOf(tx: Tx, dossierId: string) {
  const [row] = await tx
    .select({ entry: financeEntries })
    .from(financeEntries)
    .innerJoin(financePostings, eq(financePostings.id, financeEntries.postingId))
    .innerJoin(financeProposals, eq(financeProposals.id, financePostings.proposalId))
    .where(
      and(
        eq(financeProposals.dossierId, dossierId),
        isNull(financeEntries.reversesEntryId),
        notExists(
          tx
            .select({ one: sql`1` })
            .from(sql`finance_entries rev`)
            .where(sql`rev.reverses_entry_id = ${financeEntries.id}`),
        ),
      ),
    )
    .orderBy(desc(financeEntries.number))
    .limit(1);
  return row?.entry ?? null;
}

/** A fresh key for a reversal the command makes itself (the command as a whole runs once). */
export const ownKey = () => `ia${randomBytes(12).toString('hex')}`;

const OUTDATED = 'What is open on this changed. Look at it again.';

export const financeItemAnswer = financeCommand({
  name: 'finance_item_answer',
  schema: FinanceItemAnswerBody,
  async apply(tx, ctx, input, { ownerId }): Promise<{ proposal: ProposalRow | null }> {
    const adminId = input.administrationId;
    const dossier = await lockDossier(tx, ctx, input.dossierId);
    if (dossier.adminId !== adminId || dossier.status !== 'booked' || !ASKING_KINDS.has(dossier.kind))
      throw financeError('stale', OUTDATED);
    // The same question To do showed, read again now: statements, put-offs, pending drafts and bank lines included.
    const today = dayIn(ctx.now, ctx.burrow.timeZone);
    const [found] = await loadItemAsks(tx, ctx.burrow.id, { adminId, itemRef: input.itemRef, today });
    if (!found || found.ask.dossierId !== dossier.id) throw financeError('stale', OUTDATED);
    if (found.ask.paidBy) throw receiptRefusal('paid_by_line');
    const { ask, entryDate } = found;
    if (ask.open !== input.open) throw staleError({ open: ask.open });
    const open = ask.open;

    const answered = async (answer: string) => {
      await tx
        .delete(financeItemWaits)
        .where(and(eq(financeItemWaits.adminId, adminId), eq(financeItemWaits.itemRef, ask.itemRef)));
      await ctx.emit({
        type: 'finance.item_answered',
        kind: 'System',
        text: null,
        where: null,
        payload: { administrationId: adminId, dossierId: dossier.id, answer },
      });
      publishFinanceChanged(ctx, ownerId, adminId, ['proposals', 'dossiers', 'entries']);
      publishHomeChanged(ctx, [ownerId], ['needsYou']);
    };

    if (input.answer === 'later') {
      const until = itemLaterUntil({
        documentKind: ask.documentKind,
        documentDate: found.place.date ?? entryDate,
        covered: found.covered,
        unbounded: found.unbounded,
        today,
      });
      await answered('later');
      await tx
        .insert(financeItemWaits)
        .values({
          adminId,
          itemRef: ask.itemRef,
          burrowId: ctx.burrow.id,
          until,
          createdAt: ctx.now,
          createdBy: ctx.actor.id,
        })
        .onConflictDoUpdate({
          target: [financeItemWaits.adminId, financeItemWaits.itemRef],
          set: { until, createdAt: ctx.now, createdBy: ctx.actor.id },
        });
      return { proposal: null };
    }

    if (input.answer === 'not_receipt') {
      const [item] = await openItems(tx, [adminId], {
        side: 'payable',
        itemRefs: [ask.itemRef],
      });
      if (!item || !notReceiptAllowed(item, open)) throw receiptRefusal('not_receipt_paid');
      const entry = await bookedEntryOf(tx, dossier.id);
      if (!entry) throw financeError('stale', OUTDATED);
      const bounds = (await postingBounds(tx, [adminId])).get(adminId);
      const reversed = await reverseEntry(
        tx,
        ctx,
        {
          administrationId: adminId,
          entryId: entry.id,
          entryDate: openReceiptDay(entry.entryDate, bounds?.closedMonths ?? new Set<string>()),
          reason: 'Not a receipt: the owner said so when asked how it was paid.',
          idempotencyKey: ownKey(),
        },
        ownerId,
      );
      await afterReversal(tx, ctx, reversed.reversedEntryId, ownerId);
      const back = await lockDossier(tx, ctx, dossier.id);
      await saveDossier(
        tx,
        ctx,
        { ...back, status: 'not_invoice', duplicateOf: null, version: back.version + 1 },
        {
          ownerId,
          plan: { today: dayIn(ctx.now, ctx.burrow.timeZone), promote: true, duplicates: 'keep' },
          settled: { by: ctx.actor.id, answer: { action: 'not_invoice' } },
          from: back.adminId,
        },
      );
      await answered('not_receipt');
      return { proposal: null };
    }

    const chart = await bookingChart(tx, ctx.burrow.id, adminId);
    let counter: { code: string };
    if (input.answer === 'own_money') {
      const own = ownMoneyAccount(
        (chart.administration.formKind as FormKind | null) ?? null,
        chart.accounts,
        entryDate,
      );
      if (!own.ok) throw ownMoneyBlocked(own.blocked);
      counter = own.account;
    } else {
      counter = (await cashAccount(tx, ctx, chart, entryDate, ownerId)).account;
    }
    const payables = chart.role('payables');
    if (!payables) throw financeError('proposal_problems', 'This business has no account for bills to pay.');

    // Fuel whose booking deducted VAT: the draft says what booking it does with that VAT; nothing changes before then.
    const origin: DraftOrigin =
      input.answer === 'own_money' && ask.fuelVat
        ? { kind: 'item_answer', answer: 'own_money', fuelVat: input.keepVat ? 'kept' : 'out' }
        : { kind: 'item_answer', answer: input.answer };
    const name = ask.counterpartyName ?? 'Receipt';
    const description = (
      input.answer === 'own_money' ? `${name}: paid with own money` : `${name}: paid from the cash box`
    ).slice(0, 200);
    const [item] = await openItems(tx, [adminId], {
      side: 'payable',
      itemRefs: [ask.itemRef],
    });
    const line = (code: string, debit: number, credit: number, onItem: boolean): ProposalLine => ({
      accountCode: code,
      debit,
      credit,
      description,
      vatCode: null,
      vatRate: null,
      vatBase: null,
      sourceCurrency: null,
      sourceAmount: null,
      fxRate: null,
      fxSource: null,
      counterpartyId: onItem ? (item?.counterpartyId ?? null) : null,
      itemRef: onItem ? ask.itemRef : null,
      documentId: null,
      bankLineId: null,
    });
    const proposal = await storeDraftProposal(
      tx,
      {
        burrowId: ctx.burrow.id,
        adminId,
        kind: 'memorial',
        entryDate,
        description,
        lines: [line(payables.code, open, 0, true), line(counter.code, 0, open, false)],
        madeBy: 'person',
        origin,
        linesBy: 'rule',
        counterpartyId: item?.counterpartyId ?? null,
        invoiceNumber: ask.invoiceNumber,
      },
      ctx.now,
    );
    await answered(input.answer);
    return { proposal };
  },
});

/** Why own money can't be answered: confirming the form has its words already, the rest are the receipts'. */
function ownMoneyBlocked(blocked: OwnMoneyBlocked) {
  if (blocked === 'form_unconfirmed')
    return financeError('not_ready', 'Say first whether this business is a BV or an eenmanszaak.', {
      reason: 'form_unconfirmed',
    });
  return receiptRefusal(blocked === 'form_other' ? 'form_other' : 'no_own_money_account');
}
