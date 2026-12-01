import { describe, expect, it } from 'vitest';
import type { XafFile } from '../formats/xaf';
import { type BusinessIdentity, companyProblems } from './company';

const business: BusinessIdentity = {
  name: 'Holding',
  legalName: 'Voorbeeld Holding B.V.',
  tradeNames: ['Voorbeeld'],
  formerNames: [{ name: 'Voorbeeld Beheer B.V.' }],
  registrationId: '00099998',
  vatId: 'NL000099998B57',
  vatTaxNumber: null,
  baseCurrency: 'EUR',
  earlierVatIds: [],
};

const file = (company: Partial<XafFile['company']>, currency: string | null = 'EUR') => ({
  header: {
    fiscalYear: '2026',
    startDate: '2026-01-01',
    endDate: '2026-12-31',
    currency,
    software: null,
    softwareVersion: null,
    created: null,
  },
  company: { name: null, registrationId: null, vatId: null, address: null, ...company },
});

const where = (problems: ReturnType<typeof companyProblems>) => problems.map((p) => [p.code, p.at]);

describe('an audit file of the chosen business', () => {
  it('takes a file whose identifiers are the business’s own, whatever its name', () => {
    expect(
      companyProblems(
        file({ name: 'Example Trading B.V.', registrationId: 'KvK 0009 9998', vatId: 'NL000099998B57' }),
        business,
      ),
    ).toEqual([]);
  });

  it('refuses another company’s KVK number or VAT id', () => {
    expect(where(companyProblems(file({ registrationId: '00099991' }), business))).toEqual([
      ['other_administration', 'company registration id'],
    ]);
    expect(where(companyProblems(file({ vatId: 'NL000099991B11' }), business))).toEqual([
      ['other_administration', 'company VAT id'],
    ]);
  });

  it('refuses a file in another currency', () => {
    expect(where(companyProblems(file({ registrationId: '00099998' }, 'USD'), business))).toEqual([
      ['other_currency', 'currency USD'],
    ]);
  });

  it('takes a VAT id the business had before, or its VAT number without the country', () => {
    expect(
      companyProblems(file({ vatId: 'NL000099991B11' }), { ...business, earlierVatIds: ['NL000099991B11'] }),
    ).toEqual([]);
    expect(
      companyProblems(file({ vatId: 'NL000099993B01' }), {
        ...business,
        vatId: null,
        vatTaxNumber: '000099993B01',
      }),
    ).toEqual([]);
  });

  it('counts an identifier the file leaves out, or writes in another shape, as not compared', () => {
    // A fiscal number where the VAT id goes, and a branch number where the KVK number goes.
    const odd = file({ name: 'Voorbeeld Holding BV', registrationId: '000099980001', vatId: '000099998' });
    expect(companyProblems(odd, business)).toEqual([]);
    expect(companyProblems(file({}), business)).toEqual([]);
    // Nor is a missing currency.
    expect(companyProblems(file({ registrationId: '00099998' }, null), business)).toEqual([]);
  });

  it('decides by the name only when no identifier could be compared', () => {
    const plain = { ...business, registrationId: null, vatId: null };
    for (const name of ['Voorbeeld Holding BV', 'Holding', 'voorbeeld', 'Voorbeeld Beheer B.V.'])
      expect(companyProblems(file({ name, registrationId: '00099991' }), plain), name).toEqual([]);
    expect(where(companyProblems(file({ name: 'Example Trading B.V.' }), plain))).toEqual([
      ['other_administration', 'company name'],
    ]);
  });
});
