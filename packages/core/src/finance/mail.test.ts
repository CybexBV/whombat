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

describe('deeds, minutes and other legal documents', () => {
  // What Finance reads from a deed: the notary's costs and a date, enough for the amount and an invoice's mark.
  const deedFields = fields({ documentType: 'invoice', issueDate: '2026-04-07', totalGross: 125000 });
  const deed = (later: string) => [
    'AFSCHRIFT\nAKTE VAN FUSIE\nHeden, zeven april tweeduizend zesentwintig, verschenen voor mij, notaris:',
    'De verkrijgende vennootschap neemt alle rechten en plichten over.',
    'Artikel 4\nDe kosten van deze akte komen voor rekening van de verkrijgende vennootschap.',
    later,
  ];

  it('leaves out a deed whatever a later page says, even with an invoice’s totals', () => {
    expect(readsLikeInvoice(deedFields, deed('De notaris zendt hiervoor een factuur.'))).toBe(false);
    expect(
      readsLikeInvoice(
        { ...deedFields, totalVat: 21000, totalNet: 104000 },
        deed('Factuurnummer 2026-0451 · Totaal € 1.250,00'),
      ),
    ).toBe(false);
  });

  it('leaves out minutes, annual accounts and contracts in Dutch and English', () => {
    for (const first of [
      'Afschrift akte proces-verbaal van de algemene vergadering van aandeelhouders',
      'Notulen van de algemene vergadering',
      'Jaarrekening 2025',
      'Arbeidsovereenkomst voor onbepaalde tijd',
      'Minutes of the annual general meeting of shareholders',
      'Notarial deed of transfer',
      'Annual accounts 2025',
      'Lease agreement for office space',
    ])
      expect(readsLikeInvoice(deedFields, [first, 'Total 1,250.00 · invoice to follow'])).toBe(false);
  });

  it('keeps a real invoice that names a deed in a line item', () => {
    const notary = fields({
      documentType: 'invoice',
      invoiceNumber: '2026-0451',
      issueDate: '2026-04-07',
      totalGross: 151250,
      totalVat: 26250,
    });
    expect(
      readsLikeInvoice(notary, [
        'Notariskantoor Voorbeeld\nFactuur 2026-0451\nAkte van levering, Kerkstraat 1\nTotaal € 1.512,50',
      ]),
    ).toBe(true);
    expect(
      readsLikeInvoice(notary, [
        'Example Notaries\nInvoice\nDeed of transfer, 1 Example Street\nTotal 1,512.50',
      ]),
    ).toBe(true);
  });

  it('reads the first page that has text', () => {
    expect(readsLikeInvoice(deedFields, ['', '  ', 'Factuur 2026-0451\nTotaal € 1.250,00'])).toBe(true);
    expect(readsLikeInvoice(deedFields, ['', 'Akte van fusie', 'factuur'])).toBe(false);
  });

  it('takes an invoice word only further on with an invoice’s totals', () => {
    const cover = ['Geachte relatie, hierbij de stukken van dit kwartaal.'];
    const dated = fields({ documentType: 'invoice', issueDate: '2026-05-04', totalGross: 4500 });
    expect(readsLikeInvoice(dated, [...cover, 'Factuur 88 · Totaal € 45,00'])).toBe(false);
    expect(readsLikeInvoice({ ...dated, totalVat: 781 }, [...cover, 'Factuur 88 · Totaal € 45,00'])).toBe(
      true,
    );
    expect(readsLikeInvoice({ ...dated, totalNet: 3719 }, [...cover, 'Invoice 88 · Total € 45.00'])).toBe(
      true,
    );
  });

  it('names a bill on the first page by an invoice’s label or a kind of invoice', () => {
    const dated = fields({ documentType: 'invoice', issueDate: '2026-05-04', totalGross: 4500 });
    expect(readsLikeInvoice(dated, ['Akte-nummer 12\nFactuurnummer: 88'])).toBe(true);
    expect(readsLikeInvoice(dated, ['Huurovereenkomst Kerkstraat 1\nJe maandfactuur'])).toBe(true);
    expect(readsLikeInvoice(dated, ['Statuten\nVerkoopfactuur V-88'])).toBe(true);
  });
});
