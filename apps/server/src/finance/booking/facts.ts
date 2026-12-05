/**
 * What booking reads before it builds a proposal (docs/architecture/finance.md): an administration's chart as core's
 * `BookingAccount`s, a counterparty's defaults in that administration, and the open items on its receivables and
 * payables. Open items are worked out from the journal (`finance_lines`) and never stored: an item is every line on a
 * receivables or payables account with the same `item_ref`, and what is open is their sum, so a partial payment leaves
 * the rest open and a reversal puts it back. Reads only; inside a command they read the command's transaction.
 */
import type { AccountRole, DossierKind, OpenItem, SupplierChoiceRecord, VatCode } from '@whombat/core';
import {
  type BookingAccount,
  type BookingCounterparty,
  convertMinor,
  currencyExponent,
  invoiceNumberOfRef,
  isDossierItemRef,
  isFxRate,
  isReverseCharge,
  itemRefFor,
  MoneyRangeError,
  normalizeIban,
  normalizeInvoiceNumber,
  type OpenItemFacts,
  reverseChargeRateOf,
} from '@whombat/core/finance';
import { FINANCE_GUARDS_MINOR } from '@whombat/protocol/session';
import {
  type AnyColumn,
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  lte,
  ne,
  notInArray,
  or,
  type SQL,
  sql,
} from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import {
  financeAccounts,
  financeAdministrations,
  financeBankLines,
  financeCounterparties,
  financeDossiers,
  financeEntries,
  financeLines,
  financeOpeningItemDates,
  financePeriods,
  financePostings,
  financeProposals,
  financeQuestions,
} from '../../db/schema/index';
import { notFound } from '../../lib/errors';
import { dossiersUsingDossierKey, type LiveTwinInput } from '../documents/twins';
import { invoiceHeldRate } from '../fx/held';
import { openingDatesInForce } from '../imports/opening-dates';
import { inSnapshot } from '../ledger/snapshot';
import { exactCents } from '../reports/balances';
import type { AccountRow, AdministrationRow } from '../views';

export { invoiceNumberOfRef };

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
): Promise<(BookingCounterparty & { ibans: string[]; supplierChoice: SupplierChoiceRecord | null }) | null> {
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
  const learnedVat = row.defaultVatCode[adminId] ?? null;
  // A supplier card's choice that taught no VAT (nothing placed the supplier, or its invoices showed no Dutch rate)
  // left the VAT question open on purpose: the chosen account's own default doesn't answer it. Until a booking teaches a
  // code, or teaches another account, each invoice keeps asking about its VAT.
  const choice = row.supplierChoice[adminId] ?? null;
  const vatLeftOpen =
    !!choice &&
    choice.choice !== 'for_accountant' &&
    choice.vatCode === null &&
    choice.accountCode !== null &&
    choice.accountCode === code;
  const vat: VatCode | null = learnedVat ?? (vatLeftOpen ? null : (account?.defaultVatCode ?? null));
  // The reverse-charge rate counts only beside the reverse-charge code it was learned with.
  const rate =
    learnedVat && isReverseCharge(learnedVat) ? reverseChargeRateOf(row.defaultVatRate[adminId]) : null;
  return {
    id: row.id,
    name: row.name,
    defaultAccountCode: account?.code ?? null,
    defaultVatCode: vat,
    reverseChargeRate: rate,
    vatId: row.vatId,
    country: row.country,
    ibans: row.ibans,
    supplierChoice: choice,
  };
}

/** An open item with what matching and the report need beside core's facts (`currency` is its books' own). */
export interface OpenItemRow extends OpenItemFacts {
  administrationId: string;
  /** The day of the item's winning active line (or its earliest line when none is active). */
  entryDate: string;
  /**
   * What the item came to in its own direction before payments (invoices and credit notes on it), less what reversals
   * took back. An opening balance's item is what the opening imports posted on it, corrections and their reversals
   * included: what is open apart from that was paid (or settled another way).
   */
  original: number;
  dossierId: string | null;
  /** The invoice's due date, from its dossier's fields or an opening import's receivable date. */
  dueDate: string | null;
  /** The kind of the document the item came from (`receipt`, `purchase_invoice`, …), when there is one. */
  documentKind: DossierKind | null;
  /** The date on that document (the dossier's `issueDate`), when there is one. */
  documentDate: string | null;
  /** Distinct active opening documents (dossiers) booked on this item (>1 when two documents share this number). */
  documentCount: number;
}

/**
 * The open items of administrations on a day (every line dated on or before it), with their counterparty's name
 * and IBANs, the invoice number as written, the dossier the item came from, the document's kind and date, how many
 * distinct opening documents were booked on it, and the books' currency their amounts are in. Items that are settled
 * (their lines add up to zero) are left out. Read in one snapshot, so an item's balance and its invoice never come
 * from either side of a posting.
 */
export async function openItems(
  db: Reader,
  adminIds: readonly string[],
  options: { at?: string; side?: 'receivable' | 'payable'; itemRefs?: readonly string[] } = {},
): Promise<OpenItemRow[]> {
  if (adminIds.length === 0) return [];
  if (options.itemRefs && options.itemRefs.length === 0) return [];
  return inSnapshot(db, (snapshot) => readOpenItems(snapshot, adminIds, options));
}

async function readOpenItems(
  db: Reader,
  adminIds: readonly string[],
  options: { at?: string; side?: 'receivable' | 'payable'; itemRefs?: readonly string[] },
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
    ...(options.itemRefs ? [inArray(financeLines.itemRef, [...options.itemRefs])] : []),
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

  // Reversals and entries reversed as of the date read never supply an item's document details or date.
  const activeEntry = and(
    isNull(financeEntries.reversesEntryId),
    options.at
      ? sql`not exists (select 1 from finance_entries rev where rev.reverses_entry_id = ${financeEntries.id} and rev.entry_date <= ${options.at})`
      : sql`not exists (select 1 from finance_entries rev where rev.reverses_entry_id = ${financeEntries.id})`,
  );
  const openingDir = sql`((${financeAccounts.role} = 'receivables' and ${financeLines.debit} > 0) or (${financeAccounts.role} = 'payables' and ${financeLines.credit} > 0))`;
  // Order: a document's line in the side's opening direction (an invoice beats an earlier credit note or payment),
  // else an opening balance's line in that direction (an imported invoice: a later partial credit note on it never
  // takes its place), else another document's line (a standalone credit note), else the earliest line in the opening
  // direction, else the earliest line.
  const priority = sql<number>`case
    when ${financeProposals.dossierId} is not null and ${openingDir} then 1
    when ${financeEntries.kind} = 'opening' and ${openingDir} then 2
    when ${financeProposals.dossierId} is not null then 3
    when ${openingDir} then 4
    else 5
  end`;
  // The open items, and below their counterparties and opening due dates, go as one array each rather than a parameter
  // per item: a busy year has more open items than one query can carry as parameters.
  const refs = [...new Set(sums.map((s) => s.itemRef))];
  const itemFilter = and(
    inArray(financeLines.adminId, [...adminIds]),
    sql`${financeLines.itemRef} = any(${sql.param(refs)}::text[])`,
    inArray(financeAccounts.role, roles),
    ...(options.at ? [lte(financeEntries.entryDate, options.at)] : []),
    activeEntry,
  );
  const partyIds = [...new Set(sums.flatMap((s) => (s.counterpartyId ? [s.counterpartyId] : [])))];
  const [firsts, docCounts, parties, books, openingDates] = await Promise.all([
    db
      .selectDistinctOn([financeLines.adminId, financeLines.itemRef, financeAccounts.role], {
        adminId: financeLines.adminId,
        itemRef: sql<string>`${financeLines.itemRef}`,
        role: sql<string>`${financeAccounts.role}`,
        entryDate: financeEntries.entryDate,
        invoiceNumber: financeProposals.invoiceNumber,
        dossierId: financeProposals.dossierId,
        documentKind: financeDossiers.kind,
        documentDate: sql<string | null>`${financeDossiers.fields} ->> 'issueDate'`,
        paymentReference: sql<string | null>`${financeDossiers.fields} ->> 'paymentReference'`,
        dueDate: sql<string | null>`${financeDossiers.fields} ->> 'dueDate'`,
      })
      .from(financeLines)
      .innerJoin(financeAccounts, eq(financeAccounts.id, financeLines.accountId))
      .innerJoin(financeEntries, eq(financeEntries.id, financeLines.entryId))
      .leftJoin(financePostings, eq(financePostings.id, financeEntries.postingId))
      .leftJoin(financeProposals, eq(financeProposals.id, financePostings.proposalId))
      .leftJoin(financeDossiers, eq(financeDossiers.id, financeProposals.dossierId))
      .where(itemFilter)
      .orderBy(
        financeLines.adminId,
        financeLines.itemRef,
        financeAccounts.role,
        asc(priority),
        asc(financeEntries.entryDate),
        asc(financeEntries.number),
        asc(financeLines.lineNo),
      ),
    db
      .select({
        adminId: financeLines.adminId,
        itemRef: sql<string>`${financeLines.itemRef}`,
        role: sql<string>`${financeAccounts.role}`,
        count: sql<number>`count(distinct ${financeProposals.dossierId})::int`,
      })
      .from(financeLines)
      .innerJoin(financeAccounts, eq(financeAccounts.id, financeLines.accountId))
      .innerJoin(financeEntries, eq(financeEntries.id, financeLines.entryId))
      .innerJoin(financePostings, eq(financePostings.id, financeEntries.postingId))
      .innerJoin(financeProposals, eq(financeProposals.id, financePostings.proposalId))
      .where(and(itemFilter, isNotNull(financeProposals.dossierId), openingDir))
      .groupBy(financeLines.adminId, financeLines.itemRef, financeAccounts.role),
    partyIds.length === 0
      ? []
      : db
          .select({
            id: financeCounterparties.id,
            name: financeCounterparties.name,
            ibans: financeCounterparties.ibans,
          })
          .from(financeCounterparties)
          .where(sql`${financeCounterparties.id} = any(${sql.param(partyIds)}::text[])`),
    db
      .select({ id: financeAdministrations.id, currency: financeAdministrations.baseCurrency })
      .from(financeAdministrations)
      .where(inArray(financeAdministrations.id, [...new Set(sums.map((s) => s.adminId))])),
    roles.includes('receivables')
      ? db
          .select({
            adminId: financeOpeningItemDates.adminId,
            itemRef: financeOpeningItemDates.itemRef,
            dueDate: financeOpeningItemDates.dueDate,
          })
          .from(financeOpeningItemDates)
          .where(
            and(
              inArray(financeOpeningItemDates.adminId, [...adminIds]),
              sql`${financeOpeningItemDates.itemRef} = any(${sql.param(refs)}::text[])`,
              openingDatesInForce(),
            ),
          )
      : [],
  ]);
  const first = new Map(firsts.map((f) => [`${f.adminId} ${f.itemRef} ${f.role}`, f]));
  const docCount = new Map(docCounts.map((c) => [`${c.adminId} ${c.itemRef} ${c.role}`, c.count]));
  const party = new Map(parties.map((p) => [p.id, p]));
  const currencyOf = new Map(books.map((b) => [b.id, b.currency]));
  const openingDueOf = new Map(openingDates.map((d) => [`${d.adminId} ${d.itemRef}`, d.dueDate]));

  return sums
    .map((s): OpenItemRow => {
      const side = s.role === 'receivables' ? 'receivable' : 'payable';
      const key = `${s.adminId} ${s.itemRef} ${s.role}`;
      const f = first.get(key);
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
        entryDate: f?.entryDate ?? s.firstDate,
        dossierId: f?.dossierId ?? null,
        // The fields were checked against the contract when stored; fall back to an opening import's receivable due date.
        dueDate:
          f?.dueDate && /^\d{4}-\d{2}-\d{2}$/.test(f.dueDate)
            ? f.dueDate
            : side === 'receivable'
              ? (openingDueOf.get(`${s.adminId} ${s.itemRef}`) ?? null)
              : null,
        documentKind: (f?.documentKind as DossierKind | null) ?? null,
        documentDate: f?.documentDate && /^\d{4}-\d{2}-\d{2}$/.test(f.documentDate) ? f.documentDate : null,
        documentCount: docCount.get(key) ?? 0,
      };
    })
    .sort((a, b) => a.entryDate.localeCompare(b.entryDate) || a.itemRef.localeCompare(b.itemRef));
}

/** The counterparty id part of an item key (`fcp_…:INV2027001`), or null when malformed. */
export function counterpartyIdOfRef(itemRef: string | null | undefined): string | null {
  if (!itemRef) return null;
  const at = itemRef.indexOf(':');
  return at > 0 ? itemRef.slice(0, at) : null;
}

/** Whether a caller's session minor knows the bank-line guard fields (`OpenItem.documentKind` / `documentDate`). */
const readsGuards = (minor: number | undefined): boolean =>
  minor === undefined || minor >= FINANCE_GUARDS_MINOR;

export function toOpenItem(row: OpenItemRow, protocolMinor?: number): OpenItem {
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
    ...(readsGuards(protocolMinor) ? { documentKind: row.documentKind, documentDate: row.documentDate } : {}),
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Posting bounds (first day and closed months) and counterparty IBAN lookup
// ---------------------------------------------------------------------------------------------------------------

/** A business's posting bounds: its books' first day, optional last trading day, and its closed months (`YYYY-MM`). */
export interface PostingBounds {
  startDate: string;
  endedOn?: string | null;
  closedMonths: ReadonlySet<string>;
}

/** Whether a bank line's day falls strictly after a stopped business's `endedOn` day. */
export function lineAfterBusinessEnd(day: string, bounds: PostingBounds | undefined): boolean {
  return Boolean(bounds?.endedOn && day > bounds.endedOn);
}

/**
 * `lineAfterBusinessEnd` in SQL, for a row that may name a bank line (a question, a draft): true when it names none or
 * one dated on or before its business's stop day. Work about a later line waits no more, and comes back when the stop
 * day is cleared or moved past it.
 */
export function notAboutLineAfterBusinessEnd(bankLineId: AnyColumn): SQL {
  return sql`(${bankLineId} is null or not exists (
    select 1 from ${financeBankLines} bl
    join ${financeAdministrations} fa on fa.id = bl.admin_id
    where bl.id = ${bankLineId}
      and fa.ended_on is not null
      and bl.booking_date > fa.ended_on
  ))`;
}

/**
 * Why a bank line or draft dated on `day` can't post in this business: before the books' first day (`before_start`),
 * or in a closed month (`closed_period`); null when the day is open to book.
 */
export function dayBlockedReason(
  day: string,
  bounds: PostingBounds,
): 'before_start' | 'closed_period' | null {
  if (day < bounds.startDate) return 'before_start';
  if (bounds.closedMonths.has(day.slice(0, 7))) return 'closed_period';
  return null;
}

/**
 * Whether a draft dated on `entryDate` can post as far as the business's first day and closed months go.
 * Drafts on days before the first day or in a closed month can never post and reserve nothing of their items.
 */
export function draftDayCanPost(entryDate: string, bounds: PostingBounds): boolean {
  return dayBlockedReason(entryDate, bounds) === null;
}

/** Batched read of `PostingBounds` (first day and closed months) per administration. */
export async function postingBounds(
  db: Reader,
  adminIds: readonly string[],
): Promise<Map<string, PostingBounds>> {
  const unique = [...new Set(adminIds)];
  if (unique.length === 0) return new Map();
  const [admins, closed] = await Promise.all([
    db
      .select({
        id: financeAdministrations.id,
        startDate: financeAdministrations.startDate,
        endedOn: financeAdministrations.endedOn,
      })
      .from(financeAdministrations)
      .where(inArray(financeAdministrations.id, unique)),
    db
      .select({ adminId: financePeriods.adminId, startsOn: financePeriods.startsOn })
      .from(financePeriods)
      .where(and(inArray(financePeriods.adminId, unique), eq(financePeriods.status, 'closed'))),
  ]);
  const monthsByAdmin = new Map<string, Set<string>>();
  for (const row of closed) {
    const set = monthsByAdmin.get(row.adminId) ?? new Set<string>();
    set.add(row.startsOn.slice(0, 7));
    monthsByAdmin.set(row.adminId, set);
  }
  const out = new Map<string, PostingBounds>();
  for (const admin of admins) {
    out.set(admin.id, {
      startDate: admin.startDate,
      endedOn: admin.endedOn,
      closedMonths: monthsByAdmin.get(admin.id) ?? new Set<string>(),
    });
  }
  return out;
}

/** A counterparty known on the box by an IBAN. */
export interface CounterpartyIbanHolder {
  id: string;
  name: string;
}

/**
 * Batched lookup of which counterparties on the box hold each IBAN (normalized, upper case without spaces).
 * Uses the GIN index on `finance_counterparties.ibans` for small batches (including single-draft approval under lock).
 */
export async function counterpartiesByIbans(
  db: Reader,
  burrowId: string,
  ibans: readonly (string | null | undefined)[],
): Promise<Map<string, CounterpartyIbanHolder[]>> {
  const wanted = new Set<string>();
  for (const raw of ibans) {
    const norm = normalizeIban(raw);
    if (norm) wanted.add(norm);
  }
  if (wanted.size === 0) return new Map();
  const list = [...wanted];
  const filter =
    list.length <= 50
      ? or(...list.map((iban) => sql`${financeCounterparties.ibans} @> ${JSON.stringify([iban])}::jsonb`))
      : sql`jsonb_array_length(${financeCounterparties.ibans}) > 0`;
  const rows = await db
    .select({
      id: financeCounterparties.id,
      name: financeCounterparties.name,
      ibans: financeCounterparties.ibans,
    })
    .from(financeCounterparties)
    .where(and(eq(financeCounterparties.burrowId, burrowId), filter))
    .orderBy(asc(financeCounterparties.createdAt), asc(financeCounterparties.id));
  const out = new Map<string, CounterpartyIbanHolder[]>();
  for (const row of rows) {
    for (const raw of row.ibans) {
      const norm = normalizeIban(raw);
      if (!norm || !wanted.has(norm)) continue;
      const holders = out.get(norm) ?? [];
      if (!holders.some((h) => h.id === row.id)) holders.push({ id: row.id, name: row.name });
      out.set(norm, holders);
    }
  }
  return out;
}

/**
 * Returns the other counterparty when `lineIban` is a known IBAN of another counterparty on the box and of none of
 * `itemCounterpartyId`'s own IBANs (a payment provider or factor shared by both returns null); null otherwise.
 */
export function otherCounterpartyForIban(
  lineIban: string | null | undefined,
  itemCounterpartyId: string | null | undefined,
  holdersByIban: ReadonlyMap<string, readonly CounterpartyIbanHolder[]>,
): CounterpartyIbanHolder | null {
  const norm = normalizeIban(lineIban);
  if (!norm) return null;
  const holders = holdersByIban.get(norm);
  if (!holders || holders.length === 0) return null;
  if (itemCounterpartyId && holders.some((h) => h.id === itemCounterpartyId)) return null;
  return holders.find((h) => h.id !== itemCounterpartyId) ?? null;
}

/** Why a credit note's link can't settle the invoice it points to, or why its credited number needs choosing. */
export type CreditLinkMisfit =
  | 'not_invoice'
  | 'other_party'
  | 'other_currency'
  | 'no_item'
  | 'not_open'
  | 'ambiguous'
  /** Only a draft's check says this: a draft following its invoice's rate, which the invoice no longer holds. */
  | 'other_rate'
  /** Only a draft's check says this: a draft that takes nothing off its invoice's item, or adds to it. */
  | 'no_reduction';

/**
 * Where a credit note's open-item line books. `none`: it has no link (and its credited number doesn't fit two live
 * documents), so the number it names decides, as for any credit note. `item`: the item of the document it is linked
 * to; the owner's link wins over the number the credit note names. `ask`: the link can't settle that item safely (or
 * the credited number fits two or more live documents), so the owner decides before any draft and nothing posts against
 * the number instead. A credit note in another currency than its books' linked to a document not booked yet `waits`:
 * it takes the rate that document is booked at, so it books only after it.
 */
export type CreditItem =
  | { link: 'none' }
  | { link: 'item'; itemRef: string; waits?: true }
  | { link: 'ask'; why: CreditLinkMisfit };

type DossierFacts = typeof financeDossiers.$inferSelect;
type SelectReader = Pick<Db | Tx, 'select' | 'selectDistinct'>;

/** The document kinds each credit note settles: a purchase credit note can settle a purchase invoice or a receipt. */
export function creditedKindsOf(kind: string): DossierKind[] | null {
  if (kind === 'purchase_credit_note') return ['purchase_invoice', 'receipt'];
  if (kind === 'sales_credit_note') return ['sales_invoice'];
  return null;
}

/** Statuses of a dossier that is no live document to settle. */
const SET_ASIDE_LIST = ['duplicate', 'not_invoice', 'error'] as const;
const SET_ASIDE = new Set<string>(SET_ASIDE_LIST);

/** Which open-item account role a dossier kind posts on, or null for `other`. */
function itemRoleOfKind(kind: string): 'receivables' | 'payables' | null {
  if (kind === 'sales_invoice' || kind === 'sales_credit_note') return 'receivables';
  if (kind === 'purchase_invoice' || kind === 'receipt' || kind === 'purchase_credit_note') return 'payables';
  return null;
}

/**
 * Rebook rule for `~` keys (batched): for each dossier whose last reversed posting in its current business opened a
 * `~` key on its side for its current counterparty, keeps that `~` key iff something besides the dossier's own
 * postings and their reversals still leaves a non-zero net balance on that item in this business (such as a payment).
 * Never keeps a numbered key, and never crosses into another business.
 */
export async function keptTildeKeys(
  db: SelectReader,
  dossiers: readonly Pick<DossierFacts, 'id' | 'adminId' | 'counterpartyId' | 'kind'>[],
): Promise<Map<string, string>> {
  const eligible = dossiers.filter(
    (d) => d.adminId !== null && d.counterpartyId !== null && itemRoleOfKind(d.kind) !== null,
  );
  const out = new Map<string, string>();
  if (eligible.length === 0) return out;

  const dossierIds = [...new Set(eligible.map((d) => d.id))];
  const adminIds = [...new Set(eligible.map((d) => d.adminId as string))];
  const postedRows = await db
    .select({
      dossierId: financeProposals.dossierId,
      adminId: financeProposals.adminId,
      entryId: financeProposals.entryId,
      isReversed: sql<boolean>`exists (select 1 from finance_entries rev where rev.reverses_entry_id = ${financeProposals.entryId})`,
    })
    .from(financeProposals)
    .where(
      and(
        inArray(financeProposals.dossierId, dossierIds),
        inArray(financeProposals.adminId, adminIds),
        eq(financeProposals.status, 'posted'),
        isNotNull(financeProposals.entryId),
      ),
    )
    .orderBy(desc(financeProposals.approvedAt), desc(financeProposals.createdAt), desc(financeProposals.id));
  if (postedRows.length === 0) return out;

  const ownEntriesByKey = new Map<string, Set<string>>();
  const lastReversedByKey = new Map<string, string>();
  for (const row of postedRows) {
    if (!row.dossierId || !row.entryId) continue;
    const key = `${row.dossierId} ${row.adminId}`;
    const set = ownEntriesByKey.get(key) ?? new Set<string>();
    set.add(row.entryId);
    ownEntriesByKey.set(key, set);
    if (row.isReversed && !lastReversedByKey.has(key)) lastReversedByKey.set(key, row.entryId);
  }
  const reversedEntryIds = [
    ...new Set(
      eligible.flatMap((d) => {
        const entryId = lastReversedByKey.get(`${d.id} ${d.adminId}`);
        return entryId ? [entryId] : [];
      }),
    ),
  ];
  if (reversedEntryIds.length === 0) return out;

  const revLines = await db
    .selectDistinct({
      entryId: financeLines.entryId,
      adminId: financeLines.adminId,
      role: financeAccounts.role,
      itemRef: financeLines.itemRef,
    })
    .from(financeLines)
    .innerJoin(financeAccounts, eq(financeAccounts.id, financeLines.accountId))
    .where(
      and(
        inArray(financeLines.entryId, reversedEntryIds),
        isNotNull(financeLines.itemRef),
        inArray(financeAccounts.role, ['receivables', 'payables']),
      ),
    );

  const candidates: {
    dossierId: string;
    adminId: string;
    role: 'receivables' | 'payables';
    itemRef: string;
    ownEntries: Set<string>;
  }[] = [];
  for (const d of eligible) {
    const adminId = d.adminId as string;
    const role = itemRoleOfKind(d.kind) as 'receivables' | 'payables';
    const key = `${d.id} ${adminId}`;
    const revEntryId = lastReversedByKey.get(key);
    if (!revEntryId) continue;
    const refs = revLines
      .filter((l) => l.entryId === revEntryId && l.adminId === adminId && l.role === role && l.itemRef)
      .map((l) => l.itemRef as string);
    if (refs.length !== 1) continue;
    const ref = refs[0] as string;
    if (!isDossierItemRef(ref) || counterpartyIdOfRef(ref) !== d.counterpartyId) continue;
    candidates.push({
      dossierId: d.id,
      adminId,
      role,
      itemRef: ref,
      ownEntries: ownEntriesByKey.get(key) ?? new Set<string>(),
    });
  }
  if (candidates.length === 0) return out;

  const candAdminIds = [...new Set(candidates.map((c) => c.adminId))];
  const candRefs = [...new Set(candidates.map((c) => c.itemRef))];
  const itemLines = await db
    .select({
      adminId: financeLines.adminId,
      itemRef: financeLines.itemRef,
      role: financeAccounts.role,
      entryId: financeLines.entryId,
      reversesEntryId: financeEntries.reversesEntryId,
      debit: financeLines.debit,
      credit: financeLines.credit,
    })
    .from(financeLines)
    .innerJoin(financeAccounts, eq(financeAccounts.id, financeLines.accountId))
    .innerJoin(financeEntries, eq(financeEntries.id, financeLines.entryId))
    .where(
      and(
        inArray(financeLines.adminId, candAdminIds),
        inArray(financeLines.itemRef, candRefs),
        inArray(financeAccounts.role, ['receivables', 'payables']),
      ),
    );

  for (const c of candidates) {
    let net = 0;
    for (const l of itemLines) {
      if (l.adminId !== c.adminId || l.itemRef !== c.itemRef || l.role !== c.role) continue;
      if (c.ownEntries.has(l.entryId)) continue;
      if (l.reversesEntryId !== null && c.ownEntries.has(l.reversesEntryId)) continue;
      net += l.debit - l.credit;
    }
    if (net !== 0) out.set(c.dossierId, c.itemRef);
  }
  return out;
}

/** Single-dossier helper for `keptTildeKeys`. */
export async function keptTildeKey(
  db: SelectReader,
  dossier: Pick<DossierFacts, 'id' | 'adminId' | 'counterpartyId' | 'kind'>,
): Promise<string | null> {
  return (await keptTildeKeys(db, [dossier])).get(dossier.id) ?? null;
}

/** What `dossierItemRefs` needs to resolve each dossier's item key through `itemRefFor`. */
export type DossierKeyInput = LiveTwinInput & Pick<DossierFacts, 'fields'>;

/**
 * Resolves each dossier's open-item key through the one key function (`itemRefFor`), taking accepted cross-kind
 * twin pairs (`useDossierKey`) and the rebook rule (`keptTildeKey`) into account. Batched.
 */
export async function dossierItemRefs(
  db: SelectReader,
  dossiers: readonly DossierKeyInput[],
): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  if (dossiers.length === 0) return out;
  const [useDossierKeySet, keptMap] = await Promise.all([
    dossiersUsingDossierKey(db, dossiers),
    keptTildeKeys(db, dossiers),
  ]);
  for (const d of dossiers) {
    const isCredit = d.kind === 'purchase_credit_note' || d.kind === 'sales_credit_note';
    const creditedNumber = isCredit ? normalizeInvoiceNumber(d.fields.creditedInvoiceNumber) : null;
    const itemNumber = creditedNumber ? d.fields.creditedInvoiceNumber : d.fields.invoiceNumber;
    out.set(
      d.id,
      itemRefFor(d.counterpartyId, itemNumber, {
        dossierId: d.id,
        useDossierKey: useDossierKeySet.has(d.id),
        keptTildeKey: keptMap.get(d.id) ?? null,
      }),
    );
  }
  return out;
}

/** Single-dossier helper for `dossierItemRefs`. */
export async function dossierItemRef(db: SelectReader, dossier: DossierKeyInput): Promise<string | null> {
  return (await dossierItemRefs(db, [dossier])).get(dossier.id) ?? null;
}

/**
 * Live documents in the business (and staging) that a credit note's `creditedInvoiceNumber` fits (at most 2 returned).
 * Shared by `creditedInvoice` (auto-link when 1 fits) and `creditItem` (ask `credit_link` when 2+ fit), so both always
 * agree on how many candidates exist.
 */
export async function creditedInvoiceCandidates(
  db: Pick<Db | Tx, 'select'>,
  row: Pick<DossierFacts, 'id' | 'burrowId' | 'adminId' | 'counterpartyId'> & {
    kind: string;
    fields: { creditedInvoiceNumber: string | null };
  },
): Promise<string[]> {
  const kinds = creditedKindsOf(row.kind);
  const number = normalizeInvoiceNumber(row.fields.creditedInvoiceNumber);
  if (!kinds || !number || !row.counterpartyId) return [];
  const found = await db
    .select({ id: financeDossiers.id })
    .from(financeDossiers)
    .where(
      and(
        eq(financeDossiers.burrowId, row.burrowId),
        eq(financeDossiers.counterpartyId, row.counterpartyId),
        inArray(financeDossiers.kind, kinds),
        eq(financeDossiers.invoiceNumberNorm, number),
        notInArray(financeDossiers.status, [...SET_ASIDE_LIST]),
        ne(financeDossiers.id, row.id),
        ...(row.adminId
          ? [or(eq(financeDossiers.adminId, row.adminId), isNull(financeDossiers.adminId))]
          : []),
      ),
    )
    .limit(2);
  return found.map((f) => f.id);
}

/**
 * The item a credit note settles (see `CreditItem`). When unlinked, asks `ambiguous` if its `creditedInvoiceNumber`
 * fits two or more live documents (e.g. an accepted cross-kind pair). When linked, the link fits when it points to a
 * live document of the credit note's credited kinds in its business, from the same supplier (or customer), in the same
 * currency, with an item: the one its active booking opened, or while it isn't booked, the one `dossierItemRef` will
 * open. A booked document must still have at least the credit note open, in the books' currency, unless the owner said
 * to book it anyway. A credit note in another currency counts in euros: as its draft takes them off the item
 * (`heldCredit`, at approval and in the draft's live check), else at the rate the owner gives for it (`atRate`, when
 * planning and drafting at that rate), else at the rate its invoice holds (`invoiceHeldRate`), the rate it is drafted
 * at. A credit that would pass the euros still open asks, as one in euros does.
 */
export async function creditItem(
  db: Reader,
  note: Pick<
    DossierFacts,
    'id' | 'burrowId' | 'kind' | 'adminId' | 'counterpartyId' | 'fields' | 'relatedDossierId'
  >,
  options: { heldCredit?: number; atRate?: string } = {},
): Promise<CreditItem> {
  const kinds = creditedKindsOf(note.kind);
  if (!kinds) return { link: 'none' };
  const ask = (why: CreditLinkMisfit): CreditItem => ({ link: 'ask', why });
  if (!note.relatedDossierId) {
    const candidates = await creditedInvoiceCandidates(db, note);
    return candidates.length >= 2 ? ask('ambiguous') : { link: 'none' };
  }
  const [invoice] = await db
    .select({
      id: financeDossiers.id,
      burrowId: financeDossiers.burrowId,
      kind: financeDossiers.kind,
      status: financeDossiers.status,
      adminId: financeDossiers.adminId,
      counterpartyId: financeDossiers.counterpartyId,
      invoiceNumberNorm: financeDossiers.invoiceNumberNorm,
      fields: financeDossiers.fields,
      createdAt: financeDossiers.createdAt,
    })
    .from(financeDossiers)
    .where(eq(financeDossiers.id, note.relatedDossierId));
  if (
    !invoice ||
    !kinds.includes(invoice.kind as DossierKind) ||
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
  const role = note.kind === 'sales_credit_note' ? 'receivables' : 'payables';
  const booked = invoice.status === 'booked';
  const itemRef = booked
    ? await bookedItem(db, invoice.id, note.adminId, role)
    : await dossierItemRef(db, invoice);
  if (!itemRef) return ask('no_item');
  // An item's key names its counterparty: one of another counterparty's is never this credit note's to settle.
  if (!itemRef.startsWith(`${note.counterpartyId}:`)) return ask('other_party');
  if (booked) {
    const open = await openOnItem(db, note.adminId, itemRef, role);
    const gross = note.fields.totalGross ?? note.fields.amountDue;
    const credit =
      currency === base
        ? gross
        : (options.heldCredit ??
          (await creditInBooks(db, invoice, gross, { currency, base }, options.atRate)));
    const short = open <= 0 || (credit !== null && credit > open);
    if (short && !(await bookedAnyway(db, note.id, note.relatedDossierId))) return ask('not_open');
  }
  return { link: 'item', itemRef, ...(!booked && currency !== base ? { waits: true as const } : {}) };
}

/**
 * The item a booked dossier's latest unreversed posting opened in its own business on its side; null when it opened
 * none, or more than one. Never reads a reversed posting or another business's posting.
 */
async function bookedItem(
  db: Reader,
  dossierId: string,
  adminId: string,
  role: AccountRole,
): Promise<string | null> {
  const [posted] = await db
    .select({ entryId: financeProposals.entryId })
    .from(financeProposals)
    .where(
      and(
        eq(financeProposals.dossierId, dossierId),
        eq(financeProposals.adminId, adminId),
        eq(financeProposals.status, 'posted'),
        isNotNull(financeProposals.entryId),
        sql`not exists (select 1 from finance_entries rev where rev.reverses_entry_id = ${financeProposals.entryId})`,
      ),
    )
    .orderBy(desc(financeProposals.approvedAt), desc(financeProposals.createdAt), desc(financeProposals.id))
    .limit(1);
  if (!posted?.entryId) return null;
  const refs = await db
    .selectDistinct({ itemRef: financeLines.itemRef })
    .from(financeLines)
    .innerJoin(financeAccounts, eq(financeAccounts.id, financeLines.accountId))
    .where(
      and(
        eq(financeLines.entryId, posted.entryId),
        eq(financeLines.adminId, adminId),
        isNotNull(financeLines.itemRef),
        eq(financeAccounts.role, role),
      ),
    );
  return refs.length === 1 ? (refs[0]?.itemRef ?? null) : null;
}

/**
 * A credit note's amount in the books' currency at `atRate` when given, else at the rate its invoice holds; null while
 * that holds none, or the amount can't be held.
 */
async function creditInBooks(
  db: Reader,
  invoice: Parameters<typeof invoiceHeldRate>[1],
  gross: number | null,
  currencies: { currency: string; base: string },
  atRate?: string,
): Promise<number | null> {
  if (gross === null) return null;
  const rate = atRate ?? (await invoiceHeldRate(db, invoice, currencies.base))?.rate;
  if (!rate || !isFxRate(rate)) return null;
  try {
    return convertMinor(gross, rate, {
      from: currencyExponent(currencies.currency),
      to: currencyExponent(currencies.base),
    });
  } catch (err) {
    if (err instanceof MoneyRangeError) return null;
    throw err;
  }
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
