import { describe, expect, it } from 'vitest';
import { CsvError, detectDelimiter, mapColumns, normalizeHeader, parseCsv } from './csv.js';

const cells = (text: string, delimiter?: ';' | ',' | '\t') =>
  parseCsv(text, delimiter ? { delimiter } : {}).rows.map((r) => r.cells);

describe('reading CSV', () => {
  it('reads Dutch files with semicolons and decimal commas', () => {
    const parsed = parseCsv(
      'rekening;omschrijving;debet;credit\n1000;Kas;1.234,56;\n0800;Eigen vermogen;;1.234,56\n',
    );
    expect(parsed.delimiter).toBe(';');
    expect(parsed.rows.map((r) => r.cells)).toEqual([
      ['rekening', 'omschrijving', 'debet', 'credit'],
      ['1000', 'Kas', '1.234,56', ''],
      ['0800', 'Eigen vermogen', '', '1.234,56'],
    ]);
  });

  it('reads commas, tabs, quotes, doubled quotes and line breaks inside quotes', () => {
    expect(detectDelimiter('a,b,c\n1,2,3\n')).toBe(',');
    expect(detectDelimiter('a\tb\n1\t2\n')).toBe('\t');
    expect(cells('name,note\n"Acme Supplies B.V.","said ""hello""\nand left"\n')).toEqual([
      ['name', 'note'],
      ['Acme Supplies B.V.', 'said "hello"\nand left'],
    ]);
    expect(cells('"a;b";c\n', ';')).toEqual([['a;b', 'c']]);
  });

  it('takes a byte-order mark, CRLF, CR and a missing last line break', () => {
    const parsed = parseCsv('﻿a;b\r\n1;2\r3;4');
    expect(parsed.rows).toEqual([
      { line: 1, cells: ['a', 'b'] },
      { line: 2, cells: ['1', '2'] },
      { line: 3, cells: ['3', '4'] },
    ]);
  });

  it('skips blank lines but keeps the line numbers of what follows', () => {
    const parsed = parseCsv('a;b\n\n1;2\n"x\ny";3\n4;5\n');
    expect(parsed.rows.map((r) => r.line)).toEqual([1, 3, 4, 6]);
  });

  it('keeps empty fields and trims unquoted ones', () => {
    expect(cells(' a ; ;" c "\n', ';')).toEqual([['a', '', ' c ']]);
  });

  it('prefers the semicolon when a Dutch file is also full of commas', () => {
    expect(detectDelimiter('code;bedrag\n1000;12,50\n2000;7,25\n')).toBe(';');
  });

  it('refuses a quote that never closes, and too many rows', () => {
    expect(() => parseCsv('a;b\n"open;2\n3;4\n')).toThrow(CsvError);
    try {
      parseCsv('a;b\n"open;2\n');
    } catch (error) {
      expect(error).toMatchObject({ code: 'unterminated_quote', line: 2 });
    }
    expect(() => parseCsv('1;2\n3;4\n5;6\n', { maxRows: 2 })).toThrow(CsvError);
  });
});

describe('headers', () => {
  it('maps columns by the names they go by', () => {
    expect(normalizeHeader(' Débet (EUR) ')).toBe('debet eur');
    const columns = mapColumns(['Rekening', 'Omschrijving', 'Debet', 'Credit'], {
      code: ['rekening', 'account'],
      name: ['omschrijving', 'name'],
      debit: ['debet', 'debit'],
      balance: ['saldo'],
    });
    expect(columns).toEqual({ code: 0, name: 1, debit: 2 });
  });
});
