/**
 * Fixture-only showcase (`whombat:fixture-finance-ready-counts`): Voorbeeld Holding has payments set aside for its
 * accountant and documents still asking “Which business?”, so *Complete up to* and *Ready for your accountant* show how
 * they name them. `own` makes its owner keep the books (*Me*) with no accountant's figures to compare, so the payments
 * wait until they decide and no line speaks of an accountant. Off by default.
 */
import type { FinanceCompleteUpTo, FinancePeriodReadiness } from '@whombat/core';
import { HOLD, type World } from './financeFixtureWorld';

const SWITCH = 'whombat:fixture-finance-ready-counts';

function mode(): string | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage.getItem(SWITCH) : null;
  } catch {
    return null;
  }
}

function on(): boolean {
  const m = mode();
  return m === '1' || m === 'own';
}

/** Voorbeeld Holding's owner keeps its books, when the switch says `own`. */
export function applyReadyCountsFiler(world: World): void {
  if (mode() !== 'own') return;
  for (const a of world.admins) if (a.id === HOLD) a.officialFiler = 'whombat';
}

/** The checklist with two payments set aside and three documents asking which business, when the switch is on. */
export function withReadyCounts(adminId: string, readiness: FinancePeriodReadiness): FinancePeriodReadiness {
  if (!on() || adminId !== HOLD) return readiness;
  const counts = {
    ...readiness,
    unexplainedPayments: 0,
    setAsidePayments: 2,
    unroutedDocuments: 3,
    ready: false,
  };
  return mode() === 'own' ? { ...counts, hasAccountantFigures: false, differencesOpen: 0 } : counts;
}

/** *Complete up to* held back from the books' first day by a payment set aside for the accountant, when the switch is on. */
export function withSetAsideBlocker(
  admin: { id: string; startDate: string },
  complete: FinanceCompleteUpTo,
): FinanceCompleteUpTo {
  if (!on() || admin.id !== HOLD) return complete;
  return { upTo: null, blocker: { kind: 'set_aside_payments', count: 2, firstDay: admin.startDate } };
}
