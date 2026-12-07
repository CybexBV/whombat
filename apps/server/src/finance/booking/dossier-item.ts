/**
 * A booked invoice's or receipt's money, as its page says it in one sentence (`finance.dossiersGet`'s `item`, from session
 * minor 114; docs/architecture/finance.md, the document page): the item its booking opened, what is still open on it
 * after the payments waiting as drafts, and once nothing is, the day its last payment went and how it was booked. While
 * the item asks how it was paid, the question comes as To do's row asks it (`loadItemAsks`, weighed among every waiting
 * item of the business, so it says what To do says), with the payment one press books when the two fit only each other
 * (`pairOfLine`, as To do weighs it). Reads only.
 */
import type { FinanceDossierItem, FinanceDossierPaidBy, FinanceTodoPair } from '@whombat/core';
import { bankLinePaidOn } from '@whombat/core/finance';
import { and, desc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import type { Db } from '../../db/client';
import {
  financeAccounts,
  financeAdministrations,
  financeBankLines,
  financeEntries,
  financeLines,
  financePostings,
  financeProposals,
} from '../../db/schema/index';
import { toFinanceBankLine } from '../bank/views';
import { type DossierRow, toFinanceDossierSummary } from '../documents/views';
import { ASKING_KINDS, askForMinor, loadItemAsks } from '../receipts/asks';
import { pairOfLine } from '../todo-pairs';
import { openItems } from './facts';
import { itemReservationKey, loadItemReservations } from './reservations';

/** The kinds whose booking opens an item the page speaks of: what is bought or sold, and a receipt. */
const ITEM_KINDS: ReadonlySet<string> = new Set(['purchase_invoice', 'receipt', 'sales_invoice']);

type Side = FinanceDossierItem['side'];

/** The item a booked document's own unreversed booking opened in its business, and on which side. */
async function bookedItemOf(db: Db, row: DossierRow): Promise<{ itemRef: string; side: Side } | null> {
  if (!row.adminId) return null;
  const [accounts, own] = await Promise.all([
    db
      .select({ code: financeAccounts.code, role: financeAccounts.role })
      .from(financeAccounts)
      .where(
        and(
          eq(financeAccounts.adminId, row.adminId),
          inArray(financeAccounts.role, ['receivables', 'payables']),
        ),
      ),
    db
      .select({ lines: financeProposals.lines })
      .from(financeProposals)
      .where(
        and(
          eq(financeProposals.dossierId, row.id),
          eq(financeProposals.adminId, row.adminId),
          eq(financeProposals.status, 'posted'),
          isNotNull(financeProposals.entryId),
          sql`not exists (select 1 from finance_entries rev where rev.reverses_entry_id = ${financeProposals.entryId})`,
        ),
      ),
  ]);
  const sideOf = new Map(
    accounts.map((a) => [a.code, a.role === 'receivables' ? ('receivable' as const) : ('payable' as const)]),
  );
  for (const p of own)
    for (const l of p.lines) {
      const side = sideOf.get(l.accountCode);
      if (l.itemRef && side) return { itemRef: l.itemRef, side };
    }
  return null;
}

/**
 * The newest booking that settled the item, other than the document's own: its day (a bank payment's by the day the
 * money went, a card payment's own day) and how it was booked.
 */
async function lastPayment(
  db: Db,
  row: DossierRow,
  itemRef: string,
): Promise<{ on: string; by: FinanceDossierPaidBy } | null> {
  const [last] = await db
    .select({
      entryDate: financeEntries.entryDate,
      origin: financeProposals.origin,
      lineDate: financeBankLines.bookingDate,
      lineWords: financeBankLines.description,
    })
    .from(financeLines)
    .innerJoin(financeAccounts, eq(financeAccounts.id, financeLines.accountId))
    .innerJoin(financeEntries, eq(financeEntries.id, financeLines.entryId))
    .innerJoin(financePostings, eq(financePostings.id, financeEntries.postingId))
    .innerJoin(financeProposals, eq(financeProposals.id, financePostings.proposalId))
    .leftJoin(financeBankLines, eq(financeBankLines.proposalId, financeProposals.id))
    .where(
      and(
        eq(financeLines.adminId, row.adminId as string),
        eq(financeLines.itemRef, itemRef),
        inArray(financeAccounts.role, ['receivables', 'payables']),
        isNull(financeEntries.reversesEntryId),
        sql`not exists (select 1 from finance_entries rev where rev.reverses_entry_id = ${financeEntries.id})`,
        sql`${financeProposals.dossierId} is distinct from ${row.id}`,
      ),
    )
    .orderBy(desc(financeEntries.entryDate), desc(financeEntries.number))
    .limit(1);
  if (!last) return null;
  if (last.lineDate)
    return { on: bankLinePaidOn({ bookingDate: last.lineDate, description: last.lineWords }), by: 'bank' };
  const origin = last.origin;
  return {
    on: last.entryDate,
    by: origin?.kind === 'item_answer' ? origin.answer : 'other',
  };
}

/** The payment one press books with the item, when the line its question points to fits it and nothing else. */
async function itemPair(
  db: Db,
  row: DossierRow,
  ask: NonNullable<FinanceDossierItem['ask']>,
  protocolMinor: number | undefined,
): Promise<FinanceTodoPair | null> {
  if (!ask.paidBy) return null;
  const [line] = await db.select().from(financeBankLines).where(eq(financeBankLines.id, ask.paidBy.id));
  if (!line) return null;
  const pair = await pairOfLine(db, row.burrowId, line);
  if (
    pair?.kind !== 'item' ||
    pair.itemRef !== ask.itemRef ||
    pair.administrationId !== row.adminId ||
    pair.open !== ask.open
  )
    return null;
  return {
    bankLine: toFinanceBankLine(line, protocolMinor),
    dossier: toFinanceDossierSummary(row, ask.counterpartyName, 0),
    proposal: null,
    item: { itemRef: pair.itemRef, side: pair.side, open: pair.open },
  };
}

/**
 * A booked invoice's or receipt's money (see the header); null for another kind, a document not booked, or one whose
 * booking opened no item. `today` is the business's day, which the question reads as To do does.
 */
export async function dossierItem(
  db: Db,
  row: DossierRow,
  today: string,
  protocolMinor: number | undefined,
): Promise<FinanceDossierItem | null> {
  if (row.status !== 'booked' || !row.adminId || !ITEM_KINDS.has(row.kind)) return null;
  const booked = await bookedItemOf(db, row);
  if (!booked) return null;
  const [open] = await openItems(db, [row.adminId], { itemRefs: [booked.itemRef], side: booked.side });
  if (!open) {
    const [admin] = await db
      .select({ currency: financeAdministrations.baseCurrency })
      .from(financeAdministrations)
      .where(eq(financeAdministrations.id, row.adminId));
    return {
      side: booked.side,
      open: 0,
      currency: admin?.currency ?? 'EUR',
      paymentDrafted: false,
      paid: await lastPayment(db, row, booked.itemRef),
      ask: null,
      pair: null,
    };
  }
  const reservations = await loadItemReservations(db, row.burrowId, [open]);
  const held = reservations.byItem.get(itemReservationKey(open.administrationId, open.side, open.itemRef));
  const remaining = held?.remaining ?? open.open;
  const asks =
    booked.side === 'payable' && ASKING_KINDS.has(row.kind) && remaining > 0
      ? await loadItemAsks(db, row.burrowId, { adminId: row.adminId, itemRef: booked.itemRef, today })
      : [];
  const found = asks.find((a) => a.ask.dossierId === row.id)?.ask ?? null;
  const ask = found ? askForMinor(found, protocolMinor) : null;
  return {
    side: booked.side,
    open: remaining,
    currency: open.currency,
    paymentDrafted: (held?.reserved ?? 0) > 0,
    paid: null,
    ask,
    pair: ask ? await itemPair(db, row, ask, protocolMinor) : null,
  };
}
