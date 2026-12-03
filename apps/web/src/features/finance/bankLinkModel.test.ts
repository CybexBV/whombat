/** The bank link's words: each account's state, why one is behind and what fills it, and To do's rows for a link. */
import type { FinanceBankLinkAccount, FinanceTodoBankLink } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { accountTone, accountWords, consentWords, linkedAccount, linkTodoRows } from './bankLinkModel';

/** Words as their key and values, so a test checks which words and facts, not their sentences. */
const words = {
  t: (key: string, values?: Record<string, string | number>) =>
    values ? `${key}${JSON.stringify(values)}` : key,
  day: (date: string) => `day:${date}`,
  iban: (iban: string) => `iban:${iban}`,
};

const account = (o: Partial<FinanceBankLinkAccount> = {}): FinanceBankLinkAccount => ({
  iban: 'NL91ABNA0417164300',
  name: 'Zakelijke rekening',
  subtype: 'checking',
  bankAccountId: 'fbk_one',
  administrationId: 'fad_one',
  status: 'current',
  behind: null,
  behindSince: null,
  consentEndsAt: null,
  consent: 'ok',
  through: '2026-11-28',
  ...o,
});

describe('an account the bank link gives', () => {
  it('says up to which day it is in the books, or that it comes once days settle', () => {
    expect(accountWords(account(), words)).toContain('fin.link.acct.current');
    expect(accountWords(account(), words)).toContain('day:2026-11-28');
    expect(accountWords(account({ through: null }), words)).toBe('fin.link.acct.currentSoon');
    expect(accountWords(account({ status: 'waiting', through: null }), words)).toBe('fin.link.acct.waiting');
    expect(accountWords(account({ status: 'not_in_books', bankAccountId: null }), words)).toBe(
      'fin.link.acct.not_in_books',
    );
  });

  it('says why it is behind and that a statement fills the days after the last one in', () => {
    const behind = accountWords(account({ status: 'behind', behind: 'balance' }), words);
    expect(behind).toContain('fin.link.why.balance');
    expect(behind).toContain('fin.link.fix');
    expect(behind).toContain('day:2026-11-28');
    expect(accountWords(account({ status: 'behind', behind: 'unreadable', through: null }), words)).toContain(
      'fin.link.fixNoDate',
    );
    // Past the consent's end a statement isn't the answer: renewing it is.
    expect(accountWords(account({ status: 'behind', behind: 'consent' }), words)).toBe(
      'fin.link.why.consent',
    );
  });

  it('is amber when it waits for the owner and grey when it is left alone', () => {
    expect(accountTone(account())).toBe('ok');
    expect(accountTone(account({ consent: 'ending' }))).toBe('warn');
    expect(accountTone(account({ status: 'behind', behind: 'overlap' }))).toBe('warn');
    expect(accountTone(account({ status: 'not_in_books' }))).toBe('off');
  });

  it('names the consent’s end only once it nears or passed', () => {
    const endsAt = '2026-12-12T09:00:00.000Z';
    expect(consentWords(account({ consentEndsAt: endsAt }), words)).toBeNull();
    expect(consentWords(account({ consent: 'ending', consentEndsAt: endsAt }), words)).toContain(
      'fin.link.consentEnds',
    );
    expect(consentWords(account({ consent: 'ended', consentEndsAt: endsAt }), words)).toContain(
      'fin.link.consentEnded',
    );
  });

  it('is found by the bank account it brings in', () => {
    const link = {
      id: 'fbl_one',
      provider: 'ponto' as const,
      clientIdEnd: 'abcd',
      createdAt: '2026-11-01T00:00:00.000Z',
      lastReadAt: null,
      nextReadAt: null,
      problem: null,
      accounts: [account(), account({ bankAccountId: null, iban: 'NL20INGB0001234567' })],
      lastStored: null,
    };
    expect(linkedAccount([link], 'fbk_one')?.iban).toBe('NL91ABNA0417164300');
    expect(linkedAccount([link], 'fbk_other')).toBeNull();
    expect(linkedAccount(undefined, 'fbk_one')).toBeNull();
  });
});

describe('To do’s rows for a link', () => {
  const need = (o: Partial<FinanceTodoBankLink>): FinanceTodoBankLink => ({
    linkId: 'fbl_one',
    provider: 'ponto',
    administrationIds: ['fad_one'],
    problem: null,
    consent: null,
    consentEndsAt: null,
    behind: [],
    ...o,
  });

  it('asks for a new secret when Ponto refuses the link, and for a read-only one when it can pay', () => {
    expect(linkTodoRows(need({ problem: 'refused' }), words)).toMatchObject([
      { title: 'fin.todo.link.refused', action: 'settings' },
    ]);
    expect(linkTodoRows(need({ problem: 'can_pay' }), words)).toMatchObject([
      { title: 'fin.todo.link.can_pay', action: 'settings' },
    ]);
  });

  it('sends the owner to Ponto to renew a consent that ends or ended, with its day', () => {
    const [ending] = linkTodoRows(
      need({ consent: 'ending', consentEndsAt: '2026-12-12T09:00:00.000Z' }),
      words,
    );
    expect(ending?.action).toBe('ponto');
    expect(ending?.title).toContain('fin.todo.link.ending');
    expect(ending?.title).toContain('day:2026-12-12');
    const [ended] = linkTodoRows(
      need({ consent: 'ended', consentEndsAt: '2026-11-20T09:00:00.000Z' }),
      words,
    );
    expect(ended?.title).toContain('fin.todo.link.ended');
  });

  it('names each account behind by its IBAN and offers a statement for its days', () => {
    const rows = linkTodoRows(
      need({
        behind: [
          {
            bankAccountId: 'fbk_one',
            iban: 'NL91ABNA0417164300',
            name: 'Zakelijke rekening',
            behind: 'balance',
            through: '2026-11-28',
          },
        ],
      }),
      words,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.action).toBe('import');
    expect(rows[0]?.title).toContain('iban:NL91ABNA0417164300');
    expect(rows[0]?.line).toContain('fin.link.why.balance');
  });

  it('gives a row for each need, problem first', () => {
    const rows = linkTodoRows(
      need({
        problem: 'refused',
        consent: 'ending',
        consentEndsAt: '2026-12-12T09:00:00.000Z',
        behind: [
          {
            bankAccountId: 'fbk_one',
            iban: 'NL91ABNA0417164300',
            name: '',
            behind: 'overlap',
            through: null,
          },
        ],
      }),
      words,
    );
    expect(rows.map((r) => r.action)).toEqual(['settings', 'ponto', 'import']);
  });
});
