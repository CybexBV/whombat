import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseXaf } from '../formats/xaf';
import { openingFromXaf } from './opening';
import { REFERENCE_CODE_MAX, referenceBalances, referenceCodeFits } from './reference-balances';

/** The made-up audit file of January and February with an opening balance on 1 January, its opening on `day`. */
const openingOn = (day: string) =>
  readFileSync(new URL('../formats/fixtures/xaf32-opening-two-journals.xaf', import.meta.url))
    .toString('utf8')
    .replace('<opBalDate>2026-01-01', `<opBalDate>${day}`);

/**
 * A made-up audit file for January to March: €100 debited to the bank and credited to a sales account whose code
 * Whombat's own chart can't take.
 */
function salesXaf(
  salesCode = '70/01',
  header = '<startDate>2026-01-01</startDate><endDate>2026-03-31</endDate>',
) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<auditfile xmlns="http://www.auditfiles.nl/XAF/3.2">
  <header>
    <fiscalYear>2026</fiscalYear>${header}<curCode>EUR</curCode><dateCreated>2026-04-01</dateCreated>
    <softwareDesc>Example Books</softwareDesc><softwareVersion>1.0</softwareVersion>
  </header>
  <company>
    <companyIdent>00099998</companyIdent><companyName>Voorbeeld Holding B.V.</companyName>
    <taxRegistrationCountry>NL</taxRegistrationCountry><taxRegIdent>NL000099998B57</taxRegIdent>
    <generalLedger>
      <ledgerAccount><accID>1100</accID><accDesc>Bank</accDesc><accTp>B</accTp></ledgerAccount>
      <ledgerAccount><accID>${salesCode}</accID><accDesc>Omzet advies</accDesc><accTp>P</accTp></ledgerAccount>
    </generalLedger>
    <transactions>
      <linesCount>2</linesCount><totalDebit>100.00</totalDebit><totalCredit>100.00</totalCredit>
      <journal>
        <jrnID>70</jrnID><desc>Verkoop</desc><jrnTp>S</jrnTp>
        <transaction>
          <nr>1</nr><desc>Advies</desc><periodNumber>1</periodNumber><trDt>2026-01-15</trDt>
          <trLine><nr>1</nr><accID>1100</accID><effDate>2026-01-15</effDate><amnt>100.00</amnt><amntTp>D</amntTp></trLine>
          <trLine><nr>2</nr><accID>${salesCode}</accID><effDate>2026-01-15</effDate><amnt>100.00</amnt><amntTp>C</amntTp></trLine>
        </transaction>
      </journal>
    </transactions>
  </company>
</auditfile>`;
}

describe('the accountant’s month-end balances an audit file gives', () => {
  it('keeps every account the file has a balance on, under the very code the file gives it', () => {
    const read = referenceBalances(parseXaf(salesXaf()));
    expect(read.problems).toEqual([]);
    expect(read.span).toEqual({ from: '2026-01-01', to: '2026-03-31' });
    expect(read.rows.map((r) => [r.periodEnd, r.accountCode, r.balance])).toEqual([
      ['2026-01-31', '1100', 10000],
      ['2026-01-31', '70/01', -10000],
      ['2026-02-28', '1100', 10000],
      ['2026-02-28', '70/01', -10000],
      ['2026-03-31', '1100', 10000],
      ['2026-03-31', '70/01', -10000],
    ]);
    expect(read.rows[1]?.accountName).toBe('Omzet advies');
  });

  it('never makes two accounts one by cutting their codes short', () => {
    const long = `8000-${'A'.repeat(20)}`;
    const read = referenceBalances(parseXaf(salesXaf(long)));
    expect(read.problems).toEqual([]);
    expect(read.rows.map((r) => r.accountCode)).toContain(long);
  });

  it('refuses, as one problem per account, a code the comparison can’t name an account by', () => {
    const tooLong = `7${'0'.repeat(REFERENCE_CODE_MAX)}`;
    expect(referenceCodeFits(tooLong)).toBe(false);
    expect(referenceCodeFits('70/01')).toBe(true);
    expect(referenceCodeFits('70\u000101')).toBe(false);
    const read = referenceBalances(parseXaf(salesXaf(tooLong)));
    expect(read.problems).toEqual([
      { code: 'unreadable', at: `account ${tooLong}`.slice(0, 80), blocking: true },
    ]);
  });

  it('gives only the month ends the file covers, and says the month it ends inside', () => {
    const days = (to: string) => `<startDate>2026-01-01</startDate><endDate>${to}</endDate>`;
    const mid = referenceBalances(parseXaf(salesXaf('70/01', days('2026-03-15'))));
    expect([...new Set(mid.rows.map((r) => r.periodEnd))]).toEqual(['2026-01-31', '2026-02-28']);
    expect(mid.span).toEqual({ from: '2026-01-01', to: '2026-03-15' });
    expect(mid.problems).toEqual([{ code: 'missing_field', at: 'month end 2026-03-31', blocking: false }]);
    // Every row lies inside the days its import clears first.
    expect(mid.rows.every((r) => r.periodEnd >= '2026-01-01' && r.periodEnd <= '2026-03-15')).toBe(true);

    const whole = referenceBalances(parseXaf(salesXaf('70/01', days('2026-03-31'))));
    expect([...new Set(whole.rows.map((r) => r.periodEnd))]).toEqual([
      '2026-01-31',
      '2026-02-28',
      '2026-03-31',
    ]);
    expect(whole.problems).toEqual([]);
  });

  it('refuses a file that covers no month end', () => {
    const read = referenceBalances(
      parseXaf(salesXaf('70/01', '<startDate>2026-01-01</startDate><endDate>2026-01-30</endDate>')),
    );
    expect(read.rows).toEqual([]);
    expect(read.span).toBeNull();
    expect(read.problems).toContainEqual({ code: 'missing_field', at: 'month end', blocking: true });
  });

  it('refuses a file whose header doesn’t give the year it replaces, however its lines are dated', () => {
    const read = referenceBalances(parseXaf(salesXaf('70/01', '<startDate>2026-01-01</startDate>')));
    expect(read.span).toBeNull();
    expect(read.problems).toContainEqual({ code: 'missing_field', at: 'header dates', blocking: true });
  });

  it('refuses header days that run backwards for its figures and for the books, once each', () => {
    const file = parseXaf(openingOn('2026-01-01').replace('<endDate>2026-12-31', '<endDate>2025-12-31'));
    const refused = { code: 'unreadable', at: 'header dates', blocking: true };
    const read = referenceBalances(file);
    expect(read.span).toBeNull();
    expect(read.problems.filter((p) => p.at === 'header dates')).toEqual([refused]);
    // The books would take the opening as it fits; the header refuses them all the same.
    expect(openingFromXaf(file).problems).toContainEqual(refused);
  });

  it('refuses an opening balance dated after the first day the file covers, for its figures and for the books', () => {
    const later = parseXaf(openingOn('2026-03-01'));
    const refused = { code: 'opening_date', at: 'opening 2026-03-01 after 2026-01-01', blocking: true };
    expect(referenceBalances(later).problems).toContainEqual(refused);
    expect(openingFromXaf(later).problems).toContainEqual(refused);
    // On the first day, or on the last day before it (as some packages write it), it is the balance the year starts with.
    for (const day of ['2026-01-01', '2025-12-31']) {
      const read = referenceBalances(parseXaf(openingOn(day)));
      expect(read.problems, day).toEqual([]);
      expect(read.rows.find((r) => r.periodEnd === '2026-01-31' && r.accountCode === '1100')?.balance).toBe(
        321000,
      );
    }
  });

  it('refuses an opening date it can’t read, for its figures and for the books, rather than take the first day', () => {
    const unreadable = parseXaf(openingOn('2026-03-1'));
    const refused = { code: 'unreadable', at: 'opening date', blocking: true };
    expect(referenceBalances(unreadable).problems).toContainEqual(refused);
    const books = openingFromXaf(unreadable);
    expect(books.problems).toContainEqual(refused);
    // Its day stays unknown: nothing stands in for it.
    expect(unreadable.opening?.date).toBeNull();
  });
});
