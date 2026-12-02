import { describe, expect, it } from 'vitest';
import {
  agoParts,
  boxAmount,
  day,
  dayShort,
  exactTotal,
  fileSize,
  ibanGroups,
  money,
  monthName,
  monthOnly,
  monthShort,
  periodName,
  wholeEuros,
} from './format';
import { readingWords, today } from './parts';

describe('Finance formatters', () => {
  it('writes cents as euros in each language, a minus as the minus sign', () => {
    expect(money(139150, 'EUR', 'en-GB')).toBe('€1,391.50');
    expect(money(139150, 'EUR', 'nl-NL')).toContain('1.391,50');
    expect(money(-24200, 'EUR', 'en-GB')).toContain('−');
    expect(money(-24200, 'EUR', 'en-GB')).toContain('242.00');
    expect(money(5000, null, 'en-GB')).toBe('€50.00');
  });

  it('keeps a foreign currency’s code, held to its amount', () => {
    expect(money(12345, 'GBP', 'en-GB')).toBe('GBP\u00a0123.45');
    expect(money(-12345, 'GBP', 'en-GB')).toBe('−GBP\u00a0123.45');
  });

  it('writes a currency with its own decimals: none in yen, three in dinars', () => {
    expect(money(1500, 'JPY', 'en-GB')).toBe('JPY\u00a01,500');
    expect(money(1234567, 'KWD', 'nl-NL')).toContain('1.234,567');
    expect(money(150000, 'CHF', 'en-GB')).toContain('1,500.00');
  });

  it('writes a large amount to its last cent, and adds up only while the sum is exact', () => {
    // As a float 9007199254740991 cents would read …409.90.
    expect(money(Number.MAX_SAFE_INTEGER, 'EUR', 'en-GB')).toBe('€90,071,992,547,409.91');
    expect(money(-Number.MAX_SAFE_INTEGER, 'USD', 'en-GB')).toBe('−$90,071,992,547,409.91');
    expect(wholeEuros(Number.MAX_SAFE_INTEGER, 'en-GB')).toBe('€9,007,199,254,740,991');
    expect(exactTotal([Number.MAX_SAFE_INTEGER, -1])).toBe(Number.MAX_SAFE_INTEGER - 1);
    expect(exactTotal([Number.MAX_SAFE_INTEGER, 1])).toBeNull();
  });

  it('writes the VAT return’s whole euros without decimals', () => {
    expect(wholeEuros(12600, 'en-GB')).toBe('€12,600');
  });

  it('writes a compared box in whole euros, and a few cents as cents', () => {
    expect(boxAmount(1260000, 'en-GB')).toBe('€12,600');
    expect(boxAmount(50, 'en-GB')).toBe('€0.50');
    expect(boxAmount(-3, 'en-GB')).toBe('−€0.03');
  });

  it('writes calendar dates without moving them across a time zone', () => {
    expect(day('2027-04-09', 'en-GB')).toBe('9 Apr 2027');
    expect(day('2027-04-09T23:30:00.000Z', 'en-GB')).toBe('9 Apr 2027');
    expect(dayShort('2027-04-09', 'en-GB')).toBe('9 Apr');
    expect(monthName('2027-04', 'en-GB')).toBe('April 2027');
    expect(monthOnly('2027-03', 'en-GB')).toBe('March');
    expect(monthShort('2027-01', 'en-GB')).toBe('Jan');
    expect(day('not a date', 'en-GB')).toBe('not a date');
  });

  it('names a month, a quarter and a year', () => {
    const quarter = (n: number, year: string) => `Q${n} ${year}`;
    expect(periodName('2027-Q1', 'en-GB', quarter)).toBe('Q1 2027');
    expect(periodName('2027-04', 'en-GB', quarter)).toBe('April 2027');
    expect(periodName('2027', 'en-GB', quarter)).toBe('2027');
  });

  it('prints an IBAN in groups of four', () => {
    expect(ibanGroups('NL91ABNA0417164300')).toBe('NL91 ABNA 0417 1643 00');
    expect(ibanGroups('NL02 RABO 0123456789')).toBe('NL02 RABO 0123 4567 89');
  });

  it('says how long ago in minutes or hours, and nothing past a day', () => {
    const now = Date.parse('2027-04-10T12:00:00Z');
    expect(agoParts('2027-04-10T11:59:40Z', now)).toEqual({ unit: 'now', n: 0 });
    expect(agoParts('2027-04-10T11:50:00Z', now)).toEqual({ unit: 'min', n: 10 });
    expect(agoParts('2027-04-10T09:00:00Z', now)).toEqual({ unit: 'hour', n: 3 });
    expect(agoParts('2027-04-08T09:00:00Z', now)).toBeNull();
    expect(agoParts('later', now)).toBeNull();
  });

  it('writes a file’s size', () => {
    expect(fileSize(512, 'en-GB')).toBe('512 B');
    expect(fileSize(14 * 1024, 'en-GB')).toBe('14 KB');
    expect(fileSize(3 * 1024 * 1024, 'en-GB')).toContain('MB');
  });
});

describe('how far Finance got reading older mail', () => {
  const fmt = {
    t: (key: string, vars?: Record<string, string>) => `${key}${vars?.date ? `:${vars.date}` : ''}`,
    day: (date: string) => date,
  };

  it('names the day of the oldest mail it reached, in this device’s own day', () => {
    const at = '2026-03-14T10:00:00.000Z';
    expect(readingWords({ reachedAt: at }, fmt)).toBe(`fin.mail.readingAt:${today(new Date(at))}`);
  });

  it('says only that it is reading before the first page', () => {
    expect(readingWords({ reachedAt: null }, fmt)).toBe('fin.mail.reading');
    expect(readingWords({ reachedAt: 'not a time' }, fmt)).toBe('fin.mail.reading');
  });
});
