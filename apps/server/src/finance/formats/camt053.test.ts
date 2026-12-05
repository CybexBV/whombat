import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CamtError, lineKey, momentOf, movementKey, ownReference, parseCamt053 } from './camt053';

const fixture = readFileSync(new URL('./fixtures/camt053-two-statements.xml', import.meta.url), 'utf8');

/** A one-statement camt.053.001.02 file: status as text, the debtor's name straight under `Dbtr`. */
const v02 = (closing: string, entries: string) => `<?xml version="1.0"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02"><BkToCstmrStmt>
  <GrpHdr><MsgId>M-1</MsgId></GrpHdr>
  <Stmt><Id>S-1</Id><Acct><Id><IBAN>NL91ABNA0417164300</IBAN></Id></Acct>
    <Bal><Tp><CdOrPrtry><Cd>OPBD</Cd></CdOrPrtry></Tp><Amt Ccy="EUR">10.00</Amt><CdtDbtInd>DBIT</CdtDbtInd><Dt><Dt>2026-11-30</Dt></Dt></Bal>
    <Bal><Tp><CdOrPrtry><Cd>CLBD</Cd></CdOrPrtry></Tp><Amt Ccy="EUR">${closing}</Amt><CdtDbtInd>CRDT</CdtDbtInd><Dt><Dt>2026-12-01</Dt></Dt></Bal>
    ${entries}
  </Stmt>
</BkToCstmrStmt></Document>`;

const received = `<Ntry><Amt Ccy="EUR">121.00</Amt><CdtDbtInd>CRDT</CdtDbtInd><Sts>BOOK</Sts>
  <BookgDt><Dt>2026-12-01</Dt></BookgDt><ValDt><Dt>2026-12-01</Dt></ValDt>
  <NtryDtls><TxDtls><Refs><EndToEndId>E2E-9</EndToEndId></Refs>
    <RltdPties><Dbtr><Nm>Example Trading B.V.</Nm></Dbtr><DbtrAcct><Id><IBAN>NL02ABNA0123456789</IBAN></Id></DbtrAcct>
      <Cdtr><Nm>Voorbeeld Holding B.V.</Nm></Cdtr></RltdPties>
    <RmtInf><Ustrd>INV-2026-0100</Ustrd></RmtInf></TxDtls></NtryDtls></Ntry>`;

describe('a camt.053 file with two statements', () => {
  const file = parseCamt053(fixture);
  const [first, second] = file.statements;

  it('reads each statement with its account, period and balances', () => {
    expect(file.messageId).toBe('STMT-20261203-001');
    expect(file.statements).toHaveLength(2);
    expect(first).toMatchObject({
      statementRef: 'STMT-20261202',
      sequence: '336',
      iban: 'NL20INGB0001234567',
      currency: 'EUR',
      fromDate: '2026-12-02',
      toDate: '2026-12-02',
      openingBalance: 100000,
      closingBalance: 17350,
      balanced: true,
      skipped: 1,
    });
    expect(second).toMatchObject({
      iban: 'NL20INGB0001234567',
      fromDate: '2026-12-02',
      toDate: '2026-12-03',
      openingBalance: 17350,
      closingBalance: 36790,
      balanced: true,
      skipped: 0,
    });
  });

  it('signs each booked line and names who paid or was paid', () => {
    expect(first?.entries.map((e) => e.amount)).toEqual([-142800, 60500, -350]);
    expect(first?.entries[0]).toMatchObject({
      currency: 'EUR',
      bookingDate: '2026-12-02',
      valueDate: '2026-12-02',
      counterpartyName: 'Acme Supplies B.V.',
      counterpartyIban: 'NL91ABNA0417164300',
      description: 'INV-2026-0042 Voorbeeld Holding',
      endToEndId: 'E2E-2026-0042',
      bankReference: 'BANK-0001',
    });
    // Money in names the debtor; a payment reference stands in for missing text; NOTPROVIDED is no reference.
    expect(first?.entries[1]).toMatchObject({
      counterpartyName: 'Example Trading B.V.',
      counterpartyIban: 'NL02ABNA0123456789',
      description: '1234567890123456',
      endToEndId: null,
    });
    expect(first?.entries[2]).toMatchObject({
      counterpartyName: null,
      description: 'Kosten betalingsverkeer',
    });
  });

  it('names no counterparty for a batch, but keeps all its texts', () => {
    const batch = second?.entries[2];
    expect(batch).toMatchObject({ amount: 20000, counterpartyName: null, endToEndId: null });
    expect(batch?.description).toBe('INV-2026-0100 INV-2026-0101');
  });

  it('keeps two identical lines on one day as two, and each line’s hash stable', () => {
    const [coffee1, coffee2] = second?.entries ?? [];
    expect(coffee1?.lineHash).toMatch(/^[0-9a-f]{64}$/);
    expect(coffee1?.lineHash).not.toBe(coffee2?.lineHash);
    const again = parseCamt053(fixture);
    expect(again.statements.flatMap((s) => s.entries.map((e) => e.lineHash))).toEqual(
      file.statements.flatMap((s) => s.entries.map((e) => e.lineHash)),
    );
    const hashes = file.statements.flatMap((s) => s.entries.map((e) => e.lineHash));
    expect(new Set(hashes).size).toBe(hashes.length);
  });

  it('gives a line the same hash in an overlapping statement, in this file or another', () => {
    const alone = parseCamt053(v02('111.00', received)).statements[0]?.entries[0]?.lineHash;
    const overlap = `<Stmt><Id>S-0</Id><Acct><Id><IBAN>NL91ABNA0417164300</IBAN></Id></Acct>${received}</Stmt><Stmt>`;
    const twice = parseCamt053(v02('111.00', received).replace('<Stmt>', overlap));
    expect(twice.statements.map((s) => s.entries[0]?.lineHash)).toEqual([alone, alone]);
  });
});

describe('camt.053.001.02', () => {
  it('reads the status as text and the name straight under the party', () => {
    const file = parseCamt053(v02('111.00', received));
    const [statement] = file.statements;
    expect(statement).toMatchObject({
      openingBalance: -1000,
      closingBalance: 11100,
      balanced: true,
      currency: 'EUR',
    });
    expect(statement?.entries[0]).toMatchObject({ amount: 12100, counterpartyName: 'Example Trading B.V.' });
  });

  it('says when the lines don’t add up to the closing balance, and can’t say without one', () => {
    const [statement] = parseCamt053(v02('112.00', received)).statements;
    expect(statement?.balanced).toBe(false);
    expect(statement?.entries).toHaveLength(1);
    const [unclosed] = parseCamt053(
      v02('1', received).replace(/<Bal><Tp><CdOrPrtry><Cd>CLBD[\s\S]*?<\/Bal>/, ''),
    ).statements;
    expect(unclosed?.balanced).toBeNull();
    expect(unclosed?.toDate).toBe('2026-12-01');
  });

  it('names a line without a readable amount as a problem, never a skipped line', () => {
    const broken = received.replace('<Amt Ccy="EUR">121.00</Amt>', '<Amt Ccy="EUR">12,10</Amt>');
    const [statement] = parseCamt053(v02('111.00', broken)).statements;
    expect(statement).toMatchObject({ skipped: 0, balanced: null, entries: [] });
    expect(statement?.problems).toEqual([{ code: 'unreadable', at: 'statement S-1 line 1' }]);
  });
});

describe('a statement’s money in its own currency', () => {
  const problemsOf = (xml: string) => parseCamt053(xml).statements[0]?.problems ?? [];

  it('never adds up an amount in another currency with the rest', () => {
    // The account says euros, the opening balance yen: read as its own exponent it would make 10 euro of 1000 yen.
    const yenOpening = v02('111.00', received).replace(
      '<Amt Ccy="EUR">10.00</Amt><CdtDbtInd>DBIT',
      '<Amt Ccy="JPY">1000</Amt><CdtDbtInd>DBIT',
    );
    const withAccount = yenOpening.replace('</IBAN></Id>', '</IBAN></Id><Ccy>EUR</Ccy>');
    const [statement] = parseCamt053(withAccount).statements;
    expect(statement).toMatchObject({ currency: 'EUR', openingBalance: null, balanced: null });
    expect(statement?.problems).toEqual([{ code: 'other_currency', at: 'statement S-1 opening' }]);
    const yenLine = received.replace('<Amt Ccy="EUR">121.00</Amt>', '<Amt Ccy="JPY">12100</Amt>');
    expect(problemsOf(v02('111.00', yenLine))).toEqual([
      { code: 'other_currency', at: 'statement S-1 line 1' },
    ]);
  });

  it('refuses a currency whose decimals Whombat doesn’t know', () => {
    const clf = v02('111.00', received).replaceAll('Ccy="EUR"', 'Ccy="CLF"');
    expect(problemsOf(clf).map((p) => p.code)).toEqual(Array(4).fill('other_currency'));
  });

  it('reads trailing zeros but never rounds a decimal the currency doesn’t have', () => {
    const zeros = received.replace('<Amt Ccy="EUR">121.00</Amt>', '<Amt Ccy="EUR">121.000</Amt>');
    expect(parseCamt053(v02('111.00', zeros)).statements[0]).toMatchObject({ balanced: true, problems: [] });
    const fraction = received.replace('<Amt Ccy="EUR">121.00</Amt>', '<Amt Ccy="EUR">121.004</Amt>');
    expect(problemsOf(v02('111.00', fraction))).toEqual([{ code: 'unreadable', at: 'statement S-1 line 1' }]);
  });

  it('refuses a sum past what is counted to the cent rather than rounding it', () => {
    const huge = received.replace('<Amt Ccy="EUR">121.00</Amt>', '<Amt Ccy="EUR">90071992547409.91</Amt>');
    const xml = v02('111.00', `${huge}${huge}`);
    expect(problemsOf(xml)).toEqual([{ code: 'too_large', at: 'statement S-1' }]);
  });
});

describe('what isn’t a camt.053 statement', () => {
  const code = (input: string) => {
    try {
      parseCamt053(input);
    } catch (error) {
      return error instanceof CamtError ? error.code : 'other';
    }
    return null;
  };
  it('is refused with a code', () => {
    expect(code('<Document><BkToCstmrDbtCdtNtfctn/></Document>')).toBe('not_camt053');
    expect(code('<Document><BkToCstmrStmt><GrpHdr/></BkToCstmrStmt></Document>')).toBe('no_statements');
    expect(code('<!DOCTYPE x><Document/>')).toBe('doctype');
    expect(code('<Document><BkToCstmrStmt></Document>')).toBe('malformed');
  });
});

describe('a day or status a statement gives but that can’t be read', () => {
  const said = (xml: string) =>
    parseCamt053(xml)
      .statements[0]?.problems.filter((p) => p.code === 'unreadable')
      .map((p) => p.at);
  const range = '<Acct><Id><IBAN>NL91ABNA0417164300</IBAN></Id></Acct>';
  const withRange = (inner: string) =>
    v02('111.00', received).replace(range, `<FrToDt>${inner}</FrToDt>${range}`);

  it('refuses a status it can’t read or in the bank’s own words; skips one not booked, reads none as booked', () => {
    for (const status of ['<Sts>BOKD</Sts>', '<Sts><Prtry>PENDING</Prtry></Sts>']) {
      const [own] = parseCamt053(v02('111.00', received.replace('<Sts>BOOK</Sts>', status))).statements;
      expect(own?.problems, status).toEqual([{ code: 'unreadable', at: 'statement S-1 line 1' }]);
      expect(own?.entries, status).toEqual([]);
    }
    const pending = parseCamt053(v02('10.00', received.replace('<Sts>BOOK</Sts>', '<Sts>PDNG</Sts>')));
    expect(pending.statements[0]).toMatchObject({ skipped: 1, problems: [] });
    const none = parseCamt053(v02('111.00', received.replace('<Sts>BOOK</Sts>', '')));
    expect(none.statements[0]).toMatchObject({ problems: [], skipped: 0 });
    expect(none.statements[0]?.entries).toHaveLength(1);
  });

  it('refuses a line day it can’t read or given empty, never storing the line, and names one outside the statement’s days', () => {
    const value = '<ValDt><Dt>2026-12-01</Dt></ValDt>';
    const booking = '<BookgDt><Dt>2026-12-01</Dt></BookgDt>';
    for (const [from, to] of [
      [value, '<ValDt><Dt>2026-12-1</Dt></ValDt>'],
      [value, '<ValDt><Dt></Dt></ValDt>'],
      [value, '<ValDt><Dt> </Dt></ValDt>'],
      [value, '<ValDt/>'],
      [value, '<ValDt><DtTm/></ValDt>'],
      [booking, '<BookgDt><Dt>2026-12-01broken</Dt></BookgDt>'],
      [booking, '<BookgDt></BookgDt>'],
    ] as const) {
      const [statement] = parseCamt053(v02('111.00', received.replace(from, to))).statements;
      expect(statement?.problems, to).toEqual([{ code: 'unreadable', at: 'statement S-1 line 1' }]);
      expect(statement?.entries, to).toEqual([]);
    }
    const later = received.replace(booking, '<BookgDt><Dt>2026-12-09</Dt></BookgDt>');
    expect(parseCamt053(v02('111.00', later)).statements[0]?.problems).toEqual([
      { code: 'unreadable', at: 'statement S-1 line 1' },
    ]);
    // Left out, it is a day the file doesn't give: the line stays, without it.
    const [none] = parseCamt053(v02('111.00', received.replace(value, ''))).statements;
    expect(none).toMatchObject({ problems: [] });
    expect(none?.entries[0]?.valueDate).toBeNull();
  });

  it('refuses statement days it can’t read or given empty, never taking them from its balances or lines', () => {
    expect(
      said(withRange('<FrDtTm>2026-11-30T00:00:00</FrDtTm><ToDtTm>2026-12-01T23:59:59</ToDtTm>')),
    ).toEqual([]);
    for (const inner of [
      '<FrDtTm>2026-13-30T00:00:00</FrDtTm><ToDtTm>2026-12-01T23:59:59</ToDtTm>',
      '<FrDtTm></FrDtTm><ToDtTm>2026-12-01T23:59:59</ToDtTm>',
      '<FrDt>2026-11-30</FrDt><ToDt/>',
      '',
    ])
      expect(said(withRange(inner)), inner).toEqual(['statement S-1 dates']);
    // On a balance too.
    for (const day of [
      '<Dt><Dt>2026-11-31</Dt></Dt>',
      '<Dt><DtTm>2026-11-30T25:00:00</DtTm></Dt>',
      '<Dt><Dt></Dt></Dt>',
    ])
      expect(said(v02('111.00', received).replace('<Dt><Dt>2026-11-30</Dt></Dt>', day)), day).toEqual([
        'statement S-1 dates',
      ]);
  });
});

describe('a statement’s times', () => {
  const range = '<Acct><Id><IBAN>NL91ABNA0417164300</IBAN></Id></Acct>';
  const between = (from: string, to: string) =>
    v02('111.00', received).replace(range, `<FrToDt>${from}${to}</FrToDt>${range}`);

  it('keeps the bank’s start and end times beside its days', () => {
    const [statement] = parseCamt053(
      between('<FrDtTm>2026-11-30T08:00:00+01:00</FrDtTm>', '<ToDtTm>2026-12-01T23:59:59Z</ToDtTm>'),
    ).statements;
    expect(statement).toMatchObject({
      fromDate: '2026-11-30',
      toDate: '2026-12-01',
      fromAt: '2026-11-30T07:00:00.000Z',
      toAt: '2026-12-01T23:59:59.000Z',
      toLocal: false,
      problems: [],
    });
  });

  it('keeps none for days without times, and refuses an end before the start', () => {
    const [days] = parseCamt053(between('<FrDt>2026-11-30</FrDt>', '<ToDt>2026-12-01</ToDt>')).statements;
    expect(days).toMatchObject({ fromDate: '2026-11-30', fromAt: null, toAt: null, problems: [] });
    const [backwards] = parseCamt053(
      between('<FrDtTm>2026-12-01T12:00:00</FrDtTm>', '<ToDtTm>2026-12-01T08:00:00</ToDtTm>'),
    ).statements;
    expect(backwards?.problems).toEqual([{ code: 'unreadable', at: 'statement S-1 dates' }]);
  });

  it('reads a date or date-time whole, with a zone up to 14 hours from UTC, or not at all', () => {
    expect(momentOf('2026-01-01', 'date')).toEqual({ day: '2026-01-01', at: null });
    expect(momentOf('2026-01-01+01:00', 'date')).toEqual({ day: '2026-01-01', at: null });
    expect(momentOf('2026-01-01T10:00:00.5-02:30', 'time')).toEqual({
      day: '2026-01-01',
      at: '2026-01-01T12:30:00.500Z',
    });
    for (const text of [
      '2026-01-01broken',
      '2026-01-01T10:00',
      '2026-02-30',
      '2026-01-01T24:00:00',
      '2026-1-01',
    ])
      expect(momentOf(text, 'either'), text).toBeNull();
    expect(momentOf('2026-01-01T10:00:00', 'date')).toBeNull();
    expect(momentOf('2026-01-01', 'time')).toBeNull();
    expect(momentOf('2026-01-01T10:00:00+14:00', 'time')?.at).toBe('2025-12-31T20:00:00.000Z');
    expect(momentOf('2026-01-01T10:00:00-12:00', 'time')?.at).toBe('2026-01-01T22:00:00.000Z');
    expect(momentOf('2026-01-01-14:00', 'date')).toEqual({ day: '2026-01-01', at: null });
    for (const text of [
      '2026-01-01T10:00:00+14:59',
      '2026-01-01T10:00:00-14:01',
      '2026-01-01T10:00:00+15:00',
    ])
      expect(momentOf(text, 'time'), text).toBeNull();
    expect(momentOf('2026-01-01+14:30', 'date')).toBeNull();
    const [zoned] = parseCamt053(
      between('<FrDtTm>2026-11-30T00:00:00+14:59</FrDtTm>', '<ToDtTm>2026-12-01T23:59:59</ToDtTm>'),
    ).statements;
    expect(zoned?.problems).toEqual([{ code: 'unreadable', at: 'statement S-1 dates' }]);
  });
});

describe('a statement’s times on its balances', () => {
  const balanceTimes = (open: string, close: string) =>
    v02('111.00', received)
      .replace('<Dt><Dt>2026-11-30</Dt></Dt>', `<Dt><DtTm>${open}</DtTm></Dt>`)
      .replace('<Dt><Dt>2026-12-01</Dt></Dt>', `<Dt><DtTm>${close}</DtTm></Dt>`);

  it('keeps the times of the balances that give the statement’s days', () => {
    const [statement] = parseCamt053(balanceTimes('2026-12-01T00:00:00', '2026-12-01T11:59:59')).statements;
    expect(statement).toMatchObject({
      fromDate: '2026-12-01',
      toDate: '2026-12-01',
      fromAt: '2026-12-01T00:00:00.000Z',
      toAt: '2026-12-01T11:59:59.000Z',
      toLocal: true,
      problems: [],
    });
  });

  it('takes no balance’s time for an end its range gives, nor from balances stamped with one moment', () => {
    const range = '<Acct><Id><IBAN>NL91ABNA0417164300</IBAN></Id></Acct>';
    const xml = balanceTimes('2026-12-01T00:00:00', '2026-12-01T11:59:59').replace(
      range,
      `<FrToDt><FrDt>2026-12-01</FrDt><ToDt>2026-12-01</ToDt></FrToDt>${range}`,
    );
    expect(parseCamt053(xml).statements[0]).toMatchObject({ fromAt: null, toAt: null, problems: [] });
    const [statement] = parseCamt053(balanceTimes('2026-12-01T18:00:00', '2026-12-01T18:00:00')).statements;
    expect(statement).toMatchObject({ fromDate: '2026-12-01', fromAt: null, toAt: null, problems: [] });
  });

  it('refuses balance times that run backwards', () => {
    const [statement] = parseCamt053(balanceTimes('2026-12-01T12:00:00', '2026-12-01T08:00:00')).statements;
    expect(statement?.problems).toEqual([{ code: 'unreadable', at: 'statement S-1 dates' }]);
  });
});

describe('a statement without the bank’s id', () => {
  const range = '<Acct><Id><IBAN>NL91ABNA0417164300</IBAN></Id></Acct>';
  const anonymous = (times: string) =>
    v02('111.00', received).replace('<Id>S-1</Id>', '').replace(range, `${times}${range}`);

  it('gets a reference of what it says, told apart by its times, and keeps the one it always had without them', () => {
    const ref = (xml: string) => parseCamt053(xml).statements[0]?.statementRef;
    const morning = anonymous(
      '<FrToDt><FrDtTm>2026-11-30T00:00:00</FrDtTm><ToDtTm>2026-12-01T11:59:59</ToDtTm></FrToDt>',
    );
    const afternoon = anonymous(
      '<FrToDt><FrDtTm>2026-11-30T12:00:00</FrDtTm><ToDtTm>2026-12-01T23:59:59</ToDtTm></FrToDt>',
    );
    expect(ref(morning)).toMatch(/^auto-[0-9a-f]{32}$/);
    expect(ref(morning)).not.toBe(ref(afternoon));
    expect(ref(morning)).toBe(ref(morning));
    // What it says counts too: another closing balance is another statement.
    expect(ref(anonymous('').replace('<Amt Ccy="EUR">111.00</Amt>', '<Amt Ccy="EUR">112.00</Amt>'))).not.toBe(
      ref(anonymous('')),
    );
    // Days only: the reference a statement stored before the times counted gets again.
    const [days] = parseCamt053(anonymous('')).statements;
    const legacy = createHash('sha256')
      .update(
        JSON.stringify([
          days?.iban,
          days?.currency,
          days?.fromDate,
          days?.toDate,
          days?.openingBalance,
          days?.closingBalance,
          days?.entries.map((e) => e.lineHash),
        ]),
      )
      .digest('hex');
    expect(days?.statementRef).toBe(`auto-${legacy.slice(0, 32)}`);
  });
});

describe('which movement a line is', () => {
  const line = (ref: string | null, e2e: string | null, words: string) => ({
    bookingDate: '2026-12-01' as const,
    valueDate: '2026-12-01' as const,
    amount: -1000,
    bankReference: ref,
    endToEndId: e2e,
    counterpartyIban: null,
    description: words,
  });
  const iban = 'NL91ABNA0417164300';

  it('is the bank’s reference with its day and amount, whatever text an export adds', () => {
    const short = line('BANK-7', null, 'Huur');
    const long = line('BANK-7', 'E2E-1', 'Huur december, kenmerk 42');
    expect(movementKey(iban, 'EUR', short)).toBe(movementKey(iban, 'EUR', long));
    expect(lineKey(iban, 'EUR', short)).not.toBe(lineKey(iban, 'EUR', long));
    expect(movementKey(iban, 'EUR', short)).not.toBe(movementKey(iban, 'EUR', { ...short, amount: -1200 }));
  });

  it('is all a line says without the bank’s reference: a payer’s id or a placeholder is no reference', () => {
    const payer = line(null, 'E2E-1', 'Huur');
    expect(movementKey(iban, 'EUR', payer)).toBe(lineKey(iban, 'EUR', payer));
    for (const placeholder of ['NONREF', 'notprovided']) {
      const l = line(placeholder, null, 'Huur');
      expect(ownReference(placeholder), placeholder).toBeNull();
      expect(movementKey(iban, 'EUR', l), placeholder).toBe(lineKey(iban, 'EUR', l));
    }
  });

  it('counts a statement’s lines of one movement, whatever their words', () => {
    const entry = (words: string) =>
      received
        .replace('<AcctSvcrRef>', '')
        .replace('<Sts>BOOK</Sts>', '<Sts>BOOK</Sts><AcctSvcrRef>BANK-7</AcctSvcrRef>')
        .replace('INV-2026-0100', words);
    const [statement] = parseCamt053(v02('232.00', entry('Eerste') + entry('Tweede'))).statements;
    expect(statement?.entries.map((e) => [e.occurrence, e.movementOccurrence])).toEqual([
      [0, 0],
      [0, 1],
    ]);
  });
});

describe('batch transaction counts', () => {
  const wrap = (ntryDtls: string) =>
    v02(
      '10.00',
      `<Ntry><Amt Ccy="EUR">100.00</Amt><CdtDbtInd>DBIT</CdtDbtInd><Sts>BOOK</Sts>
      <BookgDt><Dt>2026-12-01</Dt></BookgDt><AddtlNtryInf>Salaris batch</AddtlNtryInf>${ntryDtls}</Ntry>`,
    );

  it('sums across every NtryDtls the larger of Btch/NbOfTxs and its TxDtls; none for a single payment', () => {
    const [single] = parseCamt053(v02('111.00', received)).statements;
    expect(single?.entries[0]?.transactionCount).toBeNull();
    const declaredOnly = wrap('<NtryDtls><Btch><NbOfTxs>3</NbOfTxs></Btch></NtryDtls>');
    expect(parseCamt053(declaredOnly).statements[0]?.entries[0]?.transactionCount).toBe(3);

    const txOnly = wrap(
      '<NtryDtls><TxDtls><RmtInf><Ustrd>Loon 1</Ustrd></RmtInf></TxDtls><TxDtls><RmtInf><Ustrd>Loon 2</Ustrd></RmtInf></TxDtls></NtryDtls>',
    );
    expect(parseCamt053(txOnly).statements[0]?.entries[0]?.transactionCount).toBe(2);

    // Two NtryDtls: first declares 5 with 2 TxDtls (takes 5), second declares 1 with 3 TxDtls (takes 3) → 8.
    const multi = wrap(
      `<NtryDtls><Btch><NbOfTxs>5</NbOfTxs></Btch><TxDtls/><TxDtls/></NtryDtls>
       <NtryDtls><Btch><NbOfTxs>1</NbOfTxs></Btch><TxDtls/><TxDtls/><TxDtls/></NtryDtls>`,
    );
    expect(parseCamt053(multi).statements[0]?.entries[0]?.transactionCount).toBe(8);
  });

  it('keeps transactionCount out of lineKey and lineHashOf so an earlier file keeps its identity', () => {
    const plain = wrap('');
    const withBatch = wrap('<NtryDtls><Btch><NbOfTxs>3</NbOfTxs></Btch></NtryDtls>');
    const a = parseCamt053(plain).statements[0]?.entries[0];
    const b = parseCamt053(withBatch).statements[0]?.entries[0];
    expect(a?.transactionCount).toBeNull();
    expect(b?.transactionCount).toBe(3);
    expect(a?.lineHash).toBe(b?.lineHash);
  });
});
