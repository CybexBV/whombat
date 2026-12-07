/**
 * Quick-answer command implementation (`financeBankAnswer`, docs/architecture/finance.md, release C1 + eenmanszaak):
 * handles `own_transfer`, `vat`, `vpb`, `payroll` (with optional €1 rounding on `payroll_tax`),
 * `money_to_you`, `money_from_you`, `current_account`, `for_accountant`, `decide_later` and the cost answers
 * (`receipt_lost`, `no_receipt_kind`, money out only, on an account `answers-cost.ts` allows, once the release gate
 * does) and the money-in answers (`customer_paid`, `supplier_refund`, `answers-money-in.ts`) inside the bank line's
 * write lock.
 *
 * - Supersedes unedited `fallback` (or pre-A1 2-line fallback placeholder) in the same transaction;
 * - Allows `for_accountant` / `decide_later` on a bank line with an open `paid_by_other` question (leaving the
 *   question open until the draft posts, and refreshing both businesses);
 * - Sets VAT code `none` on every line and keeps BSN/RSIN payment references out of posted descriptions and `origin`.
 */
import type {
  AccountRole,
  DraftOrigin,
  FinanceBankAnswerBody,
  JsonObject,
  PayrollPart,
  ProposalLine,
} from '@whombat/core';
import {
  canHoldBankAccount,
  extractTaxPaymentReference,
  formatFiscalYearLabel,
  isTaxOfficeIban,
  normalizeIban,
  proposalLine,
  suspenseTaxDescription,
  vatPaymentFor,
} from '@whombat/core/finance';
import { and, eq, inArray, ne } from 'drizzle-orm';
import type { ApplyContext } from '../../commit/types';
import type { Tx } from '../../db/client';
import {
  financeAccounts,
  financeAdministrations,
  financeBankAccounts,
  financeBankLines,
  financeProposals,
  financeQuestions,
} from '../../db/schema/index';
import { publishHomeChanged } from '../../home/notify';
import { badRequest, conflict, notFound } from '../../lib/errors';
import { isOwnAccountLine, otherOwnAccount, ownBankAccounts } from '../bank/own-accounts';
import { type BankLineRow, toFinanceBankLine } from '../bank/views';
import { financeError, publishFinanceChanged, staleError } from '../module';
import { endLineHold } from '../receipts/holds';
import type { ProposalRow } from '../views';
import { uniqueOpenRoleAccount } from './answers';
import { costAnswerAccount, readCostAnswerSetup } from './answers-cost';
import { moneyInDraft } from './answers-money-in';
import {
  PAYROLL_TAX_ROUNDING_MAX_CENTS,
  type PayrollChartAccount,
  readPayrollPartOptions,
} from './answers-payroll';
import { isReplaceableFallbackForAnswer } from './answers-read';
import { storeDraftProposal } from './drafts';
import { dayBlockedReason, postingBounds } from './facts';
import { withProblems } from './proposals';

/** What the owner is told while the release the box would go back to doesn't have the double check on costs yet. */
export const COST_ANSWERS_LATER = 'Costs without a receipt come with the next update.';

const PAYROLL_PART_LABEL: Record<PayrollPart, string> = {
  net_salary: 'Net salary',
  payroll_tax: 'Payroll tax',
  pension: 'Pension',
};

/**
 * Executes `finance.bankAnswer` inside the command transaction. Owner only. With `ruleId` the owner's rule gives the
 * answer: the draft is the rule's, and its origin names the rule. With `bookedBy` Whombat gives a tax payment the answer
 * its own words make sure of (`sure-taxes.ts`): the draft is Whombat's, and its origin says so.
 */
export async function applyBankLineAnswer(
  tx: Tx,
  ctx: ApplyContext,
  input: { bankLineId: string; body: FinanceBankAnswerBody },
  ownerId: string,
  opts: { ruleId?: string; bookedBy?: 'whombat' } = {},
): Promise<{ line: BankLineRow; proposal: ProposalRow }> {
  const [line] = await tx
    .select()
    .from(financeBankLines)
    .where(and(eq(financeBankLines.id, input.bankLineId), eq(financeBankLines.burrowId, ctx.burrow.id)))
    .for('update');
  if (!line) throw notFound('Bank line');
  if (line.status === 'booked') throw conflict('That bank line is booked already.');
  if (line.status === 'ignored') throw conflict('Bring the line back before answering it.');

  const [[admin], [bankAccount], chartRows, liveDrafts, openQuestions] = await Promise.all([
    tx.select().from(financeAdministrations).where(eq(financeAdministrations.id, line.adminId)),
    tx
      .select({
        id: financeBankAccounts.id,
        iban: financeBankAccounts.iban,
        accountId: financeBankAccounts.accountId,
        accountCode: financeAccounts.code,
        accountType: financeAccounts.type,
        accountRole: financeAccounts.role,
      })
      .from(financeBankAccounts)
      .innerJoin(financeAccounts, eq(financeAccounts.id, financeBankAccounts.accountId))
      .where(eq(financeBankAccounts.id, line.bankAccountId)),
    tx.select().from(financeAccounts).where(eq(financeAccounts.adminId, line.adminId)),
    tx
      .select()
      .from(financeProposals)
      .where(
        and(
          eq(financeProposals.bankLineId, line.id),
          inArray(financeProposals.status, ['draft', 'approved']),
        ),
      )
      .for('update'),
    tx
      .select({
        id: financeQuestions.id,
        reason: financeQuestions.reason,
        adminId: financeQuestions.adminId,
      })
      .from(financeQuestions)
      .where(and(eq(financeQuestions.bankLineId, line.id), eq(financeQuestions.status, 'open'))),
  ]);

  if (!admin) throw notFound('Administration');
  if (!bankAccount) throw notFound('Bank account');

  const current = liveDrafts[0] ?? null;
  const expected = input.body.expectedDraft;
  const matches =
    expected === null
      ? liveDrafts.length === 0
      : liveDrafts.length === 1 &&
        current !== null &&
        current.id === expected.id &&
        current.version === expected.version;
  if (!matches) {
    throw staleError({
      line: toFinanceBankLine(line),
      proposal: current ? ((await withProblems(tx, [current]))[0] ?? null) : null,
    } as unknown as JsonObject);
  }

  const bankCode = canHoldBankAccount({
    type: bankAccount.accountType,
    role: bankAccount.accountRole as AccountRole | null,
  })
    ? bankAccount.accountCode
    : null;
  const suspenseCodes = new Set(chartRows.filter((a) => a.role === 'suspense').map((a) => a.code));
  if (current && !isReplaceableFallbackForAnswer(current, bankCode, suspenseCodes)) {
    throw conflict('This bank line already has a booking draft.');
  }

  const isSuspenseAnswer = input.body.answer === 'for_accountant' || input.body.answer === 'decide_later';
  const paidByOtherAdmins: string[] = [];
  if (openQuestions.length > 0) {
    const onlyPaidByOther = openQuestions.every((q) => q.reason === 'paid_by_other');
    if (!onlyPaidByOther || !isSuspenseAnswer) {
      throw conflict('Answer the open question on this bank line first.');
    }
    for (const q of openQuestions) {
      if (q.adminId && q.adminId !== line.adminId && !paidByOtherAdmins.includes(q.adminId)) {
        paidByOtherAdmins.push(q.adminId);
      }
    }
  }

  if (line.currency !== admin.baseCurrency) {
    throw badRequest('Quick answers are only for bank lines in this business’s currency.');
  }
  if (line.amount === 0) throw badRequest('A zero bank line has nothing to book.');

  const bounds = (await postingBounds(tx, [line.adminId])).get(line.adminId);
  const blocked = bounds ? dayBlockedReason(line.bookingDate, bounds) : null;
  if (blocked === 'before_start') {
    throw financeError('proposal_problems', 'Before this business’s first day.', {
      reason: 'before_start',
      problems: ['before_start'],
    });
  }
  if (blocked === 'closed_period') {
    throw financeError('closed_period', 'Month closed.', {
      reason: 'closed_period',
      problems: ['closed_period'],
    });
  }

  const chart: PayrollChartAccount[] = chartRows.map((a) => ({
    id: a.id,
    code: a.code,
    name: a.name,
    type: a.type,
    role: a.role,
    activeFrom: a.activeFrom,
    activeUntil: a.activeUntil,
  }));

  const rawDesc = [line.counterpartyName?.trim(), line.description.trim()].filter(Boolean).join(' · ');
  let description = rawDesc.slice(0, 200);
  let lines: ProposalLine[];
  let origin: DraftOrigin;

  switch (input.body.answer) {
    case 'own_transfer': {
      if (await isOtherBusinessPayment(tx, ctx.burrow.id, line)) {
        throw financeError('in_use', 'That bank account belongs to another business on this Whombat.', {
          reason: 'other_business_account',
          bankLineId: line.id,
        });
      }
      const transit = uniqueOpenRoleAccount(chart, 'transit', line.bookingDate);
      if (!transit) {
        throw missingRoleError('transit', 'Set the transit role on one open account first.');
      }
      if (!description) description = 'Own transfer';
      lines = twoLines(bankAccount.accountCode, transit.code, line, description);
      origin = { kind: 'answer', answer: 'own_transfer' };
      break;
    }

    case 'vat': {
      const vatAcc = uniqueOpenRoleAccount(chart, 'vat_settlement', line.bookingDate);
      if (!vatAcc) {
        throw missingRoleError('vat_settlement', 'Set the VAT settlement role on one open account first.');
      }
      // Tax descriptions carry tax and period only, never the bank line's payment reference (BSN/RSIN).
      description = `VAT · ${input.body.vatPeriod}`.slice(0, 200);
      lines = twoLines(bankAccount.accountCode, vatAcc.code, line, description);
      // Whether it pays the return or an additional assessment, read from the reference, which is never kept.
      const vatFor = vatPaymentFor(extractTaxPaymentReference(line), line.bookingDate, input.body.vatPeriod);
      origin = {
        kind: 'answer',
        answer: 'vat',
        vatPeriod: input.body.vatPeriod,
        ...(vatFor ? { vatFor } : {}),
      };
      break;
    }

    case 'vpb': {
      if (admin.formKind !== 'bv') {
        throw conflict('Corporate tax (VPB) is only offered for a BV.');
      }
      const vpbAcc = uniqueOpenRoleAccount(chart, 'vpb_payable', line.bookingDate);
      if (!vpbAcc) {
        throw missingRoleError(
          'vpb_payable',
          'Set the corporate tax payable role on one open account first.',
        );
      }
      description = `Corporate tax (VPB) · ${formatFiscalYearLabel(input.body.fiscalYear)}`.slice(0, 200);
      lines = twoLines(bankAccount.accountCode, vpbAcc.code, line, description);
      origin = { kind: 'answer', answer: 'vpb', fiscalYear: input.body.fiscalYear };
      break;
    }

    case 'payroll': {
      if (line.amount >= 0) {
        throw badRequest('Payroll answers are only for outgoing payments.');
      }
      const { part, period } = input.body;
      const payrollState = await readPayrollPartOptions(tx, ctx.burrow.id, admin, chart, line);
      const chosen = payrollState.parts.find((p) => p.part === part);
      if (!chosen?.accountCode) {
        throw financeError(
          'proposal_problems',
          'This business has no open payroll liability account for this part.',
          {
            reason: 'missing_payroll_account',
            part,
            problems: [],
          },
        );
      }
      if (!chosen.canTap) {
        throw financeError(
          'proposal_problems',
          chosen.disabledReason === 'exceeds_room'
            ? 'This payment is more than the payroll liability still owes.'
            : 'Book the payroll run first before answering this payment.',
          {
            reason:
              chosen.disabledReason === 'exceeds_room' ? 'payroll_exceeds_balance' : 'payroll_run_first',
            part,
            room: chosen.room,
            problems: [],
          },
        );
      }
      description = `${PAYROLL_PART_LABEL[part]} · ${period}`.slice(0, 200);
      const absAmount = Math.abs(line.amount);
      const excess =
        part === 'payroll_tax' &&
        chosen.roundingAllowed &&
        chosen.room > 0 &&
        absAmount > chosen.room &&
        absAmount - chosen.room <= PAYROLL_TAX_ROUNDING_MAX_CENTS
          ? absAmount - chosen.room
          : 0;
      if (excess > 0 && payrollState.roundingAccountCode) {
        lines = [
          proposalLine(bankAccount.accountCode, line.amount, {
            description,
            vatCode: 'none',
            bankLineId: line.id,
          }),
          proposalLine(chosen.accountCode, chosen.room, {
            description,
            vatCode: 'none',
          }),
          proposalLine(payrollState.roundingAccountCode, excess, {
            description,
            vatCode: 'none',
          }),
        ];
      } else {
        lines = twoLines(bankAccount.accountCode, chosen.accountCode, line, description);
      }
      origin = {
        kind: 'answer',
        answer: 'payroll',
        payroll: { part: input.body.part, period: input.body.period },
      };
      break;
    }

    case 'money_to_you': {
      if (admin.formKind !== 'eenmanszaak') {
        throw conflict('Money to you is only offered for an eenmanszaak.');
      }
      if (line.amount >= 0) {
        throw badRequest('Money to you is only for outgoing payments.');
      }
      await assertNotOwnAccountLine(tx, line);
      const privAcc = uniqueOpenRoleAccount(chart, 'private_withdrawals', line.bookingDate);
      if (!privAcc) {
        throw missingRoleError(
          'private_withdrawals',
          'Set the private withdrawals role on one open account first.',
        );
      }
      // Always use a fixed description so a BSN, RSIN or tax payment reference never reaches the journal or CSV,
      // even when the bank line carries no counterparty IBAN.
      description = isTaxOfficeIban(line.counterpartyIban) ? 'Money to you · personal tax' : 'Money to you';
      lines = twoLines(bankAccount.accountCode, privAcc.code, line, description);
      origin = { kind: 'answer', answer: 'money_to_you' };
      break;
    }

    case 'money_from_you': {
      if (admin.formKind !== 'eenmanszaak') {
        throw conflict('Money from you is only offered for an eenmanszaak.');
      }
      if (line.amount <= 0) {
        throw badRequest('Money from you is only for incoming payments.');
      }
      await assertNotOwnAccountLine(tx, line);
      const privAcc = uniqueOpenRoleAccount(chart, 'private_deposits', line.bookingDate);
      if (!privAcc) {
        throw missingRoleError(
          'private_deposits',
          'Set the private deposits role on one open account first.',
        );
      }
      // Always use a fixed description so a BSN, RSIN or tax payment reference never reaches the journal or CSV,
      // even when the bank line carries no counterparty IBAN.
      description = isTaxOfficeIban(line.counterpartyIban)
        ? 'Money from you · personal tax'
        : 'Money from you';
      lines = twoLines(bankAccount.accountCode, privAcc.code, line, description);
      origin = { kind: 'answer', answer: 'money_from_you' };
      break;
    }

    case 'current_account': {
      if (admin.formKind !== 'bv') {
        throw conflict('Current account with you is only offered for a BV.');
      }
      const caAcc = uniqueOpenRoleAccount(chart, 'current_account', line.bookingDate);
      if (!caAcc) {
        throw missingRoleError('current_account', 'Set the current account role on one open account first.');
      }
      // Always use a fixed description so a BSN, RSIN or tax payment reference never reaches the journal or CSV,
      // even when the bank line carries no counterparty IBAN.
      description = isTaxOfficeIban(line.counterpartyIban)
        ? 'Current account · personal tax'
        : 'Current account';
      lines = twoLines(bankAccount.accountCode, caAcc.code, line, description);
      origin = { kind: 'answer', answer: 'current_account' };
      break;
    }

    case 'receipt_lost':
    case 'no_receipt_kind': {
      if (line.amount >= 0) throw badRequest('A cost without a receipt is only for money that went out.');
      if (isTaxOfficeIban(line.counterpartyIban)) {
        throw conflict('A payment to the tax office is a tax, not a cost without a receipt.');
      }
      if (await isOwnAccountPayment(tx, line)) {
        throw conflict('This is a transfer between your own accounts, not a cost.');
      }
      if (await isOtherBusinessPayment(tx, ctx.burrow.id, line)) {
        throw conflict('Money between your own businesses goes to your accountant, not to costs.');
      }
      if (!(await ctx.services.newerAutomations.financeCostAnswersReady())) {
        throw conflict(COST_ANSWERS_LATER);
      }
      const setup = await readCostAnswerSetup(tx, ctx.burrow.id, line.adminId, line, chart);
      const account = costAnswerAccount(setup, input.body.accountCode);
      if (!description) description = 'Cost without a receipt';
      // Without a receipt there is no VAT to deduct: the whole payment is the cost.
      lines = twoLines(bankAccount.accountCode, account.code, line, description);
      origin = { kind: 'answer', answer: input.body.answer };
      break;
    }

    case 'customer_paid':
    case 'supplier_refund': {
      const own =
        (await isOwnAccountPayment(tx, line)) || (await isOtherBusinessPayment(tx, ctx.burrow.id, line));
      ({ lines, origin, description } = await moneyInDraft(tx, ctx, {
        line,
        body: input.body,
        bankCode: bankAccount.accountCode,
        chart: chartRows,
        description,
        ownOrOther: own,
      }));
      break;
    }

    case 'for_accountant':
    case 'decide_later': {
      const suspenseAcc = uniqueOpenRoleAccount(chart, 'suspense', line.bookingDate, ['asset', 'liability']);
      if (!suspenseAcc) {
        throw missingRoleError(
          'suspense',
          'Set the suspense role on one open asset or liability account first.',
        );
      }
      // A dividend tax return's number and a payroll tax reference hold the RSIN: the draft names the tax and its
      // period instead.
      const tax = suspenseTaxDescription(line);
      if (tax) description = tax;
      if (!description) {
        description = input.body.answer === 'for_accountant' ? 'For my accountant' : 'Decide later';
      }
      lines = twoLines(bankAccount.accountCode, suspenseAcc.code, line, description);
      origin = { kind: 'answer', answer: input.body.answer };
      break;
    }
  }

  const proposal = await storeDraftProposal(
    tx,
    {
      burrowId: ctx.burrow.id,
      adminId: line.adminId,
      kind: 'bank',
      entryDate: line.bookingDate,
      description,
      lines,
      madeBy: opts.ruleId || opts.bookedBy ? 'rule' : 'person',
      origin: originBy(origin, opts),
      linesBy: 'rule',
      bankLineId: line.id,
    },
    ctx.now,
  );
  const [updatedLine] = await tx
    .update(financeBankLines)
    .set({ status: 'proposed', proposalId: proposal.id, updatedAt: ctx.now })
    .where(eq(financeBankLines.id, line.id))
    .returning();
  if (!updatedLine) throw notFound('Bank line');
  // The owner said what the line is: a receipt added to it lets it go.
  await endLineHold(tx, ctx, line.id, ownerId, line.adminId);

  await ctx.emit({
    type: 'finance.proposal_saved',
    kind: 'System',
    text: null,
    where: null,
    payload: {
      administrationId: line.adminId,
      proposalId: proposal.id,
      version: proposal.version,
      kind: proposal.kind,
      madeBy: proposal.madeBy,
      lineCount: proposal.lines.length,
      bankLineId: line.id,
    },
  });
  publishFinanceChanged(ctx, ownerId, line.adminId, ['bank', 'proposals']);
  for (const otherAdminId of paidByOtherAdmins) {
    publishFinanceChanged(ctx, ownerId, otherAdminId, ['questions', 'bank', 'proposals']);
  }
  publishHomeChanged(ctx, [ownerId], ['needsYou']);
  return { line: updatedLine, proposal };
}

/** The answer's origin, naming the rule that gave it or Whombat when it booked the sure answer by itself. */
function originBy(origin: DraftOrigin, opts: { ruleId?: string; bookedBy?: 'whombat' }): DraftOrigin {
  if (origin.kind !== 'answer') return origin;
  if (opts.ruleId) return { ...origin, rule: opts.ruleId };
  if (opts.bookedBy) return { ...origin, bookedBy: opts.bookedBy };
  return origin;
}

/** Whether the line's IBAN is a bank account of another business on this Whombat. */
async function isOtherBusinessPayment(tx: Tx, burrowId: string, line: BankLineRow): Promise<boolean> {
  const iban = normalizeIban(line.counterpartyIban);
  if (!iban) return false;
  const [other] = await tx
    .select({ adminId: financeBankAccounts.adminId })
    .from(financeBankAccounts)
    .where(
      and(
        eq(financeBankAccounts.burrowId, burrowId),
        ne(financeBankAccounts.adminId, line.adminId),
        eq(financeBankAccounts.iban, iban),
      ),
    )
    .limit(1);
  return other !== undefined;
}

/** Whether the line moves money to or from another of the business's own bank accounts. */
async function isOwnAccountPayment(tx: Tx, line: BankLineRow): Promise<boolean> {
  const own = (await ownBankAccounts(tx, [line.adminId])).get(line.adminId) ?? [];
  return isOwnAccountLine(line, own);
}

function twoLines(
  bankCode: string,
  counterCode: string,
  line: { id: string; amount: number },
  description: string,
): ProposalLine[] {
  return [
    proposalLine(bankCode, line.amount, {
      description,
      vatCode: 'none',
      bankLineId: line.id,
    }),
    proposalLine(counterCode, -line.amount, {
      description,
      vatCode: 'none',
    }),
  ];
}

async function assertNotOwnAccountLine(
  tx: Tx,
  line: { id: string; adminId: string; bankAccountId: string; counterpartyIban: string | null },
): Promise<void> {
  if (!line.counterpartyIban) return;
  const ownAccounts = await ownBankAccounts(tx, [line.adminId]);
  const own = otherOwnAccount(line, ownAccounts);
  if (own) {
    throw financeError(
      'in_use',
      `This payment is between this business’s own accounts (${own.name}): choose Own transfer or Not to book.`,
      {
        reason: 'own_account_line',
        bankLineId: line.id,
        bankAccountId: own.id,
        bankAccountName: own.name,
        hasStatements: own.hasStatements,
      },
    );
  }
}

function missingRoleError(role: AccountRole, message: string) {
  return financeError('proposal_problems', message, {
    reason: `missing_${role}_role`,
    role,
    problems: [],
  });
}
