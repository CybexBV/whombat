/**
 * Fixture-mode state and answers for unpaid sales invoices (item 11) and tax, KVK and accountant-handover dates
 * (item 13), over the real REST contract and core's `resolveBusinessDeadlines`.
 *
 * Kept in its own file so `financeFixtures.ts` stays well under the file-size cap.
 *
 * i18n-ignore-file: the fixture world's own made-up documents, like packages/fixtures.
 */
import type {
  DeadlineKind,
  FinanceBusinessDeadlines,
  FinanceDeadlineFilerSetAnswer,
  FinanceDeadlineFilerSetBody,
  FinanceDeadlineItem,
  FinanceDeadlineReminder,
  FinanceDeadlineSetAnswer,
  FinanceDeadlineSetBody,
  FinanceDeadlinesResponse,
  FinanceOverdueInvoice,
  OfficialFiler,
  OpenItem,
} from '@whombat/core';
import {
  activeDeadlineReminders,
  addDays,
  addMonths,
  capDeadlineList,
  daysBetween,
  fiscalYearOf,
  isAllowedDeadlineYear,
  isOverdueSalesInvoice,
  monthOf,
  obligationApplicability,
  periodKind,
  pickNextDeadline,
  resolveBusinessDeadlines,
  type StoredDeadlineFacts,
  type StoredDeadlineFilerFacts,
  vatCadencePeriods,
  vatPeriodOf,
  vatReturnAppliesForPeriod,
  vatReturnPeriods,
} from '@whombat/core/finance';
import { dayOf, HOLD, type World } from './financeFixtureWorld';

const ANNUAL_KINDS: ReadonlySet<string> = new Set(['ib', 'vpb', 'kvk']);

/** Open items for a fixture business, shared by `reportsOpenItems`, `overview` and overdue sales reminders. */
export function fixtureOpenItems(adminId: string | undefined, today: string): OpenItem[] {
  if (adminId !== HOLD) return [];
  const last = addMonths(monthOf(today), -1);
  const earlier = addMonths(last, -1);
  const make = (
    side: OpenItem['side'],
    name: string,
    no: string,
    date: string,
    original: number,
    open: number,
    dueDate = addDays(date, 30),
  ): OpenItem => ({
    itemRef: `${name}:${no}`,
    side,
    counterpartyId: null,
    counterpartyName: name,
    invoiceNumber: no,
    entryDate: date,
    original,
    open,
    dossierId: null,
    dueDate,
  });
  return [
    make(
      'receivable',
      'Example Customer B.V.',
      `VH-${last.slice(0, 4)}-021`,
      dayOf(last, 12),
      181500,
      181500,
      addDays(today, 12),
    ),
    make('payable', 'Acme Supplies B.V.', `${last.slice(0, 4)}-0412`, dayOf(last, 9), 139150, 139150),
    make('payable', 'Voorbeeld Energie B.V.', '88123', dayOf(last, 3), 24810, 24810),
    make('payable', 'Voorbeeld Telecom B.V.', '7781-03', dayOf(earlier, 6), 5445, 5445),
    make('payable', 'Example Print B.V.', `${last.slice(0, 4)}-22`, dayOf(earlier, 2), 36300, 26300),
  ];
}

export interface FixtureDeadlinesStore {
  list(today: string, administrationId?: string, period?: string): FinanceDeadlinesResponse;
  set(
    adminId: string,
    body: FinanceDeadlineSetBody,
    today: string,
  ):
    | { ok: true; data: FinanceDeadlineSetAnswer }
    | { ok: false; status: 400 | 404; message: string; reason?: string };
  setFiler(
    adminId: string,
    body: FinanceDeadlineFilerSetBody,
    today: string,
  ): FinanceDeadlineFilerSetAnswer | null;
  resolvedFor(adminId: string, today: string): FinanceBusinessDeadlines | null;
  remindersFor(adminId: string, today: string): FinanceDeadlineReminder[];
  nextDeadlineFor(adminId: string, today: string): ReturnType<typeof pickNextDeadline>;
  overdueSalesFor(adminId: string, today: string): FinanceOverdueInvoice[];
}

export function createFixtureDeadlines(world: World, startedAt: number): FixtureDeadlinesStore {
  const rows = new Map<string, StoredDeadlineFacts>();
  const filers = new Map<string, StoredDeadlineFilerFacts>();
  let nextId = 1;

  if (world.enabled && world.admins.some((a) => a.id === HOLD)) {
    const startDay = new Date(startedAt).toISOString().slice(0, 10);
    const curQuarter = vatPeriodOf(startDay, 'quarter');
    const prevYear = String(fiscalYearOf(startDay, 1) - 1);
    if (world.admins.find((a) => a.id === HOLD)?.officialFiler !== 'whombat') {
      rows.set(`${HOLD}:handover:${curQuarter}`, {
        id: `fdl_fx${nextId++}`,
        kind: 'handover',
        period: curQuarter,
        dueDate: addDays(startDay, 25),
        note: 'Send bank statement and invoices for the quarter.',
        doneAt: null,
      });
    }
    rows.set(`${HOLD}:vpb:${prevYear}`, {
      id: `fdl_fx${nextId++}`,
      kind: 'vpb',
      period: prevYear,
      dueDate: addDays(startDay, 60),
      note: 'Extension via accountant.',
      doneAt: null,
    });
    rows.set(`${HOLD}:kvk:${prevYear}`, {
      id: `fdl_fx${nextId++}`,
      kind: 'kvk',
      period: prevYear,
      dueDate: addDays(startDay, 90),
      note: null,
      doneAt: null,
    });
  }

  const rowsFor = (adminId: string): StoredDeadlineFacts[] =>
    [...rows.entries()].filter(([k]) => k.startsWith(`${adminId}:`)).map(([, v]) => v);
  const filersFor = (adminId: string): StoredDeadlineFilerFacts[] =>
    [...filers.entries()].filter(([k]) => k.startsWith(`${adminId}:`)).map(([, v]) => v);

  function resolvedFor(adminId: string, today: string, period?: string): FinanceBusinessDeadlines | null {
    const admin = world.admins.find((a) => a.id === adminId);
    if (!admin) return null;
    const resolved = resolveBusinessDeadlines(
      admin,
      rowsFor(admin.id),
      filersFor(admin.id),
      today,
      period ? { alsoVatPeriods: [period] } : {},
    );
    return {
      administrationId: admin.id,
      obligations: resolved.obligations,
      // One period's rows only, as the box answers the VAT report; else the capped list Settings shows.
      deadlines: period
        ? resolved.deadlines.filter((d) => d.period === period)
        : capDeadlineList(resolved.deadlines),
      // The periods Settings and the VAT report offer, as the box sends them with the list.
      ...(period
        ? {}
        : { vatPeriods: vatReturnPeriods(admin, today), reportPeriods: vatCadencePeriods(admin, today) }),
    };
  }

  function list(today: string, administrationId?: string, period?: string): FinanceDeadlinesResponse {
    const targets = administrationId ? world.admins.filter((a) => a.id === administrationId) : world.admins;
    const businesses = targets.flatMap((a) => {
      const r = resolvedFor(a.id, today, period);
      return r ? [r] : [];
    });
    return { today, businesses };
  }

  function set(
    adminId: string,
    body: FinanceDeadlineSetBody,
    today: string,
  ):
    | { ok: true; data: FinanceDeadlineSetAnswer }
    | { ok: false; status: 400 | 404; message: string; reason?: string } {
    const admin = world.admins.find((a) => a.id === adminId);
    if (!admin) return { ok: false, status: 404, message: 'Not here.' };
    const pKind = periodKind(body.period);
    if (!pKind) return { ok: false, status: 400, message: 'Not a valid period.' };
    if (!isAllowedDeadlineYear(Number(body.period.slice(0, 4)))) {
      return { ok: false, status: 400, message: 'Year must be between 1900 and 2999.' };
    }
    if (ANNUAL_KINDS.has(body.kind) && pKind !== 'year') {
      return { ok: false, status: 400, message: 'Annual dates take a year (YYYY).' };
    }
    if (body.dueDate && !isAllowedDeadlineYear(Number(body.dueDate.slice(0, 4)))) {
      return { ok: false, status: 400, message: 'Year must be between 1900 and 2999.' };
    }
    const key = `${admin.id}:${body.kind}:${body.period}`;
    const existing = rows.get(key) ?? null;
    const nextDueDate = body.dueDate !== undefined ? body.dueDate : (existing?.dueDate ?? null);
    const nextNote = body.note !== undefined ? body.note : (existing?.note ?? null);
    const nextDoneAt =
      body.done !== undefined
        ? body.done
          ? (existing?.doneAt ?? new Date().toISOString())
          : null
        : (existing?.doneAt ?? null);
    const isClearingAll = nextDueDate === null && nextNote === null && nextDoneAt === null;
    if (!isClearingAll) {
      if (ANNUAL_KINDS.has(body.kind) && obligationApplicability(admin, body.kind) === 'not_applicable') {
        return {
          ok: false,
          status: 400,
          message: 'This filing does not apply to this business.',
          reason: 'obligation_not_applicable',
        };
      }
      if (body.kind === 'vat') {
        if (!vatReturnAppliesForPeriod(admin, body.period)) {
          return {
            ok: false,
            status: 400,
            message: 'This filing does not apply to this business.',
            reason: 'obligation_not_applicable',
          };
        }
        if (!existing && pKind !== admin.vatPeriod) {
          return {
            ok: false,
            status: 400,
            message: 'That isn’t one of this business’s VAT periods.',
            reason: 'vat_period_mismatch',
          };
        }
      }
    }
    if (isClearingAll) {
      rows.delete(key);
    } else {
      rows.set(key, {
        id: existing?.id ?? `fdl_fx${nextId++}`,
        kind: body.kind,
        period: body.period,
        dueDate: nextDueDate,
        note: nextNote,
        doneAt: nextDoneAt,
      });
    }
    const after = resolvedFor(admin.id, today);
    const found = after?.deadlines.find((d) => d.kind === body.kind && d.period === body.period);
    if (found) return { ok: true, data: { deadline: found } };
    const obligation = after?.obligations.find((o) => o.kind === body.kind);
    const fallback: FinanceDeadlineItem = {
      id: null,
      administrationId: admin.id,
      kind: body.kind,
      period: body.period,
      dueDate: null,
      standardDueDate: null,
      noticeDueDate: null,
      dateSource: 'none',
      filer: obligation?.filer ?? admin.officialFiler,
      weekend: false,
      payByDate: null,
      note: null,
      doneAt: null,
      reminded: false,
      overdue: false,
      daysUntil: null,
    };
    return { ok: true, data: { deadline: fallback } };
  }

  function setFiler(
    adminId: string,
    body: FinanceDeadlineFilerSetBody,
    today: string,
  ): FinanceDeadlineFilerSetAnswer | null {
    const admin = world.admins.find((a) => a.id === adminId);
    if (!admin) return null;
    const key = `${admin.id}:${body.kind}`;
    if (body.filer === null) filers.delete(key);
    else filers.set(key, { kind: body.kind as DeadlineKind, filer: body.filer as OfficialFiler });
    const after = resolvedFor(admin.id, today);
    const obligation = after?.obligations.find((o) => o.kind === body.kind);
    return obligation ? { obligation } : null;
  }

  function remindersFor(adminId: string, today: string): FinanceDeadlineReminder[] {
    const r = resolvedFor(adminId, today);
    return r ? activeDeadlineReminders(r.deadlines) : [];
  }

  function nextDeadlineFor(adminId: string, today: string) {
    const r = resolvedFor(adminId, today);
    return r ? pickNextDeadline(r.deadlines, today) : null;
  }

  function overdueSalesFor(adminId: string, today: string): FinanceOverdueInvoice[] {
    const admin = world.admins.find((a) => a.id === adminId);
    if (!admin) return [];
    return fixtureOpenItems(admin.id, today)
      .filter((i) => isOverdueSalesInvoice(i, today))
      .map((i) => ({
        administrationId: admin.id,
        itemRef: i.itemRef,
        dossierId: i.dossierId,
        counterpartyName: i.counterpartyName,
        invoiceNumber: i.invoiceNumber,
        issueDate: i.entryDate,
        dueDate: i.dueDate as string,
        daysOverdue: Math.max(1, daysBetween(i.dueDate as string, today)),
        currency: admin.baseCurrency,
        open: i.open,
        original: i.original,
      }));
  }

  return { list, set, setFiler, resolvedFor, remindersFor, nextDeadlineFor, overdueSalesFor };
}
