/**
 * A period's VAT as the books hold it (docs/architecture/finance.md, “VAT return: filed, settled, paid”): the movement
 * the return counts on the VAT accounts, the settlements in the books that count for it (`attribution.ts` says which
 * period each one counts for), and the balance from before the first period filed. Reads only.
 */
import type { PeriodKey } from '@whombat/core';
import { periodRange } from '@whombat/core/finance';
import { and, eq, gte, inArray, lte, notInArray, or, sql } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import { financeEntries, financeLines } from '../../db/schema/index';
import { exactCents } from '../reports/balances';
import { BEFORE_BOOKS, inForce, type SettlementEntry, vatSettlements } from './attribution';
import type { CadenceOn } from './cadence';
import { type FilingAccount, OPENING_IMPORT_SQL, VAT_ACCOUNT_ROLES } from './facts';

export {
  type CadenceOn,
  isOwnPeriod,
  periodBefore,
  periodOn,
  vatCadence,
  vatPeriodsBack,
} from './cadence';

type Reader = Db | Tx;

export interface HandSettlement {
  entryId: string;
  entryNumber: number;
  entryDate: string;
}

export interface PeriodVatMovement {
  /** Per VAT account id: the movement the return counts (debit positive) and what settlements moved. */
  vat: Map<string, { movement: number; settled: number }>;
  settlementSettled: number;
  roundingSettled: number;
  /** Settlements in force that count for the period: booked by hand, or by a filing of the period. */
  hand: HandSettlement[];
  /** Every settlement in the books, with the period it counts for. */
  settlements: SettlementEntry[];
}

export interface MovementOptions {
  cadenceOn: CadenceOn;
  /**
   * Counts the movement of entries numbered up to this one only (a filing's cut-off): what was booked later is a
   * correction, not part of what the filing settles. Settlements in force count whenever they were booked.
   */
  upToEntry?: number | null;
  /** The settlements as read already (`vatSettlements`), so a caller weighing several periods reads them once. */
  settlements?: SettlementEntry[];
}

/**
 * The period's movement on the VAT accounts, read with the return's own filters (no imported opening balance, no line
 * coded `none`), and what the settlements in force that count for it moved.
 */
export async function periodVatMovement(
  db: Reader,
  adminId: string,
  period: PeriodKey,
  chart: readonly FilingAccount[],
  options: MovementOptions,
): Promise<PeriodVatMovement> {
  const { from, to } = periodRange(period);
  const upTo = options.upToEntry ?? null;
  const vatIds = chart.filter((a) => a.role !== null && VAT_ACCOUNT_ROLES.has(a.role)).map((a) => a.id);
  const out: PeriodVatMovement = {
    vat: new Map(),
    settlementSettled: 0,
    roundingSettled: 0,
    hand: [],
    settlements: [],
  };
  for (const id of vatIds) out.vat.set(id, { movement: 0, settled: 0 });
  if (vatIds.length === 0) return out;
  const [rows, settlements] = await Promise.all([
    db
      .select({
        accountId: financeLines.accountId,
        sum: sql<string>`coalesce(sum(${financeLines.debit} - ${financeLines.credit}), 0)::text`,
      })
      .from(financeLines)
      .innerJoin(financeEntries, eq(financeEntries.id, financeLines.entryId))
      .where(
        and(
          eq(financeLines.adminId, adminId),
          inArray(financeLines.accountId, vatIds),
          gte(financeEntries.entryDate, from),
          lte(financeEntries.entryDate, to),
          sql`${financeLines.vatCode} is distinct from 'none'`,
          sql`not ${OPENING_IMPORT_SQL}`,
          ...(upTo === null ? [] : [lte(financeEntries.number, upTo)]),
        ),
      )
      .groupBy(financeLines.accountId),
    options.settlements ?? vatSettlements(db, adminId, chart, options.cadenceOn),
  ]);
  out.settlements = settlements;
  for (const r of rows) {
    const acc = out.vat.get(r.accountId);
    if (acc) acc.movement += exactCents(r.sum);
  }
  for (const s of settlements) {
    if (s.bucket !== period || !inForce(s)) continue;
    for (const [id, v] of s.vat) {
      const acc = out.vat.get(id);
      if (acc) acc.settled += v;
    }
    out.settlementSettled += s.settlement;
    out.roundingSettled += s.rounding;
    out.hand.push({ entryId: s.entryId, entryNumber: s.entryNumber, entryDate: s.entryDate });
  }
  return out;
}

export interface VatOpeningBalance {
  balance: number;
  accounts: { accountCode: string; balance: number }[];
}

/** Whether a settlement's bucket is before `from`: the balance from before the books, or a period ending before it. */
const countsBefore = (bucket: string, from: string): boolean =>
  bucket === BEFORE_BOOKS || periodRange(bucket).to < from;

/**
 * What the VAT accounts held from before the first period filed: every line dated before it begins and imported
 * opening balances dated up to its end, the settlements counted for a period before it (or for the balance from before the books) wherever
 * they are dated, and none counted for it or a later one. Debit positive, each account apart: they can cancel out in
 * the total.
 */
export async function vatOpeningBalance(
  db: Reader,
  adminId: string,
  chart: readonly FilingAccount[],
  firstPeriod: PeriodKey,
  settlements: readonly SettlementEntry[],
): Promise<VatOpeningBalance> {
  const vat = chart.filter((a) => a.role !== null && VAT_ACCOUNT_ROLES.has(a.role));
  if (vat.length === 0) return { balance: 0, accounts: [] };
  const { from, to } = periodRange(firstPeriod);
  // The settlements and what reversed them are counted below by the period they count for, not by their dates.
  const settlementIds = settlements.map((s) => s.entryId);
  const rows = await db
    .select({
      accountId: financeLines.accountId,
      sum: sql<string>`coalesce(sum(${financeLines.debit} - ${financeLines.credit}), 0)::text`,
    })
    .from(financeLines)
    .innerJoin(financeEntries, eq(financeEntries.id, financeLines.entryId))
    .where(
      and(
        eq(financeLines.adminId, adminId),
        inArray(
          financeLines.accountId,
          vat.map((a) => a.id),
        ),
        or(
          sql`${financeEntries.entryDate} < ${from}`,
          and(lte(financeEntries.entryDate, to), OPENING_IMPORT_SQL),
        ),
        ...(settlementIds.length > 0
          ? [
              notInArray(financeEntries.id, settlementIds),
              notInArray(sql`coalesce(${financeEntries.reversesEntryId}, '')`, settlementIds),
            ]
          : []),
      ),
    )
    .groupBy(financeLines.accountId);
  const byAccount = new Map(rows.map((r) => [r.accountId, exactCents(r.sum)]));
  for (const s of settlements) {
    if (!inForce(s) || !countsBefore(s.bucket, from)) continue;
    for (const [id, v] of s.vat) byAccount.set(id, (byAccount.get(id) ?? 0) + v);
  }
  const accounts = vat
    .map((a) => ({ accountCode: a.code, balance: byAccount.get(a.id) ?? 0 }))
    .filter((a) => a.balance !== 0);
  return { balance: accounts.reduce((s, a) => s + a.balance, 0), accounts };
}
