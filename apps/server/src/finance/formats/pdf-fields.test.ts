import { describe, expect, it } from 'vitest';
import { guessPdfFields } from './pdf-fields';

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

  it('leaves VAT ids unassigned while the buyer’s isn’t read', () => {
    const lone = guessPdfFields([
      'Acme Supplies B.V.\nBtw-nummer: NL000099995B12\nFactuur 12\nTotaal € 10,00',
    ]);
    expect(lone.fields.supplier).toMatchObject({ name: null, vatId: null });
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

  it('doesn’t read the end of a date as a whole amount', () => {
    const guess = guessPdfFields(['Invoice INV-10\nTotal due JPY 2,000 by 2027-01-31']);
    expect(guess.fields.totalGross).toBe(2000);
  });
});

describe('what the guess leaves alone', () => {
  it('doesn’t read a date or part of a longer number as money', () => {
    const guess = guessPdfFields(['Factuur 2026.0012\nTotaal € 50,00 voldaan op 12.05.2026']);
    expect(guess.fields.totalGross).toBe(5000);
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
