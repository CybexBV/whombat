/**
 * Items settled in the last two years (and open items pending drafts take in full), shared by the matcher, To do and
 * `finance.bankLines` (docs/architecture/finance.md): a bank line whose reference (under the short-reference rule)
 * hits only an item already paid or being paid isn't drafted onto another item of the same supplier and amount.
 *
 * One batched read per call (`settledItems`), never per bank line; pure predicates (`settledItemHit`,
 * `hitsOnlySettledItem`) apply the same mention, short-reference and counterparty rules everywhere.
 */
import {
  type BankLineFacts,
  counterpartyNamesMatch,
  daysInMonth,
  isStrongReference,
  mentionsReference,
  normalizeIban,
  normalizeInvoiceNumber,
  type OpenItemFacts,
  scoreBankMatch,
} from '@whombat/core/finance';
import { and, asc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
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
} from '../../db/schema/index';
import { inSnapshot } from '../ledger/snapshot';
import { exactCents } from '../reports/balances';
import { invoiceNumberOfRef, type OpenItemRow } from './facts';

type Reader = Db | Tx;

/** A settled (or pending-settled) item as the matcher, To do and `finance.bankLines` weigh a bank line against it. */
export interface SettledItemFacts {
  administrationId: string;
  itemRef: string;
  side: 'receivable' | 'payable';
  counterpartyId: string | null;
  counterpartyName: string | null;
  counterpartyIbans: readonly string[];
  invoiceNumber: string | null;
  paymentReference: string | null;
  currency: string;
  /**
   * The item's original amount in its opening direction (active document lines in the opening direction less credit
   * notes, or opening import lines), used by the short-reference rule's exact-amount leg.
   */
  original: number;
  /** What the bill came to before part payments, when `original` is what pending drafts take of it. */
  billed?: number;
  /**
   * Day of the item's last active journal line (`YYYY-MM-DD`), for the two-year window.
   * Null for an open item taken in full by pending drafts (being paid now, always within the window).
   */
  lastDate: string | null;
}

/** Calendar day two years before `day` (`YYYY-MM-DD`), clamping 29 February to 28 February in non-leap years. */
export function twoYearsBefore(day: string): string {
  const year = Number(day.slice(0, 4)) - 2;
  const month = Number(day.slice(5, 7));
  const d = Math.min(Number(day.slice(8, 10)), daysInMonth(year, month));
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/**
 * Batched read of every settled item (`sum(debit - credit) = 0`, with at least one active non-reversed line) for
 * `adminIds`. When `since` is given (e.g. `twoYearsBefore(earliestLineDate)`), items whose last active line is older
 * than `since` are filtered out in SQL. One snapshot, batched per call, never per line.
 */
export async function settledItems(
  db: Reader,
  adminIds: readonly string[],
  options: { since?: string } = {},
): Promise<SettledItemFacts[]> {
  const unique = [...new Set(adminIds)];
  if (unique.length === 0) return [];
  return inSnapshot(db, (snapshot) => readSettledItems(snapshot, unique, options));
}

async function readSettledItems(
  db: Reader,
  adminIds: readonly string[],
  options: { since?: string },
): Promise<SettledItemFacts[]> {
  const roles = ['receivables', 'payables'] as const;
  const activeEntry = sql`(${financeEntries.reversesEntryId} is null and not exists (
    select 1 from finance_entries rev where rev.reverses_entry_id = ${financeEntries.id}))`;
  const lastActive = sql<
    string | null
  >`max(case when ${activeEntry} then ${financeEntries.entryDate} end)::text`;
  const settled = await db
    .select({
      adminId: financeLines.adminId,
      itemRef: sql<string>`${financeLines.itemRef}`,
      role: sql<string>`${financeAccounts.role}`,
      lastDate: lastActive,
      counterpartyId: sql<string | null>`max(${financeLines.counterpartyId})`,
    })
    .from(financeLines)
    .innerJoin(financeAccounts, eq(financeAccounts.id, financeLines.accountId))
    .innerJoin(financeEntries, eq(financeEntries.id, financeLines.entryId))
    .where(
      and(
        inArray(financeLines.adminId, [...adminIds]),
        isNotNull(financeLines.itemRef),
        inArray(financeAccounts.role, [...roles]),
      ),
    )
    .groupBy(financeLines.adminId, financeLines.itemRef, financeAccounts.role)
    .having(
      and(
        sql`sum(${financeLines.debit} - ${financeLines.credit}) = 0`,
        sql`max(case when ${activeEntry} then ${financeEntries.entryDate} end) is not null`,
        ...(options.since
          ? [sql`max(case when ${activeEntry} then ${financeEntries.entryDate} end) >= ${options.since}`]
          : []),
      ),
    );
  if (settled.length === 0) return [];

  const refs = [...new Set(settled.map((s) => s.itemRef))];
  const openingDir = sql`((${financeAccounts.role} = 'receivables' and ${financeLines.debit} > 0) or (${financeAccounts.role} = 'payables' and ${financeLines.credit} > 0))`;
  const priority = sql<number>`case
    when ${financeProposals.dossierId} is not null and ${openingDir} then 1
    when ${financeProposals.dossierId} is not null then 2
    when ${openingDir} then 3
    else 4
  end`;
  const opening = sql`(${financeEntries.kind} = 'opening' and ${financeEntries.importId} is not null)`;
  const activeFilter = and(
    inArray(financeLines.adminId, [...adminIds]),
    inArray(financeLines.itemRef, refs),
    inArray(financeAccounts.role, [...roles]),
    isNull(financeEntries.reversesEntryId),
    sql`not exists (select 1 from finance_entries rev where rev.reverses_entry_id = ${financeEntries.id})`,
  );

  // Winning active line per settled item: same priority as `openItems` (document in opening dir > document > opening
  // dir > earliest), supplying the invoice number and payment reference.
  const firsts = await db
    .selectDistinctOn([financeLines.adminId, financeLines.itemRef, financeAccounts.role], {
      adminId: financeLines.adminId,
      itemRef: sql<string>`${financeLines.itemRef}`,
      role: sql<string>`${financeAccounts.role}`,
      invoiceNumber: financeProposals.invoiceNumber,
      paymentReference: sql<string | null>`${financeDossiers.fields} ->> 'paymentReference'`,
    })
    .from(financeLines)
    .innerJoin(financeAccounts, eq(financeAccounts.id, financeLines.accountId))
    .innerJoin(financeEntries, eq(financeEntries.id, financeLines.entryId))
    .leftJoin(financePostings, eq(financePostings.id, financeEntries.postingId))
    .leftJoin(financeProposals, eq(financeProposals.id, financePostings.proposalId))
    .leftJoin(financeDossiers, eq(financeDossiers.id, financeProposals.dossierId))
    .where(activeFilter)
    .orderBy(
      financeLines.adminId,
      financeLines.itemRef,
      financeAccounts.role,
      asc(priority),
      asc(financeEntries.entryDate),
      asc(financeEntries.number),
      asc(financeLines.lineNo),
    );

  // Original amount per settled item: document lines in the opening direction less credit notes booked on it
  // (or opening-import lines), falling back to opening-direction lines when no document or opening line exists.
  const docOrOpening = sql`(${financeProposals.dossierId} is not null or ${opening})`;
  const originals = await db
    .select({
      adminId: financeLines.adminId,
      itemRef: sql<string>`${financeLines.itemRef}`,
      role: sql<string>`${financeAccounts.role}`,
      hasDoc: sql<boolean>`bool_or(${docOrOpening})`,
      docNet:
        sql<number>`coalesce(sum(case when ${docOrOpening} then ${financeLines.debit} - ${financeLines.credit} else 0 end), 0)`.mapWith(
          exactCents,
        ),
      openingDebits: sql<number>`coalesce(sum(${financeLines.debit}), 0)`.mapWith(exactCents),
      openingCredits: sql<number>`coalesce(sum(${financeLines.credit}), 0)`.mapWith(exactCents),
    })
    .from(financeLines)
    .innerJoin(financeAccounts, eq(financeAccounts.id, financeLines.accountId))
    .innerJoin(financeEntries, eq(financeEntries.id, financeLines.entryId))
    .leftJoin(financePostings, eq(financePostings.id, financeEntries.postingId))
    .leftJoin(financeProposals, eq(financeProposals.id, financePostings.proposalId))
    .where(activeFilter)
    .groupBy(financeLines.adminId, financeLines.itemRef, financeAccounts.role);

  const first = new Map(firsts.map((f) => [`${f.adminId} ${f.itemRef} ${f.role}`, f]));
  const orig = new Map(originals.map((o) => [`${o.adminId} ${o.itemRef} ${o.role}`, o]));
  const partyIds = [...new Set(settled.flatMap((s) => (s.counterpartyId ? [s.counterpartyId] : [])))];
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
    .where(inArray(financeAdministrations.id, [...new Set(settled.map((s) => s.adminId))]));
  const currencyOf = new Map(books.map((b) => [b.id, b.currency]));

  return settled.map((s): SettledItemFacts => {
    const side = s.role === 'receivables' ? 'receivable' : 'payable';
    const key = `${s.adminId} ${s.itemRef} ${s.role}`;
    const f = first.get(key);
    const o = orig.get(key);
    const p = s.counterpartyId ? party.get(s.counterpartyId) : undefined;
    const rawOriginal = o
      ? o.hasDoc
        ? side === 'receivable'
          ? o.docNet
          : -o.docNet
        : side === 'receivable'
          ? o.openingDebits
          : o.openingCredits
      : 0;
    return {
      administrationId: s.adminId,
      itemRef: s.itemRef,
      side,
      counterpartyId: s.counterpartyId,
      counterpartyName: p?.name ?? null,
      counterpartyIbans: p?.ibans ?? [],
      invoiceNumber: f?.invoiceNumber ?? invoiceNumberOfRef(s.itemRef),
      paymentReference: f?.paymentReference ?? null,
      currency: currencyOf.get(s.adminId) ?? 'EUR',
      // A credit note's own amount runs the other way: what it came to is the same money.
      original: Math.abs(rawOriginal),
      lastDate: s.lastDate,
    };
  });
}

/**
 * Converts open items whose remaining open amount pending drafts take in full (`before.open !== 0` and `after.open === 0`)
 * into `SettledItemFacts` (`lastDate: null`), so a line naming an item already being paid isn't matched onto another.
 */
export function fullyReservedSettledItems(
  openBefore: readonly OpenItemRow[],
  openAfter: readonly OpenItemRow[],
): SettledItemFacts[] {
  const afterByKey = new Map(
    openAfter.map((item) => [`${item.administrationId} ${item.side} ${item.itemRef}`, item.open]),
  );
  const out: SettledItemFacts[] = [];
  for (const item of openBefore) {
    if (item.open === 0) continue;
    const remaining = afterByKey.get(`${item.administrationId} ${item.side} ${item.itemRef}`);
    if (remaining !== 0) continue;
    out.push({
      administrationId: item.administrationId,
      itemRef: item.itemRef,
      side: item.side,
      counterpartyId: item.counterpartyId,
      counterpartyName: item.counterpartyName,
      counterpartyIbans: item.counterpartyIbans ?? [],
      invoiceNumber: item.invoiceNumber,
      paymentReference: item.paymentReference ?? null,
      currency: item.currency,
      original: Math.abs(item.open),
      billed: Math.abs(item.original),
      lastDate: null,
    });
  }
  return out;
}

/** Whether a single reference on `item` matches `text` under the mention, short-reference and counterparty rules. */
function settledReferenceMatches(
  text: string,
  reference: string | null | undefined,
  minLength: number,
  corroboration: { iban: boolean; exactAmount: boolean; sameCounterparty: boolean },
): boolean {
  if (!mentionsReference(text, reference, minLength)) return false;
  const compact = normalizeInvoiceNumber(reference);
  if (!compact) return false;
  if (compact.length >= 7) return true;
  // A short reference (4–6 compared characters) hits a settled item only for the counterparty the line's IBAN or
  // name gives, in addition to the short-reference corroboration rule (4 chars: IBAN; 5–6 chars: IBAN or exact amount).
  return corroboration.sameCounterparty && isStrongReference(reference, corroboration);
}

/**
 * The settled (or pending-settled) item a bank line's reference hits on the side the line's direction pays
 * (money out → payables; money in → receivables) within two years before the line's booking date, or null.
 */
export function settledItemHit(
  line: BankLineFacts,
  settled: readonly SettledItemFacts[],
): SettledItemFacts | null {
  if (line.amount === 0 || settled.length === 0) return null;
  const side: 'receivable' | 'payable' = line.amount < 0 ? 'payable' : 'receivable';
  const cutoff = twoYearsBefore(line.bookingDate);
  const text = `${line.description} ${line.endToEndId ?? ''}`;
  const lineIban = normalizeIban(line.counterpartyIban);
  const lineCurrency = line.currency.toUpperCase();
  const absAmount = Math.abs(line.amount);
  for (const item of settled) {
    if (item.side !== side) continue;
    if (item.lastDate !== null && item.lastDate < cutoff) continue;
    // Fast skip before counterparty checks: neither reference is mentioned at all.
    const hitsPaymentRef = mentionsReference(text, item.paymentReference, 6);
    const hitsInvoiceNum = mentionsReference(text, item.invoiceNumber, 4);
    if (!hitsPaymentRef && !hitsInvoiceNum) continue;
    const iban = lineIban !== null && item.counterpartyIbans.some((i) => normalizeIban(i) === lineIban);
    const name = !iban && counterpartyNamesMatch(line.counterpartyName, item.counterpartyName);
    const exactAmount =
      lineCurrency === item.currency.toUpperCase() && item.original > 0 && absAmount === item.original;
    const corroboration = { iban, exactAmount, sameCounterparty: iban || name };
    if (
      (hitsPaymentRef && settledReferenceMatches(text, item.paymentReference, 6, corroboration)) ||
      (hitsInvoiceNum && settledReferenceMatches(text, item.invoiceNumber, 4, corroboration))
    ) {
      return item;
    }
  }
  return null;
}

/**
 * Whether `line`'s reference hits only a settled (or pending-settled) item and no currently open item of the business:
 * returns the settled item hit, or null. Used by the matcher (to draft nothing) and by To do / `finance.bankLines`
 * (to show the row's "already paid or being paid" / "already settled" note).
 */
export function hitsOnlySettledItem(
  line: BankLineFacts,
  open: readonly OpenItemFacts[],
  settled: readonly SettledItemFacts[],
): SettledItemFacts | null {
  if (line.amount === 0 || settled.length === 0) return null;
  const hit = settledItemHit(line, settled);
  if (!hit) return null;
  for (const item of open) {
    if (scoreBankMatch(line, item).strength === 'strong') return null;
  }
  return hit;
}
