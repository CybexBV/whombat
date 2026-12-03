/**
 * The ECB's reference rates as euro books use them (Whombat finance.md, “ECB rates”), and a draft's lines converted
 * again at a rate the owner gives. Pure.
 *
 * The ECB quotes each currency per euro (`1.0827` US dollars for one euro), with four or five significant figures, on
 * every TARGET working day around 16:00 CET; nothing on weekends and TARGET closing days (ECB, “Euro foreign exchange
 * reference rates”, read 3 December 2026). A draft holds euros per unit of the invoice's currency (`FxRate`), so the
 * quote is inverted with one fixed rule: one divided by the quote, rounded half up to 10 decimals, the most a rate
 * holds, with trailing zeros left off (`1.0827` gives `0.9236169761`). An invoice takes the rate of its own date, or
 * the last one before it when the ECB published none that day, at most `ECB_RATE_MAX_AGE_DAYS` older (the longest
 * gap the calendar makes is four days, around Easter); an older one is a currency the ECB stopped quoting, and the
 * owner is asked for a rate as before.
 */
import type { ProposalLine } from '../domain/finance.js';
import { proposalLine, signedAmount } from './booking.js';
import { convertMinor, currencyExponent, isFxRate, roundDiv, sumMinor } from './money.js';
import { addDays } from './periods.js';

/** How many days older than the invoice the last published rate may be. */
export const ECB_RATE_MAX_AGE_DAYS = 7;

/** The decimals of an inverted rate: all an `FxRate` holds. */
export const ECB_RATE_DECIMALS = 10;

/** One day's ECB quote: units of the currency per euro, as the ECB published it. */
export interface EcbQuote {
  day: string;
  quote: string;
}

function decimal(text: string): { units: bigint; scale: number } | null {
  const m = /^(\d+)(?:\.(\d+))?$/.exec(text.trim());
  if (!m) return null;
  const [, whole = '0', fraction = ''] = m;
  return { units: BigInt(whole + fraction), scale: fraction.length };
}

/**
 * Euros per unit from the ECB's quote (units per euro): `1 / quote`, rounded half up to 10 decimals, trailing zeros
 * left off. Null for a quote that isn't a positive decimal, or whose inverse doesn't fit a rate.
 */
export function invertEcbRate(quote: string): string | null {
  const q = decimal(quote);
  if (!q || q.units === 0n) return null;
  const scaled = roundDiv(10n ** BigInt(q.scale + ECB_RATE_DECIMALS), q.units);
  if (scaled === 0n) return null;
  const digits = scaled.toString().padStart(ECB_RATE_DECIMALS + 1, '0');
  const whole = digits.slice(0, -ECB_RATE_DECIMALS).replace(/^0+(?=\d)/, '');
  const fraction = digits.slice(-ECB_RATE_DECIMALS).replace(/0+$/, '');
  const rate = fraction ? `${whole}.${fraction}` : whole;
  return isFxRate(rate) ? rate : null;
}

/**
 * The quote an invoice of `invoiceDate` takes: that day's, else the last one before it within `ECB_RATE_MAX_AGE_DAYS`.
 * `coveredThrough` is the last day the stored quotes are known to be complete for: before it a missing day is a day
 * without a rate (a weekend, a holiday), after it the day's rate may still come, so only an exact day counts. Null
 * when there is none to take yet.
 */
export function pickEcbRate(
  quotes: readonly EcbQuote[],
  invoiceDate: string,
  coveredThrough: string | null,
): EcbQuote | null {
  const exact = quotes.find((q) => q.day === invoiceDate);
  if (exact) return exact;
  if (!coveredThrough || coveredThrough < invoiceDate) return null;
  const oldest = addDays(invoiceDate, -ECB_RATE_MAX_AGE_DAYS);
  let best: EcbQuote | null = null;
  for (const q of quotes) {
    if (q.day > invoiceDate || q.day < oldest) continue;
    if (!best || q.day > best.day) best = q;
  }
  return best;
}

/** Why a draft's lines can't be converted again. */
export type FxChangeRefusal = 'not_a_rate' | 'no_foreign_lines' | 'currencies' | 'too_small';

const foreignOf = (l: ProposalLine): boolean =>
  l.sourceCurrency !== null && l.sourceAmount !== null && l.fxRate !== null;

/**
 * A draft's lines with every line in another currency converted again at `rate` (books' currency per unit), with
 * `source` (the owner's: `manual`). Each line is its own foreign amount at the new rate, rounded as drafting does
 * (`convertMinor`); its VAT base follows its group's main line. What the conversions leave over or short goes onto the
 * rounding account's line (`roundingCode`), or without one onto a line of its own beside the largest line without an
 * open item, as drafting puts it, so a balanced draft stays balanced. Lines in the books' currency stay as they are.
 */
export function linesAtFxRate(
  lines: readonly ProposalLine[],
  rate: string,
  options: {
    baseCurrency: string;
    roundingCode: string | null;
    source?: NonNullable<ProposalLine['fxSource']>;
  },
): { ok: true; lines: ProposalLine[] } | { ok: false; refusal: FxChangeRefusal } {
  if (!isFxRate(rate)) return { ok: false, refusal: 'not_a_rate' };
  const foreign = lines.filter(foreignOf);
  if (foreign.length === 0) return { ok: false, refusal: 'no_foreign_lines' };
  const currency = foreign[0]?.sourceCurrency as string;
  if (foreign.some((l) => l.sourceCurrency !== currency)) return { ok: false, refusal: 'currencies' };
  const exponents = { from: currencyExponent(currency), to: currencyExponent(options.baseCurrency) };
  const source = options.source ?? 'manual';

  // Each foreign line at the new rate, keyed by its place in the draft.
  const converted = new Map<number, number>();
  for (const [i, l] of lines.entries()) {
    if (!foreignOf(l)) continue;
    const signed = signedAmount(l);
    const amount = convertMinor((signed < 0 ? -1 : 1) * (l.sourceAmount as number), rate, exponents);
    if (amount === 0) return { ok: false, refusal: 'too_small' };
    converted.set(i, amount);
  }
  // A group's VAT base is its main line's amount (the line whose base is itself); one whose main line was changed by
  // hand keeps its base in proportion to the rates.
  const mainBase = (l: ProposalLine): number | null => {
    for (const [i, m] of lines.entries()) {
      const amount = converted.get(i);
      if (amount === undefined || m.vatBase === null || l.vatBase === null) continue;
      if (m.vatRate !== l.vatRate || Math.abs(m.vatBase) !== Math.abs(l.vatBase)) continue;
      if (Math.abs(m.vatBase) === Math.abs(signedAmount(m))) return Math.abs(amount);
    }
    return null;
  };
  const scaled = (base: number, from: string): number => {
    const a = decimal(from);
    const b = decimal(rate);
    if (!a || !b || a.units === 0n) return base;
    return Number(
      roundDiv(BigInt(base) * b.units * 10n ** BigInt(a.scale), a.units * 10n ** BigInt(b.scale)),
    );
  };

  const out: ProposalLine[] = lines.map((l, i) => {
    const amount = converted.get(i);
    if (amount === undefined) return l;
    const base =
      l.vatBase === null
        ? null
        : Math.sign(l.vatBase) * (mainBase(l) ?? Math.abs(scaled(l.vatBase, l.fxRate as string)));
    return {
      ...l,
      debit: amount > 0 ? amount : 0,
      credit: amount < 0 ? -amount : 0,
      vatBase: base,
      fxRate: rate,
      fxSource: source,
    };
  });

  const before = sumMinor(lines.map(signedAmount));
  const shift = sumMinor(out.map(signedAmount)) - before;
  if (shift === 0) return { ok: true, lines: out };

  const plain = (l: ProposalLine) => l.sourceCurrency === null && l.itemRef === null && l.bankLineId === null;
  const adjust = (index: number) => {
    const l = out[index] as ProposalLine;
    const signed = signedAmount(l) - shift;
    if (signed === 0) out.splice(index, 1);
    else out[index] = { ...l, debit: signed > 0 ? signed : 0, credit: signed < 0 ? -signed : 0 };
  };
  if (options.roundingCode) {
    const at = out.findIndex((l) => l.accountCode === options.roundingCode && plain(l));
    if (at >= 0) adjust(at);
    else out.push(proposalLine(options.roundingCode, -shift, { description: '' }));
    return { ok: true, lines: out };
  }
  const largest = out
    .filter((l) => foreignOf(l) && l.itemRef === null)
    .reduce<ProposalLine | null>(
      (best, l) => (!best || Math.abs(signedAmount(l)) > Math.abs(signedAmount(best)) ? l : best),
      null,
    );
  if (!largest) return { ok: false, refusal: 'no_foreign_lines' };
  const at = out.findIndex(
    (l) =>
      plain(l) &&
      l.accountCode === largest.accountCode &&
      l.vatCode === largest.vatCode &&
      l.vatRate === largest.vatRate,
  );
  if (at >= 0) adjust(at);
  else
    out.push(
      proposalLine(largest.accountCode, -shift, {
        description: largest.description,
        vatCode: largest.vatCode,
        vatRate: largest.vatRate,
        counterpartyId: largest.counterpartyId,
        documentId: largest.documentId,
      }),
    );
  return { ok: true, lines: out };
}
