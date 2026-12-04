/**
 * A first guess at an invoice's fields from its PDF text, page by page, for a person to check: labels in Dutch and
 * English (factuurnummer / invoice number, factuurdatum / invoice date, vervaldatum / due date, totaal / total,
 * btw / VAT per rate, IBAN, KvK, btw-nummer / VAT number), each value with the page and the words it was read from.
 *
 * Whose an identifier is (a VAT id, a KVK number, an IBAN) is decided when the text says so: the words on its line
 * ("uw btw-nummer", "our VAT number", "betalen op", "incasso") or the block it stands in ("Factuur aan:",
 * "Factuuradres", "Supplier:"), the words first. Or when it is one of the owner's own businesses (`known`): its VAT id,
 * KvK number or name with a legal form anywhere in the text makes it the buyer once someone else is plainly the other
 * party (their VAT id, KvK number or company name), and the supplier when it stands by an IBAN or a KvK number, as an
 * issuer's footer does; its name without the legal form does so on a line of its own above a street and postcode, as an
 * address block without a heading has it. Anything else is listed as unassigned and the field stays empty: a wrong buyer VAT id would
 * route the invoice to the wrong books. Once the buyer is known, the one other VAT id and KvK number are the supplier's
 * (an invoice has two parties), and its name the company name nearest them that isn't the buyer's. Whoever the buyer
 * is, a supplier without a name gets the company name nearest its numbers, or its name without a legal form above its
 * street, postcode and numbers (`issuerName`).
 *
 * Labels are looked up in the text as the file stores it, then in the page's lines as they look (`rows`): some invoices
 * (Google's) draw a column of values apart from their labels. Totals are made to add up (`pdf-totals.ts`); an invoice
 * whose total is below zero and adds up turned round is a credit note.
 */

import type {
  FieldEvidence,
  FinanceDate,
  InvoiceFields,
  InvoiceVatAmount,
  PostalAddress,
} from '@whombat/core';
import {
  addressMatches,
  currencyExponent,
  DATE_PATTERN,
  decimalToMinor,
  emptyInvoiceFields,
  hasLegalForm,
  isKnownCurrency,
  isValidIban,
  isVatIdFormat,
  legalNamesIn,
  normalizeIban,
  normalizeName,
  normalizeRegistrationId,
  normalizeVatId,
  parseAmount,
  parseDateText,
  parseDecimalText,
  partyCountry,
  rateOf,
  sumMinor,
} from '@whombat/core/finance';
import { type AmountLine, settleTotals } from './pdf-totals';

/**
 * One of the owner's businesses as the reader knows it, to tell it on an invoice: its VAT ids, KvK numbers, names and
 * addresses.
 */
export interface KnownBusiness {
  vatIds: readonly string[];
  registrationIds: readonly string[];
  names: readonly string[];
  addresses?: readonly PostalAddress[];
}

export interface PdfFieldGuess {
  fields: InvoiceFields;
  evidence: Record<string, FieldEvidence>;
  /** Identifiers the text shows without saying whose they are. */
  unassigned: { kind: 'vatId' | 'registrationId' | 'iban'; value: string; page: number }[];
}

interface Line {
  page: number;
  index: number;
  text: string;
  /** Which party's block the line stands in, when a heading says so. */
  block: 'supplier' | 'buyer' | null;
  /** On a heading's own line: whether it names the invoice address (`Factuuradres`) or only the party (`Klant:`). */
  opens?: 'invoice_address' | 'party';
}

const PAGES_MAX = 50;

/** A VAT label: the long forms first; a bare `btw` or `VAT` counts only with an id right after it. */
const VAT_LABEL =
  /\b(btw[-\s]?(?:nummer|nr\.?|id|identificatienummer)|vat\s*(?:\/\s*gst\s*)?(?:identification\s*)?(?:number|no\.?|nr\.?|id|reg(?:istration)?\s*(?:number|no\.?)?)|vat\s*\/\s*gst(?:\s*identification)?|omzetbelastingnummer|tax\s*id|btw|vat)\s*[:.]?\s*/gi;
const KVK_LABEL =
  /\b(kvk|kamer\s*van\s*koophandel|coc|chamber\s*of\s*commerce)(?:[-\s]*(?:nummer|nr|number|no))?\.?\s*[:.]?\s*(\d{2}\.?\d{3}\.?\d{3})\b/gi;
/** What an issuer's footer carries beside its own identifiers. */
const ISSUER_CUE = /\b(iban|kvk|coc|chamber\s*of\s*commerce|bic|swift)\b/i;
const BLOCK_LINES = 8;

/**
 * A buyer's heading: the invoice address's words, or a word for the party only as a heading of its own (`Aan:`,
 * `Klant`), never inside a sentence or label (`Aan u geleverd:`, `Klant naam:`, `Customer ID:`).
 */
const BUYER_HEADING =
  /^(?:(?:factuur\s*aan|factuuradres|factureren\s*aan|gefactureerd\s*aan|bill(?:ed)?\s*to|billing\s*address|invoice\s*(?:to|address)|sold\s*to)\b|(?:aan|klant|afnemer|geadresseerde|customer)(?=\s*(?::|$)))\s*:?/i;
/** The headings that name the invoice address: where an invoice has several buyer blocks, theirs is the buyer. */
const INVOICE_ADDRESS_HEADING =
  /^(factuur\s*aan|factuuradres|factureren\s*aan|gefactureerd\s*aan|bill(?:ed)?\s*to|billing\s*address|invoice\s*(?:to|address))\b/i;
const SUPPLIER_HEADING = /^(van|leverancier|verkoper|afzender|from|supplier|seller|vendor)\b\s*:/i;
/** A word right before a label (`uw btw-nummer`, `our VAT number`) or inside it (`btw-nummer afnemer`). */
const BUYER_LEAD = /\b(uw|your|klant|customer|afnemer|buyer|client)(?:['’]s)?[\s:-]*$/i;
const SUPPLIER_LEAD = /\b(ons|onze|our|leverancier|supplier|seller|verkoper|vendor)(?:['’]s)?[\s:-]*$/i;
const BUYER_WORD = /\b(afnemer|klant|customer|buyer)\b/i;
const SUPPLIER_WORD = /\b(leverancier|supplier|seller|verkoper)\b/i;
const PAYEE_CUE =
  /\b(betaal|betalen|betaling|overmaken|over\s+te\s+maken|overmaking|onze\s+rekening|our\s+account|pay|payment|transfer|t\.?\s?n\.?\s?v\.?|ten\s+name\s+van|payable|in\s+favou?r\s+of)\b/i;
const PAYER_CUE =
  /\b(incasso|ge[iï]ncasseerd|afgeschreven|direct debit|machtiging|mandate|uw rekening|your account)\b/i;

/**
 * Money on a line, written with the currency's own decimals (`exponent`): `1.234,56`, `1,234.56`, `12,50`, `€ 12,50-`,
 * `€1.200,-` in euros, `12.500` in dinars, `1,500` or `1,500.00` in yen; never a percentage, a date or part of a longer
 * number.
 */
function moneyPattern(exponent: number): RegExp {
  const fraction =
    exponent === 2
      ? '(?:[.,]\\d{2}(?:-(?!\\d))?|,[-−–—]{1,2}(?!-))'
      : exponent > 0
        ? `[.,]\\d{${exponent}}(?:-(?!\\d))?`
        : '(?:[.,]00)?(?:-(?!\\d))?';
  // A whole amount has no decimals to tell it from other numbers: never one that ends a date or a code, and one
  // thousands separator throughout, so `1,500 150` is two amounts.
  const start = exponent > 0 ? '' : '(?<![\\d.,/-])';
  const groups = exponent > 0 ? '(?:[., \\u00a0]\\d{3})+' : '([., \\u00a0])\\d{3}(?:\\1\\d{3})*';
  return new RegExp(
    `${start}(?:[-−]\\s?)?(?:€|EUR)?\\s?(?<![\\d.,])(?:\\d{1,3}${groups}${fraction}|\\d+${fraction})(?!\\d|[.,/-]\\d)`,
    'g',
  );
}

/** Major currency codes/symbols used to tell a foreign-currency equivalent (`(6326.29 zł)`, `175.19 SEK`, `€3.58`) from the billing currency. */
const TAGGED_CURRENCY_CODES =
  /^(EUR|USD|GBP|CHF|PLN|SEK|DKK|NOK|CAD|AUD|JPY|CZK|HUF|RON|BGN|ISK|CNY|HKD|SGD|NZD)\b/;
const LEADING_TAGGED_CURRENCY =
  /(?:^|[\s(])(€|\$|£|¥|EUR|USD|GBP|CHF|PLN|SEK|DKK|NOK|CAD|AUD|JPY|CZK|HUF|RON|BGN|ISK)\s*$/;

function amountCurrencyTag(raw: string, before: string, after: string): string | null {
  if (/€|EUR/i.test(raw)) return 'EUR';
  const lead = LEADING_TAGGED_CURRENCY.exec(before)?.[1];
  if (lead)
    return lead === '€' ? 'EUR' : lead === '$' ? 'USD' : lead === '£' ? 'GBP' : lead === '¥' ? 'JPY' : lead;
  if (/^€/.test(after)) return 'EUR';
  if (/^\$/.test(after)) return 'USD';
  if (/^£/.test(after)) return 'GBP';
  if (/^z[łl](?![A-Za-z])/i.test(after)) return 'PLN';
  const trail = TAGGED_CURRENCY_CODES.exec(after)?.[1];
  if (trail) return trail;
  return null;
}

function amountsOn(
  text: string,
  exponent: number,
  currency: string | null = null,
): { value: number; raw: string }[] {
  const found: { value: number; raw: string }[] = [];
  for (const match of text.matchAll(moneyPattern(exponent))) {
    const raw = match[0].trim();
    const idx = match.index ?? 0;
    const before = text.slice(Math.max(0, idx - 6), idx);
    const after = text.slice(idx + match[0].length).trimStart();
    if (after.startsWith('%')) continue;
    if (currency) {
      const tag = amountCurrencyTag(raw, before, after);
      if (tag && tag !== currency) continue;
    }
    const value = moneyOf(raw, exponent);
    if (value !== null) found.push({ value, raw });
  }
  return found;
}

/**
 * An amount as the pattern found it, in minor units. With decimals, the last separator is the decimal one (`12.500`
 * dinars are 12.5, not 12 500); a whole amount's separators group thousands, and its `.00` adds nothing.
 */
function moneyOf(raw: string, exponent: number): number | null {
  if (exponent === 0) {
    const decimal = parseDecimalText(raw);
    return decimal === null ? null : decimalToMinor(decimal.replace(/\.0+$/, ''), 0);
  }
  const notation = raw.lastIndexOf('.') > raw.lastIndexOf(',') ? 'en' : 'nl';
  return parseAmount(raw, { exponent, notation });
}

const clip = (text: string, max: number) => (text.length > max ? text.slice(0, max) : text);
const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Lines the supplier's name may stand above its VAT id, in a block without a heading. */
const NAME_ABOVE_LINES = 6;
/** The longest line that may be a title (`Creditnota`, `Credit note 12`). */
const TITLE_MAX = 60;
/** How a receipt names itself, including a shop's thanks for a purchase paid already. */
const RECEIPT_WORDS =
  /\b(kassabon|kwitantie|betaalbewijs|receipt|thanks\s+for\s+your\s+(?:purchase|payment|order)|bedankt\s+voor\s+(?:je|uw)\s+(?:aankoop|bestelling|betaling))\b/i;
/**
 * An invoice that doesn't write `factuur` as a word of its own: a kind of invoice (`Je verzamelfactuur`, `Maandfactuur`,
 * never a pro forma), the word run into the next (`Kopie factuurDatum`), or an invoice's own label (`Factuurnummer:`).
 */
const INVOICE_WORDS = /\b(?!pro-?forma|forma)\p{L}+factuur\b|\b(?:factuurnummer|factuurnr|factuurdatum)\b/iu;
const INVOICE_GLUED = /[Ff]actuur(?=\p{Lu})/u;
/** A title that makes a document an invoice's annex (`Factuurbijlage OP1234`): its lines, never a second invoice. */
const ANNEX_TITLE =
  /^(factuurbijlage|bijlage\s+bij\s+(?:de\s+)?factuur|factuurspecificatie|specificatie\s+bij\s+(?:de\s+)?factuur|invoice\s+(?:attachment|annex|appendix|specification)|(?:attachment|annex|appendix)\s+to\s+invoice)\b/i;
/** How many lines at the top of page 1 may hold the title. */
const TITLE_LINES = 3;
/** Lines around an identifier that tell an issuer's footer from an address block. */
const ISSUER_NEAR_LINES = 2;

/**
 * An invoice number after its label: its first word with a digit, and the next one too when they are one number shown
 * apart (`IN 00000042`, `9ABC0000 00000042`, `ABCDEFGH 0001`), never a date after it.
 */
function invoiceNumberAt(rest: string): string | null {
  const m = /^[#:]?\s*([A-Za-z0-9][A-Za-z0-9_\-/.]{0,40})(?:\s+(\d[A-Za-z0-9_\-/.]{2,30}))?/.exec(rest);
  if (!m?.[1]) return null;
  const first = m[1].replace(/[.]$/, '');
  const second = m[2]?.replace(/[.]$/, '');
  const trailing = rest.slice(m[0].length).trim();
  const apart =
    second !== undefined &&
    !/^\d{1,4}[-/.]\d{1,2}[-/.]\d{1,4}$/.test(second) &&
    ((/^[A-Za-z]{1,4}$/.test(first) && /^\d/.test(second)) ||
      (/[A-Za-z]/.test(first) && /\d/.test(first) && first.length >= 6 && /^\d{6,}$/.test(second)) ||
      (/^[A-Z0-9]{6,12}$/.test(first) && /^0\d{2,7}$/.test(second) && trailing === ''));
  return apart ? `${first} ${second}` : first;
}

/** Column headers that may precede another column's label on a table header line (`Datum: Factuurnummer:`). */
const PRECEDING_HEADER_COLUMNS =
  /^(?:(?:invoice\s+(?:date|number|no\.?)|customer\s+(?:id|no\.?|number)|order\s+(?:id|no\.?|number)|(?:factuur|verval|order|lever|bestel)?datum|(?:klant|debiteur|relatie|factuur|order|bestel)(?:nummer|nr\.?)?|klant|debiteur|order|referentie|kenmerk|pagina|date|customer|client|account|page|reference):?(?:\s+|$))+$/i;
const HEADER_COLUMN_TOKEN =
  /invoice\s+(?:date|number|no\.?)|customer\s+(?:id|no\.?|number)|order\s+(?:id|no\.?|number)|(?:factuur|verval|order|lever|bestel)?datum|(?:klant|debiteur|relatie|factuur|order|bestel)(?:nummer|nr\.?)?|klant|debiteur|order|referentie|kenmerk|pagina|date|customer|client|account|page|reference/gi;

/** Detect an ISO currency code in text, handling currency codes glued to digits (`371,58EUR`) and the word `Euro`. */
function currencyIn(text: string): string | null {
  if (/€|(?<![A-Za-z])EUR\b/.test(text)) return 'EUR';
  if (/\$|(?<![A-Za-z])USD\b/.test(text)) return 'USD';
  if (/£|(?<![A-Za-z])GBP\b/.test(text)) return 'GBP';
  const code = [...text.matchAll(/\b[A-Z]{3}\b/g)].map((m) => m[0]).find(isKnownCurrency);
  if (code) return code;
  return /\beuros?\b/i.test(text) ? 'EUR' : null;
}

/** Summary lines whose currency is the billing currency (ignoring informational VAT conversions in another currency). */
const CURRENCY_SUMMARY_LINE =
  /\b(subtota(?:al|l)|tota(?:al|l)(?:bedrag|prijs)?|amount\s*(?:due|paid)|balance\s*due|te\s*betalen|te\s*voldoen|eindtotaal|eindbedrag|factuurtotaal)\b/i;

/**
 * Guess an invoice's fields from the text of its pages (page 1 first), and the same pages' lines as they look (`rows`,
 * from the PDF reader) for a label whose value the text has elsewhere.
 */
export function guessPdfFields(
  pages: readonly string[],
  rows: readonly string[] = [],
  known: readonly KnownBusiness[] = [],
): PdfFieldGuess {
  const lines = toLines(pages.slice(0, PAGES_MAX));
  const looks = toLines(rows.slice(0, PAGES_MAX));
  // A label's value from the text as stored, else from the lines as they look.
  const find = <T>(label: RegExp, read: (rest: string) => T | null, accept?: (value: T) => boolean) =>
    labelled(lines, label, read, accept) ?? labelled(looks, label, read, accept);
  const all = lines.map((l) => l.text).join('\n');
  const fields = emptyInvoiceFields();
  const evidence: Record<string, FieldEvidence> = {};
  const unassigned: PdfFieldGuess['unassigned'] = [];
  const note = (field: string, line: Line) => {
    evidence[field] = {
      source: 'pdf_text',
      documentId: null,
      page: line.page,
      path: null,
      text: clip(line.text, 300),
    };
  };

  // A credit note says so in a title, not in its small print (`In het geval van creditnota’s …`).
  const typeLine = lines.find(
    (l) =>
      l.text.length <= TITLE_MAX &&
      /\b(creditnota|credit\s*note|creditfactuur|credit\s*invoice)\b(?!['’]s)/i.test(l.text),
  );
  const invoiceLine =
    lines.find((l) => /\b(factuur|invoice)\b/i.test(l.text)) ??
    lines.find((l) => INVOICE_WORDS.test(l.text) || INVOICE_GLUED.test(l.text));
  const receiptLine = lines.find((l) => RECEIPT_WORDS.test(l.text));
  const annexLine = lines.slice(0, TITLE_LINES).find((l) => l.page === 1 && ANNEX_TITLE.test(l.text));
  const typed = annexLine ?? typeLine ?? invoiceLine ?? receiptLine;
  fields.documentType = annexLine
    ? 'unknown'
    : typeLine
      ? 'credit_note'
      : invoiceLine
        ? 'invoice'
        : receiptLine
          ? 'receipt'
          : 'unknown';
  if (typed) note('documentType', typed);

  // The invoice number: the first token with a digit after its label.
  const acceptNumber = (value: string) =>
    /\d/.test(value) && !/^\d{1,4}[-/.]\d{1,2}[-/.]\d{1,4}$/.test(value);
  const headerNumber = (source: readonly Line[]) => {
    for (let i = 0; i + 1 < source.length; i++) {
      const line = source[i] as Line;
      const next = source[i + 1] as Line;
      if (next.page !== line.page) continue;
      // Multi-column header starting with `Factuur / Datum` or `factuur datum klant ...`.
      if (
        /^(?:factuur|invoice)\s*(?:\/\s*(?:datum|date)\b|\s+(?:datum|date|klant|order|debiteur|customer|pakbon)\b)/i.test(
          line.text,
        )
      ) {
        const m = /^([A-Za-z0-9][A-Za-z0-9_\-/.]{2,40})\s*(?:\/|\s)\s*(.+)$/.exec(next.text);
        if (m?.[1] && m[2] && acceptNumber(m[1]) && DATE_PATTERN.test(m[2])) {
          return { value: m[1].replace(/[.]$/, ''), line: next };
        }
      }
      // Label split onto two lines (`Invoice` / `Number 100042`).
      if (/^(?:invoice|factuur)$/i.test(line.text)) {
        const sub = /^(?:number|no\.?|nr\.?|nummer)\s*[:.#]?\s*(.+)$/i.exec(next.text);
        if (sub?.[1]) {
          const v = invoiceNumberAt(sub[1]);
          if (v && acceptNumber(v)) return { value: v, line: next };
        }
      }
    }
    return null;
  };
  const bareNumber = (source: readonly Line[]) => {
    for (const line of source) {
      if (/\b(?:pro-?forma|bijlage|attachment|annex|appendix)\b/i.test(line.text)) continue;
      const m = /(?:^|(\S+)\s+)(?:factuur|invoice)\s+#?([A-Za-z0-9][A-Za-z0-9_\-/.]{2,40})(?=\s|$)/i.exec(
        line.text,
      );
      if (!m?.[2]) continue;
      if (
        m[1] &&
        /^(?:op|voor|van|met|bij|na|per|zie|deze|uw|de|het|een|for|of|to|on|see|from|with|this|your|the|a|an)$/i.test(
          m[1],
        )
      )
        continue;
      const v = m[2].replace(/[.]$/, '');
      if (acceptNumber(v) && (v.match(/\d/g)?.length ?? 0) >= 4 && !/^(?:19|20)\d{2}$/.test(v)) {
        return { value: v, line };
      }
    }
    return null;
  };
  const numberHit =
    find(
      /\b(factuurnummer|factuurnr\.?|factuur[-\s]*(?:nr\.?|nummer)|declaratienummer|declaratienr\.?|creditnota\s*(?:nr\.?|nummer)|creditfactuur[-\s]*(?:nr\.?|nummer)|invoice\s*(?:number|no\.?|nr\.?|id|#)|credit\s*(?:note|invoice)\s*(?:number|no\.?|nr\.?|#)|factuur(?=\s*[:#])|invoice(?=\s*[:#]))\s*[:.#]?\s*/i,
      invoiceNumberAt,
      acceptNumber,
    ) ??
    headerNumber(lines) ??
    headerNumber(looks) ??
    bareNumber(lines) ??
    bareNumber(looks);
  if (numberHit) {
    fields.invoiceNumber = clip(numberHit.value, 80);
    note('invoiceNumber', numberHit.line);
  }

  const dateOf = (rest: string) => {
    const match = DATE_PATTERN.exec(rest);
    return match ? parseDateText(match[0]) : null;
  };
  // Else the date beside the invoice number (`Factuur-nr. 458579733 / 17.06.2026`), never a due date's.
  const besideNumber = (rest: string) => {
    const at = DATE_PATTERN.exec(rest)?.index;
    return at === undefined || /verval|due|betaal|pay|lever|deliver/i.test(rest.slice(0, at))
      ? null
      : dateOf(rest);
  };
  // Or a bare date alone on the line right under the invoice number (`Invoice ID: ...\nJuly 7, 2026`).
  const underNumber = (): { value: FinanceDate; line: Line } | null => {
    if (!numberHit) return null;
    for (const source of [lines, looks]) {
      const idx = source.indexOf(numberHit.line);
      if (idx < 0 || idx + 1 >= source.length) continue;
      const next = source[idx + 1] as Line;
      if (next.page !== numberHit.line.page) continue;
      const parsed = parseDateText(next.text);
      if (parsed) return { value: parsed, line: next };
    }
    return null;
  };
  const issue =
    find(
      /\b(factuurdatum|invoice\s*date|date\s*of\s*invoice|issued\s*(?:at|on|date)|billed\s*on)\b\s*[:.]?\s*/i,
      dateOf,
    ) ??
    find(/(?<!verval|due\s)\b(datum|date)\b\s*[:.]?\s*/i, dateOf) ??
    (numberHit
      ? labelled([numberHit.line], new RegExp(escapeRegExp(numberHit.value)), besideNumber)
      : null) ??
    underNumber();
  if (issue) {
    fields.issueDate = issue.value as FinanceDate;
    note('issueDate', issue.line);
  }
  const due = find(
    /\b(vervaldatum|uiterste\s*betaaldatum|betalen\s*v[óo]{1,2}r|due\s*date|date\s*due|due\s*on|payment\s*due|pay\s*before|payable\s*before)\b\s*[:.]?\s*/i,
    dateOf,
  );
  if (due) {
    fields.dueDate = due.value as FinanceDate;
    note('dueDate', due.line);
  }

  // Prefer the currency on summary/total lines (stripping parenthetical conversions like `(€3.50)`) over footnotes.
  const summaryLines = [...looks, ...lines]
    .filter((l) => CURRENCY_SUMMARY_LINE.test(l.text))
    .map((l) => l.text.replace(/\([^)]*\d[^)]*\)/g, ''))
    .join('\n');
  fields.currency = currencyIn(summaryLines) ?? currencyIn(all);
  // Amounts are read with that currency's own decimals: none in yen, three in dinars.
  const exponent = currencyExponent(fields.currency);

  // Totals: the last amount on the label's line, or on the next line unless the matched line is a multi-column table
  // header (which `settleTotals` reads as a table).
  const itemHeader =
    /\b(omschrijving|beschrijving|product|artikel|aantal|qty|quantity|description|service|period|periode|stuksprijs|eenheidsprijs|prijs\s+per|sku|afbeelding|unit\s*price|item\s*total)\b/i;
  const summaryHeader =
    /\b(btw[-\s]*(?:tarief|grondslag|bedrag|basisbedrag)|base\s*amount)\b|\b(subtota(?:al|l)|excl(?:\.|usief)?\s*btw)\b.*\b(tota(?:al|l)|btw\b)/i;
  const otherTotal = /\b(subtota(?:al|l)|tota(?:al|l)(?:bedrag|prijs)?|te\s*betalen|eindtotaal)\b/i;
  const lastAmount = (rest: string) => amountsOn(rest, exponent, fields.currency).at(-1)?.value ?? null;
  const totalOn = (
    source: readonly Line[],
    label: RegExp,
    accept: (value: number) => boolean = () => true,
    stopAtOtherTotal = false,
  ): { value: number; line: Line } | null => {
    for (let i = 0; i < source.length; i++) {
      const line = source[i] as Line;
      const match = label.exec(line.text);
      if (!match) continue;
      const rawRest = line.text.slice((match.index ?? 0) + match[0].length).trim();
      const rest =
        stopAtOtherTotal && otherTotal.test(rawRest)
          ? rawRest.slice(0, otherTotal.exec(rawRest)?.index ?? 0).trim()
          : rawRest;
      const value = rest ? lastAmount(rest) : null;
      if (value !== null && accept(value)) return { value, line };
      const next = source[i + 1];
      if (next && next.page === line.page) {
        if (itemHeader.test(line.text)) continue;
        if (summaryHeader.test(line.text) && amountsOn(next.text, exponent, fields.currency).length >= 2)
          continue;
        const below = lastAmount(next.text);
        if (below !== null && accept(below)) return { value: below, line: next };
      }
    }
    return null;
  };
  const findTotal = (
    label: RegExp,
    accept: (value: number) => boolean = () => true,
    stopAtOtherTotal = false,
  ) => totalOn(lines, label, accept, stopAtOtherTotal) ?? totalOn(looks, label, accept, stopAtOtherTotal);

  const net = findTotal(
    /\b(subtota(?:al|l)(?!\s*\(?\s*(?:incl|zonder\s+korting))|(?:tota(?:al|l)(?:bedrag|prijs)?|eindtotaal)\s*\(?\s*excl(?:\.|usief|uding)?|net\s*(?:amount|total)|netto(?:bedrag)?)\b/i,
  );
  // What is left to pay (a balance applied, a prepayment) apart from the invoice's total.
  let owed = findTotal(
    /\b(amount\s*due|balance\s*due|nog\s*te\s*betalen|bedrag\s*te\s*incasseren|restbedrag)\b/i,
  );
  const payable = findTotal(/\b(totaal\s*te\s*betalen|te\s*betalen|total\s*due)\b/i);
  // An already-paid invoice prints `Te betalen € 0,00` beside its real total: keep € 0,00 as what is left to pay.
  if (payable && payable.value === 0 && !owed) owed = payable;
  const gross =
    findTotal(
      /\b(tota(?:al|l)(?:bedrag|prijs)?\s*\(?\s*incl(?:\.|usief|uding)?|totaal\s*factuurbedrag|totaal\s*(?:door\s*u\s*)?te\s*voldoen|totaalbedrag(?!\s*\(?\s*excl)|totaalprijs(?!\s*\(?\s*excl)|total\s*amount|factuurtotaal|eindtotaal(?!\s*\(?\s*excl)|(?:factuur)?eindbedrag|grand\s*total)\b/i,
    ) ??
    (payable && payable.value !== 0 ? payable : null) ??
    findTotal(
      /(?<!\b(?:net|sub|tax|taxes|vat|btw)\s+)(?<![a-z])(totaal|total)\b(?!\s*\(?\s*(?:excl|btw|vat|tax|in\s+rekening))/i,
    ) ??
    payable ??
    owed;
  const totalVat = findTotal(
    /\b(totaal\s*btw|btw\s*totaal|total\s*vat|vat\s*total|taxes?\s*total|total\s*tax(?:es)?|btw[-\s]?bedrag|vat\s*amount)\b/i,
    () => true,
    true,
  );
  if (net) {
    fields.totalNet = net.value;
    note('totalNet', net.line);
  }
  if (gross) {
    fields.totalGross = gross.value;
    note('totalGross', gross.line);
  }

  // VAT per rate: a line naming btw or VAT and a percentage (excluding parenthetical included-VAT notes such as
  // `(incl. 9,00% BTW: -9,00)`); two amounts on it are the base and the VAT. From the lines as they look when no
  // stored line has its amount.
  const includedVatNote = /\(\s*incl(?:\.|usief|uding)?\b[^)]*\b(?:btw|vat|omzetbelasting|tax)\b[^)]*\)/gi;
  const ratesOn = (source: readonly Line[]) => {
    const found: { group: InvoiceVatAmount; line: Line }[] = [];
    for (const line of source) {
      const cleaned = line.text.replace(includedVatNote, ' ');
      const rate =
        /\b(?:btw|vat|omzetbelasting|nl-(?:21|9|0|hoog|laag))\b[^%\n]*?(\d{1,2}(?:[.,]\d{1,2})?)\s*%|(\d{1,2}(?:[.,]\d{1,2})?)\s*%\s*(?:btw|vat)\b/i.exec(
          cleaned,
        );
      if (!rate) continue;
      const rateText = (rate[1] ?? rate[2] ?? '').replace(',', '.').replace(/\.0+$/, '');
      if (found.some((f) => f.group.rate === rateText) || found.length >= 10) continue;
      const amounts = amountsOn(cleaned, exponent, fields.currency);
      const vat = amounts.at(-1)?.value;
      if (vat === undefined) continue;
      const base = amounts.length >= 2 ? amounts[0]?.value : undefined;
      found.push({ group: { vatCode: null, rate: rateText, base: base ?? Number.NaN, vat }, line });
    }
    return found;
  };
  const rates = ratesOn(lines);
  const groups: InvoiceVatAmount[] = [];
  for (const { group, line } of rates.length > 0 ? rates : ratesOn(looks)) {
    groups.push(group);
    note(`vat.${groups.length - 1}.vat`, line);
  }
  // One rate without a base on its line: the net total is its base.
  if (groups.length === 1 && Number.isNaN(groups[0]?.base) && fields.totalNet !== null) {
    (groups[0] as InvoiceVatAmount).base = fields.totalNet;
  }
  fields.vat = groups.filter((g) => !Number.isNaN(g.base));
  if (totalVat) {
    fields.totalVat = totalVat.value;
    note('totalVat', totalVat.line);
  } else if (groups.length > 0 && groups.every((g) => !Number.isNaN(g.base))) {
    fields.totalVat = groups.reduce((a, g) => a + g.vat, 0);
  }

  // Totals that don't add up (or aren't all there) are read again together: the amounts that do add up win. A total below
  // zero (an energy bill that pays out, a trade-in credit) is read turned round: when its amounts add up that way (or it
  // has no positive net/VAT opposing the negative total), the document credits them, a credit note.
  const { totalNet: n, totalVat: v, totalGross: g } = fields;
  if (n === null || v === null || g === null || n + v !== g || g < 0) {
    const trySettle = (sign: 1 | -1) => {
      const withAmounts = (source: readonly Line[]): AmountLine<Line>[] =>
        source.map((line) => ({
          line,
          text: line.text,
          amounts: amountsOn(line.text, exponent, fields.currency).map((a) => a.value * sign),
        }));
      return settleTotals(withAmounts(looks)) ?? settleTotals(withAmounts(lines));
    };
    let sign: 1 | -1 = g !== null && g < 0 ? -1 : 1;
    let settled = trySettle(sign);
    if (!settled && fields.documentType === 'credit_note' && sign === 1) {
      sign = -1;
      settled = trySettle(-1);
    }
    if (settled && sign < 0) {
      fields.vat = fields.vat.map((x) => ({ ...x, base: -x.base, vat: -x.vat }));
      if (fields.documentType === 'invoice') {
        fields.documentType = 'credit_note';
        note('documentType', settled.gross.line);
      }
    }
    if (settled) {
      fields.totalNet = settled.net.value;
      if (settled.net.line) note('totalNet', settled.net.line);
      fields.totalVat = settled.vat.value;
      note('totalVat', settled.vat.line);
      fields.totalGross = settled.gross.value;
      note('totalGross', settled.gross.line);
      // Keep VAT per rate only when its VAT matches AND either its bases equal the settled net or every group is
      // internally consistent below the settled net (a taxable part beside a 0% fee).
      const vatSum = sumMinor(fields.vat.map((x) => x.vat));
      const baseSum = sumMinor(fields.vat.map((x) => x.base));
      const consistentPartial =
        fields.vat.length > 0 &&
        baseSum > 0 &&
        baseSum < settled.net.value &&
        fields.vat.every((x) => x.vat > 0 && x.rate !== null && rateOf(x.base, x.vat) === Number(x.rate));
      if (
        fields.vat.length === 0 ||
        vatSum !== settled.vat.value ||
        (baseSum !== settled.net.value && !consistentPartial)
      ) {
        fields.vat = [{ vatCode: null, rate: settled.rate, base: settled.net.value, vat: settled.vat.value }];
        note('vat.0.vat', settled.vat.line);
      }
    } else if (
      fields.documentType === 'invoice' &&
      fields.totalGross !== null &&
      fields.totalGross < 0 &&
      (fields.totalNet === null || fields.totalNet <= 0) &&
      (fields.totalVat === null || fields.totalVat <= 0)
    ) {
      fields.documentType = 'credit_note';
      if (gross) note('documentType', gross.line);
    }
  }
  // VAT per rate whose bases come to less than the amount without VAT, where the totals add up: the rest carries no VAT
  // (`BTW 21% over 10.783,70` under a subtotal of 10.918,70 with a fee in it), a group at 0% of its own.
  const based = sumMinor(fields.vat.map((x) => x.base));
  if (
    fields.vat.length > 0 &&
    fields.vat.every((x) => x.vat > 0 && x.rate !== null && rateOf(x.base, x.vat) === Number(x.rate)) &&
    fields.totalNet !== null &&
    fields.totalVat !== null &&
    fields.totalGross !== null &&
    fields.totalNet + fields.totalVat === fields.totalGross &&
    sumMinor(fields.vat.map((x) => x.vat)) === fields.totalVat &&
    based > 0 &&
    based < fields.totalNet
  ) {
    fields.vat.push({ vatCode: null, rate: '0', base: fields.totalNet - based, vat: 0 });
    const at = evidence.totalNet;
    if (at) evidence[`vat.${fields.vat.length - 1}.vat`] = at;
  }
  fields.amountDue = owed?.value ?? fields.totalGross;
  if (owed) note('amountDue', owed.line);

  // A credit note's amounts are kept positive, the amount credited.
  if (fields.documentType === 'credit_note') {
    for (const key of ['totalNet', 'totalVat', 'totalGross', 'amountDue'] as const) {
      const value = fields[key];
      if (value !== null) fields[key] = Math.abs(value);
    }
    fields.vat = fields.vat.map((g) => ({ ...g, base: Math.abs(g.base), vat: Math.abs(g.vat) }));
  }

  parties(lines, fields, note, unassigned);
  ownParties(lines, looks, fields, note, unassigned, known);
  issuerName(lines, looks, fields, note, unassigned, known);
  reverseChargeWords(lines, fields, note);
  return { fields, evidence, unassigned };
}

/**
 * “Btw verlegd” (also “Btw 21% verlegd”, “omzetbelasting verlegd naar u”) and its kin: the buyer owes the VAT, which the
 * invoice leaves out for that reason. “Verlegd” without “btw” or “omzetbelasting” (a delivery moved to another day)
 * doesn't count.
 */
const REVERSE_CHARGE_WORDS =
  /\b((btw|omzetbelasting)\b[^\n]{0,24}?\bverlegd|verlegde\s*(btw|omzetbelasting)|reverse[-\s]?charged?)\b/i;

/** Where a party is: its VAT id, else its address, else the country of the account it is paid on. */
function placeOf(party: InvoiceFields['supplier']): string | null {
  return (
    partyCountry({ vatId: party.vatId, country: party.address?.country }) ??
    (party.iban ? party.iban.slice(0, 2).toUpperCase() : null)
  );
}

/**
 * Keeps an invoice's reverse-charge words with its VAT, on an invoice that charges none. Between a Dutch supplier and a
 * Dutch buyer, “btw verlegd” means the buyer owes it (domestic reverse charge): each rate carries that code to the
 * draft rather than reading as VAT-free, and an invoice that names no rate gets one over its net total. With a party
 * abroad, or one the invoice doesn't place, the words could mean EU services, goods or an export, which the owner
 * decides: each rate waits on review with the words as its evidence, so a VAT-free code the counterparty taught never
 * books it (only a reverse-charge code it taught does).
 */
function reverseChargeWords(
  lines: readonly Line[],
  fields: InvoiceFields,
  note: (field: string, line: Line) => void,
): void {
  const line = lines.find((l) => REVERSE_CHARGE_WORDS.test(l.text));
  if (!line) return;
  if ((fields.totalVat ?? 0) !== 0 || fields.vat.some((g) => g.vat !== 0)) return;
  const domestic = placeOf(fields.supplier) === 'NL' && placeOf(fields.buyer) === 'NL';
  const vatCode = domestic ? 'nl_reverse_charge' : 'review';
  if (fields.vat.length === 0) {
    const base = fields.totalNet ?? fields.totalGross;
    if (base === null) return;
    fields.vat = [{ vatCode, rate: null, base, vat: 0 }];
  } else {
    fields.vat = fields.vat.map((g) => ({ ...g, vatCode }));
  }
  fields.vat.forEach((_, i) => {
    note(`vat.${i}.vatCode`, line);
  });
}

function toLines(pages: readonly string[]): Line[] {
  const out: Line[] = [];
  pages.forEach((text, p) => {
    let block: Line['block'] = null;
    let left = 0;
    text.split('\n').forEach((raw, index) => {
      // Some PDFs draw a space as a control character (`9ABC0000 00000042` on some invoices): it reads as one.
      const line = raw.replace(/\p{Cc}/gu, ' ').trim();
      if (!line) {
        block = null;
        return;
      }
      let opens: Line['opens'];
      if (BUYER_HEADING.test(line)) {
        block = 'buyer';
        left = BLOCK_LINES;
        opens = INVOICE_ADDRESS_HEADING.test(line) ? 'invoice_address' : 'party';
      } else if (SUPPLIER_HEADING.test(line)) {
        block = 'supplier';
        left = BLOCK_LINES;
        opens = 'party';
      } else if (left-- <= 0) block = null;
      out.push({ page: p + 1, index, text: line, block, ...(opens ? { opens } : {}) });
    });
  });
  return out;
}

/**
 * The first line with a label whose value reads: the rest of the line after the label, else the next line on the
 * same page. Rejoins a label wrapped mid-word across two lines (`Factuurnumm` / `er:`) and aligns columns when other
 * header labels sit before it on a table header row (`Klantnummer Factuurnummer`).
 */
function labelled<T>(
  lines: readonly Line[],
  label: RegExp,
  read: (rest: string) => T | null,
  accept: (value: T) => boolean = () => true,
): { value: T; line: Line } | null {
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] as Line;
    const next = lines[i + 1];
    const match = label.exec(line.text);
    if (!match) {
      // A narrow label column may wrap a word before its colon (`Factuurnumm` / `er:` or `Factuurnumm 123` / `er:`).
      if (next && next.page === line.page && /^[a-z]{1,6}:$/.test(next.text)) {
        if (/^[A-Za-z]+$/.test(line.text)) {
          const joined = `${line.text}${next.text}`;
          if (label.test(joined)) {
            const after = lines[i + 2];
            if (after && after.page === line.page) {
              const below = read(after.text);
              if (below !== null && accept(below)) return { value: below, line: after };
            }
          }
        } else {
          const split = /^([A-Za-z]+)\s+(.+)$/.exec(line.text);
          if (split?.[1] && split[2]) {
            const joined = `${split[1]}${next.text} ${split[2]}`;
            const jm = label.exec(joined);
            if (jm) {
              const rest = joined.slice((jm.index ?? 0) + jm[0].length).trim();
              const value = rest ? read(rest) : null;
              if (value !== null && accept(value)) return { value, line };
            }
          }
        }
      }
      continue;
    }
    const rest = line.text.slice((match.index ?? 0) + match[0].length).trim();
    const value = rest ? read(rest) : null;
    if (value !== null && accept(value)) return { value, line };
    if (next && next.page === line.page) {
      const before = line.text.slice(0, match.index ?? 0).trim();
      if (before && PRECEDING_HEADER_COLUMNS.test(before)) {
        const col = [...before.matchAll(HEADER_COLUMN_TOKEN)].length;
        const tokens = next.text.split(/\s+/);
        if (col > 0 && tokens.length > col) {
          const aligned = read(tokens.slice(col).join(' '));
          if (aligned !== null && accept(aligned)) return { value: aligned, line: next };
        }
      }
      const below = read(next.text);
      if (below !== null && accept(below)) return { value: below, line: next };
    }
  }
  return null;
}

/**
 * Whose an identifier on a line is: a word right before its label or inside the label (`our VAT number` right under
 * `Bill to:` is still the supplier's), else the block it stands in; null when nothing says. `start` and `end` mark the
 * label (the identifier itself when it has none).
 */
function ownerOf(line: Line, text: string, start: number, end: number): 'supplier' | 'buyer' | null {
  const lead = text.slice(Math.max(0, start - 25), start);
  const label = text.slice(start, end);
  const buyer = BUYER_LEAD.test(lead) || BUYER_WORD.test(label);
  const supplier = SUPPLIER_LEAD.test(lead) || SUPPLIER_WORD.test(label);
  if (buyer !== supplier) return buyer ? 'buyer' : 'supplier';
  return line.block;
}

function parties(
  lines: readonly Line[],
  fields: InvoiceFields,
  note: (field: string, line: Line) => void,
  unassigned: PdfFieldGuess['unassigned'],
) {
  const seen = new Set<string>();
  const remember = (kind: PdfFieldGuess['unassigned'][number]['kind'], value: string, page: number) => {
    if (!seen.has(`${kind}:${value}`)) unassigned.push({ kind, value, page });
    seen.add(`${kind}:${value}`);
  };
  const ibanSpans: string[] = [];
  /** VAT ids after a VAT label that nothing says whose they are, with the line each stands on. */
  const loose: { value: string; line: Line }[] = [];
  for (const line of lines) {
    // IBANs: the payee's (the supplier's) when the line asks to pay to it, the payer's when it is debited.
    for (const match of line.text.matchAll(
      /\b[A-Z]{2}\d{2}(?:\s?[A-Z0-9]{4}){2,7}(?:\s?[A-Z0-9]{1,4})?\b/g,
    )) {
      const iban = normalizeIban(match[0]);
      if (!iban || !isValidIban(iban)) continue;
      ibanSpans.push(match[0]);
      const owner =
        line.block ?? (PAYER_CUE.test(line.text) ? 'buyer' : PAYEE_CUE.test(line.text) ? 'supplier' : null);
      if (owner && !fields[owner].iban) {
        fields[owner].iban = iban;
        note(`${owner}.iban`, line);
        if (owner === 'supplier') {
          const named = /\b(?:t\.?\s?n\.?\s?v\.?|ten name van|in favou?r of)\s*:?\s*(.+)$/i.exec(
            line.text,
          )?.[1];
          if (named && !fields.supplier.name) {
            fields.supplier.name = clip(
              named
                .replace(/\s*(?:BIC|SWIFT).*$/i, '')
                .replace(/[\s•·|,;–-]+$/, '')
                .trim(),
              200,
            );
            note('supplier.name', line);
          }
        }
      } else if (!owner) remember('iban', iban, line.page);
    }

    // VAT ids: after a VAT label, or the Dutch shape anywhere.
    let text = line.text;
    for (const span of ibanSpans) text = text.replace(span, ' ');
    const candidates: { value: string; start: number; end: number; labelled: boolean }[] = [];
    for (const label of text.matchAll(VAT_LABEL)) {
      const after = (label.index ?? 0) + label[0].length;
      const rest = text.slice(after);
      // A word may sit between the label and the id (`btw-nummer afnemer: NL…`); it belongs to the label.
      const at = rest.search(/\b[A-Z]{2}[\s.]?\d/);
      // A Dutch label may give the number without its country (`BTW nr.: 000099995B12`).
      const bare = /^[\s:.]*(\d{9}\s?B\s?\d{2})\b/.exec(rest)?.[1];
      if (bare && /btw|omzetbelasting/i.test(label[0])) {
        const id = normalizeVatId(`NL${bare}`);
        if (id && isVatIdFormat(id) && !candidates.some((c) => c.value === id))
          candidates.push({ value: id, start: label.index ?? 0, end: after, labelled: true });
        continue;
      }
      if (at < 0 || at > 25) continue;
      const id = vatIdAtStart(rest.slice(at));
      if (id && !candidates.some((c) => c.value === id)) {
        candidates.push({ value: id, start: label.index ?? 0, end: after + at, labelled: true });
      }
    }
    for (const match of text.matchAll(/\bNL\s?\d{4}\.?\d{2}\.?\d{3}\s?\.?B\.?\s?\d{2}\b/gi)) {
      const id = normalizeVatId(match[0]);
      if (id && isVatIdFormat(id) && !candidates.some((c) => c.value === id)) {
        candidates.push({ value: id, start: match.index ?? 0, end: match.index ?? 0, labelled: false });
      }
    }
    for (const { value, start, end, labelled } of candidates) {
      const owner = ownerOf(line, text, start, end);
      if (owner && !fields[owner].vatId) {
        fields[owner].vatId = value;
        note(`${owner}.vatId`, line);
      } else if (!owner) {
        remember('vatId', value, line.page);
        if (labelled && !loose.some((l) => l.value === value)) loose.push({ value, line });
      }
    }

    // KVK numbers.
    for (const kvk of text.matchAll(KVK_LABEL)) {
      const number = kvk[2]?.replace(/\./g, '');
      if (!number) continue;
      const owner = ownerOf(line, text, kvk.index ?? 0, (kvk.index ?? 0) + kvk[0].length);
      if (owner && !fields[owner].registrationId) {
        fields[owner].registrationId = number;
        note(`${owner}.registrationId`, line);
      } else if (!owner) remember('registrationId', number, line.page);
    }
  }

  // An identifier read as someone's on one line isn't unassigned because another line doesn't say whose.
  const assigned = (kind: PdfFieldGuess['unassigned'][number]['kind'], value: string) =>
    [fields.supplier, fields.buyer].some((party) => party[kind] === value);
  for (let i = unassigned.length - 1; i >= 0; i--) {
    const item = unassigned[i];
    if (item && assigned(item.kind, item.value)) unassigned.splice(i, 1);
  }

  // Names and addresses from the blocks a heading opens. The name is the first line with a legal form before the street
  // (`KernelPanic BV` under the contact `John Pals`), else the first line.
  for (const owner of ['buyer', 'supplier'] as const) {
    // One block per heading; of several (a customer's name, then the invoice address), the invoice address's.
    const all = lines.filter((l) => l.block === owner);
    const headings = all.filter((l) => l.opens);
    const heading = headings.find((l) => l.opens === 'invoice_address') ?? headings[0] ?? all[0];
    if (!heading) continue;
    const from = all.indexOf(heading);
    const until = all.findIndex((l, i) => i > from && l.opens);
    const block = all.slice(from, until < 0 ? undefined : until);
    const pattern = owner === 'buyer' ? BUYER_HEADING : SUPPLIER_HEADING;
    const inline = withoutLabel(heading.text.replace(pattern, '').trim());
    const postcodeIndex = block.findIndex((l) => /\b\d{4}\s?[A-Z]{2}\b/.test(l.text));
    const named = [
      ...(inline ? [{ text: inline, line: heading }] : []),
      ...block
        .slice(1, postcodeIndex > 0 ? postcodeIndex - 1 : 4)
        .map((line) => ({ text: withoutLabel(line.text), line })),
    ];
    const second = block[1];
    const first = inline
      ? { text: inline, line: heading }
      : second
        ? { text: withoutLabel(second.text), line: second }
        : null;
    const chosen = named.find((n) => hasLegalForm(n.text)) ?? first;
    const nameLine = chosen?.line;
    const name = chosen?.text;
    if (name && nameLine && !fields[owner].name && !/\d{4}\s?[A-Z]{2}\b/.test(name)) {
      fields[owner].name = clip(name, 200);
      note(`${owner}.name`, nameLine);
    }
    const postcodeLine = block[postcodeIndex];
    if (postcodeLine && !fields[owner].address) {
      const m = /\b(\d{4}\s?[A-Z]{2})\b\s*(.*)$/.exec(postcodeLine.text);
      const streetLine = block[postcodeIndex - 1];
      const street = streetLine && streetLine !== nameLine && streetLine !== heading ? streetLine.text : null;
      fields[owner].address = {
        street: street ? clip(street, 200) : null,
        postcode: m?.[1] ? m[1].toUpperCase() : null,
        city: m?.[2] ? clip(m[2].trim(), 100) || null : null,
        country: 'NL',
      };
      note(`${owner}.address`, postcodeLine);
    }
  }

  // The supplier's VAT id once the buyer's is read: an invoice has two parties, so the one other VAT id after a VAT
  // label is the supplier's (Google prints its own under its address, without a heading). Its name is the nearest line
  // above it with a legal form. Never the other way round: a wrong buyer VAT id would route to the wrong books.
  const otherVat = unassigned.filter((u) => u.kind === 'vatId');
  const other = otherVat.length === 1 ? loose.find((l) => l.value === otherVat[0]?.value) : undefined;
  if (other && fields.buyer.vatId && !fields.supplier.vatId) {
    fields.supplier.vatId = other.value;
    note('supplier.vatId', other.line);
    unassigned.splice(unassigned.indexOf(otherVat[0] as PdfFieldGuess['unassigned'][number]), 1);
    const at = lines.indexOf(other.line);
    for (let i = at - 1; !fields.supplier.name && i >= Math.max(0, at - NAME_ABOVE_LINES); i--) {
      const above = lines[i];
      if (!above || above.page !== other.line.page || above.block) break;
      if (hasLegalForm(above.text) && !/\b(?:btw|vat)\b/i.test(above.text)) {
        fields.supplier.name = clip(above.text, 200);
        note('supplier.name', above);
      }
    }
  }
}

/**
 * A name without the label before it (`Eindgebruiker: Voorbeeld B.V.`, `Reference: J. Jansen`): one to three words and
 * a colon. A label with nothing after it (`Ship to:` beside `Bill to:`) is no name at all.
 */
function withoutLabel(text: string): string {
  if (/^[^:]{1,30}:$/.test(text.trim())) return '';
  const m = /^\p{L}[\p{L}.'’-]*(?:\s+\p{L}[\p{L}.'’-]*){0,2}\s*:\s*(\S.*)$/u.exec(text);
  return m?.[1] && !hasLegalForm(text.slice(0, text.indexOf(':'))) ? m[1].trim() : text;
}

/** A line's text without spaces and dots, upper case, to find an identifier however it is spaced (`NL0000.99.998.B57`). */
const squash = (text: string) => text.toUpperCase().replace(/[\s.]/g, '');

/**
 * Text of a column printed beside another on one line, up to the other column's first label (`Amsterdam Factuurnummer:`,
 * `Amsterdam BTW nummer:`).
 */
const ownColumn = (text: string) =>
  text.replace(/\s+(?:(?:btw|vat|kvk|k\.v\.k\.|iban|tax)\s+)?\S+:(?:\s.*)?$/i, '').trim();
/** A street with its house number (`Voorbeeldstraat 12H`, `Voorbeeldstraat 12/H`, `Dorpsweg 4-2`): no label, no identifier. */
const STREET_LINE =
  /^[^\d:@]*[A-Za-zÀ-ÿ][^\d:@]*\s\d{1,5}(?:\s?\/?\s?[A-Za-z]{1,2})?(?:\s?[-/]\s?\d{1,4}[A-Za-z]?)?$/;
/** A line that starts with a Dutch postcode, the city after it. */
const POSTCODE_LINE = /^(\d{4}\s?[A-Z]{2})\b\s*(.*)$/;

/**
 * The owner's own businesses on the invoice (`known`), and the supplier once the buyer is one of them: see the header.
 * Looks in the lines as they look first (a merged row keeps a name with its address), then in the text as stored.
 */
function ownParties(
  lines: readonly Line[],
  looks: readonly Line[],
  fields: InvoiceFields,
  note: (field: string, line: Line) => void,
  unassigned: PdfFieldGuess['unassigned'],
  known: readonly KnownBusiness[],
): void {
  if (known.length === 0) return;
  const sources = [looks, lines].filter((s) => s.length > 0);
  const ownVatIds = new Set(
    known.flatMap((k) => k.vatIds.map((v) => normalizeVatId(v)).filter((v) => v !== null)),
  );
  const ownKvks = new Set(
    known.flatMap((k) => k.registrationIds.map((r) => normalizeRegistrationId(r)).filter((r) => r !== null)),
  );
  const ownAddresses = known.flatMap((k) => k.addresses ?? []);
  const ownNames = new Set(
    known.flatMap((k) => k.names.map((n) => normalizeName(n)).filter((n) => n !== null)),
  );
  const isOwnName = (name: string | null) => {
    const n = normalizeName(name);
    return n !== null && ownNames.has(n);
  };
  // A name that ends in one of the owner's (`Example House Voorbeeld Holding BV`) is two columns run together, nobody's
  // name.
  const endsInOwnName = (name: string) => {
    const n = normalizeName(name);
    return n !== null && [...ownNames].some((own) => n.endsWith(` ${own}`));
  };
  const take = (kind: PdfFieldGuess['unassigned'][number]['kind'], value: string) => {
    const at = unassigned.findIndex((u) => u.kind === kind && u.value === value);
    if (at >= 0) unassigned.splice(at, 1);
  };
  // A line with only someone else's numbers on it (the supplier's KvK right above the owner's name as addressee).
  const theirsOnly = (line: Line) => {
    const flat = squash(line.text);
    if ([...ownVatIds].some((v) => flat.includes(v)) || [...ownKvks].some((k) => flat.includes(k)))
      return false;
    const kvks = [...line.text.matchAll(KVK_LABEL)].map((m) =>
      normalizeRegistrationId(m[2]?.replace(/\./g, '') ?? ''),
    );
    const vats = [...unassigned.filter((u) => u.kind === 'vatId').map((u) => u.value), fields.supplier.vatId];
    return (
      kvks.some((k) => k !== null && !ownKvks.has(k)) ||
      vats.some((v) => v !== null && !ownVatIds.has(v) && flat.includes(v))
    );
  };
  // An issuer's footer: an IBAN or a KvK number on the line or the lines around it, on the same page, unless that line
  // holds only someone else's numbers.
  const issuerNear = (source: readonly Line[], i: number) => {
    const at = source[i] as Line;
    return source
      .slice(Math.max(0, i - ISSUER_NEAR_LINES), i + ISSUER_NEAR_LINES + 1)
      .some((l) => l.page === at.page && ISSUER_CUE.test(l.text) && !theirsOnly(l));
  };
  // A name heading an address: a street and a postcode within the four lines under it (a contact's line between).
  const headsAddress = (source: readonly Line[], i: number) => {
    const at = source[i] as Line;
    const below = source.slice(i + 1, i + 5).filter((l) => l.page === at.page);
    const postcode = below.findIndex((l) => POSTCODE_LINE.test(ownColumn(l.text)));
    return postcode > 0 && STREET_LINE.test(ownColumn((below[postcode - 1] as Line).text));
  };

  // Company names with their lines; a name split over two lines (`Acme Accountancy` above `B.V.`) is joined.
  const names: { name: string; source: readonly Line[]; i: number }[] = [];
  for (const source of sources)
    source.forEach((line, i) => {
      const prev = source[i - 1];
      const joined =
        prev && prev.page === line.page && !/\s/.test(line.text) ? `${prev.text} ${line.text}` : null;
      const found = legalNamesIn(line.text);
      if (found.length === 0 && joined) found.push(...legalNamesIn(joined));
      for (const name of found) names.push({ name, source, i });
    });
  // One of the owner's businesses on a line of its own above an address (the name, maybe a contact, the street, the
  // postcode): the addressee, also when written without its legal form (`Voorbeeld Holding`).
  for (const source of sources)
    source.forEach((line, i) => {
      const text = ownColumn(line.text);
      if (!isOwnName(text) || hasLegalForm(text)) return;
      const below = source.slice(i + 1, i + 4).filter((l) => l.page === line.page);
      const postcode = below.findIndex((l) => POSTCODE_LINE.test(ownColumn(l.text)));
      const street = postcode > 0 ? ownColumn((below[postcode - 1] as Line).text) : '';
      if (STREET_LINE.test(street)) names.push({ name: text, source, i });
    });
  const others =
    unassigned.some(
      (u) =>
        (u.kind === 'vatId' && !ownVatIds.has(u.value)) ||
        (u.kind === 'registrationId' && !ownKvks.has(u.value)),
    ) ||
    [fields.supplier.vatId].some((v) => v !== null && !ownVatIds.has(v)) ||
    names.some((n) => !isOwnName(n.name));

  // The owner's VAT ids and KvK numbers wherever they stand.
  const place = (field: 'vatId' | 'registrationId', value: string, source: readonly Line[], i: number) => {
    const side = issuerNear(source, i) && field === 'vatId' ? 'supplier' : 'buyer';
    if (side === 'buyer' && !others) return;
    if (fields[side][field] || fields.supplier[field] === value || fields.buyer[field] === value) return;
    fields[side][field] = value;
    note(`${side}.${field}`, source[i] as Line);
    take(field, value);
  };
  for (const source of sources)
    source.forEach((line, i) => {
      const flat = squash(line.text);
      for (const id of ownVatIds) if (flat.includes(id)) place('vatId', id, source, i);
      for (const kvk of line.text.matchAll(KVK_LABEL)) {
        const number = normalizeRegistrationId(kvk[2]?.replace(/\./g, '') ?? '');
        if (number && ownKvks.has(number)) place('registrationId', number, source, i);
      }
    });

  // An owner's business named with its legal form: the buyer's name (over a contact person's), with the address below.
  // Only when someone else is the other party, or the buyer's identifiers are the owner's already, or it heads an address
  // on an invoice none of the owner's numbers say it issued.
  const ownIds =
    (fields.buyer.vatId !== null && ownVatIds.has(fields.buyer.vatId)) ||
    (fields.buyer.registrationId !== null && ownKvks.has(fields.buyer.registrationId));
  // Never the business that issued it: on the owner's own sale its name heads the page, the customer may be a person.
  const issuer = known.find(
    (k) =>
      k.vatIds.some((v) => normalizeVatId(v) === fields.supplier.vatId) ||
      k.registrationIds.some((r) => normalizeRegistrationId(r) === fields.supplier.registrationId),
  );
  const issuerNames = new Set((issuer?.names ?? []).map((n) => normalizeName(n)));
  const ownAt = names.filter(
    (n) =>
      isOwnName(n.name) &&
      !issuerNames.has(normalizeName(n.name)) &&
      !issuerNear(n.source, n.i) &&
      (others || ownIds || (!issuer && headsAddress(n.source, n.i))),
  );
  const own = ownAt[0];
  if (own && (!fields.buyer.name || (!hasLegalForm(fields.buyer.name) && !isOwnName(fields.buyer.name)))) {
    fields.buyer.name = clip(own.name, 200);
    note('buyer.name', own.source[own.i] as Line);
  }
  // Its address: a street and a line starting with a postcode right under it, within four lines. The text as stored
  // first: where two columns run together as they look, the line above a postcode may be the other column's.
  const buyerName = normalizeName(fields.buyer.name);
  const named = names.filter((n) => normalizeName(n.name) === buyerName);
  if (!fields.buyer.address && isOwnName(fields.buyer.name))
    for (const n of [
      ...named.filter((a) => a.source === lines),
      ...named.filter((a) => a.source !== lines),
    ]) {
      const at = n.source[n.i] as Line;
      const below = n.source.slice(n.i + 1, n.i + 5).filter((l) => l.page === at.page);
      const postcode = below.findIndex((l) => POSTCODE_LINE.test(ownColumn(l.text)));
      const street = postcode > 0 ? ownColumn((below[postcode - 1] as Line).text) : '';
      const m =
        postcode > 0 && STREET_LINE.test(street)
          ? POSTCODE_LINE.exec(ownColumn((below[postcode] as Line).text))
          : null;
      if (!m) continue;
      fields.buyer.address = {
        street: clip(street, 200),
        postcode: m[1] ? m[1].toUpperCase() : null,
        city: m[2] ? clip(m[2].trim(), 100) || null : null,
        country: 'NL',
      };
      note('buyer.address', below[postcode] as Line);
      break;
    }

  // One of the owner's addresses under a person's name or none (`J. Jansen`, then the street): the buyer's address,
  // never on the owner's own sale and never in an issuer's footer. Routing decides what it is worth.
  if (!fields.buyer.address && !issuer && ownAddresses.length > 0)
    for (const source of [lines, looks]) {
      const found = source.findIndex((l, i) => {
        const above = source[i - 1];
        if (!above || above.page !== l.page) return false;
        const m = POSTCODE_LINE.exec(ownColumn(l.text));
        const street = ownColumn(above.text);
        if (!m || !STREET_LINE.test(street) || issuerNear(source, i)) return false;
        return addressMatches({ street, postcode: m[1] ?? null, city: null, country: null }, ownAddresses);
      });
      if (found < 0) continue;
      const m = POSTCODE_LINE.exec(ownColumn((source[found] as Line).text));
      fields.buyer.address = {
        street: clip(ownColumn((source[found - 1] as Line).text), 200),
        postcode: m?.[1] ? m[1].toUpperCase() : null,
        city: m?.[2] ? clip(m[2].trim(), 100) || null : null,
        country: 'NL',
      };
      note('buyer.address', source[found] as Line);
      break;
    }

  // The supplier once the buyer is the owner's: the one other VAT id and KvK number, and the company name nearest them.
  const buyerIsOwn =
    (fields.buyer.vatId !== null && ownVatIds.has(fields.buyer.vatId)) ||
    (fields.buyer.registrationId !== null && ownKvks.has(fields.buyer.registrationId)) ||
    isOwnName(fields.buyer.name);
  if (!buyerIsOwn) return;
  // The line an identifier stands on; a Dutch VAT id may be printed without its country (`BTW nr.: 000099995B12`).
  const lineOf = (value: string) => {
    const shapes = [squash(value), ...(/^NL\d/.test(value) ? [squash(value).slice(2)] : [])];
    for (const shape of shapes)
      for (const source of sources) {
        const i = source.findIndex((l) => squash(l.text).includes(shape));
        if (i >= 0) return { source, i };
      }
    return null;
  };
  const anchors: { source: readonly Line[]; i: number }[] = [];
  for (const field of ['vatId', 'registrationId'] as const) {
    const ownIds = field === 'vatId' ? ownVatIds : ownKvks;
    const rest = [
      ...new Set(unassigned.filter((u) => u.kind === field && !ownIds.has(u.value)).map((u) => u.value)),
    ];
    const value = fields.supplier[field] ?? (rest.length === 1 ? (rest[0] as string) : null);
    const where = value ? lineOf(value) : null;
    if (!value || !where) continue;
    anchors.push(where);
    if (!fields.supplier[field]) {
      fields.supplier[field] = value;
      note(`supplier.${field}`, where.source[where.i] as Line);
      take(field, value);
    }
  }
  if (fields.supplier.name) return;
  const theirs = names.filter(
    (n) =>
      !isOwnName(n.name) &&
      !endsInOwnName(n.name) &&
      normalizeName(n.name) !== normalizeName(fields.buyer.name),
  );
  const distance = (n: (typeof theirs)[number]) =>
    Math.min(
      Number.POSITIVE_INFINITY,
      ...anchors
        .filter((a) => a.source === n.source && (a.source[a.i] as Line).page === (n.source[n.i] as Line).page)
        .map((a) => Math.abs(a.i - n.i)),
    );
  const count = (n: (typeof theirs)[number]) =>
    theirs.filter((m) => normalizeName(m.name) === normalizeName(n.name)).length;
  const chosen = [...theirs].sort((a, b) => distance(a) - distance(b) || count(b) - count(a))[0];
  if (chosen) {
    fields.supplier.name = clip(chosen.name, 200);
    note('supplier.name', chosen.source[chosen.i] as Line);
  }
}

/** Lines around the supplier's numbers that may hold its name: above them, and below them. */
const ISSUER_ABOVE_LINES = 6;
const ISSUER_BELOW_LINES = 3;
/** A line of its own that is nobody's name: a title, a country, a page number. */
const NOT_A_NAME =
  /^(factuur|invoice|creditnota|credit\s*note|receipt|kwitantie|pagina|page|nederland|the\s+netherlands|netherlands|belgi[eë]|belgium|deutschland|germany|nl|be|de)\b/i;
/** A person's line (`Dhr. J. Jansen`, `T.a.v. J. Jansen`), never the supplier's name. */
const PERSON_LINE = /^(dhr|mevr|mw|mr|mrs|ms|de\s+heer|mevrouw|t\.?\s?a\.?\s?v|attn|attention)\b/i;

/**
 * The supplier's name when nothing above gave it: the company name nearest the supplier's VAT id or KvK number (else
 * nearest the VAT ids and KvK numbers nobody else's), in an issuer's block: six lines above them to three below. Never
 * the owner's, the buyer's, or one in the buyer's block. Without a company name there, a name without its legal form
 * counts on a line of its own above its street and postcode, with the numbers right under them (`Voorbeeld.nl`,
 * `Voorbeeldstraat 8`, `1234 AB Plaats`, `KvK 00099995`), as long as that address is neither the owner's nor the
 * buyer's. Two names as near and as frequent are left alone: the field stays empty for a person to fill in.
 */
function issuerName(
  lines: readonly Line[],
  looks: readonly Line[],
  fields: InvoiceFields,
  note: (field: string, line: Line) => void,
  unassigned: PdfFieldGuess['unassigned'],
  known: readonly KnownBusiness[],
): void {
  if (fields.supplier.name) return;
  const ownVatIds = new Set(
    known.flatMap((k) => k.vatIds.map((v) => normalizeVatId(v)).filter((v) => v !== null)),
  );
  const ownKvks = new Set(
    known.flatMap((k) => k.registrationIds.map((r) => normalizeRegistrationId(r)).filter((r) => r !== null)),
  );
  const ownNames = known.flatMap((k) => k.names.map((n) => normalizeName(n)).filter((n) => n !== null));
  const buyerName = normalizeName(fields.buyer.name);
  const nobody = (name: string) => {
    const n = normalizeName(name);
    return (
      n === null ||
      n === buyerName ||
      ownNames.some((own) => n === own || n.endsWith(` ${own}`) || n.startsWith(`${own} `))
    );
  };
  const others = [
    ...(fields.buyer.address ? [fields.buyer.address] : []),
    ...known.flatMap((k) => k.addresses ?? []),
  ];

  // Where the supplier's numbers stand: its own once read, else the ones nobody else's.
  const theirs: { kind: 'vatId' | 'registrationId'; value: string }[] = [];
  if (fields.supplier.vatId) theirs.push({ kind: 'vatId', value: fields.supplier.vatId });
  if (fields.supplier.registrationId)
    theirs.push({ kind: 'registrationId', value: fields.supplier.registrationId });
  if (theirs.length === 0)
    for (const u of unassigned)
      if (
        (u.kind === 'vatId' && !ownVatIds.has(u.value)) ||
        (u.kind === 'registrationId' && !ownKvks.has(u.value))
      )
        theirs.push({ kind: u.kind, value: u.value });
  if (theirs.length === 0) return;
  const holds = (line: Line, id: (typeof theirs)[number]) => {
    if (line.block === 'buyer') return false;
    if (id.kind === 'registrationId')
      return [...line.text.matchAll(KVK_LABEL)].some((m) => m[2]?.replace(/\./g, '') === id.value);
    const flat = squash(line.text);
    return flat.includes(id.value) || (/^NL\d/.test(id.value) && flat.includes(id.value.slice(2)));
  };

  type Found = { name: string; line: Line; distance: number };
  const named: Found[] = [];
  const bare: Found[] = [];
  for (const source of [lines, looks]) {
    const anchors = source.flatMap((line, a) => (theirs.some((id) => holds(line, id)) ? [a] : []));
    // How far a line is from the numbers as printed: an empty line between counts.
    const apart = (line: Line, a: number) => Math.abs(line.index - (source[a] as Line).index);
    for (const a of anchors) {
      const page = (source[a] as Line).page;
      for (
        let i = Math.max(0, a - ISSUER_ABOVE_LINES);
        i <= a + ISSUER_BELOW_LINES && i < source.length;
        i++
      ) {
        const line = source[i] as Line;
        if (line.page !== page || line.block === 'buyer') continue;
        const prev = source[i - 1];
        const found = legalNamesIn(line.text);
        if (found.length === 0 && prev && prev.page === page && !/\s/.test(line.text))
          found.push(...legalNamesIn(`${prev.text} ${line.text}`));
        for (const name of found) if (!nobody(name)) named.push({ name, line, distance: apart(line, a) });
      }
      // A name of its own above a street and a postcode, the numbers right under that address with no empty line between
      // (as stored only: lines as they look run other columns into it). Numbers above a name are the block before.
      if (source !== lines) continue;
      for (let i = Math.max(0, a - ISSUER_ABOVE_LINES); i <= a - 2; i++) {
        const [name, street, postcode] = [source[i], source[i + 1], source[i + 2]] as Line[];
        if (!name || !street || !postcode || postcode.page !== page || name.page !== page) continue;
        if (name.block === 'buyer' || street.block === 'buyer') continue;
        const text = ownColumn(name.text);
        const m = POSTCODE_LINE.exec(ownColumn(postcode.text));
        const road = ownColumn(street.text);
        const beside = a >= i + 2 && a <= i + 6;
        if (!m || !STREET_LINE.test(road) || !beside || apart(name, a) !== Math.abs(i - a)) continue;
        if (
          text.length < 2 ||
          text.length > 60 ||
          text.split(/\s+/).length > 5 ||
          !/^[\p{Lu}\d]/u.test(text) ||
          !/\p{L}/u.test(text) ||
          /[:@]|^(?:www\.|https?:)/i.test(text) ||
          PERSON_LINE.test(text) ||
          NOT_A_NAME.test(text) ||
          STREET_LINE.test(text) ||
          POSTCODE_LINE.test(text) ||
          nobody(text)
        )
          continue;
        if (addressMatches({ street: road, postcode: m[1] ?? null, city: null, country: null }, others))
          continue;
        bare.push({ name: text, line: name, distance: apart(name, a) });
      }
    }
  }

  // The nearest name, then the one the invoice repeats most; none when another is as near and as frequent.
  for (const found of [named, bare]) {
    if (found.length === 0) continue;
    const key = (f: Found) => normalizeName(f.name) as string;
    const best = new Map<string, { first: Found; distance: number; count: number }>();
    for (const f of found) {
      const seen = best.get(key(f));
      if (!seen) best.set(key(f), { first: f, distance: f.distance, count: 1 });
      else {
        seen.count++;
        if (f.distance < seen.distance) Object.assign(seen, { first: f, distance: f.distance });
      }
    }
    const ranked = [...best.values()].sort((x, y) => x.distance - y.distance || y.count - x.count);
    const [top, next] = ranked;
    if (!top || (next && next.distance === top.distance && next.count === top.count)) return;
    fields.supplier.name = clip(top.first.name, 200);
    note('supplier.name', top.first.line);
    return;
  }
}

/** The VAT id a text starts with, joining words while they still form one (`NL 0000 99998 B57`). */
function vatIdAtStart(text: string): string | null {
  const words = text.trim().split(/\s+/).slice(0, 6);
  let best: string | null = null;
  let joined = '';
  for (const word of words) {
    joined += word;
    const id = normalizeVatId(joined);
    if (!id || id.length > 16) break;
    if (isVatIdFormat(id)) best = id;
  }
  return best;
}
