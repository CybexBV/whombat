import { describe, expect, it } from 'vitest';
import { guessPdfFields } from './pdf-fields';
import type { KnownBusiness } from './pdf-parties';

const DUTCH_INVOICE = [
  [
    'Acme Supplies B.V.',
    'Voorbeeldstraat 1',
    '1234 AB Utrecht',
    'KvK: 00099995',
    'Btw-nummer: NL000099995B12',
    '',
    'Factuur aan:',
    'Voorbeeld Holding B.V.',
    'Voorbeeldlaan 10',
    '1011 AA Amsterdam',
    'Uw btw-nummer: NL000099998B57',
    '',
    'Factuur',
    'Factuurnummer: INV-2026-0042',
    'Factuurdatum: 01-12-2026',
    'Vervaldatum: 31 december 2026',
    '',
    'Omschrijving Aantal Bedrag',
    'Bureaustoel 4 € 1.000,00',
    'Koffiebonen 10 € 200,00',
  ].join('\n'),
  [
    'Subtotaal € 1.200,00',
    'Btw 21% over € 1.000,00 € 210,00',
    'Btw 9% over € 200,00 € 18,00',
    'Totaal te betalen € 1.428,00',
    'Gelieve te betalen op NL91 ABNA 0417 1643 00 t.n.v. Acme Supplies B.V.',
  ].join('\n'),
];

describe('guessing an invoice’s fields from its PDF text', () => {
  const guess = guessPdfFields(DUTCH_INVOICE);

  it('reads the number, dates and amounts of a Dutch invoice', () => {
    expect(guess.fields).toMatchObject({
      documentType: 'invoice',
      invoiceNumber: 'INV-2026-0042',
      issueDate: '2026-12-01',
      dueDate: '2026-12-31',
      currency: 'EUR',
      totalNet: 120000,
      totalVat: 22800,
      totalGross: 142800,
      amountDue: 142800,
      vat: [
        { vatCode: null, rate: '21', base: 100000, vat: 21000 },
        { vatCode: null, rate: '9', base: 20000, vat: 1800 },
      ],
    });
  });

  it('says on which page and from which words each value was read', () => {
    expect(guess.evidence.invoiceNumber).toEqual({
      source: 'pdf_text',
      documentId: null,
      page: 1,
      path: null,
      text: 'Factuurnummer: INV-2026-0042',
    });
    expect(guess.evidence.totalGross).toMatchObject({ page: 2, text: 'Totaal te betalen € 1.428,00' });
  });

  it('gives the buyer what its block says, and the supplier the account it asks to be paid on', () => {
    expect(guess.fields.buyer).toEqual({
      name: 'Voorbeeld Holding B.V.',
      vatId: 'NL000099998B57',
      registrationId: null,
      address: { street: 'Voorbeeldlaan 10', postcode: '1011 AA', city: 'Amsterdam', country: 'NL' },
      iban: null,
      email: null,
    });
    expect(guess.fields.supplier).toMatchObject({ name: 'Acme Supplies B.V.', iban: 'NL91ABNA0417164300' });
  });

  it('gives the supplier the one other VAT id once the buyer’s is read, and leaves the rest unassigned', () => {
    expect(guess.fields.supplier.vatId).toBe('NL000099995B12');
    expect(guess.evidence['supplier.vatId']).toMatchObject({ text: 'Btw-nummer: NL000099995B12' });
    expect(guess.fields.supplier.registrationId).toBeNull();
    expect(guess.unassigned).toEqual([{ kind: 'registrationId', value: '00099995', page: 1 }]);
  });

  it('leaves VAT ids unassigned while the buyer’s isn’t read, the company above them the supplier', () => {
    const lone = guessPdfFields([
      'Acme Supplies B.V.\nBtw-nummer: NL000099995B12\nFactuur 12\nTotaal € 10,00',
    ]);
    expect(lone.fields.supplier).toMatchObject({ name: 'Acme Supplies B.V.', vatId: null });
    expect(lone.unassigned).toEqual([{ kind: 'vatId', value: 'NL000099995B12', page: 1 }]);
  });

  it('leaves both unassigned when two other VAT ids could be the supplier’s', () => {
    const two = guessPdfFields([
      'Factuur aan:\nVoorbeeld Holding B.V.\nUw btw-nummer: NL000099998B57\n\nAcme Supplies B.V.\nBtw-nummer: NL000099995B12\nVAT number: DE000099991',
    ]);
    expect(two.fields.buyer.vatId).toBe('NL000099998B57');
    expect(two.fields.supplier.vatId).toBeNull();
    expect(two.unassigned.map((u) => u.value)).toEqual(['NL000099995B12', 'DE000099991']);
  });
});

/**
 * A Dutch invoice laid out as Google's are: the supplier's address with its VAT id and no heading, the buyer under
 * “Factuuradres” after a contact person, and the details and totals drawn as a column of values apart from their
 * labels. `rows` is the same page as it looks, as the PDF reader gives it.
 */
describe('an invoice whose values stand apart from their labels', () => {
  const page = [
    'Factuur',
    'Factuurnummer: 9000000042',
    '..............................................................9000000042',
    '..............................................................30 nov 2026',
    '..............................................................0000-0000-0000',
    'Details',
    'Factuurnummer',
    'Factuurdatum',
    'Facturerings-ID',
    '€ 13,60',
    'Totaal in EUR',
    '€ 13,60',
    '€ 0,00',
    '€ 13,60',
    'Overzicht voor 1 nov 2026 - 30 nov 2026',
    'Subtotaal in EUR',
    'btw (0%)',
    'Totaal in EUR',
    'Cloudvoorbeeld EMEA Limited',
    'Voorbeeldplein 1',
    'Dublin 2',
    'Ireland',
    'Btw-nummer: IE0000000WA',
    'Factuuradres',
    'Jan Voorbeeld',
    'Voorbeeld Holding BV',
    'Voorbeeldlaan 10',
    '1011 AA Amsterdam',
    'Netherlands',
    'Btw-nummer: NL 000099998B57',
  ].join('\n');
  const rows = [
    'Cloudvoorbeeld EMEA Limited',
    'Factuur Voorbeeldplein 1',
    'Factuurnummer: 9000000042',
    'Btw-nummer: IE0000000WA',
    'Factuuradres',
    'Jan Voorbeeld',
    'Voorbeeld Holding BV',
    'Details',
    'Factuurnummer 9000000042',
    'Factuurdatum 30 nov 2026',
    'Totaal in EUR € 13,60',
    'Subtotaal in EUR € 13,60',
    'btw (0%) € 0,00',
    'Totaal in EUR € 13,60',
  ].join('\n');
  const guess = guessPdfFields([page], [rows]);

  it('reads the buyer from “Factuuradres”, by its company line rather than the contact person', () => {
    expect(guess.fields.buyer).toMatchObject({
      name: 'Voorbeeld Holding BV',
      vatId: 'NL000099998B57',
      address: { street: 'Voorbeeldlaan 10', postcode: '1011 AA', city: 'Amsterdam', country: 'NL' },
    });
  });

  it('reads the supplier from its VAT id and the company line above it', () => {
    expect(guess.fields.supplier).toMatchObject({
      name: 'Cloudvoorbeeld EMEA Limited',
      vatId: 'IE0000000WA',
    });
    expect(guess.unassigned).toEqual([]);
  });

  it('reads the date and the totals from the lines as they look', () => {
    expect(guess.fields).toMatchObject({
      invoiceNumber: '9000000042',
      issueDate: '2026-11-30',
      totalNet: 1360,
      totalVat: 0,
      totalGross: 1360,
      vat: [{ rate: '0', base: 1360, vat: 0 }],
    });
    expect(guess.evidence.issueDate).toMatchObject({ page: 1, text: 'Factuurdatum 30 nov 2026' });
  });

  it('reads the same without the rows, except what only they place', () => {
    const plain = guessPdfFields([page]);
    expect(plain.fields.buyer.name).toBe('Voorbeeld Holding BV');
    expect(plain.fields.issueDate).toBeNull();
  });
});

describe('an English credit note', () => {
  const guess = guessPdfFields([
    [
      'Credit note',
      'Credit note number: CN2026/0007',
      'Date: 2026-12-05',
      'Bill to: Voorbeeld Holding B.V.',
      'Our VAT number: NL000099995B12',
      'Your VAT number: NL 0000 99998 B57',
      '',
      'Subtotal -250.00',
      'VAT 21% -52.50',
      'Total -302.50',
    ].join('\n'),
  ]);

  it('keeps the amounts positive, the amount credited', () => {
    expect(guess.fields).toMatchObject({
      documentType: 'credit_note',
      invoiceNumber: 'CN2026/0007',
      issueDate: '2026-12-05',
      totalNet: 25000,
      totalVat: 5250,
      totalGross: 30250,
      vat: [{ rate: '21', base: 25000, vat: 5250 }],
    });
  });

  it('goes by “our” and “your” before a label, even inside the buyer’s block', () => {
    expect(guess.fields.buyer).toMatchObject({ name: 'Voorbeeld Holding B.V.', vatId: 'NL000099998B57' });
    expect(guess.fields.supplier.vatId).toBe('NL000099995B12');
    expect(guess.unassigned).toEqual([]);
  });
});

describe('amounts in a currency with other decimals', () => {
  it('reads yen without decimals and dinars with three', () => {
    const yen = guessPdfFields([
      'Invoice INV-8\nInvoice date: 2027-01-12\nSubtotal JPY 1,500\nVAT 10% 1,500 150\nTotal due JPY 1,650.00',
    ]);
    expect(yen.fields).toMatchObject({
      currency: 'JPY',
      totalNet: 1500,
      totalGross: 1650,
      vat: [{ rate: '10', base: 1500, vat: 150 }],
    });
    const dinars = guessPdfFields(['Invoice INV-9\nSubtotal KWD 12.500\nTotal due KWD 1,012.500']);
    expect(dinars.fields).toMatchObject({ currency: 'KWD', totalNet: 12500, totalGross: 1012500 });
  });
});

describe('what the guess leaves alone', () => {
  it('doesn’t read a date or part of a longer number as money', () => {
    const guess = guessPdfFields(['Factuur 2026.0012\nTotaal € 50,00 voldaan op 12.05.2026']);
    expect(guess.fields.totalGross).toBe(5000);
    // Nor the end of a date as a whole amount in a currency without decimals.
    const yen = guessPdfFields(['Invoice INV-10\nTotal due JPY 2,000 by 2027-01-31']);
    expect(yen.fields.totalGross).toBe(2000);
  });

  it('gives a debited account to the buyer and a word inside the label its owner', () => {
    const guess = guessPdfFields([
      'Invoice INV-7\nHet bedrag wordt via incasso afgeschreven van NL20 INGB 0001 2345 67\nBtw-nummer afnemer: NL000099998B57',
    ]);
    expect(guess.fields.buyer).toMatchObject({ iban: 'NL20INGB0001234567', vatId: 'NL000099998B57' });
    expect(guess.fields.supplier.iban).toBeNull();
  });

  it('doesn’t list an identifier as unassigned once another line says whose it is', () => {
    const guess = guessPdfFields(['VAT number: NL000099995B12\n\nOur VAT number: NL000099995B12']);
    expect(guess.fields.supplier.vatId).toBe('NL000099995B12');
    expect(guess.unassigned).toEqual([]);
  });

  it('ignores an IBAN that fails its check and finds nothing in an empty text', () => {
    const guess = guessPdfFields(['Betalen op NL02 RABO 0123 4567 89']);
    expect(guess.fields.supplier.iban).toBeNull();
    expect(guess.unassigned).toEqual([]);
    const empty = guessPdfFields(['', '']);
    expect(empty.fields.documentType).toBe('unknown');
    expect(empty.evidence).toEqual({});
  });
});

/** The owner's businesses, as Finance gives them to the reader. */
const KNOWN: KnownBusiness[] = [
  { vatIds: ['NL000099998B57'], registrationIds: ['00099998'], names: ['Voorbeeld Holding B.V.'] },
  { vatIds: ['NL000099997B68'], registrationIds: ['00099997'], names: ['Voorbeeld Werkplaats B.V.'] },
];

describe('totals that add up', () => {
  it('reads the amount without VAT, the VAT and the total when a table header says “Totaal”', () => {
    const page = [
      'Factuur',
      'Factuurnummer: 1700000042',
      'Omschrijving Aantal Btw Totaal',
      'Laadsessies (Periode 01-11-2026 - 30-11-2026) 2 21,00% EUR 28,49',
      'Subtotaal (excl. btw) EUR 28,49',
      'Btw 21,00% EUR 5,98',
      'Totaal (incl. btw) EUR 34,47',
    ].join('\n');
    expect(guessPdfFields([page]).fields).toMatchObject({
      totalNet: 2849,
      totalVat: 598,
      totalGross: 3447,
      amountDue: 3447,
      vat: [{ rate: '21', base: 2849, vat: 598 }],
    });
  });

  it('reads “Totaal” as the amount without VAT when the VAT comes after it', () => {
    const page = [
      'Factuur',
      'Factuurnummer: 20260000005',
      'Totaal EUR 5,00',
      'Verkoop BTW hoog 1,05',
      'Totaal (incl. BTW) EUR 6,05',
    ].join('\n');
    expect(guessPdfFields([page]).fields).toMatchObject({ totalNet: 500, totalVat: 105, totalGross: 605 });
  });

  it('takes the invoice’s totals over a sum of lines that is a little off', () => {
    const page = [
      'Factuurbijlage OP1000001',
      'Totaalbedrag: 307,09 EUR',
      '21% btw over EUR 307,09: 64,49 EUR',
      'Totaal factuurbedrag incl. btw: 371,58 EUR 371,63 EUR',
    ].join('\n');
    expect(guessPdfFields([page]).fields).toMatchObject({
      totalNet: 30709,
      totalVat: 6449,
      totalGross: 37158,
    });
  });

  it('reads “Factuurtotaal” and a part without VAT beside the rate’s own base', () => {
    const page = [
      'Factuur',
      'Factuurnummer: 2026-0042',
      'Werkzaamheden € 1.000,00',
      'Leges € 135,00',
      'Subtotaal € 1.135,00',
      'BTW 21% over € 1.000,00 € 210,00',
      'Factuurtotaal € 1.345,00',
    ].join('\n');
    expect(guessPdfFields([page]).fields).toMatchObject({
      totalNet: 113500,
      totalVat: 21000,
      totalGross: 134500,
      vat: [
        { rate: '21', base: 100000, vat: 21000 },
        { rate: '0', base: 13500, vat: 0 },
      ],
    });
  });

  it('reads “Factuureindbedrag” as the total, and a rate’s own base only on an invoice with one rate', () => {
    const one = [
      'Factuur',
      'Leges € 135,00',
      'BTW 21% over € 1.000,00 € 210,00',
      'Factuureindbedrag € 1.345,00',
    ];
    expect(guessPdfFields([one.join('\n')]).fields).toMatchObject({
      totalNet: 113500,
      totalVat: 21000,
      totalGross: 134500,
    });
    const two = ['Factuur', 'Te betalen 204,10', 'BTW 9% over 10,39 EUR 0,94', 'BTW 21% over 10,39 EUR 2,18'];
    expect(guessPdfFields([two.join('\n')]).fields.totalNet).toBeNull();
    const none = [
      'Factuur',
      'Subtotaal € 89,46',
      'btw 0% over € 0,13 € 0,00',
      'btw 21% over € 89,33 € 18,76',
      'Totaal € 108,22',
    ];
    expect(guessPdfFields([none.join('\n')]).fields).toMatchObject({
      totalNet: 8946,
      totalVat: 1876,
      totalGross: 10822,
    });
  });

  it('reads an invoice whose total is below zero as a credit note, its amounts the ones credited', () => {
    const page = [
      'Factuurnummer: 260000042',
      'Maandfactuur',
      'Verrekening februari -153,23',
      'Voorschot april 60,99',
      'Totaal inclusief btw € -71,00',
      'Btw (21%) € -12,32',
    ].join('\n');
    expect(guessPdfFields([page]).fields).toMatchObject({
      documentType: 'credit_note',
      totalNet: 5868,
      totalVat: 1232,
      totalGross: 7100,
      amountDue: 7100,
      vat: [{ rate: '21', base: 5868, vat: 1232 }],
    });
  });

  it('keeps what is still owed apart from the total', () => {
    const page = [
      'Invoice',
      'Invoice number IN 00000042',
      'Subtotal $0.05',
      'Total $0.05',
      'Amount due $0.00',
    ].join('\n');
    expect(guessPdfFields([page]).fields).toMatchObject({ totalGross: 5, amountDue: 0 });
  });

  it('ignores foreign-currency equivalents and reads whole-euro dash notation', () => {
    const dual = guessPdfFields([
      [
        'Invoice',
        'Invoice Number: #1000042EU',
        'Date: 05 May, 2026',
        'Total excl. Tax €100,00 (425.00 zł)',
        'VAT (21.0%) €21,00 (89.25 zł)',
        'Total €121,00 (514.25 zł)',
      ].join('\n'),
    ]);
    expect(dual.fields).toMatchObject({
      currency: 'EUR',
      totalNet: 10000,
      totalVat: 2100,
      totalGross: 12100,
      vat: [{ rate: '21', base: 10000, vat: 2100 }],
    });

    const dash = guessPdfFields([
      ['Factuur', 'Subtotaal € 1.000,00', '21% BTW € 210,00', 'Totaal € 1.210,-'].join('\n'),
    ]);
    expect(dash.fields).toMatchObject({ totalNet: 100000, totalVat: 21000, totalGross: 121000 });
  });

  it('reads tabular VAT summaries, paid-to-zero totals, and Dutch excl./incl. eindtotaal', () => {
    const paid = guessPdfFields([
      [
        'Factuur',
        'Subtotaal btw Totaal',
        'Verzenddatum: 01-08-2026 € 100,00 € 21,00 € 121,00',
        'Totaal te betalen € 0,00',
      ].join('\n'),
    ]);
    expect(paid.fields).toMatchObject({
      totalNet: 10000,
      totalVat: 2100,
      totalGross: 12100,
      amountDue: 0,
      vat: [{ rate: '21', base: 10000, vat: 2100 }],
    });

    const eind = guessPdfFields([
      [
        'Factuur',
        'Subtotaal: € 121,00',
        'Eindtotaal (excl. BTW): € 100,00',
        'nl-hoog (21%): € 21,00',
        'Eindtotaal (incl. BTW): € 121,00',
      ].join('\n'),
    ]);
    expect(eind.fields).toMatchObject({ totalNet: 10000, totalVat: 2100, totalGross: 12100 });

    const notary = guessPdfFields([
      [
        'DECLARATIE',
        'Omzetbelasting (21%) over € 1.000,00 € 210,00',
        'Onbelaste verschotten:',
        'Griffierechten € 50,00',
        'Totaal door u te voldoen € 1.260,00',
      ].join('\n'),
    ]);
    expect(notary.fields).toMatchObject({
      totalNet: 105000,
      totalVat: 21000,
      totalGross: 126000,
      vat: [
        { rate: '21', base: 100000, vat: 21000 },
        { rate: '0', base: 5000, vat: 0 },
      ],
    });
  });

  it('replaces a stale VAT base after settling totals and turns VAT-free negative invoices into credit notes', () => {
    const discount = guessPdfFields([
      [
        'Factuur',
        'Subtotaal (zonder korting) € 200,00',
        '- Korting € -100,00',
        'Subtotaal € 100,00',
        '+ BTW ( 21% ) € 21,00',
        'Totaal: € 121,00',
      ].join('\n'),
    ]);
    expect(discount.fields).toMatchObject({
      totalNet: 10000,
      totalVat: 2100,
      totalGross: 12100,
      vat: [{ rate: '21', base: 10000, vat: 2100 }],
    });

    const negativeCredit = guessPdfFields([
      ['Factuur 26000042', 'Datum 28/05/2026', 'Totaal inkoopprijs € -1.500,00'].join('\n'),
    ]);
    expect(negativeCredit.fields).toMatchObject({
      documentType: 'credit_note',
      totalGross: 150000,
      amountDue: 150000,
    });

    const negativeBalanced = guessPdfFields([
      ['Maandfactuur', 'Subtotaal € -100,00', 'btw 21% over € -100,00 € -21,00', 'Totaal € -121,00'].join(
        '\n',
      ),
    ]);
    expect(negativeBalanced.fields).toMatchObject({
      documentType: 'credit_note',
      totalNet: 10000,
      totalVat: 2100,
      totalGross: 12100,
    });
  });
});

describe('what kind of document it is', () => {
  it('reads an invoice whose small print mentions credit notes as an invoice', () => {
    const page = [
      'Factuur',
      'Factuurnummer: 20260000005',
      'Totaal (incl. BTW) EUR 6,05',
      'Eventuele openstaande creditfacturen worden verrekend met het te incasseren bedrag. In het geval van',
      'creditnota’s wordt het bedrag eerst verrekend met openstaande facturen voordat een uitbetaling plaatsvindt.',
    ].join('\n');
    expect(guessPdfFields([page]).fields.documentType).toBe('invoice');
  });

  it('reads a receipt that thanks for the purchase', () => {
    const page = [
      'Thanks for your purchase!',
      'Account billed voorbeeld (billing@example.com)',
      'Total $0.41 USD*',
      'Voorbeeld Code, Inc. https://example.com/contact',
    ].join('\n');
    expect(guessPdfFields([page]).fields).toMatchObject({ documentType: 'receipt', totalGross: 41 });
  });

  it('reads an invoice that writes the word inside another', () => {
    for (const title of [
      'Je verzamelfactuur',
      'MAANDFACTUUR',
      'Kopie factuurDatum 01-06-2026',
      'Factuurnummer: 0042',
    ])
      expect(guessPdfFields([[title, 'Totaal € 12,10'].join('\n')]).fields.documentType).toBe('invoice');
    for (const title of ['Proformafactuur', 'Offerte'])
      expect(guessPdfFields([[title, 'Totaal € 12,10'].join('\n')]).fields.documentType).toBe('unknown');
  });

  it('reads an invoice’s annex as no invoice of its own', () => {
    const page = [
      'Factuurbijlage OP1000001',
      'Datum Omschrijving Aant. Prijs/stuk BTW',
      'Totaalbedrag: 307,09 EUR',
    ];
    expect(guessPdfFields([page.join('\n')]).fields.documentType).toBe('unknown');
  });
});

describe('invoice numbers and dates written another way', () => {
  it('reads “Factuur-nr.” with the date beside it, and a notary’s “Declaratienummer”', () => {
    const shop = guessPdfFields([
      'FACTUUR\nFactuur-nr. 458000042 / 17.06.2026\nOrder-nr. 258000042 / 16.06.2026',
    ]);
    expect(shop.fields).toMatchObject({ invoiceNumber: '458000042', issueDate: '2026-06-17' });
    const due = guessPdfFields(['Factuur\nFactuurnummer: 2026042 Vervaldatum: 01-02-2026']);
    expect(due.fields).toMatchObject({ invoiceNumber: '2026042', issueDate: null, dueDate: '2026-02-01' });
    const notary = guessPdfFields(['DECLARATIE\nDatum : 17 maart 2026\nDeclaratienummer : 20260042']);
    expect(notary.fields).toMatchObject({ invoiceNumber: '20260042', issueDate: '2026-03-17' });
  });

  it('ends the name to pay to before a separator', () => {
    const page = 'Factuur\nKvK 00099995 • IBAN NL91ABNA0417164300 t.n.v. Voorbeeld • BIC ABNANL2A';
    expect(guessPdfFields([page]).fields.supplier.name).toBe('Voorbeeld');
  });

  it('reads creditfactuurnummer, invoice ID, hash labels, wrapped labels and split headings', () => {
    expect(
      guessPdfFields(['CREDITFACTUUR\nCreditfactuurnummer 220000042\nFactuurdatum 15 januari 2026']).fields
        .invoiceNumber,
    ).toBe('220000042');
    expect(
      guessPdfFields(['Invoice\nInvoice ID: in_000000000000Example01\nJuly 7, 2026']).fields,
    ).toMatchObject({
      invoiceNumber: 'in_000000000000Example01',
      issueDate: '2026-07-07',
    });
    expect(guessPdfFields(['FACTUUR #I26.000000042\nDatum: 2 mrt 2026']).fields.invoiceNumber).toBe(
      'I26.000000042',
    );
    expect(guessPdfFields(['Factuur\nFactuurnumm\ner:\n20260000042']).fields.invoiceNumber).toBe(
      '20260000042',
    );
    expect(guessPdfFields(['Invoice\nNumber 280042']).fields.invoiceNumber).toBe('280042');
    expect(guessPdfFields(['Factuur 2026-000042\nFactuurdatum: 15-07-2026']).fields.invoiceNumber).toBe(
      '2026-000042',
    );
    // Prose mentioning another invoice is never read as this document's number.
    expect(guessPdfFields(['Overzicht\nVerrekend op factuur 20260042']).fields.invoiceNumber).toBeNull();
  });

  it('aligns invoice numbers with their column in a multi-column header row', () => {
    expect(
      guessPdfFields(['Factuur\nKlantnummer Factuurnummer Factuurdatum\n810001 1400042 26-08-2026']).fields,
    ).toMatchObject({ invoiceNumber: '1400042', issueDate: '2026-08-26' });
    expect(guessPdfFields(['Factuur\nDatum: Factuurnummer:\n07-09-2026 1500042']).fields).toMatchObject({
      invoiceNumber: '1500042',
      issueDate: '2026-09-07',
    });
    expect(
      guessPdfFields(['Factuur\nfactuur datum klant order\n5400042 21-08-26 2500001 6000001']).fields
        .invoiceNumber,
    ).toBe('5400042');
    expect(
      guessPdfFields([
        'Factuur\nFactuur / Datum Pakbon / Datum\n5030000042 / 11.02.2026 140000001 / 11.02.2026',
      ]).fields.invoiceNumber,
    ).toBe('5030000042');
  });

  it('reads issued-at dates, date-due labels and billing currency ahead of footnotes', () => {
    const issued = guessPdfFields([
      'Issued at: 2026-07-07 20:05:03\nInvoice #2026/07/000042\nTotaal: 100.00 EUR',
    ]);
    expect(issued.fields).toMatchObject({ issueDate: '2026-07-07', currency: 'EUR' });

    const usdWithEuroNote = guessPdfFields([
      [
        'Invoice',
        'Invoice number ABCD1234 0001',
        'Date of issue May 12, 2026',
        'Date due May 12, 2026',
        'Subtotal $20.00',
        'VAT 21% $4.20',
        '€3.50',
        'Total $24.20',
        'Amount due $24.20 USD',
      ].join('\n'),
    ]);
    expect(usdWithEuroNote.fields).toMatchObject({
      invoiceNumber: 'ABCD1234 0001',
      issueDate: '2026-05-12',
      dueDate: '2026-05-12',
      currency: 'USD',
    });

    expect(guessPdfFields(['Factuur\nTotaal factuurbedrag 371,58EUR']).fields.currency).toBe('EUR');
    expect(guessPdfFields(['Factuur\n0.00 0.0 Euro 100.00']).fields.currency).toBe('EUR');
  });
});

describe('invoice numbers in two parts', () => {
  it('keeps both parts, whatever space is drawn between them', () => {
    for (const page of ['Invoice number 9ABC0000 00000042', 'Invoice number 9ABC0000\u000000000042'])
      expect(guessPdfFields([`Invoice\n${page}\nDate of issue November 25, 2026`]).fields.invoiceNumber).toBe(
        '9ABC0000 00000042',
      );
    expect(guessPdfFields(['Invoice\nInvoice number IN 00000042']).fields.invoiceNumber).toBe('IN 00000042');
    expect(guessPdfFields(['Invoice\nInvoice number ABCD1234 0017']).fields.invoiceNumber).toBe(
      'ABCD1234 0017',
    );
    expect(guessPdfFields(['Invoice\nInvoice number ABCDEFGH 0001']).fields.invoiceNumber).toBe(
      'ABCDEFGH 0001',
    );
  });

  it('never joins a date to the number', () => {
    expect(guessPdfFields(['Factuur\nFactuur: F0000.2611.0008 14-11-2026']).fields.invoiceNumber).toBe(
      'F0000.2611.0008',
    );
  });
});

describe('the owner’s own businesses on an invoice', () => {
  it('finds the owner’s business beside the invoice’s labels, and the supplier from its footer', () => {
    const rows = [
      'FACTUUR',
      'Voorbeeld Holding BV Factuurnummer: OP1000001',
      'J. Jansen Factuurdatum: 2026-11-30',
      'Voorbeeldlaan 10 Building',
      'Debiteurnummer: VB000001NL',
      '1011AAAmsterdam',
      'BTW-nummer: NL000099998B57',
      'Totaalbedrag 307,09EUR',
      '21% VAT on 307.09 64,49EUR',
      'Totaal factuurbedrag 371,58EUR',
      'Acmeprovider',
      'KvK',
      'Voorbeeld business centre Voorbeeldplein 2 www.example.com',
      'Rotterdam: 00099995',
      '3000 AA Rotterdam billing@example.com',
      'BTW-nummer: NL000099995B12',
    ].join('\n');
    const guess = guessPdfFields([rows], [rows], KNOWN);
    expect(guess.fields.buyer).toMatchObject({ name: 'Voorbeeld Holding BV', vatId: 'NL000099998B57' });
    expect(guess.fields.supplier.vatId).toBe('NL000099995B12');
    expect(guess.fields).toMatchObject({ invoiceNumber: 'OP1000001', totalGross: 37158, totalVat: 6449 });
  });

  it('reads two columns run together: the owner’s name and address, the supplier’s name and numbers', () => {
    const page = [
      'Factuur',
      'Subtotaal € 27,50',
      '+ BTW ( 21% ) € 5,78',
      'Totaal: € 33,28',
      'KvK 00099995 BTW NL000099995B12 support@example.com 1/1',
      'Voorbeeld Werkplaats BV',
      'J. Jansen',
      'Voorbeeldlaan 12',
      '1011 AA Amsterdam',
      'NL000099997B68',
      'Acme Hosting BV',
      'Hostingweg 47',
      '2300 AA Leiden',
      'Factuurdatum: 14-11-2026',
      'Factuur: F0000.2611.0008.1445',
    ].join('\n');
    const rows = [
      'Voorbeeld Werkplaats BV Acme Hosting BV',
      'J. Jansen Hostingweg 47',
      'Voorbeeldlaan 12 2300 AA Leiden',
      '1011 AA Amsterdam',
      'NL000099997B68 Factuurdatum: 14-11-2026',
      'Factuur: F0000.2611.0008.1445',
      'Subtotaal € 27,50',
      '+ BTW ( 21% ) € 5,78',
      'Totaal: € 33,28',
      'KvK 00099995 BTW NL000099995B12 support@example.com 1/1',
    ].join('\n');
    const guess = guessPdfFields([page], [rows], KNOWN);
    expect(guess.fields.buyer).toMatchObject({
      name: 'Voorbeeld Werkplaats BV',
      vatId: 'NL000099997B68',
      address: { street: 'Voorbeeldlaan 12', postcode: '1011 AA', city: 'Amsterdam' },
    });
    expect(guess.fields.supplier).toMatchObject({
      name: 'Acme Hosting BV',
      vatId: 'NL000099995B12',
      registrationId: '00099995',
    });
    expect(guess.fields.invoiceNumber).toBe('F0000.2611.0008.1445');
  });

  it('reads “Company name” and “VAT/GST Number” as the owner’s, beside the supplier’s column', () => {
    const rows = [
      'Invoice',
      'Invoice number IN 00000042',
      'VAT/GST Number NL000099997B68',
      'Company name Voorbeeld Werkplaats BV',
      'Cloudvoorbeeld, Inc. @cloudvoorbeeld Bill to',
      'J. Jansen',
      '101 Example Street',
      'San Francisco, California 94107 Voorbeeldlaan 12',
      'United States 1011 AA Amsterdam',
      'billing@example.com Netherlands',
      'Subtotal $0.05',
      'Total $0.05',
    ].join('\n');
    const guess = guessPdfFields([rows], [rows], KNOWN);
    expect(guess.fields.buyer).toMatchObject({ name: 'Voorbeeld Werkplaats BV', vatId: 'NL000099997B68' });
    expect(guess.fields.supplier.name).toBe('Cloudvoorbeeld, Inc.');
  });

  it('never takes a line that runs into the owner’s name for the supplier’s', () => {
    const rows = [
      'Invoice',
      'Invoice number 9ABC0000 00000042',
      'Example Services Ireland, Limited Bill to',
      '6th Floor, Example House Voorbeeld Holding BV',
      'Example Street Voorbeeldlaan 10',
      'Dublin 4 1011AA Amsterdam',
      'Ireland billing@example.com',
      'support@example.com NL VAT NL000099998B57',
      'IE VAT IE0000000WA',
      'Total €180.00',
    ].join('\n');
    const guess = guessPdfFields([rows], [rows], KNOWN);
    expect(guess.fields.buyer.vatId).toBe('NL000099998B57');
    expect(guess.fields.supplier).toMatchObject({
      name: 'Example Services Ireland, Limited',
      vatId: 'IE0000000WA',
    });
  });

  it('takes the address under the owner’s name, not a label printed between its lines', () => {
    const page = [
      'Factuur',
      'Factuurnummer: VF45-000000042',
      'Btw-nummer NL000099995B12',
      'Uw btw-nummer NL000099998B57',
      'Voorbeeld Holding B.V.',
      'Voorbeeldlaan 10',
      '1011 AA Amsterdam',
      'Acme Accountancy',
      'B.V.',
      'Acme Accountancy B.V., gevestigd te Amsterdam, KvK 00099995.',
    ].join('\n');
    const rows = [
      'Acme Accountancy',
      'B.V.',
      'Voorbeeld Holding B.V.',
      'E-mail finance@example.com',
      'Voorbeeldlaan 10',
      'Btw-nummer NL000099995B12',
      '1011 AA Amsterdam',
      'Uw btw-nummer NL000099998B57',
      'Factuurnummer: VF45-000000042',
      'Acme Accountancy B.V., gevestigd te Amsterdam, KvK 00099995.',
    ].join('\n');
    const guess = guessPdfFields([page], [rows], KNOWN);
    expect(guess.fields.buyer).toMatchObject({
      name: 'Voorbeeld Holding B.V.',
      vatId: 'NL000099998B57',
      address: { street: 'Voorbeeldlaan 10', postcode: '1011 AA', city: 'Amsterdam' },
    });
    expect(guess.fields.supplier).toMatchObject({ name: 'Acme Accountancy B.V.', vatId: 'NL000099995B12' });
  });

  it('gives a Dutch VAT number written without “NL” to the supplier', () => {
    const page = [
      'Voorbeeld Holding B.V. LET OP: NIEUW BANKREKENINGNUMMER',
      'T.a.v. J. Jansen',
      'Voorbeeldlaan 10',
      '1011 AA Amsterdam',
      'Factuurnummer Debiteurennummer',
      '953626 806713',
      'Totaalbedrag exclusief BTW € 204,22',
      '21 % BTW (2) € 42,89',
      'Totaalbedrag inclusief BTW € 247,11',
      'Postbus 1, 1000 AA Amsterdam info@example.com KvK : 00099995',
      'www.example.com BTW nr. : 000099995B12',
    ].join('\n');
    const guess = guessPdfFields([page], [], KNOWN);
    expect(guess.fields.supplier).toMatchObject({ vatId: 'NL000099995B12', registrationId: '00099995' });
    expect(guess.fields.buyer.name).toBe('Voorbeeld Holding B.V.');
    expect(guess.fields).toMatchObject({ totalNet: 20422, totalVat: 4289, totalGross: 24711 });
  });

  it('names the owner’s business when its VAT id is the buyer’s, with no other party named', () => {
    const page = [
      'FACTUUR',
      'Voorbeeld Holding B.V.',
      'Voorbeeldlaan 10',
      '1011 AA Amsterdam',
      'BTW nummer klant: NL000099998B57',
      'Factuurnummer: 26000042',
      'Totaal te betalen € 301,28',
    ].join('\n');
    expect(guessPdfFields([page], [], KNOWN).fields.buyer).toMatchObject({
      name: 'Voorbeeld Holding B.V.',
      vatId: 'NL000099998B57',
      address: { street: 'Voorbeeldlaan 10', postcode: '1011 AA', city: 'Amsterdam' },
    });
  });

  it('names the owner’s business right under the supplier’s KvK number, written “12/H”', () => {
    const page = [
      'Acme Identiteit B.V.',
      'Voorbeeldkade 50',
      '2595 AR Den Haag',
      'debiteuren@example.com',
      'KVK: 00099995',
      'Voorbeeld Holding B.V.',
      'Financiële administratie',
      'Voorbeeldlaan 10/H',
      '1011 AA Amsterdam',
      'Factuur 2026-000042',
      'Subtotaal € 69,95',
      '21% BTW € 14,69',
    ].join('\n');
    const guess = guessPdfFields([page], [], KNOWN);
    expect(guess.fields.buyer).toMatchObject({
      name: 'Voorbeeld Holding B.V.',
      address: { street: 'Voorbeeldlaan 10/H', postcode: '1011 AA' },
    });
    expect(guess.fields.supplier).toMatchObject({ name: 'Acme Identiteit B.V.', registrationId: '00099995' });
  });

  it('names the owner’s business after an address label, with nobody else named', () => {
    const page = [
      'FACTUUR',
      'ADRES Voorbeeld Holding BV',
      't.a.v. Dhr. J. Jansen',
      'Thuisweg 7',
      '1000 AA AMSTERDAM',
      'AFLEVERADRES Voorbeeld Holding BV',
      'excl. BTW BTW 21% totaal',
      '€ 263,64 € 55,36 € 319,00',
    ].join('\n');
    expect(guessPdfFields([page], [], KNOWN).fields.buyer.name).toBe('Voorbeeld Holding BV');
  });

  it('leaves the owner’s own sale to a person alone: the owner is its supplier, the person its buyer', () => {
    const page = [
      'Voorbeeld Holding B.V.',
      'Voorbeeldlaan 10',
      '1011 AA Amsterdam',
      '',
      'Factuur aan:',
      'J. Jansen',
      'Klantstraat 3',
      '3000 AA Rotterdam',
      '',
      'Factuur',
      'Factuurnummer: 2026-0042',
      'Totaal te betalen € 121,00',
      'Betalen kan ook via Acme Betaal B.V.',
      '',
      'IBAN NL91 ABNA 0417 1643 00 · KvK 00099998',
      'Btw-nummer NL000099998B57',
    ].join('\n');
    const guess = guessPdfFields([page], [], KNOWN);
    expect(guess.fields.supplier.vatId).toBe('NL000099998B57');
    expect(guess.fields.buyer).toMatchObject({ name: 'J. Jansen', vatId: null });
  });

  it('reads one of the owner’s addresses under a person’s name as the buyer’s address', () => {
    const known = KNOWN.map((k, i) =>
      i === 0
        ? {
            ...k,
            addresses: [{ street: 'Thuisweg 7', postcode: '1000 AA', city: 'Amsterdam', country: 'NL' }],
          }
        : k,
    );
    const page = [
      'KvK: 00099995',
      'Btw: NL000099995B12',
      'Acme Energie B.V.',
      'Factuur',
      'J. JANSEN',
      'Thuisweg 7',
      '1000 AA Amsterdam',
      'NL',
      'Factuurnummer: 1700000042',
      'Totaal (incl. btw) EUR 34,47',
    ].join('\n');
    expect(guessPdfFields([page], [], known).fields.buyer.address).toEqual({
      street: 'Thuisweg 7',
      postcode: '1000 AA',
      city: 'Amsterdam',
      country: 'NL',
    });
    // An address that is none of the owner's stays unread, as before.
    expect(guessPdfFields([page], [], KNOWN).fields.buyer.address).toBeNull();
  });

  it('leaves the owner’s identifiers where they are on an invoice nobody else is named on', () => {
    const page = ['Factuur', 'Factuurnummer: 2026-0042', 'NL000099998B57', 'Totaal € 12,10'].join('\n');
    const guess = guessPdfFields([page], [], KNOWN);
    expect(guess.fields.buyer.vatId).toBeNull();
    expect(guess.fields.supplier.vatId).toBeNull();
  });
});

describe('whom the invoice is addressed to', () => {
  const supplierFooter = [
    'Voorbeeldweg 28',
    '7900 AA Ergens',
    'K.v.K. Meppel nr. 00099995',
    'BTW nr. NL000099995B12',
  ];

  it('reads “Aan u geleverd:” as a sentence, and the owner’s business without its legal form above an address', () => {
    const page = [
      'Verkoop - Verhuur - Onderhoud',
      'Voorbeeld Holding',
      'Thuisweg 12',
      '1000 AA AMSTERDAM',
      'Factuurnummer : 20220001 FACTUUR Factuurdatum : 25-5-2022',
      'Aan u geleverd:',
      '1,00 Aanhangwagen 100,00 100,00',
      ...supplierFooter,
    ].join('\n');
    const guess = guessPdfFields([page], [], KNOWN);
    expect(guess.fields.buyer).toMatchObject({
      name: 'Voorbeeld Holding',
      address: { street: 'Thuisweg 12', postcode: '1000 AA', city: 'AMSTERDAM' },
    });
    expect(guess.fields.supplier.vatId).toBe('NL000099995B12');
    // Without the owner's businesses nothing is read as the buyer's name, never the sentence.
    expect(guessPdfFields([page]).fields.buyer.name).toBeNull();
  });

  it('takes the invoice address’s block over a customer’s line, without its label', () => {
    const page = [
      'Ordernummer: 7400000001',
      'Klant: J. Jansen',
      'Eindgebruiker: Voorbeeld Holding BV',
      'Factuuradres:',
      'Voorbeeld Holding BV',
      'J. Jansen',
      'Voorbeeldlaan 12 H',
      '1000 AA, Amsterdam',
      'Leveringsadres:',
      'Thuisweg 7',
    ].join('\n');
    expect(guessPdfFields([page]).fields.buyer).toMatchObject({
      name: 'Voorbeeld Holding BV',
      address: { street: 'Voorbeeldlaan 12 H', postcode: '1000 AA' },
    });
    const labelled = [
      'Factuur',
      'Factuur aan:',
      'Bedrijfsnaam: Voorbeeld Holding B.V.',
      'Thuisweg 7',
      '1000 AA Amsterdam',
    ];
    expect(guessPdfFields([labelled.join('\n')]).fields.buyer.name).toBe('Voorbeeld Holding B.V.');
  });

  it('reads no label as a name: “Ship to:” beside “Bill to:”, “Customer Reference:”', () => {
    const page = [
      'Invoice Date: Oct 22, 2026',
      'Customer Reference: J. Jansen',
      'Bill to: Ship to:',
      'J. Jansen',
      'Thuisweg 7',
      'Amsterdam, 1000 AA',
      'Invoice: INV-0001',
    ].join('\n');
    expect(guessPdfFields([page]).fields.buyer.name).toBe('J. Jansen');
  });

  it('ends the owner’s city where the other column’s label starts', () => {
    const page = [
      'Factuur',
      'Voorbeeld Holding Factuurdatum: 16.04.2026',
      'Thuisweg 12 Factuurnummer: 20260000017',
      '1000 AA Amsterdam BTW nummer:',
      'Nederland Debiteurnummer: 400001',
      'Acme Supplies BV Rabobank NL30RABO0140087303',
      'Voorbeeldstraat 1 KVK 00099995',
      '1234 AB Utrecht BTW NL000099995B12',
      'Totaal (incl. BTW) EUR 6,05',
    ].join('\n');
    expect(guessPdfFields([page], [], KNOWN).fields.buyer.address).toEqual({
      street: 'Thuisweg 12',
      postcode: '1000 AA',
      city: 'Amsterdam',
      country: 'NL',
    });
  });
});

describe('an invoice under reverse charge', () => {
  const invoice = (supplier: string[], payTo: string) => [
    [
      ...supplier,
      'Factuur aan:',
      'Voorbeeld Holding B.V.',
      'Voorbeeldlaan 10',
      '1011 AA Amsterdam',
      'Factuurnummer: RC-1',
      'Factuurdatum: 01-12-2026',
    ].join('\n'),
    ['Subtotaal EUR 1.000,00', 'Btw 21% verlegd EUR 0,00', 'Totaal te betalen EUR 1.000,00', payTo].join(
      '\n',
    ),
  ];

  it('keeps “btw verlegd” from a Dutch supplier as domestic reverse charge', () => {
    const { fields, evidence } = guessPdfFields(
      invoice(
        ['Voorbeeld Bouw B.V.', 'Bouwweg 3'],
        'Gelieve te betalen op NL13 TEST 0123 4567 89 t.n.v. Voorbeeld Bouw B.V.',
      ),
    );
    expect(fields.vat).toEqual([
      expect.objectContaining({ vatCode: 'nl_reverse_charge', rate: '21', vat: 0 }),
    ]);
    expect(evidence['vat.0.vatCode']?.text).toContain('verlegd');
  });

  it('leaves the code to the owner for a foreign supplier, with the words as evidence', () => {
    const { fields, evidence } = guessPdfFields(
      invoice(
        ['Example Bau GmbH', 'BTW-nummer DE123456789'],
        'Zahlbar auf DE89 3704 0044 0532 0130 00 t.n.v. Example Bau GmbH',
      ),
    );
    expect(fields.vat.length).toBeGreaterThan(0);
    expect(fields.vat.every((g) => g.vatCode === 'review')).toBe(true);
    expect(evidence['vat.0.vatCode']?.text).toContain('verlegd');
  });

  it('leaves the code to the owner for a Dutch sale to a buyer abroad', () => {
    const { fields } = guessPdfFields([
      [
        'Voorbeeld Advies B.V.',
        'Btw-nummer NL000099998B57',
        'Factuur aan:',
        'Example Kunde GmbH',
        'USt-IdNr. DE123456789',
        'Factuurnummer: VK-7',
        'Factuurdatum: 01-12-2026',
      ].join('\n'),
      [
        'Subtotaal EUR 1.000,00',
        'BTW verlegd EUR 0,00',
        'Totaal te betalen EUR 1.000,00',
        'Gelieve te betalen op NL13 TEST 0123 4567 89 t.n.v. Voorbeeld Advies B.V.',
      ].join('\n'),
    ]);
    expect(fields.vat.some((g) => g.vatCode === 'nl_reverse_charge')).toBe(false);
    expect(fields.vat.every((g) => g.vatCode === 'review')).toBe(true);
  });

  it('reads “verlegd naar” as reverse charge only beside “btw”', () => {
    const { fields, evidence } = guessPdfFields(
      invoice(
        ['Voorbeeld Bouw B.V.', 'Bouwweg 3', 'Levering verlegd naar 5 december'],
        'Gelieve te betalen op NL13 TEST 0123 4567 89 t.n.v. Voorbeeld Bouw B.V.',
      ).map((page) => page.replace('Btw 21% verlegd EUR 0,00', 'Btw 0% EUR 0,00')),
    );
    expect(fields.vat.some((g) => g.vatCode === 'nl_reverse_charge' || g.vatCode === 'review')).toBe(false);
    expect(evidence['vat.0.vatCode']).toBeUndefined();
  });
});

describe('the supplier’s name, wherever its numbers stand', () => {
  it('takes the company name in the footer beside its numbers, whoever the invoice is for', () => {
    const page = [
      'Dhr. J. Jansen',
      'Dorpsstraat 1',
      '1011 AA Amsterdam',
      'Maandfactuur',
      'Factuurnummer: 2600000042',
      'Totaal inclusief btw € 12,10',
      'Btw (21%) € 2,10',
      'Voorbeeld Energie B.V. •Voorbeeldweg 13D 1234 AB Zwolle',
      'www.voorbeeld.nl •KVK 00099995 •BTW NL0000.99.995.B12',
    ].join('\n');
    const { fields, evidence } = guessPdfFields([page]);
    expect(fields.supplier.name).toBe('Voorbeeld Energie B.V.');
    expect(evidence['supplier.name']?.text).toContain('Voorbeeldweg');
    expect(fields.buyer.name).toBeNull();
  });

  it('takes a name without its legal form on a line of its own above its address and numbers', () => {
    const page = [
      'Voorbeeldparts.nl',
      'Voorbeeldweg 8B',
      '1234 AB Uden',
      'KvK 00099995',
      'BTW NL000099995B12',
      'FACTUUR',
      'J. Jansen',
      'Dorpsstraat 1',
      '1011 AA Amsterdam',
      'Factuur 12',
      'Totaal € 10,00',
    ].join('\n');
    expect(guessPdfFields([page]).fields.supplier.name).toBe('Voorbeeldparts.nl');
  });

  it('never takes the owner’s business, the buyer’s block or a name as near as another', () => {
    const own: KnownBusiness = {
      vatIds: ['NL000099998B57'],
      registrationIds: [],
      names: ['Voorbeeld Holding B.V.'],
    };
    const ours = guessPdfFields(
      ['Voorbeeld Holding B.V.\nBTW NL000099998B57\nFactuur 12\nTotaal € 10,00'],
      [],
      [own],
    );
    expect(ours.fields.supplier.name).toBeNull();
    const block = guessPdfFields(['Factuur aan:\nKlant B.V.\nBtw-nummer: NL000099995B12\nTotaal € 10,00']);
    expect(block.fields.supplier.name).toBeNull();
    const tie = guessPdfFields(['Acme B.V. Example B.V.\nBTW NL000099995B12\nFactuur 12\nTotaal € 10,00']);
    expect(tie.fields.supplier.name).toBeNull();
  });

  it('ignores bank names in bank details and factoring cession prose', () => {
    const page = [
      'Invoice 100001',
      'Total € 100.00',
      'Voorbeeld Hosting GmbH Industriestr. 10 Bank details:',
      'CEO: A. Example 90000 Exampletown | Germany Example Bank AG Town',
      'VAT Reg. No.: DE123456789 IBAN: DE89370400440532013000',
      'BIC: COBADEFFXXX',
    ].join('\n');
    expect(guessPdfFields([page]).fields.supplier.name).toBe('Voorbeeld Hosting GmbH');

    const cession = [
      'FACTUUR #I26.00001',
      'Voorbeeld VR B.V.',
      'BTW ID: NL000099995B12',
      'KVK nr: 00099995',
      'De vordering uit deze factuur is verpand aan Factoring Nederland',
      'B.V. te Utrecht.',
    ].join('\n');
    expect(guessPdfFields([cession]).fields.supplier.name).toBe('Voorbeeld VR B.V.');
  });

  it('corrects a stream-ordered buyer/supplier swap using visual rows', () => {
    const text = [
      'FACTUUR AAN',
      'VOORBEELD VR BV',
      'J. Jansen',
      'Thuisweg 7',
      '1000 AA Amsterdam',
      '',
      'BTW ID: NL000099995B12',
      'KVK nr: 00099995',
      'Totaal € 121,00',
    ].join('\n');
    const rows = [
      'VOORBEELD VR BV',
      'BTW ID: NL000099995B12 KVK nr: 00099995',
      'FACTUUR AAN VERZENDEN NAAR',
      'J. Jansen J. Jansen',
      'Thuisweg 7 Thuisweg 7',
      '1000 AA Amsterdam 1000 AA Amsterdam',
      'Totaal € 121,00',
    ].join('\n');
    const guess = guessPdfFields([text], [rows]);
    expect(guess.fields.buyer.name).toBe('J. Jansen');
    expect(guess.fields.supplier.name).toBe('VOORBEELD VR BV');
  });

  it('reads glued t.n.v., colon-less Seller/Afzender, Factuur namens, 4-line and single-line footers', () => {
    expect(
      guessPdfFields([
        'Factuur\nGelieve te voldoen op NL91ABNA0417164300t.n.v. Voorbeeld Service & Onderhoud\nTotaal € 121,00',
      ]).fields.supplier.name,
    ).toBe('Voorbeeld Service & Onderhoud');

    const afzender = guessPdfFields([
      'Factuur\nafzender Voorbeeld Bond\nBTW nr NL0000.99.995B12\nTotaal € 50,00',
    ]);
    expect(afzender.fields.supplier).toMatchObject({ name: 'Voorbeeld Bond', vatId: 'NL000099995B12' });

    const seller = guessPdfFields([
      'Buyer\nJ. Jansen\nSeller\nVoorbeeldshop.nl\nNL000099995B12\nTotaal 121.00 EUR',
    ]);
    expect(seller.fields.buyer.name).toBe('J. Jansen');
    expect(seller.fields.supplier).toMatchObject({ name: 'Voorbeeldshop.nl', vatId: 'NL000099995B12' });

    const namens = guessPdfFields(
      [
        'FACTUUR\nVereniging van Eigenaars Voorbeeldplein 12, gevestigd te Utrecht\nFactuur namens\nFactuurnummer:\n2026-005',
      ],
      [
        'FACTUUR\nFactuur namens\nVereniging van Eigenaars Voorbeeldplein 12, gevestigd te Utrecht\nFactuurnummer: 2026-005',
      ],
    );
    expect(namens.fields.supplier.name).toBe('Vereniging van Eigenaars Voorbeeldplein 12');

    const fourLine = guessPdfFields([
      [
        'Verbond Voorbeeld',
        'Voorbeeldstraat 4',
        'Utrecht',
        '1234 AB',
        'BTW NL000099995B12',
        'Totaal € 121,00',
      ].join('\n'),
    ]);
    expect(fourLine.fields.supplier.name).toBe('Verbond Voorbeeld');

    const dashFooter = guessPdfFields([
      [
        'Factuur',
        'Voorbeeld-it.nl - Voorbeeldweg 6 - 1234 AB Plaats - Internet: www.voorbeeld-it.nl',
        'KvK: 00099995 - BTW-nr.: NL000099995B12',
      ].join('\n'),
    ]);
    expect(dashFooter.fields.supplier.name).toBe('Voorbeeld-it.nl');

    const spaceFooter = guessPdfFields([
      [
        'Factuur',
        'Voorbeeld Online Nederland Voorbeeldstraat 10 1234 AB Plaats',
        'KvK Nummer: 00099995 BTW-Nr.: NL000099995B12',
      ].join('\n'),
    ]);
    expect(spaceFooter.fields.supplier.name).toBe('Voorbeeld Online Nederland');
  });

  it('reads a lone foreign company name, page-1 letterhead, and last-resort website domain in the registration block', () => {
    const foreign = guessPdfFields([
      [
        'Invoice',
        'Invoice number ABCD1234 0001',
        'Example Labs Inc.',
        '100 Main St',
        'Bill to',
        'J. Jansen',
        'Total $20.00',
      ].join('\n'),
    ]);
    expect(foreign.fields.supplier.name).toBe('Example Labs Inc.');

    const letterhead = guessPdfFields([
      [
        'J. Jansen',
        'Thuisweg 7',
        '1000 AA, Amsterdam',
        'Voorbeeldshop',
        'Marktweg 20',
        '2000 BB, Utrecht',
        'E-mail: info@voorbeeldshop.nl',
        'Factuurnummer: 1000042',
        'Totaal € 121,00',
        'KVK 00099995 | BTW NL000099995B12',
      ].join('\n'),
    ]);
    expect(letterhead.fields.supplier.name).toBe('Voorbeeldshop');

    const imageLogo = guessPdfFields([
      [
        'Factuur',
        'Factuurnummer: 100042',
        'Totaal € 121,00',
        'info@voorbeeld-afval.nl',
        'www.voorbeeld-afval.nl',
        'KvK : 00099995',
        'BTW nr. : 000099995B12',
      ].join('\n'),
    ]);
    expect(imageLogo.fields.supplier.name).toBe('voorbeeld-afval.nl');
  });
});
