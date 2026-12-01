/**
 * What the CSV imports share: the file's bytes as text, its rows with the header mapped by the names a column may go
 * by (Dutch and English), amounts read in the currency the file is for and in the notation its own amounts show, and
 * problems as codes with a line.
 *
 * A CSV says nothing about its currency, so the caller names it (the books' base currency; euros for the VAT return)
 * and every amount is read at that currency's scale. A currency the file does name (in a cell, a column of its own or a
 * header) must be that one. The notation comes from the amounts, not the delimiter: a semicolon export can write
 * `1,234.56` and a comma file can quote `1.234,56`.
 */

import type { FinanceDate, ImportProblem } from '@whombat/core';
import {
  type AmountNotation,
  CsvError,
  type CsvParsed,
  currencyExponent,
  isKnownCurrency,
  mapColumns,
  normalizeHeader,
  normalizeName,
  normalizeRegistrationId,
  normalizeVatId,
  parseAmount,
  parseCsv,
  parseDateText,
  parseDecimalText,
} from '@whombat/core/finance';
import { decodeXmlBytes } from './xml';

export const CSV_PROBLEMS_MAX = 200;

export class ProblemList {
  readonly list: ImportProblem[] = [];
  add(code: ImportProblem['code'], at: string | null, blocking = true): void {
    if (this.list.length < CSV_PROBLEMS_MAX)
      this.list.push({ code, at: at ? at.slice(0, 80) : null, blocking });
  }
  get blocking(): boolean {
    return this.list.some((p) => p.blocking);
  }
}

/** A CSV file's text and rows, or a problem when it can't be read as CSV. */
export function readCsv(input: string | Uint8Array, problems: ProblemList): CsvParsed | null {
  // Bytes are decoded as UTF-8, or Windows-1252 when they aren't valid UTF-8, as older exports are.
  const text = typeof input === 'string' ? input : decodeXmlBytes(input);
  try {
    return parseCsv(text);
  } catch (error) {
    if (error instanceof CsvError) {
      problems.add(error.code === 'too_large' ? 'too_large' : 'unreadable', `line ${error.line}`);
      return null;
    }
    throw error;
  }
}

/** The names a column holding the currency may go by. */
const CURRENCY_COLUMN = ['currency', 'currency code', 'valuta', 'munt', 'muntsoort', 'ccy', 'cur'] as const;

/**
 * The column of each field from the first row when it is a header (it names at least the `required` fields), with
 * the data rows after it; null columns when the first row isn't one. A header may name a currency after a column's
 * name (`Debit (EUR)`, `bedrag eur`): the name is read without it, and a currency other than the file's is a problem.
 * A column named `currency` (`valuta`) is found as `currency`.
 */
export function headerColumns<A extends Readonly<Record<string, readonly string[]>>>(
  rows: CsvParsed['rows'],
  aliases: A,
  required: readonly (keyof A & string)[],
  money?: CsvMoney,
  problems?: ProblemList,
): {
  columns: Partial<Record<keyof A & string, number>> & { currency?: number };
  data: CsvParsed['rows'];
} | null {
  const first = rows[0];
  if (!first) return null;
  const named: string[] = [];
  const names = first.cells.map((c) => {
    const { name, currency } = withoutCurrency(c);
    if (currency) named.push(currency);
    return name;
  });
  const columns: Partial<Record<keyof A & string, number>> & { currency?: number } = mapColumns(
    names,
    aliases,
  );
  if (!required.every((k) => columns[k] !== undefined)) return null;
  const currency = names.findIndex((n) => (CURRENCY_COLUMN as readonly string[]).includes(n));
  if (currency >= 0) columns.currency = currency;
  if (money && problems)
    for (const code of new Set(named))
      if (code !== money.code) problems.add('other_currency', `header ${code}`);
  return { columns, data: rows.slice(1) };
}

/** A header cell's name without a currency named after it, and that currency (`Debit (USD)` → `debit`, `USD`). */
function withoutCurrency(cell: string): { name: string; currency: string | null } {
  const sign = /[€£]/.exec(cell)?.[0];
  const words = normalizeHeader(cell).split(' ').filter(Boolean);
  const last = words.at(-1);
  if (words.length > 1 && last && last.length === 3 && isKnownCurrency(last))
    return { name: words.slice(0, -1).join(' '), currency: last.toUpperCase() };
  if (sign) return { name: words.join(' '), currency: sign === '€' ? 'EUR' : 'GBP' };
  return { name: words.join(' '), currency: null };
}

export function cell(cells: readonly string[], index: number | undefined): string {
  return index === undefined ? '' : (cells[index] ?? '').trim();
}

/** The currency a CSV is read in: its code and the decimals of its minor unit. */
export interface CsvMoney {
  code: string;
  exponent: number;
}

export function csvMoney(code: string): CsvMoney {
  return { code: code.toUpperCase(), exponent: currencyExponent(code) };
}

/** The currencies a sign may stand for. */
const SIGNS: Readonly<Record<string, readonly string[]>> = {
  '€': ['EUR'],
  '£': ['GBP'],
  $: ['USD', 'CAD', 'AUD', 'NZD', 'HKD', 'SGD', 'MXN'],
  '¥': ['JPY', 'CNY'],
};

/**
 * What an amount cell says about its currency: `other` when it names a currency other than the file's (`USD 12.50`,
 * `12,50 GBP`, `$ 12`), `unknown` for three letters that are no currency Whombat knows (the amount reader would drop
 * them silently), null when it names none or the file's own.
 */
function cellCurrency(text: string, money: CsvMoney): 'other' | 'unknown' | null {
  for (const [sign, codes] of Object.entries(SIGNS))
    if (text.includes(sign) && !codes.includes(money.code)) return 'other';
  for (const token of text.match(/(?<![A-Za-z])[A-Za-z]{3}(?![A-Za-z])/g) ?? []) {
    const code = token.toUpperCase();
    if (code !== money.code) return isKnownCurrency(code) ? 'other' : 'unknown';
  }
  return null;
}

/** What reading an amount cell gave: minor units, null for an empty cell, or why it can't be taken. */
export type AmountRead = number | null | 'unreadable' | 'other_currency';

/** Reads a file's amount cells in its currency and notation. */
export class CsvAmounts {
  constructor(
    readonly money: CsvMoney,
    readonly notation: AmountNotation,
  ) {}

  read(text: string): AmountRead {
    if (!text.trim()) return null;
    const named = cellCurrency(text, this.money);
    if (named) return named === 'other' ? 'other_currency' : 'unreadable';
    return parseAmount(text, { exponent: this.money.exponent, notation: this.notation }) ?? 'unreadable';
  }

  /** The row's own currency column, when the file has one: empty or the file's currency. */
  rowCurrencyFits(text: string): boolean {
    return !text.trim() || text.trim().toUpperCase() === this.money.code;
  }
}

/**
 * How the file writes its amounts, from the amounts themselves: a cell with both separators, a separator used twice,
 * or a lone one not followed by exactly three digits shows which is the decimal mark (`1.234,50`, `1.234.567`, `12,5`),
 * and so does a cell only one notation reads at the currency's scale (`1.234` is no euro amount in English notation).
 * A file whose cells say both, or whose cells read as two different amounts with nothing to decide (`12,345` in a
 * currency of three decimals), is refused: guessing would move every amount by a factor of a thousand.
 */
export function csvAmounts(
  texts: readonly string[],
  money: CsvMoney,
  problems: ProblemList,
): CsvAmounts | null {
  let nl = 0;
  let en = 0;
  let ambiguous = 0;
  for (const text of texts) {
    if (!text.trim() || cellCurrency(text, money)) continue;
    const shown = notationShown(text);
    if (shown === 'nl') nl++;
    else if (shown === 'en') en++;
    else {
      const asNl = atScale(text, 'nl', money.exponent);
      const asEn = atScale(text, 'en', money.exponent);
      if (asNl === asEn) continue;
      if (asNl === null) en++;
      else if (asEn === null) nl++;
      else ambiguous++;
    }
  }
  if ((nl > 0 && en > 0) || (ambiguous > 0 && nl === 0 && en === 0)) {
    problems.add('unreadable', 'amount notation');
    return null;
  }
  return new CsvAmounts(money, en > 0 ? 'en' : 'nl');
}

/**
 * A cell's amount in one notation, only when it is written at the currency's own scale: `1.000` read in English
 * notation is one euro with zeros past the cents, which an export doesn't write, so it says nothing for English.
 */
function atScale(text: string, notation: AmountNotation, exponent: number): number | null {
  const decimal = parseDecimalText(text, notation);
  if (decimal === null || (decimal.split('.')[1] ?? '').length > exponent) return null;
  return parseAmount(text, { exponent, notation });
}

/** The notation a cell's separators show by themselves, or null when they could be either (`1.234`, `1,234`, `12`). */
function notationShown(text: string): AmountNotation | null {
  const marks = text.replace(/[^\d.,]/g, '');
  const dots = marks.split('.').length - 1;
  const commas = marks.split(',').length - 1;
  if (dots && commas) return marks.lastIndexOf(',') > marks.lastIndexOf('.') ? 'nl' : 'en';
  if (dots > 1) return 'nl';
  if (commas > 1) return 'en';
  const mark = dots ? '.' : commas ? ',' : null;
  if (!mark) return null;
  const after = marks.slice(marks.indexOf(mark) + 1);
  if (after.length === 3) return null;
  return mark === ',' ? 'nl' : 'en';
}

/** The texts of the given columns in every data row: what `csvAmounts` decides the notation from. */
export function amountTexts(data: CsvParsed['rows'], columns: readonly (number | undefined)[]): string[] {
  const out: string[] = [];
  for (const { cells } of data)
    for (const index of columns) if (index !== undefined) out.push(cell(cells, index));
  return out;
}

/**
 * The columns a CSV may say whose figures it holds by (a company's name, VAT id or KVK number). A file that names no
 * business is the business it was uploaded for; one that names one is checked against it (`csvCompanyProblems`).
 */
export const COMPANY_COLUMNS = {
  companyName: [
    'company',
    'company name',
    'bedrijf',
    'bedrijfsnaam',
    'onderneming',
    'administratie',
    'administration',
    'entity',
  ],
  companyVatId: [
    'vat id',
    'vat number',
    'btw id',
    'btw nummer',
    'btw nr',
    'btw identificatienummer',
    'omzetbelastingnummer',
  ],
  companyRegistrationId: [
    'kvk',
    'kvk nummer',
    'kvk nr',
    'coc',
    'coc number',
    'chamber of commerce',
    'registration id',
    'registration number',
    'handelsregisternummer',
  ],
} as const;

/** The columns an opening-balance CSV may name the day it is as of by. */
export const AS_OF_COLUMN = [
  'as of',
  'as of date',
  'as at',
  'peildatum',
  'balance date',
  'balansdatum',
  'opening date',
  'openingsdatum',
] as const;

/** The company a file's rows name, as written (the first time each is given). */
export interface CsvCompany {
  name: string | null;
  vatId: string | null;
  registrationId: string | null;
}

/**
 * The one company a file's rows name, or null when they name none. Rows naming two (another name, VAT id or KVK number
 * than an earlier row) are a problem: one file holds one business's figures.
 */
export function csvCompany(
  data: CsvParsed['rows'],
  columns: { companyName?: number; companyVatId?: number; companyRegistrationId?: number },
  problems: ProblemList,
): CsvCompany | null {
  const fields = [
    ['name', columns.companyName, normalizeName],
    ['vatId', columns.companyVatId, normalizeVatId],
    ['registrationId', columns.companyRegistrationId, normalizeRegistrationId],
  ] as const;
  const out: CsvCompany = { name: null, vatId: null, registrationId: null };
  for (const [field, index, normal] of fields) {
    if (index === undefined) continue;
    const seen = new Set<string>();
    for (const { cells } of data) {
      const text = cell(cells, index);
      const key = normal(text);
      if (!key) continue;
      seen.add(key);
      out[field] ??= text.slice(0, 200);
    }
    if (seen.size > 1) {
      problems.add('other_administration', 'company');
      return null;
    }
  }
  return out.name || out.vatId || out.registrationId ? out : null;
}

/**
 * The one day a file's rows say they are as of, or null when they say none. A day that can't be read, or rows naming
 * two days, are problems: the opening is posted on one day, and the file must be for it.
 */
export function csvAsOf(
  data: CsvParsed['rows'],
  column: number | undefined,
  problems: ProblemList,
): FinanceDate | null {
  if (column === undefined) return null;
  const days = new Set<string>();
  for (const { line, cells } of data) {
    const text = cell(cells, column);
    if (!text) continue;
    const day = parseDateText(text);
    if (day) days.add(day);
    else problems.add('unreadable', `line ${line} as of`);
  }
  if (days.size > 1) problems.add('opening_date', 'as of');
  return days.size === 1 ? ([...days][0] as FinanceDate) : null;
}
