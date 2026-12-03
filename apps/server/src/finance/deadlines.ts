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
  VatFiling,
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
} from '@whombat/core/finance';
import { and, asc, eq, inArray } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import { financeAdministrations, financeDeadlineFilers, financeDeadlines } from '../db/schema/index';
import { notFound } from '../lib/errors';
import { type OpenItemRow, openItems } from './booking/facts';
import { applyReservations, loadItemReservations } from './booking/reservations';
import type { AdministrationRow } from './views';

type Reader = Db | Tx;

export function toDeadlineAdminFacts(row: AdministrationRow): DeadlineAdminFacts {
  return {
    id: row.id,
    baseCurrency: row.baseCurrency,
    formKind: (row.formKind as FormKind | null) ?? null,
    vatFiling: (row.vatFiling as VatFiling | null) ?? null,
    vatPeriod: row.vatPeriod,
    fiscalYearStartMonth: row.fiscalYearStartMonth,
    startDate: row.startDate,
    officialFiler: row.officialFiler,
  };
}

export interface LoadedDeadlines extends FinanceDeadlinesResponse {
  byAdmin: Map<string, { obligations: FinanceObligation[]; deadlines: FinanceDeadlineItem[] }>;
  admins: AdministrationRow[];
}

/** Loads and resolves obligations and deadlines for all administrations (or one) in a burrow as of `today`. */
export async function loadBusinessDeadlines(
  db: Reader,
  burrowId: string,
  today: FinanceDate,
  administrationId?: string,
  options: { allowMissing?: boolean } = {},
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
  const [deadlineRows, filerRows] = await Promise.all([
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
  const byAdmin = new Map<string, { obligations: FinanceObligation[]; deadlines: FinanceDeadlineItem[] }>();
  for (const admin of admins) {
    const resolved = resolveBusinessDeadlines(
      toDeadlineAdminFacts(admin),
      deadlinesByAdmin.get(admin.id) ?? [],
      filersByAdmin.get(admin.id) ?? [],
      today,
    );
    byAdmin.set(admin.id, resolved);
    businesses.push({
      administrationId: admin.id,
      obligations: resolved.obligations,
      deadlines: capDeadlineList(resolved.deadlines),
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

/** Loads overdue unpaid sales invoices (open less pending drafts) for the given administrations as of `today`. */
export async function loadOverdueSales(
  db: Reader,
  burrowId: string,
  adminIds: readonly string[],
  today: FinanceDate,
): Promise<FinanceOverdueInvoice[]> {
  if (adminIds.length === 0) return [];
  const items = await openItems(db, adminIds, { at: today, side: 'receivable' });
  if (items.length === 0) return [];
  const reservations = await loadItemReservations(db, burrowId, items);
  return overdueSalesFromOpenItems(applyReservations(items, reservations), today);
}

export { pickNextDeadline };
