/**
 * Balance, transfer, look-alike, anomaly, gap and stuck-line checks for the "For your accountant" report
 * (`reports/accountant.ts`, docs/architecture/finance.md, release C1).
 */
import type { AccountantReportItem, AccountRole, FinanceDate, PayrollPart } from '@whombat/core';
import { addDays, addMonths, monthOf, normalizeIban, periodRange } from '@whombat/core/finance';
import { and, asc, eq, gte, inArray, isNull, lte, sql } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import {
  financeAccounts,
  financeAdminChanges,
  financeBankAccounts,
  financeBankLines,
  financeBankStatements,
  financeCounterparties,
  financeDossiers,
  financeEntries,
  financeLines,
  financeMilestones,
  financePeriods,
} from '../../db/schema/index';
import { ownBankAccounts } from '../bank/own-accounts';
import { calendarDaysApart, matchAlreadyBookedLegs, OWN_TRANSFER_WINDOW_DAYS } from '../bank/own-transfers';
import {
  ALL_PAYROLL_PARTS,
  NOT_IMPORTED_OPENING_SQL,
  NOT_REVERSED_ENTRY_SQL,
  type PayrollChartAccount,
  resolvePayrollLiabilityAccount,
} from '../booking/answers-payroll';
import { openItems } from '../booking/facts';
import { currencyOfFields, grossOfFields, twinKindGroup } from '../documents/twins';
import { maskAccountRole } from '../roles';
import { statementViews } from '../routes/bank';
import type { AdministrationRow } from '../views';
import { exactCents } from './balances';

type Reader = Db | Tx;

const VAT_NET_ROLES: ReadonlySet<string> = new Set([
  'vat_payable',
  'vat_receivable',
  'vat_reverse_charge',
  'vat_settlement',
]);

const LEFT_BEHIND_ROLES: ReadonlySet<string> = new Set(['current_account', 'vat_settlement', 'transit']);
const BV_CODES_ON_EENMANSZAAK = ['0500', '0700', '1800'] as const;

/** All month-end dates (`YYYY-MM-DD`) whose month overlaps `[from, to]`. */
export function monthEndsInSpan(from: FinanceDate, to: FinanceDate): FinanceDate[] {
  const out: FinanceDate[] = [];
  let cursor = monthOf(from);
  const last = monthOf(to);
  while (cursor <= last) {
    const end = periodRange(cursor).to;
    out.push(end <= to ? end : to);
    cursor = addMonths(cursor, 1);
  }
  return [...new Set(out)];
}

/**
 * Checks payroll payable debit balances at each month end in `[from, to]`, debit balances on `vpb_payable` and
 * netted VAT accounts at `to`, left-behind balances from moved roles, and BV accounts on an eenmanszaak.
 */
export async function checkAccountantBalances(
  db: Reader,
  admin: AdministrationRow,
  chart: readonly PayrollChartAccount[],
  from: FinanceDate,
  to: FinanceDate,
  protocolMinor?: number,
): Promise<AccountantReportItem[]> {
  const items: AccountantReportItem[] = [];
  const monthEnds = monthEndsInSpan(from, to);

  // Load cumulative balances through `to` (and per month end for payroll payables).
  const payrollByPart = new Map<PayrollPart, PayrollChartAccount>();
  const payrollIds = new Set<string>();
  for (const part of ALL_PAYROLL_PARTS) {
    const acc = resolvePayrollLiabilityAccount(part, chart, to);
    if (acc) {
      payrollByPart.set(part, acc);
      payrollIds.add(acc.id);
    }
  }

  const [closingRows, payrollLines, roleChangeRows, vpb9000Rows] = await Promise.all([
    db
      .select({
        accountId: financeLines.accountId,
        balance: sql<string>`coalesce(sum(${financeLines.debit} - ${financeLines.credit}), 0)::text`,
      })
      .from(financeLines)
      .innerJoin(financeEntries, eq(financeEntries.id, financeLines.entryId))
      .where(and(eq(financeLines.adminId, admin.id), lte(financeEntries.entryDate, to)))
      .groupBy(financeLines.accountId),
    payrollIds.size === 0
      ? []
      : db
          .select({
            accountId: financeLines.accountId,
            entryDate: financeEntries.entryDate,
            delta: sql<string>`(${financeLines.debit} - ${financeLines.credit})::text`,
          })
          .from(financeLines)
          .innerJoin(financeEntries, eq(financeEntries.id, financeLines.entryId))
          .where(
            and(
              eq(financeLines.adminId, admin.id),
              inArray(financeLines.accountId, [...payrollIds]),
              lte(financeEntries.entryDate, to),
            ),
          )
          .orderBy(asc(financeEntries.entryDate)),
    db
      .select({ changed: financeAdminChanges.changed })
      .from(financeAdminChanges)
      .where(eq(financeAdminChanges.adminId, admin.id)),
    admin.formKind === 'eenmanszaak' && admin.chartTemplate === 'nl_small_business'
      ? db
          .select({
            accountId: financeLines.accountId,
            balance: sql<string>`coalesce(sum(${financeLines.debit} - ${financeLines.credit}), 0)::text`,
            lineCount: sql<number>`count(*)::int`,
          })
          .from(financeLines)
          .innerJoin(financeEntries, eq(financeEntries.id, financeLines.entryId))
          .innerJoin(financeAccounts, eq(financeAccounts.id, financeLines.accountId))
          .where(
            and(
              eq(financeLines.adminId, admin.id),
              eq(financeAccounts.code, '9000'),
              gte(financeEntries.entryDate, from),
              lte(financeEntries.entryDate, to),
              isNull(financeEntries.reversesEntryId),
              NOT_REVERSED_ENTRY_SQL,
              NOT_IMPORTED_OPENING_SQL,
            ),
          )
          .groupBy(financeLines.accountId)
      : [],
  ]);

  const closingById = new Map(closingRows.map((r) => [r.accountId, exactCents(r.balance)]));
  const chartByCode = new Map(chart.map((a) => [a.code, a]));

  // 1. Payroll payables with a debit (>0) balance at a month's end in `[from, to]`.
  for (const [part, acc] of payrollByPart) {
    const accLines = payrollLines.filter((l) => l.accountId === acc.id);
    if (accLines.length === 0) continue;
    for (const end of monthEnds) {
      let bal = 0;
      for (const l of accLines) {
        if (l.entryDate <= end) bal += exactCents(l.delta);
      }
      if (bal > 0) {
        items.push({
          kind: 'payroll_debit_balance',
          accountCode: acc.code,
          accountName: acc.name,
          part,
          monthEnd: end,
          balance: bal,
        });
      }
    }
  }

  // 2. Debit (>0) balance on `vpb_payable` at `to`.
  const vpbAccounts = chart.filter((a) => a.role === 'vpb_payable');
  if (vpbAccounts.length > 0) {
    let vpbBal = 0;
    for (const a of vpbAccounts) vpbBal += closingById.get(a.id) ?? 0;
    if (vpbBal > 0) {
      items.push({
        kind: 'tax_debit_balance',
        tax: 'vpb',
        accountCodes: vpbAccounts.map((a) => a.code),
        asOf: to,
        balance: vpbBal,
      });
    }
  }

  // 3. Debit (>0) balance on the VAT accounts netted together at `to`.
  const vatAccounts = chart.filter((a) => a.role !== null && VAT_NET_ROLES.has(a.role));
  if (vatAccounts.length > 0) {
    let vatBal = 0;
    for (const a of vatAccounts) vatBal += closingById.get(a.id) ?? 0;
    if (vatBal > 0) {
      items.push({
        kind: 'tax_debit_balance',
        tax: 'vat',
        accountCodes: vatAccounts.map((a) => a.code),
        asOf: to,
        balance: vatBal,
      });
    }
  }

  // 4. Left-behind non-zero balances on accounts that lost `current_account`, `vat_settlement` or `transit`.
  const lostRoleByCode = new Map<string, AccountRole>();
  for (const row of roleChangeRows) {
    const changed = row.changed as Record<string, { from?: unknown; to?: unknown }>;
    for (const [k, delta] of Object.entries(changed)) {
      if (!k.startsWith('accounts.')) continue;
      const code = k.slice('accounts.'.length);
      const fromObj = delta?.from as { role?: unknown } | null | undefined;
      const toObj = delta?.to as { role?: unknown } | null | undefined;
      if (
        typeof fromObj?.role === 'string' &&
        LEFT_BEHIND_ROLES.has(fromObj.role) &&
        fromObj.role !== toObj?.role
      ) {
        lostRoleByCode.set(code, fromObj.role as AccountRole);
      }
    }
  }
  const reportedLeftBehind = new Set<string>();
  for (const [code, lostRole] of lostRoleByCode) {
    const acc = chartByCode.get(code);
    if (!acc || acc.role === lostRole) continue;
    const bal = closingById.get(acc.id) ?? 0;
    if (bal !== 0) {
      reportedLeftBehind.add(acc.code);
      items.push({
        kind: 'left_behind_balance',
        reason: 'role_moved',
        role: maskAccountRole(lostRole, protocolMinor),
        accountCode: acc.code,
        accountName: acc.name,
        balance: bal,
        asOf: to,
      });
    }
  }

  // 5. BV accounts on an eenmanszaak: 0500, 1800 and 9000 only on the BV chart (`nl_small_business`), and 0700 on
  //    the BV chart or when it still carries the `current_account` role.
  if (admin.formKind === 'eenmanszaak') {
    const onBvChart = admin.chartTemplate === 'nl_small_business';
    for (const code of BV_CODES_ON_EENMANSZAAK) {
      if (reportedLeftBehind.has(code)) continue;
      const acc = chartByCode.get(code);
      if (!acc) continue;
      if (!onBvChart && !(code === '0700' && acc.role === 'current_account')) continue;
      const bal = closingById.get(acc.id) ?? 0;
      if (bal !== 0) {
        items.push({
          kind: 'left_behind_balance',
          reason: 'bv_account_on_eenmanszaak',
          role: maskAccountRole(acc.role, protocolMinor),
          accountCode: acc.code,
          accountName: acc.name,
          balance: bal,
          asOf: to,
        });
      }
    }
    if (onBvChart) {
      const acc9000 = chartByCode.get('9000');
      if (acc9000) {
        const moved = vpb9000Rows.find((r) => r.accountId === acc9000.id);
        if (moved && moved.lineCount > 0) {
          items.push({
            kind: 'left_behind_balance',
            reason: 'bv_account_on_eenmanszaak',
            role: null,
            accountCode: acc9000.code,
            accountName: acc9000.name,
            balance: exactCents(moved.balance),
            asOf: to,
          });
        }
      }
    }
  }

  return items;
}

/**
 * Checks unpaired `transit` own-transfer legs >5 days old (pairing ±5 days across the period edge; grouped per IBAN
 * when external or without statements, leg-by-leg when both accounts have statements in Finance), non-bank `transit`
 * entries from B's day onward, and ignored own-account lines no longer covered by a posted booking on the other account.
 */
export async function checkAccountantTransitAndIgnored(
  db: Reader,
  burrowId: string,
  admin: AdministrationRow,
  chart: readonly PayrollChartAccount[],
  from: FinanceDate,
  to: FinanceDate,
  today: FinanceDate,
): Promise<AccountantReportItem[]> {
  const items: AccountantReportItem[] = [];
  const transitAccounts = chart.filter((a) => a.role === 'transit');
  const transitIds = transitAccounts.map((a) => a.id);
  const ownAccountsMap = await ownBankAccounts(db, [admin.id]);
  const ownAccounts = ownAccountsMap.get(admin.id) ?? [];
  const ownByIban = new Map(
    ownAccounts.flatMap((a) => {
      const n = normalizeIban(a.iban);
      return n ? [[n, a] as const] : [];
    }),
  );
  const ownById = new Map(ownAccounts.map((a) => [a.id, a]));

  if (transitIds.length > 0) {
    const edgeFrom = addDays(from, -OWN_TRANSFER_WINDOW_DAYS);
    const edgeTo = addDays(to, OWN_TRANSFER_WINDOW_DAYS);

    const [transitEntriesRows, bDay] = await Promise.all([
      db
        .select({
          entryId: financeEntries.id,
          entryNumber: financeEntries.number,
          entryDate: financeEntries.entryDate,
          entryDescription: financeEntries.description,
          accountId: financeLines.accountId,
          debit: financeLines.debit,
          credit: financeLines.credit,
          bankLineId: financeLines.bankLineId,
          blBankAccountId: financeBankLines.bankAccountId,
          blCounterpartyIban: financeBankLines.counterpartyIban,
          blAmount: financeBankLines.amount,
        })
        .from(financeLines)
        .innerJoin(financeEntries, eq(financeEntries.id, financeLines.entryId))
        .leftJoin(financeBankLines, eq(financeBankLines.id, financeLines.bankLineId))
        .where(
          and(
            eq(financeLines.adminId, admin.id),
            gte(financeEntries.entryDate, edgeFrom),
            lte(financeEntries.entryDate, edgeTo),
            isNull(financeEntries.reversesEntryId),
            NOT_REVERSED_ENTRY_SQL,
            NOT_IMPORTED_OPENING_SQL,
            sql`exists (select 1 from finance_lines tl where tl.entry_id = ${financeEntries.id} and tl.account_id in (${sql.join(
              transitIds.map((id) => sql`${id}`),
              sql`, `,
            )}))`,
          ),
        )
        .orderBy(asc(financeEntries.entryDate), asc(financeEntries.number)),
      resolveTransitFloorDay(db, admin.id),
    ]);

    const transitSet = new Set(transitIds);
    const transitAccById = new Map(transitAccounts.map((a) => [a.id, a]));
    const byEntry = new Map<string, typeof transitEntriesRows>();
    for (const r of transitEntriesRows) {
      const list = byEntry.get(r.entryId) ?? [];
      list.push(r);
      byEntry.set(r.entryId, list);
    }

    interface TransitLeg {
      entryId: string;
      entryNumber: number;
      entryDate: FinanceDate;
      description: string;
      bankLineId: string;
      bankAccountId: string;
      counterpartyIban: string | null;
      transitNet: number; // debit - credit on transit
      matched: boolean;
    }
    const legs: TransitLeg[] = [];

    for (const [entryId, rows] of byEntry) {
      const first = rows[0];
      if (!first) continue;
      const bankRow = rows.find((r) => r.bankLineId !== null) ?? null;
      let transitNet = 0;
      let firstTransitAccId: string | null = null;
      for (const r of rows) {
        if (transitSet.has(r.accountId)) {
          transitNet += r.debit - r.credit;
          if (!firstTransitAccId) firstTransitAccId = r.accountId;
        }
      }
      if (transitNet === 0) continue;

      if (!bankRow) {
        // Non-bank transit amount dated on or after B's day (and within `[from, to]`).
        if (first.entryDate >= from && first.entryDate <= to && (!bDay || first.entryDate >= bDay)) {
          const acc = firstTransitAccId ? transitAccById.get(firstTransitAccId) : transitAccounts[0];
          if (acc) {
            items.push({
              kind: 'transit_non_bank',
              entryId,
              entryNumber: first.entryNumber,
              entryDate: first.entryDate,
              accountCode: acc.code,
              accountName: acc.name,
              debit: transitNet > 0 ? transitNet : 0,
              credit: transitNet < 0 ? -transitNet : 0,
              description: first.entryDescription,
            });
          }
        }
        continue;
      }

      legs.push({
        entryId,
        entryNumber: first.entryNumber,
        entryDate: first.entryDate,
        description: first.entryDescription,
        bankLineId: bankRow.bankLineId as string,
        bankAccountId: bankRow.blBankAccountId as string,
        counterpartyIban: normalizeIban(bankRow.blCounterpartyIban),
        transitNet,
        matched: false,
      });
    }

    // Pair opposite-sign legs within ±5 days (1-to-1, oldest first).
    for (let i = 0; i < legs.length; i += 1) {
      const a = legs[i];
      if (!a || a.matched) continue;
      for (let j = i + 1; j < legs.length; j += 1) {
        const b = legs[j];
        if (!b || b.matched) continue;
        if (calendarDaysApart(a.entryDate, b.entryDate) > OWN_TRANSFER_WINDOW_DAYS) continue;
        if (a.transitNet !== -b.transitNet) continue;
        if (a.bankAccountId === b.bankAccountId) continue;
        a.matched = true;
        b.matched = true;
        break;
      }
    }

    const groupedByKey = new Map<
      string,
      {
        iban: string | null;
        bankAccountName: string | null;
        latestDate: FinanceDate;
        count: number;
        amount: number;
      }
    >();

    for (const leg of legs) {
      if (leg.matched) continue;
      if (leg.entryDate < from || leg.entryDate > to) continue;
      if (leg.entryDate >= today || calendarDaysApart(leg.entryDate, today) <= OWN_TRANSFER_WINDOW_DAYS) {
        continue;
      }
      const partner = leg.counterpartyIban ? ownByIban.get(leg.counterpartyIban) : undefined;
      if (partner?.hasStatements) {
        items.push({
          kind: 'transit_unpaired',
          grouped: false,
          iban: partner.iban,
          bankAccountName: partner.name,
          entryId: leg.entryId,
          entryNumber: leg.entryNumber,
          entryDate: leg.entryDate,
          bankLineId: leg.bankLineId,
          legCount: 1,
          amount: -leg.transitNet, // signed bank direction
          description: leg.description,
        });
      } else {
        const key = leg.counterpartyIban ?? `acct:${leg.bankAccountId}`;
        const prev = groupedByKey.get(key);
        const signed = -leg.transitNet;
        if (prev) {
          prev.count += 1;
          prev.amount += signed;
          if (leg.entryDate > prev.latestDate) prev.latestDate = leg.entryDate;
        } else {
          groupedByKey.set(key, {
            iban: leg.counterpartyIban,
            bankAccountName: partner?.name ?? ownById.get(leg.bankAccountId)?.name ?? null,
            latestDate: leg.entryDate,
            count: 1,
            amount: signed,
          });
        }
      }
    }

    for (const g of groupedByKey.values()) {
      items.push({
        kind: 'transit_unpaired',
        grouped: true,
        iban: g.iban,
        bankAccountName: g.bankAccountName,
        entryId: null,
        entryNumber: null,
        entryDate: g.latestDate,
        bankLineId: null,
        legCount: g.count,
        amount: g.amount,
        description: null,
      });
    }
  }

  // Ignored own-account lines no longer covered by a posted booking on the other account.
  if (ownAccounts.length >= 2) {
    const effectiveFrom = admin.startDate > from ? admin.startDate : from;
    const allOwnLines = await db
      .select({
        id: financeBankLines.id,
        bankAccountId: financeBankLines.bankAccountId,
        bookingDate: financeBankLines.bookingDate,
        amount: financeBankLines.amount,
        counterpartyIban: financeBankLines.counterpartyIban,
        description: financeBankLines.description,
        status: financeBankLines.status,
      })
      .from(financeBankLines)
      .where(
        and(
          eq(financeBankLines.adminId, admin.id),
          inArray(financeBankLines.status, ['ignored', 'new', 'proposed']),
          gte(financeBankLines.bookingDate, admin.startDate),
        ),
      );

    const ownLegs = allOwnLines.flatMap((l) => {
      const norm = normalizeIban(l.counterpartyIban);
      const myAcc = ownById.get(l.bankAccountId);
      const otherAcc = norm ? ownByIban.get(norm) : undefined;
      if (!myAcc || !otherAcc || otherAcc.id === myAcc.id) return [];
      return [
        {
          id: l.id,
          bankAccountId: myAcc.id,
          bankAccountName: myAcc.name,
          otherBankAccountId: otherAcc.id,
          otherBankAccountName: otherAcc.name,
          myAccountId: myAcc.accountId,
          myIban: normalizeIban(myAcc.iban) as string,
          bookingDate: l.bookingDate,
          amount: l.amount,
          description: l.description,
          status: l.status as 'ignored' | 'new' | 'proposed',
        },
      ];
    });

    const ignoredInPeriod = ownLegs.filter(
      (l) => l.status === 'ignored' && l.bookingDate >= effectiveFrom && l.bookingDate <= to,
    );
    if (ignoredInPeriod.length > 0) {
      const bankAccountIds = ownAccounts.map((a) => a.accountId);
      const coverRows = await db
        .select({
          entryId: financeEntries.id,
          entryNumber: financeEntries.number,
          srcBankAccountId: financeBankLines.bankAccountId,
          srcCounterpartyIban: financeBankLines.counterpartyIban,
          srcBookingDate: financeBankLines.bookingDate,
          targetAccountId: financeLines.accountId,
          debit: financeLines.debit,
          credit: financeLines.credit,
          lineId: financeLines.id,
        })
        .from(financeLines)
        .innerJoin(financeEntries, eq(financeEntries.id, financeLines.entryId))
        .innerJoin(
          financeBankLines,
          sql`exists (select 1 from finance_lines bl where bl.entry_id = ${financeEntries.id} and bl.bank_line_id = ${financeBankLines.id})`,
        )
        .where(
          and(
            eq(financeLines.adminId, admin.id),
            isNull(financeLines.bankLineId),
            inArray(financeLines.accountId, bankAccountIds),
            isNull(financeEntries.reversesEntryId),
            NOT_REVERSED_ENTRY_SQL,
            NOT_IMPORTED_OPENING_SQL,
          ),
        );

      const covers = coverRows.flatMap((c) => {
        const iban = normalizeIban(c.srcCounterpartyIban);
        if (!iban) return [];
        return [
          {
            id: c.lineId,
            entryNumber: c.entryNumber,
            srcBankAccountId: c.srcBankAccountId,
            srcCounterpartyIban: iban,
            srcBookingDate: c.srcBookingDate,
            targetAccountId: c.targetAccountId,
            signedAmount: c.debit - c.credit,
          },
        ];
      });

      // Run matchAlreadyBookedLegs treating ignored legs as observable by flipping status temporarily to 'new'.
      const matched = matchAlreadyBookedLegs(
        ownLegs.map((l) => ({ ...l, status: 'new' as const })),
        covers,
      );
      for (const leg of ignoredInPeriod) {
        if (!matched.has(leg.id)) {
          items.push({
            kind: 'ignored_own_uncovered',
            bankLineId: leg.id,
            bookingDate: leg.bookingDate,
            amount: leg.amount,
            bankAccountName: leg.bankAccountName,
            otherAccountName: leg.otherBankAccountName,
            description: leg.description.slice(0, 200),
          });
        }
      }
    }
  }

  void burrowId;
  return items;
}

async function resolveTransitFloorDay(db: Reader, adminId: string): Promise<FinanceDate | null> {
  const [changes, [milestone]] = await Promise.all([
    db
      .select({
        effectiveFrom: financeAdminChanges.effectiveFrom,
        at: financeAdminChanges.at,
        changed: financeAdminChanges.changed,
      })
      .from(financeAdminChanges)
      .where(eq(financeAdminChanges.adminId, adminId))
      .orderBy(asc(financeAdminChanges.at)),
    db
      .select({ at: financeMilestones.at })
      .from(financeMilestones)
      .where(eq(financeMilestones.key, 'c1_answers'))
      .limit(1),
  ]);

  let earliestTransitDay: FinanceDate | null = null;
  for (const row of changes) {
    const changed = row.changed as Record<string, { from?: unknown; to?: unknown }>;
    for (const [k, delta] of Object.entries(changed)) {
      if (!k.startsWith('accounts.')) continue;
      const toObj = delta?.to as { role?: unknown } | null | undefined;
      if (toObj?.role === 'transit') {
        const day = row.effectiveFrom ?? row.at.toISOString().slice(0, 10);
        if (!earliestTransitDay || day < earliestTransitDay) earliestTransitDay = day;
      }
    }
  }
  if (earliestTransitDay) return earliestTransitDay;
  return milestone ? milestone.at.toISOString().slice(0, 10) : null;
}

/**
 * Checks look-alike booked document pairs, open-item anomalies older than a month, statement balance gaps,
 * `new` bank lines in closed months, and `new` foreign-currency lines older than 14 days.
 */
export async function checkAccountantDocsAnomaliesAndGaps(
  db: Reader,
  admin: AdministrationRow,
  from: FinanceDate,
  to: FinanceDate,
  today: FinanceDate,
): Promise<AccountantReportItem[]> {
  const items: AccountantReportItem[] = [];
  const asOf = to < today ? to : today;
  const prevMonth = addMonths(monthOf(asOf), -1);
  const { to: prevEnd } = periodRange(prevMonth);
  const monthAgoDay = Math.min(Number(asOf.slice(8, 10)), Number(prevEnd.slice(8, 10)));
  const monthAgo = `${prevMonth}-${String(monthAgoDay).padStart(2, '0')}`;
  const effectiveFrom = admin.startDate > from ? admin.startDate : from;

  const [bookedDocs, openList, statements, ownBankRows, closedPeriods, newLines] = await Promise.all([
    db
      .select({
        id: financeDossiers.id,
        kind: financeDossiers.kind,
        counterpartyId: financeDossiers.counterpartyId,
        invoiceNumberNorm: financeDossiers.invoiceNumberNorm,
        fields: financeDossiers.fields,
        cpName: financeCounterparties.name,
      })
      .from(financeDossiers)
      .leftJoin(financeCounterparties, eq(financeCounterparties.id, financeDossiers.counterpartyId))
      .where(and(eq(financeDossiers.adminId, admin.id), eq(financeDossiers.status, 'booked'))),
    openItems(db, [admin.id], { at: asOf }),
    db
      .select()
      .from(financeBankStatements)
      .where(
        and(
          eq(financeBankStatements.adminId, admin.id),
          lte(financeBankStatements.fromDate, to),
          gte(financeBankStatements.toDate, from),
        ),
      )
      .orderBy(asc(financeBankStatements.toDate), asc(financeBankStatements.id)),
    db
      .select({ id: financeBankAccounts.id, name: financeBankAccounts.name })
      .from(financeBankAccounts)
      .where(eq(financeBankAccounts.adminId, admin.id)),
    db
      .select({ startsOn: financePeriods.startsOn, endsOn: financePeriods.endsOn })
      .from(financePeriods)
      .where(and(eq(financePeriods.adminId, admin.id), eq(financePeriods.status, 'closed'))),
    effectiveFrom <= to
      ? db
          .select({
            id: financeBankLines.id,
            bookingDate: financeBankLines.bookingDate,
            amount: financeBankLines.amount,
            currency: financeBankLines.currency,
            counterpartyName: financeBankLines.counterpartyName,
            description: financeBankLines.description,
          })
          .from(financeBankLines)
          .where(
            and(
              eq(financeBankLines.adminId, admin.id),
              eq(financeBankLines.status, 'new'),
              gte(financeBankLines.bookingDate, effectiveFrom),
              lte(financeBankLines.bookingDate, to),
            ),
          )
          .orderBy(asc(financeBankLines.bookingDate), asc(financeBankLines.id))
      : [],
  ]);

  // 1. Look-alike booked documents:
  //    a) two numberless booked documents with same party, kind group, currency, gross total and date (in `[from, to]`);
  //    b) a numbered + numberless booked pair with same party, kind group, currency, gross total and dates 1–7 days apart.
  const docsWithMeta = bookedDocs.flatMap((d) => {
    const gross = grossOfFields(d.fields);
    const currency = currencyOfFields(d.fields);
    const issueDate = d.fields?.issueDate ?? null;
    if (!d.counterpartyId || gross === null || !currency || !issueDate) return [];
    return [
      {
        id: d.id,
        kindGroup: twinKindGroup(d.kind),
        counterpartyId: d.counterpartyId,
        counterpartyName: d.cpName ?? d.fields.supplier?.name ?? d.fields.buyer?.name ?? null,
        invoiceNumberNorm: d.invoiceNumberNorm,
        invoiceNumber: d.fields.invoiceNumber ?? null,
        gross,
        currency,
        issueDate,
      },
    ];
  });

  const seenPairs = new Set<string>();
  for (let i = 0; i < docsWithMeta.length; i += 1) {
    const a = docsWithMeta[i];
    if (!a) continue;
    for (let j = i + 1; j < docsWithMeta.length; j += 1) {
      const b = docsWithMeta[j];
      if (!b) continue;
      if (a.counterpartyId !== b.counterpartyId) continue;
      if (a.kindGroup !== b.kindGroup || a.currency !== b.currency || a.gross !== b.gross) continue;
      const inSpan = (a.issueDate >= from && a.issueDate <= to) || (b.issueDate >= from && b.issueDate <= to);
      if (!inSpan) continue;

      const pairKey = a.id < b.id ? `${a.id}\0${b.id}` : `${b.id}\0${a.id}`;
      if (seenPairs.has(pairKey)) continue;

      const bothNumberless = a.invoiceNumberNorm === null && b.invoiceNumberNorm === null;
      const oneNumbered = (a.invoiceNumberNorm === null) !== (b.invoiceNumberNorm === null);
      const gapDays = calendarDaysApart(a.issueDate, b.issueDate);

      if (bothNumberless && gapDays === 0) {
        seenPairs.add(pairKey);
        items.push({
          kind: 'lookalike_documents',
          pairKind: 'numberless_pair',
          dossierAId: a.id,
          dossierBId: b.id,
          counterpartyName: a.counterpartyName,
          amount: a.gross,
          dateA: a.issueDate,
          dateB: b.issueDate,
          invoiceNumber: null,
        });
      } else if (oneNumbered && gapDays >= 1 && gapDays <= 7) {
        seenPairs.add(pairKey);
        items.push({
          kind: 'lookalike_documents',
          pairKind: 'numbered_and_numberless',
          dossierAId: a.id,
          dossierBId: b.id,
          counterpartyName: a.counterpartyName,
          amount: a.gross,
          dateA: a.issueDate,
          dateB: b.issueDate,
          invoiceNumber: a.invoiceNumber ?? b.invoiceNumber,
        });
      }
    }
  }

  // 2. Open-item anomalies older than 1 month as of `asOf = min(to, today)`.
  const staleItems = openList.filter((i) => i.entryDate < monthAgo && i.open !== 0);
  // For `payment_only`, check which dossier-less items actually hold a posted bank payment (not an imported opening balance).
  const dossierlessRefs = staleItems.filter((i) => i.dossierId === null && i.open > 0).map((i) => i.itemRef);
  const paymentBackedRefs = new Set<string>();
  if (dossierlessRefs.length > 0) {
    const bankItemRows = await db
      .selectDistinct({ itemRef: financeLines.itemRef })
      .from(financeLines)
      .innerJoin(financeEntries, eq(financeEntries.id, financeLines.entryId))
      .where(
        and(
          eq(financeLines.adminId, admin.id),
          inArray(financeLines.itemRef, dossierlessRefs),
          isNull(financeEntries.reversesEntryId),
          NOT_REVERSED_ENTRY_SQL,
          NOT_IMPORTED_OPENING_SQL,
          sql`exists (select 1 from finance_lines bl where bl.entry_id = ${financeEntries.id} and bl.bank_line_id is not null)`,
        ),
      );
    for (const r of bankItemRows) if (r.itemRef) paymentBackedRefs.add(r.itemRef);
  }

  for (const item of staleItems) {
    if (item.open < 0) {
      items.push({
        kind: 'open_item_anomaly',
        anomaly: 'wrong_way',
        itemRef: item.itemRef,
        side: item.side,
        counterpartyName: item.counterpartyName,
        invoiceNumber: item.invoiceNumber,
        entryDate: item.entryDate,
        open: item.open,
        dossierId: item.dossierId,
      });
    } else if (item.documentKind === 'receipt') {
      items.push({
        kind: 'open_item_anomaly',
        anomaly: 'unpaid_receipt',
        itemRef: item.itemRef,
        side: item.side,
        counterpartyName: item.counterpartyName,
        invoiceNumber: item.invoiceNumber,
        entryDate: item.entryDate,
        open: item.open,
        dossierId: item.dossierId,
      });
    } else if (item.dossierId === null && paymentBackedRefs.has(item.itemRef)) {
      items.push({
        kind: 'open_item_anomaly',
        anomaly: 'payment_only',
        itemRef: item.itemRef,
        side: item.side,
        counterpartyName: item.counterpartyName,
        invoiceNumber: item.invoiceNumber,
        entryDate: item.entryDate,
        open: item.open,
        dossierId: null,
      });
    }
  }

  // 3. Statement balance gaps in `[from, to]`.
  if (statements.length > 0) {
    const views = await statementViews(
      db as Db,
      statements.map((row) => ({ row, orderUnknown: false })),
    );
    const bankNameById = new Map(ownBankRows.map((b) => [b.id, b.name]));
    for (const s of views) {
      if (!s.gap) continue;
      items.push({
        kind: 'statement_gap',
        bankAccountId: s.bankAccountId,
        bankAccountName: bankNameById.get(s.bankAccountId) ?? 'Bank',
        statementId: s.id,
        after: s.gap.after,
        fromDate: s.fromDate,
        gap: s.gap.amount,
      });
    }
  }

  // 4. `new` bank lines in closed months (`>= startDate`) and `new` foreign-currency lines >14d old (`>= startDate`).
  const isClosed = (day: FinanceDate) => closedPeriods.some((p) => day >= p.startsOn && day <= p.endsOn);
  const baseCurr = admin.baseCurrency.toUpperCase();

  for (const l of newLines) {
    if (isClosed(l.bookingDate)) {
      items.push({
        kind: 'closed_month_new_line',
        bankLineId: l.id,
        bookingDate: l.bookingDate,
        amount: l.amount,
        currency: l.currency,
        counterpartyName: l.counterpartyName,
        description: l.description.slice(0, 200),
      });
    } else if (
      l.currency.toUpperCase() !== baseCurr &&
      l.bookingDate < today &&
      calendarDaysApart(l.bookingDate, today) > 14
    ) {
      items.push({
        kind: 'foreign_new_line',
        bankLineId: l.id,
        bookingDate: l.bookingDate,
        amount: l.amount,
        currency: l.currency,
        counterpartyName: l.counterpartyName,
        description: l.description.slice(0, 200),
      });
    }
  }

  return items;
}
