/**
 * The mail folders Finance can read besides the person's own labels and folders (Whombat finance.md, "Mail intake"):
 * the inbox, and on Gmail all received mail, and how Finance tells an invoice among all the mail those hold. Pure.
 */
import type { FinanceMailSource, InvoiceFields } from '../domain/finance.js';

/** The inbox: Gmail's own label id, and the path every IMAP server answers to for it. */
export const MAIL_FOLDER_INBOX = 'INBOX';

/**
 * All mail a Gmail mailbox received, in the inbox or archived. Gmail has no archive folder (archived mail is mail
 * without the Inbox label), so this is a choice of Whombat's own, an id no Gmail label can have.
 */
export const MAIL_FOLDER_RECEIVED = 'whombat:received';

/** A folder that holds a mailbox's incoming mail as a whole rather than mail someone sorted into it. */
export type MailFolderKind = 'inbox' | 'received';

/** Which of the two a source's folder is, or null for one of the person's own labels or folders. */
export function mailFolderKind(
  provider: FinanceMailSource['provider'],
  folderId: string,
): MailFolderKind | null {
  if (folderId === MAIL_FOLDER_INBOX) return 'inbox';
  if (provider === 'google' && folderId === MAIL_FOLDER_RECEIVED) return 'received';
  return null;
}

/** Words that name a bill in the languages invoices usually come in, as a whole word anywhere in the text. */
const BILL_WORDS =
  /\b(factuur|facturen|creditnota|creditfactuur|kassabon|kwitantie|betaalbewijs|invoice|credit\s*note|receipt|bill|rechnung|gutschrift|quittung|facture|avoir|reçu|fattura|ricevuta|factura|recibo)\b/i;

/**
 * Other ways a page names itself a bill, as Finance's PDF reader tells the document type: a kind of invoice written as
 * one word (`Verkoopfactuur`, never a pro forma), an invoice's own label (`Factuurnummer`, `FactuurDatum`, `Invoice no`,
 * `Rechnungsnummer`) and a shop's thanks for a purchase.
 */
const BILL_MARKS = [
  /\b(?!pro-?forma|forma)\p{L}+factuur\b/iu,
  /\b(?:factuurnummer|factuurnr|factuurdatum|rechnungsnummer|rechnungsdatum)\b/i,
  /[Ff]actuur(?=\p{Lu})/u,
  /\b(?:thanks\s+for\s+your\s+(?:purchase|payment|order)|bedankt\s+voor\s+(?:je|uw)\s+(?:aankoop|bestelling|betaling))\b/i,
];

/** Whether a page's text names it a bill: an invoice, a credit note or a receipt. */
function namesBill(text: string): boolean {
  return BILL_WORDS.test(text) || BILL_MARKS.some((re) => re.test(text));
}

/**
 * Legal and company documents, in Dutch and English, as their first page names them: a deed (a notary's, a merger's,
 * a transfer's), minutes of a meeting, articles of association, an extract from the trade register, annual accounts, an
 * employment contract and a lease. A notary or an accountant sends these by mail too, with amounts and dates in them.
 */
const LEGAL_DOCUMENTS = [
  /\b(?:oprichtings|fusie|splitsings|leverings|transport|hypotheek|wijzigings|schenkings)?akte\b/i,
  /\bproces[-\s]?verbaal\b/i,
  /\bnotulen\b/i,
  /\bstatuten(?:wijziging)?\b/i,
  /\buittreksel\s+(?:uit\s+)?(?:het\s+)?(?:handelsregister|kvk|kamer\s+van\s+koophandel)\b/i,
  /\bjaarrekening\b/i,
  /\b(?:arbeids|huur)overeenkomst\b/i,
  /\bdeed\b/i,
  /\bminutes\s+of\s+(?:the\s+|an?\s+)?(?:[\p{L}-]+\s+){0,3}meeting\b/iu,
  /\bmeeting\s+minutes\b/i,
  /\b(?:articles|certificate)\s+of\s+(?:association|incorporation)\b/i,
  /\bextract\s+from\s+the\s+(?:trade|commercial|companies)\s+register\b/i,
  /\b(?:trade|commercial)\s+register\s+extract\b/i,
  /\b(?:annual\s+accounts|financial\s+statements)\b/i,
  /\bemployment\s+(?:contract|agreement)\b/i,
  /\b(?:lease|tenancy|rental)\s+agreement\b/i,
];

/** Whether a page's text names a legal or company document (see `LEGAL_DOCUMENTS`). */
function namesLegalDocument(text: string): boolean {
  return LEGAL_DOCUMENTS.some((re) => re.test(text));
}

/**
 * Whether a document read from the inbox or all received mail reads like an invoice, a credit note or a receipt, from
 * the fields Finance read and its text: it names itself as one, it has an amount, and it has something an invoice
 * carries (a number, a date, VAT, a VAT id or a payment reference). An e-invoice (UBL) always does; a document without
 * text can't tell, and isn't asked.
 *
 * Its first page with text says what it is. One that names itself a bill there reads like one. One whose first page names
 * a legal or company document (a deed, minutes, annual accounts, a contract) and not a bill doesn't, whatever a later
 * page says. A bill's word only further on (a letter with its invoice behind it, a report that mentions one) counts only
 * with the totals an invoice has: a total with its VAT or its amount before VAT. Without pages the document type Finance
 * read says it.
 */
export function readsLikeInvoice(
  fields: Pick<
    InvoiceFields,
    | 'documentType'
    | 'invoiceNumber'
    | 'issueDate'
    | 'totalNet'
    | 'totalVat'
    | 'totalGross'
    | 'amountDue'
    | 'vat'
    | 'supplier'
    | 'buyer'
    | 'paymentReference'
  >,
  pages: readonly string[],
): boolean {
  const amount =
    fields.totalGross !== null ||
    fields.amountDue !== null ||
    fields.totalNet !== null ||
    fields.totalVat !== null ||
    fields.vat.length > 0;
  const marks =
    fields.invoiceNumber !== null ||
    fields.issueDate !== null ||
    fields.vat.length > 0 ||
    fields.supplier.vatId !== null ||
    fields.buyer.vatId !== null ||
    fields.paymentReference !== null;
  if (!amount || !marks) return false;
  const [first, ...later] = pages.filter((p) => p.trim() !== '');
  if (first === undefined) return fields.documentType !== 'unknown';
  if (namesBill(first)) return true;
  if (namesLegalDocument(first)) return false;
  const namedLater = fields.documentType !== 'unknown' || later.some(namesBill);
  const totals =
    (fields.totalGross !== null || fields.amountDue !== null) &&
    (fields.totalVat !== null || fields.totalNet !== null || fields.vat.length > 0);
  return namedLater && totals;
}
