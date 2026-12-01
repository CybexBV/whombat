/** Bank statements and lines as the apps see them (`@whombat/core` `domain/finance.ts`). Reads only. */
import type { FinanceBankLine, FinanceBankStatement } from '@whombat/core';
import type { financeBankLines, financeBankStatements } from '../../db/schema/index';

export type StatementRow = typeof financeBankStatements.$inferSelect;
export type BankLineRow = typeof financeBankLines.$inferSelect;

/** A statement with its lines' count and sum: it balances when the opening plus the lines gives the closing. */
export function toFinanceBankStatement(
  row: StatementRow,
  lines: { count: number; sum: number },
): FinanceBankStatement {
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
    balanced: row.openingBalance + lines.sum === row.closingBalance,
    lineCount: lines.count,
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
