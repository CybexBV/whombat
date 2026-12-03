/**
 * Ponto's API as the bank link reads it, by URL, for the bank link's tests (docs/architecture/finance.md, “The bank
 * link”): the token answer, the accounts and their booked and pending lines, each made from the answers recorded in
 * `finance/bank-link/fixtures` (Ponto's own shape, field for field) with the test's accounts and lines in them. Amounts
 * go out as JSON numbers written as the test gives them (`-121.00`), as Ponto writes them. Lines are paged by
 * `page[limit]` and `links.next`, newest first unless a test lists them in another order (Ponto doesn't promise one);
 * the account's details and its lines can carry fetches of their own (Ponto refreshes them apart), and its balance a
 * time of its own. Every request is kept in `calls`.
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
  /** The time the balance is for (`currentBalanceReferenceDate`; default: the account's fetch); null leaves it out. */
  balanceAt?: string | null;
  consentEndsAt?: string | null;
  /** The newest fetch failed with these codes (`authorizationExpired`). */
  syncErrors?: string[];
  /** The lines' own last fetch, when Ponto refreshed them apart from the account (default: the account's). */
  linesSynchronizedAt?: string;
  /** The lines' own last fetch failed with these codes. */
  linesSyncErrors?: string[];
  /** Entries in the booked list without an id (Whombat can't name them). */
  nameless?: number;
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
  /** A pending line Ponto gives no execution date. */
  noDate?: boolean;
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
  /** The token's scope; null leaves it out. */
  scope: string | null = 'ai';
  /** Answer every call after the token with this status instead (an outage). */
  failWith: number | null = null;
  /** Answer calls whose address contains this with `failWith`'s status (or 503) instead: an outage mid-read. */
  failOn: string | null = null;
  /** The order of a list's lines across its pages. */
  order: 'newest' | 'oldest' | 'mixed' = 'newest';
  /** Runs before each answer after the token (a test's hook into the middle of a read). */
  onCall: ((url: string) => Promise<void> | void) | null = null;
  /** Runs before the token answer (a test's hook into the middle of a save). */
  onToken: (() => Promise<void> | void) | null = null;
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
    if (u.pathname === '/oauth2/token') {
      await this.onToken?.();
      return this.token(init);
    }
    await this.onCall?.(url);
    if (this.failOn && url.includes(this.failOn)) return new Response('{}', { status: this.failWith ?? 503 });
    if (this.failWith) return new Response('{}', { status: this.failWith });
    const parts = u.pathname.split('/').filter(Boolean).map(decodeURIComponent);
    if (parts[0] !== 'accounts') return new Response('{}', { status: 404 });
    const [, id, list] = parts;
    if (!id) return this.json({ data: this.accounts.map((a) => this.accountData(a)), links: {}, meta: {} });
    const account = this.accounts.find((a) => a.id === id);
    if (!account) return new Response('{}', { status: 404 });
    if (!list) return this.json({ data: this.accountData(account) });
    const pending = list === 'pending-transactions';
    const all = (pending ? this.pending : this.lines).get(id) ?? [];
    const newest = [...all].sort((a, b) =>
      instant(b.booked) !== instant(a.booked)
        ? instant(b.booked) > instant(a.booked)
          ? 1
          : -1
        : b.id > a.id
          ? 1
          : -1,
    );
    const sorted =
      this.order === 'oldest'
        ? newest.reverse()
        : this.order === 'mixed'
          ? [...newest.filter((_, i) => i % 2 === 1), ...newest.filter((_, i) => i % 2 === 0)]
          : newest;
    const after = u.searchParams.get('page[after]');
    const start = after ? sorted.findIndex((l) => l.id === after) + 1 : 0;
    const page = sorted.slice(start, start + this.pageSize);
    const last = page.at(-1);
    const more = start + this.pageSize < sorted.length && last;
    const unnamed =
      !pending && start === 0
        ? Array.from({ length: account.nameless ?? 0 }, () => ({ type: 'transaction', attributes: {} }))
        : [];
    const linesAt = account.linesSynchronizedAt ?? account.synchronizedAt;
    return this.json({
      data: [...page.map((l) => this.lineData(account, l)), ...unnamed],
      links: more
        ? {
            next: `${this.base}/accounts/${id}/${list}?page%5Bafter%5D=${last.id}&page%5Blimit%5D=${this.pageSize}`,
          }
        : {},
      meta: {
        ...LIST_META,
        synchronizedAt: linesAt,
        latestSynchronization: this.sync(
          account,
          'accountTransactionsWithUnsettled',
          account.linesSyncErrors ?? account.syncErrors ?? [],
          linesAt,
        ),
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
    const { scope: _, ...rest } = TOKEN;
    return new Response(JSON.stringify(this.scope === null ? rest : { ...rest, scope: this.scope }), {
      status: 200,
    });
  }

  private json(body: unknown): Response {
    return new Response(withNumbers(body), {
      status: 200,
      headers: { 'content-type': 'application/vnd.api+json' },
    });
  }

  private sync(a: FakePontoAccount, subtype: string, errors = a.syncErrors ?? [], at = a.synchronizedAt) {
    return {
      ...ACCOUNT.meta.latestSynchronization,
      attributes: {
        ...ACCOUNT.meta.latestSynchronization.attributes,
        subtype,
        resourceId: a.id,
        status: errors.length > 0 ? 'error' : 'success',
        errors: errors.map((code) => ({ code, detail: code })),
        updatedAt: at,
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
        currentBalanceReferenceDate: a.balanceAt === undefined ? a.synchronizedAt : a.balanceAt,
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
        executionDate: l.noDate ? null : instant(l.booked),
        valueDate: l.noDate ? null : instant(l.booked),
        counterpartName: l.counterpartName ?? null,
        counterpartReference: l.counterpartReference ?? null,
        remittanceInformation: l.remittance ?? `Betaling ${l.id.slice(0, 8)}`,
        internalReference: l.internalReference ?? null,
        endToEndId: null,
      },
    };
  }
}
