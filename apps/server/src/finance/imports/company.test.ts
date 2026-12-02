import { describe, expect, it } from 'vitest';
import type { XafFile } from '../formats/xaf';
import { type BusinessIdentity, companyProblems, csvCompanyProblems } from './company';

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
  othersVatIds: [],
};

const file = (
  company: Partial<XafFile['company']>,
  currency: string | null = 'EUR',
  problems: XafFile['problems'] = [],
) => ({
  problems,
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
      companyProblems(file({ vatId: 'NL000099991B11' }), {
        ...business,
        earlierVatIds: [{ vatId: 'NL000099991B11', until: '2026-07-01' }],
      }),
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
    // Nor is a missing currency in books kept in euros.
    expect(companyProblems(file({ registrationId: '00099998' }, null), business)).toEqual([]);
  });

  it('refuses a file that gives nothing to compare with the business', () => {
    expect(where(companyProblems(file({}), business))).toEqual([['missing_field', 'company']]);
    // Only identifiers the business doesn't have, and no name.
    const plain = { ...business, registrationId: null, vatId: null };
    expect(
      where(companyProblems(file({ registrationId: '00099998', vatId: 'NL000099998B57' }), plain)),
    ).toEqual([['missing_field', 'company']]);
    // A file without its company says so once.
    const without = file({}, 'EUR', [{ code: 'missing_field', at: 'company', blocking: true }]);
    expect(companyProblems(without, business)).toEqual([]);
  });

  it('reads a file without a currency as euros, so only books kept in euros take it', () => {
    const yen = { ...business, baseCurrency: 'JPY' };
    expect(where(companyProblems(file({ registrationId: '00099998' }, null), yen))).toEqual([
      ['other_currency', 'currency EUR'],
    ]);
    expect(companyProblems(file({ registrationId: '00099998' }, 'JPY'), yen)).toEqual([]);
  });

  it('takes a currency the reader couldn’t read for no currency at all, never for euros', () => {
    const yen = { ...business, baseCurrency: 'JPY' };
    const unread = file({ registrationId: '00099998' }, null, [
      { code: 'unreadable', at: 'header currency', blocking: true },
    ]);
    // The reader's own problem refuses the file; the check adds no currency it never read.
    expect(companyProblems(unread, yen)).toEqual([]);
    expect(companyProblems(unread, business)).toEqual([]);
  });

  it('compares a Dutch VAT number written without its NL', () => {
    expect(companyProblems(file({ vatId: '000099998B57' }), business)).toEqual([]);
    expect(
      where(companyProblems(file({ name: 'Voorbeeld Holding B.V.', vatId: '000099991B11' }), business)),
    ).toEqual([['other_administration', 'company VAT id']]);
    // Against the business's VAT number as well.
    const numbered = { ...business, vatId: null, vatTaxNumber: 'NL000099993B01' };
    expect(companyProblems(file({ vatId: '000099993B01' }), numbered)).toEqual([]);
  });

  it('decides by the name only when no identifier could be compared', () => {
    const plain = { ...business, registrationId: null, vatId: null };
    for (const name of ['Voorbeeld Holding BV', 'Holding', 'voorbeeld', 'Voorbeeld Beheer B.V.'])
      expect(companyProblems(file({ name, registrationId: '00099991' }), plain), name).toEqual([]);
    expect(where(companyProblems(file({ name: 'Example Trading B.V.' }), plain))).toEqual([
      ['other_administration', 'company name'],
    ]);
  });

  it('counts an earlier VAT id only for a file of a year the business had it', () => {
    const changed = { ...business, earlierVatIds: [{ vatId: 'NL000099991B11', until: '2025-07-01' }] };
    // The file is of 2026; the business had that VAT id until mid-2025.
    expect(where(companyProblems(file({ vatId: 'NL000099991B11' }), changed))).toEqual([
      ['other_administration', 'company VAT id'],
    ]);
    // And it didn't have its current one before then.
    const later = { ...business, earlierVatIds: [{ vatId: 'NL000099991B11', until: '2027-03-01' }] };
    expect(where(companyProblems(file({ vatId: 'NL000099998B57' }), later))).toEqual([
      ['other_administration', 'company VAT id'],
    ]);
    expect(companyProblems(file({ vatId: 'NL000099991B11' }), later)).toEqual([]);
  });

  it('compares VAT ids with their country', () => {
    // A German VAT id and a Greek one with the same digits are two businesses.
    const german = { ...business, registrationId: null, vatId: 'DE000099998' };
    expect(where(companyProblems(file({ vatId: 'EL000099998' }), german))).toEqual([
      ['other_administration', 'company VAT id'],
    ]);
    expect(companyProblems(file({ vatId: 'DE000099998' }), german)).toEqual([]);
  });

  it('lets the KVK number or the name tell apart businesses that share a VAT id', () => {
    const unity = { ...business, registrationId: null, othersVatIds: ['NL000099998B57'] };
    expect(where(companyProblems(file({ vatId: 'NL000099998B57' }), unity))).toEqual([
      ['other_administration', 'company name'],
    ]);
    expect(
      where(companyProblems(file({ name: 'Example Trading B.V.', vatId: 'NL000099998B57' }), unity)),
    ).toEqual([['other_administration', 'company name']]);
    expect(companyProblems(file({ name: 'Voorbeeld Holding B.V.', vatId: 'NL000099998B57' }), unity)).toEqual(
      [],
    );
    const withKvk = { ...unity, registrationId: '00099998' };
    expect(companyProblems(file({ registrationId: '00099998', vatId: 'NL000099998B57' }), withKvk)).toEqual(
      [],
    );
  });
});

describe('a CSV that names a company', () => {
  const span = { from: '2027-01-01', to: '2027-01-01' };
  const csv = (company: Partial<{ name: string; vatId: string; registrationId: string }>) => ({
    name: null,
    vatId: null,
    registrationId: null,
    ...company,
  });
  const where = (problems: ReturnType<typeof csvCompanyProblems>) => problems.map((p) => [p.code, p.at]);

  it('takes the business’s own identifiers whatever the name, and its own names', () => {
    expect(
      csvCompanyProblems(csv({ name: 'Example Trading B.V.', vatId: 'NL000099998B57' }), business, span),
    ).toEqual([]);
    expect(csvCompanyProblems(csv({ name: 'Voorbeeld Beheer B.V.' }), business, span)).toEqual([]);
  });

  it('refuses another KVK number, another VAT id, or only another name', () => {
    expect(where(csvCompanyProblems(csv({ registrationId: '00099991' }), business, span))).toEqual([
      ['other_administration', 'company registration id'],
    ]);
    expect(where(csvCompanyProblems(csv({ vatId: 'NL000099991B11' }), business, span))).toEqual([
      ['other_administration', 'company VAT id'],
    ]);
    expect(where(csvCompanyProblems(csv({ name: 'Example Trading B.V.' }), business, span))).toEqual([
      ['other_administration', 'company name'],
    ]);
  });

  it('lets the name decide when the VAT id is shared with another business', () => {
    const shared = { ...business, registrationId: null, othersVatIds: ['NL000099998B57'] };
    expect(
      where(csvCompanyProblems(csv({ name: 'Example Trading B.V.', vatId: 'NL000099998B57' }), shared, span)),
    ).toEqual([['other_administration', 'company name']]);
  });

  it('finds no mismatch in what the business doesn’t know', () => {
    const bare = { ...business, registrationId: null, vatId: null };
    expect(
      csvCompanyProblems(csv({ registrationId: '00099991', vatId: 'NL000099991B11' }), bare, span),
    ).toEqual([]);
  });
});
