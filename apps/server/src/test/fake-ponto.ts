/**
 * Ponto's API as the bank link reads it, by URL, for the bank link's tests (docs/architecture/finance.md, “The bank
 * link”): the token answer, the accounts and their booked and pending lines, each made from the answers recorded in
 * `finance/bank-link/fixtures` (Ponto's own shape, field for field) with the test's accounts and lines in them. Amounts
 * go out as JSON numbers written as the test gives them (`-121.00`), as Ponto writes them. Lines are listed newest
 * first and paged by `page[limit]` and `links.next`; every request is kept in `calls`.
 */
import { readFileSync } from 'node:fs';
import type { FetchLike } from '../finance/bank-link/ponto';
import { PONTO_API } from '../finance/bank-link/ponto';

const fixture = (name: string) =>
  JSON.parse(readFileSync(new URL(`../finance/bank-link/fixtures/${name}`, import.meta.url), 'utf8'));

const ACCOUNT = fixture('ponto-account.json').data;
const TRANSACTION = fixture('ponto-transactions.json').data[0];
const LIST_META = fixture('ponto-transactions.json').meta;
const TOKEN = fixture('ponto-token.json');

export interface FakePontoAccount {
  id: string;
  iban: string;
  currency?: string;
  /** The current balance as Ponto writes it (`1234.50`). */
  balance: string;
  synchronizedAt: string;
  consentEndsAt?: string | null;
  /** The newest fetch failed with these codes (`authorizationExpired`). */
  syncErrors?: string[];
  subtype?: string;
}

export interface FakePontoLine {
  id: string;
  /** Signed, as Ponto writes it (`-121.00`). */
  amount: string;
  /** When the bank booked it: an instant, or a Brussels day (taken at noon). */
  booked: string;
  currency?: string;
  counterpartName?: string | null;
  counterpartReference?: string | null;
  remittance?: string;
  internalReference?: string | null;
}

const instant = (at: string) => (/^\d{4}-\d{2}-\d{2}$/.test(at) ? `${at}T11:00:00.000Z` : at);

/** JSON text with the money fields written as the number Ponto would write. */
function withNumbers(value: unknown): string {
  return JSON.stringify(value).replace(/"__num:(-?\d+(?:\.\d+)?)"/g, '$1');
}

export class FakePonto {
  readonly base = PONTO_API;
  /** Valid client ID and secret. */
  readonly clients = new Map<string, string>([['client-0001', 'secret-0001']]);
  scope = 'ai';
  /** Answer every call after the token with this status instead (an outage). */
  failWith: number | null = null;
  readonly accounts: FakePontoAccount[] = [];
  readonly lines = new Map<string, FakePontoLine[]>();
  readonly pending = new Map<string, FakePontoLine[]>();
  readonly calls: string[] = [];
  pageSize = 100;

  account(a: FakePontoAccount): FakePontoAccount {
    this.accounts.push(a);
    this.lines.set(a.id, this.lines.get(a.id) ?? []);
    return a;
  }

  book(accountId: string, ...lines: FakePontoLine[]): void {
    this.lines.set(accountId, [...(this.lines.get(accountId) ?? []), ...lines]);
  }

  readonly fetch: FetchLike = async (url, init) => {
    this.calls.push(`${init.method ?? 'GET'} ${url}`);
    const u = new URL(url);
    if (u.pathname === '/oauth2/token') return this.token(init);
    if (this.failWith) return new Response('{}', { status: this.failWith });
    const parts = u.pathname.split('/').filter(Boolean).map(decodeURIComponent);
    if (parts[0] !== 'accounts') return new Response('{}', { status: 404 });
    const [, id, list] = parts;
    if (!id) return this.json({ data: this.accounts.map((a) => this.accountData(a)), links: {}, meta: {} });
    const account = this.accounts.find((a) => a.id === id);
    if (!account) return new Response('{}', { status: 404 });
    if (!list) return this.json({ data: this.accountData(account) });
    const all = (list === 'pending-transactions' ? this.pending : this.lines).get(id) ?? [];
    const sorted = [...all].sort(
      (a, b) => instant(b.booked).localeCompare(instant(a.booked)) || b.id.localeCompare(a.id),
    );
    const after = u.searchParams.get('page[after]');
    const start = after ? sorted.findIndex((l) => l.id === after) + 1 : 0;
    const page = sorted.slice(start, start + this.pageSize);
    const last = page.at(-1);
    const more = start + this.pageSize < sorted.length && last;
    return this.json({
      data: page.map((l) => this.lineData(account, l)),
      links: more
        ? {
            next: `${this.base}/accounts/${id}/${list}?page%5Bafter%5D=${last.id}&page%5Blimit%5D=${this.pageSize}`,
          }
        : {},
      meta: {
        ...LIST_META,
        synchronizedAt: account.synchronizedAt,
        latestSynchronization: this.sync(account, 'accountTransactionsWithUnsettled'),
      },
    });
  };

  private token(init: RequestInit): Response {
    const auth = String((init.headers as Record<string, string>).authorization ?? '');
    const [id, secret] = Buffer.from(auth.replace(/^Basic /, ''), 'base64')
      .toString('utf8')
      .split(':');
    if (!id || this.clients.get(id) !== secret)
      return new Response(JSON.stringify({ errors: [{ code: 'invalidClient' }] }), { status: 401 });
    return new Response(JSON.stringify({ ...TOKEN, scope: this.scope }), { status: 200 });
  }

  private json(body: unknown): Response {
    return new Response(withNumbers(body), {
      status: 200,
      headers: { 'content-type': 'application/vnd.api+json' },
    });
  }

  private sync(a: FakePontoAccount, subtype: string) {
    const errors = a.syncErrors ?? [];
    return {
      ...ACCOUNT.meta.latestSynchronization,
      attributes: {
        ...ACCOUNT.meta.latestSynchronization.attributes,
        subtype,
        resourceId: a.id,
        status: errors.length > 0 ? 'error' : 'success',
        errors: errors.map((code) => ({ code, detail: code })),
        updatedAt: a.synchronizedAt,
      },
    };
  }

  private accountData(a: FakePontoAccount) {
    return {
      ...ACCOUNT,
      id: a.id,
      links: { self: `${this.base}/accounts/${a.id}` },
      meta: {
        ...ACCOUNT.meta,
        synchronizedAt: a.synchronizedAt,
        latestSynchronization: this.sync(a, 'accountDetails'),
      },
      attributes: {
        ...ACCOUNT.attributes,
        reference: a.iban,
        subtype: a.subtype ?? 'checking',
        currency: a.currency ?? 'EUR',
        currentBalance: `__num:${a.balance}`,
        availableBalance: `__num:${a.balance}`,
        authorizationExpirationExpectedAt:
          a.consentEndsAt === undefined ? '2027-05-01T09:00:00.000Z' : a.consentEndsAt,
      },
    };
  }

  private lineData(a: FakePontoAccount, l: FakePontoLine) {
    return {
      ...TRANSACTION,
      id: l.id,
      relationships: { account: { data: { type: 'account', id: a.id } } },
      attributes: {
        ...TRANSACTION.attributes,
        amount: `__num:${l.amount}`,
        currency: l.currency ?? a.currency ?? 'EUR',
        executionDate: instant(l.booked),
        valueDate: instant(l.booked),
        counterpartName: l.counterpartName ?? null,
        counterpartReference: l.counterpartReference ?? null,
        remittanceInformation: l.remittance ?? `Betaling ${l.id.slice(0, 8)}`,
        internalReference: l.internalReference ?? null,
        endToEndId: null,
      },
    };
  }
}
