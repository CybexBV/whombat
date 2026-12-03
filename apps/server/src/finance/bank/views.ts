/** Bank statements and lines as the apps see them (`@whombat/core` `domain/finance.ts`). Reads only. */
import type { BankLineNote, FinanceBankLine, FinanceBankStatement } from '@whombat/core';
import type { financeBankLines, financeBankStatements } from '../../db/schema/index';
import { exactCents } from '../reports/balances';
import { readsFinanceAnswers, readsFinanceForms, readsFinanceGuards, readsFinancePaysItem } from '../views';

const RELEASE_B_BANK_NOTES: ReadonlySet<BankLineNote['code']> = new Set([
  'own_account_transfer',
  'transfer_already_booked',
  'other_business_account',
  'missing_transit_role',
]);

export type StatementRow = typeof financeBankStatements.$inferSelect;
export type BankLineRow = typeof financeBankLines.$inferSelect;

/**
 * A statement with its stored lines' count and sum. It balances when the opening plus its own lines gives the closing:
 * the lines its file listed, kept when it was stored, so lines an earlier overlapping statement brought still count;
 * for a statement stored before those were kept, the lines stored with it. `before` is the account's statement before
 * it, if any: a gap is its opening minus that one's closing. Both are worked out exactly: a balance past what a number
 * holds is compared as whole numbers, and a gap past it is refused (`too_large`) rather than shown rounded.
 */
export function toFinanceBankStatement(
  row: StatementRow,
  lines: { count: number; sum: number },
  before: Pick<StatementRow, 'toDate' | 'closingBalance'> | null = null,
  orderUnknown = false,
): FinanceBankStatement {
  const own = row.linesTotal ?? lines.sum;
  // Two whole numbers within the exact range subtract exactly whenever the difference is in it too.
  const gap = before ? exactCents(row.openingBalance - before.closingBalance) : 0;
  return {
    id: row.id,
    administrationId: row.adminId,
    bankAccountId: row.bankAccountId,
    documentId: row.documentId,
    statementRef: row.statementRef,
    fromDate: row.fromDate,
    toDate: row.toDate,
    openingBalance: row.openingBalance,
    closingBalance: row.closingBalance,
    currency: row.currency,
    balanced: BigInt(row.openingBalance) + BigInt(own) === BigInt(row.closingBalance),
    lineCount: lines.count,
    linesInFile: row.linesInFile,
    gap: before && gap !== 0 ? { amount: gap, after: before.toDate } : null,
    ...(orderUnknown ? { orderUnknown: true } : {}),
  };
}

export function toFinanceBankLine(
  row: BankLineRow,
  protocolMinor?: number,
  notes?: readonly BankLineNote[],
  canPaysItem?: boolean,
  answerFlags?: { canAnswer: boolean; paidByOtherAnswer: boolean },
): FinanceBankLine {
  const guards = readsFinanceGuards(protocolMinor);
  const paysItem = readsFinancePaysItem(protocolMinor);
  const forms = readsFinanceForms(protocolMinor);
  const answers = readsFinanceAnswers(protocolMinor);
  const visibleNotes =
    notes === undefined
      ? undefined
      : forms
        ? [...notes]
        : notes.filter((n) => !RELEASE_B_BANK_NOTES.has(n.code));
  return {
    id: row.id,
    administrationId: row.adminId,
    bankAccountId: row.bankAccountId,
    statementId: row.statementId,
    bookingDate: row.bookingDate,
    valueDate: row.valueDate,
    amount: row.amount,
    currency: row.currency,
    counterpartyName: row.counterpartyName,
    counterpartyIban: row.counterpartyIban,
    description: row.description,
    endToEndId: row.endToEndId,
    status: row.status,
    proposalId: row.proposalId,
    ...(guards
      ? {
          transactionCount: row.transactionCount,
          ...(visibleNotes !== undefined ? { notes: visibleNotes } : {}),
        }
      : {}),
    ...(paysItem && canPaysItem !== undefined ? { canPaysItem } : {}),
    ...(answers
      ? {
          waitingSince: row.waitingSince?.toISOString() ?? null,
          ...(answerFlags !== undefined
            ? { canAnswer: answerFlags.canAnswer, paidByOtherAnswer: answerFlags.paidByOtherAnswer }
            : {}),
        }
      : {}),
  };
}
