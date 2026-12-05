/**
 * Server reads for Finance overdue sales invoices (item 11) and tax, KVK and accountant-handover deadlines (item 13).
 *
 * Uses core's `resolveBusinessDeadlines`, `activeDeadlineReminders`, `pickNextDeadline`, `isOverdueSalesInvoice` and
 * the single VAT-period seam `vatReturnAppliesForPeriod` so Overview, Settings, To do and Inbox agree on every date.
 */
import type {
  FinanceDate,
  FinanceDeadlineItem,
  FinanceDeadlineReminder,
  FinanceObligation,
  FinanceOverdueInvoice,
  FormKind,
  OfficialFiler,
  PeriodKey,
  VatFiling,
  VatSchemePeriod,
} from '@whombat/core';
import type { FinanceBusinessDeadlines, FinanceDeadlinesResponse } from '@whombat/core/contracts';
import {
  activeDeadlineReminders,
  capDeadlineList,
  type DeadlineAdminFacts,
  daysBetween,
  isCalendarDate,
  isOverdueSalesInvoice,
  pickNextDeadline,
  resolveBusinessDeadlines,
  type StoredDeadlineFacts,
  type StoredDeadlineFilerFacts,
  type VatHistoryFacts,
  vatCadenceOnDay,
  vatCadencePeriods,
  vatHistoryFrom,
  vatPeriodOf,
  vatReturnPeriods,
} from '@whombat/core/finance';
import { and, asc, eq, inArray, isNull, min, or, sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import {
  financeAdminChanges,
  financeAdministrations,
  financeDeadlineFilers,
  financeDeadlines,
  financeDossiers,
  financeEntries,
  financePostings,
  financeProposals,
} from '../db/schema/index';
import { notFound } from '../lib/errors';
import { type OpenItemRow, openItems } from './booking/facts';
import { applyReservations, loadItemReservations } from './booking/reservations';
import { inSnapshot } from './ledger/snapshot';
import { loadVatSchemes } from './vat-schemes';
import type { AdministrationRow } from './views';

type Reader = Db | Tx;

/**
 * A business's settings as the deadline rules read them, with its dated VAT history and dated VAT scheme periods when
 * the caller loaded them.
 */
export function toDeadlineAdminFacts(
  row: AdministrationRow,
  history: VatHistoryFacts = {},
  vatSchemes?: VatSchemePeriod[],
): DeadlineAdminFacts {
  return {
    id: row.id,
    baseCurrency: row.baseCurrency,
    formKind: (row.formKind as FormKind | null) ?? null,
    vatFiling: (row.vatFiling as VatFiling | null) ?? null,
    vatPeriod: row.vatPeriod,
    fiscalYearStartMonth: row.fiscalYearStartMonth,
    startDate: row.startDate,
    endedOn: row.endedOn ?? null,
    officialFiler: row.officialFiler,
    ...history,
    ...(vatSchemes ? { vatSchemes } : {}),
  };
}

/**
 * The dated `vatPeriod` and `vatFiling` changes of the given businesses (`finance_admin_changes`), so every period's
 * VAT return is judged by the cadence and filing in force for it, the same way the write command checks it. A first
 * KOR or exemption answer learns whether a purchase was posted before it was saved, as the dated VAT schemes read it.
 */
export async function loadVatHistories(
  db: Reader,
  adminIds: readonly string[],
): Promise<Map<string, Required<VatHistoryFacts>>> {
  const out = new Map<string, Required<VatHistoryFacts>>();
  if (adminIds.length === 0) return out;
  const rows = await db
    .select({
      adminId: financeAdminChanges.adminId,
      version: financeAdminChanges.version,
      effectiveFrom: financeAdminChanges.effectiveFrom,
      changed: financeAdminChanges.changed,
      at: financeAdminChanges.at,
    })
    .from(financeAdminChanges)
    .where(
      and(
        inArray(financeAdminChanges.adminId, [...adminIds]),
        sql`(${financeAdminChanges.changed} ? 'vatPeriod' or ${financeAdminChanges.changed} ? 'vatFiling')`,
      ),
    )
    .orderBy(asc(financeAdminChanges.adminId), asc(financeAdminChanges.version));
  const byAdmin = new Map<string, typeof rows>();
  for (const row of rows) {
    const list = byAdmin.get(row.adminId) ?? [];
    list.push(row);
    byAdmin.set(row.adminId, list);
  }
  const firstPurchase = await firstPostedPurchaseAt(
    db,
    [...byAdmin].filter(([, list]) => list.some(answersNoReturnsFirst)).map(([id]) => id),
  );
  for (const id of adminIds) {
    const posted = firstPurchase.get(id);
    const records = (byAdmin.get(id) ?? []).map((r) => ({
      ...r,
      purchasePostedBefore: posted !== undefined && posted < r.at,
    }));
    out.set(id, vatHistoryFrom(records));
  }
  return out;
}

/** Whether a settings record is a first answer of KOR or an exemption (`vatFiling` from not set). */
const answersNoReturnsFirst = (r: { changed: unknown }): boolean => {
  const diff = (r.changed as Record<string, { from?: unknown; to?: unknown } | undefined>).vatFiling;
  return diff !== undefined && (diff.from ?? null) === null && (diff.to === 'kor' || diff.to === 'exempt');
};

/**
 * When each business first posted a purchase that still stands: a purchase invoice, credit note or receipt, or a
 * purchase entry without a document, not reversed. The dated VAT schemes read a first KOR answer by the same rule.
 */
async function firstPostedPurchaseAt(db: Reader, adminIds: readonly string[]): Promise<Map<string, Date>> {
  if (adminIds.length === 0) return new Map();
  const rows = await db
    .select({ adminId: financeEntries.adminId, at: min(financeEntries.at) })
    .from(financeEntries)
    .leftJoin(financePostings, eq(financePostings.id, financeEntries.postingId))
    .leftJoin(financeProposals, eq(financeProposals.id, financePostings.proposalId))
    .leftJoin(financeDossiers, eq(financeDossiers.id, financeProposals.dossierId))
    .where(
      and(
        inArray(financeEntries.adminId, [...adminIds]),
        isNull(financeEntries.reversesEntryId),
        sql`not exists (select 1 from finance_entries rev where rev.reverses_entry_id = ${financeEntries.id})`,
        or(
          inArray(financeDossiers.kind, ['purchase_invoice', 'purchase_credit_note', 'receipt']),
          and(isNull(financeProposals.dossierId), eq(financeEntries.kind, 'purchase')),
        ),
      ),
    )
    .groupBy(financeEntries.adminId);
  return new Map(rows.flatMap((r) => (r.at ? [[r.adminId, r.at] as const] : [])));
}

/** One business's resolved obligations and deadlines, and the VAT period that holds today by its dated cadence. */
export interface LoadedBusiness {
  obligations: FinanceObligation[];
  deadlines: FinanceDeadlineItem[];
  vatPeriodToday: PeriodKey;
  /**
   * A stopped business's last VAT period: the one holding its stop day by the cadence in force that day. Null when it
   * has no stop day or stopped before its books began.
   */
  vatPeriodAtEnd: PeriodKey | null;
  /**
   * That last period's VAT return as a deadline row, however long ago it was due, so a final return still open isn't
   * lost once it falls out of the reminder window. Null when the period has no return.
   */
  finalVat: FinanceDeadlineItem | null;
}

export interface LoadedDeadlines extends FinanceDeadlinesResponse {
  byAdmin: Map<string, LoadedBusiness>;
  admins: AdministrationRow[];
}

/**
 * Loads and resolves obligations and deadlines for all administrations (or one) in a burrow as of `today`. With
 * `period`, each business's list holds that period's rows only (its standard VAT date or a stored row), read whether
 * or not the capped list would keep them. With `periods`, each business also gets the VAT periods Settings and the
 * VAT report offer, read from its whole dated history (only the deadlines list sends them).
 */
export async function loadBusinessDeadlines(
  db: Reader,
  burrowId: string,
  today: FinanceDate,
  administrationId?: string,
  options: { allowMissing?: boolean; period?: PeriodKey; periods?: boolean } = {},
): Promise<LoadedDeadlines> {
  if (!isCalendarDate(today)) throw new RangeError('today is not a day');
  const admins = await db
    .select()
    .from(financeAdministrations)
    .where(
      and(
        eq(financeAdministrations.burrowId, burrowId),
        ...(administrationId ? [eq(financeAdministrations.id, administrationId)] : []),
      ),
    )
    .orderBy(asc(financeAdministrations.name));
  if (administrationId && admins.length === 0 && !options.allowMissing) throw notFound('Administration');
  if (admins.length === 0) return { today, businesses: [], byAdmin: new Map(), admins: [] };

  const adminIds = admins.map((a) => a.id);
  const [deadlineRows, filerRows, histories, schemes] = await Promise.all([
    db
      .select()
      .from(financeDeadlines)
      .where(and(eq(financeDeadlines.burrowId, burrowId), inArray(financeDeadlines.adminId, adminIds))),
    db
      .select()
      .from(financeDeadlineFilers)
      .where(
        and(eq(financeDeadlineFilers.burrowId, burrowId), inArray(financeDeadlineFilers.adminId, adminIds)),
      ),
    loadVatHistories(db, adminIds),
    loadVatSchemes(db, admins),
  ]);

  const deadlinesByAdmin = new Map<string, StoredDeadlineFacts[]>();
  for (const row of deadlineRows) {
    const list = deadlinesByAdmin.get(row.adminId) ?? [];
    list.push({
      id: row.id,
      kind: row.kind,
      period: row.period,
      dueDate: row.dueDate,
      note: row.note,
      doneAt: row.doneAt?.toISOString() ?? null,
    });
    deadlinesByAdmin.set(row.adminId, list);
  }

  const filersByAdmin = new Map<string, StoredDeadlineFilerFacts[]>();
  for (const row of filerRows) {
    const list = filersByAdmin.get(row.adminId) ?? [];
    list.push({ kind: row.kind, filer: row.filer as OfficialFiler });
    filersByAdmin.set(row.adminId, list);
  }

  const businesses: FinanceBusinessDeadlines[] = [];
  const byAdmin = new Map<string, LoadedBusiness>();
  for (const admin of admins) {
    const facts = toDeadlineAdminFacts(admin, histories.get(admin.id), schemes.get(admin.id));
    const stored = deadlinesByAdmin.get(admin.id) ?? [];
    const filers = filersByAdmin.get(admin.id) ?? [];
    const resolved = resolveBusinessDeadlines(
      facts,
      stored,
      filers,
      today,
      options.period ? { alsoVatPeriods: [options.period] } : {},
    );
    const endedOn = admin.endedOn;
    const vatPeriodAtEnd =
      endedOn && endedOn >= admin.startDate ? vatPeriodOf(endedOn, vatCadenceOnDay(facts, endedOn)) : null;
    const isFinal = (d: FinanceDeadlineItem) => d.kind === 'vat' && d.period === vatPeriodAtEnd;
    const finalVat = vatPeriodAtEnd
      ? (resolved.deadlines.find(isFinal) ??
        resolveBusinessDeadlines(facts, stored, filers, today, {
          alsoVatPeriods: [vatPeriodAtEnd],
        }).deadlines.find(isFinal) ??
        null)
      : null;
    byAdmin.set(admin.id, {
      ...resolved,
      vatPeriodToday: vatPeriodOf(today, vatCadenceOnDay(facts, today)),
      vatPeriodAtEnd,
      finalVat,
    });
    businesses.push({
      administrationId: admin.id,
      obligations: resolved.obligations,
      deadlines: options.period
        ? resolved.deadlines.filter((d) => d.period === options.period)
        : capDeadlineList(resolved.deadlines),
      // Read from the whole dated history, so Settings offers the periods this box accepts and the VAT report those
      // of the cadence in force for each.
      ...(options.periods
        ? { vatPeriods: vatReturnPeriods(facts, today), reportPeriods: vatCadencePeriods(facts, today) }
        : {}),
    });
  }

  return { today, businesses, byAdmin, admins };
}

/** Loads active deadline reminders across the scoped administrations as of `today`. */
export async function loadActiveDeadlineReminders(
  db: Reader,
  burrowId: string,
  today: FinanceDate,
  administrationId?: string,
): Promise<FinanceDeadlineReminder[]> {
  const loaded = await loadBusinessDeadlines(db, burrowId, today, administrationId);
  return [...loaded.byAdmin.values()].flatMap((b) => activeDeadlineReminders(b.deadlines));
}

/** Filters open items to unpaid sales invoices strictly past their due date on `today`. */
export function overdueSalesFromOpenItems(
  items: readonly OpenItemRow[],
  today: FinanceDate,
): FinanceOverdueInvoice[] {
  const out: FinanceOverdueInvoice[] = [];
  for (const item of items) {
    if (!isOverdueSalesInvoice(item, today)) continue;
    out.push({
      administrationId: item.administrationId,
      itemRef: item.itemRef,
      dossierId: item.dossierId,
      counterpartyName: item.counterpartyName,
      invoiceNumber: item.invoiceNumber,
      issueDate: item.documentDate ?? item.entryDate,
      dueDate: item.dueDate,
      daysOverdue: daysBetween(item.dueDate, today),
      currency: item.currency,
      open: item.open,
      original: item.original,
    });
  }
  return out;
}

/**
 * Loads overdue unpaid sales invoices (open less pending drafts) for the given administrations as of `today`. The
 * open items and the drafts reserving them are read in one snapshot, so an approval in between never shows a settled
 * invoice as overdue for a moment.
 */
export async function loadOverdueSales(
  db: Reader,
  burrowId: string,
  adminIds: readonly string[],
  today: FinanceDate,
): Promise<FinanceOverdueInvoice[]> {
  if (adminIds.length === 0) return [];
  return inSnapshot(db, async (snapshot) => {
    const items = await openItems(snapshot, adminIds, { at: today, side: 'receivable' });
    if (items.length === 0) return [];
    const reservations = await loadItemReservations(snapshot, burrowId, items);
    return overdueSalesFromOpenItems(applyReservations(items, reservations), today);
  });
}

export { pickNextDeadline };
