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
import { SESSION_PROTOCOL } from '@whombat/protocol/session';
import { and, eq } from 'drizzle-orm';
import type { Db } from '../../db/client';
import { financeAdministrations } from '../../db/schema/index';
import { financeOverview } from '../overview';

/**
 * What the owner may spend of a business, from its figures. Null until the box works it out: the money row's own rule
 * (the bank balance less what to keep aside and the bills due soon) is the overview's, and it plugs in here so the
 * assistant says the same figure the owner's screen shows.
 */
export function yoursToSpendOf(_figures: FinanceBusinessFigures): number | null {
  return null;
}

/** Every business's figures (or one's), with its short name, as the newest app reads them. */
export async function moneySummary(
  db: Db,
  burrowId: string,
  today: string,
  input: FinanceMoneySummaryInput,
): Promise<FinanceMoneySummaryOutput> {
  const [overview, names] = await Promise.all([
    financeOverview(db, burrowId, today, input.administrationId, SESSION_PROTOCOL.minor),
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
      yoursToSpend: yoursToSpendOf(figures),
    })),
  };
}
