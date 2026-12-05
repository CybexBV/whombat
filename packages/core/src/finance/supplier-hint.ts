/**
 * Who a purchase is from when its text doesn't say (docs/architecture/finance.md, “Who it is from”). Some suppliers
 * print their name only in a logo, so the PDF's text names none and the document can't be booked. What still names
 * them: the business's own bank payment of exactly this invoice, the address the mail came from, and the file's name.
 *
 * `supplierHint` weighs that evidence for a purchase invoice, purchase credit note or receipt without a supplier name
 * and gives nothing, a **sure** supplier (Finance fills it in by itself) or a **suggestion** (the owner is asked with one
 * tap). It is strict: when in doubt, a suggestion or nothing.
 *
 * - **The payment of exactly this invoice**: one line of the same business (never another business's account, and never
 *   for a document still waiting for its business: these hints never choose a business), money out for a purchase (in
 *   for a credit note), the exact total and currency, the full invoice number (at least 5 characters) as whole words in
 *   its text, dated in the pairing window around the invoice's day, and exactly one such line. Documents that are this
 *   invoice again (the same number, amount and day, and no supplier or the same one) count as one invoice, so a single
 *   payment still fits; any other document the line could pay leaves it unsure.
 *   - Sure: the line's account belongs to exactly one known supplier; or its payee's name agrees with the sender's
 *     domain (at least 3 letters, `partell` from `x@partell.nl`) or with a whole word in the file's name.
 *   - Otherwise the payment alone is a suggestion of its payee.
 * - **The mail**: sure when earlier documents from the same sender address were booked, or their supplier confirmed by
 *   the owner, for exactly one supplier and the sender's domain agrees with that supplier's name. Otherwise the
 *   sender's domain alone, a word of the file's name that matches one known supplier, or both, are a suggestion.
 * - **Never**: the amount alone (many monthly invoices share one); a payment a provider collected (“… via Stichting
 *   Mollie Payments”), a factoring firm, one of the owner's own businesses or accounts, or the tax office; a sender on
 *   a free-mail, an internet provider's, the owner's own or an invoicing platform's domain; a file-name word that is
 *   one of the owner's businesses. Evidence that points to two different suppliers gives nothing.
 *
 * Pure: the caller reads the document, the business's bank lines, the known suppliers, the owner's businesses and
 * accounts, and which suppliers earlier mail from the sender was booked for.
 */
import type { FinanceDate } from '../domain/finance.js';
import { DOCUMENT_FIT_AFTER_DAYS, DOCUMENT_FIT_BEFORE_DAYS, isTaxOfficeIban } from './answers.js';
import { counterpartyNamesMatch, mentionsReference } from './booking.js';
import { isValidIban, normalizeIban, normalizeInvoiceNumber, normalizeName } from './fields.js';
import { collectedByProvider } from './payment-pairs.js';
import { addDays, isCalendarDate } from './periods.js';

/** The kinds a supplier is looked for, with the way their payment moves: out (−1) or in (1). */
const HINT_SIGN: Readonly<Record<string, -1 | 1>> = {
  purchase_invoice: -1,
  receipt: -1,
  purchase_credit_note: 1,
};

/** Whether a document of this kind is bought from a supplier, so a hint may name one. */
export function takesSupplierHint(kind: string): boolean {
  return Object.hasOwn(HINT_SIGN, kind);
}

/** The shortest invoice number a payment may name: shorter ones repeat too often to say which invoice it is. */
export const HINT_NUMBER_MIN = 5;

/** The shortest domain label or file-name word that says a name. */
const WORD_MIN = 3;

/** A document without a supplier name, as `supplierHint` reads it. */
export interface SupplierHintDocument {
  id: string;
  kind: string;
  /** Its business; null while it waits for one (then the bank says nothing about it). */
  administrationId: string | null;
  supplierName: string | null;
  invoiceNumber: string | null;
  /** What it comes to (`totalGross`, else `amountDue`), in minor units. */
  total: number | null;
  currency: string | null;
  issueDate: FinanceDate | null;
  /** The addresses its mail came from, lower case. */
  senders: readonly string[];
  /** Its documents' file names. */
  fileNames: readonly string[];
}

/** A bank line of a business, as a hint reads it. */
export interface SupplierHintLine {
  id: string;
  administrationId: string;
  bookingDate: FinanceDate;
  /** Signed: positive is money in. */
  amount: number;
  currency: string;
  counterpartyName: string | null;
  counterpartyIban: string | null;
  description: string;
  endToEndId: string | null;
}

/** Another document a payment could also be for: any live one of the business, booked or not. */
export interface SupplierHintOther {
  id: string;
  kind: string;
  administrationId: string | null;
  supplierName: string | null;
  invoiceNumber: string | null;
  total: number | null;
  currency: string | null;
  issueDate: FinanceDate | null;
}

/** A known supplier (or customer): its name and the accounts it is known to have. */
export interface SupplierHintParty {
  id: string;
  name: string;
  ibans: readonly string[];
}

/** Everything a hint is weighed against. */
export interface SupplierHintWorld {
  /** Bank lines of the document's business (others are left out here too). */
  lines: readonly SupplierHintLine[];
  /** The business's other live documents a line could pay. */
  others: readonly SupplierHintOther[];
  /** The known suppliers and customers. */
  parties: readonly SupplierHintParty[];
  /** The owner's businesses' names: legal, former and trade names. */
  ownNames: readonly string[];
  /** The owner's own bank accounts. */
  ownIbans: readonly string[];
  /**
   * By sender address (lower case): the suppliers of earlier documents from it that were booked, or whose supplier the
   * owner confirmed.
   */
  senderParties: Readonly<Record<string, readonly SupplierHintParty[]>>;
}

/** The payment a hint rests on: the line, without its account number. */
export interface SupplierHintPayment {
  bankLineId: string;
  day: FinanceDate;
  /** Signed, as the line moved. */
  amount: number;
  currency: string;
  /** The payee's name as the line gives it. */
  payee: string | null;
  description: string;
}

export interface SupplierHint {
  /** `sure`: Finance fills it in by itself; `suggestion`: the owner says yes with one tap. */
  certainty: 'sure' | 'suggestion';
  /** The supplier's name to fill in. */
  name: string;
  /** The known supplier it names, when it names one. */
  counterpartyId: string | null;
  /** What it rests on first: the business's payment of this invoice, or the mail it came in. */
  from: 'payment' | 'mail';
  payment: SupplierHintPayment | null;
  /** The sender's address and its domain, when the mail counts. */
  sender: string | null;
  domain: string | null;
  /** The file name whose word counts, when one does. */
  fileName: string | null;
}

// ---------------------------------------------------------------------------------------------------------------
// Words
// ---------------------------------------------------------------------------------------------------------------

/**
 * Domains that say nothing about who sent an invoice: free mail and internet providers, invoicing and payment
 * platforms, mail senders and marketplaces. Compared by the label before the country or `.com` (`moneybird` of
 * `moneybird.nl`), except providers whose label is an ordinary word, which are compared whole.
 */
const NOT_A_SUPPLIER_LABELS: ReadonlySet<string> = new Set([
  // Free mail.
  'gmail',
  'googlemail',
  'hotmail',
  'outlook',
  'msn',
  'icloud',
  'yahoo',
  'ymail',
  'aol',
  'gmx',
  'proton',
  'protonmail',
  'tutanota',
  'tuta',
  'zoho',
  'fastmail',
  'mailbox',
  // Internet providers' mail.
  'kpnmail',
  'kpnplanet',
  'ziggo',
  'xs4all',
  'hetnet',
  'upcmail',
  'chello',
  'telfort',
  'solcon',
  'casema',
  'quicknet',
  'zeelandnet',
  'tele2',
  'caiway',
  'telenet',
  'skynet',
  // Invoicing and bookkeeping platforms.
  'moneybird',
  'exact',
  'exactonline',
  'wefact',
  'eboekhouden',
  'snelstart',
  'jortt',
  'rompslomp',
  'tellow',
  'informer',
  'twinfield',
  'visma',
  'yuki',
  'afas',
  'xero',
  'quickbooks',
  'intuit',
  'freshbooks',
  'invoiceninja',
  'billit',
  'sevdesk',
  'lexoffice',
  'debitoor',
  'sage',
  'zervant',
  'factuursturen',
  'teamleader',
  // Payment providers.
  'stripe',
  'mollie',
  'paypal',
  'adyen',
  'buckaroo',
  'multisafepay',
  'sumup',
  'squareup',
  'chargebee',
  'recurly',
  'paddle',
  'lemonsqueezy',
  'gocardless',
  'klarna',
  'tikkie',
  // Mail senders.
  'mailgun',
  'sendgrid',
  'amazonses',
  'mailchimp',
  'mandrillapp',
  'postmarkapp',
  'sparkpostmail',
  'mcsv',
  'rsgsv',
  'mailjet',
  'brevo',
  'sendinblue',
  // Marketplaces, whose sellers are someone else.
  'bol',
  'amazon',
  'ebay',
  'marktplaats',
  'etsy',
]);

/** Whole domains of providers whose label is an ordinary word. */
const NOT_A_SUPPLIER_DOMAINS: ReadonlySet<string> = new Set([
  'live.com',
  'live.nl',
  'me.com',
  'mac.com',
  'mail.com',
  'planet.nl',
  'home.nl',
  'online.nl',
  'web.de',
  'pm.me',
]);

/** Second-level parts of a country's domain (`co.uk`): the label before them is the name. */
const SECOND_LEVEL: ReadonlySet<string> = new Set(['co', 'com', 'org', 'net', 'ac', 'gov', 'ltd', 'plc']);

/** Words in a file's name that say what the document is, never whom it is from. */
const FILE_WORDS: ReadonlySet<string> = new Set([
  'factuur',
  'facturen',
  'factuurnummer',
  'verzamelfactuur',
  'creditfactuur',
  'creditnota',
  'credit',
  'nota',
  'invoice',
  'invoices',
  'inv',
  'rechnung',
  'facture',
  'fattura',
  'factura',
  'receipt',
  'kwitantie',
  'bon',
  'kassabon',
  'betaalbewijs',
  'ontvangstbewijs',
  'order',
  'bestelling',
  'klant',
  'klantnummer',
  'customer',
  'debiteur',
  'debiteurnummer',
  'nummer',
  'number',
  'ref',
  'kopie',
  'copy',
  'duplicaat',
  'herinnering',
  'reminder',
  'aanmaning',
  'document',
  'scan',
  'pdf',
  'xml',
  'ubl',
  'maand',
  'month',
  'jaar',
  'year',
  'periode',
  'period',
  'van',
  'voor',
  'the',
  'and',
  'een',
  'het',
  'der',
  'den',
  'des',
  'januari',
  'january',
  'februari',
  'february',
  'maart',
  'march',
  'april',
  'mei',
  'may',
  'juni',
  'june',
  'juli',
  'july',
  'augustus',
  'august',
  'september',
  'sept',
  'oktober',
  'october',
  'november',
  'december',
  'jan',
  'feb',
  'mrt',
  'mar',
  'apr',
  'jun',
  'jul',
  'aug',
  'sep',
  'okt',
  'oct',
  'nov',
  'dec',
]);

/** Words of a name too common to say whose it is on their own. */
const COMMON_NAME_WORDS: ReadonlySet<string> = new Set([
  'the',
  'van',
  'der',
  'den',
  'het',
  'holding',
  'groep',
  'group',
  'nederland',
  'netherlands',
  'europe',
  'international',
  'services',
  'service',
  'solutions',
  'online',
  'company',
  'administratie',
  'facturen',
  'factuur',
  'invoice',
  'invoices',
  'billing',
  'mail',
  'info',
  'noreply',
]);

/** A factoring or debt-collection firm on a payment: the money goes to them, not to whom the invoice is from. */
const COLLECTOR =
  /\b(factoring|factor(?:ing)?maatschappij|commercial finance|incasso\w*|debiteurenbeheer|credit ?management|deurwaarder\w*|collect(?:ion|ors?)\b|factris|fundr|svea|riverty|afterpay|billie)\b/i;

/** The tax office on a payment, by name. */
const TAX_OFFICE = /\b(belastingdienst|douane|tax office|ministerie van financi[eë]n)\b/i;

/** A name's or word's letters and digits only, lower case, accents gone (`Voorbeeld-Print` → `voorbeeldprint`). */
function compact(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

/** The words of a name that say whose it is: legal form left out, at least 3 letters, not a common word. */
function nameKeys(name: string): { whole: string; words: string[] } {
  const norm = normalizeName(name) ?? '';
  const words = norm.split(' ').filter((w) => w.length >= WORD_MIN && !COMMON_NAME_WORDS.has(w));
  return { whole: norm.replace(/ /g, ''), words };
}

/** Whether a domain label or a file-name word agrees with a name: the whole name, or one word of it that says whose. */
export function nameAgrees(name: string | null | undefined, word: string | null | undefined): boolean {
  if (!name || !word) return false;
  const key = compact(word);
  if ((key.match(/[a-z]/g)?.length ?? 0) < WORD_MIN) return false;
  const { whole, words } = nameKeys(name);
  return key === whole || words.includes(key);
}

/** The domain of a mail address, lower case; null when it has none. */
export function senderDomain(sender: string | null | undefined): string | null {
  const at = sender?.lastIndexOf('@') ?? -1;
  if (!sender || at < 0) return null;
  const domain = sender
    .slice(at + 1)
    .trim()
    .toLowerCase()
    .replace(/[>.\s]+$/, '');
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(domain) ? domain : null;
}

/** The label of a domain that says whose it is: the one before `.nl`, `.com` or `.co.uk` (`tools.partell.nl` → `partell`). */
export function domainLabel(domain: string): string | null {
  const labels = domain.split('.');
  labels.pop();
  if (labels.length > 1 && SECOND_LEVEL.has(labels.at(-1) as string)) labels.pop();
  return labels.at(-1) ?? null;
}

/**
 * The sender's domain label that may say who the supplier is, or null for free mail, a provider's, a platform's or the
 * owner's own (a label that is one of their businesses' names).
 */
function usableLabel(domain: string, ownNames: readonly string[]): string | null {
  if (NOT_A_SUPPLIER_DOMAINS.has(domain)) return null;
  const label = domainLabel(domain);
  if (!label) return null;
  const key = compact(label);
  if (key.length < WORD_MIN || NOT_A_SUPPLIER_LABELS.has(key)) return null;
  if (ownNames.some((own) => nameAgrees(own, label))) return null;
  return label;
}

/** The words of a file's name that may name its supplier: at least 3 letters, not what the document is, not ours. */
function fileWords(fileName: string, ownNames: readonly string[]): { word: string; written: string }[] {
  const base = fileName.replace(/\.[a-z0-9]{2,4}$/i, '');
  const out: { word: string; written: string }[] = [];
  for (const written of base.split(/[^\p{L}\p{N}]+/u)) {
    const word = compact(written);
    if ((word.match(/[a-z]/g)?.length ?? 0) < WORD_MIN || FILE_WORDS.has(word)) continue;
    if (ownNames.some((own) => nameAgrees(own, word))) continue;
    out.push({ word, written });
  }
  return out;
}

/** A domain label as a name, when no known supplier has it: `partell` → `Partell`, `voorbeeld-print` → `Voorbeeld Print`. */
function labelAsName(label: string): string {
  return label
    .split('-')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

/** The one party `pick` finds, or null when none or several. */
function onlyOne(parties: readonly SupplierHintParty[], pick: (p: SupplierHintParty) => boolean) {
  const found = parties.filter(pick);
  const ids = new Set(found.map((p) => p.id));
  return ids.size === 1 ? (found[0] ?? null) : null;
}

/** Whether two names are one supplier's, as bank lines compare names. */
const sameSupplier = (a: string, b: string) => counterpartyNamesMatch(a, b);

// ---------------------------------------------------------------------------------------------------------------
// The payment
// ---------------------------------------------------------------------------------------------------------------

type Payable = Pick<
  SupplierHintOther,
  'kind' | 'administrationId' | 'invoiceNumber' | 'total' | 'currency' | 'issueDate'
>;

/** Whether `line` pays exactly `doc` by what it says: business, way, amount, currency, day and full number. */
function pays(line: SupplierHintLine, doc: Payable): boolean {
  const sign = HINT_SIGN[doc.kind];
  if (!sign || !doc.administrationId || line.administrationId !== doc.administrationId) return false;
  if (!doc.total || doc.total <= 0 || !doc.currency) return false;
  if (doc.currency.toUpperCase() !== line.currency.toUpperCase()) return false;
  if (line.amount !== sign * doc.total) return false;
  if (!doc.issueDate || !isCalendarDate(doc.issueDate) || !isCalendarDate(line.bookingDate)) return false;
  if (line.bookingDate < addDays(doc.issueDate, -DOCUMENT_FIT_BEFORE_DAYS)) return false;
  if (line.bookingDate > addDays(doc.issueDate, DOCUMENT_FIT_AFTER_DAYS)) return false;
  const key = normalizeInvoiceNumber(doc.invoiceNumber);
  if (!key || key.length < HINT_NUMBER_MIN) return false;
  return mentionsReference(
    `${line.description} ${line.endToEndId ?? ''}`,
    doc.invoiceNumber,
    HINT_NUMBER_MIN,
  );
}

/** Whether `other` is `doc` again: the same full number, amount, currency and day. */
function sameInvoice(other: Payable, doc: Payable): boolean {
  return (
    normalizeInvoiceNumber(other.invoiceNumber) === normalizeInvoiceNumber(doc.invoiceNumber) &&
    other.total === doc.total &&
    other.currency?.toUpperCase() === doc.currency?.toUpperCase() &&
    other.issueDate === doc.issueDate
  );
}

/** Whether a payment's party is one a hint never names: a collector, the owner's own, the tax office. */
function neverNamed(line: SupplierHintLine, world: SupplierHintWorld): boolean {
  const name = line.counterpartyName?.trim() ?? '';
  const iban = normalizeIban(line.counterpartyIban);
  if (collectedByProvider(name) || COLLECTOR.test(name) || TAX_OFFICE.test(name)) return true;
  if (iban && (isTaxOfficeIban(iban) || world.ownIbans.some((own) => normalizeIban(own) === iban)))
    return true;
  return name !== '' && world.ownNames.some((own) => counterpartyNamesMatch(own, name));
}

interface PaymentClue {
  payment: SupplierHintPayment;
  /** The one known supplier whose account it went to. */
  holder: SupplierHintParty | null;
  /** The payee's name as written, when it has one. */
  payee: string | null;
  /** The names of the same invoice's other documents, which the name must agree with. */
  alsoNamed: string[];
}

/** The one payment of exactly this invoice and what it says of the supplier, or null. */
function paymentClue(doc: SupplierHintDocument, world: SupplierHintWorld): PaymentClue | null {
  if (!doc.administrationId) return null;
  const fitting = world.lines.filter((line) => pays(line, doc));
  const [line] = fitting;
  if (!line || fitting.length !== 1) return null;
  // A line that could pay another document leaves it unsure, unless that one is this invoice again.
  const alsoNamed: string[] = [];
  for (const other of world.others) {
    if (other.id === doc.id || !pays(line, other)) continue;
    if (!sameInvoice(other, doc)) return null;
    if (other.supplierName?.trim()) alsoNamed.push(other.supplierName.trim());
  }
  if (neverNamed(line, world)) return null;
  const iban = normalizeIban(line.counterpartyIban);
  const holder =
    iban && isValidIban(iban)
      ? onlyOne(world.parties, (p) => p.ibans.some((own) => normalizeIban(own) === iban))
      : null;
  const payee = line.counterpartyName?.trim() || null;
  // A payee and an account holder that disagree: whom it went to isn't sure.
  if (holder && payee && !sameSupplier(holder.name, payee)) return null;
  return {
    payment: {
      bankLineId: line.id,
      day: line.bookingDate,
      amount: line.amount,
      currency: line.currency,
      payee,
      description: [line.description, line.endToEndId].filter(Boolean).join(' ').trim(),
    },
    holder,
    payee,
    alsoNamed,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// The mail
// ---------------------------------------------------------------------------------------------------------------

interface MailClue {
  sender: string | null;
  domain: string | null;
  label: string | null;
  words: { word: string; written: string; fileName: string }[];
  /** The one supplier earlier mail from the sender was booked for, when the domain agrees with it. */
  history: SupplierHintParty | null;
  /** The one known supplier the domain names. */
  domainParty: SupplierHintParty | null;
  /** The one known supplier a file-name word names. */
  fileParty: SupplierHintParty | null;
}

function mailClue(doc: SupplierHintDocument, world: SupplierHintWorld): MailClue {
  let sender: string | null = null;
  let domain: string | null = null;
  let label: string | null = null;
  for (const s of doc.senders) {
    const d = senderDomain(s);
    const l = d ? usableLabel(d, world.ownNames) : null;
    if (!d || !l) continue;
    // Two usable senders that disagree say nothing.
    if (label && compact(label) !== compact(l)) return emptyMail();
    sender = s.toLowerCase();
    domain = d;
    label = l;
  }
  const words = doc.fileNames.flatMap((fileName) =>
    fileWords(fileName, world.ownNames).map((w) => ({ ...w, fileName })),
  );
  const history = (() => {
    if (!label || !sender) return null;
    const known = doc.senders.flatMap((s) => world.senderParties[s.toLowerCase()] ?? []);
    const one = onlyOne(known, () => true);
    return one && nameAgrees(one.name, label) ? one : null;
  })();
  const domainParty = label ? onlyOne(world.parties, (p) => nameAgrees(p.name, label)) : null;
  const fileParty = onlyOne(world.parties, (p) => words.some((w) => nameAgrees(p.name, w.word)));
  return { sender, domain, label, words, history, domainParty, fileParty };
}

const emptyMail = (): MailClue => ({
  sender: null,
  domain: null,
  label: null,
  words: [],
  history: null,
  domainParty: null,
  fileParty: null,
});

/** The file name holding a word that agrees with `name`, if any. */
const fileNaming = (mail: MailClue, name: string): string | null =>
  mail.words.find((w) => nameAgrees(name, w.word))?.fileName ?? null;

// ---------------------------------------------------------------------------------------------------------------
// The hint
// ---------------------------------------------------------------------------------------------------------------

const sameName = (a: string, b: string) => {
  const x = normalizeName(a);
  return x !== null && x === normalizeName(b);
};

/** Who `doc` is from, by its payment and its mail (see the header): sure, a suggestion, or null. Pure. */
export function supplierHint(doc: SupplierHintDocument, world: SupplierHintWorld): SupplierHint | null {
  if (!takesSupplierHint(doc.kind) || doc.supplierName?.trim()) return null;
  const paid = paymentClue(doc, world);
  const mail = mailClue(doc, world);
  // The known suppliers the mail names: two that differ, or one that differs from the payment, leave it unsure.
  const mailParties = [mail.history, mail.domainParty, mail.fileParty].filter(
    (p): p is SupplierHintParty => p !== null,
  );
  const mailAgrees = (name: string) => mailParties.every((p) => sameSupplier(p.name, name));
  const sender = { sender: mail.sender, domain: mail.domain };
  const noSender = { sender: null, domain: null };

  const paidName = paid ? (paid.holder?.name ?? paid.payee) : null;
  if (paid && paidName) {
    if (!mailAgrees(paidName) || paid.alsoNamed.some((n) => !sameSupplier(n, paidName))) return null;
    const byLabel = nameAgrees(paidName, mail.label);
    const byFile = mail.words.some((w) => nameAgrees(paidName, w.word));
    return {
      certainty: paid.holder !== null || byLabel || byFile ? 'sure' : 'suggestion',
      name: paidName.slice(0, 200),
      counterpartyId:
        paid.holder?.id ?? onlyOne(world.parties, (p) => sameName(p.name, paidName))?.id ?? null,
      from: 'payment',
      payment: paid.payment,
      ...(byLabel ? sender : noSender),
      fileName: fileNaming(mail, paidName),
    };
  }

  // The mail alone: sure only by the sender's own history (its domain agreeing), else a suggestion.
  const first = mailParties[0];
  if (first && !mailAgrees(first.name)) return null;
  if (mail.history)
    return {
      certainty: 'sure',
      name: mail.history.name.slice(0, 200),
      counterpartyId: mail.history.id,
      from: 'mail',
      payment: null,
      ...sender,
      fileName: fileNaming(mail, mail.history.name),
    };
  // A file's word counts alone only when it names a known supplier; the sender's domain counts alone. Together they
  // must agree.
  if (mail.fileParty && mail.label && !mail.domainParty && !nameAgrees(mail.fileParty.name, mail.label))
    return null;
  const party = mail.domainParty ?? mail.fileParty;
  const label = mail.label;
  const name =
    party?.name ??
    (label ? (mail.words.find((w) => w.word === compact(label))?.written ?? labelAsName(label)) : null);
  if (!name) return null;
  return {
    certainty: 'suggestion',
    name: name.slice(0, 200),
    counterpartyId: party?.id ?? null,
    from: 'mail',
    payment: null,
    ...(label ? sender : noSender),
    fileName: fileNaming(mail, name),
  };
}

/**
 * What a sure hint's evidence says it rests on, without an account number: the payee, the day and the payment's text
 * (`Voorbeeld Telecom · 2026-03-26 · VOORBEELD/26125086`), or the sender and the file's name.
 */
export function supplierHintEvidence(hint: SupplierHint): string {
  const parts =
    hint.from === 'payment' && hint.payment
      ? [hint.payment.payee, hint.payment.day, hint.payment.description]
      : [hint.sender, hint.fileName];
  return parts
    .filter((p): p is string => Boolean(p?.trim()))
    .join(' · ')
    .slice(0, 300);
}
