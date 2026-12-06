import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseOpenItemsCsv } from '../formats/opening-csv';
import { parseXaf } from '../formats/xaf';
import {
  accountsToAdd,
  balanceLines,
  guessAccountType,
  type ItemFacts,
  type ItemFigure,
  itemFigures,
  itemLines,
  openingFromCsv,
  openingFromXaf,
  type PostedItem,
  sortedBalances,
} from './opening';

const fixture = (name: string) => readFileSync(new URL(`../formats/fixtures/${name}`, import.meta.url));
const net = (lines: { debit: number; credit: number }[]) => lines.reduce((n, l) => n + l.debit - l.credit, 0);
const short = (lines: { accountCode: string; debit: number; credit: number; itemRef?: string | null }[]) =>
  lines.map((l) => [l.accountCode, l.debit - l.credit, l.itemRef ?? null]);

describe('an opening balance file', () => {
  it('tells a balance file from an open-items file', () => {
    const balances = openingFromCsv(fixture('opening-balance-nl.csv'), 'EUR');
    expect(balances.items).toBeNull();
    expect(balances.balances?.map((b) => [b.accountCode, b.amount])).toEqual([
      ['0100', 500000],
      ['1100', 200000],
      ['1300', 121000],
      ['0500', -821000],
    ]);
    const items = openingFromCsv(fixture('open-items.csv'), 'EUR');
    expect(items.balances).toBeNull();
    // A receivable is a debit, a payable a credit, and a supplier's credit note the other way round.
    expect(items.items?.map((i) => [i.side, i.amount])).toEqual([
      ['receivable', 121000],
      ['payable', -30250],
      ['payable', 5000],
    ]);
    expect(items.items?.map((i) => i.invoiceNumber)).toEqual(
      parseOpenItemsCsv(fixture('open-items.csv'), 'EUR').rows.map((r) => r.invoiceNumber),
    );
  });

  it('keeps each account code whole, so two that differ only past their 20th character stay two', () => {
    const a = `${'1100'.padEnd(20, '0')}1`;
    const b = `${'1100'.padEnd(20, '0')}2`;
    const file = openingFromCsv(
      `Rekening;Omschrijving;Debet;Credit\n${a};Bank A;10,00;\n${b};Bank B;;10,00\n`,
      'EUR',
    );
    expect(file.problems).toEqual([]);
    expect(file.balances?.map((r) => [r.accountCode, r.amount])).toEqual([
      [a, 1000],
      [b, -1000],
    ]);
  });

  it('guesses an account type from its reference code, else from its side', () => {
    expect(guessAccountType('balance', 'BEivGok', 0)).toBe('equity');
    expect(guessAccountType('balance', 'BSchCre', 0)).toBe('liability');
    expect(guessAccountType('balance', 'BLimBan', -10)).toBe('asset');
    expect(guessAccountType('profit_loss', 'WOmzNop', 10)).toBe('revenue');
    expect(guessAccountType('profit_loss', 'WBedHui', 10)).toBe('expense');
    expect(guessAccountType('profit_loss', null, -10)).toBe('revenue');
    expect(guessAccountType('balance', null, -10)).toBe('liability');
    expect(guessAccountType(null, null, 10)).toBe('asset');
  });

  it('adds only accounts the chart lacks and can take', () => {
    const chart = [
      { code: '0100', name: 'Inventaris', type: 'asset' as const, rgsCode: null },
      { code: '1234', name: 'Nieuw', type: 'asset' as const, rgsCode: null },
      { code: '1234', name: 'Twice', type: 'asset' as const, rgsCode: null },
      { code: 'way too long for a code here', name: 'Long', type: 'asset' as const, rgsCode: null },
    ];
    expect(accountsToAdd(chart, new Set(['0100'])).map((a) => a.name)).toEqual(['Nieuw']);
  });
});

describe('balances as a difference from what is posted', () => {
  const figures = sortedBalances(
    [
      { accountCode: '1100', name: 'Bank', amount: 200000 },
      { accountCode: '0100', name: 'Inventaris', amount: 500000 },
      { accountCode: '0999', name: 'Beginbalans', amount: 1 },
      { accountCode: '0500', name: 'Eigen vermogen', amount: -700000 },
    ],
    '0999',
  );

  it('leaves the opening-balance account to follow from the rest', () => {
    expect(figures.map((f) => f.accountCode)).toEqual(['0100', '0500', '1100']);
  });

  it('posts every balance the first time, balanced on the opening-balance account', () => {
    const lines = balanceLines(figures, new Map(), '0999', 'doc');
    expect(short(lines)).toEqual([
      ['0100', 500000, null],
      ['0500', -700000, null],
      ['1100', 200000, null],
    ]);
    expect(net(lines)).toBe(0);
  });

  it('posts nothing when the same figures are posted', () => {
    const posted = new Map([
      ['0100', 500000],
      ['0500', -700000],
      ['1100', 200000],
    ]);
    expect(balanceLines(figures, posted, '0999', 'doc')).toEqual([]);
  });

  it('posts only the differences for a definitive file, and takes back an account it no longer names', () => {
    const posted = new Map([
      ['0100', 500000],
      ['0500', -650000],
      ['1100', 150000],
      ['1300', 25000],
    ]);
    const lines = balanceLines(figures, posted, '0999', 'doc');
    expect(short(lines)).toEqual([
      ['0500', -50000, null],
      ['1100', 50000, null],
      ['1300', -25000, null],
      ['0999', 25000, null],
    ]);
    expect(net(lines)).toBe(0);
  });
});

describe('open items as a difference from what is posted', () => {
  const ids = new Map([
    ['Example Trading B.V.', 'cp_example'],
    ['Acme Supplies B.V.', 'cp_acme'],
  ]);
  const { figures, problems, unresolved } = itemFigures(
    openingFromCsv(fixture('open-items.csv'), 'EUR').items ?? [],
    { receivables: '1300', payables: '1600' },
    (f) => ids.get(f.name) ?? null,
  );
  const postedOf = (items: ItemFigure[]) =>
    new Map(
      items.map((f): [string, PostedItem] => [
        `${f.accountCode}\u0000${f.itemRef}`,
        {
          accountCode: f.accountCode,
          itemRef: f.itemRef,
          counterpartyId: f.counterpartyId,
          amount: f.amount,
        },
      ]),
    );

  it('places each item on its account with a reference of its counterparty and invoice', () => {
    expect(problems).toEqual([]);
    expect(unresolved).toBe(0);
    expect(figures.map((f) => [f.accountCode, f.counterpartyId, f.amount])).toEqual([
      ['1300', 'cp_example', 121000],
      ['1600', 'cp_acme', -30250],
      ['1600', 'cp_acme', 5000],
    ]);
    expect(figures.every((f) => f.itemRef.startsWith(`${f.counterpartyId}:`))).toBe(true);
  });

  it('splits the accounts into items without changing their balances', () => {
    const lines = itemLines(figures, new Map(), 'doc');
    expect(lines.filter((l) => l.itemRef)).toHaveLength(3);
    for (const code of ['1300', '1600']) expect(net(lines.filter((l) => l.accountCode === code))).toBe(0);
  });

  it('posts nothing when the same items are posted, and only the change otherwise', () => {
    expect(itemLines(figures, postedOf(figures), 'doc')).toEqual([]);
    const [paid, ...rest] = figures;
    const lines = itemLines(rest, postedOf(figures), 'doc');
    // The paid invoice is taken back, and its account's balance stays as it was.
    expect(short(lines)).toEqual([
      ['1300', -121000, paid?.itemRef],
      ['1300', 121000, null],
    ]);
  });

  it('counts an item of an unknown counterparty, and refuses one it cannot place', () => {
    const items = openingFromCsv(fixture('open-items.csv'), 'EUR').items ?? [];
    const unknown = itemFigures(items, { receivables: '1300', payables: '1600' }, () => null);
    expect(unknown.unresolved).toBe(3);
    const nowhere = itemFigures(items, { receivables: null, payables: '1600' }, () => 'cp_x');
    expect(nowhere.problems.map((p) => [p.code, p.blocking])).toEqual([['missing_field', true]]);
  });

  it('refuses items the file keeps on an account that is neither the receivables nor the payables account', () => {
    const item = (accountCode: string | null, invoiceNumber: string): ItemFacts => ({
      accountCode,
      side: 'receivable',
      counterparty: { name: 'Example Trading B.V.' },
      invoiceNumber,
      amount: 12100,
      at: `open item ${invoiceNumber}`,
    });
    const found = itemFigures(
      [item('1310', 'A1'), item('1310', 'A2'), item('1300', 'A3'), item(null, 'A4')],
      { receivables: '1300', payables: '1600' },
      () => 'cp_example',
    );
    expect(found.problems).toEqual([{ code: 'missing_field', at: 'account 1310 role', blocking: true }]);
    expect(found.figures.map((f) => f.accountCode)).toEqual(['1300', '1300']);
  });

  it('refuses a purchase invoice the file keeps on the receivables account, unless its side was only guessed', () => {
    const item = (accountCode: string, side: ItemFacts['side'], sideGuessed: boolean): ItemFacts => ({
      accountCode,
      side,
      sideGuessed,
      counterparty: { name: 'Acme Supplies B.V.' },
      invoiceNumber: `${accountCode}-${side}-${sideGuessed}`,
      amount: -12100,
      at: `open item ${accountCode}`,
    });
    const found = itemFigures(
      [item('1300', 'payable', false), item('1600', 'receivable', false), item('1300', 'payable', true)],
      { receivables: '1300', payables: '1600' },
      () => 'cp_acme',
    );
    expect(found.problems.map((p) => [p.code, p.at])).toEqual([
      ['missing_field', 'open item 1300 payable account'],
      ['missing_field', 'open item 1600 receivable account'],
    ]);
    // A credit on the receivables account the file says nothing else about stays a receivable's credit.
    expect(found.figures.map((f) => [f.accountCode, f.amount])).toEqual([['1300', -12100]]);
  });

  it('keeps due dates from CSV and XAF opening imports through itemFigures', () => {
    const csv = openingFromCsv(
      'Relatie;Factuurnummer;Factuurdatum;Vervaldatum;Bedrag;Soort\nExample Trading B.V.;OPEN-1;2025-12-01;2025-12-31;121,00;debiteur\n',
      'EUR',
    );
    expect(csv.items?.[0]?.dueDate).toBe('2025-12-31');
    const csvFigs = itemFigures(csv.items ?? [], { receivables: '1300', payables: '1600' }, () => 'cp_ex');
    expect(csvFigs.figures[0]?.dueDate).toBe('2025-12-31');

    const xaf = openingFromXaf(
      parseXaf(`<?xml version="1.0" encoding="UTF-8"?>
<auditfile xmlns="http://www.auditfiles.nl/XAF/3.2">
  <header>
    <fiscalYear>2026</fiscalYear>
    <startDate>2026-01-01</startDate>
    <endDate>2026-12-31</endDate>
    <curCode>EUR</curCode>
  </header>
  <company>
    <companyName>Example B.V.</companyName>
    <generalLedger>
      <ledgerAccount><accID>1300</accID><accDesc>Debiteuren</accDesc><accTp>B</accTp></ledgerAccount>
      <ledgerAccount><accID>0500</accID><accDesc>Eigen vermogen</accDesc><accTp>B</accTp></ledgerAccount>
    </generalLedger>
    <customersSuppliers>
      <customerSupplier><custSupID>C1</custSupID><custSupName>Example Trading B.V.</custSupName><custSupTp>C</custSupTp></customerSupplier>
    </customersSuppliers>
    <openingBalance>
      <opBalDate>2026-01-01</opBalDate>
      <obLine><nr>1</nr><accID>1300</accID><amnt>121.00</amnt><amntTp>D</amntTp></obLine>
      <obLine><nr>2</nr><accID>0500</accID><amnt>121.00</amnt><amntTp>C</amntTp></obLine>
      <obSubledgers>
        <obSubledger>
          <sbLine>
            <nr>1</nr>
            <obLineNr>1</obLineNr>
            <custSupID>C1</custSupID>
            <invRef>XAF-OPEN-1</invRef>
            <invDt>2025-12-01</invDt>
            <invDueDt>2025-12-20</invDueDt>
            <invPurSalTp>S</invPurSalTp>
            <amnt>121.00</amnt>
            <amntTp>D</amntTp>
          </sbLine>
        </obSubledger>
      </obSubledgers>
    </openingBalance>
  </company>
</auditfile>`),
    );
    expect(xaf.items?.[0]?.dueDate).toBe('2025-12-20');
    const xafFigs = itemFigures(xaf.items ?? [], { receivables: '1300', payables: '1600' }, () => 'cp_ex');
    expect(xafFigs.figures[0]?.dueDate).toBe('2025-12-20');
  });

  it('reads an XAF opening dated on the file’s first day or the day before it as the file’s first day, never a prior year', () => {
    const makeXaf = (start: string, end: string, opBalDate: string) =>
      openingFromXaf(
        parseXaf(`<?xml version="1.0" encoding="UTF-8"?>
<auditfile xmlns="http://www.auditfiles.nl/XAF/3.2">
  <header>
    <fiscalYear>${start.slice(0, 4)}</fiscalYear>
    <startDate>${start}</startDate>
    <endDate>${end}</endDate>
    <curCode>EUR</curCode>
  </header>
  <company>
    <companyName>Example B.V.</companyName>
    <generalLedger>
      <ledgerAccount><accID>1100</accID><accDesc>Bank</accDesc><accTp>B</accTp></ledgerAccount>
      <ledgerAccount><accID>0500</accID><accDesc>Eigen vermogen</accDesc><accTp>B</accTp></ledgerAccount>
    </generalLedger>
    <openingBalance>
      <opBalDate>${opBalDate}</opBalDate>
      <obLine><nr>1</nr><accID>1100</accID><amnt>100.00</amnt><amntTp>D</amntTp></obLine>
      <obLine><nr>2</nr><accID>0500</accID><amnt>100.00</amnt><amntTp>C</amntTp></obLine>
    </openingBalance>
  </company>
</auditfile>`),
      );
    expect(makeXaf('2026-01-01', '2026-12-31', '2026-01-01').date).toBe('2026-01-01');
    expect(makeXaf('2026-01-01', '2026-12-31', '2025-12-31').date).toBe('2026-01-01');
    expect(makeXaf('2026-10-01', '2026-12-31', '2026-09-30').date).toBe('2026-10-01');
    expect(makeXaf('2025-01-01', '2025-12-31', '2025-01-01').date).toBe('2025-01-01');
  });
});
