/**
 * The bank link's lines as statements (docs/architecture/finance.md, “The bank link”): one statement per account per
 * day that has lines, under a fixed reference (`ponto:<day>`), its opening the closing of the day before. They have the
 * shape a CAMT.053 statement is read into, so they go through the same import path and all its guards; the same lines
 * read again from the archived answer give the same statements, line for line and hash for hash. Pure.
 *
 * A line's day is the Brussels day the bank booked it on (its `executionDate`); the lines of a day are in the order of
 * their booking time, then Ponto's id, so two reads of a day give one order. The provider's id goes in its own field,
 * never in the line's identity. The bank's own reference stays apart too (`providerRef`) until it is known to be the
 * same as the `AcctSvcrRef` of the bank's statement files (`PONTO_REFERENCE_IS_BANKS`); each archived file says which
 * it was read with, so a file reads back the same after the switch changes.
 */
import type { FinanceDate } from '@whombat/core';
import {
  decimalToMinor,
  isValidIban,
  knownCurrencyExponent,
  MoneyRangeError,
  normalizeIban,
  sumMinor,
} from '@whombat/core/finance';
import type { MixedLine } from '../bank/mixed-sources';
import {
  type CamtEntry,
  type CamtStatement,
  lineHashOf,
  lineKey,
  movementKey,
  ownReference,
} from '../formats/camt053';
import type { PontoTransaction } from './ponto-read';
import { brusselsDay } from './schedule';

/**
 * Whether Ponto's `internalReference` is the bank's own reference, as the bank's statement files give it
 * (`AcctSvcrRef`). Not known until it is compared on a real account for a month: until then a line from the link carries
 * no bank reference, so a statement file over the link's days is refused (`../bank/mixed-sources.ts`) rather than taken
 * for other lines. Set it when that comparison shows they are the same; files stored before keep the choice they were
 * read with (`envelope.ts`).
 */
export const PONTO_REFERENCE_IS_BANKS = false;

/** The fixed reference of the link's statement of one day. */
export const linkStatementRef = (day: FinanceDate): string => `ponto:${day}`;

/** A line read whole: its day and its amount in minor units. */
export interface LinkLine {
  tx: PontoTransaction;
  day: FinanceDate;
  valueDay: FinanceDate | null;
  amount: number;
}

/**
 * Ponto's lines read in the account's currency, each once: with its Brussels day and exact amount, and those that
 * can't be read so (another currency, no day, an amount with more decimals than the currency has).
 */
export function readLines(
  transactions: readonly PontoTransaction[],
  currency: string,
): { lines: LinkLine[]; unreadable: PontoTransaction[] } {
  const exponent = knownCurrencyExponent(currency);
  const lines: LinkLine[] = [];
  const unreadable: PontoTransaction[] = [];
  // Pages read while Ponto adds lines can give one twice: it is one line.
  const ids = new Set<string>();
  for (const tx of transactions) {
    if (ids.has(tx.id)) continue;
    ids.add(tx.id);
    const amount =
      exponent === null || tx.amount === null || tx.currency !== currency
        ? null
        : decimalToMinor(tx.amount, exponent);
    if (amount === null || !tx.executionDate) {
      unreadable.push(tx);
      continue;
    }
    lines.push({
      tx,
      day: brusselsDay(tx.executionDate),
      valueDay: tx.valueDate ? brusselsDay(tx.valueDate) : null,
      amount,
    });
  }
  return { lines: lines.sort(byBooking), unreadable };
}

/** By booking time, then Ponto's id: plain code-unit order, the same on every box whatever its locale. */
const plain = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function byBooking(a: LinkLine, b: LinkLine): number {
  return plain(a.tx.executionDate ?? '', b.tx.executionDate ?? '') || plain(a.tx.id, b.tx.id);
}

/**
 * The sum of Ponto's lines not booked yet, each once, in the account's currency: they may have no day yet, so none is
 * needed. Null when one can't be read so (another currency, an amount it can't read): then the sum isn't known.
 */
export function pendingSum(transactions: readonly PontoTransaction[], currency: string): number | null {
  const exponent = knownCurrencyExponent(currency);
  if (exponent === null) return null;
  const ids = new Set<string>();
  const amounts: { amount: number }[] = [];
  for (const tx of transactions) {
    if (ids.has(tx.id)) continue;
    ids.add(tx.id);
    const amount =
      tx.amount !== null && tx.currency === currency ? decimalToMinor(tx.amount, exponent) : null;
    if (amount === null) return null;
    amounts.push({ amount });
  }
  return sumOf(amounts);
}

/** The sum of some lines, or null past what Whombat counts to the cent. */
export function sumOf(lines: readonly { amount: number }[]): number | null {
  try {
    return sumMinor(lines.map((l) => l.amount));
  } catch (error) {
    if (error instanceof MoneyRangeError) return null;
    throw error;
  }
}

const clip = (value: string | null, max: number): string | null =>
  value === null ? null : value.length > max ? value.slice(0, max) : value;

/** A line as the guard between a statement file and the link weighs it (`../bank/mixed-sources.ts`). */
export function mixedLineOf(l: LinkLine, referenceIsBanks: boolean): MixedLine {
  const counterparty = normalizeIban(l.tx.counterpartReference);
  return {
    day: l.day,
    amount: l.amount,
    bankRef: referenceIsBanks ? ownReference(clip(l.tx.internalReference, 80)) : null,
    counterpartyIban: counterparty && isValidIban(counterparty) ? counterparty : null,
  };
}

function entryOf(
  l: LinkLine,
  iban: string,
  currency: string,
  seen: { lines: Map<string, number>; movements: Map<string, number> },
  position: number,
  referenceIsBanks: boolean,
): CamtEntry {
  const t = l.tx;
  const counterparty = normalizeIban(t.counterpartReference);
  const e2e = t.endToEndId && t.endToEndId.toUpperCase() !== 'NOTPROVIDED' ? clip(t.endToEndId, 80) : null;
  const said = {
    bookingDate: l.day,
    valueDate: l.valueDay,
    amount: l.amount,
    bankReference: referenceIsBanks ? clip(t.internalReference, 80) : null,
    endToEndId: e2e,
    counterpartyIban: counterparty && isValidIban(counterparty) ? counterparty : null,
    description: clip(t.remittanceInformation ?? t.description ?? t.additionalInformation ?? '', 500) ?? '',
  };
  const count = (counts: Map<string, number>, key: string) => {
    const n = counts.get(key) ?? 0;
    counts.set(key, n + 1);
    return n;
  };
  const key = lineKey(iban, currency, said);
  const occurrence = count(seen.lines, key);
  return {
    ...said,
    currency,
    counterpartyName: clip(t.counterpartName, 200),
    transactionCount: null,
    lineHash: lineHashOf(key, occurrence),
    occurrence,
    movementOccurrence: count(seen.movements, movementKey(iban, currency, said)),
    path: `transactions/${t.id}`,
    position,
    providerTxId: t.id,
    providerRef: clip(t.internalReference, 80),
  };
}

/**
 * The statements of the days `from`…`through` (only days with lines), each opening at the closing of the one before,
 * the first at `opening`; null when a sum goes past what Whombat counts to the cent. `referenceIsBanks` says whether
 * Ponto's `internalReference` is taken as the bank's own reference (the switch's value when the days were read).
 */
export function dayStatements(
  iban: string,
  currency: string,
  lines: readonly LinkLine[],
  from: FinanceDate,
  through: FinanceDate,
  opening: number,
  referenceIsBanks: boolean,
): CamtStatement[] | null {
  const byDay = new Map<FinanceDate, LinkLine[]>();
  for (const l of lines)
    if (l.day >= from && l.day <= through) byDay.set(l.day, [...(byDay.get(l.day) ?? []), l]);
  const statements: CamtStatement[] = [];
  let running = opening;
  for (const day of [...byDay.keys()].sort()) {
    const own = byDay.get(day) as LinkLine[];
    const seen = { lines: new Map<string, number>(), movements: new Map<string, number>() };
    const entries = own.map((l, i) => entryOf(l, iban, currency, seen, i + 1, referenceIsBanks));
    const total = sumOf([{ amount: running }, ...entries]);
    if (total === null) return null;
    statements.push({
      statementRef: linkStatementRef(day),
      sequence: null,
      iban,
      currency,
      fromDate: day,
      toDate: day,
      fromAt: null,
      toAt: null,
      openingBalance: running,
      closingBalance: total,
      entries,
      balanced: true,
      skipped: 0,
      problems: [],
    });
    running = total;
  }
  return statements;
}
