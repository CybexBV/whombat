/**
 * The own-money question (To do kind `item`) and its answers (`finance.itemAnswer`, owner only, no assistant form): a
 * booked receipt or purchase invoice whose item is still open once the business's statements cover its day asks how
 * it was paid. *Paid with my own money* and *Paid from the business's cash* draft its payment as a memorial for the
 * owner to book; *Not a receipt* reverses the receipt's booking; *Later* puts the question off
 * (docs/decisions/finance.md, receipts with their payment, and own money).
 */
import { randomBytes } from 'node:crypto';
import {
  FinanceItemAnswerBody,
  type FinanceItemAsk,
  type FinanceReceiptFacts,
  type FormKind,
  type ProposalLine,
  type VatCode,
} from '@whombat/core';
import {
  itemAsksNow,
  itemLaterUntil,
  openReceiptDay,
  statementsCover,
  type TodoPlace,
} from '@whombat/core/finance';
import { and, desc, eq, inArray, isNull, notExists, sql } from 'drizzle-orm';
import type { ApplyContext } from '../../commit/types';
import type { Db, Tx } from '../../db/client';
import {
  financeAccounts,
  financeAdministrations,
  financeBankAccounts,
  financeBankStatements,
  financeDossiers,
  financeEntries,
  financeItemWaits,
  financeLines,
  financePostings,
  financeProposals,
} from '../../db/schema/index';
import { publishHomeChanged } from '../../home/notify';
import { conflict } from '../../lib/errors';
import { storeDraftProposal } from '../booking/drafts';
import { bookingChart, type OpenItemRow, openItems, postingBounds } from '../booking/facts';
import { afterReversal } from '../booking/proposals';
import { itemReservationKey, loadItemReservations } from '../booking/reservations';
import { dayIn } from '../dates';
import { lockDossier } from '../documents/commands';
import { saveDossier } from '../documents/save';
import { reverseEntry } from '../ledger/approve';
import { setEntryVat } from '../ledger/correct';
import { financeCommand, financeError, publishFinanceChanged, staleError } from '../module';
import type { ProposalRow } from '../views';
import { cashAccount, ownMoneyAccount } from './accounts';

type Reader = Db | Tx;

/** The kinds of document whose open item asks how it was paid. */
const ASKING_KINDS = new Set(['receipt', 'purchase_invoice']);

/** The day each business's statements cover (see `statementsCover`), null for a business without statements. */
export async function coveredDays(
  db: Reader,
  adminIds: readonly string[],
): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>(adminIds.map((id) => [id, null]));
  if (adminIds.length === 0) return out;
  const rows = await db
    .select({
      adminId: financeBankStatements.adminId,
      latest: sql<string>`max(${financeBankStatements.toDate})::text`,
    })
    .from(financeBankStatements)
    .innerJoin(financeBankAccounts, eq(financeBankAccounts.id, financeBankStatements.bankAccountId))
    .where(inArray(financeBankStatements.adminId, [...adminIds]))
    .groupBy(financeBankStatements.adminId, financeBankStatements.bankAccountId);
  const ends = new Map<string, string[]>();
  for (const r of rows) ends.set(r.adminId, [...(ends.get(r.adminId) ?? []), r.latest]);
  for (const [adminId, list] of ends) out.set(adminId, statementsCover(list));
  return out;
}

/** An open item that asks, with what its row and its answers need. */
export interface ItemAskFound {
  place: TodoPlace;
  ask: FinanceItemAsk;
}

/**
 * The open receipts and purchase invoices that ask now, in every business of the box (To do scopes them): open after
 * pending drafts, in the books' currency, once statements cover their day and any put-off day.
 */
export async function loadItemAsks(db: Reader, burrowId: string): Promise<ItemAskFound[]> {
  const admins = await db
    .select({
      id: financeAdministrations.id,
      baseCurrency: financeAdministrations.baseCurrency,
      formKind: financeAdministrations.formKind,
    })
    .from(financeAdministrations)
    .where(eq(financeAdministrations.burrowId, burrowId));
  if (admins.length === 0) return [];
  const adminIds = admins.map((a) => a.id);
  const covered = await coveredDays(db, adminIds);
  const withStatements = adminIds.filter((id) => covered.get(id));
  if (withStatements.length === 0) return [];
  const items = (await openItems(db, withStatements, { side: 'payable' })).filter(
    (i) => i.dossierId !== null && i.documentKind !== null && ASKING_KINDS.has(i.documentKind) && i.open > 0,
  );
  if (items.length === 0) return [];
  const [reservations, waits, dossiers, accounts] = await Promise.all([
    loadItemReservations(db, burrowId, items),
    db.select().from(financeItemWaits).where(inArray(financeItemWaits.adminId, withStatements)),
    db
      .select({
        id: financeDossiers.id,
        status: financeDossiers.status,
        currency: sql<string | null>`${financeDossiers.fields} ->> 'currency'`,
        totalVat: sql<string | null>`${financeDossiers.fields} ->> 'totalVat'`,
        receipt: financeDossiers.receipt,
      })
      .from(financeDossiers)
      .where(
        inArray(
          financeDossiers.id,
          items.map((i) => i.dossierId as string),
        ),
      ),
    db.select().from(financeAccounts).where(inArray(financeAccounts.adminId, withStatements)),
  ]);
  const adminOf = new Map(admins.map((a) => [a.id, a]));
  const waitOf = new Map(waits.map((w) => [`${w.adminId}\0${w.itemRef}`, w.until]));
  const dossierOf = new Map(dossiers.map((d) => [d.id, d]));
  const found: ItemAskFound[] = [];
  for (const item of items) {
    const admin = adminOf.get(item.administrationId);
    const dossier = dossierOf.get(item.dossierId as string);
    if (!admin || dossier?.status !== 'booked') continue;
    if (dossier.currency && dossier.currency !== admin.baseCurrency) continue;
    const open =
      reservations.byItem.get(itemReservationKey(item.administrationId, item.side, item.itemRef))
        ?.remaining ?? item.open;
    if (open <= 0) continue;
    const documentKind = item.documentKind as 'receipt' | 'purchase_invoice';
    const documentDate = item.documentDate ?? item.entryDate;
    const until = waitOf.get(`${item.administrationId}\0${item.itemRef}`) ?? null;
    if (
      !itemAsksNow(
        { documentKind, documentDate, dueDate: item.dueDate },
        covered.get(item.administrationId) ?? null,
        until,
      )
    )
      continue;
    const chart = accounts.filter((a) => a.adminId === item.administrationId);
    found.push({
      place: {
        key: `i:${item.dossierId}`,
        group: 'choice',
        kind: 'item',
        administrationId: item.administrationId,
        date: documentDate,
        questionId: null,
        dossierId: item.dossierId,
        bankLineId: null,
        proposalId: null,
        differenceId: null,
        relatedDossierId: null,
      },
      ask: itemAsk(item, {
        open,
        currency: admin.baseCurrency,
        formKind: (admin.formKind as FormKind | null) ?? null,
        chart,
        receipt: dossier.receipt,
        totalVat: dossier.totalVat === null ? null : Number(dossier.totalVat),
        putOff: until !== null,
      }),
    });
  }
  return found;
}

/** What an asking item's row says and offers. */
function itemAsk(
  item: OpenItemRow,
  facts: {
    open: number;
    currency: string;
    formKind: FormKind | null;
    chart: (typeof financeAccounts.$inferSelect)[];
    receipt: FinanceReceiptFacts | null;
    totalVat: number | null;
    putOff: boolean;
  },
): FinanceItemAsk {
  const documentDate = item.documentDate ?? item.entryDate;
  const own = ownMoneyAccount(facts.formKind, facts.chart, documentDate);
  const cash = facts.chart.find((a) => a.role === 'cash') ?? null;
  const fuelVat =
    facts.receipt?.bought === 'fuel' && facts.receipt.deductible && facts.totalVat ? facts.totalVat : null;
  return {
    itemRef: item.itemRef,
    dossierId: item.dossierId as string,
    documentKind: item.documentKind as 'receipt' | 'purchase_invoice',
    counterpartyName: item.counterpartyName,
    invoiceNumber: item.invoiceNumber,
    documentDate: item.documentDate,
    dueDate: item.dueDate,
    open: facts.open,
    currency: facts.currency,
    ownMoney: own.ok
      ? { role: own.role, accountCode: own.account.code, accountName: own.account.name }
      : null,
    ownMoneyBlocked: own.ok ? null : own.blocked,
    cashAccount: cash ? { accountCode: cash.code, accountName: cash.name } : null,
    canNotReceipt: notReceiptAllowed(item),
    fuelVat,
    putOff: facts.putOff,
  };
}

/** *Not a receipt* undoes only a receipt with nothing but its own booking on its item. */
function notReceiptAllowed(
  item: Pick<OpenItemRow, 'documentKind' | 'open' | 'original' | 'documentCount'>,
): boolean {
  return item.documentKind === 'receipt' && item.open === item.original && item.documentCount <= 1;
}

/** The posted, unreversed entry that booked a dossier. */
async function bookedEntryOf(tx: Tx, dossierId: string) {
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
const ownKey = () => `ia${randomBytes(12).toString('hex')}`;

const OUTDATED = 'What is open on this changed. Look at it again.';

export const financeItemAnswer = financeCommand({
  name: 'finance_item_answer',
  schema: FinanceItemAnswerBody,
  async apply(tx, ctx, input, { ownerId }): Promise<{ proposal: ProposalRow | null }> {
    const adminId = input.administrationId;
    const dossier = await lockDossier(tx, ctx, input.dossierId);
    if (dossier.adminId !== adminId || dossier.status !== 'booked' || !ASKING_KINDS.has(dossier.kind))
      throw financeError('stale', OUTDATED);
    const [item] = await openItems(tx, [adminId], { side: 'payable', itemRefs: [input.itemRef] });
    if (!item || item.dossierId !== dossier.id) throw financeError('stale', OUTDATED);
    const reservations = await loadItemReservations(tx, ctx.burrow.id, [item]);
    const open =
      reservations.byItem.get(itemReservationKey(adminId, item.side, item.itemRef))?.remaining ?? item.open;
    if (open <= 0 || open !== input.open) throw staleError({ open });

    const chart = await bookingChart(tx, ctx.burrow.id, adminId);
    const documentDate = item.documentDate ?? item.entryDate;
    const bounds = (await postingBounds(tx, [adminId])).get(adminId);
    const closedMonths = bounds?.closedMonths ?? new Set<string>();
    const answered = async (answer: string) => {
      await tx
        .delete(financeItemWaits)
        .where(and(eq(financeItemWaits.adminId, adminId), eq(financeItemWaits.itemRef, item.itemRef)));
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
      const covered = (await coveredDaysFor(tx, adminId)) ?? dayIn(ctx.now, ctx.burrow.timeZone);
      const until = itemLaterUntil({
        documentKind: dossier.kind as 'receipt' | 'purchase_invoice',
        documentDate,
        covered,
      });
      await answered('later');
      await tx
        .insert(financeItemWaits)
        .values({
          adminId,
          itemRef: item.itemRef,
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
      if (!notReceiptAllowed(item))
        throw conflict('Only a receipt with nothing paid on it can be taken back.');
      const entry = await bookedEntryOf(tx, dossier.id);
      if (!entry) throw financeError('stale', OUTDATED);
      const reversed = await reverseEntry(
        tx,
        ctx,
        {
          administrationId: adminId,
          entryId: entry.id,
          entryDate: openReceiptDay(entry.entryDate, closedMonths),
          reason: 'Not a receipt: the owner said so when asked how it was paid.',
          idempotencyKey: ownKey(),
        },
        ownerId,
      );
      await afterReversal(tx, ctx, reversed.reversedEntryId);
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

    let counter: { code: string };
    if (input.answer === 'own_money') {
      const own = ownMoneyAccount(
        (chart.administration.formKind as FormKind | null) ?? null,
        chart.accounts,
        documentDate,
      );
      if (!own.ok) throw conflict(OWN_MONEY_BLOCKED[own.blocked]);
      counter = own.account;
    } else {
      const cash = await cashAccount(tx, ctx, chart, documentDate);
      if (cash.added) {
        await ctx.emit({
          type: 'finance.account_saved',
          kind: 'System',
          text: null,
          where: null,
          payload: { administrationId: adminId, version: chart.administration.version, added: 1, changed: 0 },
        });
        publishFinanceChanged(ctx, ownerId, adminId, ['accounts']);
      }
      counter = cash.account;
    }
    const payables = chart.role('payables');
    if (!payables) throw financeError('proposal_problems', 'This business has no account for bills to pay.');

    if (input.answer === 'own_money' && dossier.receipt?.bought === 'fuel' && dossier.receipt.deductible)
      await fuelVatOut(tx, ctx, dossier.id, dossier.receipt, input.keepVat === true, closedMonths, ownerId);

    const name = item.counterpartyName ?? 'Receipt';
    const description = (
      input.answer === 'own_money' ? `${name}: paid with own money` : `${name}: paid from the cash box`
    ).slice(0, 200);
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
      counterpartyId: onItem ? item.counterpartyId : null,
      itemRef: onItem ? item.itemRef : null,
      documentId: null,
      bankLineId: null,
    });
    const proposal = await storeDraftProposal(
      tx,
      {
        burrowId: ctx.burrow.id,
        adminId,
        kind: 'memorial',
        entryDate: openReceiptDay(documentDate, closedMonths),
        description,
        lines: [line(payables.code, open, 0, true), line(counter.code, 0, open, false)],
        madeBy: 'person',
        origin: { kind: 'item_answer', answer: input.answer },
        linesBy: 'rule',
        counterpartyId: item.counterpartyId,
        invoiceNumber: item.invoiceNumber,
      },
      ctx.now,
    );
    await answered(input.answer);
    return { proposal };
  },
});

const OWN_MONEY_BLOCKED = {
  form_unconfirmed: 'Say first whether this business is a BV or an eenmanszaak (Settings → Finance).',
  form_other: 'For this kind of business, ask your accountant how to book money you paid yourself.',
  no_account: 'This business has no single account for money you put in. Set one in the chart first.',
} as const;

/** The day statements cover for one business. */
async function coveredDaysFor(tx: Tx, adminId: string): Promise<string | null> {
  return (await coveredDays(tx, [adminId])).get(adminId) ?? null;
}

const DEDUCTED: ReadonlySet<VatCode> = new Set<VatCode>(['nl_high', 'nl_low']);

/**
 * Fuel paid with own money is often for a private car: its VAT goes out of the return by default (each line through
 * the existing VAT correction), unless the owner keeps it. In a closed month it stays, and the accountant is told.
 */
async function fuelVatOut(
  tx: Tx,
  ctx: ApplyContext,
  dossierId: string,
  receipt: FinanceReceiptFacts,
  keep: boolean,
  closedMonths: ReadonlySet<string>,
  ownerId: string,
): Promise<void> {
  if (keep) return;
  for (let round = 0; round < 4; round++) {
    const entry = await bookedEntryOf(tx, dossierId);
    if (!entry) return;
    if (closedMonths.has(entry.entryDate.slice(0, 7))) {
      if (receipt.checks.includes('vat_kept_own_money')) return;
      await tx
        .update(financeDossiers)
        .set({
          receipt: { ...receipt, checks: [...receipt.checks, 'vat_kept_own_money'] },
          updatedAt: ctx.now,
        })
        .where(eq(financeDossiers.id, dossierId));
      return;
    }
    const lines = await tx
      .select({ id: financeLines.id, vatCode: financeLines.vatCode, role: financeAccounts.role })
      .from(financeLines)
      .innerJoin(financeAccounts, eq(financeAccounts.id, financeLines.accountId))
      .where(eq(financeLines.entryId, entry.id))
      .orderBy(financeLines.lineNo);
    const target = lines.find(
      (l) =>
        l.vatCode &&
        DEDUCTED.has(l.vatCode as VatCode) &&
        l.role !== 'vat_receivable' &&
        l.role !== 'vat_payable',
    );
    if (!target) return;
    await setEntryVat(
      tx,
      ctx,
      {
        entryId: entry.id,
        lineId: target.id,
        vatCode: 'none',
        idempotencyKey: ownKey(),
        reason: 'Fuel paid with own money: its VAT is left out of the return.',
      },
      ownerId,
    );
  }
}
