import { describe, expect, it } from 'vitest';
import {
  FinanceYearEnd,
  YEAR_END_OPEN_MAX,
  YearEndAnswers,
  YearEndAnswersInput,
} from '../domain/finance-year-end.js';
import { CURRENT_ACCOUNT_INTEREST_NOTE_CENTS, currentAccountLimitForYear } from './answers.js';
import {
  cleanYearEndAnswers,
  mergeYearEndAnswers,
  yearEndAfterBusiness,
  yearEndAsksOn,
  yearEndBalances,
  yearEndBeforeBooks,
  yearEndDecember31Ended,
  yearEndDividendDayWrong,
  yearEndFieldsFor,
  yearEndHasAnswers,
  yearEndInRange,
  yearEndMeasure,
  yearEndNotes,
  yearEndOpenFor,
  yearEndOtherFormTopics,
  yearEndProgress,
  yearEndTopicsFor,
  yearEndTopicsOfFields,
  yearEndTypedBalance,
  yearEndWindow,
  yearEndYearsAsked,
  yearEndYearsOpen,
} from './year-end.js';

const calendar = { fiscalYearStartMonth: 1, startDate: '2024-03-01', addedOn: '2024-03-01' };
const broken = { fiscalYearStartMonth: 7, startDate: '2024-07-01', addedOn: '2024-07-01' };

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

  it('keeps a typed current-account amount only with the way it stood', () => {
    expect(
      cleanYearEndAnswers({ currentAccountEnd: 'zero', currentAccountEndAmount: 5_000_00 }, 'bv'),
    ).toEqual({ currentAccountEnd: 'zero' });
    expect(
      cleanYearEndAnswers({ currentAccountEnd: 'bv_owes', currentAccountEndAmount: 5_000_00 }, 'bv'),
    ).toEqual({ currentAccountEnd: 'bv_owes', currentAccountEndAmount: 5_000_00 });
    expect(yearEndTypedBalance({ currentAccountEnd: 'bv_owes', currentAccountEndAmount: 5_000_00 })).toBe(
      -5_000_00,
    );
    expect(yearEndTypedBalance({ currentAccountEnd: 'owner_owes', currentAccountEndAmount: 7_00 })).toBe(
      7_00,
    );
    expect(yearEndTypedBalance({ currentAccountEnd: 'zero' })).toBe(0);
    expect(yearEndTypedBalance({ currentAccountEndAmount: 7_00 })).toBeNull();
  });

  it('drops another form’s questions, empty text and nulls', () => {
    const clean = cleanYearEndAnswers(
      { hours: 1400, dgaSalary: 58_000_00, note: '', assets: null, car: 'business', carPrivateKm: 0 },
      'eenmanszaak',
    );
    expect(clean).toEqual({ hours: 1400, car: 'business', carPrivateKm: 0 });
  });

  it('keeps a dividend’s day only as a real calendar day inside the fiscal year', () => {
    const year = { from: '2026-01-01', to: '2026-12-31' };
    expect(yearEndDividendDayWrong('2026-06-01', year)).toBe(false);
    expect(yearEndDividendDayWrong(null, year)).toBe(false);
    expect(yearEndDividendDayWrong('2027-01-15', year)).toBe(true);
    expect(yearEndDividendDayWrong('2025-12-31', year)).toBe(true);
    expect(yearEndDividendDayWrong('2026-02-30', year)).toBe(true);
  });

  it('names the question each field belongs to, a follow-up its own question, in the checklist’s order', () => {
    expect(yearEndTopicsOfFields(['dividendAmount', 'dgaSalary', 'hours', 'note'])).toEqual([
      'hours',
      'dga_salary',
      'dividend',
    ]);
  });
});

describe('saving answers over stored ones', () => {
  it('takes only the form’s own fields from a save and keeps every other stored answer untouched', () => {
    const stored = { hours: 1400, moreThanOtherWork: true, car: 'own', carBusinessKm: 8000, later: 'kept' };
    // A BV's save: hours aren't its question, so neither the cleared nor a new value is taken.
    expect(mergeYearEndAnswers(stored, { hours: null, car: 'none', dgaSalary: 10_00 }, 'bv')).toEqual({
      hours: 1400,
      moreThanOtherWork: true,
      later: 'kept',
      car: 'none',
      dgaSalary: 10_00,
    });
    expect(mergeYearEndAnswers({}, { hours: 1400 }, 'bv')).toEqual({});
    // Its own fields: null clears one, a follow-up goes with its answer.
    expect(mergeYearEndAnswers(stored, { hours: null }, 'eenmanszaak')).toEqual({
      moreThanOtherWork: true,
      car: 'own',
      carBusinessKm: 8000,
      later: 'kept',
    });
  });

  it('names another form’s stored answers and clears them on request, never a newer app’s', () => {
    const stored = { hours: 1400, moreThanOtherWork: null, car: 'own', later: 'kept' };
    expect(yearEndOtherFormTopics(stored, 'bv')).toEqual(['hours']);
    expect(yearEndOtherFormTopics(stored, 'eenmanszaak')).toEqual([]);
    expect(mergeYearEndAnswers(stored, {}, 'bv', true)).toEqual({ car: 'own', later: 'kept' });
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

  it('lists this year from its last quarter, and every earlier year until it is handed over', () => {
    expect(yearEndYearsOpen('2025-10-01', calendar)).toEqual([2025, 2024]);
    expect(yearEndYearsOpen('2026-10-01', calendar, new Set([2024]))).toEqual([2026, 2025]);
  });

  it('keeps a year not handed over after the year rolls over, until it is', () => {
    // 2025 was open in its last quarter and still is in January 2027, and after this year's last quarter starts.
    expect(yearEndYearsOpen('2026-12-31', calendar, new Set([2024]))).toEqual([2026, 2025]);
    expect(yearEndYearsOpen('2027-01-01', calendar, new Set([2024]))).toEqual([2026, 2025]);
    expect(yearEndYearsOpen('2027-10-01', calendar, new Set([2024]))).toEqual([2027, 2026, 2025]);
    expect(yearEndYearsOpen('2027-01-01', calendar, new Set([2024, 2025]))).toEqual([2026]);
  });

  it('goes back to the year before the business came into Whombat, and no further than the newest ten', () => {
    const old = { fiscalYearStartMonth: 1, startDate: '2010-01-01', addedOn: '2026-11-20' };
    expect(yearEndYearsOpen('2026-11-20', old)).toEqual([2026, 2025]);
    expect(yearEndYearsOpen('2029-01-05', old)).toEqual([2028, 2027, 2026, 2025]);
    const longAgo = { ...old, addedOn: '2010-01-01' };
    expect(yearEndYearsOpen('2026-11-20', longAgo)).toHaveLength(YEAR_END_OPEN_MAX);
    expect(yearEndYearsOpen('2026-11-20', longAgo)[0]).toBe(2026);
  });

  it('keeps a year with saved answers however old, until it is handed over, within the newest ten', () => {
    const old = { fiscalYearStartMonth: 1, startDate: '2010-01-01', addedOn: '2026-11-20' };
    expect(yearEndYearsOpen('2026-11-20', old, new Set(), [2023])).toEqual([2026, 2025, 2023]);
    expect(yearEndYearsOpen('2026-11-20', old, new Set([2023]), [2023])).toEqual([2026, 2025]);
    // Never a year that hasn't opened or comes before the books, and never more than ten.
    expect(yearEndYearsOpen('2026-11-20', old, new Set(), [2027, 2009])).toEqual([2026, 2025]);
    const many = Array.from({ length: 12 }, (_, i) => 2012 + i);
    const kept = yearEndYearsOpen('2026-11-20', old, new Set(), many);
    expect(kept).toHaveLength(YEAR_END_OPEN_MAX);
    expect(kept.slice(0, 3)).toEqual([2026, 2025, 2023]);
  });

  it('counts a stored checklist as saved only with an answer in it', () => {
    expect(yearEndHasAnswers({})).toBe(false);
    expect(yearEndHasAnswers(null)).toBe(false);
    expect(yearEndHasAnswers({ hours: 1400 })).toBe(true);
  });

  it('never lists a year before the books start', () => {
    expect(yearEndYearsOpen('2025-03-01', calendar)).toEqual([2024]);
    expect(yearEndYearsOpen('2024-09-30', calendar)).toEqual([]);
    expect(yearEndBeforeBooks(2023, calendar)).toBe(true);
    expect(yearEndBeforeBooks(2024, calendar)).toBe(false);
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
    // A period turned round reaches nothing.
    expect(yearEndInRange(2026, 1, { from: '2026-12-31', to: '2026-10-01' })).toBe(false);
  });

  it('says 31 December has ended only from the next day on', () => {
    expect(yearEndDecember31Ended(2026, '2026-12-31')).toBe(false);
    expect(yearEndDecember31Ended(2026, '2027-01-01')).toBe(true);
    // A broken year holds its starting year's 31 December.
    expect(yearEndDecember31Ended(2025, '2026-04-01')).toBe(true);
  });

  it('measures a year so far until it ends, and 31 December once that day has ended', () => {
    expect(yearEndMeasure(2026, 1, '2026-11-15', '2025-01-01')).toMatchObject({
      upTo: '2026-11-15',
      balanceOn: '2026-11-15',
      final: false,
    });
    expect(yearEndMeasure(2026, 1, '2026-12-31', '2025-01-01')).toMatchObject({
      balanceOn: '2026-12-31',
      final: false,
    });
    expect(yearEndMeasure(2026, 1, '2027-01-01', '2025-01-01')).toMatchObject({
      upTo: '2026-12-31',
      balanceOn: '2026-12-31',
      final: true,
    });
    // A broken year: 31 December has passed by the time its checklist opens, and entries count to today.
    expect(yearEndMeasure(2025, 7, '2026-04-02', '2025-07-01')).toMatchObject({
      upTo: '2026-04-02',
      balanceOn: '2025-12-31',
      final: true,
      balanceKnown: true,
    });
    // Books that start in February 2026 don't know 31 December 2025: no balance for it, not even zero.
    expect(yearEndMeasure(2025, 7, '2026-04-02', '2026-02-01')).toMatchObject({
      balanceOn: '2025-12-31',
      balanceKnown: false,
    });
  });
});

describe('the books’ notes for a BV’s current account', () => {
  const ca = (
    balance: number | null,
    byYou = Math.max(balance ?? 0, 0),
    toYou = Math.max(-(balance ?? 0), 0),
    year = 2026,
    final = true,
  ) => ({
    accountCode: '1800',
    accountName: 'Current account',
    december31: `${year}-12-31`,
    final,
    balanceOn: final ? `${year}-12-31` : `${year}-11-15`,
    balance,
    largestOwedByYou: byYou,
    largestOwedToYou: toYou,
  });
  const notes = (
    currentAccount: ReturnType<typeof ca> | null,
    formKind: 'bv' | 'eenmanszaak' = 'bv',
    currency = 'EUR',
    answers: YearEndAnswers = {},
    today = '2027-02-01',
  ) =>
    yearEndNotes({
      formKind,
      currency,
      fiscalYear: currentAccount ? Number(currentAccount.december31.slice(0, 4)) : 2026,
      today: currentAccount && !currentAccount.final ? currentAccount.balanceOn : today,
      currentAccount,
      answers,
    }).map((n) => n.code);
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

  it('says nothing about 31 December before that day has ended, while a crossing so far is already a fact', () => {
    expect(notes(ca(limit2026 + 1, limit2026 + 1, 0, 2026, false))).toEqual(['current_account_interest']);
    expect(
      notes(ca(CURRENT_ACCOUNT_INTEREST_NOTE_CENTS, CURRENT_ACCOUNT_INTEREST_NOTE_CENTS, 0, 2026, false)),
    ).toEqual([]);
  });

  it('gives the same notes from the owner’s own 31 December figure when the chart has no account, once that day ended', () => {
    const owes = { currentAccountEnd: 'owner_owes', currentAccountEndAmount: limit2026 + 1 } as const;
    expect(notes(null, 'bv', 'EUR', owes)).toEqual(['current_account_limit', 'current_account_interest']);
    expect(notes(null, 'bv', 'EUR', owes, '2026-12-31')).toEqual([]);
    const owed = { currentAccountEnd: 'bv_owes', currentAccountEndAmount: limit2026 + 1 } as const;
    expect(notes(null, 'bv', 'EUR', owed)).toEqual(['current_account_interest']);
    // The books' figure wins whenever the chart has the account.
    expect(notes(ca(0), 'bv', 'EUR', owes)).toEqual([]);
  });

  it('takes the owner’s own figure when the books start after 31 December, with the most owed on the days they cover', () => {
    const owes = { currentAccountEnd: 'owner_owes', currentAccountEndAmount: limit2026 + 1 } as const;
    expect(notes(ca(null), 'bv', 'EUR', owes)).toEqual(['current_account_limit', 'current_account_interest']);
    // Without it nothing is said about 31 December, while a crossing the books saw still counts.
    expect(notes(ca(null))).toEqual([]);
    expect(notes(ca(null, CURRENT_ACCOUNT_INTEREST_NOTE_CENTS + 1, 0))).toEqual(['current_account_interest']);
  });

  it('says nothing for another form, another currency or nothing to go on', () => {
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

  it('follows each entry in posting order, so a draw and its repayment on one day still show between them', () => {
    // €10,000 owed at the start of the day, €10,000 more drawn, then repaid: €20,000 in between.
    const steps = [
      { day: '2026-05-01', net: 10_000_00 },
      { day: '2026-05-01', net: -10_000_00 },
    ];
    const figures = yearEndBalances(10_000_00, steps, '2026-12-31');
    expect(figures).toEqual({ balance: 10_000_00, largestOwedByYou: 20_000_00, largestOwedToYou: 0 });
    expect(figures.largestOwedByYou).toBeGreaterThan(CURRENT_ACCOUNT_INTEREST_NOTE_CENTS);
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
      handedOverOn: null,
      version: 0,
      updatedAt: null,
      currency: 'EUR',
      december31Ended: false,
      currentAccount: null,
      notes: [],
    };
    expect(FinanceYearEnd.safeParse(empty).success).toBe(true);
  });
});

describe('stopped businesses (endedOn)', () => {
  it('keeps the fiscal year holding endedOn open and stops later fiscal years', () => {
    const stopped = { ...calendar, endedOn: '2025-06-30' };
    expect(yearEndAfterBusiness(2025, stopped)).toBe(false);
    expect(yearEndAfterBusiness(2026, stopped)).toBe(true);
    expect(yearEndOpenFor(2025, '2026-12-05', stopped)).toBe(true);
    expect(yearEndOpenFor(2026, '2026-12-05', stopped)).toBe(false);
    expect(yearEndYearsOpen('2026-12-05', stopped)).toEqual([2025, 2024]);
    // Even if 2026 had saved answers before endedOn was set, it does not open after endedOn.
    expect(yearEndYearsOpen('2026-12-05', stopped, new Set([2024, 2025]), [2026])).toEqual([]);
  });

  it('handles broken fiscal years and endedOn before startDate', () => {
    // Broken fiscal year starts July: endedOn 2026-02-15 is in FY 2025 (2025-07-01..2026-06-30).
    const brokenStopped = { ...broken, endedOn: '2026-02-15' };
    expect(yearEndAfterBusiness(2025, brokenStopped)).toBe(false);
    expect(yearEndAfterBusiness(2026, brokenStopped)).toBe(true);
    expect(yearEndYearsOpen('2027-05-01', brokenStopped, new Set([2024]))).toEqual([2025]);

    // Stopped before Whombat books started: no open year-end checklists at all.
    const beforeBooks = {
      fiscalYearStartMonth: 1,
      startDate: '2026-01-01',
      addedOn: '2026-12-01',
      endedOn: '2025-12-31',
    };
    expect(yearEndOpenFor(2026, '2026-12-05', beforeBooks)).toBe(false);
    expect(yearEndYearsOpen('2026-12-05', beforeBooks)).toEqual([]);
  });
});

describe('when To do asks for a checklist', () => {
  it('asks for a calendar year from the day after it ends, not on its last day', () => {
    expect(yearEndAsksOn(2026, calendar)).toBe('2027-01-01');
    // Reports has it from the last quarter; To do waits for the year to be over.
    expect(yearEndYearsOpen('2026-12-05', calendar, new Set([2024, 2025]))).toEqual([2026]);
    expect(yearEndYearsAsked('2026-12-05', calendar, new Set([2024, 2025]))).toEqual([]);
    expect(yearEndYearsAsked('2026-12-31', calendar, new Set([2024, 2025]))).toEqual([]);
    expect(yearEndYearsAsked('2027-01-01', calendar, new Set([2024, 2025]))).toEqual([2026]);
  });

  it('asks for a fiscal year starting in July from the July after it ends', () => {
    expect(yearEndAsksOn(2025, broken)).toBe('2026-07-01');
    expect(yearEndYearsOpen('2026-06-30', broken, new Set([2024]))).toEqual([2025]);
    expect(yearEndYearsAsked('2026-06-30', broken, new Set([2024]))).toEqual([]);
    expect(yearEndYearsAsked('2026-07-01', broken, new Set([2024]))).toEqual([2025]);
  });

  it('asks a business that stopped inside a year from the day after its last day', () => {
    const stopped = { ...calendar, endedOn: '2026-04-15' };
    expect(yearEndAsksOn(2026, stopped)).toBe('2026-04-16');
    expect(yearEndYearsAsked('2026-04-15', stopped, new Set([2024, 2025]))).toEqual([]);
    expect(yearEndYearsAsked('2026-04-16', stopped, new Set([2024, 2025]))).toEqual([2026]);
    // A stop on the year's last day, or after the year, changes nothing for that year.
    expect(yearEndAsksOn(2026, { ...calendar, endedOn: '2026-12-31' })).toBe('2027-01-01');
    expect(yearEndAsksOn(2025, stopped)).toBe('2026-01-01');
  });

  it('keeps asking for an earlier year until it is handed over, and never early for one the owner started', () => {
    expect(yearEndYearsAsked('2026-12-05', calendar, new Set([2024]))).toEqual([2025]);
    expect(yearEndYearsAsked('2026-12-05', calendar, new Set([2024]), [2026])).toEqual([2025]);
    expect(yearEndYearsAsked('2027-01-01', calendar, new Set([2024]), [2026])).toEqual([2026, 2025]);
  });
});
