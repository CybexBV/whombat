/**
 * An opening balance and the open items at the start date, as CSV: what a person or the accountant can make from
 * any package when no audit file is at hand.
 *
 * Opening balance: account code; name; debit; credit (or one signed balance column, debit positive), with a header
 * in Dutch or English, or without one in that order. Open items: counterparty; invoice number; date; amount; side
 * (receivable or payable), with an optional due date.
 */

import type { FinanceDate, ImportProblem } from '@whombat/core';
import { normalizeInvoiceNumber, parseDateText, sumMinor } from '@whombat/core/finance';
import { amountCell, cell, headerColumns, ProblemList, readCsv } from './csv-common';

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
} as const;

/** Read an opening balance. Rows of zero are left out; the debits and credits must agree. */
export function parseOpeningBalanceCsv(input: string | Uint8Array): OpeningBalanceCsv {
  const problems = new ProblemList();
  const csv = readCsv(input, problems);
  const empty = { rows: [], totals: { debit: 0, credit: 0 }, problems: problems.list };
  if (!csv) return empty;
  let mapped = headerColumns(csv.rows, OPENING_COLUMNS, ['code']);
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
  const { columns, data } = mapped;
  const rows: OpeningBalanceRow[] = [];
  const seen = new Set<string>();
  for (const { line, cells } of data) {
    const at = `line ${line}`;
    const code = cell(cells, columns.code);
    if (!code) {
      problems.add('missing_field', at);
      continue;
    }
    let debit = 0;
    let credit = 0;
    if (columns.debit !== undefined || columns.credit !== undefined) {
      const d = amountCell(cell(cells, columns.debit), csv.notation);
      const c = amountCell(cell(cells, columns.credit), csv.notation);
      if (d === undefined || c === undefined) {
        problems.add('unreadable', at);
        continue;
      }
      // A negative amount in one column belongs in the other.
      const net = (d ?? 0) - (c ?? 0);
      debit = Math.max(net, 0);
      credit = Math.max(-net, 0);
    } else {
      const balance = amountCell(cell(cells, columns.balance), csv.notation);
      if (balance === undefined) {
        problems.add('unreadable', at);
        continue;
      }
      debit = Math.max(balance ?? 0, 0);
      credit = Math.max(-(balance ?? 0), 0);
    }
    if (debit === 0 && credit === 0) continue;
    if (seen.has(code)) problems.add('duplicate', `account ${code}`);
    seen.add(code);
    rows.push({
      line,
      accountCode: code.slice(0, 20),
      name: cell(cells, columns.name).slice(0, 200) || null,
      debit,
      credit,
    });
  }
  const totals = { debit: sumMinor(rows.map((r) => r.debit)), credit: sumMinor(rows.map((r) => r.credit)) };
  if (totals.debit !== totals.credit) problems.add('unbalanced', null);
  return { rows, totals, problems: problems.list };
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
export function parseOpenItemsCsv(input: string | Uint8Array): OpenItemsCsv {
  const problems = new ProblemList();
  const csv = readCsv(input, problems);
  const empty = { rows: [], totals: { receivable: 0, payable: 0 }, problems: problems.list };
  if (!csv) return empty;
  const mapped =
    headerColumns(csv.rows, ITEM_COLUMNS, ['counterparty', 'invoiceNumber', 'amount', 'side']) ??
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
    columns: Partial<Record<keyof typeof ITEM_COLUMNS, number>>;
    data: typeof csv.rows;
  };
  const rows: OpenItemRow[] = [];
  const seen = new Set<string>();
  for (const { line, cells } of data) {
    const at = `line ${line}`;
    const counterparty = cell(cells, columns.counterparty);
    const invoiceNumber = cell(cells, columns.invoiceNumber);
    const sideText = cell(cells, columns.side).toLowerCase();
    const side = RECEIVABLE.has(sideText) ? 'receivable' : PAYABLE.has(sideText) ? 'payable' : null;
    if (!counterparty || !invoiceNumber || !side) {
      problems.add('missing_field', at);
      continue;
    }
    const date = parseDateText(cell(cells, columns.date));
    const dueText = cell(cells, columns.dueDate);
    const dueDate = dueText ? parseDateText(dueText) : null;
    const amount = amountCell(cell(cells, columns.amount), csv.notation);
    if (!date || (dueText && !dueDate) || amount === undefined || amount === null) {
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
    problems: problems.list,
  };
}
