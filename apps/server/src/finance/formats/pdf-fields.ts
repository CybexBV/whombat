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

import type { FieldEvidence, FinanceDate, InvoiceFields, InvoiceVatAmount } from '@whombat/core';
import {
  currencyExponent,
  DATE_PATTERN,
  decimalToMinor,
  emptyInvoiceFields,
  isKnownCurrency,
  parseAmount,
  parseDateText,
  parseDecimalText,
  partyCountry,
  rateOf,
  sumMinor,
} from '@whombat/core/finance';
import {
  clip,
  escapeRegExp,
  issuerName,
  type KnownBusiness,
  type Line,
  ownParties,
  parties,
  toLines,
  type UnassignedId,
} from './pdf-parties';
import { type AmountLine, settleTotals } from './pdf-totals';

export interface PdfFieldGuess {
  fields: InvoiceFields;
  evidence: Record<string, FieldEvidence>;
  /** Identifiers the text shows without saying whose they are. */
  unassigned: UnassignedId[];
}

const PAGES_MAX = 50;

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

/** Major currency codes/symbols used to tell a foreign-currency equivalent (`(425.00 zł)`, `150.00 SEK`, `€3.50`) from the billing currency. */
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

  parties(lines, looks, fields, note, unassigned);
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
