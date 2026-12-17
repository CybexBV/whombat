/**
 * Shared helpers for the accountant document readers: empty shapes, safe date and numeric parsing, identifier
 * normalisation, fact capping and media-type sniffing. Keeps each format reader small and free of DB imports.
 */
import {
  type AccountantDocKind,
  type AccountantFact,
  type AccountantFileProblem,
  type AccountantIdentifiers,
  type AccountantTopic,
  contentTypeForName,
  FINANCE_ACCOUNTANT_FACTS_MAX,
} from '@whombat/core';
import {
  accountantDescribedTopic,
  accountantEntrypoint,
  accountantEntrypointKind,
  accountantIsPersonal,
  isDutchVatNumber,
  roundDiv,
} from '@whombat/core/finance';
import { sniffBuffer } from '../../../files/sniff';
import { placeAt } from '../../formats/place';
import type { AccountantRead } from './types';

export function emptyIdentifiers(): AccountantIdentifiers {
  return { vatNumbers: [], rsins: [], kvks: [], names: [], privatePerson: false };
}

/**
 * Whether a file read by its words keeps nothing of them as a person's own: a citizen service number in it, or the
 * words of a person's income tax (its return, or an approval, receipt or assessment of it) unless the owner said it is
 * something else. Only the number itself makes the file a person's (`privatePerson`), so the owner can still say what a
 * file taken for one by its words is.
 */
export function personalByWords(
  identifiers: AccountantIdentifiers,
  read: { kind: AccountantDocKind; topic: AccountantTopic },
  describedAs: AccountantDocKind | undefined,
): boolean {
  if (identifiers.privatePerson) return true;
  if (describedAs === undefined) return accountantIsPersonal(read);
  // As the owner's answer makes it: a paper of that income tax stays one, a letter or another filing doesn't.
  return accountantIsPersonal({
    kind: describedAs,
    topic: accountantDescribedTopic({ topic: read.topic, privatePerson: false }, describedAs),
  });
}

export function emptyRead(overrides: Partial<AccountantRead> = {}): AccountantRead {
  return {
    kind: 'other',
    topic: 'other',
    role: 'attachment',
    readSource: null,
    sure: false,
    period: null,
    fiscalYear: null,
    reference: null,
    stampedAt: null,
    identifiers: emptyIdentifiers(),
    facts: [],
    problems: [],
    pages: null,
    submission: null,
    ...overrides,
  };
}

/** Whether a string contains any ASCII C0 control character or DEL. */
export function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i);
    if (c < 0x20 || c === 0x7f) return true;
  }
  return false;
}

/** Shortens a problem location (`at`) to the contract's 80-char limit and strips control characters. */
export function safePlace(value: string | null | undefined): string | null {
  if (!value) return null;
  let cleaned = '';
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i);
    cleaned += c < 0x20 || c === 0x7f ? ' ' : value[i];
  }
  const trimmed = cleaned.replace(/ {2,}/g, ' ').trim();
  if (!trimmed) return null;
  return placeAt`${trimmed}`;
}

export function addUnique(list: string[], value: string, max: number): void {
  if (list.length >= max || list.includes(value)) return;
  list.push(value);
}

/** Normalises a Dutch VAT / omzetbelasting number (adding `NL` when a filing writes only `123456782B01`). */
export function normalizeVatNumber(raw: string): string | null {
  const compact = raw.replace(/[\s.]/g, '').toUpperCase();
  const withPrefix = /^\d{9}B\d{2}$/.test(compact) ? `NL${compact}` : compact;
  return isDutchVatNumber(withPrefix) ? withPrefix : null;
}

export function mergeIdentifiers(
  target: AccountantIdentifiers,
  extra: AccountantIdentifiers,
): AccountantIdentifiers {
  if (target.privatePerson || extra.privatePerson) {
    return { vatNumbers: [], rsins: [], kvks: [], names: [], privatePerson: true };
  }
  const out: AccountantIdentifiers = {
    vatNumbers: [...target.vatNumbers],
    rsins: [...target.rsins],
    kvks: [...target.kvks],
    names: [...target.names],
    privatePerson: false,
  };
  for (const v of extra.vatNumbers) addUnique(out.vatNumbers, v, 10);
  for (const r of extra.rsins) addUnique(out.rsins, r, 10);
  for (const k of extra.kvks) addUnique(out.kvks, k, 10);
  for (const n of extra.names) addUnique(out.names, n.slice(0, 200), 5);
  return out;
}

function daysInMonth(year: number, month: number): number {
  if (month === 2) return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 29 : 28;
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

export function isValidFinanceDate(date: string): boolean {
  const m = /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.exec(date);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  return year >= 1900 && year <= 2999 && day <= daysInMonth(year, month);
}

/** Reads an ISO date (`YYYY-MM-DD`, optionally followed by a time/zone) and validates the calendar day. */
export function extractIsoDate(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const s = raw.trim();
  const m = /^(\d{4}-\d{2}-\d{2})(?:$|T|Z|[+-]\d{2}:\d{2})/.exec(s);
  if (!m) return null;
  const date = m[1] as string;
  return isValidFinanceDate(date) ? date : null;
}

/** Normalises a filing timestamp (`YYYYMMDDhhmm` from BD XBRL or ISO datetime) to at most 40 chars. */
export function normalizeStamp(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const s = raw.trim();
  if (!s) return null;
  const compact = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?$/.exec(s);
  if (compact) {
    const date = `${compact[1]}-${compact[2]}-${compact[3]}`;
    const hh = Number(compact[4]);
    const mm = Number(compact[5]);
    const ss = compact[6] ? Number(compact[6]) : 0;
    if (isValidFinanceDate(date) && hh <= 23 && mm <= 59 && ss <= 59) {
      return `${date}T${compact[4]}:${compact[5]}:${String(ss).padStart(2, '0')}`;
    }
  }
  return s.slice(0, 40);
}

/**
 * Parses an XBRL or iXBRL decimal number into integer minor units using BigInt arithmetic.
 * Respects `scale` (power-of-10 multiplier in iXBRL), `sign="-"` negation, `decimals` accuracy and currency exponent.
 */
export function parseXbrlNumeric(
  decimalText: string,
  options: { exponent: number; scale?: number; decimals?: string | null; negate?: boolean },
): number | null {
  const cleaned = decimalText.replace(/−/g, '-').trim();
  const m = /^([+-]?)(\d+)(?:\.(\d+))?$/.exec(cleaned);
  if (!m) return null;
  const [, rawSign = '', whole = '0', frac = ''] = m;
  if (whole.length + frac.length > 30) return null;

  const scale = options.scale ?? 0;
  if (!Number.isInteger(scale) || scale < -12 || scale > 12) return null;

  const exponent = options.exponent;
  const digits = BigInt(whole + frac);
  const shift = scale + exponent - frac.length;
  let minor: bigint;
  if (shift >= 0) {
    minor = digits * 10n ** BigInt(shift);
  } else {
    minor = roundDiv(digits, 10n ** BigInt(-shift));
  }

  // Respect XBRL `decimals` when it is a non-negative integer less precise than the currency's minor unit.
  const rawDecimals = options.decimals?.trim();
  if (rawDecimals && rawDecimals.toUpperCase() !== 'INF') {
    if (!/^-?\d+$/.test(rawDecimals)) return null;
    const dec = Number(rawDecimals);
    if (dec >= 0 && dec < exponent) {
      const step = 10n ** BigInt(exponent - dec);
      minor = roundDiv(minor, step) * step;
    }
  }

  let negative = rawSign === '-';
  if (options.negate) negative = !negative;
  const signed = negative ? -minor : minor;
  if (signed > BigInt(Number.MAX_SAFE_INTEGER) || signed < BigInt(Number.MIN_SAFE_INTEGER)) return null;
  return Number(signed) || 0;
}

/** Caps a file's facts at `FINANCE_ACCOUNTANT_FACTS_MAX`, adding `too_many_facts` when truncated. */
export function capFacts(
  facts: AccountantFact[],
  problems: AccountantFileProblem[],
): { facts: AccountantFact[]; problems: AccountantFileProblem[] } {
  if (facts.length <= FINANCE_ACCOUNTANT_FACTS_MAX) return { facts, problems };
  return {
    facts: facts.slice(0, FINANCE_ACCOUNTANT_FACTS_MAX),
    problems: [...problems, { code: 'too_many_facts', at: null }],
  };
}

const LATIN1_DECODER = new TextDecoder('latin1');

/**
 * Safely peeks for an `nltaxonomie.nl` entry point URI in the head of an unsafe XML/iXBRL file (e.g. one refused for
 * `<!DOCTYPE`) without expanding entities or fetching anything.
 */
export function peekEntrypointKind(
  bytes: Uint8Array,
): { kind: AccountantDocKind; topic: AccountantRead['topic']; role: AccountantRead['role'] } | null {
  const head = LATIN1_DECODER.decode(bytes.subarray(0, 8192));
  const re = /https?:\/\/(?:www\.)?nltaxonomie\.nl\/[^\s"'<>]{1,360}/gi;
  for (let m = re.exec(head); m !== null; m = re.exec(head)) {
    const ep = accountantEntrypoint(m[0]);
    if (!ep) continue;
    const mapped = accountantEntrypointKind(ep);
    if (mapped) {
      return {
        kind: mapped.kind,
        topic: mapped.topic,
        role: mapped.kind === 'accountant_report' ? 'report' : 'main',
      };
    }
  }
  return null;
}

const BY_EXTENSION: Readonly<Record<string, string>> = {
  xbrl: 'application/xml',
  xml: 'application/xml',
  xhtml: 'application/xhtml+xml',
  html: 'text/html',
  htm: 'text/html',
  pdf: 'application/pdf',
  msg: 'application/vnd.ms-outlook',
  json: 'application/json',
  zip: 'application/zip',
  xbri: 'application/zip',
  txt: 'text/plain',
};

/** Sniffs a file's media type from its bytes (falling back to extension for formats magic bytes don't tell). */
export function sniffAccountantMediaType(bytes: Buffer, name: string): string {
  const sniffed = sniffBuffer(bytes, name);
  const found = sniffed.ok ? sniffed.value.contentType : null;
  if (found && found !== 'application/octet-stream' && found !== 'text/plain') return found;
  const dot = name.lastIndexOf('.');
  const ext = dot >= 0 ? name.slice(dot + 1).toLowerCase() : '';
  return BY_EXTENSION[ext] ?? found ?? contentTypeForName(name) ?? 'application/octet-stream';
}
