/**
 * The accounts receipts and own money book on: the template's account for what was bought (added when the chart
 * doesn't have it), the owner's own money (`current_account` for a BV, `private_deposits` for an eenmanszaak) and the
 * business's cash box (`cash`, given or added on the first *Paid from the business's cash*).
 */
import {
  type AccountRole,
  type FinanceReceiptFacts,
  type FormKind,
  type JsonValue,
  newId,
} from '@whombat/core';
import { nextFreeCodeAfter, receiptAccount } from '@whombat/core/finance';
import { and, eq, isNotNull, ne, or } from 'drizzle-orm';
import type { ApplyContext } from '../../commit/types';
import type { Tx } from '../../db/client';
import { financeAccounts, financeBankAccounts, financeLines } from '../../db/schema/index';
import { uniqueOpenRoleAccount } from '../booking/answers';
import type { BookingChart } from '../booking/facts';
import { financeError, publishFinanceChanged } from '../module';
import { receiptRefusal } from './refusals';

type ChartAccount = BookingChart['accounts'][number];

/**
 * The chart's own commands, loaded when a receipt first needs them: they reach the assistant's cards, which reach
 * booking and these receipts again, so a load at start could leave a card undefined for whichever came first.
 */
const chartCommands = () => import('../commands/settings');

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
 * A chart change made here, as every chart change: the business's version goes up, the change is in its history, and
 * the owner's apps (a chart editor open elsewhere among them) read the chart again.
 */
async function chartChanged(
  tx: Tx,
  ctx: ApplyContext,
  adminId: string,
  ownerId: string,
  changed: Record<string, { from: JsonValue; to: JsonValue }>,
  counts: { added: number; changed: number },
): Promise<void> {
  const { recordChartChange } = await chartCommands();
  const updated = await recordChartChange(tx, ctx, adminId, changed);
  await ctx.emit({
    type: 'finance.account_saved',
    kind: 'System',
    text: null,
    where: null,
    payload: { administrationId: adminId, version: updated.version, ...counts },
  });
  publishFinanceChanged(ctx, ownerId, adminId, ['accounts', 'administrations']);
}

const asJson = (a: ChartAccount): JsonValue => ({ name: a.name, type: a.type, role: a.role });

/**
 * Makes sure the chart holds the template's account for what a receipt bought on `day` (the day it is drafted on),
 * adding it (at the next free code when another account holds the code). Returns whether one was added.
 */
export async function ensureReceiptAccount(
  tx: Tx,
  ctx: ApplyContext,
  chart: BookingChart,
  receipt: Pick<FinanceReceiptFacts, 'bought' | 'giftFor'>,
  day: string,
  ownerId: string,
): Promise<boolean> {
  const wanted = receiptAccount(receipt);
  if (!wanted || receiptCostAccount(chart.accounts, receipt, day)) return false;
  await addTemplateAccount(tx, ctx, chart, { ...wanted, type: 'expense', role: null }, ownerId);
  return true;
}

/**
 * Adds a template account the chart doesn't have (at the next free code when another account holds the code), recorded
 * as a chart change. A role another account plays already stays with that account: this one comes in without it.
 */
export async function addTemplateAccount(
  tx: Tx,
  ctx: ApplyContext,
  chart: BookingChart,
  wanted: { code: string; name: string; type: 'asset' | 'expense'; role: AccountRole | null },
  ownerId: string,
): Promise<ChartAccount> {
  const codes = new Set(chart.accounts.map((a) => a.code));
  const code = codes.has(wanted.code) ? nextFreeCodeAfter(wanted.code, codes) : wanted.code;
  const role = wanted.role && chart.accounts.some((a) => a.role === wanted.role) ? null : wanted.role;
  const added = await addAccount(tx, ctx, chart.administration.id, { ...wanted, code, role });
  await chartChanged(
    tx,
    ctx,
    chart.administration.id,
    ownerId,
    { [`accounts.${added.code}`]: { from: null, to: asJson(added) } },
    { added: 1, changed: 0 },
  );
  return added;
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
 * Whether `Kas` can take the cash role as it is, as the chart editor would give it: no bank account books on it (that
 * account stays the bank's or nobody's), nothing with VAT is booked on it (the role takes an account out of the return's
 * purchases), and no closed month shows a booking on it unless a closed month's account may take the role.
 */
async function kasFree(tx: Tx, adminId: string, kas: ChartAccount): Promise<boolean> {
  const accountId = kas.id;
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
  if (vat) return false;
  const { closedMonthLine, mayAssignInClosedMonth } = await chartCommands();
  if (mayAssignInClosedMonth({ before: kas, type: kas.type, role: 'cash' })) return true;
  return (await closedMonthLine(tx, adminId, [accountId])) === null;
}

/**
 * The business's cash box on `day`: the one open account with the `cash` role; else the first answer gives the role to
 * the chart's open asset `1000 Kas` without a role when nothing a role would change is on it, or adds a `Kas` (at the next
 * free code when the code is taken), recorded as a chart change. Gated by this release's own marker: a release the box
 * could go back to must know the role first. A `cash` role that isn't open on that day (closed, or on two accounts) is
 * the owner's to set right.
 */
export async function cashAccount(
  tx: Tx,
  ctx: ApplyContext,
  chart: BookingChart,
  day: string,
  ownerId: string,
): Promise<{ account: ChartAccount; added: boolean }> {
  const held = uniqueOpenRoleAccount(chart.accounts, 'cash', day);
  if (held) return { account: held as ChartAccount, added: false };
  if (chart.accounts.some((a) => a.role === 'cash'))
    throw receiptRefusal('cash_box_closed', { problems: [], missing: ['role:cash'] });
  if (!(await ctx.services.newerAutomations.financeReceiptsReady()))
    throw financeError('not_built', 'Paying from the cash box comes with the next update of this Whombat.');
  const open = (a: ChartAccount) =>
    (a.activeFrom === null || a.activeFrom <= day) && (a.activeUntil === null || a.activeUntil >= day);
  const kas = chart.accounts.find(
    (a) => a.code === CASH.code && a.name === CASH.name && a.type === 'asset' && a.role === null && open(a),
  );
  if (kas && (await kasFree(tx, chart.administration.id, kas))) {
    const [row] = await tx
      .update(financeAccounts)
      .set({ role: 'cash', updatedAt: ctx.now })
      .where(and(eq(financeAccounts.id, kas.id), eq(financeAccounts.adminId, chart.administration.id)))
      .returning();
    if (!row) throw new Error('finance account not updated');
    await chartChanged(
      tx,
      ctx,
      chart.administration.id,
      ownerId,
      { [`accounts.${row.code}`]: { from: { role: null }, to: { role: 'cash' } } },
      { added: 0, changed: 1 },
    );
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
  await chartChanged(
    tx,
    ctx,
    chart.administration.id,
    ownerId,
    { [`accounts.${account.code}`]: { from: null, to: asJson(account) } },
    { added: 1, changed: 0 },
  );
  return { account, added: true };
}
