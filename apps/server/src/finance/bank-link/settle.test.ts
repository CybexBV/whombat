/**
 * Which days the bank link stores (`settle.ts`) and the file it keeps (`envelope.ts`): settled days only, proved by an
 * opening the link didn't make and the bank's booked balance at one time with the lines, from the last statement in the
 * books (or the link's start) on, never after a statement that stops partway through a day, and never while lines not
 * booked yet may or may not be in the balance; the same statements read back from the file.
 */
import { describe, expect, it } from 'vitest';
import { statementFingerprint } from '../bank/camt';
import { BANK_LINK_FILE, bankLinkFile, isBankLinkFile, readBankLinkFile } from './envelope';
import type { PontoTransaction } from './ponto-read';
import { consentAt, readDue, readSlots, settledThrough } from './schedule';
import { type SettleInput, type StoredEnd, settle, statementEnd } from './settle';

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
  pendingInBalance: 'unknown',
  syncedAt: '2026-11-30T07:30:00.000Z',
  balanceAt: '2026-11-30T07:30:00.000Z',
  linesAt: '2026-11-30T07:30:00.000Z',
  pendingAt: '2026-11-30T07:30:00.000Z',
  now: new Date('2026-11-30T09:00:00.000Z'),
  opening: { kind: 'statement', toDate: '2026-11-20', closing: 100_000 },
  startDate: '2026-01-01',
  referenceIsBanks: false,
  ...over,
});

describe('settling the link’s days', () => {
  it('names a first day that may repeat the file’s last day as an overlap, before the balance is weighed', () => {
    // The file ends on the 20th with a €5 debit; the link has one on the 21st, the same movement a day on.
    const fileLastDay = [
      { day: '2026-11-20' as const, amount: -500, bankRef: 'F-1', counterpartyIban: null },
    ];
    const twice = input({
      account: { currency: 'EUR', currentBalance: '1000.00' },
      transactions: [line('a', '2026-11-21', '-5.00')],
      fileLastDay,
    });
    expect(settle(twice)).toMatchObject({ kind: 'behind', behind: 'overlap' });
    // Without the file's lines it is the balance that doesn't add up; another amount isn't the same movement.
    expect(settle({ ...twice, fileLastDay: null })).toMatchObject({ kind: 'behind', behind: 'balance' });
    expect(
      settle({ ...twice, fileLastDay: [{ ...fileLastDay[0], amount: -700 }] as typeof fileLastDay }),
    ).toMatchObject({ kind: 'behind', behind: 'balance' });
  });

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

  it('refuses a missing line that an unrelated pending one would hide, at a bank known to leave them out', () => {
    // €100 in the books, €130 booked at the bank, but the feed gives only €20 of the €30: a €10 line is missing. A
    // pending €10 the bank's balance leaves out must not make up for it.
    const result = settle(
      input({
        pendingInBalance: 'out',
        opening: { kind: 'statement', toDate: '2026-11-20', closing: 10_000 },
        account: { currency: 'EUR', currentBalance: '130.00' },
        transactions: [line('a', '2026-11-21', '20.00')],
        pending: [line('p', '2026-11-29', '10.00')],
      }),
    );
    expect(result).toEqual({ kind: 'behind', behind: 'balance', settled: '2026-11-25' });
  });

  it('proves nothing while a bank not known to count pending lines or leave them out holds any', () => {
    // €100 in the books and €130 booked at the bank; its current balance says €120 because it counts a pending €10
    // debit. The feed gives only €20 of the €30: weighed as it is, the balance would hide the missing €10.
    const signed = {
      account: { currency: 'EUR', currentBalance: '120.00' },
      transactions: [line('a', '2026-11-21', '20.00')],
      pending: [line('p', '2026-11-29', '-10.00')],
    };
    const opening = { kind: 'statement' as const, toDate: '2026-11-20' as const, closing: 10_000 };
    expect(settle(input({ ...signed, opening }))).toEqual({
      kind: 'wait',
      wait: 'pending',
      settled: '2026-11-25',
    });
    // On a first start too: no closing is proved from that balance.
    expect(settle(input({ ...signed, opening: null }))).toEqual({
      kind: 'wait',
      wait: 'pending',
      settled: '2026-11-25',
    });
    // Pending lines it couldn't read whole prove nothing either.
    expect(settle(input({ ...signed, pending: null, opening }))).toMatchObject({ kind: 'wait' });
    // Known to count them, the €10 comes off and the missing line shows.
    expect(settle(input({ ...signed, opening, pendingInBalance: 'in' }))).toMatchObject({
      kind: 'behind',
      behind: 'balance',
    });
    // Without any, the balance says the same either way.
    expect(settle(input({ ...signed, pending: [], opening }))).toMatchObject({ kind: 'store' });
  });

  it('takes the lines not booked yet off a balance known to count them, dates or not, and says so', () => {
    const result = settle(
      input({
        pendingInBalance: 'in',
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
          pendingInBalance: 'in',
          account: { currency: 'EUR', currentBalance: '1075.00' },
          transactions: [line('a', '2026-11-21', '65.00')],
          pending: null,
        }),
      ),
    ).toMatchObject({ kind: 'wait', wait: 'pending_unread' });
    // One it can't read as the account's is a line Whombat can't read.
    expect(
      settle(
        input({
          pendingInBalance: 'in',
          account: { currency: 'EUR', currentBalance: '1075.00' },
          transactions: [line('a', '2026-11-21', '65.00')],
          pending: [{ ...line('p', '2026-11-30', '10.00'), currency: 'USD' }],
        }),
      ),
    ).toMatchObject({ kind: 'behind', behind: 'unreadable' });
  });

  it('weighs the balance only against lines of its own time', () => {
    // Ponto's runs both say 07:30, but the balance is from 06:45, before a +€10 booked at 07:00: the €120 it gives is
    // the closing before that line, not after it. Nothing is proved, on a first start or after a statement.
    const lagging = {
      account: { currency: 'EUR', currentBalance: '1000.00' },
      transactions: [{ ...line('a', '2026-11-30', '10.00'), executionDate: '2026-11-30T07:00:00.000Z' }],
      balanceAt: '2026-11-30T06:45:00.000Z',
    };
    expect(settle(input({ ...lagging, opening: null }))).toEqual({
      kind: 'wait',
      wait: 'line_after',
      settled: '2026-11-25',
    });
    expect(settle(input(lagging))).toMatchObject({ kind: 'wait', wait: 'line_after' });
    // Its time caught up: the line is in the balance, and the 25th's closing is proved.
    expect(settle(input({ ...lagging, opening: null, balanceAt: '2026-11-30T07:30:00.000Z' }))).toEqual({
      kind: 'start',
      day: '2026-11-25',
      closing: 99_000,
      settled: '2026-11-25',
    });
    // A balance without a time, or lines fetched in another run, prove nothing.
    expect(settle(input({ balanceAt: null }))).toMatchObject({ kind: 'wait', wait: 'balance_time' });
    expect(settle(input({ linesAt: null }))).toMatchObject({ kind: 'wait', wait: 'lines_time' });
    expect(settle(input({ linesAt: '2026-11-30T01:30:00.000Z' }))).toMatchObject({
      kind: 'wait',
      wait: 'cutoff',
      gapMinutes: -360,
    });
    expect(settle(input({ linesAt: '2026-11-30T08:45:00.000Z' }))).toMatchObject({
      kind: 'wait',
      wait: 'cutoff',
      gapMinutes: 75,
    });
  });

  it('weighs no balance newer than the lines’ fetch, however close', () => {
    // The 25th closed at €100. The lines were fetched at 07:00, a €10 credit came in at 07:15, and the balance of 07:30
    // says €110: the list never saw the credit, so neither a start nor a statement's days are proved by it.
    const ahead = {
      account: { currency: 'EUR', currentBalance: '110.00' },
      balanceAt: '2026-11-30T07:30:00.000Z',
      linesAt: '2026-11-30T07:00:00.000Z',
      pendingAt: '2026-11-30T07:00:00.000Z',
    };
    expect(settle(input({ ...ahead, opening: null }))).toEqual({
      kind: 'wait',
      wait: 'cutoff',
      gapMinutes: -30,
      settled: '2026-11-25',
    });
    expect(
      settle(input({ ...ahead, opening: { kind: 'statement', toDate: '2026-11-20', closing: 10_000 } })),
    ).toMatchObject({ kind: 'wait', wait: 'cutoff' });
    // Fetched again after the balance's time, with the credit: the 25th's €100 is proved.
    expect(
      settle(
        input({
          ...ahead,
          opening: null,
          linesAt: '2026-11-30T07:31:00.000Z',
          pendingAt: '2026-11-30T07:31:00.000Z',
          transactions: [{ ...line('c', '2026-11-30', '10.00'), executionDate: '2026-11-30T07:15:00.000Z' }],
        }),
      ),
    ).toMatchObject({ kind: 'start', day: '2026-11-25', closing: 10_000 });
  });

  it('weighs lines not booked yet only as Ponto fetched them with the booked ones', () => {
    // A pending list from another fetch than the booked lines may miss a line the balance counted.
    const apart = { pendingAt: '2026-11-30T06:00:00.000Z' };
    expect(settle(input({ ...apart, opening: null }))).toMatchObject({ kind: 'wait', wait: 'pending_time' });
    expect(settle(input({ ...apart, pendingInBalance: 'in' }))).toMatchObject({
      kind: 'wait',
      wait: 'pending_time',
    });
    expect(settle(input({ pendingAt: null }))).toMatchObject({ kind: 'wait', wait: 'pending_time' });
    // A bank known to leave them out of its balance doesn't need them.
    expect(settle(input({ ...apart, opening: null, pendingInBalance: 'out' }))).toMatchObject({
      kind: 'start',
    });
  });

  it('never joins after a statement that stops partway through its last day', () => {
    // A statement file ends at noon on the 24th with €1,000; that afternoon a €5 debit and its refund change nothing
    // in the balance, but taking the 25th on would leave them out.
    const noon = Date.parse('2026-11-24T11:00:00.000Z');
    const afternoon = {
      account: { currency: 'EUR', currentBalance: '1000.00' },
      transactions: [
        { ...line('d', '2026-11-24', '-5.00'), executionDate: '2026-11-24T13:00:00.000Z' },
        { ...line('r', '2026-11-24', '5.00'), executionDate: '2026-11-24T15:00:00.000Z' },
      ],
    };
    const ending = (end: StoredEnd) =>
      settle(input({ ...afternoon, opening: { kind: 'statement', ...statementEnd(end), closing: 100_000 } }));
    expect(ending({ toDate: '2026-11-24', toAt: noon, toLocal: false })).toEqual({
      kind: 'behind',
      behind: 'partial',
      settled: '2026-11-25',
    });
    const at = (toAt: string, toLocal: boolean | null) =>
      ending({ toDate: '2026-11-24', toAt: Date.parse(toAt), toLocal }).kind;
    // One that runs to the day's last second is whole: written with a zone, as the clock in Brussels reads without one.
    expect(at('2026-11-24T22:59:59.000Z', false)).toBe('current');
    expect(at('2026-11-24T23:00:00.000Z', false)).toBe('current');
    expect(at('2026-11-24T23:59:59.000Z', true)).toBe('current');
    // Anything short of it isn't: 23:59:00 leaves the last minute out, and 23:30 without a zone is 23:30 in Brussels.
    expect(at('2026-11-24T22:59:00.000Z', false)).toBe('behind');
    expect(at('2026-11-24T23:30:00.000Z', true)).toBe('behind');
    // Stored before how it was written was kept: whole as a clock reading, or as an instant in the day's last second
    // in Brussels, which is how a bank writes it with its zone (23:59:59+01:00); 23:59:00+01:00 and 23:30 aren't.
    expect(at('2026-11-24T23:59:59.000Z', null)).toBe('current');
    expect(at('2026-11-24T22:59:59.000Z', null)).toBe('current');
    expect(at('2026-11-24T22:59:59.999Z', null)).toBe('current');
    expect(at('2026-11-24T22:59:00.000Z', null)).toBe('behind');
    expect(at('2026-11-24T23:30:00.000Z', null)).toBe('behind');
    // Said only once the link would join after it: a file of yesterday's morning waits for its day to settle.
    expect(
      settle(
        input({
          opening: {
            kind: 'statement',
            ...statementEnd({ toDate: '2026-11-28', toAt: Date.parse('2026-11-28T11:00:00.000Z') }),
            closing: 100_000,
          },
        }),
      ),
    ).toEqual({ kind: 'current', settled: '2026-11-25' });
  });

  it('reads an end at the midnight that starts a file’s last named day as the whole day before', () => {
    // `ToDtTm` 2026-11-25T00:00:00+01:00 is the end of the 24th: the link may take the 25th.
    const whole = { toDate: '2026-11-24', whole: true };
    expect(
      statementEnd({ toDate: '2026-11-25', toAt: Date.parse('2026-11-24T23:00:00.000Z'), toLocal: false }),
    ).toEqual(whole);
    expect(
      statementEnd({ toDate: '2026-11-25', toAt: Date.parse('2026-11-25T00:00:00.000Z'), toLocal: true }),
    ).toEqual(whole);
    for (const toAt of ['2026-11-24T23:00:00.000Z', '2026-11-25T00:00:00.000Z'])
      expect(statementEnd({ toDate: '2026-11-25', toAt: Date.parse(toAt), toLocal: null })).toEqual(whole);
    // A minute on is part of the 25th, which then stops partway.
    expect(
      statementEnd({ toDate: '2026-11-25', toAt: Date.parse('2026-11-24T23:01:00.000Z'), toLocal: false }),
    ).toEqual({ toDate: '2026-11-25', whole: false });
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
    const pending = [line('p', '2026-11-29', '-10.00')];
    const waiting = settle(
      input({ opening: null, account: { currency: 'EUR', currentBalance: '1000.00' }, pending }),
    );
    expect(waiting).toEqual({ kind: 'wait', wait: 'pending', settled: '2026-11-25' });
    expect(settle(input({ opening: null, pending: null }))).toEqual({
      kind: 'wait',
      wait: 'pending_unread',
      settled: '2026-11-25',
    });
    // A bank known to leave them out of its balance starts all the same.
    expect(settle(input({ opening: null, pending, pendingInBalance: 'out' }))).toMatchObject({
      kind: 'start',
      closing: 100_000,
    });
    // Two that cancel out aren't none: the balance may count the debit and not the credit.
    const pair = [line('p', '2026-11-29', '-10.00'), line('q', '2026-11-29', '10.00')];
    expect(settle(input({ opening: null, pending: pair }))).toEqual(waiting);
    expect(settle(input({ pending: pair }))).toMatchObject({ kind: 'wait', wait: 'pending' });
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
