/**
 * The VAT part of *Keep aside* (docs/architecture/finance.md, “Set aside”): each part counted on its own, and what is
 * to get back named apart, never taken off what is owed. The parts, as they stand today:
 * - each return marked filed: its filed 5g less what was paid for it, and apart from it what was booked in its period
 *   after it was filed (a correction, but not a purchase that arrived the next fiscal year, whose VAT the accountant
 *   places) less what a later return took in of it when it was filed. Its days are its own:
 *   their VAT counts there once, before the rest is grouped by the cadence of its day, so a later switch of cadence
 *   dated back over them never counts them again;
 * - each period not filed yet (the open one among them): its own VAT on the VAT accounts, with what the settlements
 *   counted for it moved (`attribution.ts`: a settlement and its reversal stay with the period it settled) and what was
 *   paid for it; under the cash scheme a sales invoice's VAT counts in the period its money came in, by the share paid,
 *   and not at all while it isn't paid (`cashSalesVat`);
 * - the balance from before the books: imported opening balances, the settlements counted for them and what was paid
 *   for a period before the books began.
 * VAT counts from the day the owner ended KOR: what the VAT accounts hold from the KOR days before it no return counts.
 * A payment counts for a period when the *VAT* bank answer named it; one with an additional assessment's reference pays
 * what a filed return still lacks first and then its correction, and for a period not filed its own VAT. Whatever else
 * sits on `vat_settlement` (a payment or refund booked by hand, without a period) pays what is owed, or takes off what
 * is to get back, in total. Reads only.
 */
import type { FinanceDate, PeriodKey } from '@whombat/core';
import { addDays, periodRange } from '@whombat/core/finance';
import { and, eq, inArray, isNotNull, isNull, lte, notInArray, sql } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import {
  burrows,
  financeEntries,
  financeLines,
  financePostings,
  financeProposals,
} from '../../db/schema/index';
import { exactCents } from '../reports/balances';
import { loadAdminVatSchemes } from '../vat-schemes';
import type { AdministrationRow } from '../views';
import { datingRules } from './arrival';
import { BEFORE_BOOKS, type SettlementEntry, standsOn, vatSettlements } from './attribution';
import { compare } from './cadence';
import { type DatingContext, laterYearEntries } from './documents';
import {
  assessmentPaysReturn,
  type FilingAccount,
  filingChart,
  liveFilings,
  OPENING_IMPORT_SQL,
  REVERSED_SQL,
  VAT_ACCOUNT_ROLES,
} from './facts';
import { periodOn, vatCadence } from './movement';

type Reader = Db | Tx;

const add = (map: Map<string, number>, key: string, value: number) =>
  map.set(key, (map.get(key) ?? 0) + value);

type DaySpan = { from: FinanceDate; to: FinanceDate };

/** The KOR days before the day the owner ended KOR (`kor_ended_on`), by the dated schemes; none while KOR never ended. */
async function korDaysBeforeEnd(db: Reader, admin: AdministrationRow): Promise<DaySpan[]> {
  const end = admin.korEndedOn;
  if (end === null) return [];
  const last = addDays(end, -1);
  return (await loadAdminVatSchemes(db, admin))
    .filter((p) => p.scheme === 'kor' && p.startsOn <= last)
    .map((p) => ({ from: p.startsOn, to: p.endsOn !== null && p.endsOn < last ? p.endsOn : last }));
}

/** VAT owed and VAT to get back today, each part counted on its own (see the header). Credit positive amounts. */
export async function vatToKeepAside(
  db: Reader,
  admin: AdministrationRow,
  today: FinanceDate,
): Promise<{ owed: number; refund: number }> {
  const [chart, cadenceOn, filings, korDays] = await Promise.all([
    filingChart(db, admin.id),
    vatCadence(db, admin),
    liveFilings(db, admin.id),
    korDaysBeforeEnd(db, admin),
  ]);
  const vatIds = chart.filter((a) => a.role !== null && VAT_ACCOUNT_ROLES.has(a.role)).map((a) => a.id);
  const settlementIds = chart.filter((a) => a.role === 'vat_settlement').map((a) => a.id);
  const all = await vatSettlements(db, admin.id, chart, cadenceOn);
  const settlements = all.filter((s) => standsOn(s, today));
  // Returns marked filed with a 5g: the 5g as filed stands for what their period held when they were filed.
  const filed = new Map(
    [...filings.values()]
      .filter((f) => f.fiveG !== null && periodRange(f.periodKey).to <= today)
      .map((f) => [f.periodKey, f]),
  );
  /** The part a period's amounts count in: a period before the books counts with the balance from before them. */
  const partOf = (bucket: string) =>
    bucket !== BEFORE_BOOKS && periodRange(bucket).to < admin.startDate ? BEFORE_BOOKS : bucket;
  // A day a filed return holds is that return's; any other day goes with the period of its cadence.
  const spans = [...filed.keys()].map((period) => ({ period, ...periodRange(period) }));
  const periodOf = (day: FinanceDate): PeriodKey =>
    spans.find((f) => f.from <= day && f.to >= day)?.period ?? periodOn(day, cadenceOn);

  // A purchase dated in a filed return that arrived the next fiscal year is no correction of it: the accountant places
  // its VAT, as the return's panel and the accountant's list say.
  let dating: DatingContext | undefined;
  const laterYear = async (period: PeriodKey): Promise<ReadonlySet<string>> => {
    const filing = filed.get(period);
    if (!filing) return new Set();
    if (!dating) {
      const [burrow] = await db
        .select({ timeZone: burrows.timeZone })
        .from(burrows)
        .where(eq(burrows.id, admin.burrowId));
      dating = { timeZone: burrow?.timeZone ?? 'UTC', rules: await datingRules(db, admin, { cadenceOn }) };
    }
    return laterYearEntries(db, admin.id, dating, filing);
  };

  const parts = new Map<string, number>();
  const [booked, onSettlement, paid] = await Promise.all([
    vatByPeriod(db, admin.id, vatIds, all, filed, today, periodOf, laterYear, korDays),
    settlementAccount(db, admin.id, settlementIds, today),
    taggedPayments(db, admin.id, settlementIds, today),
  ]);
  for (const [bucket, value] of booked.byPeriod) {
    const part = partOf(bucket);
    // A filed period's lines up to its cut-off are what the 5g as filed stands for; later ones are its correction.
    if (!filed.has(part)) add(parts, part, value);
  }
  for (const [period, value] of booked.corrections) add(parts, `${period}:correction`, value);
  for (const [period, f] of filed) {
    add(parts, period, f.fiveG as number);
    // A correction a later return took in counts in that return's 5g as filed, not again on its own.
    for (const c of f.includedCorrections)
      add(parts, filed.has(c.period) ? `${c.period}:correction` : partOf(c.period), -c.vat);
  }

  // What the settlements moved, credit positive: on a filed period the 5g as filed stands for them.
  let settled = 0;
  for (const s of settlements) {
    settled -= s.settlement;
    const part = partOf(s.bucket);
    if (filed.has(part)) continue;
    for (const v of s.vat.values()) add(parts, part, -v);
    add(parts, part, -s.settlement);
  }
  // A payment of an additional assessment pays what a filed return still lacks first, and the rest its correction;
  // for a period not marked filed, or before the books, it pays the period's own VAT.
  let tagged = 0;
  for (const [period, { onReturn, assessments }] of paid) {
    tagged += onReturn + assessments;
    const f = filed.get(period);
    if (!f) {
      add(parts, partOf(period), onReturn + assessments);
      continue;
    }
    const pays = -assessmentPaysReturn(f.fiveG, -onReturn, -assessments);
    add(parts, period, onReturn + pays);
    add(parts, `${period}:correction`, assessments - pays);
  }
  add(parts, BEFORE_BOOKS, onSettlement.opening);

  // Under the cash scheme the VAT of a sales invoice is owed in the period its money comes in.
  if (admin.vatCashScheme) {
    for (const [period, vat] of await cashSalesVat(db, admin.id, chart, today, periodOf))
      if (!filed.has(partOf(period))) add(parts, partOf(period), vat);
  }

  let owed = 0;
  let refund = 0;
  for (const p of parts.values()) {
    if (p > 0) owed += p;
    else refund -= p;
  }
  // The rest of `vat_settlement`, booked without a period: a payment pays what is owed, a refund takes off what is to
  // get back, and only what goes beyond counts the other way.
  const rest = onSettlement.total - onSettlement.opening - settled - tagged;
  if (rest < 0) {
    const pays = Math.min(owed, -rest);
    owed -= pays;
    refund += -rest - pays;
  } else if (rest > 0) {
    const takes = Math.min(refund, rest);
    refund -= takes;
    owed += rest - takes;
  }
  return { owed, refund };
}

/**
 * The VAT accounts today by the period each line is dated in, credit positive, imported opening balances under
 * `BEFORE_BOOKS`, leaving out the settlements (counted by `attribution.ts`) and their reversals, and the lines dated in
 * `skip` (a reversal by its original's day); and per filed period apart, what was booked in it after its cut-off, but
 * the entries `laterYear` names for it.
 */
async function vatByPeriod(
  db: Reader,
  adminId: string,
  vatIds: readonly string[],
  settlements: readonly SettlementEntry[],
  filed: ReadonlyMap<PeriodKey, { cutoffEntryNumber: number }>,
  today: FinanceDate,
  periodOf: (day: FinanceDate) => PeriodKey,
  laterYear: (period: PeriodKey) => Promise<ReadonlySet<string>>,
  skip: readonly DaySpan[] = [],
): Promise<{ byPeriod: Map<string, number>; corrections: Map<PeriodKey, number> }> {
  const byPeriod = new Map<string, number>();
  const corrections = new Map<PeriodKey, number>();
  if (vatIds.length === 0) return { byPeriod, corrections };
  const ids = settlements.map((s) => s.entryId);
  const dayOf = sql`coalesce((select o.entry_date from finance_entries o
    where o.id = ${financeEntries.reversesEntryId}), ${financeEntries.entryDate})`;
  const where = and(
    eq(financeLines.adminId, adminId),
    inArray(financeLines.accountId, [...vatIds]),
    lte(financeEntries.entryDate, today),
    ...(ids.length > 0
      ? [
          notInArray(financeEntries.id, ids),
          notInArray(sql`coalesce(${financeEntries.reversesEntryId}, '')`, ids),
        ]
      : []),
    ...(skip.length > 0
      ? [
          sql`not (${sql.join(
            skip.map((r) => sql`${dayOf} between ${r.from}::date and ${r.to}::date`),
            sql` or `,
          )})`,
        ]
      : []),
  );
  const credit = sql<string>`coalesce(sum(${financeLines.credit} - ${financeLines.debit}), 0)::text`;
  const ranges = [...filed].map(([period, f]) => {
    const { from, to } = periodRange(period);
    return sql`(${period}, ${from}::date, ${to}::date, ${f.cutoffEntryNumber}::int)`;
  });
  const [months, after] = await Promise.all([
    db
      .select({
        month: sql<string>`to_char(${financeEntries.entryDate}, 'YYYY-MM')`,
        opening: OPENING_IMPORT_SQL,
        sum: credit,
      })
      .from(financeLines)
      .innerJoin(financeEntries, eq(financeEntries.id, financeLines.entryId))
      .where(where)
      .groupBy(sql`1`, sql`2`),
    ranges.length === 0
      ? Promise.resolve([])
      : db
          .select({ period: sql<string>`r.key`, entryId: financeEntries.id, sum: credit })
          .from(financeLines)
          .innerJoin(financeEntries, eq(financeEntries.id, financeLines.entryId))
          .innerJoin(
            sql`(values ${sql.join(ranges, sql`, `)}) as r(key, f, t, cutoff)`,
            sql`${financeEntries.entryDate} between r.f and r.t and ${financeEntries.number} > r.cutoff
              and not ${OPENING_IMPORT_SQL}`,
          )
          .where(where)
          .groupBy(sql`1`, sql`2`),
  ]);
  for (const r of months)
    add(byPeriod, r.opening ? BEFORE_BOOKS : periodOf(`${r.month}-01`), exactCents(r.sum));
  const leaveOut = new Map<PeriodKey, ReadonlySet<string>>();
  for (const period of new Set(after.map((r) => r.period))) leaveOut.set(period, await laterYear(period));
  for (const r of after)
    if (!leaveOut.get(r.period)?.has(r.entryId)) add(corrections, r.period, exactCents(r.sum));
  return { byPeriod, corrections };
}

/** What `vat_settlement` holds today, credit positive, and how much of it imported opening balances put there. */
async function settlementAccount(
  db: Reader,
  adminId: string,
  settlementIds: readonly string[],
  today: FinanceDate,
): Promise<{ total: number; opening: number }> {
  if (settlementIds.length === 0) return { total: 0, opening: 0 };
  const [row] = await db
    .select({
      total: sql<string>`coalesce(sum(${financeLines.credit} - ${financeLines.debit}), 0)::text`,
      opening: sql<string>`coalesce(sum(${financeLines.credit} - ${financeLines.debit}) filter (where ${OPENING_IMPORT_SQL}), 0)::text`,
    })
    .from(financeLines)
    .innerJoin(financeEntries, eq(financeEntries.id, financeLines.entryId))
    .where(
      and(
        eq(financeLines.adminId, adminId),
        inArray(financeLines.accountId, [...settlementIds]),
        lte(financeEntries.entryDate, today),
      ),
    );
  return { total: exactCents(row?.total ?? '0'), opening: exactCents(row?.opening ?? '0') };
}

/**
 * What the *VAT* bank answers moved on `vat_settlement` up to today, by the period they named, credit positive: posted
 * entries neither reversed nor a reversal, those that pay an additional assessment apart from those for the return.
 */
async function taggedPayments(
  db: Reader,
  adminId: string,
  settlementIds: readonly string[],
  today: FinanceDate,
): Promise<Map<PeriodKey, { onReturn: number; assessments: number }>> {
  const out = new Map<PeriodKey, { onReturn: number; assessments: number }>();
  if (settlementIds.length === 0) return out;
  const period = sql<string>`${financeProposals.origin}->>'vatPeriod'`;
  const assessment = sql<boolean>`coalesce(${financeProposals.origin}->>'vatFor' = 'additional_assessment', false)`;
  const rows = await db
    .select({
      period,
      assessment,
      sum: sql<string>`coalesce(sum(${financeLines.credit} - ${financeLines.debit}), 0)::text`,
    })
    .from(financeLines)
    .innerJoin(financeEntries, eq(financeEntries.id, financeLines.entryId))
    .innerJoin(financePostings, eq(financePostings.id, financeEntries.postingId))
    .innerJoin(financeProposals, eq(financeProposals.id, financePostings.proposalId))
    .where(
      and(
        eq(financeLines.adminId, adminId),
        inArray(financeLines.accountId, [...settlementIds]),
        lte(financeEntries.entryDate, today),
        isNull(financeEntries.reversesEntryId),
        sql`not ${REVERSED_SQL}`,
        sql`${financeProposals.origin}->>'kind' = 'answer' and ${financeProposals.origin}->>'answer' = 'vat'`,
        sql`${period} is not null`,
      ),
    )
    .groupBy(sql`1`, sql`2`);
  for (const r of rows) {
    const part = out.get(r.period) ?? { onReturn: 0, assessments: 0 };
    if (r.assessment) part.assessments += exactCents(r.sum);
    else part.onReturn += exactCents(r.sum);
    out.set(r.period, part);
  }
  return out;
}

/**
 * Under the cash scheme, how sales invoices' VAT moves between periods, credit positive: the VAT of an invoice and of
 * its credit notes leaves the periods they are dated in, and counts in the period of each payment by the share of what
 * was billed (less what was credited) that it paid, so a credit note offsets the invoice where it is paid. What isn't
 * paid yet counts nowhere: the VAT is owed once the money is in (belastingdienst.nl, “Kasstelsel: btw berekenen op basis
 * van uw kas- en bankadministratie”, read 4 December 2026). A €1,210 February invoice paid in April counts its €210 in
 * April; with a €605 credit note in April and nothing paid, none of it counts yet.
 */
async function cashSalesVat(
  db: Reader,
  adminId: string,
  chart: readonly FilingAccount[],
  today: FinanceDate,
  periodOf: (day: FinanceDate) => PeriodKey,
): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const payable = chart.filter((a) => a.role === 'vat_payable').map((a) => a.id);
  const receivable = chart.filter((a) => a.role === 'receivables').map((a) => a.id);
  if (payable.length === 0 || receivable.length === 0) return out;
  const payableIn = sql.join(
    payable.map((id) => sql`${id}`),
    sql`, `,
  );
  // What each entry moved on each sales item that carries VAT up to today, with the entry's own VAT (null when it books
  // none: a payment, a refund).
  const rows = await db
    .select({
      itemRef: sql<string>`${financeLines.itemRef}`,
      entryId: financeLines.entryId,
      entryDate: financeEntries.entryDate,
      number: financeEntries.number,
      moved: sql<string>`coalesce(sum(${financeLines.debit} - ${financeLines.credit}), 0)::text`,
      vat: sql<string | null>`(select sum(v.credit - v.debit)::text from finance_lines v
        where v.entry_id = ${financeLines.entryId} and v.account_id in (${payableIn}))`,
    })
    .from(financeLines)
    .innerJoin(financeEntries, eq(financeEntries.id, financeLines.entryId))
    .where(
      and(
        eq(financeLines.adminId, adminId),
        inArray(financeLines.accountId, receivable),
        isNotNull(financeLines.itemRef),
        lte(financeEntries.entryDate, today),
        sql`${financeLines.itemRef} in (select l2.item_ref from finance_lines l2 where l2.admin_id = ${adminId}
          and l2.item_ref is not null and exists (select 1 from finance_lines v2 where v2.entry_id = l2.entry_id
          and v2.account_id in (${payableIn})))`,
      ),
    )
    .groupBy(financeLines.itemRef, financeLines.entryId, financeEntries.entryDate, financeEntries.number);
  // An entry billing several items shares its VAT out by what it billed on each, to the cent: the shares add up to
  // the entry's VAT exactly.
  const shareOf = vatShares(rows.flatMap((r) => (r.vat === null ? [] : [r])));
  const byItem = new Map<string, typeof rows>();
  for (const r of rows) byItem.set(r.itemRef, [...(byItem.get(r.itemRef) ?? []), r]);
  for (const events of byItem.values()) {
    events.sort((a, b) => compare(a.entryDate, b.entryDate) || a.number - b.number);
    let vat = 0;
    let billed = 0;
    let paid = 0;
    let due = 0;
    for (const e of events) {
      const moved = exactCents(e.moved);
      const period = periodOf(e.entryDate);
      if (e.vat !== null) {
        const share = shareOf.get(`${e.entryId}\0${e.itemRef}`) ?? 0;
        vat += share;
        billed += moved;
        add(out, period, -share);
      } else paid -= moved;
      const now = proratedCashVat(vat, paid, billed);
      add(out, period, now - due);
      due = now;
    }
  }
  return out;
}

/** Sign-symmetric half-cent rounding for cash-scheme VAT due on a partially paid invoice or credit note. */
export function proratedCashVat(vat: number, paid: number, billed: number): number {
  if (billed <= 0) return 0;
  const abs = Math.round((Math.abs(vat) * Math.min(Math.max(paid, 0), billed)) / billed);
  if (abs === 0) return 0;
  return vat < 0 ? -abs : abs;
}

/**
 * Each item's share of its entry's VAT, by what the entry billed on it, in whole cents that add up to the entry's VAT:
 * each share rounded down, and the cents left over going one each to the largest remainders (the first item listed
 * first when they tie). Keyed by `entryId\0itemRef`. Pure.
 */
export function vatShares(
  rows: readonly { entryId: string; itemRef: string; moved: string; vat: string | null }[],
): Map<string, number> {
  const out = new Map<string, number>();
  const byEntry = new Map<string, (typeof rows)[number][]>();
  for (const r of rows) byEntry.set(r.entryId, [...(byEntry.get(r.entryId) ?? []), r]);
  for (const [entryId, items] of byEntry) {
    const vat = exactCents(items[0]?.vat ?? '0');
    const billed = items.map((r) => exactCents(r.moved));
    const total = billed.reduce((a, b) => a + b, 0);
    if (total === 0) {
      for (const r of items) out.set(`${entryId}\0${r.itemRef}`, 0);
      continue;
    }
    // Shares worked out on the VAT's size, its sign put back after: rounding never leans to one side.
    const parts = billed.map((b, i) => {
      const exact = (Math.abs(vat) * b * Math.sign(total)) / Math.abs(total);
      const down = Math.floor(exact);
      return { i, down, rest: exact - down };
    });
    let left = Math.abs(vat) - parts.reduce((a, p) => a + p.down, 0);
    for (const p of [...parts].sort((a, b) => b.rest - a.rest || a.i - b.i)) {
      if (left <= 0) break;
      p.down += 1;
      left -= 1;
    }
    for (const p of parts)
      out.set(`${entryId}\0${items[p.i]?.itemRef}`, vat < 0 && p.down !== 0 ? -p.down : p.down);
  }
  return out;
}
