/**
 * Money for Whombat Finance: amounts are integers in the currency's minor unit (cents for EUR), never floats. This
 * file reads amounts people and files write (`1.234,56`, `1,234.56`, `€ 12,-`), keeps sums inside the range where a
 * JavaScript number is still exact, converts between currencies with a decimal rate, and splits an amount over lines
 * without losing a cent. Pure: no I/O, usable on web and mobile.
 */

/**
 * The number of decimals of each currency's minor unit (ISO 4217). A currency missing here is taken to have two, as
 * most do; `isKnownCurrency` tells the two apart for a check that wants a real code. Every currency the ECB quotes a
 * reference rate for is here (IDR, MYR and PHP: two decimals in ISO 4217 list one of 17 September 2026, read 3 December
 * 2026 at six-group.com).
 */
export const CURRENCY_EXPONENTS: Readonly<Record<string, number>> = {
  EUR: 2,
  USD: 2,
  GBP: 2,
  CHF: 2,
  SEK: 2,
  NOK: 2,
  DKK: 2,
  PLN: 2,
  CZK: 2,
  HUF: 2,
  RON: 2,
  BGN: 2,
  CAD: 2,
  AUD: 2,
  NZD: 2,
  CNY: 2,
  HKD: 2,
  SGD: 2,
  INR: 2,
  ZAR: 2,
  TRY: 2,
  MXN: 2,
  BRL: 2,
  ILS: 2,
  AED: 2,
  SAR: 2,
  THB: 2,
  IDR: 2,
  MYR: 2,
  PHP: 2,
  JPY: 0,
  KRW: 0,
  ISK: 0,
  CLP: 0,
  VND: 0,
  XOF: 0,
  XAF: 0,
  UGX: 0,
  PYG: 0,
  BHD: 3,
  KWD: 3,
  OMR: 3,
  JOD: 3,
  TND: 3,
  LYD: 3,
  IQD: 3,
};

/** The decimals of a currency's minor unit; two for a code this list doesn't know. */
export function currencyExponent(code: string | null | undefined): number {
  return code ? (CURRENCY_EXPONENTS[code.toUpperCase()] ?? 2) : 2;
}

/**
 * The decimals of a currency's minor unit, or null for a code this list doesn't know: what reading an amount a file
 * or a person states needs, since guessing two decimals for a currency that has four would misread every amount.
 */
export function knownCurrencyExponent(code: string | null | undefined): number | null {
  return code && Object.hasOwn(CURRENCY_EXPONENTS, code.toUpperCase())
    ? (CURRENCY_EXPONENTS[code.toUpperCase()] as number)
    : null;
}

export function isKnownCurrency(code: string | null | undefined): boolean {
  return !!code && Object.hasOwn(CURRENCY_EXPONENTS, code.toUpperCase());
}

/** An amount left the range where a JavaScript number counts every cent exactly. */
export class MoneyRangeError extends RangeError {
  constructor() {
    super('amount out of the safe integer range');
    this.name = 'MoneyRangeError';
  }
}

export function isSafeMinor(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value);
}

/** The value itself, or a `MoneyRangeError` when it isn't a safe integer. */
export function assertSafeMinor(value: number): number {
  if (!Number.isSafeInteger(value)) throw new MoneyRangeError();
  return value;
}

/** The sum of amounts, refusing (with `MoneyRangeError`) any amount or running total past the safe range. */
export function sumMinor(values: Iterable<number>): number {
  let total = 0;
  for (const value of values) {
    assertSafeMinor(value);
    total += value;
    assertSafeMinor(total);
  }
  return total;
}

export function addMinor(...values: number[]): number {
  return sumMinor(values);
}

// ---------------------------------------------------------------------------------------------------------------
// Reading amounts from text
// ---------------------------------------------------------------------------------------------------------------

/**
 * How the text writes numbers: Dutch (`1.234,56`), English (`1,234.56`), or `auto`, which reads a lone separator
 * followed by three digits (`1.234`, `1,234`) as thousands, the way amounts on invoices almost always mean it.
 */
export type AmountNotation = 'nl' | 'en' | 'auto';

const MINUS = /[−‒–—﹣－]/g;
/** Spaces (`\s` takes the non-breaking ones too) and apostrophes, as thousands separators. */
const SPACES = /[\s']/g;

/**
 * A number from text as a plain decimal string (`-1234.56`), or null when the text isn't one amount. Takes currency
 * signs and codes (`€`, `EUR`), a sign in front, behind (`12,50-`) or as brackets (`(12,50)`), Dutch whole amounts
 * (`12,-`), spaces, apostrophes and the other notation's separators as thousands separators, checking their groups.
 */
export function parseDecimalText(input: string, notation: AmountNotation = 'auto'): string | null {
  let s = input.replace(MINUS, '-').trim();
  if (!s || s.length > 60) return null;
  let negative = false;
  // Peel off currency, signs and brackets from both ends until only the number is left.
  for (let round = 0; round < 6; round++) {
    const before = s;
    if (/^\(.*\)$/.test(s)) {
      negative = !negative;
      s = s.slice(1, -1).trim();
    }
    s = s.replace(/^[€$£¥]\s*/, '').replace(/\s*[€$£¥]$/, '');
    s = s.replace(/^[A-Za-z]{3}(?=[\s\d.,+-]|$)\s*/, '').replace(/(?<=[\d\s.,-])\s*[A-Za-z]{3}$/, '');
    if (s.startsWith('-')) {
      negative = !negative;
      s = s.slice(1).trim();
    } else if (s.startsWith('+')) s = s.slice(1).trim();
    if (s.endsWith('-') && !/[.,]-+$/.test(s)) {
      negative = !negative;
      s = s.slice(0, -1).trim();
    }
    if (s === before) break;
  }
  // A Dutch whole amount: `12,-` or `12,--`.
  s = s.replace(/^(\d[\d. ]*),-+$/, '$1').replace(/^(\d[\d, ]*)\.-+$/, '$1');
  if (!/^[\d.,\s']+$/.test(s) || !/\d/.test(s)) return null;
  const hasSpaceGroups = /\d[\s']\d/.test(s);
  if (/[\s']/.test(s.trim()) && !hasSpaceGroups) return null;
  s = s.trim();

  const dots = count(s, '.');
  const commas = count(s, ',');
  let decimal: '.' | ',' | null = null;
  let group: '.' | ',' | null = null;
  if (dots && commas) {
    decimal = s.lastIndexOf('.') > s.lastIndexOf(',') ? '.' : ',';
    group = decimal === '.' ? ',' : '.';
    if (count(s, decimal) > 1) return null;
  } else if (dots || commas) {
    const sep = dots ? '.' : ',';
    if (count(s, sep) > 1) group = sep;
    else {
      const [intPart = '', fraction = ''] = s.split(sep);
      const groupLike = fraction.length === 3 && /^[1-9]\d{0,2}$/.test(intPart.replace(SPACES, ''));
      const isGroup =
        notation === 'nl'
          ? sep === '.' && groupLike
          : notation === 'en'
            ? sep === ',' && groupLike
            : groupLike;
      if (isGroup && !hasSpaceGroups) group = sep;
      else decimal = sep;
    }
  }
  const [rawInt = '', fraction = ''] = decimal ? s.split(decimal) : [s, ''];
  if (/[^\d]/.test(fraction)) return null;
  const separators = new RegExp(`[\\s'${group === '.' ? '.' : group === ',' ? ',' : ''}]`);
  const groups = rawInt.split(separators);
  if (groups.length > 1) {
    if (groups.some((g, i) => (i === 0 ? !/^\d{1,3}$/.test(g) : !/^\d{3}$/.test(g)))) return null;
  } else if (/[^\d]/.test(rawInt)) return null;
  const digits = groups.join('').replace(/^0+(?=\d)/, '') || '0';
  if (!/\d/.test(digits + fraction)) return null;
  const value = fraction ? `${digits}.${fraction}` : digits;
  return negative && /[1-9]/.test(value) ? `-${value}` : value;
}

function count(s: string, ch: string): number {
  let n = 0;
  for (const c of s) if (c === ch) n++;
  return n;
}

/**
 * A plain decimal string (`-1234.5`) in minor units of a currency with `exponent` decimals. More decimals than the
 * currency has are refused unless they are zeros (`12.500` is 1250 cents) or `round` says to round them half away from
 * zero. Null when out of the safe range.
 */
export function decimalToMinor(decimal: string, exponent = 2, round = false): number | null {
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(decimal.trim());
  if (!m) return null;
  const [, sign = '', whole = '0', written = ''] = m;
  // Zeros past the currency's decimals say nothing more, so they are no reason to refuse or round.
  const fraction = written.length > exponent ? written.replace(/0+$/, '').padEnd(exponent, '0') : written;
  let units: bigint;
  if (fraction.length <= exponent) {
    units = BigInt(whole + fraction.padEnd(exponent, '0'));
  } else {
    if (!round) return null;
    units = roundDiv(BigInt(whole + fraction), 10n ** BigInt(fraction.length - exponent));
  }
  const value = sign === '-' ? -units : units;
  if (value > BigInt(Number.MAX_SAFE_INTEGER) || value < BigInt(Number.MIN_SAFE_INTEGER)) return null;
  return Number(value) || 0;
}

/**
 * An amount read from text in minor units, or null. `exponent` is the currency's (`currencyExponent`), `notation` how
 * the text writes numbers, `round` whether more decimals than the currency has are rounded (unit prices) or refused.
 */
export function parseAmount(
  text: string,
  options: { exponent?: number; notation?: AmountNotation; round?: boolean } = {},
): number | null {
  const decimal = parseDecimalText(text, options.notation ?? 'auto');
  return decimal === null ? null : decimalToMinor(decimal, options.exponent ?? 2, options.round ?? false);
}

/** Minor units as a plain decimal string with the currency's decimals (`-1234.50`), for files and evidence. */
export function minorToDecimal(amount: number, exponent = 2): string {
  assertSafeMinor(amount);
  const negative = amount < 0;
  const digits = String(Math.abs(amount)).padStart(exponent + 1, '0');
  const whole = exponent ? digits.slice(0, -exponent) : digits;
  const fraction = exponent ? digits.slice(-exponent) : '';
  return `${negative ? '-' : ''}${whole}${fraction ? `.${fraction}` : ''}`;
}

/**
 * Whole currency units as a return writes them: `down` rounds towards minus infinity (what is owed comes out lower),
 * `up` towards plus infinity (what may be deducted comes out higher), so both favour the one filing.
 */
export function wholeUnits(amount: number, direction: 'down' | 'up', exponent = 2): number {
  assertSafeMinor(amount);
  const unit = 10 ** exponent;
  return direction === 'down' ? Math.floor(amount / unit) : Math.ceil(amount / unit);
}

// ---------------------------------------------------------------------------------------------------------------
// Rounding, rates and percentages
// ---------------------------------------------------------------------------------------------------------------

/** `numerator / denominator` rounded half away from zero (the denominator positive). */
export function roundDiv(numerator: bigint, denominator: bigint): bigint {
  if (denominator <= 0n) throw new RangeError('denominator must be positive');
  const negative = numerator < 0n;
  const n = negative ? -numerator : numerator;
  const q = n / denominator;
  const r = n % denominator;
  const rounded = r * 2n >= denominator ? q + 1n : q;
  return negative ? -rounded : rounded;
}

/** A whole number of minor units as a JavaScript number, refusing (with `MoneyRangeError`) one past the safe range. */
export function toSafeNumber(value: bigint): number {
  if (value > BigInt(Number.MAX_SAFE_INTEGER) || value < BigInt(Number.MIN_SAFE_INTEGER)) {
    throw new MoneyRangeError();
  }
  return Number(value) || 0;
}

/** A decimal string as an integer and its scale (`'1.0825'` → 10825n, 4), or null when it isn't one. */
export function decimalParts(text: string): { units: bigint; scale: number } | null {
  const m = /^(\d+)(?:\.(\d+))?$/.exec(text.trim());
  if (!m) return null;
  const [, whole = '0', fraction = ''] = m;
  return { units: BigInt(whole + fraction), scale: fraction.length };
}

/** Whether a rate is a usable exchange rate: a positive decimal with at most 9 whole digits and 10 decimals. */
export function isFxRate(rate: string): boolean {
  return /^\d{1,9}(\.\d{1,10})?$/.test(rate) && /[1-9]/.test(rate);
}

/** Whether two rates are the same usable rate, however many zeros each is written with (`'0.9'` and `'0.90'`). */
export function sameFxRate(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b || !isFxRate(a) || !isFxRate(b)) return false;
  const x = decimalParts(a);
  const y = decimalParts(b);
  if (!x || !y) return false;
  const scale = Math.max(x.scale, y.scale);
  return x.units * 10n ** BigInt(scale - x.scale) === y.units * 10n ** BigInt(scale - y.scale);
}

/**
 * An amount in another currency converted to the base currency: `rate` is base currency per unit of the source
 * currency (`'0.9215'` turns USD into EUR), as a decimal string so no float touches it. Rounded half away from zero,
 * once, here. Throws a `RangeError` for a rate that isn't one.
 */
export function convertMinor(
  amount: number,
  rate: string,
  exponents: { from?: number; to?: number } = {},
): number {
  assertSafeMinor(amount);
  if (!isFxRate(rate)) throw new RangeError('not an exchange rate');
  const parts = decimalParts(rate);
  if (!parts) throw new RangeError('not an exchange rate');
  const shift = (exponents.to ?? 2) - (exponents.from ?? 2);
  const numerator = BigInt(amount) * parts.units * 10n ** BigInt(Math.max(0, shift));
  const denominator = 10n ** BigInt(parts.scale) * 10n ** BigInt(Math.max(0, -shift));
  return toSafeNumber(roundDiv(numerator, denominator));
}

/**
 * The rate two amounts imply (`base / source`, base currency per unit of the source), with at most 10 decimals and
 * no trailing zeros: what a bank line that shows both amounts says. Null when either amount is zero or the signs
 * differ.
 */
export function impliedFxRate(
  sourceAmount: number,
  baseAmount: number,
  exponents: { from?: number; to?: number } = {},
): string | null {
  assertSafeMinor(sourceAmount);
  assertSafeMinor(baseAmount);
  if (sourceAmount === 0 || baseAmount === 0 || Math.sign(sourceAmount) !== Math.sign(baseAmount))
    return null;
  const shift = (exponents.to ?? 2) - (exponents.from ?? 2);
  const numerator = BigInt(Math.abs(baseAmount)) * 10n ** 10n * 10n ** BigInt(Math.max(0, -shift));
  const denominator = BigInt(Math.abs(sourceAmount)) * 10n ** BigInt(Math.max(0, shift));
  const scaled = roundDiv(numerator, denominator);
  if (scaled === 0n) return null;
  const digits = scaled.toString().padStart(11, '0');
  const whole = digits.slice(0, -10).replace(/^0+(?=\d)/, '');
  const fraction = digits.slice(-10).replace(/0+$/, '');
  if (whole.length > 9) return null;
  return fraction ? `${whole}.${fraction}` : whole;
}

/** `rate` percent of an amount (`'21'`, `'5.5'`), rounded half away from zero: the VAT over a base. */
export function percentOf(amount: number, rate: string): number {
  assertSafeMinor(amount);
  const parts = decimalParts(rate);
  if (!parts) throw new RangeError('not a percentage');
  return toSafeNumber(roundDiv(BigInt(amount) * parts.units, 100n * 10n ** BigInt(parts.scale)));
}

// ---------------------------------------------------------------------------------------------------------------
// Splitting
// ---------------------------------------------------------------------------------------------------------------

/**
 * An amount split over parts in proportion to `weights` so the parts add up to exactly the amount: each part is
 * rounded towards zero and the cents left over go to the parts with the largest remainders (the first one wins a
 * tie). Weights are non-negative; when they are all zero the amount is split evenly.
 */
export function splitMinor(total: number, weights: readonly number[]): number[] {
  assertSafeMinor(total);
  if (weights.length === 0) throw new RangeError('nothing to split over');
  if (weights.some((w) => !Number.isSafeInteger(w) || w < 0))
    throw new RangeError('weights must be whole and ≥ 0');
  const used = weights.every((w) => w === 0) ? weights.map(() => 1) : weights;
  const sum = used.reduce((a, b) => a + BigInt(b), 0n);
  const magnitude = BigInt(Math.abs(total));
  const shares = used.map((w, index) => {
    const exact = magnitude * BigInt(w);
    return { index, base: exact / sum, remainder: exact % sum };
  });
  let left = magnitude - shares.reduce((a, s) => a + s.base, 0n);
  const order = [...shares].sort((a, b) =>
    a.remainder === b.remainder ? a.index - b.index : a.remainder > b.remainder ? -1 : 1,
  );
  for (const share of order) {
    if (left <= 0n) break;
    if (used[share.index] === 0) continue;
    share.base += 1n;
    left -= 1n;
  }
  const sign = total < 0 ? -1 : 1;
  return shares.map((s) => sign * Number(s.base) || 0);
}

/** An amount split into `parts` parts that differ by at most one minor unit, the larger ones first. */
export function splitEvenly(total: number, parts: number): number[] {
  if (!Number.isInteger(parts) || parts < 1) throw new RangeError('parts must be a whole number ≥ 1');
  return splitMinor(
    total,
    Array.from({ length: parts }, () => 1),
  );
}

/**
 * An amount a person typed to find an invoice (`1391,50`, `1.391,50`, `1,391.50`, `€ 12`) in a currency's minor units,
 * or null when it isn't one or has more decimals than the currency. Either language's way is read: a separator followed
 * by at most two digits is the decimal one, any other separates thousands. In a currency with three decimals the
 * separator before three digits is the decimal one too (`12,345` is how a 12.345 dinar invoice is shown), unless it also
 * stands earlier (`1,391,500`). The box and the apps find the same invoices.
 */
export function searchedAmount(text: string, exponent = 2): number | null {
  const t = text.replace(/[€\s]/g, '');
  if (!/^\d[\d.,]*$/.test(t) || t.length > 20) return null;
  const last = Math.max(t.lastIndexOf(','), t.lastIndexOf('.'));
  const after = last >= 0 ? t.slice(last + 1) : '';
  const decimal =
    last >= 0 && (after.length <= 2 || (after.length <= exponent && t.indexOf(t.charAt(last)) === last));
  const decimals = decimal ? after : '';
  const whole = (decimal ? t.slice(0, last) : t).replace(/[.,]/g, '');
  if (!whole || whole.length > 15) return null;
  const fraction = decimals.replace(/0+$/, '');
  if (fraction.length > exponent) return null;
  const minor = Number(whole) * 10 ** exponent + (fraction ? Number(fraction.padEnd(exponent, '0')) : 0);
  return isSafeMinor(minor) ? minor : null;
}
