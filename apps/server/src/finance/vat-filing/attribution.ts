/**
 * Which period each VAT settlement in the books counts for (docs/architecture/finance.md, “VAT return: filed, settled,
 * paid”). A settlement is an entry that moves VAT off the VAT accounts with lines coded `none`, touching no bank account,
 * not an imported opening balance and not a reversal: a filed return's own posted settlement, or one booked by hand.
 *
 * A filed return's own settlement counts for its period. One booked by hand keeps the period it was counted for the
 * first time, stored then (`finance_vat_settled_periods`), so neither a later booking nor a change of cadence moves it.
 * Until it is stored it is weighed once, in the order the journal numbered them, against the books as they stood when
 * it was booked (entries numbered before it, and for a return marked filed no further than its cut-off: the figures as
 * filed):
 * - dated in a period, up to the due date of the period before it, it counts for that period before when it takes
 *   exactly what that period still had unsettled off each VAT account it touches (its movement less the settlements
 *   already counted for it, so a period settled already never takes the next one's);
 * - else it counts for the balance an import brought from before the books, whatever their dates, when it takes exactly
 *   what is left of that balance off each VAT account it touches;
 * - else it counts for the period it is dated in.
 * Accountants often book a quarter's settlement on the day they file or pay, in the next quarter; counting it by its date
 * would draft a second settlement and short the next one. Reads only.
 */
import type { FinanceDate, PeriodKey } from '@whombat/core';
import { periodRange, vatDueDate } from '@whombat/core/finance';
import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import { financeEntries, financeLines, financeVatSettledPeriods } from '../../db/schema/index';
import { exactCents } from '../reports/balances';
import { type CadenceOn, periodBefore, periodOn } from './cadence';
import {
  type FilingAccount,
  liveFilings,
  OPENING_IMPORT_SQL,
  settlementEntries,
  TOUCHES_BANK_SQL,
  VAT_ACCOUNT_ROLES,
} from './facts';

type Reader = Db | Tx;

/** The bucket of what the VAT accounts held from before the books: an import's opening balance and its settlement. */
export const BEFORE_BOOKS = 'opening';

export interface SettlementEntry {
  entryId: string;
  entryNumber: number;
  entryDate: FinanceDate;
  /** The number of the entry that reversed it, or null while it is in force. */
  reversedBy: number | null;
  /** The day of that reversal. */
  reversedOn: FinanceDate | null;
  /** Its lines coded `none` on the VAT accounts, by account id, debit positive. */
  vat: Map<string, number>;
  /** What it put on `vat_settlement` and on the rounding account, debit positive. */
  settlement: number;
  rounding: number;
  /** A filed return's own settlement: that return's period. */
  own: PeriodKey | null;
  /** One by hand whose period was stored when it was first counted. */
  stored: boolean;
  /** The period it counts for, or `BEFORE_BOOKS`. */
  bucket: string;
}

/** Whether a settlement is in the books now: not reversed. */
export const inForce = (s: Pick<SettlementEntry, 'reversedBy'>): boolean => s.reversedBy === null;

/** Whether a settlement stands on `day`: booked by then and not reversed by then. */
export const standsOn = (s: Pick<SettlementEntry, 'entryDate' | 'reversedOn'>, day: FinanceDate): boolean =>
  s.entryDate <= day && (s.reversedOn === null || s.reversedOn > day);

/** Every settlement in the books, reversed ones too, in the journal's order, each with the period it counts for. */
export async function vatSettlements(
  db: Reader,
  adminId: string,
  chart: readonly FilingAccount[],
  cadenceOn: CadenceOn,
): Promise<SettlementEntry[]> {
  const vatIds = chart.filter((a) => a.role !== null && VAT_ACCOUNT_ROLES.has(a.role)).map((a) => a.id);
  if (vatIds.length === 0) return [];
  const settlementIds = new Set(chart.filter((a) => a.role === 'vat_settlement').map((a) => a.id));
  const roundingIds = new Set(chart.filter((a) => a.role === 'rounding').map((a) => a.id));
  const vatSet = new Set(vatIds);
  const [own, filings, stored] = await Promise.all([
    settlementEntries(db, adminId),
    liveFilings(db, adminId),
    storedSettledPeriods(db, adminId),
  ]);
  const settles = sql`exists (select 1 from finance_lines vl where vl.entry_id = ${financeEntries.id}
    and vl.vat_code = 'none' and vl.account_id in (${sql.join(
      vatIds.map((id) => sql`${id}`),
      sql`, `,
    )}))`;
  const rows = await db
    .select({
      entryId: financeEntries.id,
      entryNumber: financeEntries.number,
      entryDate: financeEntries.entryDate,
      accountId: financeLines.accountId,
      vatCode: financeLines.vatCode,
      debit: financeLines.debit,
      credit: financeLines.credit,
      reversedBy: sql<
        string | null
      >`(select min(rev.number) from finance_entries rev where rev.reverses_entry_id = ${financeEntries.id})::text`,
      reversedOn: sql<
        string | null
      >`(select min(rev.entry_date) from finance_entries rev where rev.reverses_entry_id = ${financeEntries.id})::text`,
    })
    .from(financeLines)
    .innerJoin(financeEntries, eq(financeEntries.id, financeLines.entryId))
    .where(
      and(
        eq(financeLines.adminId, adminId),
        inArray(financeLines.accountId, [...vatIds, ...settlementIds, ...roundingIds]),
        isNull(financeEntries.reversesEntryId),
        or(
          and(sql`not ${OPENING_IMPORT_SQL}`, sql`not ${TOUCHES_BANK_SQL}`, settles),
          own.size > 0 ? inArray(financeEntries.id, [...own.keys()]) : sql`false`,
        ),
      ),
    );
  const byId = new Map<string, SettlementEntry>();
  for (const r of rows) {
    let entry = byId.get(r.entryId);
    if (!entry) {
      const ownPeriod = own.get(r.entryId) ?? null;
      entry = {
        entryId: r.entryId,
        entryNumber: r.entryNumber,
        entryDate: r.entryDate,
        reversedBy: r.reversedBy === null ? null : Number(r.reversedBy),
        reversedOn: r.reversedOn,
        vat: new Map(),
        settlement: 0,
        rounding: 0,
        own: ownPeriod,
        stored: ownPeriod === null && stored.has(r.entryId),
        bucket: ownPeriod ?? stored.get(r.entryId) ?? periodOn(r.entryDate, cadenceOn),
      };
      byId.set(r.entryId, entry);
    }
    const signed = r.debit - r.credit;
    if (vatSet.has(r.accountId)) {
      if (r.vatCode === 'none') entry.vat.set(r.accountId, (entry.vat.get(r.accountId) ?? 0) + signed);
    } else if (settlementIds.has(r.accountId)) entry.settlement += signed;
    else entry.rounding += signed;
  }
  const entries = [...byId.values()].sort((a, b) => a.entryNumber - b.entryNumber);

  // The period before each one's, when it is dated up to that period's due date.
  const candidate = new Map<string, PeriodKey>();
  for (const s of entries) {
    if (s.own !== null || s.stored) continue;
    const before = periodBefore(periodOn(s.entryDate, cadenceOn), cadenceOn);
    if (s.entryDate <= vatDueDate(before)) candidate.set(s.entryId, before);
  }
  const loose = entries.filter((s) => s.own === null && !s.stored);
  if (loose.length === 0) return entries;

  // The limit (exclusive) each weighing reads the books up to: the settlement's own number, and for a return marked
  // filed no further than its cut-off.
  const limitFor = (s: SettlementEntry, bucket: string): number => {
    const filed = bucket === BEFORE_BOOKS ? undefined : filings.get(bucket);
    return filed ? Math.min(s.entryNumber, filed.cutoffEntryNumber + 1) : s.entryNumber;
  };
  const limits = new Set<number>();
  for (const s of loose) {
    limits.add(limitFor(s, BEFORE_BOOKS));
    const before = candidate.get(s.entryId);
    if (before) limits.add(limitFor(s, before));
  }
  const bounds = [...limits].sort((a, b) => a - b);
  const base = await bookedBefore(db, adminId, vatIds, [...new Set(candidate.values())], bounds);
  /** What `bucket` held on each VAT account in entries numbered below `limit`, before any settlement. */
  const baseOf = (bucket: string, limit: number): Map<string, number> => {
    const out = new Map<string, number>();
    const upTo = bounds.indexOf(limit);
    for (const [b, byAccount] of base.get(bucket) ?? []) {
      if (b > upTo) continue;
      for (const [id, v] of byAccount) out.set(id, (out.get(id) ?? 0) + v);
    }
    return out;
  };

  const counted = new Map<string, SettlementEntry[]>();
  const count = (s: SettlementEntry, bucket: string) => {
    s.bucket = bucket;
    counted.set(bucket, [...(counted.get(bucket) ?? []), s]);
  };
  for (const s of entries) {
    if (s.own !== null || s.stored) {
      count(s, s.bucket);
      continue;
    }
    const touched = [...s.vat].filter(([, v]) => v !== 0);
    /** Whether it takes exactly what `bucket` still had unsettled off each VAT account it touches. */
    const settles = (bucket: string): boolean => {
      if (touched.length === 0) return false;
      const left = baseOf(bucket, limitFor(s, bucket));
      // Settlements counted for it before this one, while they were in force when this one was booked.
      for (const t of counted.get(bucket) ?? []) {
        if (t.reversedBy !== null && t.reversedBy < s.entryNumber) continue;
        for (const [id, v] of t.vat) left.set(id, (left.get(id) ?? 0) + v);
      }
      return touched.every(([id, v]) => v === -(left.get(id) ?? 0));
    };
    const before = candidate.get(s.entryId);
    if (before !== undefined && settles(before)) count(s, before);
    else if (settles(BEFORE_BOOKS)) count(s, BEFORE_BOOKS);
    else count(s, periodOn(s.entryDate, cadenceOn));
  }
  return entries;
}

/** The period each settlement by hand was stored with when it was first counted, by entry id. */
export async function storedSettledPeriods(db: Reader, adminId: string): Promise<Map<string, string>> {
  const rows = await db
    .select({ entryId: financeVatSettledPeriods.entryId, periodKey: financeVatSettledPeriods.periodKey })
    .from(financeVatSettledPeriods)
    .where(eq(financeVatSettledPeriods.adminId, adminId));
  return new Map(rows.map((r) => [r.entryId, r.periodKey]));
}

/**
 * Per bucket (each period in `periods`, and `BEFORE_BOOKS`), per slice of entry numbers (`width_bucket` over `bounds`)
 * and per VAT account: what the lines the return counts (dated in the period, not coded `none`, not an imported opening
 * balance) or an import's opening balance put there, debit positive.
 */
async function bookedBefore(
  db: Reader,
  adminId: string,
  vatIds: readonly string[],
  periods: readonly PeriodKey[],
  bounds: readonly number[],
): Promise<Map<string, Map<number, Map<string, number>>>> {
  const out = new Map<string, Map<number, Map<string, number>>>();
  if (bounds.length === 0) return out;
  const ranges = [
    sql`(${BEFORE_BOOKS}, null::date, null::date)`,
    ...periods.map((p) => {
      const { from, to } = periodRange(p);
      return sql`(${p}, ${from}::date, ${to}::date)`;
    }),
  ];
  const rows = await db.execute<{ account_id: string; key: string; b: number; sum: string }>(sql`
    select finance_lines.account_id as account_id, r.key as key,
      width_bucket(finance_entries.number, array[${sql.join(
        bounds.map((n) => sql`${n}::int`),
        sql`, `,
      )}]) as b,
      coalesce(sum(finance_lines.debit - finance_lines.credit), 0)::text as sum
    from finance_lines
    join finance_entries on finance_entries.id = finance_lines.entry_id
    join (values ${sql.join(ranges, sql`, `)}) as r(key, f, t) on (
      (r.f is null and ${OPENING_IMPORT_SQL})
      or (r.f is not null and finance_entries.entry_date between r.f and r.t
        and finance_lines.vat_code is distinct from 'none' and not ${OPENING_IMPORT_SQL}))
    where finance_lines.admin_id = ${adminId}
      and finance_lines.account_id in (${sql.join(
        vatIds.map((id) => sql`${id}`),
        sql`, `,
      )})
    group by 1, 2, 3`);
  for (const r of rows) {
    const byBucket = out.get(r.key) ?? new Map<number, Map<string, number>>();
    const b = Number(r.b);
    const byAccount = byBucket.get(b) ?? new Map<string, number>();
    byAccount.set(r.account_id, (byAccount.get(r.account_id) ?? 0) + exactCents(r.sum));
    byBucket.set(b, byAccount);
    out.set(r.key, byBucket);
  }
  return out;
}
