import { describe, expect, it } from 'vitest';
import { parseOpenItemsCsv, parseOpeningBalanceCsv } from './opening-csv';
import { parsePayrollCsv } from './payroll-csv';
import { parseReferenceVatCsv } from './reference-vat-csv';

const codes = (problems: { code: string; at: string | null }[]) => problems.map((p) => `${p.code} @ ${p.at}`);

describe('CSV amounts in the books’ currency', () => {
  it('reads yen as whole yen in every CSV the books take, and refuses a cent they don’t have', () => {
    const opening = parseOpeningBalanceCsv('code;debit;credit\n1100;1500;\n0500;;1500\n', 'JPY');
    expect(opening.totals).toEqual({ debit: 1500, credit: 1500 });
    const items = parseOpenItemsCsv(
      'counterparty;invoice number;date;amount;side\nAcme Supplies B.V.;A-1;2026-01-05;1.500;payable\n',
      'JPY',
    );
    expect(items.rows[0]?.amount).toBe(1500);
    const payroll = parsePayrollCsv(
      'run;period;account;description;debit;credit\nR1;2026-01;4000;Gross;1500;\nR1;2026-01;1610;Net;;1500\n',
      'JPY',
    );
    expect(payroll.runs[0]?.totals).toEqual({ debit: 1500, credit: 1500 });
    // A cent yen don't have is refused, never rounded.
    const cents = parseOpeningBalanceCsv('code;debit;credit\n1100;1500,50;\n0500;;1500,50\n', 'JPY');
    expect(codes(cents.problems)).toEqual(['unreadable @ line 2', 'unreadable @ line 3']);
  });

  it('reads three decimals for a currency that has them', () => {
    const opening = parseOpeningBalanceCsv('code;debit;credit\n1100;12,345;\n0500;;12,345\n', 'BHD');
    // Nothing tells whether 12,345 is twelve or twelve thousand: refused, not guessed.
    expect(codes(opening.problems)).toEqual(['unreadable @ amount notation']);
    const decided = parseOpeningBalanceCsv('code;debit;credit\n1100;12,345;\n0500;;12,3;\n', 'BHD');
    expect(decided.rows.map((r) => [r.debit, r.credit])).toEqual([
      [12345, 0],
      [0, 12300],
    ]);
  });
});

describe('CSV notation from the amounts, not the delimiter', () => {
  it('reads English amounts in a semicolon file', () => {
    const csv = parseOpeningBalanceCsv('code;debit;credit\n1100;1,234.50;\n0500;;1,234.50\n', 'EUR');
    expect(csv.totals).toEqual({ debit: 123450, credit: 123450 });
    expect(csv.problems).toEqual([]);
  });

  it('reads quoted Dutch amounts in a comma file, a lone 1.234 included', () => {
    const csv = parseOpeningBalanceCsv('code,debit,credit\n1100,"1.234",\n0500,,"1.234,00"\n', 'EUR');
    expect(csv.totals).toEqual({ debit: 123400, credit: 123400 });
  });

  it('refuses a file whose amounts are written both ways', () => {
    const csv = parseOpeningBalanceCsv('code;debit;credit\n1100;1.234;\n0500;;1,234\n', 'EUR');
    expect(codes(csv.problems)).toEqual(['unreadable @ amount notation']);
    expect(csv.rows).toEqual([]);
  });
});

describe('a currency the CSV names', () => {
  it('refuses amounts in another currency, even when they balance', () => {
    const csv = parseOpeningBalanceCsv('code;debit;credit\n1100;USD 100,00;\n0500;;100,00 USD\n', 'EUR');
    expect(codes(csv.problems)).toEqual(['other_currency @ line 2', 'other_currency @ line 3']);
    expect(csv.rows).toEqual([]);
  });

  it('takes the books’ own currency, by code or sign', () => {
    const csv = parseOpeningBalanceCsv('code;debit;credit\n1100;EUR 100,00;\n0500;;€ 100,00\n', 'EUR');
    expect(csv.totals).toEqual({ debit: 10000, credit: 10000 });
    expect(csv.problems).toEqual([]);
  });

  it('refuses three letters that are no currency rather than dropping them', () => {
    const csv = parseOpeningBalanceCsv('code;debit;credit\n1100;100,00 XYZ;\n0500;;100,00\n', 'EUR');
    expect(codes(csv.problems)).toContain('unreadable @ line 2');
  });

  it('checks a currency column and a currency in the header', () => {
    const column = parseOpenItemsCsv(
      'counterparty;invoice number;date;amount;side;currency\nAcme;A-1;2026-01-05;10,00;payable;USD\nAcme;A-2;2026-01-05;10,00;payable;EUR\n',
      'EUR',
    );
    expect(codes(column.problems)).toEqual(['other_currency @ line 2']);
    expect(column.rows.map((r) => r.invoiceNumber)).toEqual(['A-2']);
    const header = parsePayrollCsv(
      'run;period;account;description;debit (USD);credit (USD)\nR1;2026-01;4000;Gross;100,00;\nR1;2026-01;1610;Net;;100,00\n',
      'EUR',
    );
    expect(codes(header.problems)).toEqual(['other_currency @ header USD']);
  });

  it('reads the accountant’s VAT return in euros, whatever else it says', () => {
    expect(codes(parseReferenceVatCsv('rubric;base;vat\n1a;USD 100;21\n').problems)).toEqual([
      'other_currency @ line 2',
    ]);
    expect(parseReferenceVatCsv('rubric;base (EUR);vat (EUR)\n1a;100;21\n').rows).toEqual([
      { line: 2, rubric: '1a', base: 10000, vat: 2100 },
    ]);
  });
});
