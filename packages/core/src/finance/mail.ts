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
 * Whether a document read from the inbox or all received mail reads like an invoice, a credit note or a receipt, from
 * the fields Finance read and its text: it names itself as one, it has an amount, and it has something an invoice
 * carries (a number, a date, VAT, a VAT id or a payment reference). An e-invoice (UBL) always does; a document without
 * text can't tell, and isn't asked.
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
  const named = fields.documentType !== 'unknown' || pages.some((p) => BILL_WORDS.test(p));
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
  return named && amount && marks;
}
