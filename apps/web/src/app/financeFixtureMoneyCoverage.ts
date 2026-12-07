/**
 * Fixture mode's partial bank coverage for the money picture, behind the switch `whombat:fixture-finance-money-coverage`:
 * `business` takes Example Trading's statements away (several businesses, statements for only one of them), `accounts`
 * gives it a second account without statements whose balance comes from the books, `none` takes its bank accounts away.
 */
import type { FinanceBusinessFigures } from '@whombat/core';
import { TRADE } from './financeFixtureWorld';

const SWITCH = 'whombat:fixture-finance-money-coverage';

function coverage(): string | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage.getItem(SWITCH) : null;
  } catch {
    return null;
  }
}

/** A business's bank figure as the switch shows it; unchanged when it's off. */
export function coverageBank(
  administrationId: string,
  bank: FinanceBusinessFigures['bank'],
): FinanceBusinessFigures['bank'] {
  if (administrationId !== TRADE || !bank) return bank;
  const mode = coverage();
  if (mode === 'none') return null;
  if (mode === 'business') {
    return {
      amount: 0,
      at: null,
      accounts: bank.accounts,
      unexplained: null,
      withoutStatements: bank.accounts,
    };
  }
  if (mode === 'accounts') {
    const fromBooks = 500_000;
    return {
      ...bank,
      amount: bank.amount + fromBooks,
      accounts: bank.accounts + 1,
      withoutStatements: (bank.withoutStatements ?? 0) + 1,
      fromBooks,
    };
  }
  return bank;
}
