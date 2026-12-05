/**
 * The copy rules Finance settles by itself (`copies.ts`): the same mail, or the same text sent again, in both arrival
 * orders, and which of an invoice and its payment receipt is kept. Pure: no database.
 */

import type { FinanceRouting, InvoiceFields } from '@whombat/core';
import { emptyInvoiceFields } from '@whombat/core/finance';
import { describe, expect, it } from 'vitest';
import {
  type CopySide,
  copyReason,
  correctedOnOriginal,
  decidedAfter,
  evenText,
  inDecidedOrder,
  invoiceTitle,
  isOwnAnswer,
  mailKey,
  mayTakeBusiness,
  oneNumberPair,
  ownBusiness,
  RECEIPT_DAYS,
  readsAsPaymentReceipt,
  sameMailCopy,
  sameTextCopy,
  sameTwinFacts,
  stillCopyOf,
  takesReceiptsPlace,
  wholeText,
} from './copies';
import { planDossier } from './plan';
import { PDF_TEXT_MAX_CHARS } from './read';
import type { DossierRow } from './views';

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

  it('pairs a payment receipt only with an invoice of its day or up to some weeks before', () => {
    const paidOn = (day: string) => side({ ...receipt, fields: { ...receipt.fields, issueDate: day } });
    expect(copyReason(paidOn('2026-04-07'), invoice)).toBe('same_mail');
    expect(copyReason(paidOn('2026-05-22'), invoice)).toBe('same_mail');
    expect(RECEIPT_DAYS).toBe(45);
    // Paid before the invoice was dated, or months later: another month of the same subscription.
    expect(copyReason(paidOn('2026-04-06'), invoice)).toBeNull();
    expect(copyReason(invoice, paidOn('2026-04-06'))).toBeNull();
    expect(copyReason(paidOn('2026-05-23'), invoice)).toBeNull();
    expect(copyReason(paidOn('2026-07-07'), invoice)).toBeNull();
    // Two receipts of other days: neither is the other's invoice.
    expect(copyReason(paidOn('2026-04-10'), receipt)).toBeNull();
    expect(
      copyReason(side({ ...receipt, fields: { ...receipt.fields, issueDate: null } }), invoice),
    ).toBeNull();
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

  it('asks when a document’s text isn’t whole: a page without text, pages not read, or cut at the limit', () => {
    expect(copyReason(side({ mails: [OTHER_MAIL], texts: [null] }), side({ texts: [null] }))).toBeNull();
    expect(copyReason(again, side({ texts: [null] }))).toBeNull();
    const cover = { page: 1, text: 'Invoice ABC0012-0012' };
    expect(wholeText(2, [cover])).toBeNull();
    expect(wholeText(null, [cover])).toBeNull();
    expect(wholeText(1, [{ page: 1, text: '  ' }])).toBeNull();
    expect(wholeText(1, [{ page: 1, text: 'x'.repeat(PDF_TEXT_MAX_CHARS) }])).toBeNull();
    // Two scans with the same cover page and other pages without text never read as the same.
    const a = wholeText(2, [cover]);
    expect(sameTextCopy(side({ texts: [a] }), side({ mails: [OTHER_MAIL], texts: [a] }))).toBe(false);
    const whole = wholeText(2, [cover, { page: 2, text: 'Lines\n  and totals' }]);
    expect(whole).not.toBeNull();
    expect(wholeText(2, [cover, { page: 2, text: 'Lines and totals' }])).toBe(whole);
    expect(wholeText(3, [cover, { page: 2, text: 'Lines and totals' }])).toBeNull();
    expect(sameTextCopy(side({ texts: [whole] }), side({ mails: [OTHER_MAIL], texts: [whole] }))).toBe(true);
  });

  it('settles the same text while both wait for a business or a supplier, never across places', () => {
    const waiting = side({ adminId: null, mails: [] });
    expect(sameTextCopy(waiting, side({ adminId: null, mails: [OTHER_MAIL] }))).toBe(true);
    expect(sameTextCopy(waiting, side({ mails: [OTHER_MAIL] }))).toBe(false);
    const nameless = side({ counterpartyId: null, mails: [] });
    expect(sameTextCopy(nameless, side({ counterpartyId: null, mails: [OTHER_MAIL] }))).toBe(true);
    expect(sameTextCopy(nameless, side({ mails: [OTHER_MAIL] }))).toBe(false);
  });

  it('keeps a nameless copy quiet once its original is named', () => {
    const copy = side({ counterpartyId: null, mails: [OTHER_MAIL] });
    expect(stillCopyOf(copy, side(), 'same_text')).toBe(true);
    expect(stillCopyOf(side({ counterpartyId: 'fcp_other', mails: [OTHER_MAIL] }), side(), 'same_text')).toBe(
      false,
    );
  });
});

describe('which one is kept', () => {
  it('keeps the invoice over its payment receipt from the same mail', () => {
    expect(takesReceiptsPlace(invoice, receipt)).toBe(true);
    expect(takesReceiptsPlace(receipt, invoice)).toBe(false);
  });

  it('lets an invoice that waits for a business take its placed receipt’s place, and its business', () => {
    expect(takesReceiptsPlace(side({ adminId: null }), receipt)).toBe(true);
    expect(takesReceiptsPlace(side({ adminId: null }), { ...receipt, adminId: null })).toBe(true);
  });

  it('moves nothing between two invoices, two receipts, another mail or another business', () => {
    expect(takesReceiptsPlace(invoice, side())).toBe(false);
    expect(takesReceiptsPlace(side({ adminId: 'fad_2' }), receipt)).toBe(false);
    expect(takesReceiptsPlace(receipt, { ...receipt })).toBe(false);
    expect(takesReceiptsPlace(side({ mails: [OTHER_MAIL] }), receipt)).toBe(false);
  });

  it('keeps a paid invoice over its receipt, whichever arrived first, when the invoice prints what was paid', () => {
    const paidInvoice =
      'Invoice\nExample Cloud B.V.\nInvoice number ABC0012-0012\nDate paid April 9\nAmount paid €180.00';
    const stripeReceipt =
      'Receipt from Example Cloud B.V.\nReceipt #1234\nInvoice number ABC0012-0012\nDate paid April 9\nAmount paid €180.00';
    const inv = side({ paymentReceipt: readsAsPaymentReceipt(paidInvoice) });
    const rec = side({ ...receipt, paymentReceipt: readsAsPaymentReceipt(stripeReceipt) });
    expect(inv.paymentReceipt).toBe(false);
    expect(rec.paymentReceipt).toBe(true);
    expect(takesReceiptsPlace(inv, rec)).toBe(true);
    expect(takesReceiptsPlace(rec, inv)).toBe(false);
    expect(copyReason(rec, inv)).toBe('same_mail');
    expect(copyReason(inv, rec)).toBe('same_mail');
  });
});

describe('a copy Finance settled', () => {
  it('stays one while its original says the same, wherever the original is', () => {
    expect(stillCopyOf(receipt, invoice, 'same_mail')).toBe(true);
    expect(stillCopyOf(receipt, { ...invoice, adminId: 'fad_2', mails: [] }, 'same_mail')).toBe(true);
    expect(stillCopyOf(side({ mails: [OTHER_MAIL] }), invoice, 'same_text')).toBe(true);
  });

  it('no longer matches once its original’s number, amount or supplier is corrected', () => {
    expect(stillCopyOf(receipt, side({ invoiceNumberNorm: 'ABC00120013' }), 'same_mail')).toBe(false);
    expect(stillCopyOf(receipt, side({ fields: { ...invoice.fields, totalGross: 354 } }), 'same_mail')).toBe(
      false,
    );
    expect(stillCopyOf(receipt, side({ counterpartyId: 'fcp_2' }), 'same_mail')).toBe(false);
    expect(
      stillCopyOf(side(), side({ fields: { ...invoice.fields, issueDate: '2026-04-08' } }), 'same_text'),
    ).toBe(false);
  });
});

describe('Not a duplicate', () => {
  const row = {
    kind: 'purchase_invoice',
    invoiceNumberNorm: 'A1',
    counterpartyId: 'fcp_1',
    adminId: 'fad_1',
  };
  it('is refused for one supplier, kind and number while the other one is live in its business', () => {
    expect(oneNumberPair(row, { ...row, status: 'needs_review' })).toBe(true);
    expect(oneNumberPair(row, { ...row, status: 'booked' })).toBe(true);
    // One of them still waits for a business: it would only be settled as the copy again.
    expect(oneNumberPair({ ...row, adminId: null }, { ...row, status: 'ready' })).toBe(true);
    expect(oneNumberPair(row, { ...row, adminId: null, status: 'ready' })).toBe(true);
  });

  it('is taken across kinds, suppliers, businesses, or once the other is no invoice of its own', () => {
    expect(oneNumberPair(row, { ...row, kind: 'receipt', status: 'ready' })).toBe(false);
    expect(oneNumberPair(row, { ...row, counterpartyId: 'fcp_2', status: 'ready' })).toBe(false);
    expect(oneNumberPair(row, { ...row, adminId: 'fad_2', status: 'ready' })).toBe(false);
    expect(oneNumberPair(row, { ...row, status: 'not_invoice' })).toBe(false);
    expect(oneNumberPair(row, { ...row, status: 'duplicate' })).toBe(false);
    expect(
      oneNumberPair(
        { ...row, invoiceNumberNorm: null },
        { ...row, invoiceNumberNorm: null, status: 'ready' },
      ),
    ).toBe(false);
  });
});

describe('a dossier’s own business', () => {
  const conflict: FinanceRouting = {
    decision: 'ask',
    rule: null,
    evidence: [],
    candidates: ['fad_a', 'fad_b'],
    reason: 'conflict',
  };
  const said = (path: string, source: 'assistant' | 'pdf_text') => ({
    [path]: { source, documentId: null, page: null, path: null, text: null },
  });
  const row = (evidence: Record<string, never> | ReturnType<typeof said> = {}) => ({
    adminId: 'fad_a',
    routing: conflict,
    kind: 'purchase_invoice',
    evidence,
  });

  it('is none for one that came asking between businesses, wherever it followed another', () => {
    expect(ownBusiness(row())).toBeNull();
    expect(ownBusiness(row(said('buyer.vatId', 'pdf_text')))).toBeNull();
    // The assistant's fields on the other side say nothing about which of the owner's businesses it is for.
    expect(ownBusiness(row(said('supplier.vatId', 'assistant')))).toBeNull();
  });

  it('is the one it is in when the assistant’s fields pointed it elsewhere', () => {
    expect(ownBusiness(row(said('buyer.vatId', 'assistant')))).toBe('fad_a');
    expect(ownBusiness(row(said('issueDate', 'assistant')))).toBe('fad_a');
    expect(ownBusiness({ ...row(said('buyer.name', 'assistant')), adminId: 'fad_c' })).toBeNull();
  });
});

describe('a waiting invoice taking its receipt’s business', () => {
  const routing = (reason: FinanceRouting['reason'], candidates: string[]): FinanceRouting => ({
    decision: 'ask',
    rule: null,
    evidence: [],
    candidates,
    reason,
  });

  it('may when its own evidence names no business, or names that one', () => {
    expect(mayTakeBusiness(null, 'fad_a')).toBe(true);
    expect(mayTakeBusiness(routing('no_evidence', ['fad_b']), 'fad_a')).toBe(true);
    expect(mayTakeBusiness(routing('not_ours', ['fad_b']), 'fad_a')).toBe(true);
    expect(mayTakeBusiness(routing('several', ['fad_a', 'fad_b']), 'fad_a')).toBe(true);
    expect(mayTakeBusiness(routing('weak_only', []), 'fad_a')).toBe(true);
  });

  it('may not when its own name or VAT id point to other businesses', () => {
    expect(mayTakeBusiness(routing('several', ['fad_b', 'fad_c']), 'fad_a')).toBe(false);
    expect(mayTakeBusiness(routing('conflict', ['fad_b', 'fad_c']), 'fad_a')).toBe(false);
    expect(mayTakeBusiness(routing('weak_only', ['fad_b']), 'fad_a')).toBe(false);
  });
});

describe('what twins compare, wherever each is', () => {
  const fieldsOf = (over: Partial<InvoiceFields> = {}) =>
    ({
      currency: 'EUR',
      totalGross: 18000,
      amountDue: null,
      issueDate: '2026-04-07',
      ...over,
    }) as InvoiceFields;
  const doc = (over: Record<string, unknown> = {}) => ({
    counterpartyId: 'fcp_1',
    kind: 'purchase_invoice',
    invoiceNumberNorm: 'ABC00120001',
    fields: fieldsOf(),
    ...over,
  });

  it('still says the same with the same supplier, kind group and number, whatever the amount or day', () => {
    expect(sameTwinFacts(doc(), doc())).toBe(true);
    expect(sameTwinFacts(doc({ kind: 'receipt' }), doc())).toBe(true);
    expect(
      sameTwinFacts(doc({ fields: fieldsOf({ totalGross: 354, issueDate: '2026-04-09' }) }), doc()),
    ).toBe(true);
  });

  it('no longer does once a number, the supplier or the kind group differs', () => {
    expect(sameTwinFacts(doc({ invoiceNumberNorm: 'ABC00120003' }), doc())).toBe(false);
    expect(sameTwinFacts(doc({ counterpartyId: 'fcp_2' }), doc())).toBe(false);
    expect(sameTwinFacts(doc({ counterpartyId: null }), doc({ counterpartyId: null }))).toBe(false);
    expect(sameTwinFacts(doc({ kind: 'purchase_credit_note' }), doc())).toBe(false);
  });

  it('compares the amount and day when one has no number, and never two without one', () => {
    expect(sameTwinFacts(doc({ invoiceNumberNorm: null }), doc())).toBe(true);
    expect(
      sameTwinFacts(doc({ invoiceNumberNorm: null, fields: fieldsOf({ issueDate: '2026-04-08' }) }), doc()),
    ).toBe(false);
    expect(sameTwinFacts(doc({ invoiceNumberNorm: null }), doc({ invoiceNumberNorm: null }))).toBe(false);
  });

  describe('when a person changed the kind', () => {
    const by = (source: 'person' | 'assistant' | 'pdf_text') => ({
      documentType: { source, documentId: null, page: null, path: null, text: null },
    });
    const guess = { ...doc(), evidence: {} };

    it('on the original only, the guess keeps asking about it', () => {
      const original = { ...doc({ kind: 'purchase_credit_note' }), evidence: by('person') };
      expect(correctedOnOriginal(guess, original)).toBe(true);
      expect(correctedOnOriginal(guess, { ...original, evidence: by('assistant') })).toBe(true);
      // A sale reads whom it is from out of the other block: that changed with the kind.
      const sale = { ...doc({ kind: 'sales_invoice', counterpartyId: 'fcp_9' }), evidence: by('person') };
      expect(correctedOnOriginal(guess, sale)).toBe(true);
    });

    it('by a reader, or on the guess itself, the guess is planned from its facts', () => {
      const read = { ...doc({ kind: 'purchase_credit_note' }), evidence: by('pdf_text') };
      expect(correctedOnOriginal(guess, read)).toBe(false);
      const changed = { ...doc({ kind: 'purchase_credit_note' }), evidence: by('person') };
      expect(correctedOnOriginal(changed, { ...doc(), evidence: {} })).toBe(false);
      expect(correctedOnOriginal({ ...guess, evidence: by('person') }, changed)).toBe(false);
    });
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

  it('is not an invoice headed as one, also when it says when and how much was paid', () => {
    const paid = 'Date paid April 9, 2026\nAmount paid €180.00';
    expect(readsAsPaymentReceipt(`Invoice\nExample Cloud\nInvoice number ABC\n${paid}`)).toBe(false);
    expect(readsAsPaymentReceipt(`Example Cloud B.V.\nINVOICE\n${paid}`)).toBe(false);
    expect(readsAsPaymentReceipt(`Invoice #INV-0012\n${paid}`)).toBe(false);
    expect(readsAsPaymentReceipt('Factuur 2026-001\nBetaaldatum 9 april\nBetaald bedrag € 10,00')).toBe(
      false,
    );
    // A label is no title: a receipt that prints the invoice's number is still a receipt.
    expect(readsAsPaymentReceipt(`Example Cloud\nInvoice number\nABC-12\n${paid}`)).toBe(true);
    expect(readsAsPaymentReceipt(`Example Cloud\nInvoice number ABC-12\n${paid}`)).toBe(true);
    expect(readsAsPaymentReceipt(`Example Cloud\nInvoice date April 9\n${paid}`)).toBe(true);
    expect(readsAsPaymentReceipt(`Example Cloud\nInvoice: ABC-12\n${paid}`)).toBe(true);
    expect(readsAsPaymentReceipt(`Receipt from Example Cloud\nInvoice #INV-0012\n${paid}`)).toBe(true);
  });

  it('is not an invoice headed with its number or other words on the same line', () => {
    const paid = 'Date paid April 9, 2026\nAmount paid €180.00';
    expect(readsAsPaymentReceipt(`Invoice 54DB670A 0012\nExample Cloud\n${paid}`)).toBe(false);
    expect(readsAsPaymentReceipt(`Invoice   Acme\n${paid}`)).toBe(false);
    expect(
      readsAsPaymentReceipt(
        `Example Cloud B.V.\nFactuur april 2026\nBetaaldatum 9 april\nBetaald bedrag € 10,00`,
      ),
    ).toBe(false);
    expect(invoiceTitle('Invoice - April 2026')).toBe(true);
    expect(invoiceTitle('Rechnung Nr. 12345')).toBe(true);
    for (const label of ['Invoice number 12', 'Invoice No: 12', 'Invoice ID', 'Invoice paid', 'Invoiced to'])
      expect(invoiceTitle(label)).toBe(false);
  });

  it('keeps such an invoice over its receipt, whichever arrived first', () => {
    const paid = 'Date paid April 9, 2026\nAmount paid €180.00';
    for (const head of ['Invoice 54DB670A 0012', 'Invoice   Acme']) {
      const inv = side({ paymentReceipt: readsAsPaymentReceipt(`${head}\nExample Cloud\n${paid}`) });
      const rec = side({
        ...receipt,
        paymentReceipt: readsAsPaymentReceipt(`Receipt from Example Cloud\n${paid}`),
      });
      expect(takesReceiptsPlace(inv, rec)).toBe(true);
      expect(takesReceiptsPlace(rec, inv)).toBe(false);
      expect(copyReason(rec, inv)).toBe('same_mail');
      expect(copyReason(inv, rec)).toBe('same_mail');
    }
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

describe('Finance making a dossier a copy', () => {
  it('makes it one also when its own document couldn’t be read, before reading anything', async () => {
    const row = {
      id: 'fds_receipt',
      status: 'needs_review',
      problem: 'no_text',
      fields: emptyInvoiceFields(),
      duplicateOf: null,
    } as unknown as DossierRow;
    // Nothing is read: a database that answers nothing.
    const plan = await planDossier({} as never, row, {
      today: '2026-12-04',
      promote: true,
      duplicates: 'keep',
      copyOf: { of: 'fds_invoice', because: 'same_mail' },
    });
    expect(plan).toMatchObject({
      status: 'duplicate',
      duplicateOf: 'fds_invoice',
      copiedBecause: 'same_mail',
    });
    expect([...plan.wanted]).toEqual([]);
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

  it('orders copy answers made at one instant: a person’s first, Finance’s own after it, either way round', () => {
    const at = new Date('2026-12-04T10:00:00Z');
    const persons = {
      id: 'fqs_b',
      status: 'answered' as const,
      answer: { duplicate: false, of: 'fds_a' },
      answeredAt: at,
      createdAt: at,
    };
    const own = {
      id: 'fqs_a',
      status: 'withdrawn' as const,
      answer: { duplicate: true, automatic: 'same_mail', of: 'fds_c' },
      answeredAt: at,
      createdAt: at,
    };
    for (let i = 0; i < 50; i++) {
      const ids = i % 2 === 0 ? ['fqs_a', 'fqs_b'] : ['fqs_b', 'fqs_a'];
      const rows = [
        { ...persons, id: ids[0] as string },
        { ...own, id: ids[1] as string },
      ];
      expect(inDecidedOrder(i % 3 === 0 ? rows : [...rows].reverse()).at(-1)?.answer).toBe(own.answer);
    }
  });

  it('keeps each new copy decision a moment after the latest one', () => {
    const now = new Date('2026-12-04T10:00:00Z');
    const kept = { status: 'withdrawn' as const, answeredAt: now, createdAt: now };
    expect(decidedAfter([], now)).toEqual(now);
    expect(decidedAfter([kept], now).getTime()).toBe(now.getTime() + 1);
    expect(decidedAfter([{ ...kept, answeredAt: new Date(now.getTime() + 1) }], now).getTime()).toBe(
      now.getTime() + 2,
    );
    expect(decidedAfter([{ ...kept, answeredAt: new Date(now.getTime() - 5) }], now)).toEqual(now);
    // An open question is no decision.
    expect(decidedAfter([{ status: 'open', answeredAt: null, createdAt: now }], now)).toEqual(now);
  });

  it('keys a mail by its connection and message, and evens out whitespace', () => {
    expect(mailKey({ messageId: '<m1@example.com>' })).not.toBe(MAIL);
    expect(mailKey({ connectionId: 'con_1' })).toBeNull();
    expect(evenText('  a\n\tb  ')).toBe('a b');
  });
});
