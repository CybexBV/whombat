/**
 * Which days the bank link stores (`settle.ts`) and the file it keeps (`envelope.ts`): settled days only, proved by an
 * opening the link didn't make and the bank's booked balance, from the last statement in the books (or the link's start)
 * on; the same statements read back from the file.
 */
import { describe, expect, it } from 'vitest';
import { statementFingerprint } from '../bank/camt';
import { BANK_LINK_FILE, bankLinkFile, isBankLinkFile, readBankLinkFile } from './envelope';
import type { PontoTransaction } from './ponto-read';
import { consentAt, readDue, readSlots, settledThrough } from './schedule';
import { type SettleInput, settle } from './settle';

const IBAN = 'NL04VOOR0123456789';

const line = (id: string, day: string, amount: string): PontoTransaction => ({
  id,
  amount,
  currency: 'EUR',
  executionDate: `${day}T11:00:00.000Z`,
  valueDate: `${day}T11:00:00.000Z`,
  counterpartName: 'Voorbeeld B.V.',
  counterpartReference: null,
  remittanceInformation: `Betaling ${id}`,
  description: null,
  additionalInformation: null,
  endToEndId: null,
  internalReference: `BK-${id}`,
});

const input = (over: Partial<SettleInput>): SettleInput => ({
  iban: IBAN,
  account: { currency: 'EUR', currentBalance: '1000.00' },
  transactions: [],
  pending: [],
  balanceCountsPending: false,
  syncedAt: '2026-11-30T07:30:00.000Z',
  now: new Date('2026-11-30T09:00:00.000Z'),
  opening: { kind: 'statement', toDate: '2026-11-20', closing: 100_000 },
  startDate: '2026-01-01',
  referenceIsBanks: false,
  ...over,
});

describe('settling the link’s days', () => {
  it('stores each settled day with lines as a statement, after the late-booking window only', () => {
    const result = settle(
      input({
        account: { currency: 'EUR', currentBalance: '1065.00' },
        transactions: [
          line('a', '2026-11-21', '-10.00'),
          line('b', '2026-11-21', '50.00'),
          line('c', '2026-11-23', '-25.00'),
          line('d', '2026-11-27', '50.00'),
        ],
      }),
    );
    expect(result).toMatchObject({
      kind: 'store',
      from: '2026-11-21',
      through: '2026-11-25',
      balance: 'booked',
    });
    if (result.kind !== 'store') throw new Error(result.kind);
    expect(
      result.statements.map((s) => [s.statementRef, s.openingBalance, s.closingBalance, s.entries.length]),
    ).toEqual([
      ['ponto:2026-11-21', 100_000, 104_000, 2],
      ['ponto:2026-11-23', 104_000, 101_500, 1],
    ]);
    expect(result.statements[0]?.entries[0]).toMatchObject({
      providerTxId: 'a',
      providerRef: 'BK-a',
      bankReference: null,
    });
  });

  it('stores nothing when the bank’s balance and the lines don’t add up', () => {
    const result = settle(
      input({
        account: { currency: 'EUR', currentBalance: '1065.01' },
        transactions: [line('a', '2026-11-21', '-10.00'), line('b', '2026-11-21', '75.00')],
      }),
    );
    expect(result).toEqual({ kind: 'behind', behind: 'balance', settled: '2026-11-25' });
  });

  it('refuses a missing line that an unrelated pending one would hide', () => {
    // €100 in the books, €130 booked at the bank, but the feed gives only €20 of the €30: a €10 line is missing. A
    // pending €10 the bank's balance isn't known to count must not make up for it.
    const result = settle(
      input({
        opening: { kind: 'statement', toDate: '2026-11-20', closing: 10_000 },
        account: { currency: 'EUR', currentBalance: '130.00' },
        transactions: [line('a', '2026-11-21', '20.00')],
        pending: [line('p', '2026-11-29', '10.00')],
      }),
    );
    expect(result).toEqual({ kind: 'behind', behind: 'balance', settled: '2026-11-25' });
  });

  it('takes the lines not booked yet off a balance known to count them, dates or not, and says so', () => {
    const result = settle(
      input({
        balanceCountsPending: true,
        account: { currency: 'EUR', currentBalance: '1075.00' },
        transactions: [line('a', '2026-11-21', '65.00')],
        pending: [{ ...line('p', '2026-11-30', '10.00'), executionDate: null, valueDate: null }],
      }),
    );
    expect(result).toMatchObject({ kind: 'store', balance: 'with_pending', through: '2026-11-25' });
    // Unread, they can't be taken off.
    expect(
      settle(
        input({
          balanceCountsPending: true,
          account: { currency: 'EUR', currentBalance: '1075.00' },
          transactions: [line('a', '2026-11-21', '65.00')],
          pending: null,
        }),
      ),
    ).toMatchObject({ kind: 'behind', behind: 'unreadable' });
  });

  it('puts a line booked late into its own day while that day is open, never into a day settled already', () => {
    const before = settle(input({ account: { currency: 'EUR', currentBalance: '1000.00' } }));
    expect(before).toEqual({ kind: 'current', settled: '2026-11-25' });
    // Two days on, a line for the 26th came in late: the 26th wasn't settled, so it goes in with its day.
    const after = settle(
      input({
        account: { currency: 'EUR', currentBalance: '990.00' },
        transactions: [line('late', '2026-11-26', '-10.00')],
        syncedAt: '2026-12-02T07:30:00.000Z',
        now: new Date('2026-12-02T09:00:00.000Z'),
      }),
    );
    expect(after).toMatchObject({ kind: 'store', from: '2026-11-21', through: '2026-11-27' });
    if (after.kind !== 'store') throw new Error(after.kind);
    expect(after.statements.map((s) => s.statementRef)).toEqual(['ponto:2026-11-26']);
  });

  it('reads a week a box was off in passes of whole days', () => {
    const transactions = ['21', '22', '23', '24', '25'].map((d) => line(d, `2026-11-${d}`, '10.00'));
    const result = settle(
      input({
        account: { currency: 'EUR', currentBalance: '1050.00' },
        transactions,
        limits: { lines: 2, statements: 500 },
      }),
    );
    expect(result).toMatchObject({ kind: 'store', through: '2026-11-22', more: true });
  });

  it('settles nothing past Ponto’s last fetch, as when the consent ended', () => {
    const result = settle(
      input({
        syncedAt: '2026-11-24T07:30:00.000Z',
        now: new Date('2026-12-10T09:00:00.000Z'),
        transactions: [line('a', '2026-11-22', '5.00')],
        account: { currency: 'EUR', currentBalance: '1005.00' },
      }),
    );
    expect(result).toEqual({ kind: 'current', settled: '2026-11-19' });
  });

  it('keeps out a line it can’t read on a day it needs, by its day in Brussels', () => {
    const odd = { ...line('x', '2026-11-22', '5.00'), currency: 'USD' };
    expect(settle(input({ transactions: [odd] }))).toMatchObject({ kind: 'behind', behind: 'unreadable' });
    // 23:05 UTC on the 20th is the 21st in Brussels: a day the feed needs.
    const late = { ...odd, executionDate: '2026-11-20T23:05:00.000Z' };
    expect(settle(input({ transactions: [late] }))).toMatchObject({ kind: 'behind', behind: 'unreadable' });
  });

  it('starts an account without a statement where the bank’s balance proves it, and stores only after that', () => {
    const first = settle(
      input({
        opening: null,
        startDate: '2026-11-01',
        account: { currency: 'EUR', currentBalance: '1000.00' },
        transactions: [line('a', '2026-11-27', '100.00'), line('b', '2026-11-10', '7.00')],
      }),
    );
    // No opening is made up: the balance less what came after the last settled day is that day's closing.
    expect(first).toEqual({ kind: 'start', day: '2026-11-25', closing: 90_000, settled: '2026-11-25' });
    const next = settle(
      input({
        opening: { kind: 'start', toDate: '2026-11-25', closing: 90_000 },
        startDate: '2026-11-01',
        account: { currency: 'EUR', currentBalance: '1000.00' },
        transactions: [line('a', '2026-11-27', '100.00'), line('b', '2026-11-10', '7.00')],
        syncedAt: '2026-12-02T07:30:00.000Z',
        now: new Date('2026-12-02T09:00:00.000Z'),
      }),
    );
    expect(next).toMatchObject({ kind: 'store', from: '2026-11-26', through: '2026-11-27', opening: 90_000 });
  });

  it('waits to start while the bank holds lines not booked yet that its balance may or may not count', () => {
    const waiting = settle(
      input({
        opening: null,
        account: { currency: 'EUR', currentBalance: '1000.00' },
        pending: [line('p', '2026-11-29', '-10.00')],
      }),
    );
    expect(waiting).toEqual({ kind: 'current', settled: '2026-11-25' });
    expect(settle(input({ opening: null, pending: null }))).toEqual({
      kind: 'current',
      settled: '2026-11-25',
    });
  });

  it('starts no earlier than the day before the business’s first day', () => {
    expect(settle(input({ opening: null, startDate: '2026-12-01' }))).toEqual({
      kind: 'current',
      settled: '2026-11-25',
    });
  });
});

describe('the link’s own file', () => {
  it.each([false, true])(
    'gives back the statements the link stored (its reference the bank’s: %s), and the CAMT reader never sees it',
    (referenceIsBanks) => {
      const transactions = [line('a', '2026-11-21', '-10.00'), line('b', '2026-11-23', '15.00')];
      const result = settle(
        input({ account: { currency: 'EUR', currentBalance: '1005.00' }, transactions, referenceIsBanks }),
      );
      if (result.kind !== 'store') throw new Error(result.kind);
      expect(result.statements[0]?.entries[0]?.bankReference).toBe(referenceIsBanks ? 'BK-a' : null);
      // Ponto writes amounts as JSON numbers.
      const page = JSON.stringify({
        data: transactions.map((t) => ({
          type: 'transaction',
          id: t.id,
          attributes: { ...t, amount: Number(t.amount) },
        })),
        links: {},
        meta: {},
      });
      const bytes = bankLinkFile({
        format: BANK_LINK_FILE,
        provider: 'ponto',
        readAt: '2026-11-30T09:00:00.000Z',
        statements: {
          iban: IBAN,
          currency: 'EUR',
          from: result.from,
          through: result.through,
          opening: result.opening,
          balance: result.balance,
          referenceIsBanks,
        },
        answers: {
          account: JSON.stringify({ data: { id: 'acc', attributes: { reference: IBAN, currency: 'EUR' } } }),
          transactions: [page],
          pending: [],
        },
      });
      expect(isBankLinkFile(bytes)).toBe(true);
      expect(isBankLinkFile(new TextEncoder().encode('<?xml version="1.0"?>'))).toBe(false);
      const back = readBankLinkFile(bytes);
      expect(back?.statements.map(statementFingerprint)).toEqual(result.statements.map(statementFingerprint));
    },
  );
});

describe('when the link reads', () => {
  it('settles a day on the fifth day after it, in Brussels', () => {
    expect(settledThrough('2026-11-30T07:30:00.000Z')).toBe('2026-11-25');
    // 23:30 UTC on the 30th is already the 1st in Brussels.
    expect(settledThrough('2026-11-30T23:30:00.000Z')).toBe('2026-11-26');
  });

  it('reads a while after each of Ponto’s four runs, and is due once per run', () => {
    const { last, next } = readSlots(new Date('2026-11-30T12:00:00.000Z'), 'fbl_example');
    // Ponto's 08:00 run is 07:00 UTC in winter; the read follows within two hours.
    expect(last.getTime()).toBeGreaterThan(Date.parse('2026-11-30T07:00:00.000Z'));
    expect(last.getTime()).toBeLessThan(Date.parse('2026-11-30T09:00:00.000Z'));
    expect(next.getTime()).toBeGreaterThan(Date.parse('2026-11-30T13:00:00.000Z'));
    expect(readDue(new Date('2026-11-30T12:00:00.000Z'), 'fbl_example', null)).toBe(true);
    expect(readDue(new Date('2026-11-30T12:00:00.000Z'), 'fbl_example', new Date(last.getTime() + 1))).toBe(
      false,
    );
  });

  it('counts a consent as ending from 15 days before its end', () => {
    const now = new Date('2026-12-01T00:00:00.000Z');
    expect(consentAt(now, new Date('2026-12-30T00:00:00.000Z'), false)).toBe('ok');
    expect(consentAt(now, new Date('2026-12-10T00:00:00.000Z'), false)).toBe('ending');
    expect(consentAt(now, new Date('2026-11-30T00:00:00.000Z'), false)).toBe('ended');
    expect(consentAt(now, null, true)).toBe('ended');
    expect(consentAt(now, null, false)).toBe('unknown');
  });
});
