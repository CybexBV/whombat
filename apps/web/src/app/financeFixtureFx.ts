/**
 * The ECB's rates in fixture mode (docs/architecture/finance.md, “ECB rates”): an invoice or credit note in pounds or
 * Swiss francs in euro books takes a made-up ECB rate dated its invoice day, and a draft takes a new rate as the box converts it
 * (core's `linesAtFxRate`). Dollars stay without one, so the question for a rate shows too.
 */
import type { FinanceAdministration, FinanceDossier, FinanceEcbRate, FinanceProposal } from '@whombat/core';
import type { FinanceFxRefusal } from '@whombat/core/contracts';
import { linesAtFxRate, sameFxRate } from '@whombat/core/finance';

/** Made-up ECB rates, euros per unit. */
const ECB_RATES: Readonly<Record<string, string>> = { GBP: '1.1990407674', CHF: '1.0638297872' };

/** The fixture's rounding account, which a draft's cent of difference goes on. */
const ROUNDING_CODE = '4990';

/** The documents that take the ECB's rate, as on the box: invoices and credit notes; a receipt keeps the question. */
const ECB_RATE_KINDS: readonly string[] = [
  'purchase_invoice',
  'sales_invoice',
  'purchase_credit_note',
  'sales_credit_note',
];

/** The ECB rate a document takes in fixture mode, or null. */
export function fixtureEcbRate(
  d: FinanceDossier,
  admin: Pick<FinanceAdministration, 'baseCurrency'> | undefined,
): FinanceEcbRate | null {
  const { currency, issueDate } = d.fields;
  const rate = currency ? ECB_RATES[currency] : undefined;
  if (!d.kind || !ECB_RATE_KINDS.includes(d.kind)) return null;
  if (admin?.baseCurrency !== 'EUR' || !currency || !rate || !issueDate) return null;
  return { currency, rate, date: issueDate };
}

/**
 * A draft's lines at `rate` and the ECB day it then names: the ECB's when `rate` is the document's ECB rate, else the
 * owner's. Why not, as the box says it, when the lines can't take it.
 */
export function fixtureAtRate(
  p: Pick<FinanceProposal, 'lines'>,
  rate: string,
  ecb: FinanceEcbRate | null,
): Pick<FinanceProposal, 'lines' | 'fxDate'> | { refused: FinanceFxRefusal } {
  const isEcb = ecb !== null && sameFxRate(ecb.rate, rate);
  const out = linesAtFxRate(p.lines, isEcb ? ecb.rate : rate, {
    baseCurrency: 'EUR',
    roundingCode: ROUNDING_CODE,
    source: isEcb ? 'ecb' : 'manual',
  });
  return out.ok ? { lines: out.lines, fxDate: isEcb ? ecb.date : null } : { refused: `fx_${out.refusal}` };
}
