/**
 * The copy rules Finance settles by itself (`copies.ts`): the same mail, or the same text sent again, in both arrival
 * orders, and which of an invoice and its payment receipt is kept. Pure: no database.
 */
import { describe, expect, it } from 'vitest';
import {
  type CopySide,
  copyReason,
  evenText,
  isOwnAnswer,
  mailKey,
  readsAsPaymentReceipt,
  sameMailCopy,
  sameTextCopy,
  takesReceiptsPlace,
} from './copies';

const MAIL = mailKey({ connectionId: 'con_1', messageId: '<m1@example.com>' }) as string;
const OTHER_MAIL = mailKey({ connectionId: 'con_1', messageId: '<m2@example.com>' }) as string;

const side = (over: Partial<CopySide> = {}): CopySide => ({
  adminId: 'fad_1',
  counterpartyId: 'fcp_1',
  kind: 'purchase_invoice',
  invoiceNumberNorm: 'ABC00120012',
  fields: { currency: 'EUR', totalGross: 18000, amountDue: null, issueDate: '2026-04-07' },
  mails: [MAIL],
  texts: ['1:Invoice Invoice number ABC0012-0012'],
  paymentReceipt: false,
  ...over,
});
const invoice = side();
const receipt = side({
  fields: { currency: 'EUR', totalGross: 18000, amountDue: null, issueDate: '2026-04-09' },
  texts: ['1:Receipt from Example Cloud Receipt #1234'],
  paymentReceipt: true,
});

describe('the same mail', () => {
  it('settles an invoice and its payment receipt, whichever came first, also on another day', () => {
    expect(copyReason(receipt, invoice)).toBe('same_mail');
    expect(copyReason(invoice, receipt)).toBe('same_mail');
  });

  it('settles two invoices of the same day, also when the copy still waits for a business', () => {
    expect(sameMailCopy(side(), side({ texts: ['1:other'] }))).toBe(true);
    expect(sameMailCopy(side({ adminId: null }), side({ adminId: null }))).toBe(true);
    expect(sameMailCopy(side({ adminId: null }), invoice)).toBe(true);
    expect(sameMailCopy(invoice, side({ adminId: null }))).toBe(false);
  });

  it('asks when the day differs and neither is a payment receipt', () => {
    expect(copyReason(side({ fields: { ...invoice.fields, issueDate: '2026-04-08' } }), invoice)).toBeNull();
  });

  it('asks for another amount or another currency', () => {
    expect(copyReason(side({ fields: { ...receipt.fields, totalGross: 354 } }), invoice)).toBeNull();
    expect(copyReason(side({ fields: { ...receipt.fields, currency: 'USD' } }), invoice)).toBeNull();
    expect(copyReason(side({ fields: { ...invoice.fields, totalGross: null } }), invoice)).toBeNull();
  });

  it('never settles a document without a number, nor two invoices with different numbers', () => {
    expect(copyReason(side({ invoiceNumberNorm: null }), side({ invoiceNumberNorm: null }))).toBeNull();
    expect(copyReason(side({ invoiceNumberNorm: null }), invoice)).toBeNull();
    expect(copyReason(side({ invoiceNumberNorm: 'ABC00120013' }), invoice)).toBeNull();
  });

  it('needs the same supplier, business, kind group and mail', () => {
    expect(sameMailCopy(side({ counterpartyId: 'fcp_2' }), invoice)).toBe(false);
    expect(sameMailCopy(side({ counterpartyId: null }), side({ counterpartyId: null }))).toBe(false);
    expect(sameMailCopy(side({ adminId: 'fad_2' }), invoice)).toBe(false);
    expect(sameMailCopy(side({ kind: 'receipt' }), invoice)).toBe(true);
    expect(sameMailCopy(side({ kind: 'purchase_credit_note' }), invoice)).toBe(false);
    expect(sameMailCopy(side({ mails: [OTHER_MAIL] }), invoice)).toBe(false);
  });
});

describe('another mail', () => {
  const again = side({ mails: [OTHER_MAIL] });

  it('settles the same invoice sent again with the same text on every page', () => {
    expect(copyReason(again, invoice)).toBe('same_text');
    expect(
      sameTextCopy(side({ texts: ['1:Invoice  Invoice number\nABC0012-0012'.replace(/\s+/g, ' ')] }), again),
    ).toBe(true);
  });

  it('asks when the text, the day or the kind differ, or there is no text', () => {
    expect(copyReason(side({ mails: [OTHER_MAIL], texts: ['1:Reminder'] }), invoice)).toBeNull();
    expect(copyReason(side({ mails: [OTHER_MAIL], texts: [] }), side({ texts: [] }))).toBeNull();
    expect(
      copyReason(
        side({ mails: [OTHER_MAIL], fields: { ...invoice.fields, issueDate: '2026-05-07' } }),
        invoice,
      ),
    ).toBeNull();
    expect(copyReason(side({ mails: [OTHER_MAIL], kind: 'receipt' }), invoice)).toBeNull();
    expect(copyReason(receipt, side({ mails: [OTHER_MAIL] }))).toBeNull();
  });

  it('never settles in a business it doesn’t know', () => {
    expect(sameTextCopy(side({ adminId: null, mails: [] }), side({ adminId: null, mails: [] }))).toBe(false);
  });
});

describe('which one is kept', () => {
  it('keeps the invoice over its payment receipt from the same mail', () => {
    expect(takesReceiptsPlace(invoice, receipt)).toBe(true);
    expect(takesReceiptsPlace(receipt, invoice)).toBe(false);
  });

  it('moves nothing between two invoices, two receipts, another mail or another business', () => {
    expect(takesReceiptsPlace(invoice, side())).toBe(false);
    expect(takesReceiptsPlace(side({ adminId: null }), receipt)).toBe(false);
    expect(takesReceiptsPlace(receipt, { ...receipt })).toBe(false);
    expect(takesReceiptsPlace(side({ mails: [OTHER_MAIL] }), receipt)).toBe(false);
  });
});

describe('a payment receipt', () => {
  it('is told by its title near the top of page 1', () => {
    expect(readsAsPaymentReceipt('Receipt from Example Cloud\nReceipt #1234-5678\nInvoice number ABC')).toBe(
      true,
    );
    expect(readsAsPaymentReceipt('Example B.V.\nBetaalbewijs\nFactuurnummer 12')).toBe(true);
    expect(readsAsPaymentReceipt('Kwitantie\nVoor ontvangen')).toBe(true);
  });

  it('is told by when and how much was paid', () => {
    expect(
      readsAsPaymentReceipt(
        'Example Cloud\nInvoice number ABC\nDate paid April 9, 2026\nAmount paid €180.00',
      ),
    ).toBe(true);
  });

  it('is not an invoice that only says what is due', () => {
    expect(
      readsAsPaymentReceipt('Invoice\nInvoice number ABC\nDate due April 9, 2026\nAmount due €180.00'),
    ).toBe(false);
    expect(readsAsPaymentReceipt('Factuur\nFactuurnummer 12\nTotaal € 10,00')).toBe(false);
    const late = ['Invoice', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'Receipt of goods'].join('\n');
    expect(readsAsPaymentReceipt(late)).toBe(false);
  });
});

describe('records and keys', () => {
  it('tells Finance’s own answer from a person’s', () => {
    expect(isOwnAnswer({ status: 'withdrawn', answer: { duplicate: true, automatic: 'same_mail' } })).toBe(
      true,
    );
    expect(isOwnAnswer({ status: 'answered', answer: { duplicate: true } })).toBe(false);
    expect(isOwnAnswer({ status: 'withdrawn', answer: null })).toBe(false);
  });

  it('keys a mail by its connection and message, and evens out whitespace', () => {
    expect(mailKey({ messageId: '<m1@example.com>' })).not.toBe(MAIL);
    expect(mailKey({ connectionId: 'con_1' })).toBeNull();
    expect(evenText('  a\n\tb  ')).toBe('a b');
  });
});
