/**
 * XML Auditfile Financieel (XAF) 3.2, the audit file Dutch accounting packages export, and 3.1 where it differs: the
 * header (fiscal year, its days, currency), the company, the chart (account code, name, balance sheet or profit and
 * loss), customers and suppliers, the opening balance with the invoices still open on that day (its subledgers) and
 * the journals with their transactions and lines. From these it works out each account's balance at every month end,
 * the figures Whombat compares its own books with.
 *
 * Problems are codes with where (`journal 70 transaction 12`), never the file's text as a sentence: an unbalanced
 * transaction, totals that differ from what the file declares, a line on an account the chart doesn't have.
 *
 * Account codes are kept whole, as the file writes them: cutting one short could make two accounts one. What an import
 * can't keep of a code is said where it is imported (the books take Whombat's codes, the accountant's figures more).
 *
 * Amounts are read at their currency's scale and never rounded: an amount with more decimals than its currency has
 * can't be booked as written, so it is a problem, and a currency Whombat doesn't know the scale of isn't read at all.
 *
 * A value the file gives but that can't be read (a day, a currency, a debit or credit side, an account's or an
 * invoice's kind, a count) is a blocking problem, never taken for one the file left out: only a value that isn't there
 * takes the default said where it is used (the first day for the opening, the sign for the side). A day is read whole,
 * and the header's two days must run forwards.
 */

import type { FinanceDate, ImportProblem, PostalAddress } from '@whombat/core';
import {
  currencyExponent,
  decimalToMinor,
  isCalendarDate,
  isKnownCurrency,
  isValidIban,
  monthEnds,
  normalizeIban,
  normalizeVatId,
  sumMinor,
} from '@whombat/core/finance';
import { placeAt } from './place';
import { kid, kids, kidsAt, parseXml, textAt, textOf, type XmlElement, XmlError } from './xml';

export class XafError extends Error {
  constructor(readonly code: 'not_xaf' | XmlError['code']) {
    super(`xaf ${code}`);
    this.name = 'XafError';
  }
}

export interface XafAccount {
  code: string;
  name: string;
  /** `accTp`: B is the balance sheet, P profit and loss. */
  kind: 'balance' | 'profit_loss' | null;
  /** The account's lead code, often an RGS code. */
  leadCode: string | null;
}

export interface XafRelation {
  id: string;
  name: string | null;
  type: 'customer' | 'supplier' | 'both' | 'other' | null;
  vatId: string | null;
  registrationId: string | null;
  iban: string | null;
  country: string | null;
}

export interface XafLine {
  nr: string | null;
  accountCode: string;
  debit: number;
  credit: number;
  date: FinanceDate | null;
  description: string | null;
  documentRef: string | null;
  /** The customer or supplier (`custSupID`). */
  relationId: string | null;
  invoiceRef: string | null;
  vat: { code: string | null; rate: string | null; amount: number | null } | null;
  /** The amount in another currency, when the line was in one. */
  currency: { code: string; amount: number | null } | null;
}

export interface XafTransaction {
  nr: string;
  description: string | null;
  date: FinanceDate | null;
  periodNumber: number | null;
  sourceId: string | null;
  lines: XafLine[];
}

export interface XafJournal {
  id: string;
  description: string | null;
  /** `jrnTp`: B bank, C cash, G goods (inventory), M memorial, O opening, P purchases, S sales, T, Y payroll, Z other. */
  type: string | null;
  transactions: XafTransaction[];
}

/** An invoice still open on the opening day (`obSubledgers`, 3.2): who, which invoice, how much, on which account. */
export interface XafOpenItem {
  /** The account of the opening-balance line it belongs to (`obLineNr`), when the file says. */
  accountCode: string | null;
  relationId: string | null;
  invoiceRef: string | null;
  invoiceDate: FinanceDate | null;
  dueDate: FinanceDate | null;
  /** `invPurSalTp`: a sales invoice (a receivable) or a purchase invoice (a payable). */
  side: 'sales' | 'purchase' | null;
  /** Debit positive. */
  amount: number;
}

export interface XafOpeningBalance {
  date: FinanceDate | null;
  lines: { accountCode: string; debit: number; credit: number }[];
  /** Whether the file lists the open items behind the balance (its customer and supplier subledgers). */
  hasItems: boolean;
  items: XafOpenItem[];
}

export interface XafFile {
  version: '3.2' | '3.1' | 'other';
  header: {
    fiscalYear: string | null;
    startDate: FinanceDate | null;
    endDate: FinanceDate | null;
    currency: string | null;
    software: string | null;
    softwareVersion: string | null;
    created: FinanceDate | null;
  };
  company: {
    name: string | null;
    registrationId: string | null;
    vatId: string | null;
    address: PostalAddress | null;
  };
  accounts: XafAccount[];
  relations: XafRelation[];
  opening: XafOpeningBalance | null;
  journals: XafJournal[];
  /** The journals' totals as read (not as the file declares them). */
  totals: { debit: number; credit: number; lines: number };
  problems: ImportProblem[];
}

const PROBLEMS_MAX = 200;

const clip = (value: string | null, max: number): string | null =>
  value === null ? null : value.length > max ? value.slice(0, max) : value;

/**
 * A day as the file writes it: an `xsd:date` (`2026-01-01`, a time zone after it at most) or a date-time on that day.
 * The whole value is read, so a day followed by anything else (`2026-01-01broken`) isn't one: read as its first ten
 * characters, it would put the figures on a day the file never gave. A time zone is one XML allows, ±14:00 at most.
 */
export function xafDay(text: string | null): FinanceDate | null {
  const m =
    text === null
      ? null
      : /^(\d{4}-\d{2}-\d{2})(?:T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?)?(?:Z|[+-](?:(?:0\d|1[0-3]):[0-5]\d|14:00))?$/.exec(
          text,
        );
  const day = m?.[1] ?? null;
  return isCalendarDate(day) ? day : null;
}

/**
 * A decimal from the file in minor units of a currency with `exponent` decimals, exactly: zeros past the currency's
 * decimals are taken (`100.0000`), any other digit there makes it unreadable (null), never rounded away.
 */
export function exactMinor(text: string | null, exponent: number): number | null {
  if (text === null || !/^-?\d+(\.\d+)?$/.test(text)) return null;
  const [whole = '', fraction = ''] = text.split('.');
  const kept = fraction.length > exponent ? fraction.slice(0, exponent) : fraction;
  if (fraction.slice(kept.length).replace(/0/g, '') !== '') return null;
  return decimalToMinor(kept ? `${whole}.${kept}` : whole, exponent, false);
}

/** Read an audit file. Throws `XafError` for a file that isn't one. */
export function parseXaf(input: string | Uint8Array): XafFile {
  let root: XmlElement;
  try {
    root = parseXml(input);
  } catch (error) {
    if (error instanceof XmlError) throw new XafError(error.code);
    throw error;
  }
  if (root.local !== 'auditfile') throw new XafError('not_xaf');
  const namespace = Object.entries(root.attributes).find(([name]) => name === 'xmlns')?.[1] ?? '';
  const version = /XAF\/3\.2/i.test(namespace) ? '3.2' : /XAF\/3\.1/i.test(namespace) ? '3.1' : 'other';
  const problems: ImportProblem[] = [];
  const problem = (code: ImportProblem['code'], at: string | null, blocking: boolean) => {
    if (problems.length < PROBLEMS_MAX) problems.push({ code, at: clip(at, 80), blocking });
  };
  // A day the file gives under `name`, or null when it gives none. One it gives that isn't a calendar day is a problem,
  // an empty element too: taken for one left out, the default in its place would put the figures on another day.
  const dayAt = (holder: XmlElement | null, name: string, at: string): FinanceDate | null => {
    const day = xafDay(textAt(holder, name));
    if (kid(holder, name) !== null && !day) problem('unreadable', at, true);
    return day;
  };

  const headerElement = kid(root, 'header');
  const currencyText = textAt(headerElement, 'curCode')?.toUpperCase() ?? null;
  const header: XafFile['header'] = {
    fiscalYear: clip(textAt(headerElement, 'fiscalYear'), 20),
    startDate: dayAt(headerElement, 'startDate', 'header start date'),
    endDate: dayAt(headerElement, 'endDate', 'header end date'),
    currency: currencyText && /^[A-Z]{3}$/.test(currencyText) ? currencyText : null,
    software: clip(textAt(headerElement, 'softwareDesc'), 100),
    softwareVersion: clip(textAt(headerElement, 'softwareVersion'), 40),
    created: xafDay(textAt(headerElement, 'dateCreated')),
  };
  if (!headerElement) problem('missing_field', 'header', true);
  if (kid(headerElement, 'startDate') === null || kid(headerElement, 'endDate') === null)
    problem('missing_field', 'header dates', true);
  // Days that run backwards give no year: neither the books' opening nor the accountant's month ends can be read from
  // them, so the file is refused here, for every import that reads it.
  else if (header.startDate && header.endDate && header.startDate > header.endDate)
    problem('unreadable', 'header dates', true);
  // Only a file without a currency element is taken in euros. One it gives but that can't be read isn't read at all,
  // and neither is one it gives empty (`<curCode/>`): taken for one left out, its amounts would be read as euros.
  if (kid(headerElement, 'curCode') === null) problem('missing_field', 'header currency', false);
  else if (!header.currency) problem('unreadable', 'header currency', true);
  else if (!isKnownCurrency(header.currency)) {
    // Its decimals are unknown, so no amount in the file can be read as meant.
    problem('other_currency', `header currency ${header.currency}`, true);
  }
  const exponent = currencyExponent(header.currency ?? 'EUR');

  const company = kid(root, 'company');
  if (!company) problem('missing_field', 'company', true);
  const street = kid(company, 'streetAddress');
  const addressParts = {
    street: [textAt(street, 'streetname'), textAt(street, 'number')].filter(Boolean).join(' ') || null,
    postcode: textAt(street, 'postalCode'),
    city: textAt(street, 'city'),
    country: textAt(street, 'country')?.toUpperCase() ?? null,
  };
  const companyFacts: XafFile['company'] = {
    name: clip(textAt(company, 'companyName'), 200),
    registrationId: clip(textAt(company, 'companyIdent'), 40),
    vatId: clip(normalizeVatId(textAt(company, 'taxRegIdent')), 20),
    address:
      street && (addressParts.street || addressParts.postcode || addressParts.city)
        ? {
            street: clip(addressParts.street, 200),
            postcode: clip(addressParts.postcode, 20),
            city: clip(addressParts.city, 100),
            country:
              addressParts.country && /^[A-Z]{2}$/.test(addressParts.country) ? addressParts.country : null,
          }
        : null,
  };

  const accounts: XafAccount[] = [];
  for (const account of kidsAt(company, 'generalLedger', 'ledgerAccount')) {
    const code = textAt(account, 'accID');
    if (!code) {
      problem('missing_field', 'ledger account', true);
      continue;
    }
    const type = textAt(account, 'accTp')?.toUpperCase();
    // Balance sheet or profit and loss decides the account's type; a kind the file gives that is neither isn't guessed.
    if (type && type !== 'B' && type !== 'P') problem('unreadable', placeAt`account ${code} type`, true);
    accounts.push({
      code,
      name: clip(textAt(account, 'accDesc'), 200) ?? code,
      kind: type === 'B' ? 'balance' : type === 'P' ? 'profit_loss' : null,
      leadCode: clip(textAt(account, 'leadCode'), 40),
    });
  }
  const known = new Set(accounts.map((a) => a.code));

  // 3.2 keeps customers and suppliers in the company; some 3.1 exports put the list straight under the root.
  const relationElements = [
    ...kidsAt(company, 'customersSuppliers', 'customerSupplier'),
    ...kidsAt(root, 'customersSuppliers', 'customerSupplier'),
  ];
  const relations: XafRelation[] = relationElements.flatMap((r) => {
    const id = textAt(r, 'custSupID');
    if (!id) return [];
    const type = textAt(r, 'custSupTp')?.toUpperCase();
    const iban = kidsAt(r, 'bankAccount', 'bankAccNr')
      .map((e) => normalizeIban(textOf(e)))
      .find((i) => isValidIban(i));
    return [
      {
        id: id.slice(0, 40),
        name: clip(textAt(r, 'custSupName'), 200),
        type:
          type === 'C'
            ? 'customer'
            : type === 'S'
              ? 'supplier'
              : type === 'B'
                ? 'both'
                : type
                  ? 'other'
                  : null,
        vatId: clip(normalizeVatId(textAt(r, 'taxRegIdent')), 20),
        registrationId: clip(textAt(r, 'commerceNr'), 40),
        iban: iban ?? null,
        country: textAt(r, 'taxRegistrationCountry')?.toUpperCase().slice(0, 2) ?? null,
      },
    ];
  });

  const amountOf = (holder: XmlElement | null, where: string): { debit: number; credit: number } | null => {
    // 3.1 and 3.2: an amount and its side; older exports write the two sides apart.
    const text = textAt(holder, 'amnt');
    if (text !== null) {
      const value = exactMinor(text, exponent);
      if (value === null) {
        problem('unreadable', where, true);
        return null;
      }
      const side = textAt(holder, 'amntTp')?.toUpperCase() ?? null;
      // Without a side the sign says it; a side the file gives that is neither debit nor credit isn't read as one.
      if (side !== null && side !== 'C' && side !== 'D') {
        problem('unreadable', where, true);
        return null;
      }
      const debit = side === 'C' ? value < 0 : value >= 0;
      return debit ? { debit: Math.abs(value), credit: 0 } : { debit: 0, credit: Math.abs(value) };
    }
    const debitText = textAt(holder, 'debitAmount') ?? textAt(holder, 'debitAmnt');
    const creditText = textAt(holder, 'creditAmount') ?? textAt(holder, 'creditAmnt');
    if (debitText === null && creditText === null) {
      problem('missing_field', where, true);
      return null;
    }
    const debit = debitText ? exactMinor(debitText, exponent) : 0;
    const credit = creditText ? exactMinor(creditText, exponent) : 0;
    if (debit === null || credit === null) {
      problem('unreadable', where, true);
      return null;
    }
    return { debit, credit };
  };

  const checkAccount = (code: string) => {
    if (known.size > 0 && !known.has(code)) problem('unknown_account', placeAt`account ${code}`, true);
  };

  // The opening balance, and what the file declares about it.
  const openingElement = kid(company, 'openingBalance');
  let opening: XafOpeningBalance | null = null;
  if (openingElement) {
    const lines: XafOpeningBalance['lines'] = [];
    const accountOfLine = new Map<string, string>();
    for (const [i, line] of kids(openingElement, 'obLine').entries()) {
      const code = textAt(line, 'accID');
      const where = placeAt`opening line ${textAt(line, 'nr') ?? i + 1}`;
      if (!code) {
        problem('missing_field', where, true);
        continue;
      }
      const amount = amountOf(line, where);
      if (!amount) continue;
      checkAccount(code);
      lines.push({ accountCode: code, ...amount });
      const nr = textAt(line, 'nr');
      if (nr) accountOfLine.set(nr, code);
    }
    const subledgers = kidsAt(openingElement, 'obSubledgers', 'obSubledger');
    const items: XafOpenItem[] = [];
    for (const subledger of subledgers) {
      for (const [i, line] of kids(subledger, 'sbLine').entries()) {
        const itemNr = textAt(line, 'nr') ?? i + 1;
        const where = placeAt`open item ${itemNr}`;
        const amount = amountOf(line, where);
        if (!amount) continue;
        const lineNr = textAt(line, 'obLineNr');
        // A reference to an opening line the file doesn't have is broken, not absent: the item's account is unknown.
        if (lineNr && !accountOfLine.has(lineNr)) {
          problem('missing_field', placeAt`open item ${itemNr} opening line ${lineNr}`, true);
          continue;
        }
        const side = textAt(line, 'invPurSalTp')?.toUpperCase();
        // A sales or purchase invoice decides who owes whom; a kind the file gives that is neither isn't guessed.
        if (side && side !== 'S' && side !== 'P') {
          problem('unreadable', placeAt`open item ${itemNr} side`, true);
          continue;
        }
        items.push({
          accountCode: lineNr ? (accountOfLine.get(lineNr) ?? null) : null,
          relationId: clip(textAt(line, 'custSupID'), 40),
          invoiceRef: clip(textAt(line, 'invRef'), 80),
          invoiceDate: xafDay(textAt(line, 'invDt')),
          dueDate: xafDay(textAt(line, 'invDueDt')),
          side: side === 'S' ? 'sales' : side === 'P' ? 'purchase' : null,
          amount: amount.debit - amount.credit,
        });
      }
    }
    opening = {
      date: dayAt(openingElement, 'opBalDate', 'opening date'),
      lines,
      hasItems: subledgers.length > 0,
      items,
    };
    // An opening balance is the balance on its own day. Dated after the first day the file covers, it can't be the
    // balance of the days before it: every month end before it would be read from a later balance, and an opening
    // posted from it would leave out what happened in between. Whichever day is wrong, the file can't be used as is.
    if (opening.date && header.startDate && opening.date > header.startDate)
      problem('opening_date', placeAt`opening ${opening.date} after ${header.startDate}`, true);
    const debit = sumMinor(lines.map((l) => l.debit));
    const credit = sumMinor(lines.map((l) => l.credit));
    if (debit !== credit) problem('unbalanced', 'opening balance', true);
    compareDeclared(
      openingElement,
      { debit, credit, lines: lines.length },
      'opening balance',
      exponent,
      problem,
    );
  }

  const transactionsElement = kid(company, 'transactions');
  const journals: XafJournal[] = [];
  let lineCount = 0;
  const totalDebits: number[] = [];
  const totalCredits: number[] = [];
  for (const journalElement of kids(transactionsElement, 'journal')) {
    const journalId = textAt(journalElement, 'jrnID') ?? '?';
    const journal: XafJournal = {
      id: journalId.slice(0, 40),
      description: clip(textAt(journalElement, 'desc'), 200),
      type: clip(textAt(journalElement, 'jrnTp'), 2),
      transactions: [],
    };
    for (const transactionElement of kids(journalElement, 'transaction')) {
      const nr = textAt(transactionElement, 'nr') ?? String(journal.transactions.length + 1);
      const where = placeAt`journal ${journal.id} transaction ${nr}`;
      const trDate = dayAt(transactionElement, 'trDt', placeAt`journal ${journal.id} transaction ${nr} date`);
      const lines: XafLine[] = [];
      for (const lineElement of kids(transactionElement, 'trLine')) {
        const code = textAt(lineElement, 'accID');
        if (!code) {
          problem('missing_field', placeAt`journal ${journal.id} transaction ${nr} line`, true);
          continue;
        }
        const amount = amountOf(lineElement, where);
        if (!amount) continue;
        checkAccount(code);
        const vatElement = kid(lineElement, 'vat');
        const currencyElement = kid(lineElement, 'currency');
        const foreign = textAt(currencyElement, 'curCode')?.toUpperCase() ?? null;
        const foreignAmount = textAt(currencyElement, 'curAmnt');
        const vatAmount = textAt(vatElement, 'vatAmnt');
        lines.push({
          nr: clip(textAt(lineElement, 'nr'), 20),
          accountCode: code,
          ...amount,
          // A line's own day, or the transaction's when it gives none (not when it gives one that can't be read, or an
          // empty one).
          date:
            kid(lineElement, 'effDate') === null
              ? trDate
              : dayAt(
                  lineElement,
                  'effDate',
                  placeAt`journal ${journal.id} transaction ${nr} line ${textAt(lineElement, 'nr') ?? lines.length + 1} date`,
                ),
          description: clip(textAt(lineElement, 'desc'), 200),
          documentRef: clip(textAt(lineElement, 'docRef'), 80),
          relationId: clip(textAt(lineElement, 'custSupID'), 40),
          invoiceRef: clip(textAt(lineElement, 'invRef'), 80),
          vat: vatElement
            ? {
                code: clip(textAt(vatElement, 'vatID'), 20),
                rate: clip(textAt(vatElement, 'vatPerc'), 10),
                amount: exactMinor(vatAmount, exponent),
              }
            : null,
          // The amount in another currency only when Whombat knows that currency's decimals.
          currency:
            foreign && /^[A-Z]{3}$/.test(foreign)
              ? {
                  code: foreign,
                  amount: isKnownCurrency(foreign)
                    ? exactMinor(foreignAmount, currencyExponent(foreign))
                    : null,
                }
              : null,
        });
      }
      const debit = sumMinor(lines.map((l) => l.debit));
      const credit = sumMinor(lines.map((l) => l.credit));
      if (debit !== credit) problem('unbalanced', where, true);
      totalDebits.push(debit);
      totalCredits.push(credit);
      lineCount += lines.length;
      const period = Number(textAt(transactionElement, 'periodNumber'));
      journal.transactions.push({
        nr: nr.slice(0, 40),
        description: clip(textAt(transactionElement, 'desc'), 200),
        date: trDate ?? lines[0]?.date ?? null,
        periodNumber: Number.isInteger(period) ? period : null,
        sourceId: clip(textAt(transactionElement, 'sourceID'), 40),
        lines,
      });
    }
    journals.push(journal);
  }
  const totals = { debit: sumMinor(totalDebits), credit: sumMinor(totalCredits), lines: lineCount };
  if (transactionsElement) compareDeclared(transactionsElement, totals, 'transactions', exponent, problem);

  return {
    version,
    header,
    company: companyFacts,
    accounts,
    relations,
    opening,
    journals,
    totals,
    problems,
  };
}

/** Whether the totals and line count the file declares are the ones read. */
function compareDeclared(
  element: XmlElement,
  read: { debit: number; credit: number; lines: number },
  where: string,
  exponent: number,
  problem: (code: ImportProblem['code'], at: string | null, blocking: boolean) => void,
) {
  // A declared total that can't be read exactly can't confirm the lines: it counts as differing.
  const declared = (name: string): number | 'absent' | null => {
    const text = textAt(element, name);
    return text === null ? 'absent' : exactMinor(text, exponent);
  };
  const debit = declared('totalDebit');
  const credit = declared('totalCredit');
  if ((debit !== 'absent' && debit !== read.debit) || (credit !== 'absent' && credit !== read.credit)) {
    problem('balance_mismatch', `${where} totals`, true);
  }
  // A declared count that isn't a whole number can't confirm the lines either.
  const lines = textAt(element, 'linesCount');
  if (lines !== null && (!/^\d+$/.test(lines) || Number(lines) !== read.lines)) {
    problem('balance_mismatch', `${where} line count`, true);
  }
}

/** The month ends from a file's first day through its last that the file covers whole: none after its last day. */
export function xafMonthEnds(from: FinanceDate, to: FinanceDate): FinanceDate[] {
  return monthEnds(from, to).filter((end) => end <= to);
}

/**
 * Why the file's journals can't give month-end balances: a line without a valid day, or one dated after the file's
 * year, would count in its totals and in no month. (A line before the year counts in every month end, as the balance
 * it is part of.) One problem per transaction, blocking.
 */
export function xafDateProblems(file: XafFile): ImportProblem[] {
  const { endDate } = file.header;
  const problems: ImportProblem[] = [];
  for (const journal of file.journals)
    for (const transaction of journal.transactions) {
      const at = placeAt`journal ${journal.id} transaction ${transaction.nr} date`;
      if (transaction.lines.some((l) => l.date === null))
        problems.push({ code: 'missing_field', at, blocking: true });
      else if (endDate && transaction.lines.some((l) => (l.date as string) > endDate))
        problems.push({ code: 'balance_mismatch', at, blocking: true });
      if (problems.length >= PROBLEMS_MAX) return problems;
    }
  return problems;
}

/**
 * Each account's balance (debit positive) at every month end the file covers: the opening balance plus every line
 * dated on or before that day. A month the file ends inside gives no month end: its lines after the file's last day
 * aren't in it, so a balance under that month's last day would pass part of a month off as the whole. Accounts without
 * an opening balance or a line don't appear. A file whose lines aren't all dated inside its year has `xafDateProblems`.
 */
export function xafMonthEndBalances(
  file: XafFile,
): { periodEnd: FinanceDate; balances: Record<string, number> }[] {
  const dated = file.journals.flatMap((j) => j.transactions.flatMap((t) => t.lines));
  const days = dated
    .map((l) => l.date)
    .filter((d): d is FinanceDate => !!d)
    .sort();
  const from = file.header.startDate ?? file.opening?.date ?? days[0];
  const to = file.header.endDate ?? days[days.length - 1];
  if (!from || !to || to < from) return [];
  const running = new Map<string, number>();
  const add = (code: string, amount: number) => running.set(code, sumMinor([running.get(code) ?? 0, amount]));
  for (const line of file.opening?.lines ?? []) add(line.accountCode, line.debit - line.credit);
  const ordered = dated
    .filter((l) => l.date !== null)
    .sort((a, b) =>
      (a.date as string) < (b.date as string) ? -1 : (a.date as string) > (b.date as string) ? 1 : 0,
    );
  let next = 0;
  return xafMonthEnds(from, to).map((periodEnd) => {
    while (next < ordered.length && (ordered[next]?.date as string) <= periodEnd) {
      const line = ordered[next] as XafLine;
      add(line.accountCode, line.debit - line.credit);
      next++;
    }
    return { periodEnd, balances: Object.fromEntries(running) };
  });
}
