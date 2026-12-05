/**
 * The ECB's reference rates as euro books use them (Whombat finance.md, “ECB rates”), and a draft's lines converted
 * again at a rate the owner gives. Pure.
 *
 * The ECB quotes each currency per euro (`1.0827` US dollars for one euro), with four or five significant figures, on
 * every TARGET working day around 16:00 CET; nothing on weekends and TARGET closing days (ECB, “Euro foreign exchange
 * reference rates”, read 3 December 2026). A draft holds euros per unit of the invoice's currency (`FxRate`), so the
 * quote is inverted with one fixed rule: one divided by the quote, rounded half up to 10 decimals, the most a rate
 * holds, with trailing zeros left off (`1.0827` gives `0.9236168837`). An invoice takes the rate of its own date, or,
 * on a day the ECB publishes nothing (a weekend, a TARGET closing day), the last one before it across such days only,
 * at most `ECB_RATE_MAX_AGE_DAYS` back (the longest stretch the calendar makes is four days, around Easter). A working
 * day without a quote is never skipped: its rate may still come, or the ECB left the currency out that day, and either
 * way the day before's rate would be the wrong one, so the owner is asked as before.
 */
import type { FinanceSuggestedRate, ProposalLine } from '../domain/finance.js';
import {
  type BookingAccount,
  booksReverseChargeWithoutInput,
  proposalLine,
  reverseChargeMisfits,
  reverseChargePair,
  signedAmount,
  withReverseChargeVat,
} from './booking.js';
import {
  convertMinor,
  currencyExponent,
  decimalParts,
  impliedFxRate,
  isFxRate,
  isKnownCurrency,
  MoneyRangeError,
  roundDiv,
  sumMinor,
  toSafeNumber,
} from './money.js';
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

/**
 * Euros per unit from the ECB's quote (units per euro): `1 / quote`, rounded half up to 10 decimals, trailing zeros
 * left off. Null for a quote that isn't a positive decimal, or whose inverse doesn't fit a rate.
 */
export function invertEcbRate(quote: string): string | null {
  const q = decimalParts(quote);
  if (!q || q.units === 0n) return null;
  const scaled = roundDiv(10n ** BigInt(q.scale + ECB_RATE_DECIMALS), q.units);
  if (scaled === 0n) return null;
  const digits = scaled.toString().padStart(ECB_RATE_DECIMALS + 1, '0');
  const whole = digits.slice(0, -ECB_RATE_DECIMALS).replace(/^0+(?=\d)/, '');
  const fraction = digits.slice(-ECB_RATE_DECIMALS).replace(/0+$/, '');
  const rate = fraction ? `${whole}.${fraction}` : whole;
  return isFxRate(rate) ? rate : null;
}

/** Easter Sunday of `year` in the Gregorian calendar (the anonymous Gregorian algorithm), as `YYYY-MM-DD`. */
function easterSunday(year: number): string {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/**
 * Whether the ECB publishes reference rates on `day` (`YYYY-MM-DD`): a weekday that isn't a TARGET closing day
 * (1 January, Good Friday, Easter Monday, 1 May, 25 and 26 December). Checked on 3 December 2026 against every day the
 * ECB published a US dollar rate from 2015 to then (data-api.ecb.europa.eu, EXR D.USD.EUR.SP00.A): exactly these days.
 */
export function ecbPublishes(day: string): boolean {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  const weekday = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  if (weekday === 0 || weekday === 6) return false;
  const monthDay = day.slice(5);
  if (['01-01', '05-01', '12-25', '12-26'].includes(monthDay)) return false;
  const easter = easterSunday(y);
  return day !== addDays(easter, -2) && day !== addDays(easter, 1);
}

/**
 * The quote an invoice of `invoiceDate` takes: that day's; on a day the ECB publishes nothing, the last one before it,
 * found by stepping back over days the ECB publishes nothing on only, at most `ECB_RATE_MAX_AGE_DAYS`. Null when a day
 * the ECB publishes on comes first without its quote (not out yet, or not published for this currency): the invoice
 * waits for it, or for the owner's rate. A Saturday invoice takes Friday's quote as soon as it is stored.
 */
export function pickEcbRate(quotes: readonly EcbQuote[], invoiceDate: string): EcbQuote | null {
  const byDay = new Map(quotes.map((q) => [q.day, q]));
  for (let back = 0; back <= ECB_RATE_MAX_AGE_DAYS; back++) {
    const day = addDays(invoiceDate, -back);
    const quote = byDay.get(day);
    if (quote) return quote;
    if (ecbPublishes(day)) return null;
  }
  return null;
}

/** A money-out bank line linked to a foreign receipt, for suggesting its implied rate first. */
export interface ReceiptBankLineFact {
  id: string;
  /** Signed minor units in `currency` (negative for money out). */
  amount: number;
  currency: string;
}

/**
 * The rate Whombat suggests for a foreign receipt so the owner can apply it in one tap as their own rate:
 * 1. When linked to a known money-out bank line in the books' currency, that line's implied rate (`bank_line`), so the
 *    booking matches what the bank actually took.
 * 2. Otherwise, in euro books, the box's stored ECB rate of the receipt's day or the last published day before it
 *    (`ecb`).
 * Null when the currency isn't foreign or known, when no stored rate fits, or when the rate would convert the total to
 * zero or overflow.
 */
export function suggestReceiptRate(input: {
  currency: string | null;
  gross: number | null;
  date: string | null;
  booksCurrency: string;
  bankLine?: ReceiptBankLineFact | null;
  ecbQuotes?: readonly EcbQuote[];
}): FinanceSuggestedRate | null {
  const { currency, gross, date, booksCurrency, bankLine, ecbQuotes } = input;
  if (
    !currency ||
    currency === booksCurrency ||
    !isKnownCurrency(currency) ||
    !isKnownCurrency(booksCurrency)
  )
    return null;
  const exponents = { from: currencyExponent(currency), to: currencyExponent(booksCurrency) };
  const fitsGross = (rate: string): boolean => {
    if (!isFxRate(rate)) return false;
    if (gross === null || gross <= 0) return true;
    try {
      return convertMinor(gross, rate, exponents) > 0;
    } catch (err) {
      if (err instanceof MoneyRangeError) return false;
      throw err;
    }
  };
  if (bankLine && bankLine.currency === booksCurrency && bankLine.amount < 0 && gross !== null && gross > 0) {
    const bankAmount = Math.abs(bankLine.amount);
    const rate = impliedFxRate(gross, bankAmount, exponents);
    if (rate && fitsGross(rate)) {
      return { source: 'bank_line', currency, rate, bankAmount, bankLineId: bankLine.id };
    }
  }
  if (booksCurrency === 'EUR' && date && ecbQuotes && ecbQuotes.length > 0) {
    const picked = pickEcbRate(ecbQuotes, date);
    const rate = picked ? invertEcbRate(picked.quote) : null;
    if (picked && rate && fitsGross(rate)) {
      return { source: 'ecb', currency, rate, date: picked.day };
    }
  }
  return null;
}

/** Why a draft's lines can't be converted again. */
export type FxChangeRefusal =
  | 'not_a_rate'
  | 'no_foreign_lines'
  | 'currencies'
  | 'too_small'
  | 'too_large'
  | 'not_faithful';

const foreignOf = (l: ProposalLine): boolean =>
  l.sourceCurrency !== null && l.sourceAmount !== null && l.fxRate !== null;

/** A line in the books' currency alone, on no open item or bank line: what conversion leaves as rounding looks so. */
const plainOf = (l: ProposalLine): boolean =>
  l.sourceCurrency === null &&
  l.sourceAmount === null &&
  l.fxRate === null &&
  l.itemRef === null &&
  l.bankLineId === null;

const largestOf = (lines: readonly ProposalLine[]): ProposalLine | null =>
  lines.reduce<ProposalLine | null>(
    (best, l) => (!best || Math.abs(signedAmount(l)) > Math.abs(signedAmount(best)) ? l : best),
    null,
  );

type FxChange = { ok: true; lines: ProposalLine[] } | { ok: false; refusal: FxChangeRefusal };
const refuse = (refusal: FxChangeRefusal): FxChange => ({ ok: false, refusal });

/**
 * A draft's lines with every line in another currency converted again at `rate` (books' currency per unit), with
 * `source` (the owner's: `manual`). Only a draft that still holds every amount in that currency converts faithfully:
 * its lines in that currency add up to nothing there, and every other line is rounding a conversion made (on the
 * rounding account, `roundingCode`, or without one beside the largest line, as drafting puts it). Each line is then
 * its own foreign amount at the new rate, rounded as drafting does (`convertMinor`); one that comes to nothing goes,
 * as drafting leaves it out (it is worth less than half a cent); its VAT base follows its group's main line; and the
 * rounding is made again, so a balanced draft stays balanced.
 *
 * With `accounts`, a reverse-charge purchase whose pair came to nothing at the old rate gets it back when its VAT on
 * the foreign amount is worth a cent at the new one (`withReverseChargeVat`): the pair nets to nothing, so the lines
 * balancing in their own currency would never show it missing.
 *
 * Anything else is `not_faithful`, never converted: an amount the owner changed in the books' currency (its foreign
 * amount is gone), a line an earlier rate left out that would be worth something now, or a reverse-charge pair that
 * would no longer fit its purchase (checked when `accounts` are given). Converting those would put real cost or VAT
 * into rounding.
 */
export function linesAtFxRate(
  lines: readonly ProposalLine[],
  rate: string,
  options: {
    baseCurrency: string;
    roundingCode: string | null;
    source?: NonNullable<ProposalLine['fxSource']>;
    accounts?: readonly Pick<BookingAccount, 'code' | 'type' | 'role'>[];
  },
): FxChange {
  if (!isFxRate(rate)) return refuse('not_a_rate');
  const foreign = lines.filter(foreignOf);
  if (foreign.length === 0) return refuse('no_foreign_lines');
  const currency = foreign[0]?.sourceCurrency as string;
  if (foreign.some((l) => l.sourceCurrency !== currency)) return refuse('currencies');
  const exponents = { from: currencyExponent(currency), to: currencyExponent(options.baseCurrency) };
  const source = options.source ?? 'manual';

  const largest = largestOf(foreign.filter((l) => l.itemRef === null));
  const isRounding = (l: ProposalLine) =>
    plainOf(l) &&
    (options.roundingCode
      ? l.accountCode === options.roundingCode
      : !!largest &&
        l.accountCode === largest.accountCode &&
        l.vatCode === largest.vatCode &&
        l.vatRate === largest.vatRate);
  const rounding = lines.filter(isRounding);

  try {
    // Each foreign line at the new rate, keyed by its place in the draft.
    const converted = new Map<number, number>();
    for (const [i, l] of lines.entries()) {
      if (!foreignOf(l)) continue;
      const sign = signedAmount(l) < 0 ? -1 : 1;
      converted.set(i, convertMinor(sign * (l.sourceAmount as number), rate, exponents));
    }
    // An open item that comes to nothing, or a whole draft that does, is a rate that can't be meant.
    const amounts = [...converted.entries()];
    if (amounts.every(([, a]) => a === 0) || amounts.some(([i, a]) => a === 0 && lines[i]?.itemRef))
      return refuse('too_small');

    if (lines.some((l) => !foreignOf(l) && !isRounding(l))) return refuse('not_faithful');
    // Each conversion is off by half a cent at most: more on the rounding lines is something else.
    if (sumMinor(rounding.map((l) => Math.abs(signedAmount(l)))) > foreign.length)
      return refuse('not_faithful');
    // In their own currency the lines add up to nothing, unless one was changed or a rate left one out.
    const own = sumMinor(foreign.map((l) => Math.sign(signedAmount(l)) * (l.sourceAmount as number)));
    if (own !== 0) return refuse('not_faithful');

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
      const a = decimalParts(from);
      const b = decimalParts(rate);
      if (!a || !b || a.units === 0n) return base;
      return toSafeNumber(
        roundDiv(BigInt(base) * b.units * 10n ** BigInt(a.scale), a.units * 10n ** BigInt(b.scale)),
      );
    };

    let out: ProposalLine[] = lines.flatMap((l, i) => {
      const amount = converted.get(i);
      if (amount === undefined || amount === 0) return [];
      const base =
        l.vatBase === null
          ? null
          : Math.sign(l.vatBase) * (mainBase(l) ?? Math.abs(scaled(l.vatBase, l.fxRate as string)));
      return [
        {
          ...l,
          debit: amount > 0 ? amount : 0,
          credit: amount < 0 ? -amount : 0,
          vatBase: base,
          fxRate: rate,
          fxSource: source,
        },
      ];
    });

    // The rounding made again, where drafting puts it.
    const left = sumMinor(out.map(signedAmount));
    if (left !== 0) {
      const ref = rounding[0] ?? out.find((l) => l.itemRef) ?? out[0];
      const party = { counterpartyId: ref?.counterpartyId ?? null, documentId: ref?.documentId ?? null };
      if (options.roundingCode)
        out.push(proposalLine(options.roundingCode, -left, { description: '', ...party }));
      else {
        const beside = largestOf(out.filter((l) => l.itemRef === null));
        if (!beside) return refuse('not_faithful');
        out.push(
          proposalLine(beside.accountCode, -left, {
            description: beside.description,
            vatCode: beside.vatCode,
            vatRate: beside.vatRate,
            counterpartyId: beside.counterpartyId,
            documentId: beside.documentId,
          }),
        );
      }
    }
    if (options.accounts) {
      const accounts = options.accounts;
      // A draft that books reverse charge without input VAT (a KOR or exempt day) keeps that way at the new rate: its VAT
      // due line alone fits, and a pair made again is cost and VAT due, never input VAT.
      const noInputVat = booksReverseChargeWithoutInput(lines, accounts);
      const misfits = (ls: readonly ProposalLine[]) =>
        reverseChargeMisfits(ls, accounts, options.baseCurrency, { allowNoInputVat: noInputVat });
      // A reverse-charge purchase whose VAT came to nothing at the old rate may be worth a cent at this one: its pair is
      // made again, as choosing the VAT makes it (last first, so each pair goes in beside its own line).
      for (const i of misfits(out).reverse()) {
        if (reverseChargePair(out, i, accounts)) continue;
        const made = withReverseChargeVat(out, i, {
          accounts,
          baseCurrency: options.baseCurrency,
          noInputVat,
        });
        if (made.ok) out = made.lines;
      }
      if (misfits(out).length > misfits(lines).length) return refuse('not_faithful');
    }
    return { ok: true, lines: out };
  } catch (err) {
    if (err instanceof MoneyRangeError) return refuse('too_large');
    throw err;
  }
}
