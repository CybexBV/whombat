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
 *   paid for it; under the cash scheme the VAT of sales invoices not paid yet doesn't count, as it is owed only once
 *   the money is in;
 * - the balance from before the books: imported opening balances, the settlements counted for them and what was paid
 *   for a period before the books began.
 * A payment counts for a period when the *VAT* bank answer named it; one with an additional assessment's reference pays
 * what a filed return still lacks first and then its correction, and for a period not filed its own VAT. Whatever else
 * sits on `vat_settlement` (a payment or refund booked by hand, without a period) pays what is owed, or takes off what
 * is to get back, in total. Reads only.
 */
import type { FinanceDate, PeriodKey } from '@whombat/core';
import { periodRange } from '@whombat/core/finance';
import { and, eq, inArray, isNull, lte, notInArray, sql } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import {
  burrows,
  financeEntries,
  financeLines,
  financePostings,
  financeProposals,
} from '../../db/schema/index';
import { openItems } from '../booking/facts';
import { exactCents } from '../reports/balances';
import type { AdministrationRow } from '../views';
import { datingRules } from './arrival';
import { BEFORE_BOOKS, type SettlementEntry, standsOn, vatSettlements } from './attribution';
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

/** VAT owed and VAT to get back today, each part counted on its own (see the header). Credit positive amounts. */
export async function vatToKeepAside(
  db: Reader,
  admin: AdministrationRow,
  today: FinanceDate,
): Promise<{ owed: number; refund: number }> {
  const [chart, cadenceOn, filings] = await Promise.all([
    filingChart(db, admin.id),
    vatCadence(db, admin),
    liveFilings(db, admin.id),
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
    vatByPeriod(db, admin.id, vatIds, all, filed, today, periodOf, laterYear),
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

  // Under the cash scheme the VAT of a sales invoice is owed once it is paid.
  if (admin.vatCashScheme) {
    for (const [period, vat] of await unpaidSalesVat(db, admin.id, chart, today, periodOf))
      if (!filed.has(partOf(period))) add(parts, partOf(period), -vat);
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
 * `BEFORE_BOOKS`, leaving out the settlements (counted by `attribution.ts`) and their reversals; and per filed period
 * apart, what was booked in it after its cut-off, but the entries `laterYear` names for it.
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
): Promise<{ byPeriod: Map<string, number>; corrections: Map<PeriodKey, number> }> {
  const byPeriod = new Map<string, number>();
  const corrections = new Map<PeriodKey, number>();
  if (vatIds.length === 0) return { byPeriod, corrections };
  const ids = settlements.map((s) => s.entryId);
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
 * The VAT of sales invoices not paid yet today, in the share still open, by the period of the invoice. The share is of
 * what was billed less the credit notes on it, which took their VAT off already: a €1,210 invoice with a €605 credit note
 * and nothing paid still owes all of its €105 VAT.
 */
async function unpaidSalesVat(
  db: Reader,
  adminId: string,
  chart: readonly FilingAccount[],
  today: FinanceDate,
  periodOf: (day: FinanceDate) => PeriodKey,
): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const payable = chart.filter((a) => a.role === 'vat_payable').map((a) => a.id);
  if (payable.length === 0) return out;
  const open = (await openItems(db, [adminId], { at: today, side: 'receivable' })).filter(
    (i) => i.open > 0 && i.original > 0,
  );
  if (open.length === 0) return out;
  // What each entry on an open item moved on it, up to today.
  const items = await db
    .select({
      itemRef: financeLines.itemRef,
      entryId: financeLines.entryId,
      moved: sql<string>`coalesce(sum(${financeLines.debit} - ${financeLines.credit}), 0)::text`,
    })
    .from(financeLines)
    .innerJoin(financeEntries, eq(financeEntries.id, financeLines.entryId))
    .where(
      and(
        eq(financeLines.adminId, adminId),
        lte(financeEntries.entryDate, today),
        inArray(
          financeLines.itemRef,
          open.map((i) => i.itemRef),
        ),
      ),
    )
    .groupBy(financeLines.itemRef, financeLines.entryId);
  const entryIds = [...new Set(items.map((i) => i.entryId))];
  const perEntry =
    entryIds.length === 0
      ? []
      : await db
          .select({
            entryId: financeLines.entryId,
            vat: sql<string>`coalesce(sum(${financeLines.credit} - ${financeLines.debit}), 0)::text`,
          })
          .from(financeLines)
          .where(and(inArray(financeLines.entryId, entryIds), inArray(financeLines.accountId, payable)))
          .groupBy(financeLines.entryId);
  const vatOfEntry = new Map(perEntry.map((r) => [r.entryId, exactCents(r.vat)]));
  const vatOf = new Map<string, number>();
  // Billed less credited: what the entries carrying VAT (the invoice and its credit notes) moved on the item.
  const billed = new Map<string, number>();
  for (const i of items) {
    if (!i.itemRef || !vatOfEntry.has(i.entryId)) continue;
    add(vatOf, i.itemRef, vatOfEntry.get(i.entryId) ?? 0);
    add(billed, i.itemRef, exactCents(i.moved));
  }
  for (const item of open) {
    const vat = vatOf.get(item.itemRef) ?? 0;
    const net = billed.get(item.itemRef) ?? 0;
    if (vat <= 0 || net <= 0) continue;
    add(out, periodOf(item.entryDate), Math.round((vat * Math.min(item.open, net)) / net));
  }
  return out;
}
