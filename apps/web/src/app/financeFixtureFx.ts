/**
 * The ECB's rates in fixture mode (docs/architecture/finance.md, “ECB rates”): a document in pounds or Swiss francs in
 * euro books takes a made-up ECB rate dated its invoice day, and a draft takes a new rate as the box converts it
 * (core's `linesAtFxRate`). Dollars stay without one, so the question for a rate shows too.
 */
import type { FinanceAdministration, FinanceDossier, FinanceEcbRate, FinanceProposal } from '@whombat/core';
import { linesAtFxRate } from '@whombat/core/finance';

/** Made-up ECB rates, euros per unit. */
const ECB_RATES: Readonly<Record<string, string>> = { GBP: '1.1990407674', CHF: '1.0638297872' };

/** The fixture's rounding account, which a draft's cent of difference goes on. */
const ROUNDING_CODE = '4990';

/** The ECB rate a document takes in fixture mode, or null. */
export function fixtureEcbRate(
  d: FinanceDossier,
  admin: Pick<FinanceAdministration, 'baseCurrency'> | undefined,
): FinanceEcbRate | null {
  const { currency, issueDate } = d.fields;
  const rate = currency ? ECB_RATES[currency] : undefined;
  if (admin?.baseCurrency !== 'EUR' || !currency || !rate || !issueDate) return null;
  return { currency, rate, date: issueDate };
}

/**
 * A draft's lines at `rate` and the ECB day it then names: the ECB's when `rate` is the document's ECB rate, else the
 * owner's. Null when the lines can't take it.
 */
export function fixtureAtRate(
  p: Pick<FinanceProposal, 'lines'>,
  rate: string,
  ecb: FinanceEcbRate | null,
): Pick<FinanceProposal, 'lines' | 'fxDate'> | null {
  const isEcb = ecb !== null && Number(ecb.rate) === Number(rate);
  const out = linesAtFxRate(p.lines, isEcb ? ecb.rate : rate, {
    baseCurrency: 'EUR',
    roundingCode: ROUNDING_CODE,
    source: isEcb ? 'ecb' : 'manual',
  });
  return out.ok ? { lines: out.lines, fxDate: isEcb ? ecb.date : null } : null;
}
