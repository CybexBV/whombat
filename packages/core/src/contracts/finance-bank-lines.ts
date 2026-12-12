/**
 * Finance's bank lines, a page at a time (`finance.bankLines`): the query, and the page with what waits per bank account,
 * the drafts of the page's lines and, from session minor 107, what Whombat knows of each waiting line.
 */
import { z } from 'zod';
import { Count, Cursor } from '../domain/common.js';
import {
  BankLineStatus,
  FINANCE_LIST_MAX,
  FinanceAdministrationId,
  FinanceBankAccountId,
  FinanceBankLine,
  FinanceBankLineId,
  FinanceProposal,
  FinanceStatementId,
} from '../domain/finance.js';
import { FinancePaymentHint } from '../domain/finance-payment-rules.js';
import { limitQuery, QueryBool } from './endpoint.js';

const Page = { cursor: Cursor.optional(), limit: limitQuery(50, FINANCE_LIST_MAX) };

export const FinanceBankLinesQuery = z.object({
  administrationId: FinanceAdministrationId.optional(),
  bankAccountId: FinanceBankAccountId.optional(),
  bankLineId: FinanceBankLineId.optional(),
  statementId: FinanceStatementId.optional(),
  status: BankLineStatus.optional(),
  /** Only lines not booked yet (waiting, or set aside): the page is taken from those, with their counts and drafts. */
  open: QueryBool.optional(),
  ...Page,
});
export const FinanceBankLinesList = z.object({
  lines: z.array(FinanceBankLine).max(FINANCE_LIST_MAX),
  nextCursor: Cursor.nullable(),
  /** With `open`: per bank account, the lines that wait to be booked (not booked, not set aside), over every page. */
  waiting: z
    .array(z.object({ bankAccountId: FinanceBankAccountId, count: Count }))
    .max(FINANCE_LIST_MAX)
    .optional(),
  /** With `open`: the draft booking proposals of the page's lines. */
  proposals: z.array(FinanceProposal).max(FINANCE_LIST_MAX).optional(),
  /** What Whombat knows of the page's waiting lines: a party's last answer, a rule's, a likely invoice (minor 107). */
  hints: z.array(FinancePaymentHint).max(FINANCE_LIST_MAX).optional(),
});
