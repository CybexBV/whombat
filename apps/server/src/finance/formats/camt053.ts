/**
 * ISO 20022 bank statements (camt.053, `BkToCstmrStmt`) as statements and their lines: the account, its opening and
 * closing balance, and per booked entry the signed amount, the dates, who paid or was paid, the remittance text and
 * the references a payment is matched on. Versions .001.02 up to .001.13 differ in where a few names sit; both places
 * are read.
 *
 * Every amount is read in the statement's own currency with that currency's decimals: an amount in another currency,
 * a currency whose decimals Whombat doesn't know, more decimals than the currency has, or a line booked outside the
 * statement's days is a problem of the statement (`problems`), never rounded or added up with the rest. So is a day, a
 * time or a status the file gives but that can't be read whole (`2026-01-01broken`, a status in words of the bank's own):
 * it is never taken for one the file left out, nor for the part of it that reads.
 *
 * A statement's start and end times (`FrDtTm`, `ToDtTm`, else the date-times of its opening and closing balance when
 * those give its days) are kept beside its days: they order statements of one day and tell them apart. A time without
 * a zone is read as UTC; one bank writes its times one way, so their order holds. Whether the end was written without a
 * zone is kept too (`toLocal`): such a time is a clock reading, and the bank link reads it as Brussels'. A zone is at
 * most 14 hours from UTC.
 * A date element that is there but empty (`<Dt></Dt>`, `<ValDt/>`) is unreadable, never taken for one left out.
 *
 * Every line gets a hash from what it says (not from the statement it came in), so the same line in an overlapping
 * statement, in this file or a later one, can be recognised as one already imported. Identical lines within one
 * statement (two coffees of the same price on one day) get a count in their hash, so they stay two. Which movement a
 * line is (`movementKey`): one with the bank's own reference is known by it, its day and its amount, whatever text
 * the export adds; any other by all it says. Whether a line is a movement stored before is the importer's to decide
 * (`../bank/repeats.ts`): a line without the bank's reference says too little to tell two movements apart on its own.
 */

import { createHash } from 'node:crypto';
import type { FinanceDate } from '@whombat/core';
import {
  decimalToMinor,
  isCalendarDate,
  isValidIban,
  knownCurrencyExponent,
  MoneyRangeError,
  normalizeIban,
  sumMinor,
} from '@whombat/core/finance';
import { placeAt } from './place';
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
  /**
   * How many payments the entry holds (summed over every `NtryDtls` of the larger of `Btch/NbOfTxs` and its `TxDtls`),
   * when more than one; null for a single payment or no details. Kept out of the line's identity (`lineKey`,
   * `lineHashOf`, statement fingerprint).
   */
  transactionCount: number | null;
  /** Stable over re-imports and overlapping statements: what the line says, plus its count among identical lines. */
  lineHash: string;
  /** Its count among the statement's identical lines before it, from 0: the count in its hash. */
  occurrence: number;
  /** Its count among the statement's lines of the same movement before it (`movementKey`), from 0. */
  movementOccurrence: number;
  /** Where the entry sits in the file. */
  path: string;
  /** Its place among the statement's entries, from 1, as problems name it. */
  position: number;
  /**
   * A line the bank link read (`../bank-link/days.ts`): the provider's own id for it, and the bank's reference as the
   * provider gives it. Absent for a line of a statement file; neither is part of the line's identity.
   */
  providerTxId?: string | null;
  providerRef?: string | null;
}

/** What keeps a statement from being imported as it is, and where (`statement S-1 line 3`). */
export interface CamtProblem {
  /**
   * `other_currency`: an amount in another currency than the statement's, or a currency whose decimals aren't known;
   * `unreadable`: an amount, sign or day that can't be read as the statement's (more decimals than its currency has,
   * a line booked outside its days); `too_large`: a sum past what Whombat counts to the cent.
   */
  code: 'other_currency' | 'unreadable' | 'too_large';
  at: string;
}

export interface CamtStatement {
  /** The bank's id for the statement, else one made from what it says (so two different statements never share it). */
  statementRef: string;
  /** The bank's sequence number for the statement, when given. */
  sequence: string | null;
  iban: string | null;
  currency: string | null;
  fromDate: FinanceDate | null;
  toDate: FinanceDate | null;
  /**
   * The statement's own start and end times as ISO instants, when its file gives them: `FrDtTm` and `ToDtTm`, else the
   * date-time of the balance that gives that end's day.
   */
  fromAt: string | null;
  toAt: string | null;
  /** Whether `toAt` was written without a zone (read as UTC here); null or absent without a `toAt`. */
  toLocal?: boolean | null;
  /** From the opening (OPBD, else PRCD) and closing (CLBD) booked balances. */
  openingBalance: number | null;
  closingBalance: number | null;
  entries: CamtEntry[];
  /** Whether the opening balance plus the entries gives the closing balance; null when a balance is missing. */
  balanced: boolean | null;
  /** Entries that weren't booked yet (pending, information only), left out. */
  skipped: number;
  /** What keeps it from being imported; its lines and balances with a problem are left out of the figures above. */
  problems: CamtProblem[];
}

export interface CamtFile {
  messageId: string | null;
  statements: CamtStatement[];
}

const clip = (value: string | null, max: number): string | null =>
  value === null ? null : value.length > max ? value.slice(0, max) : value;

/** A date from a `Dt` or `DtTm` element: the calendar day as written. */
function dateIn(element: XmlElement | null): FinanceDate | null {
  const day = dayIn(element);
  return day === 'unreadable' ? null : day;
}

/** The day `momentIn` reads. */
function dayIn(element: XmlElement | null): FinanceDate | null | 'unreadable' {
  const read = momentIn(element);
  return read === null || read === 'unreadable' ? read : read.day;
}

/**
 * The date or date-time an element gives in its `Dt` or `DtTm` (or in its own text, as older versions write it): null
 * when the element isn't there, `unreadable` when it is but gives no whole date or date-time. An empty one is there:
 * a bank that writes the element and leaves it empty hasn't left the day out.
 */
function momentIn(element: XmlElement | null): Moment | null | 'unreadable' {
  if (!element) return null;
  const date = kid(element, 'Dt');
  const dateTime = date ? null : kid(element, 'DtTm');
  const text = textOf(date ?? dateTime ?? element);
  if (text === null) return 'unreadable';
  return momentOf(text, date ? 'date' : dateTime ? 'time' : 'either') ?? 'unreadable';
}

const DATE_TEXT = /^(\d{4}-\d{2}-\d{2})(Z|[+-]\d{2}:\d{2})?$/;
const TIME_TEXT = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d+)?(Z|[+-](\d{2}):(\d{2}))?$/;

/**
 * A date or date-time read whole: its calendar day as written, its instant when it gives a time, and `local` when that
 * time was written without a zone (its instant is then read as UTC).
 */
export interface Moment {
  day: FinanceDate;
  at: string | null;
  local?: true;
}

/**
 * A supplied date (`2026-01-05`, a zone allowed) or date-time (`2026-01-05T12:00:00`, fractions and a zone allowed),
 * read whole; null when any of it doesn't read. `as` says which the field holds; `either` for a field that may hold both.
 */
export function momentOf(text: string, as: 'date' | 'time' | 'either'): Moment | null {
  if (as !== 'time') {
    const date = DATE_TEXT.exec(text);
    if (date) {
      const zone = date[2];
      if (!isCalendarDate(date[1]) || (zone && zone !== 'Z' && !zoneFits(zone))) return null;
      return { day: date[1] as FinanceDate, at: null };
    }
    if (as === 'date') return null;
  }
  const m = TIME_TEXT.exec(text);
  if (!m) return null;
  const [, day, hh, mm, ss, fraction, zone, zh, zm] = m;
  if (!isCalendarDate(day) || Number(hh) > 23 || Number(mm) > 59 || Number(ss) > 59) return null;
  if (zone && zone !== 'Z' && !zoneFits(zone)) return null;
  const [y, mo, d] = (day as string).split('-').map(Number) as [number, number, number];
  const millis = Number(`${(fraction ?? '.0').slice(1)}00`.slice(0, 3));
  const offset = !zone || zone === 'Z' ? 0 : (zone.startsWith('-') ? -1 : 1) * (Number(zh) * 60 + Number(zm));
  const utc = Date.UTC(y, mo - 1, d, Number(hh), Number(mm), Number(ss), millis) - offset * 60_000;
  return { day, at: new Date(utc).toISOString(), ...(zone ? {} : { local: true as const }) };
}

/** A zone's offset is at most 14 hours from UTC (`+14:00`, `-12:00`); `+14:59` is no zone a clock keeps. */
function zoneFits(zone: string): boolean {
  const [h, m] = zone.slice(1).split(':').map(Number) as [number, number];
  return m <= 59 && h * 60 + m <= 14 * 60;
}

/** The statuses of an entry the bank hasn't booked yet: left out. Any other but `BOOK` can't be read. */
const NOT_BOOKED = new Set(['PDNG', 'INFO', 'FUTR']);

type AmountRead = { ok: true; value: number } | { ok: false; code: CamtProblem['code'] };

/**
 * An amount and its sign from `Amt` and `CdtDbtInd` beside it, in the statement's currency: null when there is no
 * amount at all. An amount in another currency, in a currency whose decimals aren't known, with more decimals than its
 * currency has or without a sign is a problem, never a guess.
 */
function signedAmount(holder: XmlElement | null, currency: string | null): AmountRead | null {
  const amountElement = kid(holder, 'Amt');
  if (!amountElement) return null;
  const written = attr(amountElement, 'Ccy')?.trim().toUpperCase() ?? currency;
  const exponent = knownCurrencyExponent(written);
  if (!written || written !== currency || exponent === null) return { ok: false, code: 'other_currency' };
  const text = textOf(amountElement);
  if (!text || !/^\d+(\.\d+)?$/.test(text)) return { ok: false, code: 'unreadable' };
  const value = decimalToMinor(text, exponent);
  if (value === null) {
    const decimals = (text.split('.')[1] ?? '').replace(/0+$/, '').length;
    return { ok: false, code: decimals > exponent ? 'unreadable' : 'too_large' };
  }
  const indicator = textAt(holder, 'CdtDbtInd');
  if (indicator === 'DBIT') return { ok: true, value: -value };
  if (indicator === 'CRDT') return { ok: true, value };
  return { ok: false, code: 'unreadable' };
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
  const written = (
    textAt(account, 'Ccy') ??
    attr(kid(opening ?? closing, 'Amt'), 'Ccy') ??
    attr(kidsAt(element, 'Ntry', 'Amt')[0], 'Ccy')
  )
    ?.trim()
    .toUpperCase();
  const currency = written && /^[A-Z]{3}$/.test(written) ? written : null;
  const ownRef = clip(textAt(element, 'Id') ?? textAt(element, 'ElctrncSeqNb'), 80);
  // Where a problem sits, by the bank's id, or the statement's place in the file until its own ref is known. A long id
  // is shortened inside the label, so the line it is about stays said.
  const name = ownRef ?? index + 1;
  const label = placeAt`statement ${name}`;
  const problems: CamtProblem[] = [];
  const problem = (code: CamtProblem['code'], at: string) => problems.push({ code, at });
  if (currency && knownCurrencyExponent(currency) === null) problem('other_currency', label);
  const balance = (holder: XmlElement | null, at: string): number | null => {
    const read = signedAmount(holder, currency);
    if (read && !read.ok) problem(read.code, at);
    return read?.ok ? read.value : null;
  };
  const openingBalance = balance(opening, placeAt`statement ${name} opening`);
  const closingBalance = balance(closing, placeAt`statement ${name} closing`);

  let skipped = 0;
  const entries: CamtEntry[] = [];
  const seen = { lines: new Map<string, number>(), movements: new Map<string, number>() };
  for (const [n, ntry] of kids(element, 'Ntry').entries()) {
    // Older versions write the status as text, newer ones in a code element. A status element without either (one in
    // the bank's own words, `Prtry`) gives a status Whombat can't read: never taken for booked.
    const sts = kid(ntry, 'Sts');
    const status = sts ? (textAt(sts, 'Cd') ?? textOf(sts) ?? 'unreadable') : null;
    if (status && status !== 'BOOK') {
      // A status it can't read is no reason to leave the line out unseen.
      if (!NOT_BOOKED.has(status)) problem('unreadable', placeAt`statement ${name} line ${n + 1}`);
      skipped++;
      continue;
    }
    const read = signedAmount(ntry, currency);
    if (!read?.ok) {
      problem(read?.code ?? 'unreadable', placeAt`statement ${name} line ${n + 1}`);
      continue;
    }
    if (dayIn(kid(ntry, 'BookgDt')) === 'unreadable' || dayIn(kid(ntry, 'ValDt')) === 'unreadable') {
      problem('unreadable', placeAt`statement ${name} line ${n + 1}`);
      continue;
    }
    entries.push(entryOf(ntry, read.value, iban, currency as string, seen, n + 1));
  }

  const range = kid(element, 'FrToDt');
  // The statement's days and times as it gives them; one it gives that can't be read whole is never made up from its
  // balances or lines. A `FrToDt` with neither end is one given empty.
  const given = [rangeEnd(range, 'Fr'), rangeEnd(range, 'To')];
  const opened = momentIn(kid(opening, 'Dt'));
  const closed = momentIn(kid(closing, 'Dt'));
  if (
    given.some((read) => read === 'unreadable') ||
    (range && given.every((read) => read === null)) ||
    opened === 'unreadable' ||
    closed === 'unreadable'
  )
    problem('unreadable', placeAt`statement ${name} dates`);
  const [start, end] = given.map((read) => (read === 'unreadable' ? null : read));
  // An end `FrToDt` doesn't give is the balance's there: its day, and its time when it gives one (two exports of one
  // day told apart only by the times on their balances stay two).
  const [first, last] = [
    given[0] === null && opened !== 'unreadable' ? opened : null,
    given[1] === null && closed !== 'unreadable' ? closed : null,
  ];
  const bookingDates = entries
    .map((e) => e.bookingDate)
    .filter((d): d is string => !!d)
    .sort();
  const fromDate = start?.day ?? first?.day ?? bookingDates[0] ?? null;
  const toDate = end?.day ?? last?.day ?? bookingDates[bookingDates.length - 1] ?? null;
  // Both balances stamped with one moment (the time the file was made) bound no hours: no times rather than an hour
  // that would set it apart from every other export of the day.
  const stamped = first?.at != null && first.at === last?.at;
  const fromAt = start?.at ?? (stamped ? null : first?.at) ?? null;
  const toAt = end?.at ?? (stamped ? null : last?.at) ?? null;
  const toLocal = toAt === null ? null : (end?.at ? end : last)?.local === true;
  if (fromAt && toAt && fromAt > toAt) problem('unreadable', placeAt`statement ${name} dates`);
  if (fromDate && toDate && fromDate > toDate) problem('unreadable', placeAt`statement ${name} dates`);
  // A line booked outside the statement's days isn't part of what its balances say.
  for (const e of entries)
    if (e.bookingDate && ((fromDate && e.bookingDate < fromDate) || (toDate && e.bookingDate > toDate)))
      problem('unreadable', placeAt`statement ${name} line ${e.position}`);
  let balanced: boolean | null = null;
  if (openingBalance !== null && closingBalance !== null && problems.length === 0) {
    try {
      balanced = sumMinor([openingBalance, ...entries.map((e) => e.amount)]) === closingBalance;
    } catch (error) {
      if (!(error instanceof MoneyRangeError)) throw error;
      problem('too_large', label);
    }
  }
  return {
    statementRef:
      ownRef ??
      contentRef(iban, currency, [fromDate, toDate, fromAt, toAt], openingBalance, closingBalance, entries),
    sequence: clip(textAt(element, 'ElctrncSeqNb') ?? textAt(element, 'LglSeqNb'), 40),
    iban: iban && isValidIban(iban) ? iban : null,
    currency,
    fromDate,
    toDate,
    fromAt,
    toAt,
    toLocal,
    openingBalance,
    closingBalance,
    entries,
    balanced,
    skipped,
    problems,
  };
}

/**
 * The reference of a statement whose bank gave it none: made from what it says, its times included when it gives them,
 * so the same statement exported again gets the same one, and another statement never does (a fixed `statement-1`
 * would make every later one look imported; a morning and an afternoon export that say the same are two). One without
 * times gets the reference it always had.
 */
function contentRef(
  iban: string | null,
  currency: string | null,
  [fromDate, toDate, fromAt, toAt]: [FinanceDate | null, FinanceDate | null, string | null, string | null],
  opening: number | null,
  closing: number | null,
  entries: readonly CamtEntry[],
): string {
  const said = [iban, currency, fromDate, toDate, opening, closing, entries.map((e) => e.lineHash)];
  const digest = createHash('sha256')
    .update(JSON.stringify(fromAt === null && toAt === null ? said : [...said, fromAt, toAt]))
    .digest('hex');
  return `auto-${digest.slice(0, 32)}`;
}

/**
 * One end of `FrToDt`: its date-time (`FrDtTm`, `ToDtTm`), else its date (`FrDt`, `ToDt`); null when it gives none,
 * `unreadable` when the one it gives doesn't read whole, an empty one included.
 */
function rangeEnd(range: XmlElement | null, end: 'Fr' | 'To'): Moment | null | 'unreadable' {
  const time = kid(range, `${end}DtTm`);
  const element = time ?? kid(range, `${end}Dt`);
  if (!element) return null;
  const text = textOf(element);
  if (text === null) return 'unreadable';
  return momentOf(text, time ? 'time' : 'date') ?? 'unreadable';
}

/** Upper bound for Postgres `integer` (`transaction_count`). */
const MAX_TRANSACTION_COUNT = 2_147_483_647;

/**
 * How many payments an entry holds: summed over every `NtryDtls` of the larger of its declared count (`Btch/NbOfTxs`)
 * and its `TxDtls` count. Null when 0 or 1 (a single payment or no details).
 */
function entryTransactionCount(ntry: XmlElement): number | null {
  let total = 0;
  for (const detail of kids(ntry, 'NtryDtls')) {
    const txCount = kids(detail, 'TxDtls').length;
    const declaredText = textAt(detail, 'Btch', 'NbOfTxs');
    const declared = declaredText && /^\d+$/.test(declaredText) ? Number(declaredText) : 0;
    const validDeclared =
      Number.isSafeInteger(declared) && declared > 0 && declared <= MAX_TRANSACTION_COUNT ? declared : 0;
    total += Math.max(validDeclared, txCount);
    if (total > MAX_TRANSACTION_COUNT) return MAX_TRANSACTION_COUNT;
  }
  return total > 1 ? total : null;
}

function entryOf(
  ntry: XmlElement,
  amount: number,
  iban: string | null,
  currency: string,
  seen: { lines: Map<string, number>; movements: Map<string, number> },
  position: number,
): CamtEntry {
  const details = kidsAt(ntry, 'NtryDtls', 'TxDtls');
  const transactionCount = entryTransactionCount(ntry);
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
  const bookingDate = dateIn(kid(ntry, 'BookgDt'));
  const valueDate = dateIn(kid(ntry, 'ValDt'));
  const said = { bookingDate, valueDate, amount, bankReference, endToEndId, counterpartyIban, description };
  const count = (counts: Map<string, number>, key: string) => {
    const n = counts.get(key) ?? 0;
    counts.set(key, n + 1);
    return n;
  };
  const key = lineKey(iban, currency, said);
  const occurrence = count(seen.lines, key);
  const movementOccurrence = count(seen.movements, movementKey(iban, currency, said));
  return {
    amount,
    currency,
    bookingDate,
    valueDate,
    counterpartyName,
    counterpartyIban,
    description,
    endToEndId,
    bankReference,
    transactionCount,
    lineHash: lineHashOf(key, occurrence),
    occurrence,
    movementOccurrence,
    path: pathOf(ntry),
    position,
  };
}

/** What a line says, as its hash is made from: the same for a line stored before, read back from its row. */
export function lineKey(
  iban: string | null,
  currency: string,
  line: {
    bookingDate: FinanceDate | null;
    valueDate: FinanceDate | null;
    amount: number;
    bankReference: string | null;
    endToEndId: string | null;
    counterpartyIban: string | null;
    description: string;
  },
): string {
  return JSON.stringify([
    iban,
    currency,
    line.bookingDate,
    line.valueDate,
    line.amount,
    line.bankReference,
    line.endToEndId,
    line.counterpartyIban,
    line.description,
  ]);
}

/**
 * What some banks write where they have no reference of their own (`NONREF` from the older MT940 exports,
 * `NOTPROVIDED`): no reference, so it never makes two movements one.
 */
const NO_REFERENCE = new Set(['NONREF', 'NOTPROVIDED']);

/** The bank's own reference of a line as it identifies the movement: null when there is none, or a placeholder. */
export function ownReference(bankReference: string | null): string | null {
  return bankReference !== null && !NO_REFERENCE.has(bankReference.trim().toUpperCase())
    ? bankReference
    : null;
}

/**
 * Which movement a line is, as it is matched with the lines of other statements. The bank's own reference names one
 * movement: a line with it is that movement on its day for its amount, whatever optional text (the remittance words,
 * the counterparty, the payer's end-to-end id) an export adds or leaves out. Any other line is what it says, all of it
 * (`lineKey`); a payer's end-to-end id is part of that, never enough to make two lines one.
 */
export function movementKey(
  iban: string | null,
  currency: string,
  line: Parameters<typeof lineKey>[2],
): string {
  const ref = ownReference(line.bankReference);
  return ref === null
    ? lineKey(iban, currency, line)
    : JSON.stringify([iban, currency, 'bank', ref, line.bookingDate, line.amount]);
}

/** The hash of a line from what it says and its count among the statement's identical lines. */
export const lineHashOf = (key: string, occurrence: number): string =>
  createHash('sha256').update(`${key}#${occurrence}`).digest('hex');
