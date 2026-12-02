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

  it('leaves identifiers whose owner the text doesn’t name unassigned', () => {
    expect(guess.fields.supplier.vatId).toBeNull();
    expect(guess.fields.supplier.registrationId).toBeNull();
    expect(guess.unassigned).toEqual([
      { kind: 'registrationId', value: '00099995', page: 1 },
      { kind: 'vatId', value: 'NL000099995B12', page: 1 },
    ]);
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
