/**
 * The settlement a VAT return marked filed drafts (docs/architecture/finance.md, “VAT return: filed, settled, paid”):
 * weighed against the VAT accounts' movement, what settlements already moved and the 5g. Kept apart from the panel's
 * view so that approving a booking can check a settlement without loading the reports the panel reads, which reach back
 * into the booking commands.
 */
import type { PeriodKey } from '@whombat/core';
import {
  periodRange,
  type VatSettlementPlan,
  vatSettlementDay,
  vatSettlementPlan,
} from '@whombat/core/finance';
import type { Db, Tx } from '../../db/client';
import { type FilingAccount, type FilingRow, roleAccount, VAT_ACCOUNT_ROLES } from './facts';
import { type CadenceOn, type PeriodVatMovement, periodVatMovement } from './movement';

type Reader = Db | Tx;

/** What a settlement is weighed against: the VAT accounts' movement and what settlements moved, and the 5g. */
export interface PlanFacts {
  chart: readonly FilingAccount[];
  movement: PeriodVatMovement;
  settlementDay: string;
  fiveGCents: number | null;
  fiveGWhole: number | null;
}

/** The settlement for `filedCents` (whole euros as filed) from the period's facts. */
export function settlementPlanOf(facts: PlanFacts, filedCents: number): VatSettlementPlan {
  const day = facts.settlementDay;
  return vatSettlementPlan({
    vatAccounts: facts.chart
      .filter((a) => a.role !== null && VAT_ACCOUNT_ROLES.has(a.role))
      .map((a) => ({
        code: a.code,
        movement: facts.movement.vat.get(a.id)?.movement ?? 0,
        settled: facts.movement.vat.get(a.id)?.settled ?? 0,
      })),
    settlementCode: roleAccount(facts.chart, 'vat_settlement', day)?.code ?? null,
    settlementSettled: facts.movement.settlementSettled,
    roundingCode: roleAccount(facts.chart, 'rounding', day)?.code ?? null,
    roundingSettled: facts.movement.roundingSettled,
    suspenseCode: roleAccount(facts.chart, 'suspense', day)?.code ?? null,
    computedCents: facts.fiveGCents ?? 0,
    computedWhole: facts.fiveGWhole ?? 0,
    filedCents,
  });
}

/**
 * The settlement a filed return still needs, as the books stand now: the movement up to its cut-off (what was booked
 * later is a correction, not part of what it settles), the settlements in force whenever booked, its frozen 5g and the
 * day a settlement may be booked on now. `nothing` once it is settled; for a return marked filed without a 5g, nothing
 * is drafted.
 */
export async function filedSettlementPlan(
  db: Reader,
  adminId: string,
  row: FilingRow,
  chart: readonly FilingAccount[],
  cadenceOn: CadenceOn,
  closed: ReadonlySet<PeriodKey>,
): Promise<{ plan: VatSettlementPlan; settlementDay: string }> {
  const settlementDay = vatSettlementDay(periodRange(row.periodKey).to, closed);
  if (row.fiveG === null) return { plan: { kind: 'nothing' }, settlementDay };
  const movement = await periodVatMovement(db, adminId, row.periodKey, chart, {
    cadenceOn,
    upToEntry: row.cutoffEntryNumber,
  });
  const plan = settlementPlanOf(
    {
      chart,
      movement,
      settlementDay,
      fiveGCents: row.computedFiveGCents,
      fiveGWhole: row.computedFiveG === null ? null : row.computedFiveG / 100,
    },
    row.fiveG,
  );
  return { plan, settlementDay };
}
