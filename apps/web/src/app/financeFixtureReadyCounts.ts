/**
 * Fixture-only showcase (`whombat:fixture-finance-ready-counts`): Voorbeeld Holding has payments set aside for its
 * accountant and documents still asking “Which business?”, so *Complete up to* and *Ready for your accountant* show how
 * they name them. Off by default.
 */
import type { FinanceCompleteUpTo, FinancePeriodReadiness } from '@whombat/core';
import { HOLD } from './financeFixtureWorld';

const SWITCH = 'whombat:fixture-finance-ready-counts';

function on(): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(SWITCH) === '1';
  } catch {
    return false;
  }
}

/** The checklist with two payments set aside and three documents asking which business, when the switch is on. */
export function withReadyCounts(adminId: string, readiness: FinancePeriodReadiness): FinancePeriodReadiness {
  if (!on() || adminId !== HOLD) return readiness;
  return { ...readiness, unexplainedPayments: 0, setAsidePayments: 2, unroutedDocuments: 3, ready: false };
}

/** *Complete up to* held back from the books' first day by a payment set aside for the accountant, when the switch is on. */
export function withSetAsideBlocker(
  admin: { id: string; startDate: string },
  complete: FinanceCompleteUpTo,
): FinanceCompleteUpTo {
  if (!on() || admin.id !== HOLD) return complete;
  return { upTo: null, blocker: { kind: 'set_aside_payments', count: 2, firstDay: admin.startDate } };
}
