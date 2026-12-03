import { describe, expect, it } from 'vitest';
import { FinanceYearEnd, YearEndAnswers, YearEndAnswersInput } from '../domain/finance-year-end.js';
import { CURRENT_ACCOUNT_INTEREST_NOTE_CENTS, currentAccountLimitForYear } from './answers.js';
import {
  cleanYearEndAnswers,
  yearEndBalances,
  yearEndFieldsFor,
  yearEndInRange,
  yearEndNotes,
  yearEndOpenFor,
  yearEndProgress,
  yearEndTopicsFor,
  yearEndWindow,
  yearEndYearsOpen,
} from './year-end.js';

const calendar = { fiscalYearStartMonth: 1, startDate: '2024-03-01' };
const broken = { fiscalYearStartMonth: 7, startDate: '2024-07-01' };

describe('year-end questions per legal form', () => {
  it('asks a BV about salary, dividend and its current account, and not about hours', () => {
    const bv = yearEndTopicsFor('bv');
    expect(bv).toEqual(expect.arrayContaining(['car', 'home_office', 'assets', 'dga_salary', 'dividend']));
    expect(bv).toContain('current_account');
    expect(bv).not.toContain('hours');
  });

  it('asks an eenmanszaak about hours, and nothing a BV alone has', () => {
    const one = yearEndTopicsFor('eenmanszaak');
    expect(one).toContain('hours');
    expect(one).not.toContain('dga_salary');
    expect(one).not.toContain('dividend');
    expect(one).not.toContain('current_account');
  });

  it('asks an unconfirmed form only what every form gets', () => {
    expect(yearEndTopicsFor(null)).toEqual(['car', 'home_office', 'assets']);
    expect(yearEndFieldsFor(null).has('note')).toBe(true);
    expect(yearEndFieldsFor(null).has('hours')).toBe(false);
  });

  it('counts a question answered by its main answer, not its follow-ups', () => {
    expect(yearEndProgress({}, 'bv')).toEqual({ answered: 0, total: 6 });
    expect(yearEndProgress({ car: 'none', dividend: false, hours: 1300 }, 'bv')).toEqual({
      answered: 2,
      total: 6,
    });
    expect(yearEndProgress({ carPrivateKm: 300 }, 'bv').answered).toBe(0);
    expect(yearEndProgress({ hours: 1300, homeOffice: false }, 'eenmanszaak')).toEqual({
      answered: 2,
      total: 4,
    });
  });
});

describe('cleaning answers', () => {
  it('keeps follow-ups only under the answer that asks them', () => {
    const clean = cleanYearEndAnswers(
      {
        car: 'own',
        carPrivateKm: 400,
        carTripLog: true,
        carBusinessKm: 9000,
        homeOffice: false,
        homeOfficeSelfContained: true,
        assets: true,
        assetsList: 'Laptop',
        dividend: false,
        dividendAmount: 100_00,
      },
      'bv',
    );
    expect(Object.keys(clean).sort()).toEqual([
      'assets',
      'assetsList',
      'car',
      'carBusinessKm',
      'dividend',
      'homeOffice',
    ]);
  });

  it('drops another form’s questions, empty text and nulls', () => {
    const clean = cleanYearEndAnswers(
      { hours: 1400, dgaSalary: 58_000_00, note: '', assets: null, car: 'business', carPrivateKm: 0 },
      'eenmanszaak',
    );
    expect(clean).toEqual({ hours: 1400, car: 'business', carPrivateKm: 0 });
  });
});

describe('when a checklist shows', () => {
  it('opens on the first day of a calendar year’s last quarter', () => {
    expect(yearEndWindow(2026, 1)).toEqual({
      from: '2026-01-01',
      to: '2026-12-31',
      opensOn: '2026-10-01',
      december31: '2026-12-31',
    });
  });

  it('opens three months before a broken fiscal year ends, which still holds its starting year’s 31 December', () => {
    const w = yearEndWindow(2025, 7);
    expect(w.to).toBe('2026-06-30');
    expect(w.opensOn).toBe('2026-04-01');
    expect(w.december31).toBe('2025-12-31');
  });

  it('lists this year from its last quarter, and last year until it is handed over', () => {
    expect(yearEndYearsOpen('2026-09-30', calendar)).toEqual([2025]);
    expect(yearEndYearsOpen('2026-10-01', calendar)).toEqual([2026, 2025]);
    expect(yearEndYearsOpen('2025-10-01', calendar)).toEqual([2025, 2024]);
  });

  it('never lists a year before the books start', () => {
    expect(yearEndYearsOpen('2025-03-01', calendar)).toEqual([2024]);
    expect(yearEndYearsOpen('2024-09-30', calendar)).toEqual([]);
    expect(yearEndOpenFor(2023, '2026-12-01', calendar)).toBe(false);
    expect(yearEndOpenFor(2026, '2026-09-30', calendar)).toBe(false);
    expect(yearEndOpenFor(2026, '2026-10-01', calendar)).toBe(true);
  });

  it('follows a broken fiscal year', () => {
    expect(yearEndYearsOpen('2026-03-31', broken)).toEqual([2024]);
    expect(yearEndYearsOpen('2026-04-01', broken)).toEqual([2025, 2024]);
  });

  it('belongs to a period that reaches into the year’s last quarter', () => {
    expect(yearEndInRange(2026, 1, { from: '2026-01-01', to: '2026-12-03' })).toBe(true);
    expect(yearEndInRange(2026, 1, { from: '2026-10-01', to: '2026-12-31' })).toBe(true);
    expect(yearEndInRange(2026, 1, { from: '2026-01-01', to: '2026-09-30' })).toBe(false);
    expect(yearEndInRange(2026, 1, { from: '2027-01-01', to: '2027-03-31' })).toBe(false);
  });
});

describe('the books’ notes for a BV’s current account', () => {
  const ca = (balance: number, byYou = Math.max(balance, 0), toYou = Math.max(-balance, 0), year = 2026) => ({
    accountCode: '1800',
    accountName: 'Current account',
    december31: `${year}-12-31`,
    balance,
    largestOwedByYou: byYou,
    largestOwedToYou: toYou,
  });
  const notes = (
    currentAccount: ReturnType<typeof ca> | null,
    formKind: 'bv' | 'eenmanszaak' = 'bv',
    currency = 'EUR',
  ) => yearEndNotes({ formKind, currency, currentAccount }).map((n) => n.code);
  const limit2026 = currentAccountLimitForYear(2026);

  it('notes owing the BV more than that year’s limit on 31 December, which also passes the interest threshold', () => {
    expect(notes(ca(limit2026 + 1))).toEqual(['current_account_limit', 'current_account_interest']);
    expect(notes(ca(limit2026))).toEqual(['current_account_interest']);
  });

  it('uses each year’s own limit, and none before the limit began', () => {
    const between = currentAccountLimitForYear(2023) - 1;
    expect(between).toBeGreaterThan(limit2026);
    expect(notes(ca(between, between, 0, 2023))).not.toContain('current_account_limit');
    expect(notes(ca(between, between, 0, 2024))).toContain('current_account_limit');
    expect(notes(ca(limit2026 * 2, limit2026 * 2, 0, 2022))).not.toContain('current_account_limit');
  });

  it('notes the interest threshold either way at any time of the year, even when the year ends at zero', () => {
    const above = CURRENT_ACCOUNT_INTEREST_NOTE_CENTS + 1;
    expect(notes(ca(0, above, 0))).toEqual(['current_account_interest']);
    expect(notes(ca(0, 0, above))).toEqual(['current_account_interest']);
    expect(notes(ca(0, CURRENT_ACCOUNT_INTEREST_NOTE_CENTS, CURRENT_ACCOUNT_INTEREST_NOTE_CENTS))).toEqual(
      [],
    );
  });

  it('says nothing for another form, another currency or a chart without the account', () => {
    expect(notes(ca(limit2026 * 2), 'eenmanszaak')).toEqual([]);
    expect(notes(ca(limit2026 * 2), 'bv', 'USD')).toEqual([]);
    expect(notes(null)).toEqual([]);
  });
});

describe('current account figures', () => {
  it('takes the balance at 31 December and the most owed each way at a day’s end', () => {
    const days = [
      { day: '2026-02-01', net: 25_000_00 },
      { day: '2026-06-01', net: -60_000_00 },
      { day: '2026-12-31', net: 10_000_00 },
    ];
    expect(yearEndBalances(1_000_00, days, '2026-12-31')).toEqual({
      balance: -24_000_00,
      largestOwedByYou: 26_000_00,
      largestOwedToYou: 34_000_00,
    });
  });

  it('keeps 31 December’s balance in a fiscal year that runs on', () => {
    const days = [
      { day: '2025-12-30', net: 20_000_00 },
      { day: '2026-01-15', net: -20_000_00 },
    ];
    expect(yearEndBalances(0, days, '2025-12-31').balance).toBe(20_000_00);
  });

  it('counts the opening balance as the year’s first figure', () => {
    expect(yearEndBalances(-40_000_00, [], '2026-12-31')).toEqual({
      balance: -40_000_00,
      largestOwedByYou: 0,
      largestOwedToYou: 40_000_00,
    });
  });
});

describe('year-end shapes', () => {
  it('refuses unknown fields from the apps but reads them from a newer box', () => {
    expect(YearEndAnswersInput.safeParse({ hours: 1300, extra: 1 }).success).toBe(false);
    expect(YearEndAnswers.safeParse({ hours: 1300, extra: 1 }).success).toBe(true);
    expect(YearEndAnswersInput.safeParse({ hours: -1 }).success).toBe(false);
    expect(YearEndAnswersInput.safeParse({ car: 'boat' }).success).toBe(false);
    expect(YearEndAnswersInput.safeParse({ hours: null, note: null }).success).toBe(true);
  });

  it('reads a checklist with nothing stored yet', () => {
    const empty = {
      administrationId: 'fad_example',
      fiscalYear: 2026,
      from: '2026-01-01',
      to: '2026-12-31',
      opensOn: '2026-10-01',
      formKind: null,
      topics: yearEndTopicsFor(null),
      answers: {},
      answered: 0,
      total: 3,
      handedOverAt: null,
      version: 0,
      updatedAt: null,
      currency: 'EUR',
      currentAccount: null,
      notes: [],
    };
    expect(FinanceYearEnd.safeParse(empty).success).toBe(true);
  });
});
