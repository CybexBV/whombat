/**
 * A document's draft at a rate the owner gives (docs/architecture/finance.md, “ECB rates”): `finance.proposalsUpdate`
 * with `fxRate` converts every line in the invoice's currency again at that rate (core's `linesAtFxRate`), the rest of
 * the draft as it is, so an account or VAT the owner chose stays. The rate is then the owner's (`manual`) and the draft
 * no longer names an ECB day, unless it is the ECB rate the document takes today: then the draft is back on the ECB's
 * rate and day.
 */

import type { ProposalLine } from '@whombat/core';
import { linesAtFxRate } from '@whombat/core/finance';
import { and, eq } from 'drizzle-orm';
import type { Tx } from '../../db/client';
import { financeAccounts, financeAdministrations, financeDossiers } from '../../db/schema/index';
import { badRequest } from '../../lib/errors';
import { dossierEcbRate } from '../fx/rates';
import type { ProposalRow } from '../views';

export const FX_CHANGE_WORDS = {
  notBoth: 'Change the lines or the rate, one at a time.',
  notDocument: 'Only a document’s draft takes a new rate here.',
  not_a_rate: 'The rate must be a number above zero.',
  no_foreign_lines: 'This draft has no amounts in another currency.',
  currencies: 'This draft has amounts in more than one other currency.',
  too_small: 'At this rate a line would come to nothing. Check the rate.',
} as const;

/**
 * The draft's lines at `rate`, as the owner's, or as the ECB's when `rate` is the ECB rate the document takes, with the
 * ECB day the draft then names. Throws `bad_request` with words when they can't be.
 */
export async function linesAtOwnersRate(
  tx: Tx,
  row: Pick<ProposalRow, 'adminId' | 'dossierId' | 'lines'>,
  rate: string,
): Promise<{ lines: ProposalLine[]; fxDate: string | null }> {
  if (!row.dossierId) throw badRequest(FX_CHANGE_WORDS.notDocument);
  const [admin] = await tx
    .select({ baseCurrency: financeAdministrations.baseCurrency })
    .from(financeAdministrations)
    .where(eq(financeAdministrations.id, row.adminId));
  const [rounding] = await tx
    .select({ code: financeAccounts.code })
    .from(financeAccounts)
    .where(and(eq(financeAccounts.adminId, row.adminId), eq(financeAccounts.role, 'rounding')))
    .limit(1);
  const [dossier] = await tx
    .select({
      burrowId: financeDossiers.burrowId,
      adminId: financeDossiers.adminId,
      fields: financeDossiers.fields,
    })
    .from(financeDossiers)
    .where(eq(financeDossiers.id, row.dossierId));
  const ecb = dossier ? await dossierEcbRate(tx, dossier) : null;
  // Equal values, however written (`0.5`, `0.50`): both are at most ten decimals, so they parse to the same number.
  const isEcb =
    ecb !== null &&
    Number(ecb.rate) === Number(rate) &&
    row.lines.some((l) => l.sourceCurrency === ecb.currency);
  const out = linesAtFxRate(row.lines, isEcb ? ecb.rate : rate, {
    baseCurrency: admin?.baseCurrency ?? 'EUR',
    roundingCode: rounding?.code ?? null,
    source: isEcb ? 'ecb' : 'manual',
  });
  if (!out.ok) throw badRequest(FX_CHANGE_WORDS[out.refusal]);
  return { lines: out.lines, fxDate: isEcb ? ecb.date : null };
}

/** The ECB day a draft keeps after a change: only while a line still carries the ECB's rate. */
export function keptFxDate(row: Pick<ProposalRow, 'fxDate'>, lines: readonly ProposalLine[]): string | null {
  return row.fxDate && lines.some((l) => l.fxSource === 'ecb') ? row.fxDate : null;
}
