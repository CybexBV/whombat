/**
 * Card payments as a bank writes them (docs/architecture/finance.md, Bank): ING sends a payment by debit or credit card
 * without a counterparty name, and puts the shop and the moment of paying in the line's words instead, as the card
 * network passed them on: `SHOP NAME CITY CTY DD-MM-YYYY HH:MM TERMINALID: … CARD NO: … TRANSACTION NO.: …` (or with
 * Dutch labels, `KAARTNR:` and `TRANSACTIENR:`), a foreign one with `CURRENCY: …` and the rate after it. A shop that
 * sells through a platform writes `SHOP* WHAT`; a platform that collects for shops (`PAYPAL *SHOP`) puts the shop after
 * the star.
 *
 * This reads the shop's name and the day the card was used from such words, and nothing from any other line. The bank
 * line itself is kept as it came: the name is what To do and the Bank tab show, and what matching weighs, when the bank
 * gave none. Pure.
 */
import type { FinanceDate } from '../domain/finance.js';
import { isCalendarDate } from './periods.js';

/** What a card payment's words say. */
export interface CardPayment {
  /** The shop, as the card network names it (the shop before a platform's star, the shop after a collector's). */
  merchant: string;
  /** The day the card was used, which the bank books a day or two later. */
  day: FinanceDate;
}

/** The label of the card's number: what sets a card payment's words apart from a transfer's. */
const CARD_LABEL = /\b(?:CARD NO|KAARTNR)\b/i;

/** The shop's descriptor, then the moment the card was used: `… DD-MM-YYYY HH:MM`. */
const SHAPE = /^\[?\s*(.+?)\s+(\d{2})-(\d{2})-(\d{4})\s+\d{2}:\d{2}\b/;

/**
 * Platforms that collect card payments for many shops under their own prefix: the shop is the part after the star.
 * Shops that sell through their own platform (`ANTHROPIC* CLAUDE SUB`) keep the part before it.
 */
const COLLECTORS: ReadonlySet<string> = new Set([
  'PAYPAL',
  'SQ',
  'SP',
  'SUMUP',
  'ZTL',
  'IZ',
  'PADDLE',
  'PADDLE.NET',
  'FS',
  '2CO',
  'LS',
  'MOLLIE',
  'STRIPE',
  'CCV',
  'MYPOS',
]);

/** Countries the card network names at the end of a shop's descriptor (ISO 3166 three letters): not the shop's name. */
const COUNTRIES: ReadonlySet<string> = new Set([
  'NLD',
  'BEL',
  'LUX',
  'DEU',
  'FRA',
  'ESP',
  'PRT',
  'ITA',
  'IRL',
  'GBR',
  'AUT',
  'CHE',
  'DNK',
  'SWE',
  'NOR',
  'FIN',
  'ISL',
  'POL',
  'CZE',
  'SVK',
  'SVN',
  'HUN',
  'ROU',
  'BGR',
  'GRC',
  'HRV',
  'EST',
  'LVA',
  'LTU',
  'MLT',
  'CYP',
  'USA',
  'CAN',
  'MEX',
  'BRA',
  'AUS',
  'NZL',
  'SGP',
  'HKG',
  'JPN',
  'CHN',
  'TWN',
  'KOR',
  'IND',
  'ISR',
  'TUR',
  'ARE',
  'ZAF',
]);

/** A descriptor without the country the network wrote at its end, its spaces made single. */
function withoutCountry(text: string): string {
  const words = text.trim().split(/\s+/);
  if (words.length > 1 && COUNTRIES.has(words[words.length - 1] as string)) words.pop();
  return words.join(' ');
}

/** The shop a descriptor names (see the header); null when nothing is left of it. */
function merchantOf(descriptor: string): string | null {
  const star = descriptor.indexOf('*');
  if (star > 0) {
    const before = descriptor.slice(0, star).trim();
    const after = withoutCountry(descriptor.slice(star + 1));
    if (COLLECTORS.has(before.toUpperCase())) return after || before || null;
    return before || after || null;
  }
  return withoutCountry(descriptor) || null;
}

/**
 * The shop and the card's day a card payment's words give (see the header), or null for words of any other kind: a
 * transfer, a direct debit, the bank's own costs.
 */
export function readCardPayment(description: string | null | undefined): CardPayment | null {
  if (!description || !CARD_LABEL.test(description)) return null;
  const shape = SHAPE.exec(description.trim());
  if (!shape) return null;
  const [, descriptor, dd, mm, yyyy] = shape as unknown as [string, string, string, string, string];
  const day = `${yyyy}-${mm}-${dd}`;
  if (!isCalendarDate(day)) return null;
  const merchant = merchantOf(descriptor);
  return merchant ? { merchant: merchant.slice(0, 200), day } : null;
}

/** A bank line as its name and day are read. */
interface NamedLine {
  counterpartyName: string | null;
  description: string | null;
}

/**
 * Whom a bank line paid or was paid by: the name the bank gave, else the shop a card payment's words name; null when
 * neither. What the line shows and matching weighs; the line keeps what the bank sent.
 */
export function bankLineName(line: NamedLine): string | null {
  const given = line.counterpartyName?.trim();
  if (given) return line.counterpartyName;
  return readCardPayment(line.description)?.merchant ?? null;
}

/**
 * The day a payment was made: a card payment's own day from its words, else the day the bank booked it. What matching
 * compares with a document's date.
 */
export function bankLinePaidOn(line: { bookingDate: FinanceDate; description: string | null }): FinanceDate {
  const card = readCardPayment(line.description);
  // The card's day comes before the booking; a day after it would be words of something else.
  return card && card.day <= line.bookingDate ? card.day : line.bookingDate;
}

/** A card payment as a waiting payment's row names it: “Voorbeeld Print, Utrecht · card · 4 Nov 10:42”. */
export interface CardShop {
  /** The shop, in plain capitals (the network writes it in upper case). */
  shop: string;
  /** The place, when the network wrote it apart from the shop's name (two spaces or more between them). */
  place: string | null;
  /** The day and the time (`HH:MM`) the card was used. */
  day: FinanceDate;
  time: string;
}

/** The moment in a card payment's words: `DD-MM-YYYY HH:MM`. */
const MOMENT = /\s(\d{2})-(\d{2})-(\d{4})\s+(\d{2}):(\d{2})\b/;

/**
 * The shop, its place and the moment a card payment's words give, for its row; null for words of any other kind. The
 * network writes the shop's name and place in fixed columns, so a run of spaces parts them; with single spaces the place
 * stays in the name.
 */
export function readCardShop(description: string | null | undefined): CardShop | null {
  const card = readCardPayment(description);
  if (!card || !description) return null;
  const moment = MOMENT.exec(description);
  if (!moment) return null;
  const [, , , , hh, mm] = moment as unknown as [string, string, string, string, string, string];
  const descriptor = description
    .slice(0, moment.index)
    .replace(/^\s*\[?/, '')
    .trim();
  const columns = descriptor.split(/\s{2,}/).filter(Boolean);
  const place =
    columns.length > 1 && !descriptor.includes('*')
      ? withoutCountry(columns.slice(1).join(' ')) || null
      : null;
  const shop = place ? (merchantOf(columns[0] as string) ?? card.merchant) : card.merchant;
  return {
    shop: plainCapitals(shop),
    place: place ? plainCapitals(place) : null,
    day: card.day,
    time: `${hh}:${mm}`,
  };
}

/** Words written all in capitals as a name is (“VOORBEELD PRINT” → “Voorbeeld Print”); other words stay as written. */
export function plainCapitals(text: string): string {
  if (text !== text.toUpperCase() || !/[A-Z]/.test(text)) return text;
  return text
    .toLowerCase()
    .replace(/(^|[\s\-'./&(])(\p{L})/gu, (_, sep: string, ch: string) => sep + ch.toUpperCase());
}
