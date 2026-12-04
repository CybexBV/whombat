/**
 * Ponto's API as the bank link reads it (docs/architecture/finance.md, “The bank link”): only reads of what Ponto holds
 * already, never a fetch from the bank (that needs the person at the bank, and Ponto may block an integration that
 * starts one without them). Every answer is kept as the text Ponto sent, for the statement's original.
 *
 * From Ponto's API reference (https://documentation.myponto.com/api, read 3 December 2026): the base address
 * `https://api.myponto.com`; a token from `POST /oauth2/token` with the client ID and secret as Basic authentication
 * and `grant_type=client_credentials`, whose `scope` always holds `ai` and holds `pi` when the integration may start
 * payments; `GET /accounts`, `GET /accounts/{id}`, `GET /accounts/{id}/transactions` and
 * `GET /accounts/{id}/pending-transactions`, paged with `page[limit]` (at most 100) and `links.next`. The reference
 * doesn't say in which order a list comes, so every list is read to its last page.
 */
import {
  type PontoAccount,
  type PontoTransactionPage,
  readAccount,
  readAccounts,
  readTokenScopes,
  readTransactions,
} from './ponto-read';

export const PONTO_API = 'https://api.myponto.com';

/** What keeps a link from reading: the provider refused its credentials, they can pay, or it didn't answer. */
export class BankLinkError extends Error {
  constructor(readonly code: 'refused' | 'can_pay' | 'unavailable') {
    super(`bank link ${code}`);
    this.name = 'BankLinkError';
  }
}

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

/** How long one call may take. */
const CALL_MS = 30_000;
/** The most pages one list is read to (100 lines each): a longer one is `tooLong`. */
const PAGES_MAX = 200;
const PAGE = 100;

/**
 * The scopes a token may hold and still only read: `ai` (account information, which it must hold), and the two OAuth
 * words Ponto's authorization answers can carry beside it (`name`, `offline_access`). Anything else, `pi` (payment
 * initiation) and every scope starting with it above all, means the token can do more than read.
 */
const READ_ONLY_SCOPES: ReadonlySet<string> = new Set(['ai', 'name', 'offline_access']);

/** Whether a token's scopes prove it may only read: `ai` among them, nothing outside the read-only words. */
export function readOnlyScopes(scopes: readonly string[] | null): boolean {
  if (!scopes?.includes('ai')) return false;
  return scopes.every((s) => READ_ONLY_SCOPES.has(s) && !s.startsWith('pi'));
}

async function call(fetchImpl: FetchLike, url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetchImpl(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(CALL_MS) });
  } catch {
    throw new BankLinkError('unavailable');
  }
}

/**
 * A token for the owner's own integration. Refused credentials are `refused`; a token that isn't proven to only read
 * (no scope named, no `ai`, `pi` or a scope outside the read-only words) is `can_pay`: the box never uses one. Anything
 * else that goes wrong is `unavailable`.
 */
export async function pontoToken(
  fetchImpl: FetchLike,
  credentials: { clientId: string; clientSecret: string },
  base = PONTO_API,
): Promise<{ token: string; expiresAt: number }> {
  const basic = Buffer.from(`${credentials.clientId}:${credentials.clientSecret}`).toString('base64');
  const res = await call(fetchImpl, `${base}/oauth2/token`, {
    method: 'POST',
    headers: {
      authorization: `Basic ${basic}`,
      'content-type': 'application/x-www-form-urlencoded',
      accept: 'application/json',
    },
    body: 'grant_type=client_credentials',
  });
  if (res.status === 400 || res.status === 401 || res.status === 403) throw new BankLinkError('refused');
  if (!res.ok) throw new BankLinkError('unavailable');
  const granted = readTokenScopes(await res.json().catch(() => null));
  if (!granted) throw new BankLinkError('unavailable');
  if (!readOnlyScopes(granted.scopes)) throw new BankLinkError('can_pay');
  return { token: granted.token, expiresAt: Date.now() + granted.expiresIn * 1000 };
}

/** One page as Ponto sent it, and as it reads. */
export interface PontoPage {
  raw: string;
  page: PontoTransactionPage;
}

/**
 * A list of lines as read: its pages, whether it is whole, whether it went on past what the box reads, and whether the
 * consent stopped it partway (`ListGuard`).
 */
export interface PontoList {
  pages: PontoPage[];
  complete: boolean;
  tooLong: boolean;
  stopped?: 'ended' | 'refused';
}

/**
 * What stops a list partway, page by page: the consent ended by the time the next page would be asked (`ended`, no
 * page asked after it), or a page as it comes says the bank ended it (`refused`: kept, and no page asked after it, so a
 * later page failing can't lose it).
 */
export interface ListGuard {
  ended(): boolean;
  refused(page: PontoTransactionPage): boolean;
}

/** Reads one link's accounts and lines with a token. */
export class PontoReader {
  constructor(
    private readonly fetchImpl: FetchLike,
    private readonly token: string,
    private readonly base = PONTO_API,
  ) {}

  private async get(url: string): Promise<string> {
    // A page's next address is followed only on Ponto's own API, never wherever an answer points; one that isn't an
    // address at all is an answer the box can't follow.
    let origin: string;
    try {
      origin = new URL(url).origin;
    } catch {
      throw new BankLinkError('unavailable');
    }
    if (origin !== new URL(this.base).origin) throw new BankLinkError('unavailable');
    const res = await call(this.fetchImpl, url, {
      method: 'GET',
      headers: { authorization: `Bearer ${this.token}`, accept: 'application/vnd.api+json' },
    });
    if (res.status === 401 || res.status === 403) throw new BankLinkError('refused');
    if (!res.ok) throw new BankLinkError('unavailable');
    return res.text();
  }

  /**
   * Every account the integration gives, each read from its own answer, which is also the one kept as it came: the
   * account the box weighs and the answer it archives are one.
   */
  async accounts(): Promise<{ account: PontoAccount; raw: string }[]> {
    const out: { account: PontoAccount; raw: string }[] = [];
    let url: string | null = `${this.base}/accounts?page[limit]=${PAGE}`;
    for (let n = 0; url && n < PAGES_MAX; n++) {
      const list = readAccounts(await this.get(url));
      if (!list) throw new BankLinkError('unavailable');
      for (const { id } of list.accounts) out.push(await this.account(id));
      url = list.next;
    }
    if (url) throw new BankLinkError('unavailable');
    return out;
  }

  /** One account again, as Ponto sent it. */
  async account(id: string): Promise<{ account: PontoAccount; raw: string }> {
    const raw = await this.get(`${this.base}/accounts/${encodeURIComponent(id)}`);
    const account = readAccount(raw);
    if (!account) throw new BankLinkError('unavailable');
    return { account, raw };
  }

  /**
   * Every booked line of an account, page after page to the last: Ponto doesn't say in which order it lists them, so
   * no page can tell that the rest are older. `complete` is false when the list was longer than the box reads
   * (`tooLong`), or a page held an entry Whombat can't name.
   */
  transactions(id: string, guard?: ListGuard): Promise<PontoList> {
    return this.list(
      `${this.base}/accounts/${encodeURIComponent(id)}/transactions?page[limit]=${PAGE}`,
      'booked',
      guard,
    );
  }

  /** An account's lines not booked yet: only their sum is weighed, and only for a bank whose balance counts them. */
  pending(id: string, guard?: ListGuard): Promise<PontoList> {
    return this.list(
      `${this.base}/accounts/${encodeURIComponent(id)}/pending-transactions?page[limit]=${PAGE}`,
      'pending',
      guard,
    );
  }

  private async list(first: string, kind: 'booked' | 'pending', guard?: ListGuard): Promise<PontoList> {
    const pages: PontoPage[] = [];
    let url: string | null = first;
    for (let n = 0; url && n < PAGES_MAX; n++) {
      if (guard?.ended()) return { pages, complete: false, tooLong: false, stopped: 'ended' };
      const raw = await this.get(url);
      const page = readTransactions(raw, kind);
      if (!page) throw new BankLinkError('unavailable');
      pages.push({ raw, page });
      if (guard?.refused(page)) return { pages, complete: false, tooLong: false, stopped: 'refused' };
      url = page.next;
    }
    return {
      pages,
      complete: url === null && pages.every((p) => p.page.nameless === 0),
      tooLong: url !== null,
    };
  }
}
