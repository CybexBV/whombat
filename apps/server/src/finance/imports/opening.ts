/**
 * An opening balance as figures to post (docs/architecture/finance.md, Imports): each account's balance on the books'
 * first day, and the invoices still open on that day. Read from a CSV (a balance file or an open-items file) or from
 * an audit file (both). Pure.
 *
 * An import makes what is posted for that day equal to the file, so a second file for the same day (definitive after
 * provisional) posts only the difference, and the same figures post nothing:
 *
 * - **Balances** are compared per account with everything opening imports posted on that day. A chunk's lines are
 *   balanced on the administration's opening-balance account, whose own figure follows from the rest.
 * - **Open items** are compared per item (account and item reference) with the item lines posted on that day. Each
 *   item line has a line without a reference on the same account taking it back off, so items split an account's
 *   balance into invoices without changing it. A balance file and an items file for the same day therefore add up to
 *   the account's balance with its items, in either order.
 */
import type { AccountType, FinanceDate, ImportProblem, ProposalLine } from '@whombat/core';
import { addDays, itemRefFor, proposalLine, sumMinor } from '@whombat/core/finance';
import type { CounterpartyFacts } from '../counterparties';
import type { CsvCompany } from '../formats/csv-common';
import { parseOpenItemsCsv, parseOpeningBalanceCsv } from '../formats/opening-csv';
import { placeAt } from '../formats/place';
import type { XafFile } from '../formats/xaf';
import { compareBytes, compareItemKeys, type ItemKey } from './ranges';

/** What Whombat's account codes may look like (`AccountCode`). */
export const ACCOUNT_CODE = /^[A-Za-z0-9._-]{1,20}$/;

/** An account's balance on the opening day: debit positive. */
export interface BalanceFigure {
  accountCode: string;
  name: string | null;
  amount: number;
}

/** An open item as the file says it, before its counterparty is known. */
export interface ItemFacts {
  /** The account the file keeps it on, when it says; else the receivables or payables account by its side. */
  accountCode: string | null;
  side: 'receivable' | 'payable';
  /** The side is only guessed from the amount's sign: the file says neither the invoice's kind nor the relation's. */
  sideGuessed?: boolean;
  counterparty: CounterpartyFacts;
  invoiceNumber: string;
  /** Payment due date supplied by the file, when present. */
  dueDate?: FinanceDate | null;
  /** Debit positive: a receivable is a debit, a payable a credit. */
  amount: number;
  at: string;
}

/** An open item with its counterparty known: what is posted per item. */
export interface ItemFigure {
  accountCode: string;
  itemRef: string;
  counterpartyId: string;
  invoiceNumber: string;
  dueDate?: FinanceDate | null;
  amount: number;
}

/** An account of the file's own chart (an audit file's), for accounts the administration lacks. */
export interface FileAccount {
  code: string;
  name: string;
  type: AccountType;
  rgsCode: string | null;
}

/** What an opening-balance file says. */
export interface OpeningFile {
  /** Null when the file holds no balances (an open-items file). */
  balances: BalanceFigure[] | null;
  /** Null when the file holds no open items (a balance file; an audit file without subledgers). */
  items: ItemFacts[] | null;
  /** The day the file puts the balance on (an audit file's opening date, a CSV's as-of column), when it says. */
  date: FinanceDate | null;
  /** The company a CSV's own columns name (an audit file's company is checked as the file's own). */
  company: CsvCompany | null;
  /** The audit file's chart; null for a CSV. */
  chart: FileAccount[] | null;
  totals: { debit: number; credit: number };
  problems: ImportProblem[];
}

/**
 * A CSV holds either the balances or the open items: an items file is one the open-items reader takes. Its amounts
 * are read in the books' base currency (`currency`).
 */
export function openingFromCsv(input: string | Uint8Array, currency: string): OpeningFile {
  const items = parseOpenItemsCsv(input, currency);
  const isItems = items.rows.length > 0 && !items.problems.some((p) => p.code === 'wrong_format' && !p.at);
  if (isItems) {
    const facts = items.rows.map(
      (r): ItemFacts => ({
        accountCode: null,
        side: r.side,
        counterparty: { name: r.counterparty },
        invoiceNumber: r.invoiceNumber,
        dueDate: r.dueDate,
        amount: r.side === 'receivable' ? r.amount : -r.amount,
        at: `line ${r.line}`,
      }),
    );
    return {
      balances: null,
      items: facts,
      date: items.asOf,
      company: items.company,
      chart: null,
      totals: totalsOf(facts.map((f) => f.amount)),
      problems: items.problems,
    };
  }
  const balances = parseOpeningBalanceCsv(input, currency);
  return {
    balances: balances.rows.map((r) => ({
      accountCode: r.accountCode,
      name: r.name,
      amount: r.debit - r.credit,
    })),
    items: null,
    date: balances.asOf,
    company: balances.company,
    chart: null,
    totals: balances.totals,
    problems: balances.problems,
  };
}

/** An audit file's opening balance, its open items (when it lists them) and its chart. */
export function openingFromXaf(file: XafFile): OpeningFile {
  const problems = [...file.problems];
  const names = new Map(file.accounts.map((a) => [a.code, a.name]));
  const byCode = new Map<string, number>();
  for (const line of file.opening?.lines ?? [])
    byCode.set(line.accountCode, sumMinor([byCode.get(line.accountCode) ?? 0, line.debit - line.credit]));
  const balances = [...byCode].map(([accountCode, amount]) => ({
    accountCode,
    name: names.get(accountCode) ?? null,
    amount,
  }));
  const relations = new Map(file.relations.map((r) => [r.id, r]));
  let items: ItemFacts[] | null = null;
  if (file.opening?.hasItems) {
    items = [];
    for (const [i, item] of file.opening.items.entries()) {
      const at = `open item ${i + 1}`;
      if (!item.invoiceRef || !item.relationId) {
        problems.push({ code: 'missing_field', at, blocking: true });
        continue;
      }
      const relation = relations.get(item.relationId);
      const sideGuessed =
        item.side === null && relation?.type !== 'customer' && relation?.type !== 'supplier';
      const side =
        item.side === 'sales'
          ? 'receivable'
          : item.side === 'purchase'
            ? 'payable'
            : relation?.type === 'customer'
              ? 'receivable'
              : relation?.type === 'supplier'
                ? 'payable'
                : item.amount >= 0
                  ? 'receivable'
                  : 'payable';
      items.push({
        accountCode: item.accountCode,
        side,
        sideGuessed,
        counterparty: {
          name: relation?.name ?? item.relationId,
          vatId: relation?.vatId ?? null,
          registrationId: relation?.registrationId ?? null,
          iban: relation?.iban ?? null,
          country: relation?.country ?? null,
        },
        invoiceNumber: item.invoiceRef,
        dueDate: item.dueDate,
        amount: item.amount,
        at,
      });
    }
  }
  // The year's movements say on which side an account that starts at nothing usually stands.
  const movement = new Map(byCode);
  for (const journal of file.journals)
    for (const transaction of journal.transactions)
      for (const line of transaction.lines)
        movement.set(
          line.accountCode,
          sumMinor([movement.get(line.accountCode) ?? 0, line.debit - line.credit]),
        );
  const chart = file.accounts.map((a) => ({
    code: a.code,
    name: a.name,
    type: guessAccountType(a.kind, a.leadCode, movement.get(a.code) ?? 0),
    rgsCode: a.leadCode && RGS.test(a.leadCode) ? a.leadCode : null,
  }));
  const lines = file.opening?.lines ?? [];
  // Some Dutch packages date a year's opening balance on the last day before the year (e.g. 2025-12-31 in a 2026
  // auditfile whose header starts 2026-01-01): that opening balance is still the balance the file's first day opens with.
  const date =
    file.opening?.date && file.header.startDate && addDays(file.opening.date, 1) === file.header.startDate
      ? file.header.startDate
      : (file.opening?.date ?? file.header.startDate);
  return {
    balances,
    items,
    date,
    company: null,
    chart,
    totals: { debit: sumMinor(lines.map((l) => l.debit)), credit: sumMinor(lines.map((l) => l.credit)) },
    problems,
  };
}

function totalsOf(amounts: readonly number[]): { debit: number; credit: number } {
  return {
    debit: sumMinor(amounts.filter((a) => a > 0)),
    credit: sumMinor(amounts.filter((a) => a < 0).map((a) => -a)),
  };
}

/** A Dutch reference chart (RGS) code: `BMvaBedInv`, `WOmzNop`. */
const RGS = /^[BW][A-Z][a-z]{2}[A-Za-z0-9]*$/;

/**
 * The type of an account the file brings: from its reference code when it has one (equity, debts and provisions,
 * turnover), else from balance sheet or profit and loss and the side its balance stands on. The owner can change it.
 */
export function guessAccountType(
  kind: 'balance' | 'profit_loss' | null,
  leadCode: string | null,
  balance: number,
): AccountType {
  if (leadCode && RGS.test(leadCode)) {
    const group = leadCode.slice(0, 4);
    if (group === 'BEiv' || group === 'BGro') return 'equity';
    if (group === 'BVrz' || group === 'BLas' || group === 'BSch') return 'liability';
    if (group.startsWith('B')) return 'asset';
    if (group === 'WOmz') return 'revenue';
    return balance < 0 ? 'revenue' : 'expense';
  }
  if (kind === 'profit_loss') return balance < 0 ? 'revenue' : 'expense';
  return balance < 0 ? 'liability' : 'asset';
}

/** The accounts of the file's chart the administration lacks and can take (codes Whombat's chart allows). */
export function accountsToAdd(chart: readonly FileAccount[], existing: ReadonlySet<string>): FileAccount[] {
  const seen = new Set<string>();
  return chart.filter((a) => {
    if (existing.has(a.code) || seen.has(a.code) || !ACCOUNT_CODE.test(a.code)) return false;
    seen.add(a.code);
    return true;
  });
}

/**
 * Open items with their counterparty known, one per item (the same invoice twice is added up). An item whose account
 * can't be told, or whose counterparty and number make no reference, is a problem. So is an item the file keeps on an
 * account that is neither the receivables nor the payables account: open items, payments and reminders read only
 * those two, so it would sit there unseen. The owner gives that account the role first. A purchase invoice the file
 * keeps on the receivables account (or a sales invoice on the payables account) is refused too: it would be read as
 * owed the other way. Only a side guessed from the amount's sign gives way to the account the file names.
 */
export function itemFigures(
  items: readonly ItemFacts[],
  roles: { receivables: string | null; payables: string | null },
  counterpartyIdOf: (facts: CounterpartyFacts) => string | null,
): { figures: ItemFigure[]; problems: ImportProblem[]; unresolved: number } {
  const byKey = new Map<string, ItemFigure>();
  const problems: ImportProblem[] = [];
  const withoutRole = new Set<string>();
  let unresolved = 0;
  for (const item of items) {
    const accountCode = item.accountCode ?? (item.side === 'receivable' ? roles.receivables : roles.payables);
    if (!accountCode) {
      problems.push({ code: 'missing_field', at: `${item.side} account`, blocking: true });
      continue;
    }
    if (accountCode !== roles.receivables && accountCode !== roles.payables) {
      if (!withoutRole.has(accountCode))
        problems.push({
          code: 'missing_field',
          at: placeAt`account ${accountCode} role`,
          blocking: true,
        });
      withoutRole.add(accountCode);
      continue;
    }
    const sideAccount = item.side === 'receivable' ? roles.receivables : roles.payables;
    if (!item.sideGuessed && accountCode !== sideAccount) {
      problems.push({ code: 'missing_field', at: `${item.at} ${item.side} account`, blocking: true });
      continue;
    }
    const counterpartyId = counterpartyIdOf(item.counterparty);
    if (!counterpartyId) {
      unresolved++;
      continue;
    }
    const itemRef = itemRefFor(counterpartyId, item.invoiceNumber);
    if (!itemRef) {
      problems.push({ code: 'missing_field', at: item.at, blocking: true });
      continue;
    }
    const key = `${accountCode}\u0000${itemRef}`;
    const known = byKey.get(key);
    if (known) {
      known.amount = sumMinor([known.amount, item.amount]);
      if (item.dueDate && (!known.dueDate || item.dueDate < known.dueDate)) known.dueDate = item.dueDate;
    } else
      byKey.set(key, {
        accountCode,
        itemRef,
        counterpartyId,
        invoiceNumber: item.invoiceNumber,
        ...(item.dueDate ? { dueDate: item.dueDate } : {}),
        amount: item.amount,
      });
  }
  const figures = [...byKey.values()].sort((a, b) =>
    compareItemKeys({ code: a.accountCode, ref: a.itemRef }, { code: b.accountCode, ref: b.itemRef }),
  );
  return { figures, problems, unresolved };
}

/** Balances sorted as their ranges are cut, without the opening-balance account (its figure follows from the rest). */
export function sortedBalances(balances: readonly BalanceFigure[], openingCode: string): BalanceFigure[] {
  return balances
    .filter((b) => b.accountCode !== openingCode)
    .sort((a, b) => compareBytes(a.accountCode, b.accountCode));
}

export const itemKeyOf = (f: Pick<ItemFigure, 'accountCode' | 'itemRef'>): ItemKey => ({
  code: f.accountCode,
  ref: f.itemRef,
});

/** What opening imports posted on the day for an open item. */
export interface PostedItem {
  accountCode: string;
  itemRef: string;
  counterpartyId: string | null;
  amount: number;
}

const line = (code: string, amount: number, extra: Partial<ProposalLine>) =>
  proposalLine(code, amount, { description: '', ...extra });

/**
 * The lines that make the posted balances in a range equal to the file's: one per account that differs, and the sum
 * of them taken off the opening-balance account. None when nothing differs.
 */
export function balanceLines(
  figures: readonly BalanceFigure[],
  posted: ReadonlyMap<string, number>,
  openingCode: string,
  documentId: string | null,
): ProposalLine[] {
  const want = new Map(figures.map((f) => [f.accountCode, f]));
  const codes = [...new Set([...want.keys(), ...posted.keys()])].sort(compareBytes);
  const lines: ProposalLine[] = [];
  for (const code of codes) {
    if (code === openingCode) continue;
    const diff = (want.get(code)?.amount ?? 0) - (posted.get(code) ?? 0);
    if (diff !== 0)
      lines.push(line(code, diff, { description: (want.get(code)?.name ?? '').slice(0, 200), documentId }));
  }
  const total = sumMinor(lines.map((l) => l.debit - l.credit));
  if (total !== 0) lines.push(line(openingCode, -total, { documentId }));
  return lines;
}

/**
 * The lines that make the posted open items in a range equal to the file's: one per item that differs, and per
 * account a line without a reference that takes their sum back off, so the account's balance stays the same.
 */
export function itemLines(
  figures: readonly ItemFigure[],
  posted: ReadonlyMap<string, PostedItem>,
  documentId: string | null,
): ProposalLine[] {
  const key = (code: string, ref: string) => `${code}\u0000${ref}`;
  const want = new Map(figures.map((f) => [key(f.accountCode, f.itemRef), f]));
  const keys = [...new Set([...want.keys(), ...posted.keys()])]
    .map((k) => {
      const [code, ref] = k.split('\u0000') as [string, string];
      return { code, ref };
    })
    .sort(compareItemKeys);
  const lines: ProposalLine[] = [];
  const perAccount = new Map<string, number>();
  for (const { code, ref } of keys) {
    const file = want.get(key(code, ref));
    const was = posted.get(key(code, ref));
    const diff = (file?.amount ?? 0) - (was?.amount ?? 0);
    if (diff === 0) continue;
    lines.push(
      line(code, diff, {
        description: (file?.invoiceNumber ?? '').slice(0, 200),
        itemRef: ref,
        counterpartyId: file?.counterpartyId ?? was?.counterpartyId ?? null,
        documentId,
      }),
    );
    perAccount.set(code, sumMinor([perAccount.get(code) ?? 0, diff]));
  }
  for (const [code, total] of [...perAccount].sort(([a], [b]) => compareBytes(a, b)))
    if (total !== 0) lines.push(line(code, -total, { documentId }));
  return lines;
}
