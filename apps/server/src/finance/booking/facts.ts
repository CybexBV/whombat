/**
 * What booking reads before it builds a proposal (docs/architecture/finance.md): an administration's chart as core's
 * `BookingAccount`s, a counterparty's defaults in that administration, and the open items on its receivables and
 * payables. Open items are worked out from the journal (`finance_lines`) and never stored: an item is every line on a
 * receivables or payables account with the same `item_ref`, and what is open is their sum, so a partial payment leaves
 * the rest open and a reversal puts it back. Reads only; inside a command they read the command's transaction.
 */
import type { AccountRole, OpenItem, VatCode } from '@whombat/core';
import {
  type BookingAccount,
  type BookingCounterparty,
  itemRefFor,
  type OpenItemFacts,
} from '@whombat/core/finance';
import { and, asc, desc, eq, inArray, isNotNull, lte, type SQL, sql } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import {
  financeAccounts,
  financeAdministrations,
  financeCounterparties,
  financeDossiers,
  financeEntries,
  financeLines,
  financePostings,
  financeProposals,
  financeQuestions,
} from '../../db/schema/index';
import { notFound } from '../../lib/errors';
import { inSnapshot } from '../ledger/snapshot';
import { exactCents } from '../reports/balances';
import type { AccountRow, AdministrationRow } from '../views';

type Reader = Db | Tx;

export interface BookingChart {
  administration: AdministrationRow;
  accounts: AccountRow[];
  /** Core's view of the chart. */
  booking: BookingAccount[];
  byCode: Map<string, AccountRow>;
  byId: Map<string, AccountRow>;
  role(role: AccountRole): AccountRow | null;
}

export async function bookingChart(db: Reader, burrowId: string, adminId: string): Promise<BookingChart> {
  const [administration] = await db
    .select()
    .from(financeAdministrations)
    .where(and(eq(financeAdministrations.id, adminId), eq(financeAdministrations.burrowId, burrowId)));
  if (!administration) throw notFound('Administration');
  const accounts = await db
    .select()
    .from(financeAccounts)
    .where(eq(financeAccounts.adminId, adminId))
    .orderBy(asc(financeAccounts.code));
  const byCode = new Map(accounts.map((a) => [a.code, a]));
  return {
    administration,
    accounts,
    booking: accounts.map((a) => ({
      code: a.code,
      type: a.type,
      role: a.role as AccountRole | null,
      activeFrom: a.activeFrom,
      activeUntil: a.activeUntil,
    })),
    byCode,
    byId: new Map(accounts.map((a) => [a.id, a])),
    role: (role) => accounts.find((a) => a.role === role) ?? null,
  };
}

/**
 * A counterparty as core's booking sees it in one administration: its default account there, and its default VAT
 * code there, else the default VAT code of that account in the chart.
 */
export async function bookingCounterparty(
  db: Reader,
  chart: BookingChart,
  counterpartyId: string | null,
): Promise<(BookingCounterparty & { ibans: string[] }) | null> {
  if (!counterpartyId) return null;
  const [row] = await db
    .select()
    .from(financeCounterparties)
    .where(eq(financeCounterparties.id, counterpartyId));
  if (!row) return null;
  const adminId = chart.administration.id;
  const code = row.defaultAccountCode[adminId] ?? null;
  // A default that no longer names an account of the chart is no default.
  const account = code ? (chart.byCode.get(code) ?? null) : null;
  const vat: VatCode | null = row.defaultVatCode[adminId] ?? account?.defaultVatCode ?? null;
  return {
    id: row.id,
    name: row.name,
    defaultAccountCode: account?.code ?? null,
    defaultVatCode: vat,
    vatId: row.vatId,
    country: row.country,
    ibans: row.ibans,
  };
}

/** An open item with what matching and the report need beside core's facts (`currency` is its books' own). */
export interface OpenItemRow extends OpenItemFacts {
  administrationId: string;
  /** The day of its first line. */
  entryDate: string;
  /**
   * What the item came to in its own direction before payments (invoices and credit notes on it), less what reversals
   * took back. An opening balance's item is what the opening imports posted on it, corrections and their reversals
   * included: what is open apart from that was paid (or settled another way).
   */
  original: number;
  dossierId: string | null;
  /** The invoice's due date, from its dossier's fields. */
  dueDate: string | null;
}

/**
 * The open items of administrations on a day (every line dated on or before it), with their counterparty's name
 * and IBANs, the invoice number as written, the dossier the first booking came from and the books' currency their
 * amounts are in. Items that are settled (their lines add up to zero) are left out. Read in one snapshot, so an item's
 * balance and its invoice never come from either side of a posting.
 */
export async function openItems(
  db: Reader,
  adminIds: readonly string[],
  options: { at?: string; side?: 'receivable' | 'payable' } = {},
): Promise<OpenItemRow[]> {
  if (adminIds.length === 0) return [];
  return inSnapshot(db, (snapshot) => readOpenItems(snapshot, adminIds, options));
}

async function readOpenItems(
  db: Reader,
  adminIds: readonly string[],
  options: { at?: string; side?: 'receivable' | 'payable' },
): Promise<OpenItemRow[]> {
  const roles =
    options.side === 'receivable'
      ? ['receivables']
      : options.side === 'payable'
        ? ['payables']
        : ['receivables', 'payables'];
  const where: SQL[] = [
    inArray(financeLines.adminId, [...adminIds]),
    isNotNull(financeLines.itemRef),
    inArray(financeAccounts.role, roles),
    ...(options.at ? [lte(financeEntries.entryDate, options.at)] : []),
  ];
  // What an opening import posts on an item says what the item came to on the books' first day: a later opening file
  // that corrects it (€100 to €80) changes what it came to, both ways, and is never a payment of it. Reversing such an
  // entry undoes that change the same way (the correction reversed, it came to €100 again), so it counts as one too.
  const opening = sql`(${financeEntries.kind} = 'opening' and (${financeEntries.importId} is not null or exists (
    select 1 from finance_entries brought where brought.id = ${financeEntries.reversesEntryId}
      and brought.kind = 'opening' and brought.import_id is not null)))`;
  const sums = await db
    .select({
      adminId: financeLines.adminId,
      itemRef: sql<string>`${financeLines.itemRef}`,
      role: sql<string>`${financeAccounts.role}`,
      // Sums are exact or refused (`too_large`), never rounded to the nearest number.
      balance: sql<number>`coalesce(sum(${financeLines.debit} - ${financeLines.credit}), 0)`.mapWith(
        exactCents,
      ),
      // A reversal's lines take back the side of what they undo, so they come off the original rather than add to it.
      debits:
        sql<number>`coalesce(sum(case when ${opening} then ${financeLines.debit} - ${financeLines.credit}
        when ${financeEntries.reversesEntryId} is null then ${financeLines.debit}
        else -${financeLines.credit} end), 0)`.mapWith(exactCents),
      credits:
        sql<number>`coalesce(sum(case when ${opening} then ${financeLines.credit} - ${financeLines.debit}
        when ${financeEntries.reversesEntryId} is null then ${financeLines.credit}
        else -${financeLines.debit} end), 0)`.mapWith(exactCents),
      firstDate: sql<string>`min(${financeEntries.entryDate})::text`,
      counterpartyId: sql<string | null>`max(${financeLines.counterpartyId})`,
    })
    .from(financeLines)
    .innerJoin(financeAccounts, eq(financeAccounts.id, financeLines.accountId))
    .innerJoin(financeEntries, eq(financeEntries.id, financeLines.entryId))
    .where(and(...where))
    .groupBy(financeLines.adminId, financeLines.itemRef, financeAccounts.role)
    .having(sql`sum(${financeLines.debit} - ${financeLines.credit}) <> 0`);
  if (sums.length === 0) return [];

  // The first booking of each item on its own side: its invoice number as written and the dossier it came from. A
  // supplier who is also a customer can have the same number on both sides, and each keeps its own invoice.
  const refs = [...new Set(sums.map((s) => s.itemRef))];
  const firsts = await db
    .selectDistinctOn([financeLines.adminId, financeLines.itemRef, financeAccounts.role], {
      adminId: financeLines.adminId,
      itemRef: sql<string>`${financeLines.itemRef}`,
      role: sql<string>`${financeAccounts.role}`,
      invoiceNumber: financeProposals.invoiceNumber,
      dossierId: financeProposals.dossierId,
      paymentReference: sql<string | null>`${financeDossiers.fields} ->> 'paymentReference'`,
      dueDate: sql<string | null>`${financeDossiers.fields} ->> 'dueDate'`,
    })
    .from(financeLines)
    .innerJoin(financeAccounts, eq(financeAccounts.id, financeLines.accountId))
    .innerJoin(financeEntries, eq(financeEntries.id, financeLines.entryId))
    .leftJoin(financePostings, eq(financePostings.id, financeEntries.postingId))
    .leftJoin(financeProposals, eq(financeProposals.id, financePostings.proposalId))
    .leftJoin(financeDossiers, eq(financeDossiers.id, financeProposals.dossierId))
    .where(
      and(
        inArray(financeLines.adminId, [...adminIds]),
        inArray(financeLines.itemRef, refs),
        inArray(financeAccounts.role, roles),
      ),
    )
    .orderBy(
      financeLines.adminId,
      financeLines.itemRef,
      financeAccounts.role,
      asc(financeEntries.entryDate),
      asc(financeEntries.number),
    );
  const first = new Map(firsts.map((f) => [`${f.adminId} ${f.itemRef} ${f.role}`, f]));
  const partyIds = [...new Set(sums.flatMap((s) => (s.counterpartyId ? [s.counterpartyId] : [])))];
  const parties =
    partyIds.length === 0
      ? []
      : await db
          .select({
            id: financeCounterparties.id,
            name: financeCounterparties.name,
            ibans: financeCounterparties.ibans,
          })
          .from(financeCounterparties)
          .where(inArray(financeCounterparties.id, partyIds));
  const party = new Map(parties.map((p) => [p.id, p]));
  const books = await db
    .select({ id: financeAdministrations.id, currency: financeAdministrations.baseCurrency })
    .from(financeAdministrations)
    .where(inArray(financeAdministrations.id, [...new Set(sums.map((s) => s.adminId))]));
  const currencyOf = new Map(books.map((b) => [b.id, b.currency]));

  return sums
    .map((s): OpenItemRow => {
      const side = s.role === 'receivables' ? 'receivable' : 'payable';
      const f = first.get(`${s.adminId} ${s.itemRef} ${s.role}`);
      const p = s.counterpartyId ? party.get(s.counterpartyId) : undefined;
      return {
        administrationId: s.adminId,
        itemRef: s.itemRef,
        side,
        counterpartyId: s.counterpartyId,
        counterpartyName: p?.name ?? null,
        // An item an import brought has no proposal: its key holds the number as compared.
        invoiceNumber: f?.invoiceNumber ?? invoiceNumberOfRef(s.itemRef),
        open: side === 'receivable' ? s.balance : -s.balance,
        currency: currencyOf.get(s.adminId) ?? 'EUR',
        original: side === 'receivable' ? s.debits : s.credits,
        paymentReference: f?.paymentReference ?? null,
        counterpartyIbans: p?.ibans ?? [],
        endToEndId: null,
        entryDate: s.firstDate,
        dossierId: f?.dossierId ?? null,
        // The fields were checked against the contract when stored; a value that isn't a day is no due date.
        dueDate: f?.dueDate && /^\d{4}-\d{2}-\d{2}$/.test(f.dueDate) ? f.dueDate : null,
      };
    })
    .sort((a, b) => a.entryDate.localeCompare(b.entryDate) || a.itemRef.localeCompare(b.itemRef));
}

/** The invoice number part of an item key (`fcp_…:INV2027001`), as compared. */
export function invoiceNumberOfRef(itemRef: string): string | null {
  const at = itemRef.indexOf(':');
  return at >= 0 && at < itemRef.length - 1 ? itemRef.slice(at + 1) : null;
}

export function toOpenItem(row: OpenItemRow): OpenItem {
  return {
    itemRef: row.itemRef,
    side: row.side,
    counterpartyId: row.counterpartyId,
    counterpartyName: row.counterpartyName,
    invoiceNumber: row.invoiceNumber,
    entryDate: row.entryDate,
    original: row.original,
    open: row.open,
    dossierId: row.dossierId,
    dueDate: row.dueDate,
  };
}

/** Why a credit note's link can't settle the invoice it points to. */
export type CreditLinkMisfit = 'not_invoice' | 'other_party' | 'other_currency' | 'no_item' | 'not_open';

/**
 * Where a credit note's open-item line books. `none`: it has no link, so the number it names decides, as for any
 * credit note. `item`: the item of the invoice it is linked to; the owner's link wins over the number the credit note
 * names. `ask`: the link can't settle that item safely, so the owner decides before any draft and nothing posts
 * against the number instead.
 */
export type CreditItem =
  | { link: 'none' }
  | { link: 'item'; itemRef: string }
  | { link: 'ask'; why: CreditLinkMisfit };

type DossierFacts = typeof financeDossiers.$inferSelect;

/** The invoice kind each credit note settles. */
const CREDITED_KIND: Partial<Record<string, DossierFacts['kind']>> = {
  purchase_credit_note: 'purchase_invoice',
  sales_credit_note: 'sales_invoice',
};

/** Statuses of a dossier that is no live invoice: nothing to settle. */
const SET_ASIDE = new Set<string>(['duplicate', 'not_invoice', 'error']);

/**
 * The item a linked credit note settles (see `CreditItem`). The link fits when it points to a live invoice of the
 * credit note's own side in its business, from the same supplier (or customer), in the same currency, with an item:
 * the one its booking opened, or while it isn't booked, the one its number will open. A booked invoice must still have
 * at least the credit note open (in the books' currency; in another currency, anything open), unless the owner said to
 * book it anyway: a credit note on a paid invoice is money the other side owes back, which is theirs to decide.
 */
export async function creditItem(
  db: Reader,
  note: Pick<DossierFacts, 'id' | 'kind' | 'adminId' | 'counterpartyId' | 'fields' | 'relatedDossierId'>,
): Promise<CreditItem> {
  const invoiceKind = CREDITED_KIND[note.kind];
  if (!invoiceKind || !note.relatedDossierId) return { link: 'none' };
  const ask = (why: CreditLinkMisfit): CreditItem => ({ link: 'ask', why });
  const [invoice] = await db
    .select({
      id: financeDossiers.id,
      kind: financeDossiers.kind,
      status: financeDossiers.status,
      adminId: financeDossiers.adminId,
      counterpartyId: financeDossiers.counterpartyId,
      fields: financeDossiers.fields,
    })
    .from(financeDossiers)
    .where(eq(financeDossiers.id, note.relatedDossierId));
  if (
    !invoice ||
    invoice.kind !== invoiceKind ||
    SET_ASIDE.has(invoice.status) ||
    !note.adminId ||
    invoice.adminId !== note.adminId
  )
    return ask('not_invoice');
  if (!note.counterpartyId || invoice.counterpartyId !== note.counterpartyId) return ask('other_party');
  const [books] = await db
    .select({ currency: financeAdministrations.baseCurrency })
    .from(financeAdministrations)
    .where(eq(financeAdministrations.id, note.adminId));
  const base = books?.currency ?? 'EUR';
  const currency = note.fields.currency ?? base;
  if ((invoice.fields.currency ?? base) !== currency) return ask('other_currency');
  const role = invoiceKind === 'sales_invoice' ? 'receivables' : 'payables';
  const booked = invoice.status === 'booked';
  const itemRef = booked
    ? await bookedItem(db, invoice.id, role)
    : itemRefFor(invoice.counterpartyId, invoice.fields.invoiceNumber);
  if (!itemRef) return ask('no_item');
  // An item's key names its counterparty: one of another counterparty's is never this credit note's to settle.
  if (!itemRef.startsWith(`${note.counterpartyId}:`)) return ask('other_party');
  if (booked) {
    const open = await openOnItem(db, note.adminId, itemRef, role);
    const credit = currency === base ? (note.fields.totalGross ?? note.fields.amountDue) : null;
    const short = open <= 0 || (credit !== null && credit > open);
    if (short && !(await bookedAnyway(db, note.id, note.relatedDossierId))) return ask('not_open');
  }
  return { link: 'item', itemRef };
}

/** The item a booked invoice's latest posting opened on its side; null when it opened none, or more than one. */
async function bookedItem(db: Reader, dossierId: string, role: AccountRole): Promise<string | null> {
  const [posted] = await db
    .select({ entryId: financeProposals.entryId })
    .from(financeProposals)
    .where(and(eq(financeProposals.dossierId, dossierId), eq(financeProposals.status, 'posted')))
    .orderBy(desc(financeProposals.approvedAt), desc(financeProposals.createdAt))
    .limit(1);
  if (!posted?.entryId) return null;
  const refs = await db
    .selectDistinct({ itemRef: financeLines.itemRef })
    .from(financeLines)
    .innerJoin(financeAccounts, eq(financeAccounts.id, financeLines.accountId))
    .where(
      and(
        eq(financeLines.entryId, posted.entryId),
        isNotNull(financeLines.itemRef),
        eq(financeAccounts.role, role),
      ),
    );
  return refs.length === 1 ? (refs[0]?.itemRef ?? null) : null;
}

/** What is open on one item of an administration, in its own direction (as `openItems` works it out). */
async function openOnItem(db: Reader, adminId: string, itemRef: string, role: AccountRole): Promise<number> {
  const [sum] = await db
    .select({
      balance: sql<number>`coalesce(sum(${financeLines.debit} - ${financeLines.credit}), 0)`.mapWith(
        exactCents,
      ),
    })
    .from(financeLines)
    .innerJoin(financeAccounts, eq(financeAccounts.id, financeLines.accountId))
    .where(
      and(
        eq(financeLines.adminId, adminId),
        eq(financeLines.itemRef, itemRef),
        eq(financeAccounts.role, role),
      ),
    );
  const balance = sum?.balance ?? 0;
  return role === 'receivables' ? balance : -balance;
}

/** Whether the owner said to book the credit note on this very invoice although it wasn't open for it. */
async function bookedAnyway(db: Reader, dossierId: string, invoiceId: string): Promise<boolean> {
  const answered = await db
    .select({ answer: financeQuestions.answer })
    .from(financeQuestions)
    .where(
      and(
        eq(financeQuestions.dossierId, dossierId),
        eq(financeQuestions.reason, 'credit_link'),
        eq(financeQuestions.status, 'answered'),
      ),
    );
  return answered.some((q) => q.answer?.accepted === true && q.answer.relatedDossierId === invoiceId);
}
