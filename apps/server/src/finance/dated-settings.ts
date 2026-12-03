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

/** The ICP settings of each quarter, read on its last day. */
export function icpSettingsFor(
  admin: AdministrationRow,
  changes: readonly AdminSettingChange[],
): (quarter: QuarterKey) => IcpQuarterSettings {
  return (quarter) => {
    const day = periodRange(quarter).to;
    const yearlyPermit = Boolean(settingOn(changes, 'icpYearlyPermit', day, admin.icpYearlyPermit ?? false));
    return {
      chosen: settingOn<VatPeriod | null>(
        changes,
        'icpPeriod',
        day,
        (admin.icpPeriod as VatPeriod | null) ?? null,
      ),
      vatPeriod: settingOn<VatPeriod>(changes, 'vatPeriod', day, admin.vatPeriod),
      yearlyPermit,
      yearlyPermitDue: settingOn<FinanceDate | null>(
        changes,
        'icpYearlyPermitDue',
        day,
        admin.icpYearlyPermitDue ?? null,
      ),
      yearlyPermitFrom: yearlyPermit ? settingOnSince(changes, 'icpYearlyPermit', day) : null,
    };
  };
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

  const qEnd = periodRange(quarter).to;
  const euKorInQuarter = euKorOn(qEnd) && euKorSince(qEnd) <= qEnd;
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
    euKorInQuarter,
    euKorCountriesInQuarter: euKorInQuarter ? countries(qEnd) : [],
  };
}
