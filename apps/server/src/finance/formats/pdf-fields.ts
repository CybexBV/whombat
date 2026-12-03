/**
 * A first guess at an invoice's fields from its PDF text, page by page, for a person to check: labels in Dutch and
 * English (factuurnummer / invoice number, factuurdatum / invoice date, vervaldatum / due date, totaal / total,
 * btw / VAT per rate, IBAN, KvK, btw-nummer / VAT number), each value with the page and the words it was read from.
 *
 * Whose an identifier is (a VAT id, a KVK number, an IBAN) is decided only when the text says so: the words on its
 * line ("uw btw-nummer", "our VAT number", "betalen op", "incasso") or the block it stands in ("Factuur aan:",
 * "Factuuradres", "Supplier:"), the words first. Otherwise it is listed as unassigned and the field stays empty; a
 * wrong buyer VAT id would route the invoice to the wrong books. One step further only for the supplier: once the
 * buyer's VAT id is read, the one other VAT id after a VAT label is the supplier's (an invoice has two parties).
 *
 * Labels are looked up in the text as the file stores it, then in the page's lines as they look (`rows`): some invoices
 * (Google's) draw a column of values apart from their labels.
 */

import type { FieldEvidence, FinanceDate, InvoiceFields, InvoiceVatAmount } from '@whombat/core';
import {
  currencyExponent,
  DATE_PATTERN,
  decimalToMinor,
  emptyInvoiceFields,
  hasLegalForm,
  isKnownCurrency,
  isValidIban,
  isVatIdFormat,
  normalizeIban,
  normalizeVatId,
  parseAmount,
  parseDateText,
  parseDecimalText,
} from '@whombat/core/finance';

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
}

const PAGES_MAX = 50;

const VAT_LABEL =
  /\b(btw[-\s]?(?:nummer|nr\.?|id|identificatienummer)|vat\s*(?:number|no\.?|nr\.?|id|reg(?:istration)?\s*(?:number|no\.?)?)|omzetbelastingnummer|tax\s*id)\s*[:.]?\s*/gi;
const KVK_LABEL =
  /\b(kvk|kamer\s*van\s*koophandel|coc|chamber\s*of\s*commerce)(?:[-\s]*(?:nummer|nr|number|no))?\.?\s*[:.]?\s*(\d{8})\b/gi;
const BLOCK_LINES = 8;

const BUYER_HEADING =
  /^(factuur\s*aan|factuuradres|factureren\s*aan|gefactureerd\s*aan|aan|klant|afnemer|geadresseerde|bill(?:ed)?\s*to|billing\s*address|invoice\s*(?:to|address)|customer|sold\s*to)\b\s*:?/i;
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
 * Money on a line, written with the currency's own decimals (`exponent`): `1.234,56`, `1,234.56`, `12,50`, `€ 12,50-`
 * in euros, `12.500` in dinars, `1,500` or `1,500.00` in yen; never a percentage, a date or part of a longer number.
 */
function moneyPattern(exponent: number): RegExp {
  const fraction = exponent > 0 ? `[.,]\\d{${exponent}}` : '(?:[.,]00)?';
  // A whole amount has no decimals to tell it from other numbers: never one that ends a date or a code, and one
  // thousands separator throughout, so `1,500 150` is two amounts.
  const start = exponent > 0 ? '' : '(?<![\\d.,/-])';
  const groups = exponent > 0 ? '(?:[., \\u00a0]\\d{3})+' : '([., \\u00a0])\\d{3}(?:\\1\\d{3})*';
  return new RegExp(
    `${start}(?:[-−]\\s?)?(?:€|EUR)?\\s?(?<![\\d.,])(?:\\d{1,3}${groups}${fraction}|\\d+${fraction})(?!\\d|[.,/-]\\d)(?:-(?!\\d))?`,
    'g',
  );
}

function amountsOn(text: string, exponent: number): { value: number; raw: string }[] {
  const found: { value: number; raw: string }[] = [];
  for (const match of text.matchAll(moneyPattern(exponent))) {
    const raw = match[0].trim();
    const after = text.slice((match.index ?? 0) + match[0].length).trimStart();
    if (after.startsWith('%')) continue;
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

/** Lines the supplier's name may stand above its VAT id, in a block without a heading. */
const NAME_ABOVE_LINES = 6;

/**
 * Guess an invoice's fields from the text of its pages (page 1 first), and the same pages' lines as they look (`rows`,
 * from the PDF reader) for a label whose value the text has elsewhere.
 */
export function guessPdfFields(pages: readonly string[], rows: readonly string[] = []): PdfFieldGuess {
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

  const typeLine = lines.find((l) =>
    /\b(creditnota|credit\s*note|creditfactuur|credit\s*invoice)\b/i.test(l.text),
  );
  const invoiceLine = lines.find((l) => /\b(factuur|invoice)\b/i.test(l.text));
  const receiptLine = lines.find((l) => /\b(kassabon|kwitantie|receipt)\b/i.test(l.text));
  const typed = typeLine ?? invoiceLine ?? receiptLine;
  fields.documentType = typeLine
    ? 'credit_note'
    : invoiceLine
      ? 'invoice'
      : receiptLine
        ? 'receipt'
        : 'unknown';
  if (typed) note('documentType', typed);

  // The invoice number: the first token with a digit after its label.
  const numberHit = find(
    /\b(factuurnummer|factuurnr\.?|factuur\s*(?:nr\.?|nummer)|creditnota\s*(?:nr\.?|nummer)|invoice\s*(?:number|no\.?|nr\.?|#)|credit\s*note\s*(?:number|no\.?))\s*[:.#]?\s*/i,
    (rest) => /^[#:]?\s*([A-Za-z0-9][A-Za-z0-9\-/.]{0,40})/.exec(rest)?.[1]?.replace(/[.]$/, '') ?? null,
    (value) => /\d/.test(value),
  );
  if (numberHit) {
    fields.invoiceNumber = clip(numberHit.value, 80);
    note('invoiceNumber', numberHit.line);
  }

  const dateOf = (rest: string) => {
    const match = DATE_PATTERN.exec(rest);
    return match ? parseDateText(match[0]) : null;
  };
  const issue =
    find(/\b(factuurdatum|invoice\s*date|date\s*of\s*invoice)\b\s*[:.]?\s*/i, dateOf) ??
    find(/(?<!verval|due\s)\b(datum|date)\b\s*[:.]?\s*/i, dateOf);
  if (issue) {
    fields.issueDate = issue.value as FinanceDate;
    note('issueDate', issue.line);
  }
  const due = find(
    /\b(vervaldatum|uiterste\s*betaaldatum|betalen\s*v[óo]{1,2}r|due\s*date|payment\s*due|pay\s*before|payable\s*before)\b\s*[:.]?\s*/i,
    dateOf,
  );
  if (due) {
    fields.dueDate = due.value as FinanceDate;
    note('dueDate', due.line);
  }

  fields.currency = /€|\bEUR\b/.test(all)
    ? 'EUR'
    : /\$|\bUSD\b/.test(all)
      ? 'USD'
      : /£|\bGBP\b/.test(all)
        ? 'GBP'
        : ([...all.matchAll(/\b[A-Z]{3}\b/g)].map((m) => m[0]).find(isKnownCurrency) ?? null);
  // Amounts are read with that currency's own decimals: none in yen, three in dinars.
  const exponent = currencyExponent(fields.currency);

  // Totals: the last amount on the label's line, or the first on the next line.
  const lastAmount = (rest: string) => amountsOn(rest, exponent).at(-1)?.value ?? null;
  const net = find(
    /\b(subtota(?:al|l)|totaal\s*excl(?:\.|usief)?\s*btw|total\s*excl(?:\.|uding)?\s*vat|net\s*(?:amount|total)|netto(?:bedrag)?)\b/i,
    lastAmount,
  );
  const gross =
    find(
      /\b(totaal\s*incl(?:\.|usief)?\s*btw|totaal\s*te\s*betalen|te\s*betalen|total\s*incl(?:\.|uding)?\s*vat|amount\s*due|total\s*due|balance\s*due|totaalbedrag|total\s*amount)\b/i,
      lastAmount,
    ) ?? find(/(?<![a-z])(totaal|total)\b(?!\s*(?:excl|btw|vat))/i, lastAmount);
  const totalVat = find(
    /\b(totaal\s*btw|btw\s*totaal|total\s*vat|vat\s*total|btw[-\s]?bedrag|vat\s*amount)\b/i,
    lastAmount,
  );
  if (net) {
    fields.totalNet = net.value;
    note('totalNet', net.line);
  }
  if (gross) {
    fields.totalGross = gross.value;
    fields.amountDue = gross.value;
    note('totalGross', gross.line);
  }

  // VAT per rate: a line naming btw or VAT and a percentage; two amounts on it are the base and the VAT. From the
  // lines as they look when no stored line has its amount.
  const ratesOn = (source: readonly Line[]) => {
    const found: { group: InvoiceVatAmount; line: Line }[] = [];
    for (const line of source) {
      const rate =
        /\b(?:btw|vat|omzetbelasting)\b[^%\n]*?(\d{1,2}(?:[.,]\d{1,2})?)\s*%|(\d{1,2}(?:[.,]\d{1,2})?)\s*%\s*(?:btw|vat)\b/i.exec(
          line.text,
        );
      if (!rate) continue;
      const rateText = (rate[1] ?? rate[2] ?? '').replace(',', '.').replace(/\.0+$/, '');
      if (found.some((f) => f.group.rate === rateText) || found.length >= 10) continue;
      const amounts = amountsOn(line.text, exponent);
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

  // A credit note's amounts are kept positive, the amount credited.
  if (fields.documentType === 'credit_note') {
    for (const key of ['totalNet', 'totalVat', 'totalGross', 'amountDue'] as const) {
      const value = fields[key];
      if (value !== null) fields[key] = Math.abs(value);
    }
    fields.vat = fields.vat.map((g) => ({ ...g, base: Math.abs(g.base), vat: Math.abs(g.vat) }));
  }

  parties(lines, fields, note, unassigned);
  return { fields, evidence, unassigned };
}

function toLines(pages: readonly string[]): Line[] {
  const out: Line[] = [];
  pages.forEach((text, p) => {
    let block: Line['block'] = null;
    let left = 0;
    text.split('\n').forEach((raw, index) => {
      const line = raw.trim();
      if (!line) {
        block = null;
        return;
      }
      if (BUYER_HEADING.test(line)) {
        block = 'buyer';
        left = BLOCK_LINES;
      } else if (SUPPLIER_HEADING.test(line)) {
        block = 'supplier';
        left = BLOCK_LINES;
      } else if (left-- <= 0) block = null;
      out.push({ page: p + 1, index, text: line, block });
    });
  });
  return out;
}

/**
 * The first line with a label whose value reads: the rest of the line after the label, else the next line on the
 * same page.
 */
function labelled<T>(
  lines: readonly Line[],
  label: RegExp,
  read: (rest: string) => T | null,
  accept: (value: T) => boolean = () => true,
): { value: T; line: Line } | null {
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] as Line;
    const match = label.exec(line.text);
    if (!match) continue;
    const rest = line.text.slice((match.index ?? 0) + match[0].length).trim();
    const value = rest ? read(rest) : null;
    if (value !== null && accept(value)) return { value, line };
    const next = lines[i + 1];
    if (next && next.page === line.page) {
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
            fields.supplier.name = clip(named.replace(/\s*(?:BIC|SWIFT).*$/i, '').trim(), 200);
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
      const number = kvk[2];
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
    const block = lines.filter((l) => l.block === owner);
    const heading = block[0];
    if (!heading) continue;
    const pattern = owner === 'buyer' ? BUYER_HEADING : SUPPLIER_HEADING;
    const inline = heading.text.replace(pattern, '').trim();
    const postcodeIndex = block.findIndex((l) => /\b\d{4}\s?[A-Z]{2}\b/.test(l.text));
    const named = [
      ...(inline ? [{ text: inline, line: heading }] : []),
      ...block.slice(1, postcodeIndex > 0 ? postcodeIndex - 1 : 4).map((line) => ({ text: line.text, line })),
    ];
    const second = block[1];
    const first = inline
      ? { text: inline, line: heading }
      : second
        ? { text: second.text, line: second }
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
