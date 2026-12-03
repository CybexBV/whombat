/** The bank link's words: each account's state, why one is behind and what fills it, and To do's rows for a link. */
import type { FinanceBankLink, FinanceBankLinkAccount, FinanceTodoBankLink } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import {
  accountKeys,
  accountTone,
  accountWords,
  consentWords,
  diskWarning,
  fromWords,
  linkedAccount,
  linkTodoRows,
  settingsShows,
} from './bankLinkModel';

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
  from: null,
  fetchedAt: '2026-11-30T07:31:00.000Z',
  ...o,
});

describe('an account the bank link gives', () => {
  it('has a key of its own in a list, also beside an account of the same IBAN in another currency', () => {
    const keys = accountKeys([
      account(),
      account({ bankAccountId: null, status: 'not_in_books' }),
      account({ bankAccountId: null, status: 'not_in_books' }),
      account({ iban: null, bankAccountId: null, name: 'Creditcard' }),
    ]);
    expect(new Set(keys).size).toBe(4);
  });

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

  it.each(['stale', 'unfinished'] as const)(
    'says what to do, without a statement, when it is behind as %s',
    (behind) => {
      expect(accountWords(account({ status: 'behind', behind }), words)).toBe(`fin.link.why.${behind}`);
    },
  );

  it('says a statement fills the days after one Ponto stopped giving', () => {
    const gone = accountWords(account({ status: 'behind', behind: 'gone' }), words);
    expect(gone).toContain('fin.link.why.gone');
    expect(gone).toContain('fin.link.fix');
  });

  it('names the first day it brings in when it started without a statement before it', () => {
    expect(fromWords(account({ from: '2026-11-21' }), words)).toContain('day:2026-11-21');
    expect(fromWords(account(), words)).toBeNull();
    expect(fromWords(account({ from: '2026-11-21', status: 'not_in_books' }), words)).toBeNull();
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
    const after = Date.parse('2026-12-13T00:00:00.000Z');
    expect(consentWords(account({ consent: 'ended', consentEndsAt: endsAt }), words, after)).toContain(
      'day:2026-12-12',
    );
  });

  it('says the bank ended the consent without a date when it ended before the day Ponto expected', () => {
    const before = Date.parse('2026-12-01T00:00:00.000Z');
    const endsAt = '2026-12-12T09:00:00.000Z';
    expect(consentWords(account({ consent: 'ended', consentEndsAt: endsAt }), words, before)).toBe(
      'fin.link.consentEndedNoDate',
    );
    expect(consentWords(account({ consent: 'ended', consentEndsAt: null }), words, before)).toBe(
      'fin.link.consentEndedNoDate',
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
      problemSince: null,
      accounts: [account(), account({ bankAccountId: null, iban: 'NL20INGB0001234567' })],
      lastStored: null,
    };
    expect(linkedAccount([link], 'fbk_one')?.iban).toBe('NL91ABNA0417164300');
    expect(linkedAccount([link], 'fbk_other')).toBeNull();
    expect(linkedAccount(undefined, 'fbk_one')).toBeNull();
  });
});

describe('the bank link in Settings', () => {
  it('offers a new link only in the pilot, and keeps showing links made already', () => {
    const link = { id: 'fbl_one' } as FinanceBankLink;
    expect(settingsShows({ links: [], pilot: false })).toEqual({ group: false, add: false });
    expect(settingsShows({ links: [], pilot: true })).toEqual({ group: true, add: true });
    expect(settingsShows({ links: [link], pilot: false })).toEqual({ group: true, add: false });
    expect(settingsShows(undefined)).toEqual({ group: false, add: false });
  });

  it('warns about the disk unless it is known to be encrypted', () => {
    expect(diskWarning(true)).toBeNull();
    expect(diskWarning(false)).toBe('fin.link.disk');
    expect(diskWarning(null)).toBe('fin.link.diskUnknown');
    expect(diskWarning(undefined)).toBe('fin.link.diskUnknown');
  });
});

describe('To do’s rows for a link', () => {
  const need = (o: Partial<FinanceTodoBankLink>): FinanceTodoBankLink => ({
    linkId: 'fbl_one',
    provider: 'ponto',
    administrationIds: ['fad_one'],
    problem: null,
    problemSince: null,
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

  it('sends the owner to Ponto when it hasn’t answered for a day', () => {
    expect(
      linkTodoRows(need({ problem: 'unavailable', problemSince: '2026-11-28T09:00:00.000Z' }), words),
    ).toMatchObject([{ title: 'fin.todo.link.unavailable', action: 'ponto' }]);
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
    expect(ended?.line).toContain('day:2026-11-20');
  });

  it('says the bank ended the consent without naming a day it doesn’t know', () => {
    const [ended] = linkTodoRows(need({ consent: 'ended', consentEndsAt: null }), words);
    expect(ended).toMatchObject({ title: 'fin.todo.link.ended', line: 'fin.todo.link.endedLineNoDate' });
    expect(ended?.action).toBe('ponto');
  });

  it('names each account behind by its IBAN and offers a statement for its days', () => {
    const rows = linkTodoRows(
      need({
        behind: [
          {
            bankAccountId: 'fbk_one',
            administrationId: 'fad_two',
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
    // A statement imported from the row goes to the business whose account it is.
    expect(rows[0]?.administrationId).toBe('fad_two');
    expect(rows[0]?.title).toContain('iban:NL91ABNA0417164300');
    expect(rows[0]?.line).toContain('fin.link.why.balance');
  });

  it('offers to take an account Ponto no longer gives off the link, and says so', () => {
    const [gone] = linkTodoRows(
      need({
        behind: [
          {
            bankAccountId: 'fbk_one',
            administrationId: 'fad_one',
            iban: 'NL91ABNA0417164300',
            name: 'Spaarrekening',
            behind: 'gone',
            through: '2026-11-25',
          },
        ],
      }),
      words,
    );
    expect(gone?.action).toBe('forget');
    expect(gone?.account).toEqual({ linkId: 'fbl_one', bankAccountId: 'fbk_one' });
    expect(gone?.line).toContain('fin.link.why.gone');
    expect(gone?.line).toContain('fin.link.fixGone');
    expect(gone?.line).not.toContain('fin.link.fix{');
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
            administrationId: 'fad_one',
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
