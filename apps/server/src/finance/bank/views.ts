/** Bank statements and lines as the apps see them (`@whombat/core` `domain/finance.ts`). Reads only. */
import type { FinanceBankLine, FinanceBankStatement } from '@whombat/core';
import type { financeBankLines, financeBankStatements } from '../../db/schema/index';

export type StatementRow = typeof financeBankStatements.$inferSelect;
export type BankLineRow = typeof financeBankLines.$inferSelect;

/**
 * A statement with its stored lines' count and sum. It balances when the opening plus its own lines gives the closing:
 * the lines its file listed, kept when it was stored, so lines an earlier overlapping statement brought still count;
 * for a statement stored before those were kept, the lines stored with it. `before` is the account's statement before
 * it, if any: a gap is its opening minus that one's closing.
 */
export function toFinanceBankStatement(
  row: StatementRow,
  lines: { count: number; sum: number },
  before: Pick<StatementRow, 'toDate' | 'closingBalance'> | null = null,
): FinanceBankStatement {
  const own = row.linesTotal ?? lines.sum;
  const gap = before ? row.openingBalance - before.closingBalance : 0;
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
    balanced: row.openingBalance + own === row.closingBalance,
    lineCount: lines.count,
    linesInFile: row.linesInFile,
    gap: before && gap !== 0 ? { amount: gap, after: before.toDate } : null,
  };
}

export function toFinanceBankLine(row: BankLineRow): FinanceBankLine {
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
  };
}
