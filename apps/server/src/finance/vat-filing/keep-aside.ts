/**
 * The VAT part of *Keep aside* (docs/architecture/finance.md, “Set aside”): each part counted on its own, and what is
 * to get back named apart, never taken off what is owed. The parts:
 * - each return marked filed: its filed 5g less what was paid on it;
 * - each period not filed yet (the open one among them): its own VAT on the VAT accounts, a settlement booked by hand
 *   counted for the period it settled; under the cash scheme the VAT of sales invoices not paid yet doesn't count, as
 *   it is owed only once the money is in;
 * - what `vat_settlement` holds beyond the filed returns (settlements and payments booked by hand for periods not
 *   marked filed);
 * - opening balances an import brought.
 * Reads only.
 */
import type { FinanceDate, PeriodKey } from '@whombat/core';
import { periodRange, vatDueDate } from '@whombat/core/finance';
import { and, eq, inArray, isNull, lte, sql } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import { financeEntries, financeLines, financeProposals } from '../../db/schema/index';
import { openItems } from '../booking/facts';
import { exactCents } from '../reports/balances';
import type { AdministrationRow } from '../views';
import {
  closedMonths,
  type FilingAccount,
  filingChart,
  liveFilings,
  OPENING_IMPORT_SQL,
  paidOnPeriod,
  REVERSED_SQL,
  settlementEntries,
  TOUCHES_BANK_SQL,
  VAT_ACCOUNT_ROLES,
} from './facts';
import { type CadenceOn, periodBefore, periodOn, settlesPeriod, vatCadence } from './movement';
import { filedSettlementPlan } from './view';

type Reader = Db | Tx;

const add = (map: Map<string, number>, key: string, value: number) =>
  map.set(key, (map.get(key) ?? 0) + value);

/** The map kept under `key`, made when there is none. */
const inner = (map: Map<string, Map<string, number>>, key: string): Map<string, number> => {
  let found = map.get(key);
  if (!found) {
    found = new Map();
    map.set(key, found);
  }
  return found;
};

/** VAT owed and VAT to get back today, each part counted on its own (see the header). Credit positive amounts. */
export async function vatToKeepAside(
  db: Reader,
  admin: AdministrationRow,
  today: FinanceDate,
): Promise<{ owed: number; refund: number }> {
  const [chart, cadenceOn, filings, ownSettlements] = await Promise.all([
    filingChart(db, admin.id),
    vatCadence(db, admin),
    liveFilings(db, admin.id),
    settlementEntries(db, admin.id),
  ]);
  const vatIds = chart.filter((a) => a.role !== null && VAT_ACCOUNT_ROLES.has(a.role)).map((a) => a.id);
  const settlementIds = chart.filter((a) => a.role === 'vat_settlement').map((a) => a.id);
  const parts: number[] = [];
  const buckets = await periodBuckets(db, admin.id, vatIds, today, cadenceOn, ownSettlements);

  // Returns marked filed with a 5g: what the filed 5g leaves to pay or to get back, and what their settlements moved.
  const filed = [...filings.values()].filter((f) => f.fiveG !== null && periodRange(f.periodKey).to <= today);
  let onSettlement = 0;
  if (filed.length > 0) {
    const [paid, states, closed] = await Promise.all([
      paidOnPeriod(
        db,
        admin.id,
        chart,
        filed.map((f) => f.periodKey),
      ),
      settlementStates(
        db,
        filed.flatMap((f) => (f.settlementProposalId ? [f.settlementProposalId] : [])),
      ),
      closedMonths(db, admin.id),
    ]);
    for (const f of filed) {
      const due = f.fiveG as number;
      const paidOn = paid.get(f.periodKey) ?? 0;
      parts.push(due - paidOn);
      const inForce =
        f.settlementProposalId === null || states.get(f.settlementProposalId) === 'in_force';
      if (inForce) {
        onSettlement += due - paidOn;
        continue;
      }
      // Not settled yet (a draft waiting, or one rejected or reversed): its VAT still sits on the VAT accounts, and
      // the filed 5g counted above stands for it.
      const { plan } = await filedSettlementPlan(db, admin.id, f, chart, cadenceOn, closed);
      if (plan.kind !== 'lines') {
        onSettlement += due - paidOn;
        continue;
      }
      const onVat = plan.lines.filter((l) => l.part === 'vat').reduce((s, l) => s + l.debit - l.credit, 0);
      const toSettle = plan.lines
        .filter((l) => l.part === 'settlement')
        .reduce((s, l) => s + l.credit - l.debit, 0);
      add(buckets, f.periodKey, -onVat);
      onSettlement += due - toSettle - paidOn;
    }
  }

  // What `vat_settlement` holds beyond the filed returns: settlements and payments booked by hand.
  if (settlementIds.length > 0) {
    const [row] = await db
      .select({ sum: sql<string>`coalesce(sum(${financeLines.credit} - ${financeLines.debit}), 0)::text` })
      .from(financeLines)
      .innerJoin(financeEntries, eq(financeEntries.id, financeLines.entryId))
      .where(
        and(
          eq(financeLines.adminId, admin.id),
          inArray(financeLines.accountId, settlementIds),
          lte(financeEntries.entryDate, today),
        ),
      );
    parts.push(exactCents(row?.sum ?? '0') - onSettlement);
  }

  // Under the cash scheme the VAT of a sales invoice is owed once it is paid.
  if (admin.vatCashScheme) {
    for (const [period, vat] of await unpaidSalesVat(db, admin.id, chart, today, cadenceOn))
      add(buckets, period, -vat);
  }
  parts.push(...buckets.values());
  return {
    owed: parts.reduce((s, p) => s + Math.max(0, p), 0),
    refund: parts.reduce((s, p) => s + Math.max(0, -p), 0),
  };
}

/** Whether each settlement draft is in the books and still in force, by proposal id. */
async function settlementStates(
  db: Reader,
  proposalIds: readonly string[],
): Promise<Map<string, 'in_force' | 'not'>> {
  if (proposalIds.length === 0) return new Map();
  const rows = await db
    .select({
      id: financeProposals.id,
      status: financeProposals.status,
      reversed: sql<boolean>`exists (select 1 from finance_entries rev where rev.reverses_entry_id = ${financeProposals.entryId})`,
    })
    .from(financeProposals)
    .where(inArray(financeProposals.id, [...proposalIds]));
  return new Map(rows.map((r) => [r.id, r.status === 'posted' && !r.reversed ? 'in_force' : 'not']));
}

/**
 * The VAT accounts' balance today by the period each line belongs to, credit positive: lines by the period they are
 * dated in, a filing's settlement by its filing's period, a settlement booked by hand by the period it settled, and
 * imported opening balances apart.
 */
async function periodBuckets(
  db: Reader,
  adminId: string,
  vatIds: readonly string[],
  today: FinanceDate,
  cadenceOn: CadenceOn,
  ownSettlements: ReadonlyMap<string, PeriodKey>,
): Promise<Map<string, number>> {
  const buckets = new Map<string, number>();
  if (vatIds.length === 0) return buckets;
  const signed = sql`${financeLines.debit} - ${financeLines.credit}`;
  const settling = sql<boolean>`${financeLines.vatCode} = 'none' and not ${TOUCHES_BANK_SQL} and not ${REVERSED_SQL}
    and ${financeEntries.reversesEntryId} is null and not ${OPENING_IMPORT_SQL}`;
  const [months, settlements] = await Promise.all([
    db
      .select({
        accountId: financeLines.accountId,
        month: sql<string>`to_char(${financeEntries.entryDate}, 'YYYY-MM')`,
        opening: OPENING_IMPORT_SQL,
        counted: sql<boolean>`(${financeLines.vatCode} is distinct from 'none' and not ${OPENING_IMPORT_SQL})`,
        sum: sql<string>`coalesce(sum(${signed}) filter (where not (${settling})), 0)::text`,
      })
      .from(financeLines)
      .innerJoin(financeEntries, eq(financeEntries.id, financeLines.entryId))
      .where(
        and(
          eq(financeLines.adminId, adminId),
          inArray(financeLines.accountId, [...vatIds]),
          lte(financeEntries.entryDate, today),
        ),
      )
      .groupBy(
        financeLines.accountId,
        sql`2`,
        sql`3`,
        sql`4`,
      ),
    db
      .select({
        entryId: financeEntries.id,
        entryDate: financeEntries.entryDate,
        accountId: financeLines.accountId,
        signed: sql<number>`(${signed})::bigint`.mapWith(Number),
      })
      .from(financeLines)
      .innerJoin(financeEntries, eq(financeEntries.id, financeLines.entryId))
      .where(
        and(
          eq(financeLines.adminId, adminId),
          inArray(financeLines.accountId, [...vatIds]),
          lte(financeEntries.entryDate, today),
          isNull(financeEntries.reversesEntryId),
          settling,
        ),
      ),
  ]);
  // Per period: the movement the return counts and every line, per account (debit positive), and the months it holds.
  const movement = new Map<string, Map<string, number>>();
  const perMonth = new Map<string, Map<string, number>>();
  for (const r of months) {
    const value = exactCents(r.sum);
    if (r.opening) {
      add(buckets, 'opening', -value);
      continue;
    }
    const period = periodOn(`${r.month}-01`, cadenceOn);
    add(buckets, period, -value);
    if (r.counted) add(inner(movement, period), r.accountId, value);
    add(inner(perMonth, r.month), r.accountId, value);
  }
  const balanceAt = (day: FinanceDate) => {
    const out = new Map<string, number>();
    for (const [month, byAccount] of perMonth) {
      if (`${month}-01` > day) continue;
      for (const [id, v] of byAccount) add(out, id, v);
    }
    return out;
  };
  const byEntry = new Map<string, { entryDate: string; vat: Map<string, number> }>();
  for (const r of settlements) {
    const entry = byEntry.get(r.entryId) ?? { entryDate: r.entryDate, vat: new Map<string, number>() };
    add(entry.vat, r.accountId, r.signed);
    byEntry.set(r.entryId, entry);
  }
  for (const [entryId, entry] of byEntry) {
    let period = ownSettlements.get(entryId) ?? periodOn(entry.entryDate, cadenceOn);
    if (!ownSettlements.has(entryId)) {
      const before = periodBefore(period, cadenceOn);
      if (
        entry.entryDate <= vatDueDate(before) &&
        settlesPeriod(entry.vat, movement.get(before) ?? new Map(), balanceAt(periodRange(before).to))
      )
        period = before;
    }
    for (const v of entry.vat.values()) add(buckets, period, -v);
  }
  return buckets;
}

/** The VAT of sales invoices not paid yet today, in the share still open, by the period of the invoice. */
async function unpaidSalesVat(
  db: Reader,
  adminId: string,
  chart: readonly FilingAccount[],
  today: FinanceDate,
  cadenceOn: CadenceOn,
): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const payable = chart.filter((a) => a.role === 'vat_payable').map((a) => a.id);
  if (payable.length === 0) return out;
  const open = (await openItems(db, [adminId], { at: today, side: 'receivable' })).filter(
    (i) => i.open > 0 && i.original > 0,
  );
  if (open.length === 0) return out;
  const items = await db
    .selectDistinct({ itemRef: financeLines.itemRef, entryId: financeLines.entryId })
    .from(financeLines)
    .where(
      and(
        eq(financeLines.adminId, adminId),
        inArray(
          financeLines.itemRef,
          open.map((i) => i.itemRef),
        ),
      ),
    );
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
  for (const i of items) if (i.itemRef) add(vatOf, i.itemRef, vatOfEntry.get(i.entryId) ?? 0);
  for (const item of open) {
    const vat = vatOf.get(item.itemRef) ?? 0;
    if (vat <= 0) continue;
    add(out, periodOn(item.entryDate, cadenceOn), Math.round((vat * item.open) / item.original));
  }
  return out;
}
