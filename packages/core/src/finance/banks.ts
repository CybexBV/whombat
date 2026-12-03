/**
 * Dutch bank codes and bank-fee party checks: a bank-fee draft is `ready` only when its bank line names no party
 * other than the account's own bank (matched by the four-letter bank code in a Dutch IBAN). A counterparty name made
 * only of bank-fee words ("Service fee", "Bankkosten") names no party. Pure.
 */
import { normalizeIban, normalizeName } from './fields.js';

/** Words banks write on their own costs, Dutch and English, as whole words. */
export const BANK_COST_WORDS =
  /\b(kosten|bankkosten|betaalverkeer|betalingsverkeer|provisie|abonnementskosten|costs?|fees?|charges?|commission|service ?fee)\b/i;

const BANK_COST_WORDS_GLOBAL = new RegExp(BANK_COST_WORDS.source, 'gi');

/**
 * Known names (normalized with `normalizeName`) for the four-letter bank codes in Dutch IBANs (`NLxx<code>…`).
 * Kept short and explicit: an unknown bank code simply keeps named fee lines in `look` for the owner to check.
 */
export const DUTCH_BANK_NAMES: Readonly<Record<string, readonly string[]>> = {
  ABNA: ['abn amro', 'abn amro bank', 'abnamro', 'abn'],
  INGB: ['ing', 'ing bank', 'ingb'],
  RABO: ['rabobank', 'rabo', 'cooperatieve rabobank', 'cooperatieve rabobank ua', 'rabobank nederland'],
  SNSB: ['sns', 'sns bank', 'de volksbank', 'volksbank'],
  ASNB: ['asn', 'asn bank', 'de volksbank', 'volksbank'],
  RBRB: ['regiobank', 'regio bank', 'de volksbank', 'volksbank'],
  VOPA: ['de volksbank', 'volksbank'],
  TRIO: ['triodos', 'triodos bank'],
  KNAB: ['knab', 'knab bank', 'aegon bank'],
  BUNQ: ['bunq', 'bunq bank'],
  FVLB: ['van lanschot', 'van lanschot kempen', 'f van lanschot'],
  HAND: ['handelsbanken', 'svenska handelsbanken'],
  DEUT: ['deutsche bank'],
  REVO: ['revolut', 'revolut bank'],
  BNGH: ['bng', 'bng bank'],
  NWAB: ['nwb', 'nwb bank', 'nederlandse waterschapsbank'],
  FRBK: ['friesland bank'],
};

/** The four-letter bank code in a Dutch IBAN (`NL91ABNA0417164300` → `ABNA`), or null for any other IBAN. */
export function dutchBankCode(iban: string | null | undefined): string | null {
  const norm = normalizeIban(iban);
  if (!norm?.startsWith('NL') || norm.length < 8) return null;
  const code = norm.slice(4, 8);
  return /^[A-Z]{4}$/.test(code) ? code : null;
}

/** Removes bank-fee words and punctuation to see what remains of a counterparty name. */
function withoutCostWords(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(BANK_COST_WORDS_GLOBAL, ' ')
    .replace(/[^A-Za-z0-9]+/g, ' ')
    .trim();
}

/** Whether `counterpartyName` names the bank whose Dutch IBAN is `accountIban`. */
export function isOwnBankName(
  counterpartyName: string | null | undefined,
  accountIban: string | null | undefined,
): boolean {
  const code = dutchBankCode(accountIban);
  if (!code || !counterpartyName) return false;
  const known = DUTCH_BANK_NAMES[code];
  if (!known) return false;
  const full = normalizeName(counterpartyName);
  if (full && known.includes(full)) return true;
  const stripped = normalizeName(withoutCostWords(counterpartyName));
  return stripped !== null && known.includes(stripped);
}

/**
 * The party a bank-fee line names when it isn't the account's own bank, or null when the line names no party (empty,
 * made only of bank-fee words such as "Service fee", or naming the account's own bank).
 */
export function bankFeeNamedParty(
  counterpartyName: string | null | undefined,
  accountIban: string | null | undefined,
): string | null {
  const trimmed = counterpartyName?.trim();
  if (!trimmed) return null;
  if (!withoutCostWords(trimmed)) return null;
  if (isOwnBankName(trimmed, accountIban)) return null;
  return trimmed;
}
