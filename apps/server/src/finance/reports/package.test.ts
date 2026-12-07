import { FinancePackageOmission } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { tServer } from '../../i18n/catalog';
import { readZipEntries } from '../../test/zip';
import { packageFileName, packagePeriodBounds } from './package';
import { formatEvidenceCsv, packagePaths, sanitizeFileName } from './package-originals';
import { streamZip, utf8Source } from './zip-stream';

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

  it('covers a yearly VAT return’s calendar year when asked, across the fiscal year’s first day', () => {
    const mayYearly = { fiscalYearStartMonth: 5, vatPeriod: 'year' } as const;
    const vat = packagePeriodBounds(mayYearly, '2027', true);
    expect(vat.periodKind).toBe('year');
    expect([vat.from, vat.to]).toEqual(['2027-01-01', '2027-12-31']);
    expect(vat.vatPeriods.map((v) => v.period)).toEqual(['2027']);
    expect(vat.trialSpans.map((s) => [s.from, s.to])).toEqual([
      ['2027-01-01', '2027-04-30'],
      ['2027-05-01', '2027-12-31'],
    ]);
    // Without it, the same key is still the fiscal year.
    expect(packagePeriodBounds(mayYearly, '2027').from).toBe('2027-05-01');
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

  it('keeps every ZIP path segment within 255 UTF-8 bytes, with its date, extension and suffix, cut between characters', async () => {
    const bytes = (text: string) => Buffer.byteLength(text, 'utf8');
    const cjk = `${'請求書'.repeat(30)}.pdf`; // 90 characters of 3 bytes each
    const emoji = `${'🧾'.repeat(80)}.jpeg`; // characters of two UTF-16 units and 4 bytes
    const long = `${'a'.repeat(300)}.pdf`;
    const day = '2027-01-05';
    const plans = [cjk, cjk, cjk, emoji, emoji, long].map((originalName, i) => ({
      folder: 'purchases' as const,
      day,
      originalName,
      documentId: `fdc_abcdefgh000${i}`,
    }));
    const paths = packagePaths(plans);
    expect(new Set(paths.map((p) => p.toLowerCase())).size).toBe(paths.length);
    for (const path of paths) {
      const name = path.split('/').at(-1) ?? '';
      expect(bytes(name), name).toBeLessThanOrEqual(255);
      expect(name.startsWith(`${day}_`)).toBe(true);
      // No character cut in half: the name reads back the same from its bytes.
      expect(Buffer.from(name, 'utf8').toString('utf8')).toBe(name);
      expect(name).not.toContain('\ufffd');
    }
    expect(paths[0]).toMatch(/^originals\/purchases\/2027-01-05_[請求書]+\.pdf$/);
    expect(paths[1]).toMatch(/_abcdefgh\.pdf$/);
    expect(paths[2]).toMatch(/_abcdefgh-2\.pdf$/);
    expect(paths[3]).toMatch(/^originals\/purchases\/2027-01-05_(🧾)+\.jpeg$/);
    expect(paths[5]).toMatch(/^originals\/purchases\/2027-01-05_a+\.pdf$/);

    // An independent reader takes the names back from the ZIP as they were written.
    const chunks: Buffer[] = [];
    for await (const chunk of streamZip(
      (async function* () {
        for (const path of paths) yield { name: path, data: utf8Source('x') };
      })(),
      { now: new Date('2027-02-01T10:00:00Z'), timeZone: 'UTC' },
    ))
      chunks.push(Buffer.from(chunk));
    expect([...readZipEntries(Buffer.concat(chunks)).keys()]).toEqual(paths);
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

  it('says why any file is left out in English and Dutch', () => {
    for (const reason of FinancePackageOmission.shape.reason.options) {
      const key = `finance.package.omitted.${reason}` as const;
      const en = tServer('en-GB', key);
      expect(en, reason).not.toBe(key);
      expect(tServer('nl-NL', key), reason).not.toBe(en);
    }
  });
});
