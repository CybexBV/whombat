import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseOpenItemsCsv, parseOpeningBalanceCsv } from './opening-csv';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url));
const codes = (problems: { code: string; at: string | null }[]) => problems.map((p) => `${p.code} @ ${p.at}`);

describe('an opening balance as CSV', () => {
  it('reads a Dutch file with debit and credit columns, leaving out rows of zero', () => {
    const csv = parseOpeningBalanceCsv(fixture('opening-balance-nl.csv'), 'EUR');
    expect(csv.rows.map((r) => [r.accountCode, r.name, r.debit, r.credit])).toEqual([
      ['0100', 'Inventaris', 500000, 0],
      ['1100', 'Bank', 200000, 0],
      ['1300', 'Debiteuren', 121000, 0],
      ['0500', 'Eigen vermogen', 0, 821000],
    ]);
    expect(csv.totals).toEqual({ debit: 821000, credit: 821000 });
    expect(csv.problems).toEqual([]);
  });

  it('reads an English file with one signed balance column, amounts in both notations', () => {
    const csv = parseOpeningBalanceCsv(fixture('opening-balance-en.csv'), 'EUR');
    expect(csv.rows.map((r) => [r.accountCode, r.debit, r.credit])).toEqual([
      ['0100', 500000, 0],
      ['1100', 200000, 0],
      ['1300', 121000, 0],
      ['0500', 0, 821000],
    ]);
    expect(csv.problems).toEqual([]);
  });

  it('reads a file without a header in the documented order', () => {
    const csv = parseOpeningBalanceCsv('0100;Inventaris;100,00;\n0500;Eigen vermogen;;100,00\n', 'EUR');
    expect(csv.totals).toEqual({ debit: 10000, credit: 10000 });
  });

  it('moves a negative amount to the other side', () => {
    const csv = parseOpeningBalanceCsv('code;debet;credit\n1100;-50,00;\n0500;;-50,00\n', 'EUR');
    expect(csv.rows.map((r) => [r.debit, r.credit])).toEqual([
      [0, 5000],
      [5000, 0],
    ]);
  });

  it('says when it doesn’t balance, an account comes twice or an amount can’t be read', () => {
    const csv = parseOpeningBalanceCsv(
      'rekening;debet;credit\n1100;10,00;\n1100;5,00;\n0500;;12,00\n0600;tien;\n',
      'EUR',
    );
    expect(codes(csv.problems)).toEqual([
      'duplicate @ account 1100',
      'unreadable @ line 5',
      'unbalanced @ null',
    ]);
    expect(csv.problems.every((p) => p.blocking)).toBe(true);
  });

  it('refuses a file it can’t make columns of', () => {
    expect(codes(parseOpeningBalanceCsv('just one column\n', 'EUR').problems)).toEqual([
      'wrong_format @ null',
    ]);
    expect(codes(parseOpeningBalanceCsv('"open quote;1\n', 'EUR').problems)).toEqual(['unreadable @ line 1']);
  });
});

describe('a CSV that says whose figures it holds and on which day', () => {
  it('reads the company and the day from columns of their own', () => {
    const read = parseOpeningBalanceCsv(
      'Rekening;Debet;Credit;Bedrijf;KvK-nummer;Btw-nummer;Peildatum\n' +
        '0100;5.000,00;;Voorbeeld Holding B.V.;00099998;NL000099998B57;1-1-2027\n' +
        '0500;;5.000,00;Voorbeeld Holding B.V.;00099998;NL000099998B57;1-1-2027\n',
      'EUR',
    );
    expect(read.problems).toEqual([]);
    expect(read.company).toEqual({
      name: 'Voorbeeld Holding B.V.',
      vatId: 'NL000099998B57',
      registrationId: '00099998',
    });
    expect(read.asOf).toBe('2027-01-01');
    const items = parseOpenItemsCsv(
      'Relatie;Factuurnummer;Factuurdatum;Bedrag;Soort;Peildatum\nExample Trading B.V.;INV-1;15-12-2026;121,00;debiteur;2027-01-01\n',
      'EUR',
    );
    expect(items.asOf).toBe('2027-01-01');
    expect(items.company).toBeNull();
  });

  it('says so when its rows name two companies or two days, or a day it can’t read', () => {
    const two = parseOpeningBalanceCsv(
      'Rekening;Debet;Credit;Bedrijf;Datum\n0100;5.000,00;;Voorbeeld Holding B.V.;2027-01-01\n' +
        '0500;;5.000,00;Example Trading B.V.;2027-01-02\n',
      'EUR',
    );
    expect(codes(two.problems)).toEqual(['other_administration @ company', 'opening_date @ as of']);
    expect(two.company).toBeNull();
    expect(two.asOf).toBeNull();
    const unreadable = parseOpeningBalanceCsv(
      'Rekening;Debet;Credit;Datum\n0100;5.000,00;;begin\n0500;;5.000,00;begin\n',
      'EUR',
    );
    expect(codes(unreadable.problems)).toEqual(['unreadable @ line 2 as of', 'unreadable @ line 3 as of']);
  });
});

describe('open items as CSV', () => {
  it('reads receivables and payables with their dates in any common shape', () => {
    const csv = parseOpenItemsCsv(fixture('open-items.csv'), 'EUR');
    expect(csv.rows).toEqual([
      {
        line: 2,
        counterparty: 'Example Trading B.V.',
        invoiceNumber: 'INV-2025-0099',
        date: '2025-12-15',
        dueDate: '2026-01-14',
        amount: 121000,
        side: 'receivable',
      },
      {
        line: 3,
        counterparty: 'Acme Supplies B.V.',
        invoiceNumber: 'A-7781',
        date: '2025-12-20',
        dueDate: null,
        amount: 30250,
        side: 'payable',
      },
      {
        line: 4,
        counterparty: 'Acme Supplies B.V.',
        invoiceNumber: 'A-7790',
        date: '2025-12-28',
        dueDate: '2026-01-27',
        amount: -5000,
        side: 'payable',
      },
    ]);
    expect(csv.totals).toEqual({ receivable: 121000, payable: 25250 });
    expect(csv.problems).toEqual([]);
  });

  it('reads English notation in a comma file', () => {
    const csv = parseOpenItemsCsv(
      'counterparty,invoice number,date,amount,side\nExample Trading B.V.,INV-1,2026-01-05,"1,210.00",receivable\n',
      'EUR',
    );
    expect(csv.rows[0]).toMatchObject({ amount: 121000, side: 'receivable', date: '2026-01-05' });
  });

  it('calls the same invoice of the same counterparty twice a duplicate, however it is written', () => {
    const csv = parseOpenItemsCsv(
      'relatie;factuur;datum;bedrag;soort\nAcme;A-1;2026-01-01;10,00;crediteur\nACME;a 1;2026-01-01;10,00;inkoop\n',
      'EUR',
    );
    expect(codes(csv.problems)).toEqual(['duplicate @ line 3']);
  });

  it('says which rows lack a field or can’t be read', () => {
    const csv = parseOpenItemsCsv(
      'relatie;factuur;datum;bedrag;soort\n;A-1;2026-01-01;10,00;crediteur\nAcme;A-2;31-02-2026;10,00;crediteur\nAcme;A-3;2026-01-01;10,00;anders\nAcme;A-4;2026-01-01;;crediteur\n',
      'EUR',
    );
    expect(codes(csv.problems)).toEqual([
      'missing_field @ line 2',
      'unreadable @ line 3',
      // A side the row gives that is neither: one it can't read, not one it left out.
      'unreadable @ line 4',
      'unreadable @ line 5',
    ]);
  });
});
