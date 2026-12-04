/**
 * The ICP and threshold settings of businesses as they stood on a day, read from their change history
 * (`finance_admin_changes`), so a past period uses what applied then (`@whombat/core/finance` `settingOn`).
 */
import type { FinanceDate, QuarterKey, VatPeriod } from '@whombat/core';
import {
  type AdminSettingChange,
  EU_KOR_EFFECTIVE_DATE,
  type IcpQuarterSettings,
  periodRange,
  settingOn,
  settingOnSince,
  type VatThresholdSettings,
} from '@whombat/core/finance';
import { and, inArray, sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import { financeAdminChanges } from '../db/schema/index';
import type { AdministrationRow } from './views';

type Reader = Db | Tx;

/** The dated fields the ICP listing and the thresholds read per period. */
const PERIOD_FIELDS = [
  'vatPeriod',
  'icpPeriod',
  'icpYearlyPermit',
  'icpYearlyPermitDue',
  'euKor',
  'euKorCountries',
  'distanceSalesForeignVat',
  'distanceSalesOptedForeign',
];

/** Each business's recorded changes of the fields read per period (one query for all of them). */
export async function loadSettingChanges(
  db: Reader,
  adminIds: readonly string[],
): Promise<Map<string, AdminSettingChange[]>> {
  const out = new Map<string, AdminSettingChange[]>();
  if (adminIds.length === 0) return out;
  const rows = await db
    .select({
      adminId: financeAdminChanges.adminId,
      version: financeAdminChanges.version,
      effectiveFrom: financeAdminChanges.effectiveFrom,
      changed: financeAdminChanges.changed,
    })
    .from(financeAdminChanges)
    .where(
      and(
        inArray(financeAdminChanges.adminId, [...adminIds]),
        sql`${financeAdminChanges.changed} ?| array[${sql.join(
          PERIOD_FIELDS.map((f) => sql`${f}`),
          sql`, `,
        )}]::text[]`,
      ),
    );
  for (const r of rows) {
    const list = out.get(r.adminId) ?? [];
    list.push({
      version: r.version,
      effectiveFrom: r.effectiveFrom,
      changed: r.changed as AdminSettingChange['changed'],
    });
    out.set(r.adminId, list);
  }
  return out;
}

/** The days of `[from, to]` on which `fields` changed, with both ends. */
function daysToRead(
  changes: readonly AdminSettingChange[],
  fields: readonly string[],
  from: FinanceDate,
  to: FinanceDate,
): FinanceDate[] {
  const days = new Set<FinanceDate>([from, to]);
  for (const c of changes) {
    const day = c.effectiveFrom;
    if (day && day >= from && day <= to && fields.some((f) => f in c.changed)) days.add(day);
  }
  return [...days].sort();
}

/**
 * The filing dates entered from the yearly permit, in the order they were set, without a date cleared while the permit
 * stayed on (a mistake taken back). Ending the permit clears its date too, but the years it covered keep theirs.
 */
function permitDuesKept(changes: readonly AdminSettingChange[], current: FinanceDate | null): FinanceDate[] {
  const own = changes.filter((c) => 'icpYearlyPermitDue' in c.changed).sort((a, b) => a.version - b.version);
  const steps: { value: unknown; endsPermit: boolean }[] = [];
  if (own[0]) steps.push({ value: own[0].changed.icpYearlyPermitDue?.from, endsPermit: false });
  for (const c of own) {
    steps.push({
      value: c.changed.icpYearlyPermitDue?.to,
      endsPermit: c.changed.icpYearlyPermit?.to === false,
    });
  }
  steps.push({ value: current, endsPermit: false });
  const out: FinanceDate[] = [];
  let previous: FinanceDate | null = null;
  for (const { value, endsPermit } of steps) {
    const day = typeof value === 'string' ? (value as FinanceDate) : null;
    if (day !== null && day !== previous) out.push(day);
    const cleared = day === null && previous !== null && !endsPermit ? out.lastIndexOf(previous) : -1;
    if (cleared >= 0) out.splice(cleared, 1);
    previous = day;
  }
  return out;
}

/**
 * The ICP settings of each quarter, read on its first day: a cadence change takes effect from the start of a filing
 * period, so the quarters before it keep their cadence. The yearly permit holds for a year only when it and the
 * yearly choice hold on every day of it (a permit covers a whole year or nothing), and the VAT returns are yearly
 * only when they are on every day of it. A filing date entered from the permit is found for the year it belongs to
 * whenever it was entered.
 */
export function icpSettingsFor(
  admin: AdministrationRow,
  changes: readonly AdminSettingChange[],
): ((quarter: QuarterKey) => IcpQuarterSettings) & {
  yearlyThroughout: (year: number) => boolean;
  vatYearlyThroughout: (year: number) => boolean;
} {
  const permitOn = (day: FinanceDate) =>
    Boolean(settingOn(changes, 'icpYearlyPermit', day, admin.icpYearlyPermit ?? false));
  const chosenOn = (day: FinanceDate) =>
    settingOn<VatPeriod | null>(changes, 'icpPeriod', day, (admin.icpPeriod as VatPeriod | null) ?? null);
  const duesEntered = permitDuesKept(changes, admin.icpYearlyPermitDue ?? null);
  const settingsFor = (quarter: QuarterKey): IcpQuarterSettings => {
    const day = periodRange(quarter).from;
    const yearlyPermit = permitOn(day);
    return {
      chosen: chosenOn(day),
      vatPeriod: settingOn<VatPeriod>(changes, 'vatPeriod', day, admin.vatPeriod),
      yearlyPermit,
      yearlyPermitDue: settingOn<FinanceDate | null>(
        changes,
        'icpYearlyPermitDue',
        day,
        admin.icpYearlyPermitDue ?? null,
      ),
      yearlyPermitDuesEntered: duesEntered,
      yearlyPermitFrom: yearlyPermit ? settingOnSince(changes, 'icpYearlyPermit', day) : null,
    };
  };
  const yearlyThroughout = (year: number) => {
    const y = String(year).padStart(4, '0');
    return daysToRead(changes, ['icpYearlyPermit', 'icpPeriod'], `${y}-01-01`, `${y}-12-31`).every(
      (day) => permitOn(day) && chosenOn(day) === 'year',
    );
  };
  const vatYearlyThroughout = (year: number) => {
    const y = String(year).padStart(4, '0');
    return daysToRead(changes, ['vatPeriod'], `${y}-01-01`, `${y}-12-31`).every(
      (day) => settingOn<VatPeriod>(changes, 'vatPeriod', day, admin.vatPeriod) === 'year',
    );
  };
  return Object.assign(settingsFor, { yearlyThroughout, vatYearlyThroughout });
}

const later = (a: FinanceDate, b: FinanceDate) => (a > b ? a : b);

/** The threshold settings for a report of `quarter` read `today`. */
export function thresholdSettingsFor(
  admin: AdministrationRow,
  changes: readonly AdminSettingChange[],
  today: FinanceDate,
  quarter: QuarterKey,
): VatThresholdSettings {
  const on = <T>(field: string, day: FinanceDate, current: T) => settingOn<T>(changes, field, day, current);
  const foreignVat = (day: FinanceDate) =>
    Boolean(on('distanceSalesForeignVat', day, admin.distanceSalesForeignVat ?? false));
  const opted = (day: FinanceDate) =>
    Boolean(on('distanceSalesOptedForeign', day, admin.distanceSalesOptedForeign ?? false));
  const euKorOn = (day: FinanceDate) => Boolean(on('euKor', day, admin.euKor ?? false));
  const euKorSince = (day: FinanceDate) =>
    later(EU_KOR_EFFECTIVE_DATE, settingOnSince(changes, 'euKor', day) ?? admin.startDate);
  const countries = (day: FinanceDate) =>
    on<string[]>('euKorCountries', day, admin.euKorCountries ?? []) ?? [];
  // EU-KOR applies on a day it is on, from 1 January 2025 and the books' first day.
  const firstDay = later(EU_KOR_EFFECTIVE_DATE, admin.startDate);
  const appliesOn = (day: FinanceDate) => day >= firstDay && euKorOn(day);
  /** The days of a quarter EU-KOR applied on that its settings can differ on (empty when it applied on none). */
  const appliedDays = (q: QuarterKey) => {
    const { from, to } = periodRange(q);
    const days = daysToRead(changes, ['euKor', 'euKorCountries'], from, to);
    if (firstDay > from && firstDay <= to) days.push(firstDay);
    return days.filter(appliesOn);
  };

  const inQuarter = appliedDays(quarter);
  const year = quarter.slice(0, 4);
  const euKorToday = euKorOn(today);
  const optedToday = opted(today);
  return {
    chosenAbroadOn: (day) => foreignVat(day) || opted(day),
    foreignVatToday: foreignVat(today),
    optedToday,
    optedFrom: optedToday
      ? (settingOnSince(changes, 'distanceSalesOptedForeign', today) ?? admin.startDate)
      : null,
    euKorToday,
    euKorStartsOn: euKorToday ? euKorSince(today) : null,
    euKorCountriesToday: euKorToday ? countries(today) : [],
    // Each quarter EU-KOR applied on some day of is reported, the quarter it ended in too.
    euKorInQuarter: inQuarter.length > 0,
    euKorCountriesInQuarter: [...new Set(inQuarter.flatMap(countries))],
    euKorQuartersOfYear: (['Q1', 'Q2', 'Q3', 'Q4'] as const)
      .map((q) => `${year}-${q}` as QuarterKey)
      .filter((q) => appliedDays(q).length > 0),
  };
}
