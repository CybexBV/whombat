/**
 * A period's VAT as the books hold it (docs/architecture/finance.md, “VAT return: filed, settled, paid”): the movement
 * the return counts on the VAT accounts, the settlements already in the books for it, the balance from before the first
 * period filed, and the VAT cadence each day had. Reads only.
 *
 * A settlement booked by hand counts for the period whose VAT it moved, not for the day it is dated: owners and
 * accountants often book a quarter's settlement on the day they file or pay, in the next quarter. One dated after a
 * period ended, up to that period's due date, that takes exactly that period's movement off each VAT account it
 * touches, or brings each of them to zero as of that period's end, belongs to that period; any other belongs to the
 * period it is dated in.
 */
import type { FinanceDate, PeriodKey, VatPeriod } from '@whombat/core';
import {
  addDays,
  periodRange,
  type VatCadenceChange,
  vatCadenceOn,
  vatDueDate,
  vatPeriodOf,
} from '@whombat/core/finance';
import { and, eq, gte, inArray, lte, or, sql } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import { financeAdminChanges, financeEntries, financeLines } from '../../db/schema/index';
import { exactCents } from '../reports/balances';
import {
  type FilingAccount,
  OPENING_IMPORT_SQL,
  REVERSED_SQL,
  settlementEntries,
  TOUCHES_BANK_SQL,
  VAT_ACCOUNT_ROLES,
} from './facts';

type Reader = Db | Tx;

const VAT_PERIODS: ReadonlySet<string> = new Set(['month', 'quarter', 'year']);

/** The VAT cadence a business had on each day, from its settings' recorded changes. */
export type CadenceOn = (day: FinanceDate) => VatPeriod;

export async function vatCadence(
  db: Reader,
  admin: { id: string; vatPeriod: string },
): Promise<CadenceOn> {
  const rows = await db
    .select({
      effectiveFrom: financeAdminChanges.effectiveFrom,
      at: financeAdminChanges.at,
      change: sql<{ from?: unknown; to?: unknown } | null>`${financeAdminChanges.changed} -> 'vatPeriod'`,
    })
    .from(financeAdminChanges)
    .where(
      and(
        eq(financeAdminChanges.adminId, admin.id),
        sql`${financeAdminChanges.changed} -> 'vatPeriod' is not null`,
      ),
    );
  const changes: VatCadenceChange[] = rows.flatMap((r) => {
    const from = r.change?.from;
    const to = r.change?.to;
    if (typeof from !== 'string' || typeof to !== 'string' || !VAT_PERIODS.has(from) || !VAT_PERIODS.has(to))
      return [];
    return [
      {
        effectiveFrom: r.effectiveFrom ?? r.at.toISOString().slice(0, 10),
        from: from as VatPeriod,
        to: to as VatPeriod,
      },
    ];
  });
  const current = admin.vatPeriod as VatPeriod;
  return (day) => vatCadenceOn(day, current, changes);
}

/** The VAT period a day fell in, under the cadence of that day. */
export const periodOn = (day: FinanceDate, cadenceOn: CadenceOn): PeriodKey =>
  vatPeriodOf(day, cadenceOn(day));

/** The period before `period`, under the cadence of its last day. */
export const periodBefore = (period: PeriodKey, cadenceOn: CadenceOn): PeriodKey =>
  periodOn(addDays(periodRange(period).from, -1), cadenceOn);

/**
 * Whether a settlement's lines on the VAT accounts (`vat`, debit positive, by account id) settle a period whose
 * movement and balance at its end are `movement` and `balance`: each account it touches is taken back by exactly that
 * period's movement, or by exactly its balance.
 */
export function settlesPeriod(
  vat: ReadonlyMap<string, number>,
  movement: ReadonlyMap<string, number>,
  balance: ReadonlyMap<string, number>,
): boolean {
  const touched = [...vat].filter(([, signed]) => signed !== 0);
  if (touched.length === 0) return false;
  return (
    touched.every(([id, signed]) => signed === -(movement.get(id) ?? 0)) ||
    touched.every(([id, signed]) => signed === -(balance.get(id) ?? 0))
  );
}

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
  /** Settlements booked by hand (or by an earlier filing of the period) read as already moved. */
  hand: HandSettlement[];
  /** Settlements dated in this period that settled the period before it: per VAT account id, debit positive. */
  settledBefore: Map<string, number>;
}

export interface MovementOptions {
  cadenceOn: CadenceOn;
  /** Entries that don't count (none by default). */
  excludeEntryIds?: ReadonlySet<string>;
  /**
   * Counts the movement of entries numbered up to this one only (a filing's cut-off): what was booked later is a
   * correction, not part of what the filing settles. Settlements in force count whenever they were booked.
   */
  upToEntry?: number | null;
}

interface SettlingEntry {
  entryId: string;
  entryNumber: number;
  entryDate: string;
  /** Its lines coded `none` on the VAT accounts, debit positive, by account id. */
  vat: Map<string, number>;
}

/**
 * The period's movement on the VAT accounts, read with the return's own filters (no imported opening balance, no line
 * coded `none`), and the settlements in the books for it: entries that don't touch the bank, aren't reversed and
 * aren't reversals, with a line coded `none` on a VAT account, counted for the period they settled (see the header),
 * plus the entries an earlier filing of this period drafted wherever they are dated. A filing's settlement for another
 * period is never one.
 */
export async function periodVatMovement(
  db: Reader,
  adminId: string,
  period: PeriodKey,
  chart: readonly FilingAccount[],
  options: MovementOptions,
): Promise<PeriodVatMovement> {
  const { from, to } = periodRange(period);
  const exclude = options.excludeEntryIds ?? new Set<string>();
  const upTo = options.upToEntry ?? null;
  const vatIds = new Set(
    chart.filter((a) => a.role !== null && VAT_ACCOUNT_ROLES.has(a.role)).map((a) => a.id),
  );
  const settlementIds = new Set(chart.filter((a) => a.role === 'vat_settlement').map((a) => a.id));
  const roundingIds = new Set(chart.filter((a) => a.role === 'rounding').map((a) => a.id));
  const out: PeriodVatMovement = {
    vat: new Map(),
    settlementSettled: 0,
    roundingSettled: 0,
    hand: [],
    settledBefore: new Map(),
  };
  for (const id of vatIds) out.vat.set(id, { movement: 0, settled: 0 });
  const accountIds = [...vatIds, ...settlementIds, ...roundingIds];
  if (accountIds.length === 0) return out;
  const due = vatDueDate(period);
  const before = periodBefore(period, options.cadenceOn);
  const beforeSpan = periodRange(before);
  const beforeDue = vatDueDate(before);
  const settlements = await settlementEntries(db, adminId);
  const ownSettlements = [...settlements].filter(([, p]) => p === period).map(([id]) => id);
  const [rows, balances] = await Promise.all([
    db
      .select({
        accountId: financeLines.accountId,
        vatCode: financeLines.vatCode,
        debit: financeLines.debit,
        credit: financeLines.credit,
        entryId: financeEntries.id,
        entryNumber: financeEntries.number,
        entryDate: financeEntries.entryDate,
        reverses: financeEntries.reversesEntryId,
        opening: OPENING_IMPORT_SQL,
        reversed: REVERSED_SQL,
        bank: TOUCHES_BANK_SQL,
      })
      .from(financeLines)
      .innerJoin(financeEntries, eq(financeEntries.id, financeLines.entryId))
      .where(
        and(
          eq(financeLines.adminId, adminId),
          inArray(financeLines.accountId, accountIds),
          or(
            and(gte(financeEntries.entryDate, from), lte(financeEntries.entryDate, due > to ? due : to)),
            ownSettlements.length > 0 ? inArray(financeEntries.id, ownSettlements) : sql`false`,
          ),
        ),
      ),
    vatBalances(db, adminId, [...vatIds], { before: beforeSpan, to }),
  ]);
  // The period's own movement, whoever booked it and when: what a settlement after it is weighed against.
  const fullMovement = new Map<string, number>();
  const settling = new Map<string, SettlingEntry>();
  for (const r of rows) {
    const inPeriod = r.entryDate >= from && r.entryDate <= to;
    if (vatIds.has(r.accountId) && inPeriod && !r.opening && r.vatCode !== 'none') {
      const signed = r.debit - r.credit;
      fullMovement.set(r.accountId, (fullMovement.get(r.accountId) ?? 0) + signed);
      const acc = out.vat.get(r.accountId);
      if (acc && (upTo === null || r.entryNumber <= upTo)) acc.movement += signed;
    }
    if (exclude.has(r.entryId)) continue;
    if (r.opening || r.reversed || r.reverses !== null || r.bank) continue;
    const other = settlements.get(r.entryId);
    if (other !== undefined && other !== period) continue;
    if (vatIds.has(r.accountId) && r.vatCode === 'none') {
      const entry = settling.get(r.entryId) ?? {
        entryId: r.entryId,
        entryNumber: r.entryNumber,
        entryDate: r.entryDate,
        vat: new Map<string, number>(),
      };
      entry.vat.set(r.accountId, (entry.vat.get(r.accountId) ?? 0) + r.debit - r.credit);
      settling.set(r.entryId, entry);
    }
  }
  const own = new Set(ownSettlements);
  const counted = new Set<string>();
  for (const entry of settling.values()) {
    if (own.has(entry.entryId)) {
      counted.add(entry.entryId);
      continue;
    }
    const inPeriod = entry.entryDate >= from && entry.entryDate <= to;
    if (inPeriod) {
      // Dated early in this period, it may have settled the one before.
      if (
        entry.entryDate <= beforeDue &&
        settlesPeriod(entry.vat, balances.beforeMovement, balances.beforeBalance)
      ) {
        for (const [id, signed] of entry.vat)
          out.settledBefore.set(id, (out.settledBefore.get(id) ?? 0) + signed);
        continue;
      }
      counted.add(entry.entryId);
    } else if (entry.entryDate > to && settlesPeriod(entry.vat, fullMovement, balances.balance)) {
      counted.add(entry.entryId);
    }
  }
  const hand = new Map<string, HandSettlement>();
  for (const r of rows) {
    if (!counted.has(r.entryId)) continue;
    const signed = r.debit - r.credit;
    hand.set(r.entryId, { entryId: r.entryId, entryNumber: r.entryNumber, entryDate: r.entryDate });
    if (vatIds.has(r.accountId) && r.vatCode === 'none') {
      const acc = out.vat.get(r.accountId);
      if (acc) acc.settled += signed;
    } else if (settlementIds.has(r.accountId)) out.settlementSettled += signed;
    else if (roundingIds.has(r.accountId)) out.roundingSettled += signed;
  }
  out.hand = [...hand.values()].sort((a, b) => a.entryNumber - b.entryNumber);
  return out;
}

/**
 * Per VAT account: the movement of the period before (lines the return counts) and its balance at that period's end,
 * and the balance at `to`. Debit positive.
 */
async function vatBalances(
  db: Reader,
  adminId: string,
  vatIds: readonly string[],
  span: { before: { from: FinanceDate; to: FinanceDate }; to: FinanceDate },
): Promise<{
  beforeMovement: Map<string, number>;
  beforeBalance: Map<string, number>;
  balance: Map<string, number>;
}> {
  const out = { beforeMovement: new Map(), beforeBalance: new Map(), balance: new Map() };
  if (vatIds.length === 0) return out;
  const signed = sql`${financeLines.debit} - ${financeLines.credit}`;
  const rows = await db
    .select({
      accountId: financeLines.accountId,
      beforeBalance: sql<string>`coalesce(sum(${signed}) filter (where ${financeEntries.entryDate} <= ${span.before.to}), 0)::text`,
      beforeMovement: sql<string>`coalesce(sum(${signed}) filter (where ${financeEntries.entryDate} >= ${span.before.from}
        and ${financeEntries.entryDate} <= ${span.before.to} and ${financeLines.vatCode} is distinct from 'none'
        and not ${OPENING_IMPORT_SQL}), 0)::text`,
      balance: sql<string>`coalesce(sum(${signed}), 0)::text`,
    })
    .from(financeLines)
    .innerJoin(financeEntries, eq(financeEntries.id, financeLines.entryId))
    .where(
      and(
        eq(financeLines.adminId, adminId),
        inArray(financeLines.accountId, [...vatIds]),
        lte(financeEntries.entryDate, span.to),
      ),
    )
    .groupBy(financeLines.accountId);
  for (const r of rows) {
    out.beforeBalance.set(r.accountId, exactCents(r.beforeBalance));
    out.beforeMovement.set(r.accountId, exactCents(r.beforeMovement));
    out.balance.set(r.accountId, exactCents(r.balance));
  }
  return out;
}

export interface VatOpeningBalance {
  balance: number;
  accounts: { accountCode: string; balance: number }[];
}

/**
 * What the VAT accounts held from before the first period filed: imported opening balances dated up to its end, every
 * line dated before it begins, and the settlements dated in it that settled the period before (`movement`'s). Debit
 * positive, each account apart: they can cancel out in the total.
 */
export async function vatOpeningBalance(
  db: Reader,
  adminId: string,
  chart: readonly FilingAccount[],
  firstPeriod: PeriodKey,
  movement: Pick<PeriodVatMovement, 'settledBefore'>,
): Promise<VatOpeningBalance> {
  const vat = chart.filter((a) => a.role !== null && VAT_ACCOUNT_ROLES.has(a.role));
  if (vat.length === 0) return { balance: 0, accounts: [] };
  const { from, to } = periodRange(firstPeriod);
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
      ),
    )
    .groupBy(financeLines.accountId);
  const byAccount = new Map(rows.map((r) => [r.accountId, exactCents(r.sum)]));
  for (const [id, signed] of movement.settledBefore) byAccount.set(id, (byAccount.get(id) ?? 0) + signed);
  const accounts = vat
    .map((a) => ({ accountCode: a.code, balance: byAccount.get(a.id) ?? 0 }))
    .filter((a) => a.balance !== 0);
  return { balance: accounts.reduce((s, a) => s + a.balance, 0), accounts };
}
