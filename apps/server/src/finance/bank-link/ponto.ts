/**
 * Ponto's API as the bank link reads it (docs/architecture/finance.md, “The bank link”): only reads of what Ponto holds
 * already, never a fetch from the bank (that needs the person at the bank, and Ponto may block an integration that
 * starts one without them). Every answer is kept as the text Ponto sent, for the statement's original.
 *
 * From Ponto's API reference (https://documentation.myponto.com/api, read 3 December 2026): the base address
 * `https://api.myponto.com`; a token from `POST /oauth2/token` with the client ID and secret as Basic authentication
 * and `grant_type=client_credentials`, whose `scope` always holds `ai` and holds `pi` when the integration may start
 * payments; `GET /accounts`, `GET /accounts/{id}`, `GET /accounts/{id}/transactions` and
 * `GET /accounts/{id}/pending-transactions`, paged with `page[limit]` (at most 100) and `links.next`.
 */
import type { FinanceDate } from '@whombat/core';
import { addDays } from '@whombat/core/finance';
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
/** The most pages one list is read to (100 lines each). */
const PAGES_MAX = 200;
const PAGE = 100;

async function call(fetchImpl: FetchLike, url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetchImpl(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(CALL_MS) });
  } catch {
    throw new BankLinkError('unavailable');
  }
}

/**
 * A token for the owner's own integration. Refused credentials are `refused`; a token that may start payments is
 * `can_pay` (the box never uses one); anything else that goes wrong is `unavailable`.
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
  if (granted.scopes.includes('pi')) throw new BankLinkError('can_pay');
  return { token: granted.token, expiresAt: Date.now() + granted.expiresIn * 1000 };
}

/** One page as Ponto sent it, and as it reads. */
export interface PontoPage {
  raw: string;
  page: PontoTransactionPage;
}

/** Reads one link's accounts and lines with a token. */
export class PontoReader {
  constructor(
    private readonly fetchImpl: FetchLike,
    private readonly token: string,
    private readonly base = PONTO_API,
  ) {}

  private async get(url: string): Promise<string> {
    // A page's next address is followed only on Ponto's own API, never wherever an answer points.
    if (new URL(url).origin !== new URL(this.base).origin) throw new BankLinkError('unavailable');
    const res = await call(this.fetchImpl, url, {
      method: 'GET',
      headers: { authorization: `Bearer ${this.token}`, accept: 'application/vnd.api+json' },
    });
    if (res.status === 401 || res.status === 403) throw new BankLinkError('refused');
    if (!res.ok) throw new BankLinkError('unavailable');
    return res.text();
  }

  /** Every account the integration gives, each with its answer as Ponto sent it. */
  async accounts(): Promise<{ account: PontoAccount; raw: string }[]> {
    const out: { account: PontoAccount; raw: string }[] = [];
    let url: string | null = `${this.base}/accounts?page[limit]=${PAGE}`;
    for (let n = 0; url && n < PAGES_MAX; n++) {
      const list = readAccounts(await this.get(url));
      if (!list) throw new BankLinkError('unavailable');
      for (const account of list.accounts)
        out.push({ account, raw: await this.get(`${this.base}/accounts/${encodeURIComponent(account.id)}`) });
      url = list.next;
    }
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
   * An account's booked lines from the newest back to `from`. Ponto doesn't say in which order it lists them: while
   * every page goes from newer to older, reading stops at a page that ends well before `from`; otherwise every page is
   * read. `complete` is false when the list was longer than the box reads.
   */
  transactions(id: string, from: FinanceDate): Promise<{ pages: PontoPage[]; complete: boolean }> {
    return this.list(
      `${this.base}/accounts/${encodeURIComponent(id)}/transactions?page[limit]=${PAGE}`,
      from,
    );
  }

  /** An account's lines not booked yet: only their sum is weighed, against the bank's balance. */
  pending(id: string): Promise<{ pages: PontoPage[]; complete: boolean }> {
    return this.list(
      `${this.base}/accounts/${encodeURIComponent(id)}/pending-transactions?page[limit]=${PAGE}`,
      null,
    );
  }

  private async list(
    first: string,
    from: FinanceDate | null,
  ): Promise<{ pages: PontoPage[]; complete: boolean }> {
    const pages: PontoPage[] = [];
    // A margin of a few days: the Brussels day of a line can be a day after its UTC date.
    const before = from ? addDays(from, -3) : null;
    let newestFirst = true;
    let last: string | null = null;
    let url: string | null = first;
    for (let n = 0; url && n < PAGES_MAX; n++) {
      const raw = await this.get(url);
      const page = readTransactions(raw);
      if (!page) throw new BankLinkError('unavailable');
      pages.push({ raw, page });
      for (const t of page.transactions) {
        if (!t.executionDate) continue;
        if (last !== null && t.executionDate > last) newestFirst = false;
        last = t.executionDate;
      }
      if (before && newestFirst && last !== null && last.slice(0, 10) < before)
        return { pages, complete: true };
      url = page.next;
    }
    return { pages, complete: url === null };
  }
}
