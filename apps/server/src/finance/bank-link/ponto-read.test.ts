/** Ponto's recorded answers read whole and exactly: money from its own text, never through a float. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { readLines } from './days';
import { BankLinkError, pontoToken } from './ponto';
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
    await expect(pontoToken(async () => new Response('{}', { status: 401 }), credentials)).rejects.toEqual(
      new BankLinkError('refused'),
    );
  });
});
