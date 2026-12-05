/**
 * Chart-of-accounts edit guards (docs/architecture/finance.md, Settings → Chart): refuse changes that would rewrite
 * posted reports, closed months, bank-mapped accounts or VAT-booked asset accounts.
 */
import { and, count, eq, gte, inArray, isNotNull, lt, lte, ne, or, sql } from 'drizzle-orm';
import type { ApplyContext } from '../../commit/types';
import type { Tx } from '../../db/client';
import {
  financeAccounts,
  financeBankAccounts,
  financeEntries,
  financeLines,
  financePeriods,
} from '../../db/schema/index';
import { dayIn } from '../dates';
import { financeError } from '../module';
import { fiscalYearStart } from '../reports/balances';
import type { AccountRow, AdministrationRow } from '../views';

/** Asset roles that cannot move onto or off an asset account carrying posted VAT-coded lines. */
const ASSET_VAT_GUARD_ROLES: ReadonlySet<string> = new Set([
  'transit',
  'vat_settlement',
  'current_account',
  'cash',
]);

/** Roles that may be given from no role to an account a closed month carries (once the VAT check passes). */
const CLOSED_MONTH_ASSIGNABLE_ROLES: ReadonlySet<string> = new Set([
  'transit',
  'vat_settlement',
  'vpb_payable',
  'private_withdrawals',
  'private_deposits',
  'current_account',
]);

const CLOSED_MONTH_PAYROLL_ROLES: ReadonlySet<string> = new Set([
  'payroll_payable',
  'wage_tax_payable',
  'pension_payable',
]);

/** Roles open items read an account's lines by, through their open-item reference. */
const ITEM_ROLES: ReadonlySet<string> = new Set(['receivables', 'payables']);

/** Roles the VAT return reads every line of an account by. */
const VAT_RETURN_ROLES: ReadonlySet<string> = new Set([
  'vat_payable',
  'vat_receivable',
  'vat_reverse_charge',
]);

export type AccountEdit = { before: AccountRow; type: string; role: string | null };

const today = (ctx: Pick<ApplyContext, 'now' | 'burrow'>) => dayIn(ctx.now, ctx.burrow.timeZone);

/**
 * A ledger account a bank account is booked on stays what a bank account may be booked on: an asset with the bank
 * role or none. Its statements' lines are booked there, and posting and the VAT return count every such account as
 * the bank, whether or not anything is booked on it yet.
 */
export async function refuseUnbankingMappedAccounts(
  tx: Tx,
  adminId: string,
  edits: readonly AccountEdit[],
): Promise<void> {
  const leaving = edits.filter((e) => e.type !== 'asset' || (e.role !== null && e.role !== 'bank'));
  if (leaving.length === 0) return;
  const [mapped] = await tx
    .select({ accountId: financeBankAccounts.accountId, bankAccountId: financeBankAccounts.id })
    .from(financeBankAccounts)
    .where(
      and(
        eq(financeBankAccounts.adminId, adminId),
        inArray(
          financeBankAccounts.accountId,
          leaving.map((e) => e.before.id),
        ),
      ),
    )
    .orderBy(financeBankAccounts.accountId)
    .limit(1);
  if (!mapped) return;
  const edit = leaving.find((e) => e.before.id === mapped.accountId) as AccountEdit;
  throw financeError(
    'in_use',
    'A bank account is booked on this account, so it stays an asset with the bank role or no role. Book the bank account on another account first.',
    {
      accountCode: edit.before.code,
      field: edit.type !== 'asset' ? 'type' : 'role',
      bankAccountId: mapped.bankAccountId,
    },
  );
}

/**
 * The VAT return reads none of the bank's lines (money in the bank is never a sale or a purchase), and every account
 * a bank account books on is the bank. So whether an account is the bank (a bank account booked on it, or the chart's
 * bank role) changes only while it holds no posted line the return would read: one with a VAT code or a VAT base, or
 * any line of revenue. Otherwise returns already counted, closed months too, would lose those purchases or sales, or
 * gain them. Posting keeps a VAT code off the bank, so an account stops being the bank freely, unless the chart gave
 * revenue the bank role. `bank` is what the change would make the accounts.
 */
export async function refuseBankingVatAccounts(
  tx: Tx,
  adminId: string,
  accounts: readonly Pick<AccountRow, 'id' | 'code'>[],
  field: 'role' | 'accountCode',
  bank = true,
): Promise<void> {
  if (accounts.length === 0) return;
  const [read] = await tx
    .select({ accountId: financeLines.accountId })
    .from(financeLines)
    .innerJoin(financeAccounts, eq(financeAccounts.id, financeLines.accountId))
    .where(
      and(
        eq(financeLines.adminId, adminId),
        inArray(
          financeLines.accountId,
          accounts.map((a) => a.id),
        ),
        or(
          and(isNotNull(financeLines.vatCode), ne(financeLines.vatCode, 'none')),
          isNotNull(financeLines.vatBase),
          eq(financeAccounts.type, 'revenue'),
        ),
      ),
    )
    .limit(1);
  if (!read) return;
  throw financeError(
    'in_use',
    bank
      ? 'Something with VAT is booked on this account, so it can’t become the bank: the VAT return counts those bookings. Choose another account for the bank.'
      : 'This account is the bank, and the VAT return would start counting what is booked on it. Keep its role, or make a new account.',
    {
      accountCode: accounts.find((a) => a.id === read.accountId)?.code ?? null,
      field,
      vatBooked: true,
      bank,
    },
  );
}

/** The ids of these ledger accounts a bank account is booked on now. */
export async function mappedAccountIds(
  tx: Tx,
  adminId: string,
  accountIds: readonly string[],
): Promise<Set<string>> {
  if (accountIds.length === 0) return new Set();
  const rows = await tx
    .select({ accountId: financeBankAccounts.accountId })
    .from(financeBankAccounts)
    .where(
      and(eq(financeBankAccounts.adminId, adminId), inArray(financeBankAccounts.accountId, [...accountIds])),
    );
  return new Set(rows.map((r) => r.accountId));
}

function inUse(account: Pick<AccountRow, 'code'>, field: 'type' | 'role'): never {
  throw financeError(
    'in_use',
    field === 'type'
      ? 'This account has bookings, so its type stays as it is: reports read every booking by it. Make a new account for what comes next.'
      : 'This account has bookings that reports read by this role, so the role stays where it is. Make a new account for what comes next.',
    { accountCode: account.code, field },
  );
}

/**
 * Reports read an account's type and role as they are now, never as they were when a line was posted: the trial
 * balance (revenue and expense start each year at zero; earlier years' result goes to the retained earnings account),
 * the VAT return (by type and the VAT roles) and open items (the receivables and payables roles). So a change that
 * would make them say something else about days already booked is refused, whether or not a month is closed: an
 * account with lines keeps its type; the receivables and payables roles neither leave nor come to an account with
 * open-item lines, nor a VAT role to one with any line; and retained earnings stays on its account once a fiscal year
 * that has ended had a result. A role nothing reads back (suspense, the payroll accounts) may move; the bank role comes
 * to an account only while the return reads none of its lines (`refuseBankingVatAccounts`).
 */
export async function refuseRewritingReports(
  tx: Tx,
  ctx: Pick<ApplyContext, 'now' | 'burrow'>,
  admin: AdministrationRow,
  edits: readonly AccountEdit[],
): Promise<void> {
  if (edits.length === 0) return;
  const used = new Map(
    (
      await tx
        .select({
          accountId: financeLines.accountId,
          lines: count(),
          items: count(financeLines.itemRef),
        })
        .from(financeLines)
        .where(
          and(
            eq(financeLines.adminId, admin.id),
            inArray(
              financeLines.accountId,
              edits.map((e) => e.before.id),
            ),
          ),
        )
        .groupBy(financeLines.accountId)
    ).map((u) => [u.accountId, u]),
  );
  for (const { before, type, role } of edits) {
    const u = used.get(before.id);
    if (type !== before.type && u) inUse(before, 'type');
    if (role === before.role) continue;
    for (const r of [before.role, role]) {
      if (r && ITEM_ROLES.has(r) && (u?.items ?? 0) > 0) inUse(before, 'role');
      if (r && VAT_RETURN_ROLES.has(r) && u) inUse(before, 'role');
    }
    if (before.role === 'retained_earnings' && (await earlierYearResult(tx, ctx, admin)))
      inUse(before, 'role');
  }
}

/** Whether a fiscal year that has ended has revenue or expense lines: its result is on the retained earnings account. */
async function earlierYearResult(
  tx: Tx,
  ctx: Pick<ApplyContext, 'now' | 'burrow'>,
  admin: AdministrationRow,
): Promise<boolean> {
  const yearStart = fiscalYearStart(today(ctx), admin.fiscalYearStartMonth);
  const [line] = await tx
    .select({ id: financeLines.id })
    .from(financeLines)
    .innerJoin(financeEntries, eq(financeEntries.id, financeLines.entryId))
    .innerJoin(financeAccounts, eq(financeAccounts.id, financeLines.accountId))
    .where(
      and(
        eq(financeLines.adminId, admin.id),
        inArray(financeAccounts.type, ['revenue', 'expense']),
        lt(financeEntries.entryDate, yearStart),
      ),
    )
    .limit(1);
  return !!line;
}

/**
 * Giving or taking `transit`, `vat_settlement` or `current_account` on an asset account is refused in any month when
 * that account carries a posted line with a VAT code other than `none` or a non-null VAT base, so no posted line
 * leaves or enters the VAT return.
 */
export async function refuseRoleVatAccounts(
  tx: Tx,
  adminId: string,
  edits: readonly AccountEdit[],
): Promise<void> {
  const candidates: { account: AccountRow; role: string; giving: boolean }[] = [];
  for (const edit of edits) {
    if (edit.role === edit.before.role) continue;
    const giving = edit.role !== null && ASSET_VAT_GUARD_ROLES.has(edit.role) && edit.type === 'asset';
    const taking =
      edit.before.role !== null &&
      ASSET_VAT_GUARD_ROLES.has(edit.before.role) &&
      edit.before.type === 'asset';
    if (giving) candidates.push({ account: edit.before, role: edit.role as string, giving: true });
    else if (taking)
      candidates.push({ account: edit.before, role: edit.before.role as string, giving: false });
  }
  if (candidates.length === 0) return;
  const [hit] = await tx
    .select({ accountId: financeLines.accountId })
    .from(financeLines)
    .where(
      and(
        eq(financeLines.adminId, adminId),
        inArray(
          financeLines.accountId,
          candidates.map((c) => c.account.id),
        ),
        or(
          and(isNotNull(financeLines.vatCode), ne(financeLines.vatCode, 'none')),
          isNotNull(financeLines.vatBase),
        ),
      ),
    )
    .limit(1);
  if (!hit) return;
  const match = candidates.find((c) => c.account.id === hit.accountId);
  if (!match) return;
  throw financeError(
    'in_use',
    match.giving
      ? 'Something with VAT is booked on this account, so it can’t take this role: the VAT return counts those bookings. Choose or make another account.'
      : 'Something with VAT is booked on this account, so this role stays where it is: the VAT return would start counting those bookings. Make a new account instead.',
    {
      reason: 'vat_role_in_use',
      accountCode: match.account.code,
      field: 'role',
      role: match.role,
      vatBooked: true,
      giving: match.giving,
    },
  );
}

/**
 * Whether a chart edit may assign a role from no role to an account carried by a closed month (the receipts' first
 * cash box asks the same before it reuses `Kas`).
 */
export function mayAssignInClosedMonth(edit: {
  before: Pick<AccountRow, 'type' | 'role'>;
  type: string;
  role: string | null;
}): boolean {
  if (edit.type !== edit.before.type) return false;
  if (edit.before.role !== null || edit.role === null) return false;
  if (CLOSED_MONTH_ASSIGNABLE_ROLES.has(edit.role)) return true;
  if (CLOSED_MONTH_PAYROLL_ROLES.has(edit.role) && edit.type === 'liability') return true;
  return false;
}

/**
 * Refuses a change of role to an account whose bookings a closed month shows: lines in it, or before it, which its
 * trial balance carries as opening balances. The owner reopens those months first, or makes a new account.
 */
export async function refuseReclassifyingClosedMonths(
  tx: Tx,
  adminId: string,
  accounts: readonly Pick<AccountRow, 'id' | 'code'>[],
): Promise<void> {
  const hit = await closedMonthLine(
    tx,
    adminId,
    accounts.map((a) => a.id),
  );
  if (!hit) return;
  // The first closed month that shows the line: its own, or a later one that carries it.
  const [month] = await tx
    .select({ startsOn: financePeriods.startsOn })
    .from(financePeriods)
    .where(
      and(
        eq(financePeriods.adminId, adminId),
        eq(financePeriods.status, 'closed'),
        gte(financePeriods.endsOn, hit.day),
      ),
    )
    .orderBy(financePeriods.startsOn)
    .limit(1);
  throw financeError(
    'account_in_closed_month',
    'This account has bookings a closed month shows, so its role stays as it is. Reopen that month, or make a new account.',
    {
      accountCode: accounts.find((a) => a.id === hit.accountId)?.code ?? null,
      month: (month?.startsOn ?? hit.day).slice(0, 7),
    },
  );
}

/** The first line on these accounts a closed month shows (in it, or before it as its opening balances), if any. */
export async function closedMonthLine(
  tx: Tx,
  adminId: string,
  accountIds: readonly string[],
): Promise<{ accountId: string; day: string } | null> {
  if (accountIds.length === 0) return null;
  const [last] = await tx
    .select({ day: sql<string | null>`max(${financePeriods.endsOn})::text` })
    .from(financePeriods)
    .where(and(eq(financePeriods.adminId, adminId), eq(financePeriods.status, 'closed')));
  if (!last?.day) return null;
  const [hit] = await tx
    .select({ accountId: financeLines.accountId, day: financeEntries.entryDate })
    .from(financeLines)
    .innerJoin(financeEntries, eq(financeEntries.id, financeLines.entryId))
    .where(
      and(
        eq(financeLines.adminId, adminId),
        inArray(financeLines.accountId, [...accountIds]),
        lte(financeEntries.entryDate, last.day),
      ),
    )
    .orderBy(financeEntries.entryDate)
    .limit(1);
  return hit ?? null;
}
