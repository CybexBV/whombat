/** Ponto's recorded answers read whole and exactly: money from its own text, never through a float. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { readLines } from './days';
import { BankLinkError, PontoReader, pontoToken, readOnlyScopes } from './ponto';
import { readAccount, readTokenScopes, readTransactions } from './ponto-read';

const recorded = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');

describe('Ponto’s answers', () => {
  it('reads an account with its IBAN, balance as written, consent end and last fetch', () => {
    const account = readAccount(recorded('ponto-account.json'));
    expect(account).toMatchObject({
      iban: 'NL04VOOR0123456789',
      currency: 'EUR',
      subtype: 'checking',
      currentBalance: '1234.5',
      consentEndsAt: '2026-12-07T09:12:00.000Z',
      sync: { synchronizedAt: '2026-11-30T07:31:12.512Z', status: 'success', errors: [] },
    });
  });

  it('reads amounts from their own text, also past what a float holds to the cent', () => {
    const page = readTransactions(recorded('ponto-transactions.json'));
    expect(page?.transactions.map((t) => t.amount)).toEqual(['-121.00', '9007199254740.93']);
    expect(page?.next).toContain('page%5Bafter%5D=');
    const { lines, unreadable } = readLines(page?.transactions ?? [], 'EUR');
    expect(unreadable).toEqual([]);
    expect(lines.map((l) => [l.day, l.amount])).toEqual([
      ['2026-11-24', 900719925474093],
      ['2026-11-25', -12100],
    ]);
  });

  it('leaves out a line in another currency or with more decimals than its currency has', () => {
    const page = readTransactions(recorded('ponto-transactions.json'));
    const [first, second] = page?.transactions ?? [];
    if (!first || !second) throw new Error('fixture');
    const { lines, unreadable } = readLines(
      [
        { ...first, currency: 'USD' },
        { ...second, amount: '1.001' },
      ],
      'EUR',
    );
    expect(lines).toEqual([]);
    expect(unreadable.map((t) => t.id)).toEqual([first.id, second.id]);
  });

  it('gives a token that may only read, and refuses one that may pay', async () => {
    expect(readTokenScopes(JSON.parse(recorded('ponto-token.json')))?.scopes).toEqual(['ai']);
    const answer = (scope: string) => async () =>
      new Response(JSON.stringify({ ...JSON.parse(recorded('ponto-token.json')), scope }), { status: 200 });
    const credentials = { clientId: 'client', clientSecret: 'secret' };
    await expect(pontoToken(answer('ai'), credentials)).resolves.toMatchObject({ token: expect.any(String) });
    await expect(pontoToken(answer('ai pi'), credentials)).rejects.toEqual(new BankLinkError('can_pay'));
    await expect(pontoToken(answer('AI Offline_Access'), credentials)).resolves.toMatchObject({
      token: expect.any(String),
    });
    const { scope: _scope, ...unscoped } = JSON.parse(recorded('ponto-token.json'));
    const noScope = async () => new Response(JSON.stringify(unscoped), { status: 200 });
    await expect(pontoToken(noScope, credentials)).rejects.toEqual(new BankLinkError('can_pay'));
    await expect(pontoToken(async () => new Response('{}', { status: 401 }), credentials)).rejects.toEqual(
      new BankLinkError('refused'),
    );
  });

  it('proves read-only only by naming `ai` and nothing outside the read-only words', () => {
    expect(readOnlyScopes(['ai'])).toBe(true);
    expect(readOnlyScopes(['ai', 'name', 'offline_access'])).toBe(true);
    expect(readOnlyScopes(null)).toBe(false);
    expect(readOnlyScopes([])).toBe(false);
    expect(readOnlyScopes(['name'])).toBe(false);
    expect(readOnlyScopes(['ai', 'pi'])).toBe(false);
    expect(readOnlyScopes(['ai', 'pis'])).toBe(false);
    expect(readOnlyScopes(['ai', 'bulk_payments'])).toBe(false);
  });

  it('counts a booked line it can’t name or date as unread, and a pending one needs no date', () => {
    const body = JSON.stringify({
      data: [
        {
          type: 'transaction',
          attributes: { amount: 1, currency: 'EUR', executionDate: '2026-11-24T23:00:00Z' },
        },
        { type: 'transaction', id: 'no-date', attributes: { amount: 2, currency: 'EUR' } },
      ],
      links: {},
      meta: {},
    });
    expect(readTransactions(body)).toMatchObject({ transactions: [], nameless: 2 });
    expect(readTransactions(body, 'pending')).toMatchObject({
      nameless: 1,
      transactions: [{ id: 'no-date' }],
    });
  });

  it('reads a currency whole before it checks it', () => {
    const answer = (currency: string) =>
      readAccount(
        JSON.stringify({ data: { id: 'acc', attributes: { reference: 'NL04VOOR0123456789', currency } } }),
      );
    expect(answer('eur')?.currency).toBe('EUR');
    // Not cut down to `EUR`.
    expect(answer('EURO')?.currency).toBeNull();
  });

  it.each([
    ['not text', 42],
    ['not an address', 'http://[not an address'],
  ])('stops at a next page it can’t follow (%s) rather than end the list there', async (_, next) => {
    const base = 'https://api.myponto.com';
    const fetchFake = async (url: string) =>
      new Response(
        JSON.stringify(
          url.includes('page[after]')
            ? { data: [], links: { next } }
            : { data: [], links: { next: `${base}/accounts/acc/transactions?page[after]=1` } },
        ),
        { status: 200 },
      );
    const reader = new PontoReader(fetchFake, 'token', base);
    await expect(reader.transactions('acc')).rejects.toEqual(new BankLinkError('unavailable'));
  });
});
