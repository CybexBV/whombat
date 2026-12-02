import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { exactMinor, parseXaf, XafError, xafDateProblems, xafMonthEndBalances } from './xaf';

const fixture = readFileSync(new URL('./fixtures/xaf32-opening-two-journals.xaf', import.meta.url), 'utf8');

/** The fixture with one piece of text swapped, which must be there exactly once. */
const changed = (from: string, to: string) => {
  expect(fixture.split(from)).toHaveLength(2);
  return fixture.replace(from, to);
};

const codes = (file: ReturnType<typeof parseXaf>) => file.problems.map((p) => `${p.code} @ ${p.at}`);

describe('an XAF 3.2 audit file', () => {
  const file = parseXaf(fixture);

  it('reads the header and the company', () => {
    expect(file.version).toBe('3.2');
    expect(file.header).toEqual({
      fiscalYear: '2026',
      startDate: '2026-01-01',
      endDate: '2026-12-31',
      currency: 'EUR',
      software: 'Example Books',
      softwareVersion: '1.0',
      created: '2026-03-01',
    });
    expect(file.company).toEqual({
      name: 'Voorbeeld Holding B.V.',
      registrationId: '00099998',
      vatId: 'NL000099998B57',
      address: { street: 'Voorbeeldlaan 10', postcode: '1011 AA', city: 'Amsterdam', country: 'NL' },
    });
  });

  it('reads the chart and the customers and suppliers', () => {
    expect(file.accounts).toHaveLength(8);
    expect(file.accounts[0]).toEqual({
      code: '0100',
      name: 'Inventaris',
      kind: 'balance',
      leadCode: 'BMvaBedInv',
    });
    expect(file.accounts.find((a) => a.code === '8000')?.kind).toBe('profit_loss');
    expect(file.relations).toEqual([
      {
        id: 'D1001',
        name: 'Example Trading B.V.',
        type: 'customer',
        vatId: 'NL000099991B11',
        registrationId: '00099991',
        iban: 'NL02ABNA0123456789',
        country: 'NL',
      },
      {
        id: 'C2001',
        name: 'Acme Supplies B.V.',
        type: 'supplier',
        vatId: 'NL000099995B12',
        registrationId: null,
        iban: 'NL91ABNA0417164300',
        country: 'NL',
      },
    ]);
  });

  it('reads the opening balance and the journals with their lines', () => {
    expect(file.opening?.date).toBe('2026-01-01');
    expect(file.opening?.lines).toContainEqual({ accountCode: '0500', debit: 0, credit: 821000 });
    expect(file.journals.map((j) => [j.id, j.type, j.transactions.length])).toEqual([
      ['70', 'S', 1],
      ['10', 'B', 2],
    ]);
    const sale = file.journals[0]?.transactions[0];
    expect(sale).toMatchObject({
      nr: '2026001',
      date: '2026-01-15',
      periodNumber: 1,
      description: 'Example Trading B.V.',
    });
    expect(sale?.lines[0]).toMatchObject({
      accountCode: '1300',
      debit: 60500,
      credit: 0,
      relationId: 'D1001',
      invoiceRef: 'INV-2026-0001',
      documentRef: 'INV-2026-0001',
    });
    expect(sale?.lines[1]?.vat).toEqual({ code: '1', rate: '21.00', amount: 10500 });
    expect(file.totals).toEqual({ debit: 193600, credit: 193600, lines: 8 });
    expect(file.problems).toEqual([]);
  });

  it('works out each account’s balance at every month end', () => {
    const ends = xafMonthEndBalances(file);
    expect(ends).toHaveLength(12);
    expect(ends[0]).toEqual({
      periodEnd: '2026-01-31',
      balances: {
        '0100': 500000,
        '1100': 321000,
        '1300': 60500,
        '0500': -821000,
        '1520': -10500,
        '8000': -50000,
      },
    });
    expect(ends[1]?.balances).toMatchObject({ '1100': 308900, '4000': 10000, '1510': 2100 });
    expect(ends[11]).toEqual({ periodEnd: '2026-12-31', balances: ends[1]?.balances });
  });
});

describe('an audit file that doesn’t add up', () => {
  it('says when the declared totals differ from the lines', () => {
    const file = parseXaf(changed('<totalDebit>1936.00</totalDebit>', '<totalDebit>1937.00</totalDebit>'));
    expect(codes(file)).toEqual(['balance_mismatch @ transactions totals']);
    expect(file.problems[0]?.blocking).toBe(true);
  });

  it('reads the invoices still open on the opening day from its subledger', () => {
    expect(parseXaf(fixture).opening).toMatchObject({ hasItems: false, items: [] });
    const subledger = `<obSubledgers><obSubledger><sbType>CS</sbType>
      <sbLine><nr>1</nr><obLineNr>3</obLineNr><amnt>1000.00</amnt><amntTp>D</amntTp><custSupID>D1001</custSupID>
        <invRef>INV-2025-0099</invRef><invPurSalTp>S</invPurSalTp><invDt>2025-12-15</invDt><invDueDt>2026-01-14</invDueDt></sbLine>
      <sbLine><nr>2</nr><amnt>210.00</amnt><amntTp>D</amntTp><custSupID>D1001</custSupID><invRef>INV-2025-0100</invRef></sbLine>
    </obSubledger></obSubledgers>
    </openingBalance>`;
    const withItems = parseXaf(changed('    </openingBalance>', subledger));
    expect(withItems.problems).toEqual([]);
    expect(withItems.opening?.hasItems).toBe(true);
    expect(withItems.opening?.items).toEqual([
      {
        accountCode: '1300',
        relationId: 'D1001',
        invoiceRef: 'INV-2025-0099',
        invoiceDate: '2025-12-15',
        dueDate: '2026-01-14',
        side: 'sales',
        amount: 100000,
      },
      {
        accountCode: null,
        relationId: 'D1001',
        invoiceRef: 'INV-2025-0100',
        invoiceDate: null,
        dueDate: null,
        side: null,
        amount: 21000,
      },
    ]);
  });

  it('says which transaction doesn’t balance', () => {
    const file = parseXaf(
      changed('<desc>Btw 21%</desc><amnt>105.00</amnt>', '<desc>Btw 21%</desc><amnt>104.00</amnt>'),
    );
    expect(codes(file)).toEqual([
      'unbalanced @ journal 70 transaction 2026001',
      'balance_mismatch @ transactions totals',
    ]);
  });

  it('says when the line count differs, or the opening balance doesn’t balance', () => {
    expect(codes(parseXaf(changed('<linesCount>8</linesCount>', '<linesCount>9</linesCount>')))).toEqual([
      'balance_mismatch @ transactions line count',
    ]);
    const opening = parseXaf(
      changed('<accID>0500</accID><amnt>8210.00</amnt>', '<accID>0500</accID><amnt>8200.00</amnt>'),
    );
    expect(codes(opening)).toEqual([
      'unbalanced @ opening balance',
      'balance_mismatch @ opening balance totals',
    ]);
  });

  it('says when a line is on an account the chart doesn’t have, or its amount can’t be read', () => {
    expect(
      codes(parseXaf(changed('<nr>1</nr><accID>4000</accID>', '<nr>1</nr><accID>9999</accID>'))),
    ).toEqual(['unknown_account @ account 9999']);
    const unreadable = parseXaf(changed('<amnt>121.00</amnt>', '<amnt>1.21,00</amnt>'));
    expect(codes(unreadable)).toContain('unreadable @ journal 10 transaction 2026011');
    expect(codes(unreadable)).toContain('unbalanced @ journal 10 transaction 2026011');
  });
});

describe('older audit files', () => {
  it('reads 3.1 with debit and credit apart and the relations under the root', () => {
    const file = parseXaf(`<?xml version="1.0" encoding="ISO-8859-1"?>
      <auditfile xmlns="http://www.auditfiles.nl/XAF/3.1">
        <header><fiscalYear>2025</fiscalYear><startDate>2025-01-01</startDate><endDate>2025-12-31</endDate>
          <curCode>EUR</curCode></header>
        <customersSuppliers><customerSupplier><custSupID>1</custSupID><custSupName>Acme Supplies B.V.</custSupName>
          <custSupTp>B</custSupTp></customerSupplier></customersSuppliers>
        <company><companyName>Voorbeeld Holding B.V.</companyName>
          <transactions><journal><jrnID>M</jrnID><jrnTp>M</jrnTp>
            <transaction><nr>1</nr><trDt>2025-06-30</trDt>
              <trLine><accID>4000</accID><debitAmount>10.00</debitAmount></trLine>
              <trLine><accID>1100</accID><creditAmount>10.00</creditAmount></trLine>
            </transaction></journal></transactions>
        </company>
      </auditfile>`);
    expect(file.version).toBe('3.1');
    expect(file.relations).toMatchObject([{ id: '1', type: 'both' }]);
    expect(file.journals[0]?.transactions[0]?.lines.map((l) => [l.accountCode, l.debit, l.credit])).toEqual([
      ['4000', 1000, 0],
      ['1100', 0, 1000],
    ]);
    // No chart in the file: no line is on an unknown account.
    expect(file.problems).toEqual([]);
    expect(xafMonthEndBalances(file)[5]?.balances).toEqual({ '4000': 1000, '1100': -1000 });
  });

  it('refuses what isn’t an audit file', () => {
    const code = (input: string) => {
      try {
        parseXaf(input);
      } catch (error) {
        return error instanceof XafError ? error.code : 'other';
      }
      return null;
    };
    expect(code('<Invoice/>')).toBe('not_xaf');
    expect(code('<!DOCTYPE auditfile><auditfile/>')).toBe('doctype');
    expect(code('<auditfile><header></auditfile>')).toBe('malformed');
  });

  it('says what the header lacks', () => {
    const file = parseXaf('<auditfile><company><companyName>X</companyName></company></auditfile>');
    expect(codes(file)).toEqual([
      'missing_field @ header',
      'missing_field @ header dates',
      'missing_field @ header currency',
    ]);
    expect(file.problems.map((p) => p.blocking)).toEqual([true, true, false]);
  });
});

describe('an audit file’s amounts, currency and references, exactly', () => {
  it('refuses an amount with more decimals than its currency, and takes zeros past them', () => {
    expect(exactMinor('100.0000', 2)).toBe(10000);
    expect(exactMinor('100.005', 2)).toBeNull();
    expect(exactMinor('1500.5', 0)).toBeNull();
    const file = parseXaf(
      changed(
        '<nr>2</nr><accID>1100</accID><amnt>2000.00</amnt>',
        '<nr>2</nr><accID>1100</accID><amnt>2000.004</amnt>',
      ),
    );
    expect(codes(file)).toContain('unreadable @ opening line 2');
  });

  it('counts a declared total it can’t read exactly as differing', () => {
    const file = parseXaf(changed('<totalDebit>1936.00</totalDebit>', '<totalDebit>1936.001</totalDebit>'));
    expect(codes(file)).toEqual(['balance_mismatch @ transactions totals']);
  });

  it('refuses a currency whose decimals it doesn’t know', () => {
    const file = parseXaf(changed('<curCode>EUR</curCode>', '<curCode>CLF</curCode>'));
    expect(file.problems).toContainEqual({
      code: 'other_currency',
      at: 'header currency CLF',
      blocking: true,
    });
  });

  it('refuses an open item that points to an opening line the file doesn’t have', () => {
    const subledger = `<obSubledgers><obSubledger><sbType>CS</sbType>
      <sbLine><nr>1</nr><obLineNr>9</obLineNr><amnt>1000.00</amnt><amntTp>D</amntTp><custSupID>D1001</custSupID>
        <invRef>INV-2025-0099</invRef><invPurSalTp>S</invPurSalTp></sbLine>
    </obSubledger></obSubledgers>
    </openingBalance>`;
    const file = parseXaf(changed('    </openingBalance>', subledger));
    expect(file.problems).toEqual([
      { code: 'missing_field', at: 'open item 1 opening line 9', blocking: true },
    ]);
    expect(file.opening?.items).toEqual([]);
  });

  it('says which transaction has a line without a day, or a day after the year', () => {
    expect(xafDateProblems(parseXaf(fixture))).toEqual([]);
    const undated = parseXaf(
      changed('<trDt>2026-02-10</trDt>', '<trDt>2026-02-31</trDt>').replace(
        '<effDate>2026-02-10</effDate>',
        '',
      ),
    );
    expect(xafDateProblems(undated).map((p) => [p.code, p.at])).toEqual([
      ['missing_field', 'journal 10 transaction 2026011 date'],
    ]);
    const outside = parseXaf(fixture.replaceAll('2026-02-10', '2027-02-10'));
    expect(xafDateProblems(outside).map((p) => [p.code, p.at])).toEqual([
      ['balance_mismatch', 'journal 10 transaction 2026011 date'],
    ]);
    // A line before the year is in every month end's balance.
    expect(xafDateProblems(parseXaf(fixture.replaceAll('2026-02-10', '2025-12-10')))).toEqual([]);
  });
});

describe('a value an audit file gives but that can’t be read', () => {
  const unreadable = (from: string, to: string) => {
    const file = parseXaf(changed(from, to));
    return {
      file,
      said: file.problems.filter((p) => p.code === 'unreadable' && p.blocking).map((p) => p.at),
    };
  };

  it('refuses an opening date it can’t read, never taking the first day for it', () => {
    const { file, said } = unreadable(
      '<opBalDate>2026-01-01</opBalDate>',
      '<opBalDate>2026-03-1</opBalDate>',
    );
    expect(said).toEqual(['opening date']);
    expect(file.opening?.date).toBeNull();
    // Left out, the opening is on the first day, as before.
    expect(parseXaf(changed('<opBalDate>2026-01-01</opBalDate>', '')).problems).toEqual([]);
  });

  it('refuses a currency it can’t read, never reading the file in euros', () => {
    const { file, said } = unreadable('<curCode>EUR</curCode>', '<curCode>EURO</curCode>');
    expect(said).toEqual(['header currency']);
    expect(file.header.currency).toBeNull();
  });

  it('refuses a currency given empty: only one left out is taken in euros', () => {
    for (const blank of ['<curCode/>', '<curCode></curCode>', '<curCode> </curCode>']) {
      const { file, said } = unreadable('<curCode>EUR</curCode>', blank);
      expect(said, blank).toEqual(['header currency']);
      expect(file.header.currency, blank).toBeNull();
      expect(codes(file), blank).not.toContain('missing_field @ header currency');
    }
    // Left out, the file is in euros, said but not refused.
    const without = parseXaf(changed('<curCode>EUR</curCode>', ''));
    expect(without.problems).toEqual([{ code: 'missing_field', at: 'header currency', blocking: false }]);
  });

  it('refuses a header day it can’t read', () => {
    expect(unreadable('<startDate>2026-01-01</startDate>', '<startDate>2026-1-1</startDate>').said).toEqual([
      'header start date',
    ]);
  });

  it('reads the whole day it gives: one followed by anything but a time or a zone isn’t a day', () => {
    const { file, said } = unreadable(
      '<opBalDate>2026-01-01</opBalDate>',
      '<opBalDate>2026-01-01broken</opBalDate>',
    );
    expect(said).toEqual(['opening date']);
    expect(file.opening?.date).toBeNull();
    for (const [field, text] of [
      ['startDate', '2026-01-01 extra'],
      ['endDate', '2026-12-31x'],
      ['trDt', '2026-01-15T25:00:00'],
    ] as const) {
      const from =
        field === 'trDt'
          ? '<trDt>2026-01-15</trDt>'
          : `<${field}>${field === 'startDate' ? '2026-01-01' : '2026-12-31'}</${field}>`;
      expect(unreadable(from, from.replace(/>[^<]+</, `>${text}<`)).said, field).toHaveLength(1);
    }
    // The forms an xsd:date or a date-time takes are the day they start with.
    for (const text of [
      '2026-01-01Z',
      '2026-01-01+01:00',
      '2026-01-01T00:00:00',
      '2026-01-01T00:00:00.000Z',
    ]) {
      const read = parseXaf(changed('<opBalDate>2026-01-01</opBalDate>', `<opBalDate>${text}</opBalDate>`));
      expect(read.problems, text).toEqual([]);
      expect(read.opening?.date, text).toBe('2026-01-01');
    }
  });

  it('refuses an empty day it gives where a day is used, never reading it as one left out', () => {
    for (const empty of ['<opBalDate></opBalDate>', '<opBalDate/>', '<opBalDate> </opBalDate>']) {
      const { file, said } = unreadable('<opBalDate>2026-01-01</opBalDate>', empty);
      expect(said, empty).toEqual(['opening date']);
      expect(file.opening?.date, empty).toBeNull();
    }
    expect(unreadable('<startDate>2026-01-01</startDate>', '<startDate/>').said).toEqual([
      'header start date',
    ]);
    expect(unreadable('<trDt>2026-01-15</trDt>', '<trDt></trDt>').said).toEqual([
      'journal 70 transaction 2026001 date',
    ]);
    // An empty line day isn't the transaction's.
    const { file, said } = unreadable(
      '<nr>1</nr><accID>1300</accID><docRef>INV-2026-0001</docRef><effDate>2026-01-15</effDate>',
      '<nr>1</nr><accID>1300</accID><docRef>INV-2026-0001</docRef><effDate></effDate>',
    );
    expect(said).toEqual(['journal 70 transaction 2026001 line 1 date']);
    expect(file.journals.flatMap((j) => j.transactions)[0]?.lines[0]?.date).toBeNull();
  });

  it('takes a time zone of at most ±14:00', () => {
    for (const text of ['2026-01-01+14:00', '2026-01-01-14:00', '2026-01-01T23:59:59+13:59']) {
      const read = parseXaf(changed('<opBalDate>2026-01-01</opBalDate>', `<opBalDate>${text}</opBalDate>`));
      expect(read.problems, text).toEqual([]);
      expect(read.opening?.date, text).toBe('2026-01-01');
    }
    for (const text of ['2026-01-01+14:59', '2026-01-01-14:01', '2026-01-01T00:00:00+15:00']) {
      const { file, said } = unreadable(
        '<opBalDate>2026-01-01</opBalDate>',
        `<opBalDate>${text}</opBalDate>`,
      );
      expect(said, text).toEqual(['opening date']);
      expect(file.opening?.date, text).toBeNull();
    }
    // A day nothing reads stays unread, never refused.
    const created = parseXaf(
      changed('<dateCreated>2026-03-01</dateCreated>', '<dateCreated>2026-03-01+14:59</dateCreated>'),
    );
    expect(created.problems).toEqual([]);
    expect(created.header.created).toBeNull();
  });

  it('refuses header days that run backwards, whichever import reads the file', () => {
    const file = parseXaf(changed('<endDate>2026-12-31</endDate>', '<endDate>2025-12-31</endDate>'));
    expect(codes(file)).toContain('unreadable @ header dates');
    expect(file.problems.find((p) => p.at === 'header dates')?.blocking).toBe(true);
  });

  it('leaves a day nothing reads as it is: unread, never refused', () => {
    const file = parseXaf(
      changed('<dateCreated>2026-03-01</dateCreated>', '<dateCreated>2026-03-01x</dateCreated>'),
    );
    expect(file.problems).toEqual([]);
    expect(file.header.created).toBeNull();
  });

  it('refuses a line’s day it can’t read, never taking its transaction’s day for it', () => {
    const { file, said } = unreadable(
      '<nr>1</nr><accID>1300</accID><docRef>INV-2026-0001</docRef><effDate>2026-01-15</effDate>',
      '<nr>1</nr><accID>1300</accID><docRef>INV-2026-0001</docRef><effDate>15-01-2026</effDate>',
    );
    expect(said).toEqual(['journal 70 transaction 2026001 line 1 date']);
    expect(file.journals.flatMap((j) => j.transactions)[0]?.lines[0]?.date).toBeNull();
  });

  it('refuses a transaction’s day it can’t read', () => {
    expect(unreadable('<trDt>2026-01-15</trDt>', '<trDt>2026-01-32</trDt>').said).toEqual([
      'journal 70 transaction 2026001 date',
    ]);
  });

  it('refuses a debit or credit side it can’t read, never reading the amount’s sign for it', () => {
    const { said } = unreadable(
      '<desc>Advies januari</desc><amnt>500.00</amnt><amntTp>C</amntTp>',
      '<desc>Advies januari</desc><amnt>500.00</amnt><amntTp>K</amntTp>',
    );
    expect(said).toEqual(['journal 70 transaction 2026001']);
  });

  it('refuses an account kind it can’t read, never guessing it from the balance', () => {
    expect(
      unreadable('<accDesc>Omzet</accDesc><accTp>P</accTp>', '<accDesc>Omzet</accDesc><accTp>X</accTp>').said,
    ).toEqual(['account 8000 type']);
  });

  it('refuses an open item’s kind it can’t read, never guessing who owes whom', () => {
    const subledger = `<obSubledgers><obSubledger><sbType>CS</sbType>
      <sbLine><nr>1</nr><obLineNr>3</obLineNr><amnt>1210.00</amnt><amntTp>D</amntTp><custSupID>D1001</custSupID>
        <invRef>INV-2025-0099</invRef><invPurSalTp>V</invPurSalTp></sbLine>
    </obSubledger></obSubledgers>
    </openingBalance>`;
    const { file, said } = unreadable('    </openingBalance>', subledger);
    expect(said).toEqual(['open item 1 side']);
    expect(file.opening?.items).toEqual([]);
  });

  it('counts a declared line count it can’t read as differing', () => {
    const file = parseXaf(changed('<linesCount>8</linesCount>', '<linesCount>8 lines</linesCount>'));
    expect(codes(file)).toEqual(['balance_mismatch @ transactions line count']);
  });
});
