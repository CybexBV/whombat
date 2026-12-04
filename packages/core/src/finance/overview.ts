/**
 * The figures an owner reads first (Whombat finance.md): profit and loss from a period's balances, and the last day a
 * Dutch VAT return can be filed and paid. Pure, so the server's overview, the web's reports and the CSV agree.
 */
import type { FinanceDate, PeriodKey } from '../domain/finance.js';
import type { TrialBalance, TrialBalanceRow } from '../domain/finance-ledger.js';
import { addMonths, periodKind, periodRange } from './periods.js';

/** One account's share of the result over the period: revenue counts up, expenses count down. */
export interface ProfitLossRow {
  code: string;
  name: string;
  type: 'revenue' | 'expense';
  /** Revenue earned or expense made in the period, as a positive amount (negative after more credit than debit). */
  amount: number;
}

export interface ProfitAndLoss {
  revenue: ProfitLossRow[];
  expenses: ProfitLossRow[];
  totalRevenue: number;
  totalExpenses: number;
  /** Revenue minus expenses: positive is profit. */
  result: number;
}

/**
 * Profit and loss over a trial balance's days, from what moved in the period (debit and credit, not the opening):
 * revenue is credit minus debit, an expense debit minus credit. Accounts that didn't move are left out.
 */
export function profitAndLoss(balance: Pick<TrialBalance, 'rows'>): ProfitAndLoss {
  const revenue: ProfitLossRow[] = [];
  const expenses: ProfitLossRow[] = [];
  for (const row of balance.rows) {
    if (row.type !== 'revenue' && row.type !== 'expense') continue;
    const amount = movement(row);
    if (amount === 0 && row.debit === 0 && row.credit === 0) continue;
    (row.type === 'revenue' ? revenue : expenses).push({
      code: row.code,
      name: row.name,
      type: row.type,
      amount,
    });
  }
  const totalRevenue = revenue.reduce((n, r) => n + r.amount, 0);
  const totalExpenses = expenses.reduce((n, r) => n + r.amount, 0);
  return { revenue, expenses, totalRevenue, totalExpenses, result: totalRevenue - totalExpenses };
}

function movement(row: TrialBalanceRow): number {
  return row.type === 'revenue' ? row.credit - row.debit : row.debit - row.credit;
}

/**
 * The last day to file and pay a Dutch VAT return: the last day of the month after a month or a quarter, and 31 March
 * after a year.
 */
export function vatDueDate(period: PeriodKey): FinanceDate {
  const kind = periodKind(period);
  if (kind === null) throw new RangeError('not a period');
  if (kind === 'year') return `${String(Number(period) + 1).padStart(4, '0')}-03-31`;
  const lastMonth = periodRange(period).to.slice(0, 7) as PeriodKey;
  return periodRange(addMonths(lastMonth, 1)).to;
}
