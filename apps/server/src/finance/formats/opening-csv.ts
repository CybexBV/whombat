/**
 * An opening balance and the open items at the start date, as CSV: what a person or the accountant can make from
 * any package when no audit file is at hand.
 *
 * Opening balance: account code; name; debit; credit (or one signed balance column, debit positive), with a header
 * in Dutch or English, or without one in that order. Open items: counterparty; invoice number; date; amount; side
 * (receivable or payable), with an optional due date. Both are read in the books' base currency (`currency`): the
 * file doesn't say, and a currency it does name must be that one. A file with a header may also say whose figures it
 * holds (a company column: name, VAT id, KVK number) and the day it is as of; the import checks those against the
 * business and its books' first day.
 */

import type { FinanceDate, ImportProblem } from '@whombat/core';
import { normalizeInvoiceNumber, parseDateText, sumMinor } from '@whombat/core/finance';
import {
  AS_OF_COLUMN,
  amountTexts,
  COMPANY_COLUMNS,
  type CsvCompany,
  cell,
  csvAmounts,
  csvAsOf,
  csvCompany,
  csvMoney,
  headerColumns,
  ProblemList,
  readCsv,
} from './csv-common';
import { placeAt } from './place';

export interface OpeningBalanceRow {
  line: number;
  accountCode: string;
  name: string | null;
  debit: number;
  credit: number;
}

export interface OpeningBalanceCsv {
  rows: OpeningBalanceRow[];
  totals: { debit: number; credit: number };
  /** The company the file's own columns name, when they name one. */
  company: CsvCompany | null;
  /** The day the file's own column says it is as of, when it has one. */
  asOf: FinanceDate | null;
  problems: ImportProblem[];
}

const OPENING_COLUMNS = {
  code: [
    'account',
    'account code',
    'accountcode',
    'code',
    'rekening',
    'rekeningnummer',
    'rekeningcode',
    'grootboekrekening',
    'grootboek',
    'acc id',
    'accid',
  ],
  name: ['name', 'account name', 'description', 'omschrijving', 'naam', 'rekeningnaam'],
  debit: ['debit', 'debet'],
  credit: ['credit'],
  balance: ['balance', 'saldo', 'amount', 'bedrag'],
  asOf: [...AS_OF_COLUMN, 'date', 'datum'],
  ...COMPANY_COLUMNS,
} as const;

/** Read an opening balance. Rows of zero are left out; the debits and credits must agree. */
export function parseOpeningBalanceCsv(input: string | Uint8Array, currency: string): OpeningBalanceCsv {
  const problems = new ProblemList();
  const money = csvMoney(currency);
  const csv = readCsv(input, problems);
  const empty = {
    rows: [],
    totals: { debit: 0, credit: 0 },
    company: null,
    asOf: null,
    problems: problems.list,
  };
  if (!csv) return empty;
  const header = new ProblemList();
  let mapped = headerColumns(csv.rows, OPENING_COLUMNS, ['code'], money, header);
  if (mapped && mapped.columns.debit === undefined && mapped.columns.balance === undefined) mapped = null;
  if (!mapped) {
    // No header: code; name; debit; credit, or code; name; balance.
    const width = csv.rows[0]?.cells.length ?? 0;
    if (width < 3) {
      problems.add('wrong_format', null);
      return empty;
    }
    mapped = {
      columns: width >= 4 ? { code: 0, name: 1, debit: 2, credit: 3 } : { code: 0, name: 1, balance: 2 },
      data: csv.rows,
    };
  }
  const { data } = mapped;
  const columns: Partial<Record<keyof typeof OPENING_COLUMNS | 'currency', number>> = mapped.columns;
  // Only a header the file kept speaks for it: a header-less first row is data.
  for (const p of data === csv.rows ? [] : header.list) problems.add(p.code, p.at, p.blocking);
  const company = csvCompany(data, columns, problems);
  const asOf = csvAsOf(data, columns.asOf, problems);
  const amounts = csvAmounts(
    amountTexts(data, [columns.debit, columns.credit, columns.balance]),
    money,
    problems,
  );
  if (!amounts) return empty;
  const rows: OpeningBalanceRow[] = [];
  const seen = new Set<string>();
  for (const { line, cells } of data) {
    const at = `line ${line}`;
    const code = cell(cells, columns.code);
    if (!code) {
      problems.add('missing_field', at);
      continue;
    }
    if (!amounts.rowCurrencyFits(cell(cells, columns.currency))) {
      problems.add('other_currency', at);
      continue;
    }
    let debit = 0;
    let credit = 0;
    if (columns.debit !== undefined || columns.credit !== undefined) {
      const d = amounts.read(cell(cells, columns.debit));
      const c = amounts.read(cell(cells, columns.credit));
      if (typeof d === 'string' || typeof c === 'string') {
        problems.add(d === 'other_currency' || c === 'other_currency' ? 'other_currency' : 'unreadable', at);
        continue;
      }
      // A negative amount in one column belongs in the other.
      const net = (d ?? 0) - (c ?? 0);
      debit = Math.max(net, 0);
      credit = Math.max(-net, 0);
    } else {
      const balance = amounts.read(cell(cells, columns.balance));
      if (typeof balance === 'string') {
        problems.add(balance, at);
        continue;
      }
      debit = Math.max(balance ?? 0, 0);
      credit = Math.max(-(balance ?? 0), 0);
    }
    if (debit === 0 && credit === 0) continue;
    if (seen.has(code)) problems.add('duplicate', placeAt`account ${code}`);
    seen.add(code);
    rows.push({
      line,
      // Whole, as the file writes it: cut short, two accounts could become one. A code the chart can't take is said.
      accountCode: code,
      name: cell(cells, columns.name).slice(0, 200) || null,
      debit,
      credit,
    });
  }
  const totals = { debit: sumMinor(rows.map((r) => r.debit)), credit: sumMinor(rows.map((r) => r.credit)) };
  if (totals.debit !== totals.credit) problems.add('unbalanced', null);
  return { rows, totals, company, asOf, problems: problems.list };
}

export interface OpenItemRow {
  line: number;
  counterparty: string;
  invoiceNumber: string;
  date: FinanceDate;
  dueDate: FinanceDate | null;
  /** As owed in the item's direction; negative for a credit still to settle. */
  amount: number;
  side: 'receivable' | 'payable';
}

export interface OpenItemsCsv {
  rows: OpenItemRow[];
  totals: { receivable: number; payable: number };
  /** The company the file's own columns name, when they name one. */
  company: CsvCompany | null;
  /** The day the file's own column says the items are open on, when it has one. */
  asOf: FinanceDate | null;
  problems: ImportProblem[];
}

const ITEM_COLUMNS = {
  counterparty: [
    'counterparty',
    'relation',
    'relatie',
    'name',
    'naam',
    'customer supplier',
    'klant leverancier',
    'debiteur crediteur',
    'tegenpartij',
  ],
  invoiceNumber: [
    'invoice number',
    'invoice',
    'invoice no',
    'factuurnummer',
    'factuur',
    'factuurnr',
    'number',
    'nummer',
  ],
  date: ['date', 'invoice date', 'datum', 'factuurdatum'],
  dueDate: ['due date', 'due', 'vervaldatum'],
  amount: ['amount', 'open', 'open amount', 'bedrag', 'openstaand', 'saldo'],
  side: ['side', 'type', 'soort', 'kant'],
  asOf: AS_OF_COLUMN,
  ...COMPANY_COLUMNS,
} as const;

const RECEIVABLE = new Set([
  'receivable',
  'debtor',
  'debiteur',
  'debiteuren',
  'customer',
  'klant',
  'd',
  'ar',
  'sales',
  'verkoop',
]);
const PAYABLE = new Set([
  'payable',
  'creditor',
  'crediteur',
  'crediteuren',
  'supplier',
  'leverancier',
  'c',
  'ap',
  'purchase',
  'inkoop',
]);

/** Read open items. The same counterparty, side and invoice number twice is a duplicate. */
export function parseOpenItemsCsv(input: string | Uint8Array, currency: string): OpenItemsCsv {
  const problems = new ProblemList();
  const money = csvMoney(currency);
  const csv = readCsv(input, problems);
  const empty = {
    rows: [],
    totals: { receivable: 0, payable: 0 },
    company: null,
    asOf: null,
    problems: problems.list,
  };
  if (!csv) return empty;
  const mapped =
    headerColumns(
      csv.rows,
      ITEM_COLUMNS,
      ['counterparty', 'invoiceNumber', 'amount', 'side'],
      money,
      problems,
    ) ??
    ((csv.rows[0]?.cells.length ?? 0) >= 5
      ? {
          columns: { counterparty: 0, invoiceNumber: 1, date: 2, amount: 3, side: 4 } as const,
          data: csv.rows,
        }
      : null);
  if (!mapped) {
    problems.add('wrong_format', null);
    return empty;
  }
  const { columns, data } = mapped as {
    columns: Partial<Record<keyof typeof ITEM_COLUMNS | 'currency', number>>;
    data: typeof csv.rows;
  };
  const company = csvCompany(data, columns, problems);
  const asOf = csvAsOf(data, columns.asOf, problems);
  const amounts = csvAmounts(amountTexts(data, [columns.amount]), money, problems);
  if (!amounts) return empty;
  const rows: OpenItemRow[] = [];
  const seen = new Set<string>();
  for (const { line, cells } of data) {
    const at = `line ${line}`;
    const counterparty = cell(cells, columns.counterparty);
    const invoiceNumber = cell(cells, columns.invoiceNumber);
    const sideText = cell(cells, columns.side).toLowerCase();
    const side = RECEIVABLE.has(sideText) ? 'receivable' : PAYABLE.has(sideText) ? 'payable' : null;
    if (!counterparty || !invoiceNumber || !sideText) {
      problems.add('missing_field', at);
      continue;
    }
    // A side the row gives but that is neither is said as one that can't be read, not as one left out.
    if (!side) {
      problems.add('unreadable', at);
      continue;
    }
    const date = parseDateText(cell(cells, columns.date));
    const dueText = cell(cells, columns.dueDate);
    const dueDate = dueText ? parseDateText(dueText) : null;
    const amount = amounts.read(cell(cells, columns.amount));
    if (amount === 'other_currency' || !amounts.rowCurrencyFits(cell(cells, columns.currency))) {
      problems.add('other_currency', at);
      continue;
    }
    if (!date || (dueText && !dueDate) || typeof amount !== 'number') {
      problems.add('unreadable', at);
      continue;
    }
    const key = `${side}|${counterparty.toLowerCase()}|${normalizeInvoiceNumber(invoiceNumber)}`;
    if (seen.has(key)) problems.add('duplicate', at);
    seen.add(key);
    rows.push({
      line,
      counterparty: counterparty.slice(0, 200),
      invoiceNumber: invoiceNumber.slice(0, 80),
      date,
      dueDate,
      amount,
      side,
    });
  }
  const total = (side: OpenItemRow['side']) =>
    sumMinor(rows.filter((r) => r.side === side).map((r) => r.amount));
  return {
    rows,
    totals: { receivable: total('receivable'), payable: total('payable') },
    company,
    asOf,
    problems: problems.list,
  };
}
