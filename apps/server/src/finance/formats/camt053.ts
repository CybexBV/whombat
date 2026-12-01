/**
 * ISO 20022 bank statements (camt.053, `BkToCstmrStmt`) as statements and their lines: the account, its opening and
 * closing balance, and per booked entry the signed amount, the dates, who paid or was paid, the remittance text and
 * the references a payment is matched on. Versions .001.02 up to .001.13 differ in where a few names sit; both places
 * are read.
 *
 * Every line gets a hash from what it says (not from the statement it came in), so the same line in an overlapping
 * statement, in this file or a later one, is recognised as one already imported. Identical lines within one statement
 * (two coffees of the same price on one day) get a count in their hash, so they stay two.
 */

import { createHash } from 'node:crypto';
import type { FinanceDate } from '@whombat/core';
import {
  currencyExponent,
  decimalToMinor,
  isCalendarDate,
  isValidIban,
  normalizeIban,
} from '@whombat/core/finance';
import { attr, kid, kids, kidsAt, parseXml, pathOf, textAt, textOf, type XmlElement, XmlError } from './xml';

export class CamtError extends Error {
  constructor(readonly code: 'not_camt053' | 'no_statements' | XmlError['code']) {
    super(`camt053 ${code}`);
    this.name = 'CamtError';
  }
}

export interface CamtEntry {
  /** Signed in minor units: positive is money in. */
  amount: number;
  currency: string;
  bookingDate: FinanceDate | null;
  valueDate: FinanceDate | null;
  counterpartyName: string | null;
  counterpartyIban: string | null;
  /** The remittance text (unstructured lines joined, or the structured reference), else the bank's own words. */
  description: string;
  endToEndId: string | null;
  /** The bank's own reference for the entry. */
  bankReference: string | null;
  /** Stable over re-imports and overlapping statements: what the line says, plus its count among identical lines. */
  lineHash: string;
  /** Where the entry sits in the file. */
  path: string;
}

export interface CamtStatement {
  statementRef: string;
  /** The bank's sequence number for the statement, when given. */
  sequence: string | null;
  iban: string | null;
  currency: string | null;
  fromDate: FinanceDate | null;
  toDate: FinanceDate | null;
  /** From the opening (OPBD, else PRCD) and closing (CLBD) booked balances. */
  openingBalance: number | null;
  closingBalance: number | null;
  entries: CamtEntry[];
  /** Whether the opening balance plus the entries gives the closing balance; null when a balance is missing. */
  balanced: boolean | null;
  /** Entries that weren't booked yet (pending, information only), left out. */
  skipped: number;
}

export interface CamtFile {
  messageId: string | null;
  statements: CamtStatement[];
}

const clip = (value: string | null, max: number): string | null =>
  value === null ? null : value.length > max ? value.slice(0, max) : value;

/** A date from a `Dt` or `DtTm` element: the calendar day as written. */
function dateIn(element: XmlElement | null): FinanceDate | null {
  const text = (textAt(element, 'Dt') ?? textAt(element, 'DtTm') ?? textOf(element))?.slice(0, 10) ?? null;
  return isCalendarDate(text) ? text : null;
}

/** An amount and its sign from `Amt` and `CdtDbtInd` beside it. */
function signedAmount(holder: XmlElement | null, currency: string | null): number | null {
  const amountElement = kid(holder, 'Amt');
  const text = textOf(amountElement);
  if (!text || !/^\d+(\.\d+)?$/.test(text)) return null;
  const exponent = currencyExponent(attr(amountElement, 'Ccy') ?? currency);
  const value = decimalToMinor(text, exponent, true);
  if (value === null) return null;
  const indicator = textAt(holder, 'CdtDbtInd');
  if (indicator === 'DBIT') return -value;
  if (indicator === 'CRDT') return value;
  return null;
}

/** Read a camt.053 file. Throws `CamtError` for a file that isn't one. */
export function parseCamt053(input: string | Uint8Array): CamtFile {
  let root: XmlElement;
  try {
    root = parseXml(input);
  } catch (error) {
    if (error instanceof XmlError) throw new CamtError(error.code);
    throw error;
  }
  const message = root.local === 'BkToCstmrStmt' ? root : kid(root, 'BkToCstmrStmt');
  if (!message) throw new CamtError('not_camt053');
  const statements = kids(message, 'Stmt');
  if (statements.length === 0) throw new CamtError('no_statements');
  return {
    messageId: clip(textAt(message, 'GrpHdr', 'MsgId'), 80),
    statements: statements.map((s, i) => statement(s, i)),
  };
}

function statement(element: XmlElement, index: number): CamtStatement {
  const account = kid(element, 'Acct');
  const iban = normalizeIban(textAt(account, 'Id', 'IBAN'));
  const balances = kids(element, 'Bal');
  const balanceOf = (...codes: string[]) => {
    for (const code of codes) {
      const found = balances.find((b) => textAt(b, 'Tp', 'CdOrPrtry', 'Cd') === code);
      if (found) return found;
    }
    return null;
  };
  const opening = balanceOf('OPBD', 'PRCD');
  const closing = balanceOf('CLBD');
  const currency =
    textAt(account, 'Ccy') ??
    attr(kid(opening ?? closing, 'Amt'), 'Ccy') ??
    attr(kidsAt(element, 'Ntry', 'Amt')[0], 'Ccy');
  const openingBalance = signedAmount(opening, currency);
  const closingBalance = signedAmount(closing, currency);

  let skipped = 0;
  const entries: CamtEntry[] = [];
  const seen = new Map<string, number>();
  for (const ntry of kids(element, 'Ntry')) {
    // Older versions write the status as text, newer ones in a code element.
    const status = textAt(ntry, 'Sts', 'Cd') ?? textAt(ntry, 'Sts');
    if (status && status !== 'BOOK') {
      skipped++;
      continue;
    }
    const entry = entryOf(ntry, iban, currency ?? 'EUR', seen);
    if (entry) entries.push(entry);
    else skipped++;
  }

  const range = kid(element, 'FrToDt');
  const bookingDates = entries
    .map((e) => e.bookingDate)
    .filter((d): d is string => !!d)
    .sort();
  const fromDate =
    dateOf(textAt(range, 'FrDtTm') ?? textAt(range, 'FrDt')) ??
    dateIn(kid(opening, 'Dt')) ??
    bookingDates[0] ??
    null;
  const toDate =
    dateOf(textAt(range, 'ToDtTm') ?? textAt(range, 'ToDt')) ??
    dateIn(kid(closing, 'Dt')) ??
    bookingDates[bookingDates.length - 1] ??
    null;
  const balanced =
    openingBalance === null || closingBalance === null
      ? null
      : openingBalance + entries.reduce((a, e) => a + e.amount, 0) === closingBalance;
  return {
    statementRef:
      clip(textAt(element, 'Id') ?? textAt(element, 'ElctrncSeqNb') ?? `statement-${index + 1}`, 80) ?? '',
    sequence: clip(textAt(element, 'ElctrncSeqNb') ?? textAt(element, 'LglSeqNb'), 40),
    iban: iban && isValidIban(iban) ? iban : null,
    currency: currency && /^[A-Z]{3}$/.test(currency) ? currency : null,
    fromDate,
    toDate,
    openingBalance,
    closingBalance,
    entries,
    balanced,
    skipped,
  };
}

function dateOf(text: string | null): FinanceDate | null {
  const day = text?.slice(0, 10) ?? null;
  return isCalendarDate(day) ? day : null;
}

function entryOf(
  ntry: XmlElement,
  iban: string | null,
  currency: string,
  seen: Map<string, number>,
): CamtEntry | null {
  const amount = signedAmount(ntry, currency);
  if (amount === null) return null;
  const details = kidsAt(ntry, 'NtryDtls', 'TxDtls');
  // A batch carries several transactions under one entry; only a single one names its counterparty.
  const single = details.length === 1 ? (details[0] ?? null) : null;
  const related = kid(single, 'RltdPties');
  const side = amount >= 0 ? 'Dbtr' : 'Cdtr';
  const partyElement = kid(related, side);
  const counterpartyName = clip(textAt(partyElement, 'Nm') ?? textAt(partyElement, 'Pty', 'Nm'), 200);
  const accountIban = normalizeIban(textAt(related, `${side}Acct`, 'Id', 'IBAN'));
  const counterpartyIban = accountIban && isValidIban(accountIban) ? accountIban : null;
  const remittance = details.flatMap((d) => {
    const unstructured = kidsAt(d, 'RmtInf', 'Ustrd')
      .map(textOf)
      .filter((t): t is string => !!t);
    if (unstructured.length) return [unstructured.join(' ')];
    const structured = kidsAt(d, 'RmtInf', 'Strd', 'CdtrRefInf', 'Ref')
      .map(textOf)
      .filter(Boolean) as string[];
    if (structured.length) return structured;
    const extra = textAt(d, 'AddtlTxInf');
    return extra ? [extra] : [];
  });
  const description = clip(remittance.join(' ') || textAt(ntry, 'AddtlNtryInf') || '', 500) ?? '';
  const e2e = textAt(single, 'Refs', 'EndToEndId');
  const endToEndId = e2e && e2e.toUpperCase() !== 'NOTPROVIDED' ? clip(e2e, 80) : null;
  const bankReference = clip(textAt(ntry, 'AcctSvcrRef') ?? textAt(single, 'Refs', 'AcctSvcrRef'), 80);
  const entryCurrency = attr(kid(ntry, 'Amt'), 'Ccy') ?? currency;
  const bookingDate = dateIn(kid(ntry, 'BookgDt'));
  const valueDate = dateIn(kid(ntry, 'ValDt'));
  const key = JSON.stringify([
    iban,
    entryCurrency,
    bookingDate,
    valueDate,
    amount,
    bankReference,
    endToEndId,
    counterpartyIban,
    description,
  ]);
  const occurrence = seen.get(key) ?? 0;
  seen.set(key, occurrence + 1);
  return {
    amount,
    currency: entryCurrency,
    bookingDate,
    valueDate,
    counterpartyName,
    counterpartyIban,
    description,
    endToEndId,
    bankReference,
    lineHash: createHash('sha256').update(`${key}#${occurrence}`).digest('hex'),
    path: pathOf(ntry),
  };
}
