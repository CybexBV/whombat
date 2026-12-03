import { describe, expect, it } from 'vitest';
import { tServer } from '../../i18n/catalog';
import { packageFileName, packagePeriodBounds } from './package';
import { formatEvidenceCsv, packagePaths, sanitizeFileName } from './package-originals';

const quarterly = { fiscalYearStartMonth: 1, vatPeriod: 'quarter' } as const;

describe('period package helpers', () => {
  it('resolves quarters and calendar years into single trial-balance spans and sub-periods', () => {
    const q1 = packagePeriodBounds(quarterly, '2027-Q1');
    expect(q1.periodKind).toBe('quarter');
    expect(q1.from).toBe('2027-01-01');
    expect(q1.to).toBe('2027-03-31');
    expect(q1.trialSpans).toEqual([{ from: '2027-01-01', to: '2027-03-31', suffix: '' }]);
    expect([...q1.subPeriods].sort()).toEqual(['2027-01', '2027-02', '2027-03', '2027-Q1']);
    expect(q1.vatPeriods).toEqual([{ period: '2027-Q1', from: '2027-01-01', to: '2027-03-31' }]);

    const y = packagePeriodBounds(quarterly, '2027');
    expect(y.periodKind).toBe('year');
    expect(y.from).toBe('2027-01-01');
    expect(y.to).toBe('2027-12-31');
    expect(y.trialSpans).toEqual([{ from: '2027-01-01', to: '2027-12-31', suffix: '' }]);
    expect(y.subPeriods).toEqual(expect.arrayContaining(['2027', '2027-Q1', '2027-Q4', '2027-12']));
    expect(y.vatPeriods).toEqual([{ period: '2027', from: '2027-01-01', to: '2027-12-31' }]);
  });

  it('gives every file of a fiscal year the same dates', () => {
    const julyFy = packagePeriodBounds({ fiscalYearStartMonth: 7, vatPeriod: 'quarter' }, '2027');
    expect(julyFy.from).toBe('2027-07-01');
    expect(julyFy.to).toBe('2028-06-30');
    expect(julyFy.trialSpans).toEqual([{ from: '2027-07-01', to: '2028-06-30', suffix: '' }]);
    // Never the calendar year 2027, which isn't inside the fiscal year.
    expect(julyFy.subPeriods).not.toContain('2027');
    expect(julyFy.subPeriods).not.toContain('2027-Q2');
    expect(julyFy.subPeriods).toEqual(expect.arrayContaining(['2027-07', '2027-Q3', '2028-Q2', '2028-06']));
    expect(julyFy.vatPeriods.map((v) => v.period)).toEqual(['2027-Q3', '2027-Q4', '2028-Q1', '2028-Q2']);
    expect(julyFy.vatPeriods[0]?.from).toBe(julyFy.from);
    expect(julyFy.vatPeriods.at(-1)?.to).toBe(julyFy.to);

    const monthly = packagePeriodBounds({ fiscalYearStartMonth: 7, vatPeriod: 'month' }, '2027');
    expect(monthly.vatPeriods).toHaveLength(12);
    expect(monthly.vatPeriods[0]).toEqual({ period: '2027-07', from: '2027-07-01', to: '2027-07-31' });

    // A year from February: VAT quarters don't fit, so the returns are its twelve months.
    const febFy = packagePeriodBounds({ fiscalYearStartMonth: 2, vatPeriod: 'quarter' }, '2027');
    expect(febFy.vatPeriods.map((v) => v.period)).toEqual(
      ['02', '03', '04', '05', '06', '07', '08', '09', '10', '11', '12']
        .map((m) => `2027-${m}`)
        .concat('2028-01'),
    );
    expect(febFy.subPeriods).not.toContain('2027-Q1');
    expect(febFy.subPeriods).not.toContain('2028-Q1');

    // Fiscal year starts in February: Q1 (Jan-Mar) crosses the Feb 1 boundary and splits cleanly.
    const febCrossing = packagePeriodBounds({ fiscalYearStartMonth: 2, vatPeriod: 'quarter' }, '2027-Q1');
    expect(febCrossing.trialSpans).toEqual([
      { from: '2027-01-01', to: '2027-01-31', suffix: '-2027-01-01_2027-01-31' },
      { from: '2027-02-01', to: '2027-03-31', suffix: '-2027-02-01_2027-03-31' },
    ]);
    expect(febCrossing.vatPeriods.map((v) => v.period)).toEqual(['2027-Q1']);
  });

  it('refuses monthly period keys', () => {
    expect(() => packagePeriodBounds(quarterly, '2027-01')).toThrow();
  });

  it('produces clean ASCII download names and safe ZIP file segments', () => {
    expect(packageFileName({ name: 'Café & Co. B.V.' }, '2027-Q1')).toBe(
      'finance-package-cafe-co-b-v-2027-Q1.zip',
    );
    expect(packageFileName({ name: '!!!' }, '2027')).toBe('finance-package-business-2027.zip');
    expect(sanitizeFileName('../../evil/invoice:1?.pdf')).toBe('invoice_1_.pdf');
    expect(sanitizeFileName('...hidden.jpg')).toBe('hidden.jpg');
    expect(sanitizeFileName('')).toBe('document');
    // Spaces are trimmed before the dots, so a name can't hide behind a space or end in a dot.
    expect(sanitizeFileName(' .env ')).toBe('env');
    expect(sanitizeFileName('invoice. ')).toBe('invoice');
    expect(sanitizeFileName(' . ')).toBe('document');
    expect(sanitizeFileName('CON.pdf')).toBe('_CON.pdf');
  });

  it('gives same-named originals unique paths, also when their ids start alike', () => {
    const same = { folder: 'purchases' as const, day: '2027-01-05', originalName: 'scan.pdf' };
    const paths = packagePaths([
      { ...same, documentId: 'fdc_ABCDEFGH0001' },
      { ...same, documentId: 'fdc_abcdefgh0002' },
      { ...same, documentId: 'fdc_abcdefgh0003' },
      { ...same, documentId: 'fdc_abcdefgh0004' },
    ]);
    expect(new Set(paths.map((p) => p.toLowerCase())).size).toBe(4);
    expect(paths[0]).toBe('originals/purchases/2027-01-05_scan.pdf');
    for (const p of paths) expect(p).toMatch(/^originals\/purchases\/2027-01-05_scan.*\.pdf$/);
  });

  it('caps long entry lists in evidence.csv well under Excel’s 32,767-character cell limit', () => {
    const entries = Array.from({ length: 2_500 }, (_, i) => ({
      entryId: `fen_${String(i + 1).padStart(20, '0')}`,
      entryNumber: i + 1,
      entryDate: '2027-01-15',
      link: 'import' as const,
    }));
    const csv = formatEvidenceCsv([
      {
        plan: {
          documentId: 'fdc_bigimport0001',
          archivePath: 'sha256/aa/bb/a',
          originalName: 'year.xaf',
          mediaType: 'application/xml',
          originalSha256: 'a'.repeat(64),
          originalSize: 100,
          firstSource: 'import',
          receivedAt: '2027-01-15T10:00:00.000Z',
          folder: 'imports',
          day: '2027-01-15',
          packagePath: 'originals/imports/2027-01-15_year.xaf',
          sources: [],
          evidence: { dossiers: [], entries, imports: [], bankStatements: [] },
        },
        packagedSha256: 'a'.repeat(64),
        packagedSize: 100,
        exifStripped: false,
      },
    ]);
    const [, dataLine] = csv.trimEnd().split('\r\n');
    const cells = (dataLine ?? '').split(',');
    for (const cell of cells) expect(cell.length).toBeLessThan(20_000);
    expect(dataLine).toContain('(+2300 more; see manifest.json)');
  });

  it('describes omitted photos generally in English and Dutch, not only as location metadata', () => {
    const en = tServer('en-GB', 'finance.package.omitted.photo_metadata');
    const nl = tServer('nl-NL', 'finance.package.omitted.photo_metadata');
    expect(en).toMatch(/clean copy/i);
    expect(en).not.toMatch(/location/i);
    expect(nl).toMatch(/schone kopie/i);
    expect(nl).not.toMatch(/locatie/i);
  });
});
