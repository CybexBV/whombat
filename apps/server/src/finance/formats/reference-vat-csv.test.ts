import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseReferenceVatCsv, periodOf, rubricOf } from './reference-vat-csv';

const fixture = readFileSync(new URL('./fixtures/reference-vat.csv', import.meta.url));
const codes = (problems: { code: string; at: string | null }[]) => problems.map((p) => `${p.code} @ ${p.at}`);

describe('the VAT return as the accountant filed it', () => {
  it('reads whole euros per rubric, each in the columns the rubric has', () => {
    const csv = parseReferenceVatCsv(fixture);
    expect(csv.rows.map((r) => [r.rubric, r.base, r.vat])).toEqual([
      ['1a', 1250000, 262500],
      ['1b', 100000, 9000],
      ['1e', 30000, null],
      ['2a', 50000, 10500],
      ['4b', 200000, 42000],
      ['5a', null, 324000],
      ['5b', null, 115000],
      ['5g', null, 209000],
    ]);
    expect(csv.problems).toEqual([]);
  });

  it('reads a file without a header, with cents in English notation', () => {
    const csv = parseReferenceVatCsv('1a,1000.50,210.11\n5b,,12.34\n');
    expect(csv.rows.map((r) => [r.rubric, r.base, r.vat])).toEqual([
      ['1a', 100050, 21011],
      ['5b', null, 1234],
    ]);
  });

  it('leaves out a figure in a column the rubric doesn’t have, and says so without blocking', () => {
    const csv = parseReferenceVatCsv('rubriek;omzet;btw\n1e;300;63\n');
    expect(csv.rows).toMatchObject([{ rubric: '1e', base: 30000, vat: null }]);
    expect(csv.problems).toEqual([{ code: 'wrong_format', at: 'line 2', blocking: false }]);
  });

  it('says when a rubric comes twice, isn’t one or has an amount it can’t read', () => {
    const csv = parseReferenceVatCsv('rubriek;omzet;btw\n1a;100;21\nrubriek 1A;100;21\n9z;1;1\n1b;veel;9\n');
    expect(codes(csv.problems)).toEqual([
      'duplicate @ rubric 1a',
      'wrong_format @ line 4',
      'unreadable @ line 5',
    ]);
  });

  it('knows a rubric however it is written', () => {
    expect(['1a', '1A', 'rubriek 1a', 'Box 5b', '1 a', '5.g'].map(rubricOf)).toEqual([
      '1a',
      '1a',
      '1a',
      '5b',
      '1a',
      '5g',
    ]);
    expect(['6a', '', 'totaal'].map(rubricOf)).toEqual([null, null, null]);
  });

  it('reads the period and VAT id a return names, however the period is written', () => {
    expect(
      ['2026-Q1', 'Q1 2026', '2026 K1', '1e kwartaal 2026', '2026', '2026-03', 'maart 2026'].map(periodOf),
    ).toEqual(['2026-Q1', '2026-Q1', '2026-Q1', '2026-Q1', '2026', '2026-03', '2026-03']);
    expect(['', 'later', '2026-Q5'].map(periodOf)).toEqual([null, null, null]);
    const csv = parseReferenceVatCsv(
      'Tijdvak;Btw-nummer;Rubriek;Omzet;Btw\nQ1 2026;NL000099998B57;1a;1.000;210\n',
    );
    expect(csv).toMatchObject({ period: '2026-Q1', vatIds: ['NL000099998B57'], problems: [] });
    // A return is one period's: two in one file, or one it can't read, isn't kept as either.
    const two = parseReferenceVatCsv(
      'periode;rubriek;omzet;btw\n2026-Q1;1a;1;1\n2026-Q2;1b;1;1\nlater;5b;;1\n',
    );
    expect(codes(two.problems)).toEqual(['unreadable @ line 4 period', 'wrong_format @ period']);
  });
});
