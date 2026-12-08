/**
 * Corrections of returns marked filed, as they still stand. A later return can take in what an earlier one was off by
 * (up to €1,000, which the panel says goes in the next return): what it took in counts in that return's 5g, so the
 * panel, the list for the accountant and the period package name only what is left, and *Mark as filed* offers only
 * what no other return took in yet.
 */
import type { FinanceDate, VatFilingCorrection, VatRubricRow } from '@whombat/core';
import { periodRange, vatCorrection } from '@whombat/core/finance';
import type { Db, Tx } from '../../db/client';
import type { AdministrationRow } from '../views';
import { type DatingContext, filedRubricsNow } from './documents';
import type { FilingRow } from './facts';
import { filingCorrection } from './status';

/** What the other returns marked filed took in of `period`'s correction, in cents. */
export function takenInByOthers(
  filings: Iterable<Pick<FilingRow, 'periodKey' | 'includedCorrections'>>,
  period: string,
): number {
  let taken = 0;
  for (const other of filings) {
    if (other.periodKey === period) continue;
    for (const c of other.includedCorrections) if (c.period === period) taken += c.vat;
  }
  return taken;
}

/**
 * The correction a filed return still needs, given its boxes now (`now`): its 5g's change since it was filed less what
 * other returns took in of it, in whole euros, with the rule for what is left. Null when nothing is left.
 */
export function outstandingCorrection(
  row: FilingRow,
  now: readonly Pick<VatRubricRow, 'rubric' | 'vat' | 'vatWhole'>[],
  today: FinanceDate,
  filings: Iterable<FilingRow>,
): VatFilingCorrection | null {
  const fiveG = now.find((r) => r.rubric === '5g');
  const correction = filingCorrection(row, fiveG?.vatWhole ?? null, today);
  const taken = takenInByOthers(filings, row.periodKey);
  if (taken === 0 || row.computedFiveG === null || fiveG?.vatWhole == null) return correction;
  // Counted in cents, as the returns that took it in counted it, then in whole euros as the return takes it.
  const left = (fiveG.vat ?? 0) - (row.computedFiveGCents ?? row.computedFiveG) - taken;
  const difference = Math.round(left / 100) * 100;
  if (difference === 0) return null;
  const foundOn = row.changeFoundOn ?? null;
  return {
    filedFiveG: row.computedFiveG,
    liveFiveG: fiveG.vatWhole * 100,
    difference,
    foundOn,
    ...vatCorrection(row.periodKey, difference, foundOn, today),
  };
}

export interface CorrectionToTakeIn {
  period: string;
  /** In cents, either way. */
  vat: number;
  foundOn: FinanceDate | null;
}

/**
 * The corrections of returns marked filed before `period` that the return of `period`, filed on `asOf`, may take in:
 * found by then, still going in the next return by the rule as it stood that day, and not taken in by another return
 * yet. In cents, so *Keep aside* counts each once.
 */
export async function correctionsToTakeIn(
  db: Db | Tx,
  admin: AdministrationRow,
  period: string,
  filings: ReadonlyMap<string, FilingRow>,
  asOf: FinanceDate,
  dating: DatingContext,
): Promise<CorrectionToTakeIn[]> {
  const { from } = periodRange(period);
  const out: CorrectionToTakeIn[] = [];
  for (const f of filings.values()) {
    if (f.changeFoundOn === null || f.changeFoundOn > asOf) continue;
    if (f.computedFiveGCents === null || periodRange(f.periodKey).to >= from) continue;
    const now = await filedRubricsNow(db, admin, dating, f);
    const left = outstandingCorrection(f, now, asOf, filings.values());
    if (left?.rule !== 'next_return') continue;
    // The cents the books are off by now, less what other returns took in.
    const vat =
      (now.find((r) => r.rubric === '5g')?.vat ?? 0) -
      f.computedFiveGCents -
      takenInByOthers(filings.values(), f.periodKey);
    if (vat !== 0) out.push({ period: f.periodKey, vat, foundOn: f.changeFoundOn });
  }
  return out.slice(0, 40);
}
