/**
 * Telling an invoice among all the mail of an inbox: a bill names itself, has an amount and carries an invoice's
 * marks; a letter, a newsletter or terms of business with a price in them don't.
 */
import { describe, expect, it } from 'vitest';
import { emptyInvoiceFields } from './fields';
import { MAIL_FOLDER_INBOX, MAIL_FOLDER_RECEIVED, mailFolderKind, readsLikeInvoice } from './mail';

const fields = (over: Partial<ReturnType<typeof emptyInvoiceFields>> = {}) => ({
  ...emptyInvoiceFields(),
  ...over,
});

describe('which folders hold all incoming mail', () => {
  it('knows the inbox everywhere and all received mail on Gmail only', () => {
    expect(mailFolderKind('imap', MAIL_FOLDER_INBOX)).toBe('inbox');
    expect(mailFolderKind('google', MAIL_FOLDER_RECEIVED)).toBe('received');
    expect(mailFolderKind('imap', MAIL_FOLDER_RECEIVED)).toBeNull();
    expect(mailFolderKind('google', 'Label_7')).toBeNull();
  });
});

describe('reads like an invoice', () => {
  it('takes an invoice, a credit note and a receipt', () => {
    expect(
      readsLikeInvoice(fields({ documentType: 'invoice', invoiceNumber: '2026-001', totalGross: 12100 }), []),
    ).toBe(true);
    expect(
      readsLikeInvoice(fields({ documentType: 'credit_note', issueDate: '2026-03-01', totalGross: 500 }), []),
    ).toBe(true);
    expect(
      readsLikeInvoice(fields({ documentType: 'receipt', issueDate: '2026-03-01', amountDue: 450 }), []),
    ).toBe(true);
  });

  it('takes a bill in another language by its words', () => {
    const rechnung = fields({ issueDate: '2026-03-01', totalGross: 9900 });
    expect(readsLikeInvoice(rechnung, ['Rechnung Nr. 4471\nGesamt 99,00 €'])).toBe(true);
    expect(readsLikeInvoice(rechnung, ['Facture n° 88'])).toBe(true);
  });

  it('leaves out a document without an amount, without an invoice’s marks, or that doesn’t name itself a bill', () => {
    // Terms of business: they name invoices, but have no amount.
    expect(readsLikeInvoice(fields({ documentType: 'invoice', issueDate: '2026-01-01' }), [])).toBe(false);
    // A price list: an amount, but nothing an invoice carries.
    expect(readsLikeInvoice(fields({ documentType: 'invoice', totalGross: 2500 }), [])).toBe(false);
    // A newsletter or a ticket: a date and an amount, but it isn't a bill.
    expect(
      readsLikeInvoice(fields({ issueDate: '2026-05-04', totalGross: 4500 }), [
        'Your ticket for the concert',
      ]),
    ).toBe(false);
    // “Billing” and “invoiced” are not the word itself.
    expect(readsLikeInvoice(fields({ issueDate: '2026-05-04', totalGross: 4500 }), ['Billing update'])).toBe(
      false,
    );
  });

  it('counts VAT, a VAT id or a payment reference as an invoice’s mark', () => {
    const base = { documentType: 'invoice' as const, totalNet: 1000 };
    expect(readsLikeInvoice(fields({ ...base, paymentReference: 'RF18 5390 0754 7034' }), [])).toBe(true);
    expect(
      readsLikeInvoice(
        fields({ ...base, supplier: { ...emptyInvoiceFields().supplier, vatId: 'NL000099998B57' } }),
        [],
      ),
    ).toBe(true);
    expect(
      readsLikeInvoice(fields({ ...base, vat: [{ vatCode: null, rate: '21', base: 1000, vat: 210 }] }), []),
    ).toBe(true);
  });
});
