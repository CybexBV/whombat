import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseUbl, UblError, ublDay, vatCodeFor } from './ubl';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url));

const minimal = (body: string, root = 'Invoice') =>
  `<${root} xmlns="urn:oasis:names:specification:ubl:schema:xsd:${root}-2"
     xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2"
     xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">${body}</${root}>`;

describe('a UBL invoice', () => {
  const doc = parseUbl(fixture('ubl-invoice.xml'));

  it('reads its number, dates, currency and totals in cents', () => {
    expect(doc.fields).toMatchObject({
      documentType: 'invoice',
      invoiceNumber: 'INV-2026-0042',
      issueDate: '2026-12-01',
      dueDate: '2026-12-31',
      currency: 'EUR',
      totalNet: 120000,
      totalVat: 22800,
      totalGross: 142800,
      amountDue: 142800,
      paymentReference: '2026-0042',
      creditedInvoiceNumber: null,
    });
    expect(doc.customizationId).toContain('nlcius');
    expect(doc.linesCut).toBe(false);
  });

  it('reads both parties, with the legal name before the trade name', () => {
    expect(doc.fields.supplier).toEqual({
      name: 'Acme Supplies B.V.',
      vatId: 'NL000099995B12',
      registrationId: '00099995',
      address: { street: 'Voorbeeldstraat 1', postcode: '1234 AB', city: 'Utrecht', country: 'NL' },
      iban: 'NL91ABNA0417164300',
      email: 'invoices@example.com',
    });
    expect(doc.fields.buyer).toMatchObject({
      name: 'Voorbeeld Holding B.V.',
      vatId: 'NL000099998B57',
      registrationId: '00099998',
      iban: null,
    });
  });

  it('reads VAT per rate with its Dutch code, and the lines', () => {
    expect(doc.fields.vat).toEqual([
      { vatCode: 'nl_high', rate: '21', base: 100000, vat: 21000 },
      { vatCode: 'nl_low', rate: '9', base: 20000, vat: 1800 },
    ]);
    expect(doc.fields.lines).toEqual([
      { description: 'Office chair', quantity: '4', net: 100000, rate: '21' },
      { description: 'Coffee beans, 1 kg', quantity: '10', net: 20000, rate: '9' },
    ]);
  });

  it('says where each value came from', () => {
    expect(doc.evidence.totalGross).toMatchObject({
      source: 'ubl',
      path: expect.stringContaining('LegalMonetaryTotal/cbc:TaxInclusiveAmount'),
      text: '1428.00',
    });
    expect(doc.evidence['vat.1.base']?.path).toContain('cac:TaxSubtotal[2]');
    expect(doc.evidence['buyer.vatId']?.text).toBe('NL000099998B57');
  });
});

describe('a UBL credit note', () => {
  it('is a credit note with positive amounts and the invoice it credits', () => {
    const doc = parseUbl(fixture('ubl-credit-note.xml'));
    expect(doc.fields).toMatchObject({
      documentType: 'credit_note',
      invoiceNumber: 'CN2026/0007',
      creditedInvoiceNumber: 'INV-2026-0042',
      totalNet: 25000,
      totalVat: 5250,
      totalGross: 30250,
      vat: [{ vatCode: 'nl_high', rate: '21', base: 25000, vat: 5250 }],
      lines: [{ description: 'Office chair, returned', quantity: '1', net: 25000, rate: '21' }],
    });
    // No KVK scheme anywhere: no registration number is made up.
    expect(doc.fields.supplier.registrationId).toBeNull();
  });

  it('counts an invoice with type code 381 as a credit note too', () => {
    const doc = parseUbl(minimal('<cbc:ID>X-1</cbc:ID><cbc:InvoiceTypeCode>381</cbc:InvoiceTypeCode>'));
    expect(doc.fields.documentType).toBe('credit_note');
  });

  it('keeps a credit note’s amounts positive when an invoice with type code 381 writes them with a minus', () => {
    const minus = fixture('ubl-invoice.xml')
      .toString('utf8')
      .replace(
        '<cbc:InvoiceTypeCode>380</cbc:InvoiceTypeCode>',
        '<cbc:InvoiceTypeCode>381</cbc:InvoiceTypeCode>',
      )
      .replace(/(Amount currencyID="EUR">)(\d)/g, '$1-$2');
    const plain = parseUbl(fixture('ubl-invoice.xml')).fields;
    const doc = parseUbl(minus).fields;
    expect(doc.documentType).toBe('credit_note');
    expect(doc).toMatchObject({
      totalNet: plain.totalNet,
      totalVat: plain.totalVat,
      totalGross: plain.totalGross,
      amountDue: plain.amountDue,
      vat: plain.vat,
      lines: plain.lines,
    });
    expect(plain.totalGross).toBeGreaterThan(0);
  });
});

describe('a UBL invoice with its PDF inside', () => {
  const doc = parseUbl(fixture('ubl-embedded-pdf.xml'));

  it('hands over the PDF as a file of its own', () => {
    expect(doc.attachments).toHaveLength(1);
    const [pdf] = doc.attachments;
    expect(pdf).toMatchObject({
      name: 'RE-2026-118.pdf',
      mediaType: 'application/pdf',
      reference: 'RE-2026-118',
    });
    expect(
      Buffer.from(pdf?.bytes ?? [])
        .subarray(0, 5)
        .toString('latin1'),
    ).toBe('%PDF-');
    expect(doc.attachmentsCut).toBe(false);
  });

  it('reads reverse charge from an EU supplier as EU services', () => {
    expect(doc.fields.vat).toEqual([{ vatCode: 'eu_services', rate: '0', base: 50000, vat: 0 }]);
    expect(doc.fields.supplier).toMatchObject({
      vatId: 'DE123456789',
      iban: 'DE89370400440532013000',
      registrationId: null,
      address: { country: 'DE', postcode: '10115', city: 'Berlin' },
    });
    expect(doc.fields.dueDate).toBe('2026-12-28');
  });

  it('leaves out files over the size limit and says so', () => {
    const cut = parseUbl(fixture('ubl-embedded-pdf.xml'), { maxAttachmentBytes: 100 });
    expect(cut.attachments).toEqual([]);
    expect(cut.attachmentsCut).toBe(true);
  });

  it('keeps only the file name an attachment gives, never its folders', () => {
    const doc = parseUbl(
      minimal(`<cbc:ID>X-2</cbc:ID>
        <cac:AdditionalDocumentReference><cbc:ID>a</cbc:ID><cac:Attachment>
          <cbc:EmbeddedDocumentBinaryObject mimeCode="application/pdf" filename="../../etc/passwd">JVBERi0=</cbc:EmbeddedDocumentBinaryObject>
        </cac:Attachment></cac:AdditionalDocumentReference>
        <cac:AdditionalDocumentReference><cbc:ID>b</cbc:ID><cac:Attachment>
          <cbc:EmbeddedDocumentBinaryObject mimeCode="image/png" filename="..">iVBORw==</cbc:EmbeddedDocumentBinaryObject>
        </cac:Attachment></cac:AdditionalDocumentReference>
        <cac:AdditionalDocumentReference><cbc:ID>c</cbc:ID><cac:Attachment>
          <cbc:EmbeddedDocumentBinaryObject mimeCode="application/pdf">not base64!</cbc:EmbeddedDocumentBinaryObject>
        </cac:Attachment></cac:AdditionalDocumentReference>`),
    );
    expect(doc.attachments.map((a) => a.name)).toEqual(['passwd', 'attachment-2.png']);
  });
});

describe('what isn’t a UBL invoice', () => {
  it('is refused with a code', () => {
    const code = (input: string) => {
      try {
        parseUbl(input);
      } catch (error) {
        return error instanceof UblError ? error.code : 'other';
      }
      return null;
    };
    expect(code('<Order><ID>1</ID></Order>')).toBe('not_ubl');
    expect(code('<!DOCTYPE Invoice><Invoice/>')).toBe('doctype');
    expect(code('<Invoice><ID>1</Invoice>')).toBe('malformed');
  });

  it('leaves out amounts and dates it can’t read instead of guessing', () => {
    const doc = parseUbl(
      minimal(`<cbc:ID>X-3</cbc:ID><cbc:IssueDate>2026-02-30</cbc:IssueDate>
        <cac:LegalMonetaryTotal><cbc:PayableAmount currencyID="EUR">1.234,56</cbc:PayableAmount>
        <cbc:TaxExclusiveAmount currencyID="EUR">10.005</cbc:TaxExclusiveAmount></cac:LegalMonetaryTotal>`),
    );
    expect(doc.fields).toMatchObject({ issueDate: null, amountDue: null, currency: 'EUR', totalNet: null });
  });

  it('reads a date whole: one with anything after it but a time or a zone isn’t one', () => {
    const dates = (issue: string, due: string) =>
      parseUbl(
        minimal(
          `<cbc:ID>X-5</cbc:ID><cbc:IssueDate>${issue}</cbc:IssueDate><cbc:DueDate>${due}</cbc:DueDate>`,
        ),
      );
    const junk = dates('2027-01-05GARBAGE', '2027-02-04 extra');
    expect(junk.fields).toMatchObject({ issueDate: null, dueDate: null });
    expect(junk.evidence.issueDate).toBeUndefined();
    for (const bad of ['2027-01-05+14:59', '2027-01-05T25:00:00', '2027-1-5', ' '])
      expect(ublDay(bad), bad).toBeNull();
    // A date with its zone, or a date-time on that day, is the day it says.
    expect(dates('2027-01-05+01:00', '2027-02-04T23:30:00Z').fields).toMatchObject({
      issueDate: '2027-01-05',
      dueDate: '2027-02-04',
    });
  });
});

describe('a UBL invoice’s money in its own currency', () => {
  const totals = (currency: string, unit: string, extra = '') =>
    minimal(`<cbc:ID>X-4</cbc:ID><cbc:DocumentCurrencyCode>${currency}</cbc:DocumentCurrencyCode>${extra}
      <cac:LegalMonetaryTotal><cbc:TaxExclusiveAmount currencyID="${unit}">100.00</cbc:TaxExclusiveAmount>
      <cbc:PayableAmount currencyID="${currency}">121.00</cbc:PayableAmount></cac:LegalMonetaryTotal>`);

  it('reads none of its amounts when one says another currency', () => {
    const doc = parseUbl(totals('EUR', 'USD'));
    expect(doc.fields).toMatchObject({
      currency: 'EUR',
      totalNet: null,
      amountDue: null,
      vat: [],
      lines: [],
    });
    expect(Object.keys(doc.evidence).filter((k) => k.startsWith('total') || k === 'amountDue')).toEqual([]);
    expect(parseUbl(totals('EUR', 'EUR')).fields).toMatchObject({ totalNet: 10000, amountDue: 12100 });
  });

  it('reads no amount in a currency whose decimals it doesn’t know, and each to the currency’s own', () => {
    expect(parseUbl(totals('XTS', 'XTS')).fields).toMatchObject({
      currency: 'XTS',
      totalNet: null,
      amountDue: null,
    });
    // Yen have no decimals: 100.00 is ¥100.
    expect(parseUbl(totals('JPY', 'JPY')).fields).toMatchObject({ totalNet: 100, amountDue: 121 });
  });

  it('takes the VAT from the tax total in its own currency only', () => {
    const tax = (unit: string, amount: string) =>
      `<cac:TaxTotal><cbc:TaxAmount currencyID="${unit}">${amount}</cbc:TaxAmount>
        <cac:TaxSubtotal><cbc:TaxableAmount currencyID="${unit}">100.00</cbc:TaxableAmount>
        <cbc:TaxAmount currencyID="${unit}">${amount}</cbc:TaxAmount>
        <cac:TaxCategory><cbc:ID>S</cbc:ID><cbc:Percent>21</cbc:Percent></cac:TaxCategory></cac:TaxSubtotal></cac:TaxTotal>`;
    // An invoice in dollars that gives its VAT in euros only: no VAT read, rather than euros taken for dollars.
    const euros = parseUbl(totals('USD', 'USD', tax('EUR', '19.00'))).fields;
    expect(euros).toMatchObject({ totalVat: null, vat: [], totalNet: 10000 });
    const both = parseUbl(totals('USD', 'USD', `${tax('EUR', '19.00')}${tax('USD', '21.00')}`)).fields;
    expect(both).toMatchObject({ totalVat: 2100, vat: [{ base: 10000, vat: 2100 }] });
  });
});

describe('whose VAT a UBL invoice charges', () => {
  const invoice = (vatId: string) =>
    parseUbl(
      minimal(`<cbc:ID>X-4</cbc:ID><cbc:IssueDate>2027-01-12</cbc:IssueDate>
        <cbc:DocumentCurrencyCode>EUR</cbc:DocumentCurrencyCode>
        <cac:AccountingSupplierParty><cac:Party>
          <cac:PostalAddress><cbc:CityName>Utrecht</cbc:CityName>
            <cac:Country><cbc:IdentificationCode>NL</cbc:IdentificationCode></cac:Country></cac:PostalAddress>
          <cac:PartyTaxScheme><cbc:CompanyID>${vatId}</cbc:CompanyID>
            <cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:PartyTaxScheme>
        </cac:Party></cac:AccountingSupplierParty>
        <cac:TaxTotal><cbc:TaxAmount currencyID="EUR">210.00</cbc:TaxAmount>
          <cac:TaxSubtotal><cbc:TaxableAmount currencyID="EUR">1000.00</cbc:TaxableAmount>
            <cbc:TaxAmount currencyID="EUR">210.00</cbc:TaxAmount>
            <cac:TaxCategory><cbc:ID>S</cbc:ID><cbc:Percent>21</cbc:Percent></cac:TaxCategory>
          </cac:TaxSubtotal></cac:TaxTotal>`),
    ).fields.vat[0]?.vatCode;

  it('goes by the supplier’s VAT id before its postal address', () => {
    // A Belgian VAT id at a Dutch address charges Belgian VAT: no Dutch code for it.
    expect(invoice('BE0000099998')).toBeNull();
    expect(invoice('NL000099991B11')).toBe('nl_high');
  });
});

describe('which VAT code a UBL tax category means', () => {
  const nl = { supplier: 'NL', buyer: 'NL' };
  it.each([
    ['S', '21', nl, 'nl_high'],
    ['S', '9', nl, 'nl_low'],
    ['S', '19', { supplier: 'DE', buyer: 'NL' }, null],
    ['Z', '0', nl, 'nl_zero'],
    ['E', '0', nl, 'nl_exempt'],
    ['AE', '0', nl, 'nl_reverse_charge'],
    ['AE', '0', { supplier: 'DE', buyer: 'NL' }, 'eu_services'],
    ['AE', '0', { supplier: 'US', buyer: 'NL' }, 'non_eu_services'],
    ['AE', '0', { supplier: null, buyer: 'NL' }, 'review'],
    ['AE', '0', { supplier: 'DE', buyer: null }, 'review'],
    ['K', '0', { supplier: 'NL', buyer: 'BE' }, 'eu_goods'],
    ['K', '0', { supplier: 'NL', buyer: 'US' }, null],
    ['G', '0', { supplier: 'NL', buyer: 'US' }, 'non_eu_goods'],
    ['O', '0', nl, null],
    [null, null, nl, null],
  ] as const)('%s at %s%% between %o is %s', (category, rate, countries, code) => {
    expect(vatCodeFor(category, rate, countries)).toBe(code);
  });
});
