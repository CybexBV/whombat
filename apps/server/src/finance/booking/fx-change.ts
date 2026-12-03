/**
 * A document's draft at a rate the owner gives (docs/architecture/finance.md, “ECB rates”): `finance.proposalsUpdate`
 * with `fxRate`. A draft as booking made it (its lines exactly what drafting the document at the rate it holds makes)
 * is drafted again at the new rate, so a line the old rate left out comes back. Any other is converted line by line
 * (core's `linesAtFxRate`), the rest of the draft as it is, so an account or VAT the owner chose stays; a draft that
 * can't be converted exactly (an amount changed in euros) is refused with words, never booked with the difference in
 * rounding. The rate is then the owner's (`manual`) and the draft names no ECB day, unless it is the ECB rate the
 * document takes today: then the draft is back on the ECB's rate and day.
 */

import type { ProposalLine } from '@whombat/core';
import { isFxRate, linesAtFxRate, sameFxRate } from '@whombat/core/finance';
import { eq } from 'drizzle-orm';
import type { Tx } from '../../db/client';
import { financeAccounts, financeDossiers } from '../../db/schema/index';
import { badRequest } from '../../lib/errors';
import { dossierEcbRate } from '../fx/dossier-rate';
import type { HeldRate } from '../fx/held';
import { booksCurrencyOf } from '../fx/rates';
import type { ProposalRow } from '../views';
import { type DossierRow, dossierDraft } from './dossiers';
import { FX_CHANGE_WORDS, fxRefusal } from './fx-refusal';

/**
 * The draft's lines at `rate`, as the owner's, or as the ECB's when `rate` is the ECB rate the document takes, with the
 * ECB day the draft then names. Throws `bad_request` with words and a reason when they can't be.
 */
export async function linesAtOwnersRate(
  tx: Tx,
  burrowId: string,
  row: Pick<ProposalRow, 'adminId' | 'dossierId' | 'lines'>,
  rate: string,
): Promise<{ lines: ProposalLine[]; fxDate: string | null }> {
  if (!row.dossierId) throw badRequest(FX_CHANGE_WORDS.notDocument);
  if (!isFxRate(rate)) throw fxRefusal('not_a_rate');
  const baseCurrency = (await booksCurrencyOf(tx, row.adminId)) ?? 'EUR';
  const accounts = await tx
    .select({ code: financeAccounts.code, type: financeAccounts.type, role: financeAccounts.role })
    .from(financeAccounts)
    .where(eq(financeAccounts.adminId, row.adminId));
  const [dossier] = await tx.select().from(financeDossiers).where(eq(financeDossiers.id, row.dossierId));
  const ecb = dossier ? await dossierEcbRate(tx, dossier) : null;
  const isEcb =
    ecb !== null && sameFxRate(ecb.rate, rate) && row.lines.some((l) => l.sourceCurrency === ecb.currency);
  const target: HeldRate = isEcb
    ? { rate: ecb.rate, source: 'ecb', date: ecb.date }
    : { rate, source: 'manual', date: null };

  const out = linesAtFxRate(row.lines, target.rate, {
    baseCurrency,
    roundingCode: accounts.find((a) => a.role === 'rounding')?.code ?? null,
    source: target.source,
    accounts,
  });
  // A rate that can't be meant is refused whatever the draft is.
  if (!out.ok && out.refusal !== 'not_faithful') throw fxRefusal(out.refusal);
  const again = dossier ? await redrafted(tx, burrowId, dossier, row.lines, target) : null;
  if (again) return again;
  if (!out.ok) throw fxRefusal(out.refusal);
  return { lines: out.lines, fxDate: target.date };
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
