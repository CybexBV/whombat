/**
 * `finance_money_summary` (docs/architecture/finance.md, “The assistant”): where the money stands per business, for
 * “what can I spend?” and “how are we doing?”, from the overview the owner's own screen reads (`../overview.ts`) on the
 * box's today. Reads only.
 */
import type {
  FinanceBusinessFigures,
  FinanceMoneySummaryInput,
  FinanceMoneySummaryOutput,
} from '@whombat/core';
import { businessMoneyPicture } from '@whombat/core/finance';
import { SESSION_PROTOCOL } from '@whombat/protocol/session';
import { and, eq } from 'drizzle-orm';
import type { Db } from '../../db/client';
import { financeAdministrations } from '../../db/schema/index';
import { financeOverview } from '../overview';

/**
 * What the owner may spend of a business, by the same rule as the Overview's money row (core's `businessMoneyPicture`:
 * the bank less what to keep aside and the bills due soon), so the assistant says the figure the owner's screen shows.
 * Null when the bank balance isn't known.
 */
export function yoursToSpendOf(figures: FinanceBusinessFigures, today: string): number | null {
  return businessMoneyPicture(figures, { today }).spendable;
}

/**
 * Every business's figures (or one's), with its short name, as the newest app reads them, on the owner's day in their
 * time zone, as the Overview route reads them.
 */
export async function moneySummary(
  db: Db,
  burrowId: string,
  today: string,
  input: FinanceMoneySummaryInput,
  timeZone: string,
): Promise<FinanceMoneySummaryOutput> {
  const [overview, names] = await Promise.all([
    financeOverview(db, burrowId, today, input.administrationId, SESSION_PROTOCOL.minor, timeZone),
    db
      .select({ id: financeAdministrations.id, name: financeAdministrations.name })
      .from(financeAdministrations)
      .where(
        and(
          eq(financeAdministrations.burrowId, burrowId),
          ...(input.administrationId ? [eq(financeAdministrations.id, input.administrationId)] : []),
        ),
      ),
  ]);
  const nameOf = new Map(names.map((n) => [n.id, n.name]));
  return {
    today,
    businesses: overview.businesses.map((figures) => ({
      name: (nameOf.get(figures.administrationId) ?? '').slice(0, 60),
      figures,
      yoursToSpend: yoursToSpendOf(figures, today),
    })),
  };
}
