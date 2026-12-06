/**
 * The answers for money in that isn't a document's payment (docs/architecture/finance.md, “Money in”): *A customer paid
 * (the invoice isn't in Whombat)* and *A refund from a supplier*. Neither guesses VAT:
 *
 * - A customer's payment is split at the rate the owner names (21 %, 9 % or 0 %): turnover on the account this customer's
 *   sales usually go to, else the turnover account of that rate, and the VAT due on the VAT payable account, so the
 *   return counts both. *I don't know* parks it on suspense for the accountant, like *For my accountant*.
 * - A supplier's refund goes back on the cost category the owner picks (where this party's bookings usually go first),
 *   without VAT: the refund's VAT, if any, is the accountant's to correct, and its draft's origin says it was a refund
 *   so the accountant's list can find it.
 *
 * Both are offered only once the release the box would go back to knows them (`financeMoneyInReady`), so an older
 * release never reads an answer it can't parse.
 */
import type {
  AccountType,
  CustomerPaidVat,
  DraftOrigin,
  FinanceBankAnswerBody,
  FinanceDate,
  ProposalLine,
  VatCode,
} from '@whombat/core';
import {
  customerPaidAccount,
  customerPaidSplit,
  customerPaidVatCode,
  isTaxOfficeIban,
  proposalLine,
} from '@whombat/core/finance';
import type { ApplyContext } from '../../commit/types';
import type { Tx } from '../../db/client';
import { badRequest, conflict } from '../../lib/errors';
import { financeError } from '../module';
import { uniqueOpenRoleAccount } from './answers';
import { costAnswerAccount, readCostAnswerSetup, usualAccountCode } from './answers-cost';

/** What the owner is told while the release the box would go back to doesn't know the money-in answers yet. */
export const MONEY_IN_LATER = 'These answers for money in come with the next update.';

/** A chart account as the money-in answers read it. */
export interface MoneyInChartAccount {
  id: string;
  code: string;
  name: string;
  type: AccountType;
  role: string | null;
  defaultVatCode: VatCode | null;
  activeFrom: string | null;
  activeUntil: string | null;
}

/** The bank line as the money-in answers read it. */
export interface MoneyInLine {
  id: string;
  adminId: string;
  amount: number;
  bookingDate: FinanceDate;
  counterpartyName: string | null;
  counterpartyIban: string | null;
}

type MoneyInBody = Extract<FinanceBankAnswerBody, { answer: 'customer_paid' | 'supplier_refund' }>;

/** The draft's lines, origin and description for a money-in answer. Throws, before writing anything, when it can't. */
export async function moneyInDraft(
  tx: Tx,
  ctx: ApplyContext,
  input: {
    line: MoneyInLine;
    body: MoneyInBody;
    bankCode: string;
    chart: readonly MoneyInChartAccount[];
    description: string;
    /** The payment moves money between the business's own accounts, or to or from another of its businesses. */
    ownOrOther: boolean;
  },
): Promise<{ lines: ProposalLine[]; origin: DraftOrigin; description: string }> {
  const { line, body, bankCode, chart } = input;
  if (line.amount <= 0) throw badRequest('This answer is only for money that came in.');
  if (isTaxOfficeIban(line.counterpartyIban)) {
    throw conflict('Money from the tax office is a tax refund, not a customer or a supplier.');
  }
  if (input.ownOrOther) throw conflict('This money came from one of your own accounts.');
  if (!(await ctx.services.newerAutomations.financeMoneyInReady())) throw conflict(MONEY_IN_LATER);

  if (body.answer === 'supplier_refund') {
    const setup = await readCostAnswerSetup(tx, ctx.burrow.id, line.adminId, line, chart);
    const account = costAnswerAccount(setup, body.accountCode);
    const description = input.description || 'Refund from a supplier';
    return {
      lines: [
        proposalLine(bankCode, line.amount, { description, vatCode: 'none', bankLineId: line.id }),
        proposalLine(account.code, -line.amount, { description, vatCode: 'none' }),
      ],
      origin: { kind: 'answer', answer: 'supplier_refund' },
      description,
    };
  }

  const rate: CustomerPaidVat = body.vatRate;
  const description = input.description || 'Payment from a customer';
  if (rate === 'unknown') {
    const suspense = uniqueOpenRoleAccount(chart, 'suspense', line.bookingDate, ['asset', 'liability']);
    if (!suspense)
      throw missingRole('suspense', 'Set the suspense role on one open asset or liability account first.');
    return {
      lines: [
        proposalLine(bankCode, line.amount, { description, vatCode: 'none', bankLineId: line.id }),
        proposalLine(suspense.code, -line.amount, { description, vatCode: 'none' }),
      ],
      origin: { kind: 'answer', answer: 'customer_paid', vatRate: 'unknown' },
      description,
    };
  }

  const usual = await usualAccountCode(tx, ctx.burrow.id, line.adminId, line);
  const turnover = customerPaidAccount(chart, line.bookingDate, rate, usual);
  if (!turnover) {
    throw financeError('proposal_problems', 'This business has no open turnover account for this rate.', {
      reason: 'missing_turnover_account',
      problems: [],
    });
  }
  const vatCode = customerPaidVatCode(rate);
  const { base, vat } = customerPaidSplit(line.amount, rate);
  const vatFields = { vatCode, vatRate: rate, vatBase: base };
  const lines: ProposalLine[] = [
    proposalLine(bankCode, line.amount, { description, vatCode: 'none', bankLineId: line.id }),
    proposalLine(turnover.code, -base, { description, ...vatFields }),
  ];
  if (vat !== 0) {
    const vatAccount = uniqueOpenRoleAccount(chart, 'vat_payable', line.bookingDate);
    if (!vatAccount) throw missingRole('vat_payable', 'Set the VAT payable role on one open account first.');
    lines.push(proposalLine(vatAccount.code, -vat, { description, ...vatFields }));
  }
  return { lines, origin: { kind: 'answer', answer: 'customer_paid', vatRate: rate }, description };
}

function missingRole(role: string, message: string) {
  return financeError('proposal_problems', message, { reason: `missing_${role}_role`, role, problems: [] });
}
