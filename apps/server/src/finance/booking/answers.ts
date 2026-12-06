/**
 * Quick-answer and own-transfer drafts following the chart (docs/architecture/finance.md):
 * - Checks whether an unedited answer or paired own-transfer draft still fits the business's legal form and chart
 *   (used by live `look`, approval's `checkDraftFits` and when the form or chart changes); a cost answer fits while
 *   the account the owner picked can still take a cost.
 * - Resolves the single open account a role points to on a day (`uniqueOpenRoleAccount`).
 * - Supersedes unedited pending answer/own-transfer drafts that no longer fit, freeing their bank lines back to `new`
 *   and refreshing Bank, Proposals and Inbox.
 */
import type {
  AccountRole,
  AccountType,
  DraftOrigin,
  FinanceDate,
  FinanceLeftBehindBalance,
  FormKind,
} from '@whombat/core';
import { isCostAnswer, isCostAnswerAccount } from '@whombat/core/finance';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { ApplyContext } from '../../commit/types';
import type { Db, Tx } from '../../db/client';
import { financeBankLines, financeLines, financeProposals } from '../../db/schema/index';
import { publishHomeChanged } from '../../home/notify';
import { type PayrollAccount, type PayrollPart, payrollAccount } from '../imports/payroll';
import { publishFinanceChanged } from '../module';
import { exactCents } from '../reports/balances';
import type { ProposalRow } from '../views';
import { isUnedited } from './drafts';

/** Roles whose non-zero posted balance is named when moved off an account. */
export const LEFT_BEHIND_BALANCE_ROLES: ReadonlySet<AccountRole> = new Set([
  'current_account',
  'vat_settlement',
  'transit',
]);

/**
 * Non-zero posted balances left behind on accounts losing `current_account`, `vat_settlement` or `transit`.
 * Shared by `financeUpsertAccounts` and the assistant's `askAccounts` card.
 */
export async function leftBehindAccountBalances(
  db: Db | Tx,
  adminId: string,
  losing: readonly { accountId: string; code: string; name: string; role: AccountRole }[],
): Promise<FinanceLeftBehindBalance[]> {
  if (losing.length === 0) return [];
  const rows = await db
    .select({
      accountId: financeLines.accountId,
      debit: sql<string>`coalesce(sum(${financeLines.debit}), 0)::text`,
      credit: sql<string>`coalesce(sum(${financeLines.credit}), 0)::text`,
    })
    .from(financeLines)
    .where(
      and(
        eq(financeLines.adminId, adminId),
        inArray(
          financeLines.accountId,
          losing.map((l) => l.accountId),
        ),
      ),
    )
    .groupBy(financeLines.accountId);
  const byId = new Map(rows.map((r) => [r.accountId, exactCents(r.debit) - exactCents(r.credit)]));
  const out: FinanceLeftBehindBalance[] = [];
  for (const item of losing) {
    const balance = byId.get(item.accountId) ?? 0;
    if (balance !== 0) {
      out.push({
        role: item.role,
        accountCode: item.code,
        accountName: item.name,
        balance,
      });
    }
  }
  return out;
}

/** Account facts needed to check whether an answer or own-transfer draft still fits the chart. */
export interface AnswerChartAccount extends PayrollAccount {
  type: AccountType;
}

/** Whether `account` is open on `day`. */
export function isAccountOpenOn(
  account: Pick<AnswerChartAccount, 'activeFrom' | 'activeUntil'>,
  day: FinanceDate,
): boolean {
  return (
    (account.activeFrom === null || account.activeFrom <= day) &&
    (account.activeUntil === null || account.activeUntil >= day)
  );
}

/**
 * The unique open account holding `role` on `day`, or null when none or more than one is open.
 * An optional `types` constraint restricts which account types qualify (e.g. asset or liability for `suspense`).
 */
export function uniqueOpenRoleAccount<A extends AnswerChartAccount>(
  accounts: readonly A[],
  role: AccountRole | string,
  day: FinanceDate,
  types?: readonly AccountType[],
): A | null {
  const matches = accounts.filter(
    (a) => a.role === role && isAccountOpenOn(a, day) && (!types || types.includes(a.type)),
  );
  return matches.length === 1 ? (matches[0] as A) : null;
}

/**
 * Whether a draft is an unedited quick-answer or paired own-transfer draft whose target follows the chart. A cost answer
 * (*Receipt lost*, *No receipt for this kind*) books on the account the owner picked, which must stay a cost account.
 */
export function isChartBoundAnswerDraft(draft: Pick<ProposalRow, 'origin' | 'edited' | 'version'>): boolean {
  if (!isUnedited(draft)) return false;
  const kind = draft.origin?.kind;
  return kind === 'answer' || kind === 'own_transfer' || kind === 'item_answer';
}

const PAYROLL_ORIGIN_PART: Record<'net_salary' | 'payroll_tax' | 'pension', PayrollPart> = {
  net_salary: 'net_wages',
  payroll_tax: 'wage_tax',
  pension: 'pension_payable',
};

/**
 * Resolves the counter-account an unedited answer, paired own-transfer or receipt-payment draft expects for
 * `(origin, formKind, day)`.
 * Returns null when the form doesn't allow the answer or the role doesn't lead to exactly one open account.
 */
export function expectedAnswerAccountCode(
  origin: DraftOrigin,
  formKind: FormKind | null,
  accounts: readonly AnswerChartAccount[],
  day: FinanceDate,
): string | null {
  if (origin.kind === 'own_transfer') {
    return uniqueOpenRoleAccount(accounts, 'transit', day)?.code ?? null;
  }
  // How a receipt was paid: the owner's own money by the business's form, or the cash box.
  if (origin.kind === 'item_answer') {
    if (origin.answer === 'cash') return uniqueOpenRoleAccount(accounts, 'cash', day)?.code ?? null;
    if (formKind === 'bv') return uniqueOpenRoleAccount(accounts, 'current_account', day)?.code ?? null;
    if (formKind === 'eenmanszaak')
      return uniqueOpenRoleAccount(accounts, 'private_deposits', day)?.code ?? null;
    return null;
  }
  if (origin.kind !== 'answer') return null;
  switch (origin.answer) {
    case 'own_transfer':
      return uniqueOpenRoleAccount(accounts, 'transit', day)?.code ?? null;
    case 'vat':
      return uniqueOpenRoleAccount(accounts, 'vat_settlement', day)?.code ?? null;
    case 'vpb':
      if (formKind !== 'bv') return null;
      return uniqueOpenRoleAccount(accounts, 'vpb_payable', day)?.code ?? null;
    case 'current_account':
      if (formKind !== 'bv') return null;
      return uniqueOpenRoleAccount(accounts, 'current_account', day)?.code ?? null;
    case 'money_to_you':
      if (formKind !== 'eenmanszaak') return null;
      return uniqueOpenRoleAccount(accounts, 'private_withdrawals', day)?.code ?? null;
    case 'money_from_you':
      if (formKind !== 'eenmanszaak') return null;
      return uniqueOpenRoleAccount(accounts, 'private_deposits', day)?.code ?? null;
    case 'for_accountant':
    case 'decide_later':
      return uniqueOpenRoleAccount(accounts, 'suspense', day, ['asset', 'liability'])?.code ?? null;
    case 'receipt_lost':
    case 'no_receipt_kind':
    case 'supplier_refund':
      return null;
    case 'customer_paid':
      // A rate the owner named books turnover and VAT, checked line by line; without one it waits on suspense.
      return origin.vatRate === 'unknown'
        ? (uniqueOpenRoleAccount(accounts, 'suspense', day, ['asset', 'liability'])?.code ?? null)
        : null;
    case 'payroll': {
      const part = origin.payroll?.part;
      if (!part) return null;
      const mapped = PAYROLL_ORIGIN_PART[part];
      const resolved = payrollAccount(mapped, accounts, day);
      if (!resolved?.placed || resolved.account.type !== 'liability') return null;
      // When the chart carries multiple open accounts for a payroll role, refuse rather than guess.
      if (resolved.account.role) {
        const openSameRole = accounts.filter(
          (a) => a.role === resolved.account.role && isAccountOpenOn(a, day),
        );
        if (openSameRole.length !== 1) return null;
      }
      return resolved.account.code;
    }
  }
}

/**
 * Whether an unedited quick-answer or paired own-transfer draft still fits `(formKind, accounts)`.
 * Non-answer drafts and edited drafts (the owner's own work) always return true here.
 */
export function answerDraftStillFits(
  draft: Pick<ProposalRow, 'origin' | 'edited' | 'version' | 'entryDate' | 'lines'>,
  formKind: FormKind | null,
  accounts: readonly AnswerChartAccount[],
): boolean {
  if (!isChartBoundAnswerDraft(draft) || !draft.origin) return true;
  if (
    draft.origin.kind === 'answer' &&
    draft.origin.answer === 'customer_paid' &&
    draft.origin.vatRate !== 'unknown'
  ) {
    return customerPaidStillFits(draft, accounts);
  }
  // A supplier's refund goes back on the cost the owner picked, as a cost answer does.
  if (
    draft.origin.kind === 'answer' &&
    (isCostAnswer(draft.origin.answer) || draft.origin.answer === 'supplier_refund')
  ) {
    // The owner's pick follows no role, but a chart change must not leave a cost on a balance account.
    const counter = draft.lines.filter((l) => l.bankLineId === null);
    const account =
      counter.length === 1 ? accounts.find((a) => a.code === counter[0]?.accountCode) : undefined;
    return (
      account?.type !== undefined && isCostAnswerAccount({ ...account, type: account.type }, draft.entryDate)
    );
  }
  const expected = expectedAnswerAccountCode(draft.origin, formKind, accounts, draft.entryDate);
  if (!expected) return false;
  // A receipt's payment has no bank line: its counter-line is the one not on the receipt's item.
  const counterLines = draft.lines.filter((l) =>
    draft.origin?.kind === 'item_answer' ? l.itemRef === null : l.bankLineId === null,
  );
  if (counterLines.length === 1) return counterLines[0]?.accountCode === expected;
  // A payroll-tax answer up to €1 above its room carries a second counter-line on the open `rounding` account.
  if (
    counterLines.length === 2 &&
    draft.origin.kind === 'answer' &&
    draft.origin.answer === 'payroll' &&
    draft.origin.payroll?.part === 'payroll_tax'
  ) {
    const rounding = uniqueOpenRoleAccount(accounts, 'rounding', draft.entryDate);
    if (!rounding) return false;
    const taxLine = counterLines.find((l) => l.accountCode === expected);
    const roundLine = counterLines.find((l) => l.accountCode === rounding.code);
    return Boolean(
      taxLine && roundLine && roundLine.debit > 0 && roundLine.debit <= 100 && roundLine.credit === 0,
    );
  }
  return false;
}

/**
 * Whether a customer's payment booked at a rate still fits the chart: its turnover on an open turnover account without
 * a role, its VAT (when there is any) on the one open VAT payable account.
 */
function customerPaidStillFits(
  draft: Pick<ProposalRow, 'entryDate' | 'lines'>,
  accounts: readonly AnswerChartAccount[],
): boolean {
  const counter = draft.lines.filter((l) => l.bankLineId === null);
  const vat = uniqueOpenRoleAccount(accounts, 'vat_payable', draft.entryDate);
  return (
    counter.length > 0 &&
    counter.every((l) => {
      const account = accounts.find((a) => a.code === l.accountCode);
      if (!account || !isAccountOpenOn(account, draft.entryDate)) return false;
      if (account.type === 'revenue' && account.role === null) return true;
      return vat !== null && account.code === vat.code;
    })
  );
}

/**
 * Finds pending unedited answer / own-transfer drafts of `adminId` that would no longer fit `(nextFormKind,
 * nextAccounts)`. Pure read: used both by assistant cards (to report the count and carry it in facts) and before
 * superseding them inside a settings command.
 */
export async function unfittingAnswerDrafts(
  db: Db | Tx,
  adminId: string,
  nextFormKind: FormKind | null,
  nextAccounts: readonly AnswerChartAccount[],
): Promise<Pick<ProposalRow, 'id' | 'bankLineId'>[]> {
  const pending = await db
    .select({
      id: financeProposals.id,
      bankLineId: financeProposals.bankLineId,
      origin: financeProposals.origin,
      edited: financeProposals.edited,
      version: financeProposals.version,
      entryDate: financeProposals.entryDate,
      lines: financeProposals.lines,
    })
    .from(financeProposals)
    .where(
      and(eq(financeProposals.adminId, adminId), inArray(financeProposals.status, ['draft', 'approved'])),
    );
  return pending
    .filter((d) => !answerDraftStillFits(d, nextFormKind, nextAccounts))
    .map((d) => ({ id: d.id, bankLineId: d.bankLineId }));
}

/**
 * Supersedes every pending unedited answer / own-transfer draft that no longer fits `(nextFormKind, nextAccounts)`,
 * freeing its bank line back to `new` (as rejecting does) and refreshing Bank, Proposals and Inbox. Returns how many
 * drafts were freed.
 */
export async function supersedeUnfittingAnswerDrafts(
  tx: Tx,
  ctx: ApplyContext,
  adminId: string,
  ownerId: string,
  nextFormKind: FormKind | null,
  nextAccounts: readonly AnswerChartAccount[],
): Promise<number> {
  const unfitting = await unfittingAnswerDrafts(tx, adminId, nextFormKind, nextAccounts);
  if (unfitting.length === 0) return 0;
  const ids = unfitting.map((d) => d.id);
  await tx
    .update(financeProposals)
    .set({
      status: 'superseded',
      version: sql`${financeProposals.version} + 1`,
      approvedSnapshot: null,
      approvedAt: null,
      approvedBy: null,
      decisionRef: null,
      updatedAt: ctx.now,
    })
    .where(inArray(financeProposals.id, ids));
  for (const d of unfitting) {
    if (!d.bankLineId) continue;
    await tx
      .update(financeBankLines)
      .set({ status: 'new', proposalId: null, waitingSince: ctx.now, updatedAt: ctx.now })
      .where(and(eq(financeBankLines.id, d.bankLineId), eq(financeBankLines.proposalId, d.id)));
  }
  publishFinanceChanged(ctx, ownerId, adminId, ['bank', 'proposals']);
  publishHomeChanged(ctx, [ownerId], ['needsYou']);
  return unfitting.length;
}
