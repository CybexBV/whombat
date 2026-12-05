/**
 * The ECB's rates in fixture mode (docs/architecture/finance.md, “ECB rates”): an invoice or credit note in pounds or
 * Swiss francs in euro books takes a made-up ECB rate dated its invoice day, and a draft takes a new rate as the box converts it
 * (core's `linesAtFxRate`). Dollars stay without one, so the question for a rate shows too.
 */
import type {
  FinanceAdministration,
  FinanceBankLine,
  FinanceDossier,
  FinanceEcbRate,
  FinanceProposal,
  FinanceSuggestedRate,
} from '@whombat/core';
import type { FinanceFxRefusal } from '@whombat/core/contracts';
import { linesAtFxRate, sameFxRate, suggestReceiptRate } from '@whombat/core/finance';

/** Made-up ECB rates, euros per unit (for invoices/credit notes; USD intentionally omitted so manual rate shows). */
const ECB_RATES: Readonly<Record<string, string>> = { GBP: '1.1990407674', CHF: '1.0638297872' };

/** Made-up ECB per-EUR quotes stored for foreign receipt suggestions (`1 EUR = X foreign`). */
const STORED_ECB_PER_EUR: Readonly<Record<string, string>> = {
  USD: '1.1494',
  GBP: '0.8340',
  CHF: '0.9400',
};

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

/** One-tap suggested rate for a foreign receipt in fixture mode: linked bank line first, else stored ECB. */
export function fixtureSuggestedRate(
  d: FinanceDossier,
  admin: Pick<FinanceAdministration, 'baseCurrency'> | undefined,
  lines: readonly FinanceBankLine[],
): FinanceSuggestedRate | null {
  if (d.kind !== 'receipt' || !admin) return null;
  const { currency, issueDate, totalGross } = d.fields;
  if (!currency || !issueDate || currency === admin.baseCurrency) return null;
  const linked = d.receipt?.bankLineId
    ? lines.find((l) => l.id === d.receipt?.bankLineId && l.status !== 'ignored')
    : undefined;
  const quote = STORED_ECB_PER_EUR[currency];
  return suggestReceiptRate({
    currency,
    gross: totalGross,
    date: issueDate,
    booksCurrency: admin.baseCurrency,
    bankLine: linked ? { id: linked.id, amount: linked.amount, currency: linked.currency } : null,
    ecbQuotes: quote ? [{ day: issueDate, quote }] : [],
  });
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
