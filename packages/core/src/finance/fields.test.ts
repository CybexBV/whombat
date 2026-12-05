import { describe, expect, it } from 'vitest';
import type { InvoiceFields } from '../domain/finance.js';
import { InvoiceFields as InvoiceFieldsSchema } from '../domain/finance.js';
import {
  checkFields,
  emptyInvoiceFields,
  hasLegalForm,
  isValidIban,
  isVatIdFormat,
  legalFormKey,
  legalFormOf,
  legalNamesIn,
  mod97,
  normalizeIban,
  normalizeInvoiceNumber,
  normalizeName,
  normalizePostcode,
  normalizeRegistrationId,
  normalizeVatId,
  shortNameOf,
  UNICODE_ONLY_UPPER_CASE,
} from './fields.js';

describe('normalizers', () => {
  it('makes invoice numbers comparable', () => {
    expect(normalizeInvoiceNumber('inv 2027-001')).toBe('INV2027001');
    expect(normalizeInvoiceNumber('INV2027/001')).toBe('INV2027001');
    expect(normalizeInvoiceNumber('001')).toBe('001');
    expect(normalizeInvoiceNumber(' - ')).toBeNull();
    expect(normalizeInvoiceNumber(null)).toBeNull();
  });

  it('names every character whose upper case is a Latin letter only by Unicode’s rules', () => {
    // A database's ASCII upper case, after it replaced the listed characters, keeps what `normalizeInvoiceNumber` does.
    const ascii = (text: string) => {
      let out = text.normalize('NFKD');
      for (const [from, to] of UNICODE_ONLY_UPPER_CASE) out = out.split(from).join(to);
      return out.replace(/[a-z]/g, (c) => c.toUpperCase()).replace(/[^A-Z0-9]/g, '');
    };
    // Only letters, marks, numbers and symbols can turn into a Latin letter or digit; skipping the rest (mostly
    // unassigned code points) makes the scan several times faster.
    const candidate = /[\p{L}\p{M}\p{N}\p{S}]/u;
    const differ: string[] = [];
    for (let cp = 0x80; cp <= 0x10ffff; cp += 1) {
      if (cp >= 0xd800 && cp <= 0xdfff) continue;
      const c = String.fromCodePoint(cp);
      if (!candidate.test(c)) continue;
      if (ascii(c) !== (normalizeInvoiceNumber(c) ?? '')) differ.push(c);
    }
    expect(differ).toEqual([]);
    expect(normalizeInvoiceNumber('Straße-2026-0028')).toBe(normalizeInvoiceNumber('STRASSE-2026-0028'));
  });

  it('makes VAT ids comparable and checks their shape', () => {
    expect(normalizeVatId('nl 0000.99.998.b.57')).toBe('NL000099998B57');
    expect(isVatIdFormat('NL000099998B57')).toBe(true);
    expect(isVatIdFormat('NL000099998B5')).toBe(false);
    expect(isVatIdFormat('NL00009999B57')).toBe(false);
    expect(isVatIdFormat('DE000099998')).toBe(true);
    expect(isVatIdFormat('BE0000099998')).toBe(true);
    expect(isVatIdFormat('XX12')).toBe(false);
    expect(isVatIdFormat('')).toBe(false);
  });

  it('makes registration ids comparable', () => {
    expect(normalizeRegistrationId('KvK 0009 9998')).toBe('00099998');
    expect(normalizeRegistrationId('KvK-nummer: 00099998')).toBe('00099998');
    expect(normalizeRegistrationId('kvk nr. 00099998')).toBe('00099998');
    expect(normalizeRegistrationId('HRB 12345')).toBe('HRB12345');
    expect(normalizeRegistrationId('  ')).toBeNull();
  });

  it('checks IBANs by length and mod 97', () => {
    expect(normalizeIban('nl91 abna 0417 1643 00')).toBe('NL91ABNA0417164300');
    expect(isValidIban('NL91ABNA0417164300')).toBe(true);
    expect(isValidIban('NL20INGB0001234567')).toBe(true);
    expect(isValidIban('DE89370400440532013000')).toBe(true);
    expect(isValidIban('BE68539007547034')).toBe(true);
    expect(isValidIban('NL91ABNA0417164301')).toBe(false);
    expect(isValidIban('NL91ABNA041716430')).toBe(false);
    expect(isValidIban('NL02RABO0123456789')).toBe(false);
    expect(isValidIban('not an iban')).toBe(false);
    expect(mod97('12345678')).toBe(12345678 % 97);
  });

  it('makes names comparable without their legal form', () => {
    expect(normalizeName('Voorbeeld Holding B.V.')).toBe('voorbeeld holding');
    expect(normalizeName('VOORBEELD HOLDING BV')).toBe('voorbeeld holding');
    expect(normalizeName('Voorbeeld Holding B V')).toBe('voorbeeld holding');
    expect(normalizeName('Voorbeeld Holding N. V.')).toBe('voorbeeld holding');
    expect(normalizeName('Acme Supplies B.V. i.o.')).toBe('acme supplies');
    expect(normalizeName('Stichting Voorbeeld')).toBe('voorbeeld');
    expect(normalizeName('Café Été & Zn.')).toBe('cafe ete en zn');
    expect(normalizeName('Example Trading Ltd.')).toBe('example trading');
    expect(normalizeName('B.V.')).toBe('bv');
    expect(normalizeName('')).toBeNull();
  });

  it('tells a company’s name by its legal form at either end', () => {
    expect(hasLegalForm('Voorbeeld Holding BV')).toBe(true);
    expect(hasLegalForm('Voorbeeld Holding B. V.')).toBe(true);
    expect(hasLegalForm('Cloudvoorbeeld EMEA Limited')).toBe(true);
    expect(hasLegalForm('Stichting Voorbeeld')).toBe(true);
    expect(hasLegalForm('Jan Voorbeeld')).toBe(false);
    expect(hasLegalForm('B.V.')).toBe(false);
    expect(hasLegalForm(null)).toBe(false);
  });

  it('reads the legal form a name carries, to tell B.V. from C.V.', () => {
    expect(legalFormOf('Voorbeeld Holding B.V.')).toBe('bv');
    expect(legalFormOf('VOORBEELD HOLDING BV')).toBe(legalFormKey('B. V.'));
    expect(legalFormOf('Voorbeeld C.V.')).toBe('cv');
    expect(legalFormOf('Stichting Voorbeeld')).toBe('stichting');
    expect(legalFormOf('Voorbeeld Holding')).toBeNull();
    expect(legalFormOf('B.V.')).toBeNull();
    expect(legalFormKey('B.V.')).toBe('bv');
    expect(legalFormKey(null)).toBeNull();
  });

  it('finds the company names inside a line, each up to its legal form', () => {
    expect(legalNamesIn('KvK: 12345678 Voorbeeld Energie B.V.')).toEqual(['Voorbeeld Energie B.V.']);
    expect(legalNamesIn('Klantvoorbeeld BV Leverancier BV')).toEqual(['Klantvoorbeeld BV', 'Leverancier BV']);
    expect(legalNamesIn('Cloudvoorbeeld, Inc. @cloudvoorbeeld Bill to')).toEqual(['Cloudvoorbeeld, Inc.']);
    expect(legalNamesIn('Voorbeeld Ierland, Limited Bill to')).toEqual(['Voorbeeld Ierland, Limited']);
    expect(legalNamesIn('Company name Klantvoorbeeld BV')).toEqual(['Klantvoorbeeld BV']);
    expect(legalNamesIn('Voorbeeld Payroll B.V. Rabobank')).toEqual(['Voorbeeld Payroll B.V.']);
    expect(legalNamesIn('Bakkerij van den Berg B. V., gevestigd te Utrecht')).toEqual([
      'Bakkerij van den Berg B. V.',
    ]);
    expect(legalNamesIn('Voorbeeld B.V., gevestigd te Utrecht, KvK 12345678')).toEqual(['Voorbeeld B.V.']);
    expect(legalNamesIn('Datum: 12-01-2027 BV')).toEqual([]);
    expect(legalNamesIn('Stichting Voorbeeld')).toEqual([]);
    expect(legalNamesIn('Totaal te betalen € 12,10')).toEqual([]);
    expect(legalNamesIn('wij danken u voor uw bestelling bij Voorbeeld BV')).toEqual(['Voorbeeld BV']);
    expect(legalNamesIn('Voorbeeld Wevers notarissen B.V. Postbus 820')).toEqual([
      'Voorbeeld Wevers notarissen B.V.',
    ]);
    expect(legalNamesIn('betaald aan notarissen B.V.')).toEqual([]);
    expect(legalNamesIn('Voorbeeld AI, PBC')).toEqual(['Voorbeeld AI, PBC']);
    expect(legalNamesIn('(Voorbeeld Hulpmiddelen B.V.)')).toEqual(['Voorbeeld Hulpmiddelen B.V.']);
    expect(legalNamesIn('ADRES Voorbeeld Holding BV')).toEqual(['Voorbeeld Holding BV']);
    expect(legalNamesIn('Afleveradres Voorbeeld BV')).toEqual(['Voorbeeld BV']);
    expect(legalNamesIn('De Vos & Bakker Accountants en Advies B.V.')).toEqual([
      'De Vos & Bakker Accountants en Advies B.V.',
    ]);
    expect(legalNamesIn('KvK 00099995 123lamp B.V.')).toEqual(['123lamp B.V.']);
    expect(legalNamesIn('1234AB Voorbeeld B.V.')).toEqual(['Voorbeeld B.V.']);
    expect(legalNamesIn('Voorbeeld Coöperatie C.V.B.A.')).toEqual(['Voorbeeld Coöperatie C.V.B.A.']);
    expect(legalNamesIn('VAT Number: SE000099995001Voorbeeld AB')).toEqual(['Voorbeeld AB']);
    expect(legalNamesIn('factuur van de Voorbeeld B.V.')).toEqual(['Voorbeeld B.V.']);
  });

  it('makes postcodes comparable', () => {
    expect(normalizePostcode('1234 ab')).toBe('1234AB');
    expect(normalizePostcode(null)).toBeNull();
  });
});

/** A sound purchase invoice of €121.00: one line, 21% VAT. */
function invoice(overrides: Partial<InvoiceFields> = {}): InvoiceFields {
  return {
    ...emptyInvoiceFields(),
    documentType: 'invoice',
    invoiceNumber: 'INV-2027-001',
    issueDate: '2027-01-12',
    dueDate: '2027-02-11',
    currency: 'EUR',
    supplier: {
      name: 'Acme Supplies B.V.',
      vatId: 'NL000099998B57',
      registrationId: '00099998',
      address: null,
      iban: 'NL91ABNA0417164300',
      email: null,
    },
    buyer: {
      name: 'Voorbeeld Holding B.V.',
      vatId: null,
      registrationId: null,
      address: null,
      iban: null,
      email: null,
    },
    totalNet: 10000,
    totalVat: 2100,
    totalGross: 12100,
    amountDue: 12100,
    vat: [{ vatCode: null, rate: '21', base: 10000, vat: 2100 }],
    lines: [{ description: 'Consulting', quantity: '1', net: 10000, rate: '21' }],
    ...overrides,
  };
}

const failing = (fields: InvoiceFields, today?: string) =>
  Object.fromEntries(
    checkFields(fields, today ? { today } : {})
      .filter((c) => !c.ok)
      .map((c) => [c.id, c.fields]),
  );

describe('checking fields', () => {
  it('passes a sound invoice and gives one check per kind', () => {
    const checks = checkFields(invoice());
    expect(checks.map((c) => c.id)).toEqual([
      'required',
      'sums',
      'vat_per_rate',
      'credit_sign',
      'dates',
      'vat_id',
      'iban',
      'currency',
    ]);
    expect(checks.every((c) => c.ok)).toBe(true);
    expect(InvoiceFieldsSchema.safeParse(invoice()).success).toBe(true);
  });

  it('names what is missing', () => {
    expect(failing(emptyInvoiceFields())).toMatchObject({
      required: ['documentType', 'invoiceNumber', 'issueDate', 'currency', 'totalGross', 'supplier.name'],
      currency: ['currency'],
    });
    expect(failing(invoice({ documentType: 'receipt', invoiceNumber: null }))).toEqual({});
  });

  it('checks the sums', () => {
    expect(failing(invoice({ totalGross: 12101 }))).toEqual({ sums: ['totalGross'] });
    expect(
      failing(invoice({ lines: [{ description: 'x', quantity: null, net: 9000, rate: '21' }] })),
    ).toEqual({
      sums: ['lines', 'totalNet'],
    });
    // A cent of rounding over the lines is fine.
    expect(
      failing(invoice({ lines: [{ description: 'x', quantity: null, net: 9999, rate: '21' }] })),
    ).toEqual({});
    expect(failing(invoice({ vat: [{ vatCode: null, rate: '21', base: 9000, vat: 2100 }] }))).toMatchObject({
      sums: ['vat', 'totalNet'],
    });
  });

  it('checks the VAT per rate within a cent', () => {
    expect(
      failing(
        invoice({
          vat: [{ vatCode: null, rate: '21', base: 10000, vat: 2101 }],
          totalVat: 2101,
          totalGross: 12101,
        }),
      ),
    ).toEqual({});
    expect(failing(invoice({ vat: [{ vatCode: null, rate: '9', base: 10000, vat: 2100 }] }))).toEqual({
      vat_per_rate: ['vat.0.vat'],
    });
  });

  it('flags a negative total, which is probably a credit note', () => {
    expect(
      failing(
        invoice({
          totalNet: -10000,
          totalVat: -2100,
          totalGross: -12100,
          amountDue: -12100,
          vat: [],
          lines: [],
        }),
      ),
    ).toEqual({ credit_sign: ['totalNet', 'totalVat', 'totalGross', 'amountDue'] });
    expect(failing(invoice({ documentType: 'credit_note' }))).toEqual({});
  });

  it('checks the dates', () => {
    expect(failing(invoice({ dueDate: '2027-01-01' }))).toEqual({ dates: ['dueDate'] });
    expect(failing(invoice({ issueDate: '2027-02-30' }))).toEqual({ dates: ['issueDate'] });
    expect(failing(invoice({ issueDate: '2027-06-01', dueDate: null }), '2027-01-12')).toEqual({
      dates: ['issueDate'],
    });
    expect(failing(invoice(), '2027-01-01')).toEqual({});
  });

  it('checks VAT ids, IBANs and the currency', () => {
    const supplier = { ...invoice().supplier, vatId: 'NL123', iban: 'NL02RABO0123456789' };
    expect(failing(invoice({ supplier, currency: 'XYZ' }))).toEqual({
      vat_id: ['supplier.vatId'],
      iban: ['supplier.iban'],
      currency: ['currency'],
    });
  });
});

describe('a short name from the legal name', () => {
  it('is the legal name without the legal form at its end', () => {
    expect(shortNameOf('Voorbeeld Holding B.V.')).toBe('Voorbeeld Holding');
    expect(shortNameOf('  Voorbeeld  Holding,  BV ')).toBe('Voorbeeld Holding');
    expect(shortNameOf('Voorbeeld N. V.')).toBe('Voorbeeld');
    expect(shortNameOf('Stichting Voorbeeld')).toBe('Stichting Voorbeeld');
    // A name that is only a form stays as it is.
    expect(shortNameOf('B.V.')).toBe('B.V.');
    expect(shortNameOf('Voorbeeld')).toBe('Voorbeeld');
    expect(shortNameOf(`${'Voorbeeld '.repeat(10)}B.V.`)?.length).toBeLessThanOrEqual(60);
    expect(shortNameOf('   ')).toBeNull();
    expect(shortNameOf(null)).toBeNull();
  });
});
