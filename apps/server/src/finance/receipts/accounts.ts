/**
 * The accounts receipts and own money book on: the template's account for what was bought (added when the chart
 * doesn't have it), the owner's own money (`current_account` for a BV, `private_deposits` for an eenmanszaak) and the
 * business's cash box (`cash`, given or added on the first *Paid from the business's cash*).
 */
import { type AccountRole, type FinanceReceiptFacts, type FormKind, newId } from '@whombat/core';
import { nextFreeCodeAfter, receiptAccount } from '@whombat/core/finance';
import { and, eq, isNotNull, ne, or } from 'drizzle-orm';
import type { ApplyContext } from '../../commit/types';
import type { Tx } from '../../db/client';
import { financeAccounts, financeBankAccounts, financeLines } from '../../db/schema/index';
import { uniqueOpenRoleAccount } from '../booking/answers';
import type { BookingChart } from '../booking/facts';
import { financeError } from '../module';

type ChartAccount = BookingChart['accounts'][number];

/** An account a receipt may book its cost on: open on `day`, an expense, without a role. */
function fitsCost(a: ChartAccount, day: string): boolean {
  return (
    a.type === 'expense' &&
    a.role === null &&
    (a.activeFrom === null || a.activeFrom <= day) &&
    (a.activeUntil === null || a.activeUntil >= day)
  );
}

/**
 * The chart's account for what a receipt bought: the template's code when it is that account, else an account of
 * the template's name. Null for *Other* or when the chart has neither.
 */
export function receiptCostAccount(
  accounts: readonly ChartAccount[],
  receipt: Pick<FinanceReceiptFacts, 'bought' | 'giftFor'>,
  day: string,
): ChartAccount | null {
  const wanted = receiptAccount(receipt);
  if (!wanted) return null;
  const fitting = accounts.filter((a) => fitsCost(a, day));
  return (
    fitting.find((a) => a.code === wanted.code && a.name === wanted.name) ??
    fitting.find((a) => a.name === wanted.name) ??
    null
  );
}

/** Adds one account to a business's chart. */
async function addAccount(
  tx: Tx,
  ctx: Pick<ApplyContext, 'burrow' | 'now'>,
  adminId: string,
  account: { code: string; name: string; type: 'asset' | 'expense'; role: AccountRole | null },
): Promise<ChartAccount> {
  const [row] = await tx
    .insert(financeAccounts)
    .values({
      id: newId('financeAccount'),
      burrowId: ctx.burrow.id,
      adminId,
      code: account.code,
      name: account.name,
      type: account.type,
      rgsCode: null,
      defaultVatCode: null,
      role: account.role,
      activeFrom: null,
      activeUntil: null,
      createdAt: ctx.now,
      updatedAt: ctx.now,
    })
    .returning();
  if (!row) throw new Error('finance account not added');
  return row;
}

/**
 * Makes sure the chart holds the template's account for what a receipt bought, adding it (at the next free code when
 * another account holds the code). Returns whether one was added.
 */
export async function ensureReceiptAccount(
  tx: Tx,
  ctx: Pick<ApplyContext, 'burrow' | 'now'>,
  chart: BookingChart,
  receipt: Pick<FinanceReceiptFacts, 'bought' | 'giftFor' | 'date'>,
): Promise<boolean> {
  const wanted = receiptAccount(receipt);
  if (!wanted || receiptCostAccount(chart.accounts, receipt, receipt.date)) return false;
  const codes = new Set(chart.accounts.map((a) => a.code));
  const code = codes.has(wanted.code) ? nextFreeCodeAfter(wanted.code, codes) : wanted.code;
  await addAccount(tx, ctx, chart.administration.id, { ...wanted, code, type: 'expense', role: null });
  return true;
}

/** Where *Paid with my own money* books for a business's form, or why it can't yet. */
export type OwnMoneyAccount =
  | { ok: true; role: 'current_account' | 'private_deposits'; account: ChartAccount }
  | { ok: false; blocked: 'form_unconfirmed' | 'form_other' | 'no_account' };

/**
 * The owner's own money: a BV's current account, an eenmanszaak's private deposits (the role the eenmanszaak release
 * brings, read by its name). Refused while the form isn't confirmed, for `other`, or without one open account.
 */
export function ownMoneyAccount(
  formKind: FormKind | null,
  accounts: readonly ChartAccount[],
  day: string,
): OwnMoneyAccount {
  if (formKind === null) return { ok: false, blocked: 'form_unconfirmed' };
  if (formKind === 'other') return { ok: false, blocked: 'form_other' };
  const role = formKind === 'bv' ? 'current_account' : 'private_deposits';
  const account = uniqueOpenRoleAccount(accounts, role, day);
  return account
    ? { ok: true, role, account: account as ChartAccount }
    : { ok: false, blocked: 'no_account' };
}

/** The template's cash account. */
const CASH = { code: '1000', name: 'Kas' } as const;

/**
 * Whether `Kas` can take the cash role as it is: no bank account books on it (that account stays the bank's or
 * nobody's) and nothing with VAT is booked on it (the role takes an account out of the return's purchases).
 */
async function kasFree(tx: Tx, adminId: string, accountId: string): Promise<boolean> {
  const [bank] = await tx
    .select({ id: financeBankAccounts.id })
    .from(financeBankAccounts)
    .where(and(eq(financeBankAccounts.adminId, adminId), eq(financeBankAccounts.accountId, accountId)))
    .limit(1);
  if (bank) return false;
  const [vat] = await tx
    .select({ id: financeLines.id })
    .from(financeLines)
    .where(
      and(
        eq(financeLines.adminId, adminId),
        eq(financeLines.accountId, accountId),
        or(
          and(isNotNull(financeLines.vatCode), ne(financeLines.vatCode, 'none')),
          isNotNull(financeLines.vatBase),
        ),
      ),
    )
    .limit(1);
  return !vat;
}

/**
 * The business's cash box: the account with the `cash` role; else the first answer gives the role to the chart's open
 * asset `1000 Kas` without a role when nothing a role would change is on it, or adds a `Kas` (at the next free code when
 * the code is taken). Gated like release B's roles: an older runtime that could still run this box must know the role
 * first.
 */
export async function cashAccount(
  tx: Tx,
  ctx: Pick<ApplyContext, 'burrow' | 'now' | 'services'>,
  chart: BookingChart,
  day: string,
): Promise<{ account: ChartAccount; added: boolean }> {
  const held = chart.role('cash');
  if (held) return { account: held, added: false };
  if (!(await ctx.services.newerAutomations.financeRolesReady()))
    throw financeError('not_built', 'Paying from the cash box comes with the next update of this Whombat.');
  const open = (a: ChartAccount) =>
    (a.activeFrom === null || a.activeFrom <= day) && (a.activeUntil === null || a.activeUntil >= day);
  const kas = chart.accounts.find(
    (a) => a.code === CASH.code && a.name === CASH.name && a.type === 'asset' && a.role === null && open(a),
  );
  if (kas && (await kasFree(tx, chart.administration.id, kas.id))) {
    const [row] = await tx
      .update(financeAccounts)
      .set({ role: 'cash', updatedAt: ctx.now })
      .where(and(eq(financeAccounts.id, kas.id), eq(financeAccounts.adminId, chart.administration.id)))
      .returning();
    if (!row) throw new Error('finance account not updated');
    return { account: row, added: true };
  }
  const codes = new Set(chart.accounts.map((a) => a.code));
  const code = codes.has(CASH.code) ? nextFreeCodeAfter(CASH.code, codes) : CASH.code;
  const account = await addAccount(tx, ctx, chart.administration.id, {
    code,
    name: CASH.name,
    type: 'asset',
    role: 'cash',
  });
  return { account, added: true };
}
