/**
 * Ponto's answers read whole and exactly (docs/architecture/finance.md, “The bank link”). Ponto writes amounts and
 * balances as JSON numbers (`"amount": -12.5`); a number read the usual way can lose a cent past 2^53 or round a long
 * fraction, so every money field is read from its own text in the answer (`JSON.parse`'s `context.source`) and turned
 * into minor units with the currency's decimals, never through a float. A field Ponto leaves out or can't be read is
 * null, never made up.
 *
 * Field names as Ponto's API reference gives them (https://documentation.myponto.com/api, read 3 December 2026):
 * an account's `reference` (its IBAN when `referenceType` is `IBAN`), `currency`, `currentBalance` and
 * `currentBalanceReferenceDate` (the time the balance is for), `subtype`,
 * `description`, `product`, `authorizationExpirationExpectedAt`, its `financialInstitution` relationship, and
 * `meta.synchronizedAt` and `meta.latestSynchronization`; a transaction's `id`, `amount`, `currency`, `executionDate`, `valueDate`,
 * `counterpartName`, `counterpartReference`, `remittanceInformation`, `description`, `additionalInformation`,
 * `endToEndId` and `internalReference`; a list's `links.next` and `meta.synchronizedAt`.
 */
import { isValidIban, normalizeIban } from '@whombat/core/finance';

/** Money fields whose JSON numbers are read from their own text. */
const MONEY = new Set(['amount', 'currentBalance', 'availableBalance', 'fee']);

type Reviver = (this: unknown, key: string, value: unknown, context?: { source?: string }) => unknown;

/**
 * A Ponto answer as JSON, its money fields kept as the decimal text Ponto wrote (`"-12.50"` stays `-12.50`), or null
 * when the text isn't JSON.
 */
export function pontoJson(text: string): unknown {
  const keep: Reviver = (key, value, context) =>
    MONEY.has(key) && typeof value === 'number' && context?.source ? context.source : value;
  try {
    return JSON.parse(text, keep as Parameters<typeof JSON.parse>[1]);
  } catch {
    return null;
  }
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const obj = (v: unknown): Obj => (isObj(v) ? v : {});
const text = (v: unknown, max = 500): string | null =>
  typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null;
/** A money field as decimal text: what `pontoJson` kept, or a string Ponto wrote. */
const decimal = (v: unknown): string | null =>
  typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v.trim()) ? v.trim() : null;
const instant = (v: unknown): string | null => {
  const t = text(v, 40);
  return t && Number.isFinite(Date.parse(t)) ? new Date(Date.parse(t)).toISOString() : null;
};

/** A currency code read whole: `EURO` is no currency, never `EUR`. */
const currencyOf = (v: unknown): string | null => {
  const t = text(v, 10)?.toUpperCase() ?? null;
  return t && /^[A-Z]{3}$/.test(t) ? t : null;
};

/** The last fetch Ponto made from the bank for an account or its lines, as its `meta` says. */
export interface PontoSync {
  /** When Ponto last fetched from the bank successfully. */
  synchronizedAt: string | null;
  /** The newest fetch's outcome: `success`, `error`, or another word Ponto uses (`pending`, `running`). */
  status: string | null;
  /** The newest fetch's error codes, when it failed (`authorizationInvalid`, `authorizationExpired`, …). */
  errors: string[];
}

function syncOf(meta: unknown): PontoSync {
  const m = obj(meta);
  const latest = obj(m.latestSynchronization);
  const attrs = isObj(latest.attributes) ? latest.attributes : latest;
  const errors = Array.isArray(attrs.errors)
    ? attrs.errors.flatMap((e) => {
        const code = text(obj(e).code, 80);
        return code ? [code] : [];
      })
    : [];
  return { synchronizedAt: instant(m.synchronizedAt), status: text(attrs.status, 40), errors };
}

export interface PontoAccount {
  id: string;
  /** Ponto's id of the bank, which says how that bank's balance counts lines not booked yet (`settle.ts`). */
  institution: string | null;
  iban: string | null;
  currency: string | null;
  /** The bank's own name for it: its description, else its product. */
  name: string;
  subtype: string | null;
  /** The account's current balance as Ponto wrote it (decimal text). */
  currentBalance: string | null;
  /** The time that balance is for (`currentBalanceReferenceDate`), as an instant; null when Ponto gave none. */
  balanceAt: string | null;
  /** When the bank's consent for it is expected to end. */
  consentEndsAt: string | null;
  sync: PontoSync;
}

function accountOf(data: unknown): PontoAccount | null {
  const d = obj(data);
  const id = text(d.id, 80);
  if (!id) return null;
  const a = obj(d.attributes);
  const reference = normalizeIban(text(a.reference, 60));
  const isIban = (text(a.referenceType, 20) ?? 'IBAN').toUpperCase() === 'IBAN';
  return {
    id,
    institution: text(obj(obj(obj(d.relationships).financialInstitution).data).id, 80),
    iban: isIban && reference && isValidIban(reference) ? reference : null,
    currency: currencyOf(a.currency),
    name: text(a.description, 120) ?? text(a.product, 120) ?? '',
    subtype: text(a.subtype, 40),
    currentBalance: decimal(a.currentBalance),
    balanceAt: instant(a.currentBalanceReferenceDate),
    consentEndsAt: instant(a.authorizationExpirationExpectedAt),
    sync: syncOf(d.meta),
  };
}

/**
 * A page's next address: null on the last page; undefined when it names one that can't be read (not text, or too long
 * to be Ponto's), so the page can't be followed and the read stops rather than end there.
 */
function nextOf(links: unknown): string | null | undefined {
  const v = obj(links).next;
  if (v === undefined || v === null) return null;
  return typeof v === 'string' && v.trim() && v.trim().length <= 4096 ? v.trim() : undefined;
}

/** The accounts of a `GET /accounts` page, and the next page's address. */
export function readAccounts(body: string): { accounts: PontoAccount[]; next: string | null } | null {
  const json = obj(pontoJson(body));
  if (!Array.isArray(json.data)) return null;
  const next = nextOf(json.links);
  if (next === undefined) return null;
  return { accounts: json.data.flatMap((d) => accountOf(d) ?? []), next };
}

/** One account's `GET /accounts/{id}`. */
export function readAccount(body: string): PontoAccount | null {
  return accountOf(obj(pontoJson(body)).data);
}

export interface PontoTransaction {
  id: string;
  /** Signed, as Ponto wrote it (decimal text): positive is money in. Null when it can't be read. */
  amount: string | null;
  currency: string | null;
  /** When the bank booked it, as an instant (its day is the Brussels day of it). */
  executionDate: string | null;
  valueDate: string | null;
  counterpartName: string | null;
  counterpartReference: string | null;
  remittanceInformation: string | null;
  description: string | null;
  additionalInformation: string | null;
  endToEndId: string | null;
  internalReference: string | null;
}

function transactionOf(data: unknown): PontoTransaction | null {
  const d = obj(data);
  const id = text(d.id, 80);
  if (!id) return null;
  const a = obj(d.attributes);
  return {
    id,
    amount: decimal(a.amount),
    currency: currencyOf(a.currency),
    executionDate: instant(a.executionDate),
    valueDate: instant(a.valueDate),
    counterpartName: text(a.counterpartName, 200),
    counterpartReference: text(a.counterpartReference, 60),
    remittanceInformation: text(a.remittanceInformation, 500),
    description: text(a.description, 500),
    additionalInformation: text(a.additionalInformation, 500),
    endToEndId: text(a.endToEndId, 80),
    internalReference: text(a.internalReference, 80),
  };
}

export interface PontoTransactionPage {
  transactions: PontoTransaction[];
  /**
   * Entries Whombat can't name: without an id, or (a booked line) without a day it can read. A page with one is
   * incomplete: a line is there that Whombat can't place, so nothing on it is weighed as all there is.
   */
  nameless: number;
  next: string | null;
  sync: PontoSync;
}

/**
 * A `GET /accounts/{id}/transactions` page (`booked`) or a `pending-transactions` page (`pending`, whose lines may have
 * no day yet); null when the answer isn't such a page.
 */
export function readTransactions(
  body: string,
  kind: 'booked' | 'pending' = 'booked',
): PontoTransactionPage | null {
  const json = obj(pontoJson(body));
  if (!Array.isArray(json.data)) return null;
  const transactions: PontoTransaction[] = [];
  let nameless = 0;
  for (const d of json.data) {
    const t = transactionOf(d);
    if (t && (kind === 'pending' || t.executionDate)) transactions.push(t);
    else nameless++;
  }
  const next = nextOf(json.links);
  if (next === undefined) return null;
  return { transactions, nameless, next, sync: syncOf(json.meta) };
}

/**
 * What the token answer grants: its scopes, lower case (`ai` reads accounts, `pi` starts payments), or null when the
 * answer names none (then nothing proves the token only reads).
 */
export function readTokenScopes(
  body: unknown,
): { token: string; expiresIn: number; scopes: string[] | null } | null {
  const b = obj(body);
  const token = typeof b.access_token === 'string' && b.access_token ? b.access_token : null;
  if (!token) return null;
  const expiresIn = typeof b.expires_in === 'number' && b.expires_in > 0 ? b.expires_in : 1800;
  const scopes =
    typeof b.scope === 'string'
      ? b.scope
          .toLowerCase()
          .split(/[\s,]+/)
          .filter(Boolean)
      : [];
  return { token, expiresIn, scopes: scopes.length > 0 ? scopes : null };
}
