/**
 * What an invoice says, made comparable and checked: normalized invoice numbers, VAT ids, registration ids, IBANs and
 * names (for duplicates, routing and matching), and the checks a dossier shows (required fields, sums, VAT per rate,
 * a credit note's sign, dates, VAT id and IBAN format, currency). Pure.
 */

import type { FieldCheck, FinanceDate, InvoiceFields } from '../domain/finance.js';
import { isKnownCurrency, percentOf, sumMinor } from './money.js';
import { addDays, isCalendarDate } from './periods.js';
import { isReverseCharge } from './vat-nl.js';

// ---------------------------------------------------------------------------------------------------------------
// Normalizers
// ---------------------------------------------------------------------------------------------------------------

/**
 * An invoice number as a key for duplicates and open items: upper case, letters and digits only (`inv 2027-001` and
 * `INV2027/001` are the same number). Leading zeros stay: some suppliers count `001` and `1` apart. Null when nothing
 * is left.
 */
export function normalizeInvoiceNumber(value: string | null | undefined): string | null {
  if (!value) return null;
  const key = value
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
  return key || null;
}

/**
 * The characters of an NFKD form whose upper case is a Latin letter only by Unicode's rules, not by ASCII's: `ß` is
 * `SS` and the dotless `ı` is `I` to `normalizeInvoiceNumber`. A database that upper-cases only ASCII letters must
 * replace these first to read a reference as the matcher does (a unit test checks every code point).
 */
export const UNICODE_ONLY_UPPER_CASE: readonly (readonly [from: string, to: string])[] = [
  ['ß', 'SS'],
  ['ı', 'I'],
];

/** What a document comes to, as its booking reads it: the total with VAT, else the amount due. Null when neither. */
export function documentGross(fields: Pick<InvoiceFields, 'totalGross' | 'amountDue'>): number | null {
  return fields.totalGross ?? fields.amountDue ?? null;
}

/** A VAT id without spaces, dots and dashes, upper case (`nl 0000.99.998.b.57` → `NL000099998B57`). */
export function normalizeVatId(value: string | null | undefined): string | null {
  if (!value) return null;
  const id = value.toUpperCase().replace(/[\s.\-_/]/g, '');
  return id || null;
}

/** VAT id shapes by country prefix; a country missing here is checked by the general shape. */
const VAT_ID_SHAPES: Readonly<Record<string, RegExp>> = {
  NL: /^NL\d{9}B\d{2}$/,
  BE: /^BE[01]\d{9}$/,
  DE: /^DE\d{9}$/,
  FR: /^FR[0-9A-Z]{2}\d{9}$/,
  LU: /^LU\d{8}$/,
  AT: /^ATU\d{8}$/,
  GB: /^GB(\d{9}|\d{12}|GD\d{3}|HA\d{3})$/,
  ES: /^ES[0-9A-Z]\d{7}[0-9A-Z]$/,
  IT: /^IT\d{11}$/,
  DK: /^DK\d{8}$/,
  IE: /^IE\d[0-9A-Z+*]\d{5}[A-Z]{1,2}$/,
  PL: /^PL\d{10}$/,
  SE: /^SE\d{12}$/,
};

/** Countries whose VAT ids Whombat recognises: the EU (Greece as `EL`, Northern Ireland as `XI`) and a few neighbours. */
const VAT_ID_PREFIXES: ReadonlySet<string> = new Set([
  'AT',
  'BE',
  'BG',
  'CY',
  'CZ',
  'DE',
  'DK',
  'EE',
  'EL',
  'ES',
  'FI',
  'FR',
  'HR',
  'HU',
  'IE',
  'IT',
  'LT',
  'LU',
  'LV',
  'MT',
  'NL',
  'PL',
  'PT',
  'RO',
  'SE',
  'SI',
  'SK',
  'XI',
  'GB',
  'CH',
  'NO',
]);

/** Whether a VAT id has the shape its country writes (`NL` + 9 digits + `B` + 2 digits); not a check with the registry. */
export function isVatIdFormat(value: string | null | undefined): boolean {
  const id = normalizeVatId(value);
  if (!id) return false;
  const prefix = id.slice(0, 2);
  const shape = VAT_ID_SHAPES[prefix];
  if (shape) return shape.test(id);
  return VAT_ID_PREFIXES.has(prefix) && /^[A-Z]{2}[0-9A-Z+*]{8,13}$/.test(id);
}

/**
 * A registration id (KVK number) as a key: a Dutch one is its digits (`KvK 1234 5678` → `12345678`), anything else
 * upper case without spaces and punctuation.
 */
export function normalizeRegistrationId(value: string | null | undefined): string | null {
  if (!value) return null;
  const stripped = value
    .trim()
    .replace(
      /^(kvk|coc|chamber of commerce|handelsregister)(\s*-?\s*(nummer|number|nr|no))?\.?\s*[:#]?\s*/i,
      '',
    )
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, '');
  return stripped || null;
}

/** An IBAN upper case without spaces (`nl91 abna 0417 1643 00` → `NL91ABNA0417164300`). */
export function normalizeIban(value: string | null | undefined): string | null {
  if (!value) return null;
  const iban = value.toUpperCase().replace(/[\s.-]/g, '');
  return iban || null;
}

/** IBAN lengths by country, for the countries a Dutch business meets most. */
const IBAN_LENGTHS: Readonly<Record<string, number>> = {
  NL: 18,
  BE: 16,
  DE: 22,
  FR: 27,
  LU: 20,
  GB: 22,
  IE: 22,
  ES: 24,
  IT: 27,
  AT: 20,
  CH: 21,
  DK: 18,
  SE: 24,
  NO: 15,
  FI: 18,
  PL: 28,
  PT: 25,
};

/** Whether an IBAN is well formed: its country's length and the mod-97 check. */
export function isValidIban(value: string | null | undefined): boolean {
  const iban = normalizeIban(value);
  if (!iban || !/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(iban)) return false;
  const length = IBAN_LENGTHS[iban.slice(0, 2)];
  if (length !== undefined && iban.length !== length) return false;
  return mod97(iban.slice(4) + iban.slice(0, 4)) === 1;
}

/** The remainder mod 97 of a string where letters stand for 10–35, as IBAN checks count it. */
export function mod97(text: string): number {
  let remainder = 0;
  for (const ch of text) {
    const code = ch.charCodeAt(0);
    const digits = code >= 65 && code <= 90 ? String(code - 55) : ch;
    for (const d of digits) {
      if (d < '0' || d > '9') return -1;
      remainder = (remainder * 10 + Number(d)) % 97;
    }
  }
  return remainder;
}

/** Legal forms left out when names are compared (written without dots: `B.V.` → `bv`). */
const LEGAL_FORMS: ReadonlySet<string> = new Set([
  'bv',
  'nv',
  'vof',
  'cv',
  'ua',
  'ba',
  'wa',
  'io',
  'ltd',
  'limited',
  'llc',
  'llp',
  'inc',
  'corp',
  'gmbh',
  'ag',
  'kg',
  'sa',
  'sas',
  'sarl',
  'srl',
  'spa',
  'bvba',
  'cvba',
  'plc',
  'ab',
  'oy',
  'aps',
  'pbc',
  'se',
  'ug',
  'pty',
  'eenmanszaak',
  'stichting',
  'vereniging',
  'cooperatie',
]);

/**
 * A name made comparable: accents, case and punctuation gone, `&` as `en`, legal forms (`B.V.`, `N.V.`, `Ltd`,
 * `Stichting`, …) left out at either end. `Voorbeeld Holding B.V.` and `VOORBEELD HOLDING BV` both become
 * `voorbeeld holding`. Null when nothing is left.
 */
export function normalizeName(value: string | null | undefined): string | null {
  const joined = nameWords(value);
  while (joined.length > 1 && LEGAL_FORMS.has(joined[joined.length - 1] as string)) joined.pop();
  while (joined.length > 1 && LEGAL_FORMS.has(joined[0] as string)) joined.shift();
  const name = joined.join(' ');
  return name || null;
}

/**
 * The legal form a name carries at its ends, as compared (`Voorbeeld Holding B.V.` → `bv`, `Stichting Voorbeeld` →
 * `stichting`), or null when it carries none: what tells `Voorbeeld B.V.` from `Voorbeeld C.V.`, which `normalizeName`
 * makes one.
 */
export function legalFormOf(value: string | null | undefined): string | null {
  const words = nameWords(value);
  const form: string[] = [];
  while (words.length > 1 && LEGAL_FORMS.has(words[words.length - 1] as string))
    form.unshift(words.pop() as string);
  while (words.length > 1 && LEGAL_FORMS.has(words[0] as string)) form.unshift(words.shift() as string);
  return form.length > 0 ? form.join(' ') : null;
}

/** A legal form written on its own (`B.V.`, `N. V.`), as `legalFormOf` gives it (`bv`); null when empty. */
export function legalFormKey(form: string | null | undefined): string | null {
  if (!form?.trim()) return null;
  // Read as the end of a name, so `B. V.` joins up as it would there; a form Finance doesn't know stays as written.
  return legalFormOf(`naam ${form}`) ?? (nameWords(form).join(' ') || null);
}

/**
 * Whether a name carries a legal form at either end (`KernelPanic BV`, `Google Cloud EMEA Limited`, `Stichting
 * Voorbeeld`): a company's name, not a person's.
 */
export function hasLegalForm(value: string | null | undefined): boolean {
  const words = nameWords(value);
  return words.length > 1 && (LEGAL_FORMS.has(words.at(-1) as string) || LEGAL_FORMS.has(words[0] as string));
}

/** Forms that come before a name (`Stichting Voorbeeld`), never after it: they don't end a name inside a line. */
const LEADING_FORMS: ReadonlySet<string> = new Set(['eenmanszaak', 'stichting', 'vereniging', 'cooperatie']);
/** Labels an invoice may print right before a name, on the same line. */
const NAME_LABELS: ReadonlySet<string> = new Set([
  'adres',
  'afleveradres',
  'factuuradres',
  'leveradres',
  'postadres',
  'bezoekadres',
  'naam',
  'bedrijfsnaam',
  'klantnaam',
  'debiteur',
  'address',
  'company',
  'customer',
]);
/** Small words a company's name may hold in lower case (`Bakkerij van den Berg B.V.`). */
const NAME_PARTICLES: ReadonlySet<string> = new Set([
  'van',
  'de',
  'der',
  'den',
  'het',
  'ter',
  'ten',
  'te',
  'en',
  'and',
  'of',
  'the',
  'von',
  'und',
  'du',
  'la',
  'le',
  '&',
]);
/** How many content words a name inside a line may have before its legal form. */
const NAME_WORDS_MAX = 5;
/** Hard cap on total tokens (including particles such as `van`, `de`, `&`) before the legal form. */
const NAME_TOKENS_MAX = 9;
/** Alphanumeric brand word starting with digits (`123lamp`, `247Hosting`), never a postcode (`1234AB`) or amount (`100EUR`). */
const DIGIT_BRAND_WORD =
  /^(?!\d+(?:EUR|USD|GBP|CHF|PLN|SEK|DKK|NOK|CAD|AUD|Mbps|Gbps|kWh|MWh)$)\d+[A-Za-z]{3,}$/i;

/**
 * The company names a line of text carries, each ending in its legal form, as written: `KvK: 00099995 Acme Energie
 * B.V.` gives `Acme Energie B.V.`, `Voorbeeld Holding BV Acme Hosting BV` gives both, `Cloudvoorbeeld, Inc. @cloudvoorbeeld Bill
 * to` gives `Cloudvoorbeeld, Inc.`. A name is at most five content words before its form (particles such as `van`, `de`,
 * `en` and `&` do not spend that budget); a number (other than a digit-led brand word such as `123lamp`), a label
 * (`Datum:`), an address (`@`, `://`), another form or a word in lower case that isn't a particle ends it, except a
 * trade right before the form (`Voorbeeld Wevers notarissen B.V.`); a label before it (`ADRES`) is left out.
 */
export function legalNamesIn(text: string): string[] {
  const tokens = text.split(/\s+/).filter(Boolean);
  const form = (token: string | undefined) =>
    token !== undefined && LEGAL_FORMS.has(token.toLowerCase().replace(/[.,;:()]/g, ''));
  // A trade in lower case right before the form, after a name (`Voorbeeld Wevers notarissen B.V.`).
  const trade = (j: number) =>
    j - 1 > used && /^\p{Lu}/u.test(tokens[j - 1] ?? '') && /^[a-z]{4,}$/.test(tokens[j] ?? '');
  const names: string[] = [];
  let used = -1;
  for (let i = 0; i < tokens.length; i++) {
    let end = i;
    // `B. V.` and `N. V.` written apart.
    if (
      !form(tokens[i]) &&
      /^[A-Za-z]\.?$/.test(tokens[i] ?? '') &&
      form(`${tokens[i]}${tokens[i + 1] ?? ''}`)
    )
      end = i + 1;
    else if (!form(tokens[i]) || LEADING_FORMS.has((tokens[i] as string).toLowerCase())) continue;
    const words: string[] = [];
    let contentWords = 0;
    for (let j = i - 1; j > used && contentWords < NAME_WORDS_MAX && words.length < NAME_TOKENS_MAX; j--) {
      const word = tokens[j] as string;
      // A PDF stream may glue a VAT id right onto the start of the company name (`SE000099995001Voorbeeld AB`).
      const afterVat = /^[A-Z]{2}\d{6,}([A-Z][a-z][\p{L}'’.-]*)$/u.exec(word)?.[1];
      if (afterVat) {
        words.unshift(afterVat);
        break;
      }
      const bare = word.replace(/[,;]$/, '');
      const isParticle = NAME_PARTICLES.has(bare);
      if (
        form(word) ||
        /:$/.test(word) ||
        /[@]|:\/\/|^www\./i.test(word) ||
        (!isParticle && !/[A-Za-z]/.test(bare)) ||
        (/^\d/.test(bare) && !DIGIT_BRAND_WORD.test(bare)) ||
        (/^[a-z]/.test(bare) && !isParticle && !(j === i - 1 && trade(j)))
      )
        break;
      words.unshift(word);
      if (!NAME_PARTICLES.has(bare.toLowerCase())) contentWords++;
    }
    // Strip leading lowercase particles or `&` left over from prose (`van Voorbeeld B.V.`), keeping capitalised `De`/`Van`.
    while (words.length > 0 && NAME_PARTICLES.has((words[0] as string).replace(/[,;]$/, ''))) words.shift();
    // A label before the name (`ADRES Voorbeeld BV`, `Afleveradres Voorbeeld BV`) is no part of it.
    while (words.length > 1 && NAME_LABELS.has((words[0] as string).toLowerCase())) words.shift();
    if (words.length > 0) {
      const name = [...words, ...tokens.slice(i, end + 1)].join(' ').replace(/[,;:]$/, '');
      // A name in brackets (`(Voorbeeld B.V.)`) is the name without them.
      names.push(/^\(.*\)$/.test(name) ? name.slice(1, -1) : name);
    }
    used = end;
    i = end;
  }
  return names;
}

/** A name's words as names are compared: accents, case and punctuation gone, `B.V.` and `B V` as `bv`. */
function nameWords(value: string | null | undefined): string[] {
  if (!value) return [];
  const words = value
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, ' en ')
    // Dots inside abbreviations go (b.v. → bv); other punctuation separates words.
    .replace(/(?<=\b\w)\.(?=\w\b|\w\.)/g, '')
    .replace(/\./g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);
  // Single letters left by `B V` or `N. V.` join up so they read as a form.
  const joined: string[] = [];
  for (const word of words) {
    const last = joined[joined.length - 1];
    if (
      word.length === 1 &&
      last &&
      /^[a-z]{1,2}$/.test(last) &&
      !LEGAL_FORMS.has(last) &&
      joined.length > 1
    ) {
      joined[joined.length - 1] = last + word;
    } else joined.push(word);
  }
  return joined;
}

/** How long a business's short name may be (the contracts' `name`). */
export const SHORT_NAME_MAX = 60;

/**
 * A business's short name made from its legal name, when the owner gives none: the legal name as written, without a
 * legal form at its end (`Voorbeeld Holding B.V.` → `Voorbeeld Holding`), at most `SHORT_NAME_MAX` characters. Null
 * when the legal name is empty.
 */
export function shortNameOf(legalName: string | null | undefined): string | null {
  const words = (legalName ?? '').trim().split(/\s+/).filter(Boolean);
  const form = (w: string) => LEGAL_FORMS.has(w.toLowerCase().replace(/[^a-z]/g, ''));
  while (words.length > 1) {
    const last = words[words.length - 1] as string;
    const pair = words.length > 2 ? `${words[words.length - 2]}${last}` : '';
    // `B V` and `N. V.` are one form written in two.
    if (/^[a-z]\.?$/i.test(last) && pair && form(pair)) words.splice(-2, 2);
    else if (form(last)) words.pop();
    else break;
  }
  const name = words
    .join(' ')
    .replace(/[\s,;:–—-]+$/, '')
    .slice(0, SHORT_NAME_MAX)
    .trim();
  return name || null;
}

/** A postcode as a key (`1234 ab` → `1234AB`). */
export function normalizePostcode(value: string | null | undefined): string | null {
  if (!value) return null;
  const code = value.toUpperCase().replace(/[^0-9A-Z]/g, '');
  return code || null;
}

// ---------------------------------------------------------------------------------------------------------------
// Checks
// ---------------------------------------------------------------------------------------------------------------

const check = (id: FieldCheck['id'], failing: string[]): FieldCheck => ({
  id,
  ok: failing.length === 0,
  fields: failing.slice(0, 20),
});

/**
 * The checks on a document's fields, one per kind, in a fixed order; `fields` names what fails. A check with
 * nothing to look at passes (no IBAN, nothing wrong with it). `today` lets the dates check refuse an invoice dated
 * more than a month ahead.
 *
 * A credit note's amounts are positive (the amount credited, as a UBL credit note writes them); a negative total on
 * an invoice fails `credit_sign`, since it is probably a credit note.
 */
export function checkFields(fields: InvoiceFields, options: { today?: FinanceDate } = {}): FieldCheck[] {
  return [
    check('required', requiredMissing(fields)),
    check('sums', sumsFailing(fields)),
    check('vat_per_rate', vatPerRateFailing(fields)),
    check('credit_sign', creditSignFailing(fields)),
    check('dates', datesFailing(fields, options.today)),
    check(
      'vat_id',
      (['supplier', 'buyer'] as const)
        .filter((p) => fields[p].vatId && !isVatIdFormat(fields[p].vatId))
        .map((p) => `${p}.vatId`),
    ),
    check(
      'iban',
      (['supplier', 'buyer'] as const)
        .filter((p) => fields[p].iban && !isValidIban(fields[p].iban))
        .map((p) => `${p}.iban`),
    ),
    check('currency', fields.currency && isKnownCurrency(fields.currency) ? [] : ['currency']),
  ];
}

/** Required invoice fields that are still missing: what field checks and auto AI reading ask for. */
export function requiredMissing(f: InvoiceFields): string[] {
  const missing: string[] = [];
  if (f.documentType === 'unknown') missing.push('documentType');
  if (!f.invoiceNumber && f.documentType !== 'receipt') missing.push('invoiceNumber');
  if (!f.issueDate) missing.push('issueDate');
  if (!f.currency) missing.push('currency');
  if (f.totalGross === null && f.amountDue === null) missing.push('totalGross');
  if (!f.supplier.name) missing.push('supplier.name');
  return missing;
}

function sumsFailing(f: InvoiceFields): string[] {
  const failing: string[] = [];
  // Lines may each round half a cent, so their sum may miss the total by a cent.
  if (f.lines.length > 0 && f.totalNet !== null) {
    const lines = sumMinor(f.lines.map((l) => l.net));
    if (Math.abs(lines - f.totalNet) > 1) failing.push('lines', 'totalNet');
  }
  if (f.totalNet !== null && f.totalVat !== null && f.totalGross !== null) {
    if (f.totalNet + f.totalVat !== f.totalGross) failing.push('totalGross');
  }
  if (f.vat.length > 0) {
    if (f.totalNet !== null && sumMinor(f.vat.map((v) => v.base)) !== f.totalNet)
      failing.push('vat', 'totalNet');
    if (f.totalVat !== null && sumMinor(f.vat.map((v) => v.vat)) !== f.totalVat)
      failing.push('vat', 'totalVat');
  }
  return [...new Set(failing)];
}

function vatPerRateFailing(f: InvoiceFields): string[] {
  const failing: string[] = [];
  f.vat.forEach((v, i) => {
    if (v.rate === null || !/^\d{1,2}(\.\d{1,2})?$/.test(v.rate)) return;
    // Under reverse charge the rate is the buyer's to charge (“btw 21% verlegd”): the invoice itself carries no VAT. A
    // group on review is one whose reverse-charge words the reader couldn't place, so the same holds for it.
    if ((isReverseCharge(v.vatCode) || v.vatCode === 'review') && v.vat === 0) return;
    if (Math.abs(percentOf(v.base, v.rate) - v.vat) > 1) failing.push(`vat.${i}.vat`);
  });
  return failing;
}

function creditSignFailing(f: InvoiceFields): string[] {
  return (['totalNet', 'totalVat', 'totalGross', 'amountDue'] as const).filter((k) => {
    const value = f[k];
    // Nothing left to pay on an invoice already paid is fine; a negative total is not.
    return value !== null && value < 0;
  });
}

function datesFailing(f: InvoiceFields, today: FinanceDate | undefined): string[] {
  const failing: string[] = [];
  if (f.issueDate && !isCalendarDate(f.issueDate)) failing.push('issueDate');
  if (f.dueDate && !isCalendarDate(f.dueDate)) failing.push('dueDate');
  if (failing.length) return failing;
  if (f.issueDate && f.dueDate && f.dueDate < f.issueDate) failing.push('dueDate');
  if (f.issueDate && today && isCalendarDate(today) && f.issueDate > addDays(today, 31))
    failing.push('issueDate');
  if (f.issueDate && f.issueDate < '2000-01-01') failing.push('issueDate');
  return [...new Set(failing)];
}

/** An empty set of fields: every value unknown. */
export function emptyInvoiceFields(): InvoiceFields {
  const party = () => ({
    name: null,
    vatId: null,
    registrationId: null,
    address: null,
    iban: null,
    email: null,
  });
  return {
    documentType: 'unknown',
    invoiceNumber: null,
    issueDate: null,
    dueDate: null,
    currency: null,
    supplier: party(),
    buyer: party(),
    totalNet: null,
    totalVat: null,
    totalGross: null,
    amountDue: null,
    vat: [],
    lines: [],
    paymentReference: null,
    creditedInvoiceNumber: null,
  };
}
