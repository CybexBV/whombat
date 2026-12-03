/**
 * Payroll quick-answer account lookup, room bounds, period tracking and approval checks (docs/architecture/finance.md,
 * release C1):
 * - Resolves each payroll part (`net_salary`, `payroll_tax`, `pension`) through `payrollAccount`, accepting only
 *   `placed` liability accounts with no ambiguous duplicate open role;
 * - Checks whether a business has recent payroll (at least one posted non-reversed, non-opening credit to any payroll
 *   liability in the last 13 months) so *Payroll* is never offered to businesses that don't book payroll runs in Finance;
 * - Computes posted room `min(through monthEnd + 7 days, all dates)`, tap room (less other pending drafts), optional
 *   €1 rounding on `payroll_tax` when an open `rounding` account exists, and disabled reasons (`Book the payroll run
 *   first` vs `This is more than the payroll still owes`);
 * - Enforces the posted-balance bound at approval (`checkPayrollBoundForApproval`, exempting owner hand work while
 *   keeping the bound on assistant-edited drafts);
 * - Evaluates live `look` reasons for pending payroll drafts (`payroll_exceeds_balance` refusal,
 *   `payroll_another_draft_first`, `payroll_period_paid`, `payroll_period_exceeds`) including FIFO allocation of
 *   unlabelled hand-booked settlements.
 */
import type {
  PayrollPart as AnswerPayrollPart,
  DraftLookReason,
  FinanceDate,
  PayrollPartOption,
  PeriodKey,
} from '@whombat/core';
import {
  addDays,
  addMonths,
  defaultPayrollPeriod,
  monthOf,
  payrollMonthChoices,
  payrollMonthRange,
  periodRange,
} from '@whombat/core/finance';
import { and, asc, eq, gte, inArray, isNull, sql } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import {
  financeAccounts,
  financeEntries,
  financeLines,
  financePayrollRuns,
  financePeriods,
  financePostings,
  financeProposals,
} from '../../db/schema/index';
import { type PayrollPart as ImportPayrollPart, payrollAccount } from '../imports/payroll';
import { financeError } from '../module';
import { exactCents } from '../reports/balances';
import type { ProposalRow } from '../views';
import { type AnswerChartAccount, isAccountOpenOn, uniqueOpenRoleAccount } from './answers';
import { isHandWork } from './drafts';
import type { LookDraft } from './look-types';
import { draftDateCanPost, PENDING_PROPOSAL_STATUSES } from './reservations';

type Reader = Db | Tx;

export const ALL_PAYROLL_PARTS: readonly AnswerPayrollPart[] = ['net_salary', 'payroll_tax', 'pension'];

const IMPORT_PART: Record<AnswerPayrollPart, ImportPayrollPart> = {
  net_salary: 'net_wages',
  payroll_tax: 'wage_tax',
  pension: 'pension_payable',
};

/** €1 rounding tolerance (in cents) allowed on whole-euro `payroll_tax` payments when an open `rounding` account exists. */
export const PAYROLL_TAX_ROUNDING_MAX_CENTS = 100;

export interface PayrollChartAccount extends AnswerChartAccount {
  id: string;
}

/**
 * Resolves the unique open liability account for `part` on `day` using the payroll import's own lookup (`payrollAccount`).
 * Never returns its suspense fallback, a non-liability account, or an ambiguous duplicate open role.
 */
export function resolvePayrollLiabilityAccount<A extends AnswerChartAccount>(
  part: AnswerPayrollPart,
  accounts: readonly A[],
  day: FinanceDate,
): A | null {
  const resolved = payrollAccount(IMPORT_PART[part], accounts, day);
  if (!resolved?.placed || resolved.account.type !== 'liability') return null;
  if (resolved.account.role) {
    const sameRole = accounts.filter((a) => a.role === resolved.account.role && isAccountOpenOn(a, day));
    if (sameRole.length !== 1) return null;
  }
  return resolved.account;
}

/** Collects every account id in `accounts` that serves as a payroll liability (by role or template 1760/1770). */
export function payrollLiabilityAccountIds(
  accounts: readonly PayrollChartAccount[],
  day: FinanceDate,
): string[] {
  const ids = new Set<string>();
  for (const part of ALL_PAYROLL_PARTS) {
    const acc = resolvePayrollLiabilityAccount(part, accounts, day);
    if (acc) ids.add(acc.id);
  }
  return [...ids];
}

/** SQL condition matching entries that are NOT imported opening balances (nor reversals of one). */
export const NOT_IMPORTED_OPENING_SQL = sql`not (${financeEntries.kind} = 'opening' and (${financeEntries.importId} is not null or exists (
  select 1 from finance_entries brought where brought.id = ${financeEntries.reversesEntryId}
    and brought.import_id is not null)))`;

/** SQL condition matching entries that have not been reversed by another entry. */
export const NOT_REVERSED_ENTRY_SQL = sql`not exists (
  select 1 from finance_entries rev where rev.reverses_entry_id = ${financeEntries.id})`;

/**
 * Whether `adminId` has at least one posted non-reversed, non-reversal, non-opening-import entry crediting a payroll
 * liability account within the 13 months ending on `refDate`.
 */
export async function hasRecentPayroll(
  db: Reader,
  adminId: string,
  refDate: FinanceDate,
  accounts: readonly PayrollChartAccount[],
): Promise<boolean> {
  const ids = payrollLiabilityAccountIds(accounts, refDate);
  if (ids.length === 0) return false;
  const targetMonth = addMonths(monthOf(refDate), -13);
  const { to: monthEnd } = periodRange(targetMonth);
  const dayNum = Math.min(Number(refDate.slice(8, 10)), Number(monthEnd.slice(8, 10)));
  const earliest = `${targetMonth}-${String(dayNum).padStart(2, '0')}`;
  const [found] = await db
    .select({ id: financeLines.id })
    .from(financeLines)
    .innerJoin(financeEntries, eq(financeEntries.id, financeLines.entryId))
    .where(
      and(
        eq(financeLines.adminId, adminId),
        inArray(financeLines.accountId, ids),
        sql`${financeLines.credit} > 0`,
        gte(financeEntries.entryDate, earliest),
        isNull(financeEntries.reversesEntryId),
        NOT_REVERSED_ENTRY_SQL,
        NOT_IMPORTED_OPENING_SQL,
      ),
    )
    .limit(1);
  return Boolean(found);
}

/** Cutoff date (7 days after the end of `day`'s month) used to bound a payroll liability's posted room. */
export function payrollCutoffDate(day: FinanceDate): FinanceDate {
  return addDays(periodRange(monthOf(day)).to, 7);
}

/** Posted room on one payroll liability account: `min(credit - debit through cutoff, credit - debit all dates)`, >= 0. */
export async function postedPayrollRoomForAccount(
  db: Reader,
  adminId: string,
  accountId: string,
  day: FinanceDate,
): Promise<{ postedThroughCutoff: number; postedAllDates: number; postedRoom: number }> {
  const cutoff = payrollCutoffDate(day);
  const [row] = await db
    .select({
      throughCutoff: sql<string>`coalesce(sum(case when ${financeEntries.entryDate} <= ${cutoff} then ${financeLines.credit} - ${financeLines.debit} else 0 end), 0)::text`,
      allDates: sql<string>`coalesce(sum(${financeLines.credit} - ${financeLines.debit}), 0)::text`,
    })
    .from(financeLines)
    .innerJoin(financeEntries, eq(financeEntries.id, financeLines.entryId))
    .where(and(eq(financeLines.adminId, adminId), eq(financeLines.accountId, accountId)));
  const postedThroughCutoff = exactCents(row?.throughCutoff ?? '0');
  const postedAllDates = exactCents(row?.allDates ?? '0');
  return {
    postedThroughCutoff,
    postedAllDates,
    postedRoom: Math.max(0, Math.min(postedThroughCutoff, postedAllDates)),
  };
}

/** Net debit (`sum(debit - credit)`) that `lines` place on `accountCode`. */
export function netAccountDebit(
  lines: readonly { accountCode: string; debit: number; credit: number }[],
  accountCode: string,
): number {
  let sum = 0;
  for (const l of lines) {
    if (l.accountCode === accountCode) sum += l.debit - l.credit;
  }
  return sum;
}

/**
 * Approval check for payroll answer drafts (under the write lock in `checkDraftFits`):
 * - Applies to `origin.kind === 'answer' && origin.answer === 'payroll'` EXCEPT owner hand work (`isHandWork`).
 * - Assistant-edited drafts are not hand work and keep the bound.
 * - Checks only posted balances against the draft's own debit to the part's liability account (so a draft edited onto
 *   another account has `draftDebit <= 0` and nothing to bound; a `payroll_tax` draft with €1 rounding checks only its
 *   debit on `wage_tax_payable`).
 */
export async function checkPayrollBoundForApproval(db: Reader, row: ProposalRow): Promise<void> {
  if (row.origin?.kind !== 'answer' || row.origin.answer !== 'payroll') return;
  if (isHandWork(row)) return;
  const part = row.origin.payroll?.part;
  if (!part) throw financeError('draft_outdated', 'This payroll draft no longer fits: choose again.');

  const accounts = await db
    .select({
      id: financeAccounts.id,
      code: financeAccounts.code,
      name: financeAccounts.name,
      type: financeAccounts.type,
      role: financeAccounts.role,
      activeFrom: financeAccounts.activeFrom,
      activeUntil: financeAccounts.activeUntil,
    })
    .from(financeAccounts)
    .where(eq(financeAccounts.adminId, row.adminId));

  const target = resolvePayrollLiabilityAccount(part, accounts, row.entryDate);
  if (!target) {
    // If the draft still debits nothing on a payroll account, an edited draft onto another account isn't blocked.
    if (row.edited) return;
    throw financeError('draft_outdated', 'This payroll draft no longer fits: choose again.', {
      reason: 'payroll_exceeds_balance',
    });
  }

  const draftDebit = netAccountDebit(row.lines, target.code);
  if (draftDebit <= 0) return;

  const { postedRoom } = await postedPayrollRoomForAccount(db, row.adminId, target.id, row.entryDate);
  if (draftDebit > postedRoom) {
    throw financeError(
      'draft_outdated',
      'This draft no longer fits: the payroll liability balance no longer covers it.',
      { reason: 'payroll_exceeds_balance' },
    );
  }
}

/** Date window where a posted/draft payroll run is expected for a payment on `bookingDate`. */
function payrollRunWindow(
  bookingDate: FinanceDate,
  part: AnswerPayrollPart,
): { from: FinanceDate; to: FinanceDate } {
  const lineMonth = monthOf(bookingDate);
  if (part === 'net_salary') {
    const r = periodRange(lineMonth);
    return { from: r.from, to: addDays(r.to, 7) };
  }
  const prev = periodRange(addMonths(lineMonth, -1));
  const cur = periodRange(lineMonth);
  return { from: prev.from, to: cur.to };
}

/**
 * Evaluates all three payroll parts for a bank line (used by both `finance.bankAnswers` and `financeBankAnswer`).
 * Excludes any pending draft on `exceptBankLineId` (the replaceable draft on this line itself).
 */
export async function readPayrollPartOptions(
  db: Reader,
  burrowId: string,
  admin: { id: string; startDate: FinanceDate },
  accounts: readonly PayrollChartAccount[],
  line: { id: string; bookingDate: FinanceDate; amount: number },
): Promise<{
  parts: PayrollPartOption[];
  matchedPart: AnswerPayrollPart | null;
  roundingAccountCode: string | null;
}> {
  const absAmount = Math.abs(line.amount);
  const cutoff = payrollCutoffDate(line.bookingDate);
  const roundingAccount = uniqueOpenRoleAccount(accounts, 'rounding', line.bookingDate);

  const accountByPart = new Map<AnswerPayrollPart, PayrollChartAccount | null>();
  const targetIds: string[] = [];
  for (const part of ALL_PAYROLL_PARTS) {
    const acc = resolvePayrollLiabilityAccount(part, accounts, line.bookingDate);
    accountByPart.set(part, acc);
    if (acc && !targetIds.includes(acc.id)) targetIds.push(acc.id);
  }

  if (targetIds.length === 0) {
    return {
      parts: ALL_PAYROLL_PARTS.map((part) => ({
        part,
        accountCode: null,
        accountName: null,
        room: 0,
        roundingAllowed: false,
        canTap: false,
        disabledReason: 'no_account',
        draftRunPeriod: null,
        defaultPeriod: defaultPayrollPeriod(line.bookingDate, part),
        periods: payrollMonthChoices(line.bookingDate),
        matched: false,
      })),
      matchedPart: null,
      roundingAccountCode: roundingAccount?.code ?? null,
    };
  }

  const [postedRows, pendingDrafts, closedPeriodRows, draftPayrollRunRows] = await Promise.all([
    db
      .select({
        accountId: financeLines.accountId,
        entryId: financeEntries.id,
        entryDate: financeEntries.entryDate,
        kind: financeEntries.kind,
        importId: financeEntries.importId,
        reversesEntryId: financeEntries.reversesEntryId,
        debit: financeLines.debit,
        credit: financeLines.credit,
        isReversed: sql<boolean>`exists (select 1 from finance_entries rev where rev.reverses_entry_id = ${financeEntries.id})`,
        reversesImportedOpening: sql<boolean>`exists (select 1 from finance_entries brought where brought.id = ${financeEntries.reversesEntryId} and brought.kind = 'opening' and brought.import_id is not null)`,
      })
      .from(financeLines)
      .innerJoin(financeEntries, eq(financeEntries.id, financeLines.entryId))
      .where(and(eq(financeLines.adminId, admin.id), inArray(financeLines.accountId, targetIds))),
    db
      .select({
        id: financeProposals.id,
        bankLineId: financeProposals.bankLineId,
        kind: financeProposals.kind,
        entryDate: financeProposals.entryDate,
        lines: financeProposals.lines,
      })
      .from(financeProposals)
      .where(
        and(
          eq(financeProposals.burrowId, burrowId),
          eq(financeProposals.adminId, admin.id),
          inArray(financeProposals.status, [...PENDING_PROPOSAL_STATUSES]),
        ),
      ),
    db
      .select({ startsOn: financePeriods.startsOn, endsOn: financePeriods.endsOn })
      .from(financePeriods)
      .where(and(eq(financePeriods.adminId, admin.id), eq(financePeriods.status, 'closed'))),
    db
      .select({
        proposalId: financePayrollRuns.proposalId,
        periodKey: financePayrollRuns.periodKey,
      })
      .from(financePayrollRuns)
      .where(eq(financePayrollRuns.adminId, admin.id)),
  ]);

  const runPeriodByProposal = new Map<string, string>();
  for (const r of draftPayrollRunRows) {
    if (r.proposalId) runPeriodByProposal.set(r.proposalId, r.periodKey);
  }
  const closedSet = closedPeriodRows.map((p) => ({
    adminId: admin.id,
    startsOn: p.startsOn,
    endsOn: p.endsOn,
  }));

  let matchedPart: AnswerPayrollPart | null = null;
  const parts: PayrollPartOption[] = [];

  for (const part of ALL_PAYROLL_PARTS) {
    const acc = accountByPart.get(part) ?? null;
    const defaultPeriod = defaultPayrollPeriod(line.bookingDate, part);
    const periods = payrollMonthChoices(line.bookingDate);
    if (!acc) {
      parts.push({
        part,
        accountCode: null,
        accountName: null,
        room: 0,
        roundingAllowed: false,
        canTap: false,
        disabledReason: 'no_account',
        draftRunPeriod: null,
        defaultPeriod,
        periods,
        matched: false,
      });
      continue;
    }

    let postedThroughCutoff = 0;
    let postedAllDates = 0;
    let hasRunInWindow = false;
    let hasOpeningCredit = false;
    const win = payrollRunWindow(line.bookingDate, part);

    for (const r of postedRows) {
      if (r.accountId !== acc.id) continue;
      const delta = r.credit - r.debit;
      postedAllDates += delta;
      if (r.entryDate <= cutoff) postedThroughCutoff += delta;

      const isImportedOpening = r.kind === 'opening' && (r.importId !== null || r.reversesImportedOpening);
      if (isImportedOpening && !r.isReversed && r.reversesEntryId === null && r.credit > 0) {
        hasOpeningCredit = true;
      }
      if (
        !isImportedOpening &&
        !r.isReversed &&
        r.reversesEntryId === null &&
        r.credit > 0 &&
        r.entryDate >= win.from &&
        r.entryDate <= win.to
      ) {
        hasRunInWindow = true;
      }
    }

    let pendingThroughCutoff = 0;
    let pendingAllDates = 0;
    let draftRunPeriod: PeriodKey | null = null;

    for (const d of pendingDrafts) {
      if (d.bankLineId === line.id) continue;
      const netDebit = netAccountDebit(d.lines, acc.code);
      if (netDebit > 0 && draftDateCanPost(d.entryDate, admin.startDate, closedSet)) {
        pendingAllDates += netDebit;
        if (d.entryDate <= cutoff) pendingThroughCutoff += netDebit;
      }
      if (netDebit < 0 && d.entryDate >= win.from && d.entryDate <= win.to && !draftRunPeriod) {
        draftRunPeriod = (runPeriodByProposal.get(d.id) ?? monthOf(d.entryDate)) as PeriodKey;
      }
    }

    const tapRoom = Math.max(
      0,
      Math.min(postedThroughCutoff - pendingThroughCutoff, postedAllDates - pendingAllDates),
    );
    const roundingAllowed = part === 'payroll_tax' && roundingAccount !== null;
    const fitsExact = absAmount > 0 && absAmount <= tapRoom;
    const fitsWithRounding =
      roundingAllowed &&
      tapRoom > 0 &&
      absAmount > tapRoom &&
      absAmount - tapRoom <= PAYROLL_TAX_ROUNDING_MAX_CENTS;
    const canTap = fitsExact || fitsWithRounding;

    let disabledReason: PayrollPartOption['disabledReason'] = null;
    if (!canTap) {
      if (hasRunInWindow || (tapRoom > 0 && hasOpeningCredit)) {
        disabledReason = 'exceeds_room';
      } else if (draftRunPeriod) {
        disabledReason = 'run_draft';
      } else {
        disabledReason = 'no_run';
      }
    }

    // Room match puts *Payroll* first: exact room match, or for payroll tax that room rounded down to whole euros.
    const wholeEuroDown = Math.floor(tapRoom / 100) * 100;
    const matched =
      canTap &&
      tapRoom > 0 &&
      (absAmount === tapRoom ||
        (part === 'payroll_tax' && wholeEuroDown > 0 && absAmount === wholeEuroDown) ||
        (part === 'payroll_tax' &&
          roundingAllowed &&
          absAmount === Math.ceil(tapRoom / 100) * 100 &&
          absAmount - tapRoom <= PAYROLL_TAX_ROUNDING_MAX_CENTS));

    if (matched && !matchedPart) matchedPart = part;

    parts.push({
      part,
      accountCode: acc.code,
      accountName: acc.name,
      room: tapRoom,
      roundingAllowed,
      canTap,
      disabledReason,
      draftRunPeriod: disabledReason === 'run_draft' ? draftRunPeriod : null,
      defaultPeriod,
      periods,
      matched,
    });
  }

  return { parts, matchedPart, roundingAccountCode: roundingAccount?.code ?? null };
}

// ---------------------------------------------------------------------------------------------------------------
// Batched live `look` facts and pure evaluation for pending payroll answer drafts
// ---------------------------------------------------------------------------------------------------------------

export interface PayrollLookAccountData {
  adminId: string;
  accountId: string;
  accountCode: string;
  part: AnswerPayrollPart;
  /** All posted lines on this account, ordered by entryDate ASC, entryNumber ASC. */
  postedLines: readonly {
    entryId: string;
    entryDate: FinanceDate;
    entryNumber: number;
    kind: string;
    importId: string | null;
    reversesEntryId: string | null;
    isReversed: boolean;
    reversesImportedOpening: boolean;
    debit: number;
    credit: number;
    proposalOrigin: ProposalRow['origin'];
    payrollRunPeriod: string | null;
  }[];
  /** Pending drafts (that can post) debiting this account, ordered oldest-first (`createdAt ASC, id ASC`). */
  pendingDebits: readonly {
    proposalId: string;
    entryDate: FinanceDate;
    debit: number;
    origin: ProposalRow['origin'];
  }[];
}

export interface PayrollLookSnapshot {
  /** Keyed by `${adminId}\0${part}\0${day}` or looked up via `byAdminPartAccount` + chart. */
  byAdminAccount: ReadonlyMap<string, PayrollLookAccountData>;
  startDateByAdmin: ReadonlyMap<string, FinanceDate>;
}

/** Loads batched payroll look data for all administrations that have at least one pending `payroll` answer draft. */
export async function loadPayrollLookSnapshot(
  db: Reader,
  burrowId: string,
  drafts: readonly LookDraft[],
  accountsByAdmin: ReadonlyMap<string, readonly PayrollChartAccount[]>,
  startDateByAdmin: ReadonlyMap<string, FinanceDate>,
  closedPeriods: readonly { adminId: string; startsOn: string; endsOn: string }[],
): Promise<PayrollLookSnapshot | undefined> {
  const payrollDrafts = drafts.filter((d) => d.origin?.kind === 'answer' && d.origin.answer === 'payroll');
  if (payrollDrafts.length === 0) return undefined;

  const neededByAdmin = new Map<
    string,
    Map<string, { account: PayrollChartAccount; part: AnswerPayrollPart }>
  >();
  for (const d of payrollDrafts) {
    const part = d.origin?.kind === 'answer' ? d.origin.payroll?.part : undefined;
    if (!part) continue;
    const chart = accountsByAdmin.get(d.adminId) ?? [];
    const acc = resolvePayrollLiabilityAccount(part, chart, d.entryDate);
    if (!acc) continue;
    const m = neededByAdmin.get(d.adminId) ?? new Map();
    m.set(acc.id, { account: acc, part });
    neededByAdmin.set(d.adminId, m);
  }
  if (neededByAdmin.size === 0) return { byAdminAccount: new Map(), startDateByAdmin };

  const adminIds = [...neededByAdmin.keys()];
  const accountIds = [...neededByAdmin.values()].flatMap((m) => [...m.keys()]);

  const [postedRows, pendingRows, runRows] = await Promise.all([
    db
      .select({
        adminId: financeLines.adminId,
        accountId: financeLines.accountId,
        entryId: financeEntries.id,
        entryDate: financeEntries.entryDate,
        entryNumber: financeEntries.number,
        kind: financeEntries.kind,
        importId: financeEntries.importId,
        reversesEntryId: financeEntries.reversesEntryId,
        debit: financeLines.debit,
        credit: financeLines.credit,
        proposalId: financePostings.proposalId,
        proposalOrigin: financeProposals.origin,
        isReversed: sql<boolean>`exists (select 1 from finance_entries rev where rev.reverses_entry_id = ${financeEntries.id})`,
        reversesImportedOpening: sql<boolean>`exists (select 1 from finance_entries brought where brought.id = ${financeEntries.reversesEntryId} and brought.kind = 'opening' and brought.import_id is not null)`,
      })
      .from(financeLines)
      .innerJoin(financeEntries, eq(financeEntries.id, financeLines.entryId))
      .leftJoin(financePostings, eq(financePostings.id, financeEntries.postingId))
      .leftJoin(financeProposals, eq(financeProposals.id, financePostings.proposalId))
      .where(and(inArray(financeLines.adminId, adminIds), inArray(financeLines.accountId, accountIds)))
      .orderBy(asc(financeEntries.entryDate), asc(financeEntries.number)),
    db
      .select({
        id: financeProposals.id,
        adminId: financeProposals.adminId,
        entryDate: financeProposals.entryDate,
        lines: financeProposals.lines,
        origin: financeProposals.origin,
        createdAt: financeProposals.createdAt,
      })
      .from(financeProposals)
      .where(
        and(
          eq(financeProposals.burrowId, burrowId),
          inArray(financeProposals.adminId, adminIds),
          inArray(financeProposals.status, [...PENDING_PROPOSAL_STATUSES]),
        ),
      )
      .orderBy(asc(financeProposals.createdAt), asc(financeProposals.id)),
    db
      .select({
        proposalId: financePayrollRuns.proposalId,
        periodKey: financePayrollRuns.periodKey,
      })
      .from(financePayrollRuns)
      .where(inArray(financePayrollRuns.adminId, adminIds)),
  ]);

  const runPeriodByProposal = new Map<string, string>();
  for (const r of runRows) {
    if (r.proposalId) runPeriodByProposal.set(r.proposalId, r.periodKey);
  }

  const byAdminAccount = new Map<string, PayrollLookAccountData>();
  for (const [adminId, accMap] of neededByAdmin) {
    for (const [accountId, { account, part }] of accMap) {
      const postedLines = postedRows
        .filter((r) => r.adminId === adminId && r.accountId === accountId)
        .map((r) => ({
          entryId: r.entryId,
          entryDate: r.entryDate,
          entryNumber: r.entryNumber,
          kind: r.kind,
          importId: r.importId,
          reversesEntryId: r.reversesEntryId,
          isReversed: Boolean(r.isReversed),
          reversesImportedOpening: Boolean(r.reversesImportedOpening),
          debit: r.debit,
          credit: r.credit,
          proposalOrigin: r.proposalOrigin ?? null,
          payrollRunPeriod: r.proposalId ? (runPeriodByProposal.get(r.proposalId) ?? null) : null,
        }));

      const adminClosed = closedPeriods.filter((c) => c.adminId === adminId);
      const adminStart = startDateByAdmin.get(adminId);
      const pendingDebits: Array<PayrollLookAccountData['pendingDebits'][number]> = [];
      for (const p of pendingRows) {
        if (p.adminId !== adminId) continue;
        if (!draftDateCanPost(p.entryDate, adminStart, adminClosed)) continue;
        const debit = netAccountDebit(p.lines, account.code);
        if (debit > 0) {
          pendingDebits.push({
            proposalId: p.id,
            entryDate: p.entryDate,
            debit,
            origin: p.origin,
          });
        }
      }

      byAdminAccount.set(`${adminId}\0${accountId}`, {
        adminId,
        accountId,
        accountCode: account.code,
        part,
        postedLines,
        pendingDebits,
      });
    }
  }

  return { byAdminAccount, startDateByAdmin };
}

/**
 * Pure evaluation of a payroll answer draft's room bound and per-period check.
 * Returns refusal reasons (`payroll_exceeds_balance` when posted room < draftDebit) and non-refusal notes
 * (`payroll_another_draft_first`, `payroll_period_paid`, `payroll_period_exceeds`).
 */
export function evaluatePayrollDraftLook(
  draft: LookDraft,
  accounts: readonly PayrollChartAccount[],
  baseCurrency: string,
  snap: PayrollLookSnapshot,
): { refusals: DraftLookReason[]; notes: DraftLookReason[] } {
  const refusals: DraftLookReason[] = [];
  const notes: DraftLookReason[] = [];
  if (draft.origin?.kind !== 'answer' || draft.origin.answer !== 'payroll') return { refusals, notes };
  const payrollOrigin = draft.origin.payroll;
  if (!payrollOrigin) return { refusals, notes };

  const target = resolvePayrollLiabilityAccount(payrollOrigin.part, accounts, draft.entryDate);
  if (!target) return { refusals, notes };

  const data = snap.byAdminAccount.get(`${draft.adminId}\0${target.id}`);
  if (!data) return { refusals, notes };

  const draftDebit = netAccountDebit(draft.lines, target.code);
  if (draftDebit <= 0) return { refusals, notes };

  const cutoff = payrollCutoffDate(draft.entryDate);
  let postedThroughCutoff = 0;
  let postedAllDates = 0;
  for (const r of data.postedLines) {
    const delta = r.credit - r.debit;
    postedAllDates += delta;
    if (r.entryDate <= cutoff) postedThroughCutoff += delta;
  }
  const postedRoom = Math.max(0, Math.min(postedThroughCutoff, postedAllDates));

  const handWork = isHandWork(draft);
  if (!handWork && draftDebit > postedRoom) {
    refusals.push({
      code: 'payroll_exceeds_balance',
      part: payrollOrigin.part,
      room: postedRoom,
      currency: baseCurrency,
    });
  } else {
    // Check oldest-first pending reservations: if an earlier pending draft leaves this one short, note it (not a refusal).
    let earlierThroughCutoff = 0;
    let earlierAllDates = 0;
    let firstBlocker: { proposalId: string; entryDate: FinanceDate } | null = null;
    for (const p of data.pendingDebits) {
      if (p.proposalId === draft.id) break;
      earlierAllDates += p.debit;
      if (p.entryDate <= cutoff) earlierThroughCutoff += p.debit;
      const roomNow = Math.max(
        0,
        Math.min(postedThroughCutoff - earlierThroughCutoff, postedAllDates - earlierAllDates),
      );
      if (draftDebit > roomNow && !firstBlocker) {
        firstBlocker = { proposalId: p.proposalId, entryDate: p.entryDate };
      }
    }
    const roomAfterPending = Math.max(
      0,
      Math.min(postedThroughCutoff - earlierThroughCutoff, postedAllDates - earlierAllDates),
    );
    if (draftDebit > roomAfterPending && firstBlocker) {
      notes.push({
        code: 'payroll_another_draft_first',
        part: payrollOrigin.part,
        byProposalId: firstBlocker.proposalId,
        byEntryDate: firstBlocker.entryDate,
        roomAfterPending,
        currency: baseCurrency,
      });
    }
  }

  // Per-period check: compare against remaining credits of the picked period's runs after explicit period answers
  // and FIFO-allocated unlabelled hand-booked settlements.
  const periodRangeSpan = payrollMonthRange(payrollOrigin.period);
  const startDate = snap.startDateByAdmin.get(draft.adminId);
  if (periodRangeSpan && (!startDate || periodRangeSpan.to >= startDate)) {
    const remainingByPeriod = computeRemainingPayrollByPeriod(data, payrollOrigin.part, draft.id);
    const periodInfo = remainingByPeriod.get(payrollOrigin.period);
    if (periodInfo && periodInfo.totalCredited > 0) {
      const remaining = periodInfo.remaining;
      const tolerance = payrollOrigin.part === 'payroll_tax' ? PAYROLL_TAX_ROUNDING_MAX_CENTS : 0;
      if (remaining <= 0) {
        notes.push({
          code: 'payroll_period_paid',
          part: payrollOrigin.part,
          period: payrollOrigin.period,
        });
      } else if (draftDebit > remaining + tolerance) {
        notes.push({
          code: 'payroll_period_exceeds',
          part: payrollOrigin.part,
          period: payrollOrigin.period,
          remaining,
          currency: baseCurrency,
        });
      }
    }
  }

  return { refusals, notes };
}

/**
 * Computes per-month remaining payroll liability credits for `part`, applying:
 * 1. Non-reversed, non-reversal, non-opening posted run credits per period (`payrollRunPeriod` else `monthOf(entryDate)`);
 * 2. Posted payroll answers explicitly labelled for a period;
 * 3. Unlabelled (hand-booked) posted debits FIFO to the oldest period with remaining credits;
 * 4. Earlier pending payroll answer drafts labelled for the same `(part, period)` before `currentDraftId`.
 */
function computeRemainingPayrollByPeriod(
  data: PayrollLookAccountData,
  part: AnswerPayrollPart,
  currentDraftId: string,
): Map<string, { totalCredited: number; remaining: number }> {
  const byPeriod = new Map<string, { totalCredited: number; remaining: number }>();

  // Group non-reversed, non-reversal, non-opening lines by entryId so split lines count once per entry.
  const entries = new Map<
    string,
    {
      entryDate: FinanceDate;
      netCredit: number;
      proposalOrigin: ProposalRow['origin'];
      payrollRunPeriod: string | null;
    }
  >();
  for (const r of data.postedLines) {
    const isImportedOpening = r.kind === 'opening' && (r.importId !== null || r.reversesImportedOpening);
    if (isImportedOpening || r.isReversed || r.reversesEntryId !== null) continue;
    const prev = entries.get(r.entryId);
    if (prev) {
      prev.netCredit += r.credit - r.debit;
    } else {
      entries.set(r.entryId, {
        entryDate: r.entryDate,
        netCredit: r.credit - r.debit,
        proposalOrigin: r.proposalOrigin,
        payrollRunPeriod: r.payrollRunPeriod,
      });
    }
  }

  // 1. Credits from posted payroll runs / hand-booked runs.
  for (const e of entries.values()) {
    if (e.netCredit <= 0) continue;
    const pKey = e.payrollRunPeriod ?? monthOf(e.entryDate);
    const cur = byPeriod.get(pKey) ?? { totalCredited: 0, remaining: 0 };
    cur.totalCredited += e.netCredit;
    cur.remaining += e.netCredit;
    byPeriod.set(pKey, cur);
  }

  // 2. Posted explicit period answers vs unlabelled hand-booked settlements.
  const unlabelledDebits: { entryDate: FinanceDate; amount: number }[] = [];
  for (const e of entries.values()) {
    if (e.netCredit >= 0) continue;
    const netDebit = -e.netCredit;
    const o = e.proposalOrigin;
    if (o?.kind === 'answer' && o.answer === 'payroll' && o.payroll?.part === part && o.payroll.period) {
      const cur = byPeriod.get(o.payroll.period);
      if (cur) cur.remaining = Math.max(0, cur.remaining - netDebit);
    } else {
      unlabelledDebits.push({ entryDate: e.entryDate, amount: netDebit });
    }
  }

  // 3. Apply unlabelled hand-booked debits FIFO to the oldest period with remaining balance.
  const sortedPeriods = [...byPeriod.keys()].sort();
  for (const d of unlabelledDebits) {
    let left = d.amount;
    for (const pKey of sortedPeriods) {
      if (left <= 0) break;
      const cur = byPeriod.get(pKey);
      if (!cur || cur.remaining <= 0) continue;
      const take = Math.min(cur.remaining, left);
      cur.remaining -= take;
      left -= take;
    }
  }

  // 4. Subtract earlier pending payroll answer drafts labelled for the same `(part, period)`.
  for (const p of data.pendingDebits) {
    if (p.proposalId === currentDraftId) break;
    const o = p.origin;
    if (o?.kind === 'answer' && o.answer === 'payroll' && o.payroll?.part === part && o.payroll.period) {
      const cur = byPeriod.get(o.payroll.period);
      if (cur) cur.remaining = Math.max(0, cur.remaining - p.debit);
    }
  }

  return byPeriod;
}
