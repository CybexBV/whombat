/**
 * Pure Dutch tax, KVK and accountant-handover deadline rules and overdue sales invoice checks (items 11 & 13).
 *
 * Official Dutch rules verified on 2026-12-03:
 * - VAT (btw-aangifte), belastingdienst.nl (2026-12-03):
 *   - Monthly (`month`) and quarterly (`quarter`): return and payment due by the last day of the month following
 *     the return period (`vatDueDate`).
 *   - Yearly (`year`): return and payment due before 1 April of the next year, i.e. 31 March (`vatDueDate`).
 *   - Weekend rule (art. 19 lid 5 AWR, belastingdienst.nl 2026-12-03): the payment deadline does NOT move forward
 *     when it falls on a Saturday or Sunday; the payment must arrive by the due date, so pay before the weekend.
 *   - A date from the tax office's notice entered by the owner always wins over the standard computed date.
 * - Income tax (inkomstenbelasting, IB), belastingdienst.nl (2026-12-03):
 *   - Applies to an eenmanszaak (sole proprietorship). Standard filing before 1 May of the next year; 4-month
 *     extension to 1 September if requested before 1 May; longer under an accountant's Becon scheme.
 *   - Whombat does not compute IB dates; the owner or accountant enters the date from the notice.
 * - Corporate tax (vennootschapsbelasting, VPB), belastingdienst.nl (2026-12-03):
 *   - Applies to a B.V. Standard filing within 5 months after the end of the fiscal year (before 1 June for a
 *     calendar year); 5-month extension to 1 November if requested before 1 June; longer under an accountant's
 *     Becon scheme.
 *   - Whombat does not compute VPB dates; the owner or accountant enters the date from the notice.
 * - KVK annual accounts filing (jaarrekening deponeren), kvk.nl & BW art. 2:210(5) / art. 2:394(1-3) (2026-12-03):
 *   - Applies to a B.V. Filing is due within 8 days of adoption, counted from the day adoption actually happens.
 *   - Under art. 2:210(5) BW (all shareholders are directors, every other person entitled to attend agreed, and
 *     the articles do not exclude it), signing is adoption: 8 days after signing, with signing due when accounts
 *     are due (5 months, at most 10 with the 5-month extension: signed by 31 October and filed by 8 November for
 *     a calendar year at the latest).
 *   - Otherwise, accounts not adopted within 2 months after they were due to be prepared are filed as prepared
 *     straight away (31 July for a calendar year without the extension), and 12 months after the year is the outer
 *     limit.
 *   - Whombat does not compute KVK dates; the owner or accountant enters the date.
 *
 * Pure: zero I/O, shared by server, web and fixtures. Whombat never files anything (shadow only).
 */
import type {
  DossierKind,
  FinanceAdministration,
  FinanceDate,
  OfficialFiler,
  PeriodKey,
} from '../domain/finance.js';
import {
  DEADLINE_KINDS,
  type DeadlineApplicability,
  type DeadlineDateSource,
  type DeadlineKind,
  type FinanceDeadlineItem,
  type FinanceDeadlineReminder,
  type FinanceDeadlineSummary,
  type FinanceObligation,
} from '../domain/finance-deadlines.js';
import { previousVatPeriod } from './answers.js';
import { vatDueDate } from './overview.js';
import {
  addDays,
  addMonths,
  fiscalYearOf,
  fiscalYearRange,
  isCalendarDate,
  periodKind,
  periodRange,
  vatPeriodOf,
} from './periods.js';
import { hidesVatDueDate } from './vat-nl.js';

/** Date on which the Dutch tax and KVK rules in this module were verified against belastingdienst.nl and kvk.nl. */
export const DUTCH_DEADLINE_RULES_VERIFIED_ON: FinanceDate = '2026-12-03';

/** Days after an untouched computed standard VAT due date during which it still raises a reminder. */
export const STANDARD_VAT_OVERDUE_WINDOW_DAYS = 14;

/** Administration fields needed to evaluate what obligations apply and standard VAT due dates. */
export type DeadlineAdminFacts = Pick<
  FinanceAdministration,
  | 'id'
  | 'baseCurrency'
  | 'formKind'
  | 'vatFiling'
  | 'vatPeriod'
  | 'fiscalYearStartMonth'
  | 'startDate'
  | 'officialFiler'
>;

/** Stored deadline row input (matches `finance_deadlines` table rows). */
export interface StoredDeadlineFacts {
  id: string;
  kind: DeadlineKind;
  period: PeriodKey;
  dueDate: FinanceDate | null;
  note: string | null;
  doneAt: string | null;
}

/** Stored per-obligation filer override (`finance_deadline_filers`). */
export interface StoredDeadlineFilerFacts {
  kind: DeadlineKind;
  filer: OfficialFiler;
}

// ---------------------------------------------------------------------------------------------------------------
// Parallel-builder seam: whether a period has a Dutch VAT return
// ---------------------------------------------------------------------------------------------------------------

/**
 * Whether `admin` files its own Dutch VAT return for `period` (and therefore has a standard VAT due date).
 * Reads today's `vatFiling` (`kor`, `exempt` and fiscal `unity` have no VAT due date; non-EUR books have none;
 * the period's kind must match the business's VAT cadence).
 *
 * Single seam for dated VAT schemes: when dated `kor` / `exempt` periods land, adding the period-scheme check
 * here suppresses VAT due dates and reminders for every period without VAT returns across Overview, Settings,
 * VAT return, To do and Inbox.
 */
export function vatReturnAppliesForPeriod(
  admin: Pick<FinanceAdministration, 'baseCurrency' | 'vatFiling' | 'vatPeriod'>,
  period: PeriodKey,
): boolean {
  if (admin.baseCurrency !== 'EUR') return false;
  if (hidesVatDueDate(admin.vatFiling)) return false;
  return periodKind(period) === admin.vatPeriod;
}

/**
 * Standard Dutch VAT due date for `period`, or null when `vatReturnAppliesForPeriod(admin, period)` is false.
 * Verified on belastingdienst.nl (2026-12-03): end of the month following a month or quarter, or 31 March after
 * a year; treated as not moving for a weekend.
 */
export function standardVatDueDate(
  admin: Pick<FinanceAdministration, 'baseCurrency' | 'vatFiling' | 'vatPeriod'>,
  period: PeriodKey,
): FinanceDate | null {
  if (!vatReturnAppliesForPeriod(admin, period)) return null;
  return vatDueDate(period);
}

// ---------------------------------------------------------------------------------------------------------------
// Calendar helpers
// ---------------------------------------------------------------------------------------------------------------

function utcMs(date: FinanceDate): number {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return Date.UTC(y, m - 1, d);
}

/** Signed whole calendar days from `from` to `to` (positive when `to > from`, negative when `to < from`). */
export function daysBetween(from: FinanceDate, to: FinanceDate): number {
  return Math.round((utcMs(to) - utcMs(from)) / 86_400_000);
}

/** Whether `date` falls on a Saturday or Sunday (UTC calendar day). */
export function isWeekendDate(date: FinanceDate): boolean {
  const dow = new Date(utcMs(date)).getUTCDay();
  return dow === 0 || dow === 6;
}

/** Last weekday (Monday–Friday) on or before `date`: Saturday -> Friday (-1), Sunday -> Friday (-2). */
export function lastWeekdayOnOrBefore(date: FinanceDate): FinanceDate {
  const dow = new Date(utcMs(date)).getUTCDay();
  if (dow === 6) return addDays(date, -1);
  if (dow === 0) return addDays(date, -2);
  return date;
}

/** The VAT period immediately after `period` (same cadence: month, quarter or year). */
export function nextVatPeriod(period: PeriodKey): PeriodKey {
  const kind = periodKind(period);
  if (kind === 'month') return addMonths(period, 1);
  if (kind === 'quarter') {
    const year = Number(period.slice(0, 4));
    const q = Number(period.slice(6));
    return q < 4 ? `${String(year).padStart(4, '0')}-Q${q + 1}` : `${String(year + 1).padStart(4, '0')}-Q1`;
  }
  if (kind === 'year') return String(Number(period) + 1).padStart(4, '0');
  throw new RangeError('not a period');
}

/**
 * Default annual tax/filing year shown when adding an IB, VPB or KVK date on `today`:
 * the previous completed fiscal year if it overlaps the books (`to >= startDate`), else the current fiscal year.
 */
export function defaultAnnualPeriodFor(
  today: FinanceDate,
  fiscalYearStartMonth: number,
  startDate: FinanceDate,
): PeriodKey {
  const currentFy = fiscalYearOf(today, fiscalYearStartMonth);
  const prevFy = currentFy - 1;
  const prevRange = fiscalYearRange(prevFy, fiscalYearStartMonth);
  const chosen = prevRange.to >= startDate ? prevFy : currentFy;
  return String(chosen).padStart(4, '0');
}

/** How many days before `dueDate` a deadline starts raising a reminder in Inbox and To do. */
export function reminderLeadDays(kind: DeadlineKind, period: PeriodKey): number {
  if (kind === 'handover') return 14;
  if (kind === 'vat') return periodKind(period) === 'year' ? 30 : 14;
  return 30;
}

// ---------------------------------------------------------------------------------------------------------------
// Obligations and resolved deadlines
// ---------------------------------------------------------------------------------------------------------------

/** Whether `kind` applies to `admin`, given its legal form, VAT filing and filers. */
export function obligationApplicability(
  admin: DeadlineAdminFacts,
  kind: DeadlineKind,
  customFilers: ReadonlyMap<DeadlineKind, OfficialFiler> = new Map(),
): DeadlineApplicability {
  switch (kind) {
    case 'vat':
      if (admin.baseCurrency !== 'EUR' || hidesVatDueDate(admin.vatFiling)) return 'not_applicable';
      return 'applies';
    case 'handover': {
      if (admin.officialFiler !== 'whombat') return 'applies';
      for (const f of customFilers.values()) if (f !== 'whombat') return 'applies';
      return 'optional';
    }
    case 'ib':
      if (admin.formKind === 'eenmanszaak') return 'applies';
      if (admin.formKind === 'bv') return 'not_applicable';
      return admin.formKind === 'other' ? 'optional' : 'unconfirmed';
    case 'vpb':
    case 'kvk':
      if (admin.formKind === 'bv') return 'applies';
      if (admin.formKind === 'eenmanszaak') return 'not_applicable';
      return admin.formKind === 'other' ? 'optional' : 'unconfirmed';
  }
}

/** Resolves one business's obligations and deadlines as of `today`. */
export function resolveBusinessDeadlines(
  admin: DeadlineAdminFacts,
  storedDeadlines: readonly StoredDeadlineFacts[],
  storedFilers: readonly StoredDeadlineFilerFacts[],
  today: FinanceDate,
): { obligations: FinanceObligation[]; deadlines: FinanceDeadlineItem[] } {
  const customFilerByKind = new Map<DeadlineKind, OfficialFiler>(storedFilers.map((f) => [f.kind, f.filer]));
  const filerOf = (kind: DeadlineKind): OfficialFiler => customFilerByKind.get(kind) ?? admin.officialFiler;

  const obligations: FinanceObligation[] = DEADLINE_KINDS.map((kind) => ({
    kind,
    applicability: obligationApplicability(admin, kind, customFilerByKind),
    filer: filerOf(kind),
    filerCustom: customFilerByKind.has(kind),
  }));

  const storedByKey = new Map<string, StoredDeadlineFacts>();
  for (const row of storedDeadlines) storedByKey.set(`${row.kind}:${row.period}`, row);

  // Include active standard VAT periods (previous ended period and current period) when they overlap the books.
  const entries = new Map<
    string,
    { kind: DeadlineKind; period: PeriodKey; stored: StoredDeadlineFacts | null }
  >();
  const curVat = vatPeriodOf(today, admin.vatPeriod);
  const prevVat = previousVatPeriod(curVat);
  for (const period of [prevVat, curVat]) {
    if (periodRange(period).to < admin.startDate) continue;
    if (!vatReturnAppliesForPeriod(admin, period)) continue;
    const key = `vat:${period}`;
    entries.set(key, { kind: 'vat', period, stored: storedByKey.get(key) ?? null });
  }
  for (const row of storedDeadlines) {
    const key = `${row.kind}:${row.period}`;
    if (!entries.has(key)) entries.set(key, { kind: row.kind, period: row.period, stored: row });
  }

  const deadlines: FinanceDeadlineItem[] = [];
  for (const { kind, period, stored } of entries.values()) {
    const std = kind === 'vat' ? standardVatDueDate(admin, period) : null;
    // A period without VAT returns has no VAT date (even if an older notice date existed before switching to KOR/exempt).
    const vatBlocked = kind === 'vat' && !vatReturnAppliesForPeriod(admin, period);
    const noticeDueDate = vatBlocked ? null : (stored?.dueDate ?? null);
    const dueDate = noticeDueDate ?? std;
    const dateSource: DeadlineDateSource = noticeDueDate ? 'notice' : std ? 'standard' : 'none';
    const weekend = dueDate !== null && isWeekendDate(dueDate);
    const payByDate = dueDate !== null ? lastWeekdayOnOrBefore(dueDate) : null;
    const daysUntil = dueDate !== null ? daysBetween(today, dueDate) : null;
    const doneAt = stored?.doneAt ?? null;
    const overdue = doneAt === null && daysUntil !== null && daysUntil < 0;
    const lead = reminderLeadDays(kind, period);
    const reminded =
      doneAt === null &&
      dueDate !== null &&
      daysUntil !== null &&
      !vatBlocked &&
      daysUntil <= lead &&
      (dateSource === 'notice' || daysUntil >= -STANDARD_VAT_OVERDUE_WINDOW_DAYS);

    deadlines.push({
      id: stored?.id ?? null,
      administrationId: admin.id,
      kind,
      period,
      dueDate,
      standardDueDate: std,
      noticeDueDate,
      dateSource,
      filer: filerOf(kind),
      weekend,
      payByDate,
      note: stored?.note ?? null,
      doneAt,
      reminded,
      overdue,
      daysUntil,
    });
  }

  deadlines.sort(compareDeadlineItems);
  return { obligations, deadlines };
}

function compareDeadlineItems(a: FinanceDeadlineItem, b: FinanceDeadlineItem): number {
  const kindOrder = DEADLINE_KINDS.indexOf(a.kind) - DEADLINE_KINDS.indexOf(b.kind);
  if (kindOrder !== 0) return kindOrder;
  const dateOrder = compareText(a.dueDate ?? '~', b.dueDate ?? '~');
  if (dateOrder !== 0) return dateOrder;
  return compareText(a.period, b.period);
}

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Active reminder items for To do and Inbox from a business's resolved deadlines. */
export function activeDeadlineReminders(
  deadlines: readonly FinanceDeadlineItem[],
): FinanceDeadlineReminder[] {
  return deadlines
    .filter(
      (d): d is FinanceDeadlineItem & { dueDate: FinanceDate; payByDate: FinanceDate; daysUntil: number } =>
        d.reminded &&
        d.dueDate !== null &&
        d.payByDate !== null &&
        d.daysUntil !== null &&
        d.dateSource !== 'none',
    )
    .map((d) => ({
      administrationId: d.administrationId,
      kind: d.kind,
      period: d.period,
      dueDate: d.dueDate,
      dateSource: d.dateSource as 'standard' | 'notice',
      filer: d.filer,
      weekend: d.weekend,
      payByDate: d.payByDate,
      overdue: d.overdue,
      daysUntil: d.daysUntil,
    }))
    .sort(
      (a, b) =>
        compareText(a.dueDate, b.dueDate) ||
        DEADLINE_KINDS.indexOf(a.kind) - DEADLINE_KINDS.indexOf(b.kind) ||
        compareText(a.period, b.period),
    );
}

/**
 * Picks the single next deadline to show on Overview for a business:
 * 1. Any reminded deadline first (overdue oldest first, then earliest due date);
 * 2. Otherwise the earliest future open deadline (`dueDate >= today`);
 * 3. Null when none exists.
 */
export function pickNextDeadline(
  deadlines: readonly FinanceDeadlineItem[],
  today: FinanceDate,
): FinanceDeadlineSummary | null {
  const candidates = deadlines.filter(
    (d): d is FinanceDeadlineItem & { dueDate: FinanceDate; payByDate: FinanceDate; daysUntil: number } =>
      d.doneAt === null &&
      d.dueDate !== null &&
      d.payByDate !== null &&
      d.daysUntil !== null &&
      d.dateSource !== 'none' &&
      (d.reminded || d.dueDate >= today),
  );
  if (candidates.length === 0) return null;
  candidates.sort(
    (a, b) =>
      Number(b.reminded) - Number(a.reminded) ||
      Number(b.overdue) - Number(a.overdue) ||
      compareText(a.dueDate, b.dueDate) ||
      DEADLINE_KINDS.indexOf(a.kind) - DEADLINE_KINDS.indexOf(b.kind) ||
      compareText(a.period, b.period),
  );
  const picked = candidates[0];
  if (!picked) return null;
  return {
    kind: picked.kind,
    period: picked.period,
    dueDate: picked.dueDate,
    dateSource: picked.dateSource as 'standard' | 'notice',
    filer: picked.filer,
    weekend: picked.weekend,
    payByDate: picked.payByDate,
    overdue: picked.overdue,
    daysUntil: picked.daysUntil,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Overdue unpaid sales invoices (item 11) and To do stable keys
// ---------------------------------------------------------------------------------------------------------------

export interface OverdueSalesCandidate {
  side: 'receivable' | 'payable';
  open: number;
  documentKind?: DossierKind | null;
  dueDate?: string | null;
}

/** Whether an open item is an unpaid sales invoice strictly past its payment term on `today`. */
export function isOverdueSalesInvoice(
  item: OverdueSalesCandidate,
  today: FinanceDate,
): item is OverdueSalesCandidate & { dueDate: FinanceDate } {
  if (item.side !== 'receivable') return false;
  if (item.open <= 0) return false;
  if (item.documentKind === 'sales_credit_note' || item.documentKind === 'receipt') return false;
  if (!isCalendarDate(item.dueDate)) return false;
  return item.dueDate < today;
}

/** Stable To do key (<= 80 chars, no `|`) for an overdue unpaid sales invoice. */
export function overdueInvoiceTodoKey(
  administrationId: string,
  itemRef: string,
  dossierId: string | null,
): string {
  if (dossierId) return `o:${dossierId}`;
  const cleanRef = itemRef.replace(/\|/g, '_');
  return `o:${administrationId.slice(0, 32)}:${cleanRef.slice(0, 44)}`;
}

/** Stable To do key (<= 80 chars, no `|`) for a deadline reminder. */
export function deadlineTodoKey(administrationId: string, kind: DeadlineKind, period: PeriodKey): string {
  return `l:${administrationId}:${kind}:${period}`;
}
