/**
 * A document's draft at a rate the owner gives (docs/architecture/finance.md, “ECB rates”): `finance.proposalsUpdate`
 * with `fxRate`. A draft as booking made it (its lines exactly what drafting the document at the rate it holds makes)
 * is drafted again at the new rate, so a line the old rate left out comes back. Any other is converted line by line
 * (core's `linesAtFxRate`), the rest of the draft as it is, so an account or VAT the owner chose stays; a draft that
 * can't be converted exactly (an amount changed in euros) is refused with words, never booked with the difference in
 * rounding. The rate is then the owner's (`manual`, `fxFrom` person) and the draft names no ECB day, unless it is the
 * rate the document takes by itself today (the ECB's, or a linked credit note's invoice's): then the draft is back on
 * that rate, its day and its origin, and a credit note follows its invoice again.
 */

import type { ProposalLine } from '@whombat/core';
import { isFxRate, linesAtFxRate, sameFxRate } from '@whombat/core/finance';
import { eq } from 'drizzle-orm';
import type { Tx } from '../../db/client';
import { financeAccounts, financeDossiers } from '../../db/schema/index';
import { badRequest } from '../../lib/errors';
import { documentRate } from '../fx/dossier-rate';
import type { HeldRate } from '../fx/held';
import { booksCurrencyOf } from '../fx/rates';
import type { ProposalRow } from '../views';
import { type DossierRow, dossierDraft } from './dossiers';
import { FX_CHANGE_WORDS, fxRefusal } from './fx-refusal';

/** A draft's lines at a new rate, the ECB day they then name, and where that rate came from. */
export interface AtRate {
  lines: ProposalLine[];
  fxDate: string | null;
  fxFrom: NonNullable<ProposalRow['fxFrom']>;
}

/**
 * The draft's lines at `rate`, as the owner's, or as the rate the document takes by itself when `rate` is that one (the
 * ECB's, or a linked credit note's invoice's), with the ECB day the draft then names. Throws `bad_request` with words
 * and a reason when they can't be.
 */
export async function linesAtOwnersRate(
  tx: Tx,
  burrowId: string,
  row: Pick<ProposalRow, 'adminId' | 'dossierId' | 'lines'>,
  rate: string,
): Promise<AtRate> {
  if (!row.dossierId) throw badRequest(FX_CHANGE_WORDS.notDocument);
  if (!isFxRate(rate)) throw fxRefusal('not_a_rate');
  const baseCurrency = (await booksCurrencyOf(tx, row.adminId)) ?? 'EUR';
  const accounts = await tx
    .select({ code: financeAccounts.code, type: financeAccounts.type, role: financeAccounts.role })
    .from(financeAccounts)
    .where(eq(financeAccounts.adminId, row.adminId));
  const [dossier] = await tx.select().from(financeDossiers).where(eq(financeDossiers.id, row.dossierId));
  const own = dossier ? await documentRate(tx, dossier) : null;
  const currency = dossier?.fields.currency;
  const isOwn =
    own !== null &&
    sameFxRate(own.rate, rate) &&
    row.lines.some((l) => !!currency && l.sourceCurrency === currency);
  const target: HeldRate = isOwn ? own : { rate, source: 'manual', date: null };
  const fxFrom = isOwn ? own.from : 'person';

  const out = linesAtFxRate(row.lines, target.rate, {
    baseCurrency,
    roundingCode: accounts.find((a) => a.role === 'rounding')?.code ?? null,
    source: target.source,
    accounts,
  });
  // A rate that can't be meant is refused whatever the draft is.
  if (!out.ok && out.refusal !== 'not_faithful') throw fxRefusal(out.refusal);
  const again = dossier ? await redrafted(tx, burrowId, dossier, row.lines, target) : null;
  if (again) return { ...again, fxFrom };
  if (!out.ok) throw fxRefusal(out.refusal);
  return { lines: out.lines, fxDate: target.source === 'ecb' ? target.date : null, fxFrom };
}

/** The one rate and source a draft's foreign lines hold, or null when they hold more than one. */
function heldRateOf(lines: readonly ProposalLine[]): HeldRate | null {
  const foreign = lines.filter((l) => l.sourceCurrency && l.fxRate);
  const first = foreign[0];
  if (!first?.fxRate || !first.fxSource) return null;
  const one = foreign.every(
    (l) =>
      l.sourceCurrency === first.sourceCurrency &&
      sameFxRate(l.fxRate, first.fxRate) &&
      l.fxSource === first.fxSource,
  );
  return one ? { rate: first.fxRate, source: first.fxSource, date: null } : null;
}

/** A line as drafting writes it, whatever order its keys came back from the database in. */
const lineKey = (l: ProposalLine) =>
  JSON.stringify([
    l.accountCode,
    l.debit,
    l.credit,
    l.description,
    l.vatCode,
    l.vatRate,
    l.vatBase,
    l.sourceCurrency,
    l.sourceAmount,
    l.fxRate,
    l.fxSource,
    l.counterpartyId,
    l.itemRef,
    l.documentId,
    l.bankLineId,
    l.placeholder ?? false,
  ]);

/**
 * The document drafted again at `target`, when its draft is still exactly what drafting it at the rate it holds makes;
 * null otherwise (the owner changed it, or booking would draft it differently now).
 */
async function redrafted(
  tx: Tx,
  burrowId: string,
  dossier: DossierRow,
  lines: readonly ProposalLine[],
  target: HeldRate,
): Promise<{ lines: ProposalLine[]; fxDate: string | null } | null> {
  const held = heldRateOf(lines);
  if (!held) return null;
  const now = await dossierDraft(tx, burrowId, dossier, held);
  if (!now.ok || now.lines.length !== lines.length) return null;
  if (now.lines.some((l, i) => lineKey(l) !== lineKey(lines[i] as ProposalLine))) return null;
  const next = await dossierDraft(tx, burrowId, dossier, target);
  return next.ok && next.lines.length >= 2 ? { lines: next.lines, fxDate: next.fxDate } : null;
}

/** The ECB day a draft keeps after a change: only while a line still carries the ECB's rate. */
export function keptFxDate(row: Pick<ProposalRow, 'fxDate'>, lines: readonly ProposalLine[]): string | null {
  return row.fxDate && lines.some((l) => l.fxSource === 'ecb') ? row.fxDate : null;
}

/**
 * Where a draft's rate comes from after its lines changed: as before while its lines hold the same rate (an account,
 * a description or its VAT chosen keeps a rate it took from its invoice or the ECB), a person's once they hold another.
 */
export function keptFxFrom(
  row: Pick<ProposalRow, 'fxFrom' | 'lines'>,
  lines: readonly ProposalLine[],
): ProposalRow['fxFrom'] {
  const rateOf = (ls: readonly ProposalLine[]) =>
    (
      ls.find((l) => l.itemRef && l.sourceCurrency && l.fxRate) ??
      ls.find((l) => l.sourceCurrency && l.fxRate)
    )?.fxRate ?? null;
  const after = rateOf(lines);
  if (!after || sameFxRate(rateOf(row.lines), after)) return row.fxFrom;
  return 'person';
}
