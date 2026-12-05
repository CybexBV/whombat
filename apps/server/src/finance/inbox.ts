/**
 * Finance in the owner's Inbox (docs/decisions/finance.md): one item per administration (or staging) and reason with
 * open questions, so a backfill of hundreds of invoices gives a few rows. Fixed words: how many and why, and the
 * business's own short name; never an amount, a supplier or a number. One way forward, *Open*, to To do with that
 * business and reason. The item leaves when its questions are answered: Finance never snoozes or drops it, and
 * the server refuses *Ignore* on it. Only the owner sees it, and only while Finance is on.
 *
 * An app from before Finance (below `FINANCE_MINOR`) has no page to open: it gets the item without *Open*, saying to
 * update the app or use a browser. An app from before To do (below `FINANCE_TODO_MINOR`) opens its Questions page.
 */
import {
  type FinanceDate,
  type FinanceDeadlineReminder,
  type HomeOverview,
  type NeedsYouItem,
  type QuestionReason,
  QuestionReason as Reasons,
  topics,
  zonedInstant,
} from '@whombat/core';
import {
  activeDeadlineReminders,
  addDays,
  reminderLeadDays,
  unaddressedExceededThresholdCount,
  unaddressedThresholdSince,
} from '@whombat/core/finance';
import {
  FINANCE_ANSWERS_MINOR,
  FINANCE_DEADLINES_MINOR,
  FINANCE_MINOR,
  FINANCE_TODO_MINOR,
} from '@whombat/protocol/session';
import { and, count, eq, gte, inArray, isNull, lte, min, or, sql } from 'drizzle-orm';
import {
  burrows,
  financeAdministrations,
  financeBankLines,
  financeMilestones,
  financePeriods,
  financeQuestions,
} from '../db/schema/index';
import { thePerson } from '../domain/the-person';
import { registerAnswerOnly, registerNeedsYouSource, type SourceCtx, sourceLocale } from '../home/registry';
import { type ServerMessageKey, tpServer, tServer } from '../i18n/catalog';
import { burrowLocale } from '../i18n/locale';
import type { Services } from '../services';
import { BANK_LINK_SUFFIX, bankLinkGroups, financeBankLinkInboxItem } from './bank-link/inbox';
import { bankLinkViews, readsBankLink } from './bank-link/views';
import { notAboutLineAfterBusinessEnd } from './booking/facts';
import { dayIn } from './dates';
import { loadBusinessDeadlines, loadOverdueSales } from './deadlines';
import { dossierAnswerFor } from './documents/views';
import { financeEnabled } from './module';
import { overviewThresholdsForAdmins } from './reports/thresholds';
import { loadVatSchemes } from './vat-schemes';
import { readsFinanceIcp } from './views';

/**
 * The Inbox ref kind of Finance's items (`finance`, id `<administration id | staging>:<reason>` or
 * `<adminId>:waiting_lines|overdue_sales|deadlines|vat_threshold`).
 */
export const FINANCE_REF_KIND = 'finance';
/** Suffix of the 14-day waiting bank-line reminder's ref id (`<adminId>:waiting_lines`). */
export const WAITING_LINES_SUFFIX = ':waiting_lines';
/** Suffix of the overdue unpaid sales invoices reminder's ref id (`<adminId>:overdue_sales`). */
export const OVERDUE_SALES_SUFFIX = ':overdue_sales';
/** Suffix of the tax, KVK and handover deadlines reminder's ref id (`<adminId>:deadlines`). */
export const DEADLINES_SUFFIX = ':deadlines';
/** Suffix of the exceeded VAT threshold alert's ref id (`<adminId>:vat_threshold`). */
export const VAT_THRESHOLD_SUFFIX = ':vat_threshold';
/** Days a bank line must wait (from `greatest(coalesce(waitingSince, createdAt), c1At)`) before joining the reminder. */
export const WAITING_REMINDER_DAYS = 14;
const WAITING_REMINDER_MS = WAITING_REMINDER_DAYS * 86_400_000;

/** What a question item opens: To do with one business (or staging) and one reason. */
export function financeTodoHref(adminId: string | null, reason: QuestionReason): string {
  return `/finance/todo?admin=${adminId ?? 'staging'}&reason=${reason}`;
}

/** What a waiting-lines reminder opens: To do filtered to that business's bank-line items. */
export function financeWaitingHref(adminId: string): string {
  return `/finance/todo?admin=${adminId}&only=bank`;
}

/** What a waiting-lines reminder opens on apps from minor 30 below minor 40: the Bank tab for that business. */
export function financeBankHref(adminId: string): string {
  return `/finance/bank?admin=${adminId}`;
}

/** What an overdue-sales reminder opens: To do filtered to that business's overdue sales invoices. */
export function financeOverdueSalesHref(adminId: string): string {
  return `/finance/todo?admin=${adminId}&only=overdue`;
}

/** What an overdue-sales reminder opens on apps below FINANCE_DEADLINES_MINOR: Reports → Open invoices. */
export function financeOpenItemsHref(adminId: string): string {
  return `/finance/reports?admin=${adminId}&report=open`;
}

/** What a deadlines reminder opens: To do filtered to that business's tax, KVK and handover dates. */
export function financeDeadlinesHref(adminId: string): string {
  return `/finance/todo?admin=${adminId}&only=deadlines`;
}

/**
 * Finance Overview for that business: what a VAT threshold alert opens (no amounts in Inbox), and a deadlines reminder
 * on apps below FINANCE_DEADLINES_MINOR.
 */
export function financeOverviewHref(adminId: string): string {
  return `/finance?admin=${adminId}`;
}

/** The same page on an app from before To do, which has the Questions page instead. */
const TODO_PATH = '/finance/todo?';
const QUESTIONS_PATH = '/finance/questions?';

/** Open questions of one administration (or staging) and reason. */
export interface QuestionGroup {
  adminId: string | null;
  /** The administration's short name, as the owner set it. */
  business: string | null;
  reason: QuestionReason;
  count: number;
  /** When the oldest of them was asked. */
  since: Date;
}

/** The item for one group (pure). */
export function financeInboxItem(group: QuestionGroup, locale?: string | null): NeedsYouItem {
  const key = group.adminId ?? 'staging';
  const href = financeTodoHref(group.adminId, group.reason);
  const body = group.adminId
    ? tServer(locale, 'finance.inbox.forBusiness', { business: group.business ?? '' })
    : tServer(
        locale,
        group.reason === 'choose_administration' ? 'finance.inbox.whichBusiness' : 'finance.inbox.noBusiness',
      );
  return {
    id: `finance:${key}:${group.reason}`,
    ref: { kind: FINANCE_REF_KIND, id: `${key}:${group.reason}` },
    kind: 'alert',
    severity: 'info',
    nature: 'you',
    title: tpServer(locale, `finance.inbox.${group.reason}` as ServerMessageKey, group.count),
    body,
    at: group.since.toISOString(),
    actions: [
      { id: 'open', label: tServer(locale, 'finance.inbox.open'), style: 'primary', kind: 'open', href },
    ],
    href,
  };
}

/** The open questions grouped by administration and reason: staging first, then the oldest first. */
export async function questionGroups(db: SourceCtx['db'], burrowId: string): Promise<QuestionGroup[]> {
  const [rows, admins] = await Promise.all([
    db
      .select({
        adminId: financeQuestions.adminId,
        reason: financeQuestions.reason,
        n: count(),
        since: min(financeQuestions.createdAt),
      })
      .from(financeQuestions)
      .where(
        and(
          eq(financeQuestions.burrowId, burrowId),
          eq(financeQuestions.status, 'open'),
          // A question about a bank line dated after its business stopped waits no more, as the line doesn't.
          notAboutLineAfterBusinessEnd(financeQuestions.bankLineId),
        ),
      )
      .groupBy(financeQuestions.adminId, financeQuestions.reason),
    db
      .select({ id: financeAdministrations.id, name: financeAdministrations.name })
      .from(financeAdministrations)
      .where(eq(financeAdministrations.burrowId, burrowId)),
  ]);
  const names = new Map(admins.map((a) => [a.id, a.name]));
  return rows
    .filter((r): r is typeof r & { reason: QuestionReason } => Reasons.safeParse(r.reason).success)
    .map((r) => ({
      adminId: r.adminId,
      business: r.adminId ? (names.get(r.adminId) ?? null) : null,
      reason: r.reason,
      count: Number(r.n),
      since: r.since ? new Date(r.since) : new Date(0),
    }))
    .sort(
      (a, b) =>
        Number(a.adminId !== null) - Number(b.adminId !== null) || a.since.getTime() - b.since.getTime(),
    );
}

/** Waiting bank lines of one administration that have waited over 14 days (count only; never amounts). */
export interface WaitingLineGroup {
  adminId: string;
  business: string;
  count: number;
  /** Oldest effective waiting timestamp among the counted lines. */
  since: Date;
}

/** The Inbox item for one business's waiting bank lines (pure). */
export function financeWaitingInboxItem(group: WaitingLineGroup, locale?: string | null): NeedsYouItem {
  const href = financeWaitingHref(group.adminId);
  return {
    id: `finance:${group.adminId}:waiting_lines`,
    ref: { kind: FINANCE_REF_KIND, id: `${group.adminId}:waiting_lines` },
    kind: 'alert',
    severity: 'info',
    nature: 'you',
    title: tpServer(locale, 'finance.inbox.waiting_lines', group.count),
    body: tServer(locale, 'finance.inbox.forBusiness', { business: group.business }),
    at: group.since.toISOString(),
    actions: [
      { id: 'open', label: tServer(locale, 'finance.inbox.open'), style: 'primary', kind: 'open', href },
    ],
    href,
  };
}

/**
 * Counts, per business, bank lines in open months on or after `startDate` (any currency) that still wait (`new` or
 * `proposed`), have no open `paid_by_other` question, and whose effective wait
 * `greatest(coalesce(waiting_since, created_at), c1_at)` is strictly older than 14 days before `now`.
 */
export async function waitingLineGroups(
  db: SourceCtx['db'],
  burrowId: string,
  now: Date,
): Promise<WaitingLineGroup[]> {
  const [milestone] = await db
    .select({ at: financeMilestones.at })
    .from(financeMilestones)
    .where(eq(financeMilestones.key, 'c1_answers'))
    .limit(1);
  const c1At = milestone?.at ?? now;
  const cutoff = new Date(now.getTime() - WAITING_REMINDER_MS);
  if (c1At >= cutoff) return [];

  const rows = await db
    .select({
      adminId: financeBankLines.adminId,
      business: financeAdministrations.name,
      n: count(),
      since: sql<Date>`min(greatest(coalesce(${financeBankLines.waitingSince}, ${financeBankLines.createdAt}), ${c1At.toISOString()}::timestamptz))`,
    })
    .from(financeBankLines)
    .innerJoin(financeAdministrations, eq(financeAdministrations.id, financeBankLines.adminId))
    .where(
      and(
        eq(financeBankLines.burrowId, burrowId),
        inArray(financeBankLines.status, ['new', 'proposed']),
        gte(financeBankLines.bookingDate, financeAdministrations.startDate),
        or(
          isNull(financeAdministrations.endedOn),
          lte(financeBankLines.bookingDate, financeAdministrations.endedOn),
        ),
        sql`greatest(coalesce(${financeBankLines.waitingSince}, ${financeBankLines.createdAt}), ${c1At.toISOString()}::timestamptz) < ${cutoff.toISOString()}::timestamptz`,
        sql`not exists (
          select 1 from ${financePeriods} fp
          where fp.admin_id = ${financeBankLines.adminId}
            and fp.status = 'closed'
            and ${financeBankLines.bookingDate} between fp.starts_on and fp.ends_on
        )`,
        sql`not exists (
          select 1 from ${financeQuestions} fq
          where fq.bank_line_id = ${financeBankLines.id}
            and fq.status = 'open'
            and fq.reason = 'paid_by_other'
        )`,
      ),
    )
    .groupBy(financeBankLines.adminId, financeAdministrations.name);

  return rows
    .map((r) => ({
      adminId: r.adminId,
      business: r.business,
      count: Number(r.n),
      since: r.since ? new Date(r.since) : c1At,
    }))
    .filter((r) => r.count > 0)
    .sort((a, b) => a.since.getTime() - b.since.getTime() || a.adminId.localeCompare(b.adminId));
}

/** Exceeded & unaddressed VAT thresholds of one EUR business (count only; never amounts). */
export interface VatThresholdGroup {
  adminId: string;
  business: string;
  count: number;
  since: Date;
}

/** The Inbox item for one business's exceeded VAT thresholds (pure, count only — zero amounts). */
export function financeVatThresholdInboxItem(group: VatThresholdGroup, locale?: string | null): NeedsYouItem {
  const href = financeOverviewHref(group.adminId);
  return {
    id: `finance:${group.adminId}:vat_threshold`,
    ref: { kind: FINANCE_REF_KIND, id: `${group.adminId}:vat_threshold` },
    kind: 'alert',
    severity: 'info',
    nature: 'you',
    title: tpServer(locale, 'finance.inbox.vat_threshold', group.count),
    body: tServer(locale, 'finance.inbox.forBusiness', { business: group.business }),
    at: group.since.toISOString(),
    actions: [
      { id: 'open', label: tServer(locale, 'finance.inbox.open'), style: 'primary', kind: 'open', href },
    ],
    href,
  };
}

/** Overdue unpaid sales invoices of one business (count only; never amounts or customer names). */
export interface OverdueSalesGroup {
  adminId: string;
  business: string;
  count: number;
  oldestDueDate: FinanceDate;
}

/** Local start of `day` (`00:00` in `timeZone`), clamped so an Inbox `at` is never in the future. */
function burrowDayStart(day: FinanceDate, timeZone: string, now: Date): string {
  const [year, month, d] = day.split('-').map(Number) as [number, number, number];
  let instant: Date;
  try {
    instant = zonedInstant({ year, month, day: d }, '00:00', timeZone);
  } catch {
    instant = new Date(Date.UTC(year, month - 1, d));
  }
  return instant.getTime() > now.getTime() ? now.toISOString() : instant.toISOString();
}

/** The Inbox item for one business's unpaid sales invoices past their payment term (pure). */
export function financeOverdueSalesInboxItem(
  group: OverdueSalesGroup,
  locale?: string | null,
  clock: { timeZone: string; now: Date } = { timeZone: 'UTC', now: new Date() },
): NeedsYouItem {
  const href = financeOverdueSalesHref(group.adminId);
  const beganDay = addDays(group.oldestDueDate, 1);
  return {
    id: `finance:${group.adminId}:overdue_sales`,
    ref: { kind: FINANCE_REF_KIND, id: `${group.adminId}:overdue_sales` },
    kind: 'alert',
    severity: 'info',
    nature: 'you',
    title: tpServer(locale, 'finance.inbox.overdue_sales', group.count),
    body: tServer(locale, 'finance.inbox.forBusiness', { business: group.business }),
    at: burrowDayStart(beganDay, clock.timeZone, clock.now),
    actions: [
      { id: 'open', label: tServer(locale, 'finance.inbox.open'), style: 'primary', kind: 'open', href },
    ],
    href,
  };
}

/** Counts exceeded, still-unaddressed VAT thresholds per EUR business (for Finance's Inbox alert, count only). */
export async function vatThresholdGroups(
  db: SourceCtx['db'],
  burrowId: string,
  now: Date,
): Promise<VatThresholdGroup[]> {
  const [burrowRow, admins] = await Promise.all([
    db.select({ timeZone: burrows.timeZone }).from(burrows).where(eq(burrows.id, burrowId)).limit(1),
    db
      .select()
      .from(financeAdministrations)
      .where(
        and(eq(financeAdministrations.burrowId, burrowId), eq(financeAdministrations.baseCurrency, 'EUR')),
      ),
  ]);
  if (admins.length === 0) return [];
  const today = dayIn(now, burrowRow[0]?.timeZone ?? 'Europe/Amsterdam');
  const schemesByAdmin = await loadVatSchemes(db, admins);
  const thresholdsByAdmin = await overviewThresholdsForAdmins(db, admins, schemesByAdmin, today);
  const groups: VatThresholdGroup[] = [];
  for (const admin of admins) {
    const notes = thresholdsByAdmin.get(admin.id);
    if (!notes || notes.length === 0) continue;
    const n = unaddressedExceededThresholdCount(notes);
    if (n <= 0) continue;
    // The item's time is when the first of these thresholds was passed (the start of the year when that isn't known).
    const since = new Date(`${unaddressedThresholdSince(notes) ?? `${today.slice(0, 4)}-01-01`}T00:00:00Z`);
    groups.push({ adminId: admin.id, business: admin.name, count: n, since });
  }
  return groups.sort((a, b) => a.since.getTime() - b.since.getTime() || a.adminId.localeCompare(b.adminId));
}

/** Active tax, KVK and handover deadline reminders of one business (dates/counts only; never amounts or notes). */
export interface DeadlineReminderGroup {
  adminId: string;
  business: string;
  reminders: FinanceDeadlineReminder[];
}

function formatInboxDay(date: FinanceDate, locale?: string | null): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const lang = locale?.toLowerCase().startsWith('nl') ? 'nl-NL' : 'en-GB';
  try {
    return new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(
      new Date(Date.UTC(y, m - 1, d)),
    );
  } catch {
    return date;
  }
}

function deadlineInboxTitle(reminders: readonly FinanceDeadlineReminder[], locale?: string | null): string {
  const first = reminders[0];
  if (!first) return '';
  const date = formatInboxDay(first.dueDate, locale);
  if (reminders.length > 1) {
    const weekendVat = reminders.find((r) => r.kind === 'vat' && r.weekend && !r.overdue);
    if (weekendVat) {
      const payBy = formatInboxDay(weekendVat.payByDate, locale);
      return tpServer(locale, 'finance.inbox.deadline.manyWeekend', reminders.length, { date, payBy });
    }
    return tpServer(locale, 'finance.inbox.deadline.many', reminders.length, { date });
  }
  if (first.overdue) {
    return tServer(locale, `finance.inbox.deadline.${first.kind}Overdue` as ServerMessageKey, { date });
  }
  if (first.kind === 'vat' && first.weekend) {
    const payBy = formatInboxDay(first.payByDate, locale);
    return tServer(locale, 'finance.inbox.deadline.vatWeekend', { date, payBy });
  }
  return tServer(locale, `finance.inbox.deadline.${first.kind}` as ServerMessageKey, { date });
}

/** Calendar day on which a deadline reminder began (lead day while upcoming, day after due date once overdue). */
function deadlineReminderStartDay(reminder: FinanceDeadlineReminder): FinanceDate {
  return reminder.overdue
    ? addDays(reminder.dueDate, 1)
    : addDays(reminder.dueDate, -reminderLeadDays(reminder.kind, reminder.period));
}

/** The Inbox item for one business's upcoming or overdue tax, KVK and handover dates (pure). */
export function financeDeadlineInboxItem(
  group: DeadlineReminderGroup,
  locale?: string | null,
  clock: { timeZone: string; now: Date } = { timeZone: 'UTC', now: new Date() },
): NeedsYouItem {
  const href = financeDeadlinesHref(group.adminId);
  const earliest = group.reminders[0];
  const at = earliest
    ? burrowDayStart(deadlineReminderStartDay(earliest), clock.timeZone, clock.now)
    : clock.now.toISOString();
  return {
    id: `finance:${group.adminId}:deadlines`,
    ref: { kind: FINANCE_REF_KIND, id: `${group.adminId}:deadlines` },
    kind: 'alert',
    severity: 'info',
    nature: 'you',
    title: deadlineInboxTitle(group.reminders, locale),
    body: tServer(locale, 'finance.inbox.forBusiness', { business: group.business }),
    at,
    actions: [
      { id: 'open', label: tServer(locale, 'finance.inbox.open'), style: 'primary', kind: 'open', href },
    ],
    href,
  };
}

async function burrowClock(
  db: SourceCtx['db'],
  burrowId: string,
  now: Date,
): Promise<{ today: FinanceDate; timeZone: string }> {
  const [b] = await db.select({ timeZone: burrows.timeZone }).from(burrows).where(eq(burrows.id, burrowId));
  const timeZone = b?.timeZone ?? 'UTC';
  return { today: dayIn(now, timeZone), timeZone };
}

/** Counts, per business, unpaid sales invoices past their payment term on `today`. */
export async function overdueSalesGroups(
  db: SourceCtx['db'],
  burrowId: string,
  today: FinanceDate,
): Promise<OverdueSalesGroup[]> {
  const admins = await db
    .select({ id: financeAdministrations.id, name: financeAdministrations.name })
    .from(financeAdministrations)
    .where(eq(financeAdministrations.burrowId, burrowId));
  if (admins.length === 0) return [];
  const nameOf = new Map(admins.map((a) => [a.id, a.name]));
  const overdue = await loadOverdueSales(
    db,
    burrowId,
    admins.map((a) => a.id),
    today,
  );
  const byAdmin = new Map<string, { count: number; oldest: FinanceDate }>();
  for (const inv of overdue) {
    const cur = byAdmin.get(inv.administrationId);
    if (!cur) byAdmin.set(inv.administrationId, { count: 1, oldest: inv.dueDate });
    else
      byAdmin.set(inv.administrationId, {
        count: cur.count + 1,
        oldest: inv.dueDate < cur.oldest ? inv.dueDate : cur.oldest,
      });
  }
  return [...byAdmin.entries()]
    .map(([adminId, info]) => ({
      adminId,
      business: nameOf.get(adminId) ?? '',
      count: info.count,
      oldestDueDate: info.oldest,
    }))
    .sort((a, b) => a.oldestDueDate.localeCompare(b.oldestDueDate) || a.adminId.localeCompare(b.adminId));
}

/** Collects active tax, KVK and handover deadline reminders per business on `today`. */
export async function deadlineReminderGroups(
  db: SourceCtx['db'],
  burrowId: string,
  today: FinanceDate,
): Promise<DeadlineReminderGroup[]> {
  const loaded = await loadBusinessDeadlines(db, burrowId, today);
  const nameOf = new Map(loaded.admins.map((a) => [a.id, a.name]));
  const groups: DeadlineReminderGroup[] = [];
  for (const b of loaded.businesses) {
    const allDeadlines = loaded.byAdmin.get(b.administrationId)?.deadlines ?? b.deadlines;
    const reminders = activeDeadlineReminders(allDeadlines);
    if (reminders.length === 0) continue;
    groups.push({
      adminId: b.administrationId,
      business: nameOf.get(b.administrationId) ?? '',
      reminders,
    });
  }
  return groups.sort(
    (a, b) =>
      (a.reminders[0]?.dueDate ?? '').localeCompare(b.reminders[0]?.dueDate ?? '') ||
      a.adminId.localeCompare(b.adminId),
  );
}

/** Finance's items for the person reading the Inbox: the owner's, while Finance is on. */
export async function financeNeedsYou(ctx: SourceCtx): Promise<NeedsYouItem[]> {
  const owner = await thePerson(ctx.db, ctx.burrowId);
  if (!owner || owner.id !== ctx.personId) return [];
  if (!(await financeEnabled(ctx.db, ctx.burrowId))) return [];
  const { today, timeZone } = await burrowClock(ctx.db, ctx.burrowId, ctx.now);
  const [groups, waiting, overdue, deadlines, thresholds, links] = await Promise.all([
    questionGroups(ctx.db, ctx.burrowId),
    waitingLineGroups(ctx.db, ctx.burrowId, ctx.now),
    overdueSalesGroups(ctx.db, ctx.burrowId, today),
    deadlineReminderGroups(ctx.db, ctx.burrowId, today),
    vatThresholdGroups(ctx.db, ctx.burrowId, ctx.now),
    bankLinkInboxGroups(ctx.db, ctx.burrowId, ctx.now),
  ]);
  if (
    groups.length === 0 &&
    waiting.length === 0 &&
    overdue.length === 0 &&
    deadlines.length === 0 &&
    thresholds.length === 0 &&
    links.length === 0
  )
    return [];
  const locale = await sourceLocale(ctx);
  const clock = { timeZone, now: ctx.now };
  return [
    ...groups.map((g) => financeInboxItem(g, locale)),
    ...waiting.map((w) => financeWaitingInboxItem(w, locale)),
    ...overdue.map((o) => financeOverdueSalesInboxItem(o, locale, clock)),
    ...deadlines.map((d) => financeDeadlineInboxItem(d, locale, clock)),
    ...thresholds.map((t) => financeVatThresholdInboxItem(t, locale)),
    ...links.map((l) => financeBankLinkInboxItem(l, locale)),
  ];
}

/** The bank link's items, per business: only when the box has a link (stopped businesses raise no bank-link alarms). */
async function bankLinkInboxGroups(db: SourceCtx['db'], burrowId: string, now: Date) {
  const views = await bankLinkViews(db, burrowId, now);
  if (views.length === 0) return [];
  const [{ today }, admins] = await Promise.all([
    burrowClock(db, burrowId, now),
    db
      .select({
        id: financeAdministrations.id,
        name: financeAdministrations.name,
        endedOn: financeAdministrations.endedOn,
      })
      .from(financeAdministrations)
      .where(eq(financeAdministrations.burrowId, burrowId)),
  ]);
  const stopped = new Set(admins.filter((a) => a.endedOn && today > a.endedOn).map((a) => a.id));
  const activeViews =
    stopped.size === 0
      ? views
      : views.map((v) => ({
          ...v,
          accounts: v.accounts.filter((a) => !a.administrationId || !stopped.has(a.administrationId)),
        }));
  return bankLinkGroups(activeViews, new Map(admins.map((a) => [a.id, a.name])), now);
}

/** Per business, what its Inbox items and its open Finance screens show of the time-driven reminders. */
interface ReminderSignatures {
  /** The Inbox items' content (counts, which dates and whether overdue): the Inbox changes only when this does. */
  inbox: Map<string, string>;
  /** The same plus the local day while an age shows (“3 days overdue”, “due in 5 days”): To do and Overview. */
  screens: Map<string, string>;
}

function reminderSignatures(
  today: FinanceDate,
  waiting: readonly { adminId: string; count: number }[],
  overdue: readonly OverdueSalesGroup[],
  deadlines: readonly DeadlineReminderGroup[],
): ReminderSignatures {
  const parts = new Map<string, string[]>();
  const aging = new Set<string>();
  const addPart = (adminId: string, part: string) =>
    parts.set(adminId, [...(parts.get(adminId) ?? []), part]);
  for (const w of waiting) addPart(w.adminId, `w:${w.count}`);
  for (const o of overdue) {
    addPart(o.adminId, `o:${o.count}`);
    aging.add(o.adminId);
  }
  for (const d of deadlines) {
    addPart(d.adminId, `d:${d.reminders.map((r) => `${r.kind}:${r.period}:${r.overdue}`).join(';')}`);
    aging.add(d.adminId);
  }
  const inbox = new Map([...parts].map(([id, list]) => [id, list.join('|')] as const));
  const screens = new Map(
    [...inbox].map(([id, sig]) => [id, aging.has(id) ? `${sig}@${today}` : sig] as const),
  );
  return { inbox, screens };
}

const changedIds = (prev: ReadonlyMap<string, string>, next: ReadonlyMap<string, string>): string[] =>
  [...new Set([...prev.keys(), ...next.keys()])].filter((id) => prev.get(id) !== next.get(id)).sort();

/**
 * Hourly round: checks every burrow with Finance enabled and tells its owner when time-driven Finance reminders change
 * (bank lines crossing 14 days, sales invoices passing their due date, filing dates entering their reminder window)
 * without any command running. The Inbox hears only when its items' content changes; open Finance screens (To do,
 * Overview, Settings) also hear once per local day while an overdue age or a countdown shows, so a row never keeps
 * yesterday's “1 day overdue”. The Inbox and Finance also hear when what the bank link needs of the owner changed (an
 * account behind for a day, a consent that ends, a provider that hasn't answered for a day all come with time alone).
 */
export function createWaitingReminderRefresher(): (services: Services) => Promise<void> {
  const lastByBurrow = new Map<string, { reminders: ReminderSignatures; links: string }>();
  return async (services: Services) => {
    const allBurrows = await services.db.select({ id: burrows.id, timeZone: burrows.timeZone }).from(burrows);
    const now = services.clock();
    for (const b of allBurrows) {
      if (!(await financeEnabled(services.db, b.id))) {
        lastByBurrow.delete(b.id);
        continue;
      }
      const today = dayIn(now, b.timeZone);
      const [waiting, overdue, deadlines, links] = await Promise.all([
        waitingLineGroups(services.db, b.id, now),
        overdueSalesGroups(services.db, b.id, today),
        deadlineReminderGroups(services.db, b.id, today),
        bankLinkInboxGroups(services.db, b.id, now),
      ]);
      const next = {
        reminders: reminderSignatures(today, waiting, overdue, deadlines),
        links: links.map((l) => `${l.adminId}:${l.reason}:${l.count}`).join(','),
      };
      const prev = lastByBurrow.get(b.id);
      lastByBurrow.set(b.id, next);
      if (prev === undefined) continue;
      const inboxChanged = changedIds(prev.reminders.inbox, next.reminders.inbox);
      const screensChanged = changedIds(prev.reminders.screens, next.reminders.screens);
      const linksChanged = prev.links !== next.links;
      if (inboxChanged.length === 0 && screensChanged.length === 0 && !linksChanged) continue;
      const owner = await thePerson(services.db, b.id);
      if (!owner) continue;
      if (inboxChanged.length > 0 || linksChanged) {
        services.bus.publish({
          topic: topics.me(owner.id),
          event: { type: 'home.changed', parts: ['needsYou'] },
          eventId: null,
          at: now.toISOString(),
          outboxId: null,
        });
      }
      if (screensChanged.length > 0) {
        services.bus.publish({
          topic: topics.me(owner.id),
          event: {
            type: 'finance.changed',
            administrationId: screensChanged.length === 1 ? (screensChanged[0] as never) : null,
            areas: ['administrations', 'reports'],
          },
          eventId: null,
          at: now.toISOString(),
          outboxId: null,
        });
      }
      if (linksChanged)
        services.bus.publish({
          topic: topics.me(owner.id),
          event: { type: 'finance.changed', administrationId: null, areas: ['bank'] },
          eventId: null,
          at: now.toISOString(),
          outboxId: null,
        });
    }
  };
}

/** Registers the source, and that its items leave only by being answered (idempotent). */
export function registerFinanceInboxSource(): void {
  registerNeedsYouSource('finance', financeNeedsYou);
  registerAnswerOnly(FINANCE_REF_KIND);
}

/** Whether a session at `minor` has Finance's pages; outside a session (`undefined`), it does. */
export const readsFinance = (minor: number | undefined) => minor === undefined || minor >= FINANCE_MINOR;

/** An item as an app without Finance's pages reads it: no *Open*, and words that say what to do instead. */
function forOlderApp(item: NeedsYouItem, words: string): NeedsYouItem {
  if (item.ref.kind !== FINANCE_REF_KIND) return item;
  const { href: _href, ...rest } = item;
  return { ...rest, body: words, actions: [] };
}

/** Whether a session at `minor` has the To do page; outside a session (`undefined`), it does. */
export const readsTodo = (minor: number | undefined) => minor === undefined || minor >= FINANCE_TODO_MINOR;

/** Whether a session at `minor` knows C1's `only=bank` To do filter; outside a session (`undefined`), it does. */
export const readsWaitingFilter = (minor: number | undefined) =>
  minor === undefined || minor >= FINANCE_ANSWERS_MINOR;

/** Whether a session at `minor` knows `only=overdue` and `only=deadlines`; outside a session (`undefined`), it does. */
export const readsDeadlinesFilter = (minor: number | undefined) =>
  minor === undefined || minor >= FINANCE_DEADLINES_MINOR;

function isWaitingLinesItem(item: NeedsYouItem): boolean {
  return item.ref.kind === FINANCE_REF_KIND && item.ref.id.endsWith(WAITING_LINES_SUFFIX);
}

function isOverdueSalesItem(item: NeedsYouItem): boolean {
  return item.ref.kind === FINANCE_REF_KIND && item.ref.id.endsWith(OVERDUE_SALES_SUFFIX);
}

function isDeadlinesItem(item: NeedsYouItem): boolean {
  return item.ref.kind === FINANCE_REF_KIND && item.ref.id.endsWith(DEADLINES_SUFFIX);
}

function rewriteHref(item: NeedsYouItem, href: string): NeedsYouItem {
  return {
    ...item,
    ...(item.href ? { href } : {}),
    actions: item.actions.map((a) => (a.href ? { ...a, href } : a)),
  };
}

/** Rewrites overdue-sales and deadline Inbox items to pages older apps understand (below FINANCE_DEADLINES_MINOR). */
function forPreDeadlines(item: NeedsYouItem): NeedsYouItem {
  if (isOverdueSalesItem(item)) {
    const adminId = item.ref.id.slice(0, -OVERDUE_SALES_SUFFIX.length);
    return rewriteHref(item, financeOpenItemsHref(adminId));
  }
  if (isDeadlinesItem(item)) {
    const adminId = item.ref.id.slice(0, -DEADLINES_SUFFIX.length);
    return rewriteHref(item, financeOverviewHref(adminId));
  }
  return item;
}

/** Rewrites a waiting-lines Inbox item's target to the Bank tab for apps at minor 30–39 (no `only=bank` filter). */
function forWaitingToBankTab(item: NeedsYouItem): NeedsYouItem {
  if (isWaitingLinesItem(item)) {
    const adminId = item.ref.id.slice(0, -WAITING_LINES_SUFFIX.length);
    return rewriteHref(item, financeBankHref(adminId));
  }
  return forPreDeadlines(item);
}

/** An item as an app from before To do reads it: questions go to Questions, waiting lines to Bank, overdue to Reports, deadlines to Overview. */
function forQuestionsPage(item: NeedsYouItem): NeedsYouItem {
  if (item.ref.kind !== FINANCE_REF_KIND) return item;
  if (isWaitingLinesItem(item) || isOverdueSalesItem(item) || isDeadlinesItem(item)) {
    return forWaitingToBankTab(item);
  }
  const back = (href: string | undefined) =>
    href?.startsWith(TODO_PATH) ? `${QUESTIONS_PATH}${href.slice(TODO_PATH.length)}` : href;
  return {
    ...item,
    ...(item.href ? { href: back(item.href) } : {}),
    actions: item.actions.map((a) => (a.href ? { ...a, href: back(a.href) as string } : a)),
  };
}

const isBankLinkItem = (item: NeedsYouItem) =>
  item.ref.kind === FINANCE_REF_KIND && item.ref.id.endsWith(BANK_LINK_SUFFIX);

const isThresholdItem = (i: NeedsYouItem) =>
  i.ref?.kind === FINANCE_REF_KIND && i.ref.id.endsWith(':vat_threshold');

function dropThresholdItems(overview: HomeOverview): HomeOverview {
  return {
    ...overview,
    ...(Array.isArray(overview.needsYou)
      ? { needsYou: overview.needsYou.filter((i) => !isThresholdItem(i)) }
      : {}),
    ...(Array.isArray(overview.needsYouList)
      ? { needsYouList: overview.needsYouList.filter((i) => !isThresholdItem(i)) }
      : {}),
  };
}

/**
 * An answer as an app at `minor` reads it: a dossier without the supply date below `FINANCE_ICP_MINOR`
 * (`dossierAnswerFor`), and `home.overview`:
 * - below `FINANCE_ICP_MINOR`: no VAT threshold item (those apps have no page showing thresholds);
 * - below `FINANCE_MINOR`: no *Open* button and older-app guidance on every Finance item;
 * - `FINANCE_MINOR` .. below `FINANCE_TODO_MINOR`: question items open Questions, waiting lines open Bank,
 *   overdue sales open Reports → Open invoices, deadlines open Finance Overview;
 * - `FINANCE_TODO_MINOR` .. below `FINANCE_ANSWERS_MINOR`: question items keep To do, waiting lines open Bank,
 *   overdue sales open Reports → Open invoices, deadlines open Finance Overview;
 * - `FINANCE_ANSWERS_MINOR` .. below `FINANCE_DEADLINES_MINOR`: overdue sales open Reports → Open invoices,
 *   deadlines open Finance Overview;
 * - `FINANCE_DEADLINES_MINOR`+: unchanged (`only=overdue` and `only=deadlines`);
 * - and below `FINANCE_BANK_LINK_MINOR`, a bank link item, which such an app has nowhere to show, gets no *Open* and the
 *   older-app guidance.
 */
export async function financeAnswerFor(
  services: Services,
  op: string,
  body: unknown,
  minor: number | undefined,
): Promise<unknown> {
  if (op !== 'home.overview') return dossierAnswerFor(op, body, readsFinanceIcp(minor));
  if (!body || typeof body !== 'object') return body;
  // An app before the thresholds has no page that shows them: their item is left out.
  const overview = readsFinanceIcp(minor) ? (body as HomeOverview) : dropThresholdItems(body as HomeOverview);
  if (readsDeadlinesFilter(minor) && readsBankLink(minor)) return overview;
  const has = (list: unknown) =>
    Array.isArray(list) && (list as NeedsYouItem[]).some((i) => i.ref?.kind === FINANCE_REF_KIND);
  if (!has(overview.needsYou) && !has(overview.needsYouList)) return overview;
  const words = tServer(await burrowLocale(services), 'finance.inbox.olderApp');
  const older = (i: NeedsYouItem) => forOlderApp(i, words);
  const byMinor = readsDeadlinesFilter(minor)
    ? (i: NeedsYouItem) => i
    : readsWaitingFilter(minor)
      ? forPreDeadlines
      : readsTodo(minor)
        ? forWaitingToBankTab
        : readsFinance(minor)
          ? forQuestionsPage
          : older;
  const adapt = (i: NeedsYouItem) => (isBankLinkItem(i) && !readsBankLink(minor) ? older(i) : byMinor(i));
  return {
    ...overview,
    ...(Array.isArray(overview.needsYou) ? { needsYou: overview.needsYou.map(adapt) } : {}),
    ...(Array.isArray(overview.needsYouList) ? { needsYouList: overview.needsYouList.map(adapt) } : {}),
  };
}
