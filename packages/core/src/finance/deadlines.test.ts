import { describe, expect, it } from 'vitest';
import { VAT_RETURN_PERIODS_MAX } from '../domain/finance-deadlines.js';
import { previousVatPeriod } from './answers.js';
import {
  activeDeadlineReminders,
  allowedVatPeriods,
  capDeadlineList,
  type DeadlineAdminFacts,
  daysBetween,
  deadlinePeriodAfterEnd,
  deadlineTodoKey,
  defaultAnnualPeriodFor,
  isAllowedDeadlineYear,
  isOverdueSalesInvoice,
  isWeekendDate,
  lastWeekdayOnOrBefore,
  nextVatPeriod,
  obligationApplicability,
  overdueInvoiceTodoKey,
  pickNextDeadline,
  reminderLeadDays,
  resolveBusinessDeadlines,
  standardVatDueDate,
  standardVatPeriods,
  vatCadenceChangeStart,
  vatCadenceForPeriod,
  vatCadencePeriods,
  vatHistoryFrom,
  vatPeriodChangesFrom,
  vatReturnAppliesForPeriod,
  vatReturnPeriods,
} from './deadlines.js';
import { placeTodo } from './todo.js';

const BV: DeadlineAdminFacts = {
  id: 'fad_bv',
  baseCurrency: 'EUR',
  formKind: 'bv',
  vatFiling: 'returns',
  vatPeriod: 'quarter',
  fiscalYearStartMonth: 1,
  startDate: '2026-01-01',
  officialFiler: 'accountant',
};

const EZ: DeadlineAdminFacts = {
  id: 'fad_ez',
  baseCurrency: 'EUR',
  formKind: 'eenmanszaak',
  vatFiling: 'returns',
  vatPeriod: 'quarter',
  fiscalYearStartMonth: 1,
  startDate: '2026-01-01',
  officialFiler: 'whombat',
};

describe('VAT seam and standard Dutch VAT dates', () => {
  it('computes monthly, quarterly and yearly standard VAT dates and treats weekends as not moving', () => {
    expect(standardVatDueDate({ ...BV, vatPeriod: 'month' }, '2026-01')).toBe('2026-02-28');
    expect(standardVatDueDate({ ...BV, vatPeriod: 'month' }, '2026-12')).toBe('2027-01-31');
    expect(standardVatDueDate(BV, '2026-Q1')).toBe('2026-04-30');
    expect(standardVatDueDate(BV, '2026-Q3')).toBe('2026-10-31');
    expect(standardVatDueDate(BV, '2026-Q4')).toBe('2027-01-31');
    // Yearly return: before 1 April = 31 March (verified belastingdienst.nl).
    expect(standardVatDueDate({ ...BV, vatPeriod: 'year' }, '2026')).toBe('2027-03-31');

    // 2026-10-31 is a Saturday; 2027-01-31 is a Sunday: neither moves forward.
    expect(isWeekendDate('2026-10-31')).toBe(true);
    expect(lastWeekdayOnOrBefore('2026-10-31')).toBe('2026-10-30');
    expect(isWeekendDate('2027-01-31')).toBe(true);
    expect(lastWeekdayOnOrBefore('2027-01-31')).toBe('2027-01-29');
    expect(isWeekendDate('2026-04-30')).toBe(false);
    expect(lastWeekdayOnOrBefore('2026-04-30')).toBe('2026-04-30');
  });

  it('suppresses VAT returns via vatReturnAppliesForPeriod for kor, exempt, unity and non-EUR, and checks cadence in standardVatDueDate', () => {
    expect(vatReturnAppliesForPeriod({ ...BV, vatFiling: 'kor' }, '2026-Q4')).toBe(false);
    expect(vatReturnAppliesForPeriod({ ...BV, vatFiling: 'exempt' }, '2026-Q4')).toBe(false);
    expect(vatReturnAppliesForPeriod({ ...BV, vatFiling: 'unity' }, '2026-Q4')).toBe(false);
    expect(vatReturnAppliesForPeriod({ ...BV, baseCurrency: 'USD' }, '2026-Q4')).toBe(false);
    expect(vatReturnAppliesForPeriod({ ...BV, vatFiling: 'mixed' }, '2026-Q4')).toBe(true);
    // Cadence lives in standardVatDueDate, not in vatReturnAppliesForPeriod.
    expect(vatReturnAppliesForPeriod(BV, '2026-10')).toBe(true);
    expect(standardVatDueDate({ ...BV, vatPeriod: 'quarter' }, '2026-10')).toBeNull();
    expect(standardVatDueDate({ ...BV, vatPeriod: 'quarter' }, '2026')).toBeNull();
    expect(standardVatDueDate({ ...BV, vatFiling: 'kor' }, '2026-Q4')).toBeNull();
    expect(isAllowedDeadlineYear(1900)).toBe(true);
    expect(isAllowedDeadlineYear(2999)).toBe(true);
    expect(isAllowedDeadlineYear(0)).toBe(false);
    expect(isAllowedDeadlineYear(9999)).toBe(false);
  });

  it('reads the dated VAT scheme periods: no return for a quarter all KOR or exempt, one for a quarter with standard days', () => {
    // KOR from 1 April to 31 August, standard again from 1 September, while today's filing (the mirror) says returns.
    const dated: DeadlineAdminFacts = {
      ...BV,
      vatSchemes: [
        { startsOn: '2026-01-01', endsOn: '2026-03-31', scheme: 'standard' },
        { startsOn: '2026-04-01', endsOn: '2026-08-31', scheme: 'kor' },
        { startsOn: '2026-09-01', endsOn: null, scheme: 'standard' },
      ],
    };
    expect(vatReturnAppliesForPeriod(dated, '2026-Q1')).toBe(true);
    expect(vatReturnAppliesForPeriod(dated, '2026-Q2')).toBe(false);
    expect(standardVatDueDate(dated, '2026-Q2')).toBeNull();
    // A quarter that changed keeps the return of its standard days.
    expect(standardVatDueDate(dated, '2026-Q3')).toBe('2026-10-31');
    // Under fiscal unity the standard days file no return of their own; an exempt period has none either.
    expect(vatReturnAppliesForPeriod({ ...dated, vatFiling: 'unity' }, '2026-Q4')).toBe(false);
    const exempt = { ...BV, vatFiling: 'exempt' as const };
    expect(
      vatReturnAppliesForPeriod(
        { ...exempt, vatSchemes: [{ startsOn: '2026-01-01', endsOn: null, scheme: 'exempt' }] },
        '2026-Q4',
      ),
    ).toBe(false);
  });

  it('resolves dated VAT cadence changes and offers only in-force periods', () => {
    const changes = vatPeriodChangesFrom([
      {
        version: 2,
        effectiveFrom: '2027-01-01',
        changed: { vatPeriod: { from: 'year', to: 'quarter' } },
      },
    ]);
    const cadence = { vatPeriod: 'quarter' as const, startDate: '2026-01-01', vatPeriodChanges: changes };
    expect(vatCadenceForPeriod(cadence, '2026')).toBe('year');
    expect(vatCadenceForPeriod(cadence, '2026-Q4')).toBe('year');
    expect(vatCadenceForPeriod(cadence, '2027-Q1')).toBe('quarter');
    expect(vatCadenceForPeriod(cadence, '2027')).toBe('quarter');

    const periods = allowedVatPeriods(
      { ...BV, vatPeriod: 'quarter', startDate: '2026-01-01', vatPeriodChanges: changes },
      '2027-03-10',
    );
    expect(periods).toContain('2026');
    expect(periods).toContain('2027-Q1');
    expect(periods).not.toContain('2026-Q4');
    expect(periods).not.toContain('2027');
    expect(periods).not.toContain('2027-03');
  });

  it('steps periods backwards and forwards across year boundaries', () => {
    expect(previousVatPeriod('2026-01')).toBe('2025-12');
    expect(nextVatPeriod('2026-12')).toBe('2027-01');
    expect(previousVatPeriod('2026-Q1')).toBe('2025-Q4');
    expect(nextVatPeriod('2026-Q4')).toBe('2027-Q1');
    expect(previousVatPeriod('2026')).toBe('2025');
    expect(nextVatPeriod('2026')).toBe('2027');
    expect(defaultAnnualPeriodFor('2026-04-10', 1, '2025-01-01')).toBe('2025');
    expect(defaultAnnualPeriodFor('2026-04-10', 1, '2026-01-01')).toBe('2026');
  });
});

describe('each VAT period by the cadence and filing in force for it', () => {
  // A switch saved in Settings on 2 January, counting from 1 January (as the business form saves it).
  const switched = (from: 'year' | 'quarter', to: 'quarter' | 'month'): DeadlineAdminFacts => ({
    ...BV,
    vatPeriod: to,
    ...vatHistoryFrom([{ version: 2, effectiveFrom: '2027-01-01', changed: { vatPeriod: { from, to } } }]),
  });
  const vatRows = (admin: DeadlineAdminFacts, today: string, stored: StoredRows = []) =>
    resolveBusinessDeadlines(admin, stored, [], today).deadlines.filter((d) => d.kind === 'vat');
  type StoredRows = Parameters<typeof resolveBusinessDeadlines>[1];

  it('keeps the last yearly return after a switch to quarters and makes no quarter of the old year', () => {
    const admin = switched('year', 'quarter');
    expect(standardVatPeriods(admin, '2027-01-20')).toEqual(['2026', '2027-Q1']);
    expect(vatRows(admin, '2027-01-20').map((d) => d.period)).not.toContain('2026-Q4');

    // 10 March, no notice entered: the 2026 return is due 31 March and reminds.
    const march = vatRows(admin, '2027-03-10');
    expect(march.find((d) => d.period === '2026')).toMatchObject({
      dueDate: '2027-03-31',
      standardDueDate: '2027-03-31',
      dateSource: 'standard',
      reminded: true,
    });
    const reminders = activeDeadlineReminders(march);
    expect(reminders.map((r) => r.period)).toEqual(['2026']);
    expect(pickNextDeadline(march, '2027-03-10')).toMatchObject({ period: '2026', dueDate: '2027-03-31' });

    // After *Use standard date* the row keeps only its note: the standard date and the reminder stay.
    const reverted = vatRows(admin, '2027-03-10', [
      { id: 'fdl_1', kind: 'vat', period: '2026', dueDate: null, note: 'Letter kept', doneAt: null },
    ]);
    expect(reverted.find((d) => d.period === '2026')).toMatchObject({
      id: 'fdl_1',
      dueDate: '2027-03-31',
      dateSource: 'standard',
      note: 'Letter kept',
      reminded: true,
    });
  });

  it('keeps the last quarter after a switch to months and makes no month of the old quarter', () => {
    const admin = switched('quarter', 'month');
    for (const today of ['2027-01-05', '2027-01-20']) {
      const periods = vatRows(admin, today).map((d) => d.period);
      expect(periods).toContain('2026-Q4');
      expect(periods).toContain('2027-01');
      expect(periods).not.toContain('2026-11');
      expect(periods).not.toContain('2026-12');
    }
    // 5 January: nothing reminds (no November return ever existed). 20 January: the fourth quarter does.
    expect(activeDeadlineReminders(vatRows(admin, '2027-01-05'))).toEqual([]);
    expect(activeDeadlineReminders(vatRows(admin, '2027-01-20')).map((r) => [r.period, r.dueDate])).toEqual([
      ['2026-Q4', '2027-01-31'],
    ]);
    expect(standardVatDueDate(admin, '2026-Q4')).toBe('2027-01-31');
    expect(standardVatDueDate(admin, '2026-12')).toBeNull();
    // Asked for by name (the VAT report of an older quarter), a period outside the window still resolves.
    const asked = resolveBusinessDeadlines(admin, [], [], '2027-06-01', {
      alsoVatPeriods: ['2026-Q3', '2026-09'],
    });
    expect(asked.deadlines.find((d) => d.period === '2026-Q3')?.dueDate).toBe('2026-10-31');
    expect(asked.deadlines.find((d) => d.period === '2026-09')).toBeUndefined();
  });

  it('decides per period whether a VAT return applies, so the last return before KOR keeps its date', () => {
    const kor: DeadlineAdminFacts = {
      ...BV,
      vatPeriod: 'month',
      vatFiling: 'kor',
      startDate: '2025-01-01',
      ...vatHistoryFrom([
        { version: 3, effectiveFrom: '2026-02-01', changed: { vatFiling: { from: 'returns', to: 'kor' } } },
      ]),
    };
    expect(vatReturnAppliesForPeriod(kor, '2026-01')).toBe(true);
    expect(vatReturnAppliesForPeriod(kor, '2026-02')).toBe(false);
    // A quarter with standard days before KOR still has its return.
    expect(vatReturnAppliesForPeriod(kor, '2026-Q1')).toBe(true);

    const done = { id: 'fdl_dec', kind: 'vat' as const, period: '2025-12', dueDate: null, note: null };
    const march = resolveBusinessDeadlines(
      kor,
      [{ ...done, doneAt: '2026-01-20T10:00:00.000Z' }],
      [],
      '2026-03-05',
    );
    expect(march.obligations.find((o) => o.kind === 'vat')?.applicability).toBe('applies');
    expect(march.deadlines.find((d) => d.period === '2026-01')).toMatchObject({
      dueDate: '2026-02-28',
      dateSource: 'standard',
      overdue: true,
      reminded: true,
    });
    expect(march.deadlines.some((d) => d.period === '2026-02' || d.period === '2026-03')).toBe(false);

    // Weeks later the obligation reads as not applying, and the return done before KOR keeps its date.
    const april = resolveBusinessDeadlines(
      kor,
      [{ ...done, doneAt: '2026-01-20T10:00:00.000Z' }],
      [],
      '2026-04-01',
    );
    expect(april.obligations.find((o) => o.kind === 'vat')?.applicability).toBe('not_applicable');
    expect(april.deadlines.find((d) => d.period === '2025-12')).toMatchObject({
      dueDate: '2026-01-31',
      standardDueDate: '2026-01-31',
      dateSource: 'standard',
    });
  });
});

describe('a first VAT answer holds from the books’ first day', () => {
  // The strip's answer to “How does it file VAT?”, saved on the day it was pressed (one settings record).
  const answered = (
    base: DeadlineAdminFacts,
    day: string,
    vatFiling: DeadlineAdminFacts['vatFiling'],
    vatPeriod?: 'month' | 'year',
  ): DeadlineAdminFacts => ({
    ...base,
    vatFiling,
    ...(vatPeriod ? { vatPeriod } : {}),
    ...vatHistoryFrom([
      {
        version: 4,
        effectiveFrom: day,
        changed: {
          formKind: { from: null, to: base.formKind },
          vatFiling: { from: null, to: vatFiling },
          ...(vatPeriod ? { vatPeriod: { from: 'quarter', to: vatPeriod } } : {}),
        },
      },
    ]),
  });
  const vatRows = (admin: DeadlineAdminFacts, today: string) =>
    resolveBusinessDeadlines(admin, [], [], today).deadlines.filter((d) => d.kind === 'vat');

  it('gives a KOR eenmanszaak that answers on 3 December no VAT dates', () => {
    const kor = answered({ ...EZ, startDate: '2025-01-01' }, '2026-12-03', 'kor');
    for (const today of ['2026-12-04', '2027-01-20']) {
      const { obligations, deadlines } = resolveBusinessDeadlines(kor, [], [], today);
      expect(obligations.find((o) => o.kind === 'vat')?.applicability).toBe('not_applicable');
      expect(deadlines.filter((d) => d.kind === 'vat')).toEqual([]);
      expect(pickNextDeadline(deadlines, today)).toBeNull();
    }
    expect(vatReturnAppliesForPeriod(kor, '2026-Q4')).toBe(false);
    expect(allowedVatPeriods(kor, '2026-12-04')).toEqual([]);
  });

  it('keeps October and November for a monthly filer that answers on 3 December', () => {
    const monthly = answered(BV, '2026-12-03', 'returns', 'month');
    expect(vatCadenceForPeriod(monthly, '2026-10')).toBe('month');
    expect(vatRows(monthly, '2026-12-04').map((d) => d.period)).toEqual(['2026-10', '2026-11', '2026-12']);
    const december = vatRows(monthly, '2026-12-20');
    expect(december.find((d) => d.period === '2026-11')).toMatchObject({
      dueDate: '2026-12-31',
      reminded: true,
    });
    expect(december.some((d) => d.period === '2026-Q4')).toBe(false);
    const offered = allowedVatPeriods(monthly, '2026-12-20');
    expect(offered).toEqual(expect.arrayContaining(['2026-10', '2026-11']));
    expect(offered).not.toContain('2026-Q4');
  });

  it('gives a yearly filer that answers after the year end its yearly return, not a fourth quarter', () => {
    const yearly = answered(BV, '2027-02-10', 'returns', 'year');
    const periods = vatRows(yearly, '2027-02-10').map((d) => d.period);
    expect(periods).toContain('2026');
    expect(periods).not.toContain('2026-Q4');
    expect(activeDeadlineReminders(vatRows(yearly, '2027-03-10')).map((r) => [r.period, r.dueDate])).toEqual([
      ['2026', '2027-03-31'],
    ]);
  });

  it('dates a first KOR answer from the day it counts from when a purchase was posted before it', () => {
    const korAnswer = (purchasePostedBefore: boolean): DeadlineAdminFacts => ({
      ...EZ,
      startDate: '2025-01-01',
      vatFiling: 'kor',
      ...vatHistoryFrom([
        {
          version: 4,
          effectiveFrom: '2026-12-03',
          purchasePostedBefore,
          changed: { vatFiling: { from: null, to: 'kor' } },
        },
      ]),
    });
    // That purchase was booked with its VAT: the days before the answer had returns, up to 2 December.
    const booked = korAnswer(true);
    expect(vatReturnAppliesForPeriod(booked, '2026-Q3')).toBe(true);
    expect(vatReturnAppliesForPeriod(booked, '2026-Q4')).toBe(true);
    expect(vatReturnAppliesForPeriod(booked, '2027-Q1')).toBe(false);
    expect(activeDeadlineReminders(vatRows(booked, '2027-01-20')).map((r) => [r.period, r.dueDate])).toEqual([
      ['2026-Q4', '2027-01-31'],
    ]);
    // Nothing posted before it: KOR from the books' first day, so no return at all.
    const fresh = korAnswer(false);
    expect(vatReturnAppliesForPeriod(fresh, '2026-Q4')).toBe(false);
    expect(vatRows(fresh, '2027-01-20')).toEqual([]);
  });

  it('makes no return for the days before the books, also for KOR confirmed from their first day', () => {
    // Books opened 1 February; on 20 April the owner confirms KOR from 1 February (a first answer, or a switch).
    const books = { ...BV, startDate: '2026-02-01', vatFiling: 'kor' as const };
    const first = answered(books, '2026-02-01', 'kor');
    const switched: DeadlineAdminFacts = {
      ...books,
      ...vatHistoryFrom([
        { version: 4, effectiveFrom: '2026-02-01', changed: { vatFiling: { from: 'returns', to: 'kor' } } },
      ]),
    };
    for (const admin of [first, switched]) {
      expect(vatReturnAppliesForPeriod(admin, '2026-Q1')).toBe(false);
      expect(vatRows(admin, '2026-04-20')).toEqual([]);
      expect(allowedVatPeriods(admin, '2026-04-20')).not.toContain('2026-Q1');
    }
    // A period wholly before the books has no return, whatever the filing.
    expect(vatReturnAppliesForPeriod({ ...BV, startDate: '2026-02-01' }, '2026-01')).toBe(false);
    expect(vatReturnAppliesForPeriod({ ...BV, startDate: '2026-02-01' }, '2026-Q1')).toBe(true);
  });
});

describe('when a cadence change starts', () => {
  const changedOn = (day: string, from: 'year' | 'quarter' | 'month', to: 'year' | 'quarter' | 'month') => ({
    ...BV,
    vatPeriod: to,
    ...vatHistoryFrom([{ version: 3, effectiveFrom: day, changed: { vatPeriod: { from, to } } }]),
  });
  const vatRows = (admin: DeadlineAdminFacts, today: string) =>
    resolveBusinessDeadlines(admin, [], [], today).deadlines.filter((d) => d.kind === 'vat');
  const reminded = (admin: DeadlineAdminFacts, today: string) =>
    activeDeadlineReminders(vatRows(admin, today)).map((r) => [r.period, r.dueDate]);

  it('holds from the books’ first day, from a period start of the new cadence, else from the next shared start', () => {
    const start = (day: string, inForce: 'year' | 'quarter' | 'month', to: 'year' | 'quarter' | 'month') =>
      vatCadenceChangeStart({ effectiveFrom: day, to }, inForce, '2026-01-01');
    // Saved in the middle of a period: the next day both cadences start a period.
    expect(start('2026-12-04', 'year', 'quarter')).toBe('2027-01-01');
    expect(start('2026-11-15', 'quarter', 'month')).toBe('2027-01-01');
    expect(start('2026-11-15', 'month', 'quarter')).toBe('2027-01-01');
    expect(start('2026-11-01', 'month', 'quarter')).toBe('2027-01-01');
    // The first day of a period of the new cadence, as the tax office's letter dates it.
    expect(start('2026-10-01', 'quarter', 'month')).toBe('2026-10-01');
    expect(start('2027-01-01', 'year', 'quarter')).toBe('2027-01-01');
    expect(start('2026-04-01', 'year', 'quarter')).toBe('2026-04-01');
    expect(start('2026-11-01', 'quarter', 'month')).toBe('2026-11-01');
    // From the books' first day or earlier.
    expect(start('2025-12-01', 'quarter', 'month')).toBe('2026-01-01');
    expect(vatCadenceChangeStart({ effectiveFrom: '2026-11-15', to: 'month' }, 'quarter', '2026-11-15')).toBe(
      '2026-11-15',
    );
  });

  it('gives the quarters of a yearly → quarterly switch dated 1 April their dates, and makes no yearly return', () => {
    const admin = changedOn('2026-04-01', 'year', 'quarter');
    expect(['2026-Q2', '2026-Q3', '2026-Q4'].map((p) => standardVatDueDate(admin, p))).toEqual([
      '2026-07-31',
      '2026-10-31',
      '2027-01-31',
    ]);
    expect(standardVatDueDate(admin, '2026')).toBeNull();
    expect(reminded(admin, '2026-07-25')).toEqual([['2026-Q2', '2026-07-31']]);
    expect(reminded(admin, '2027-01-25')).toEqual([['2026-Q4', '2027-01-31']]);
    expect(reminded(admin, '2027-03-25')).toEqual([]);
    expect(vatReturnPeriods(admin, '2027-03-25').filter((p) => p.startsWith('2026'))).toEqual([
      '2026-Q4',
      '2026-Q3',
      '2026-Q2',
    ]);
  });

  it('gives November its return when books from 15 November switch to months from their first day', () => {
    // Saved on the 16th, counting from the books' first day.
    const admin: DeadlineAdminFacts = {
      ...BV,
      startDate: '2026-11-15',
      vatPeriod: 'month',
      ...vatHistoryFrom([
        { version: 2, effectiveFrom: '2026-11-15', changed: { vatPeriod: { from: 'quarter', to: 'month' } } },
      ]),
    };
    expect(vatRows(admin, '2026-12-20').map((d) => d.period)).toEqual(['2026-11', '2026-12']);
    expect(reminded(admin, '2026-12-20')).toEqual([['2026-11', '2026-12-31']]);
    const offered = allowedVatPeriods(admin, '2026-12-20');
    expect(offered).toContain('2026-11');
    expect(offered).not.toContain('2026-Q4');
  });

  it('measures a save from the cadence in force, so one replacing a change not started yet keeps the year', () => {
    // A yearly filer saves monthly and then quarterly on 10 September, before either starts.
    const admin: DeadlineAdminFacts = {
      ...BV,
      vatPeriod: 'quarter',
      ...vatHistoryFrom([
        { version: 3, effectiveFrom: '2026-09-10', changed: { vatPeriod: { from: 'year', to: 'month' } } },
        { version: 4, effectiveFrom: '2026-09-10', changed: { vatPeriod: { from: 'month', to: 'quarter' } } },
      ]),
    };
    expect(standardVatDueDate(admin, '2026')).toBe('2027-03-31');
    expect(standardVatDueDate(admin, '2026-Q4')).toBeNull();
    expect(standardVatDueDate(admin, '2026-10')).toBeNull();
    expect(reminded(admin, '2027-01-20')).toEqual([]);
    expect(reminded(admin, '2027-03-10')).toEqual([['2026', '2027-03-31']]);
    expect(vatCadenceForPeriod(admin, '2027-Q1')).toBe('quarter');
    // A replaced change dated on a month start doesn't come back after the save that replaced it starts.
    const dated: DeadlineAdminFacts = {
      ...admin,
      ...vatHistoryFrom([
        { version: 3, effectiveFrom: '2026-10-01', changed: { vatPeriod: { from: 'year', to: 'month' } } },
        { version: 4, effectiveFrom: '2026-09-10', changed: { vatPeriod: { from: 'month', to: 'quarter' } } },
      ]),
    };
    expect(standardVatDueDate(dated, '2026')).toBe('2027-03-31');
    expect(standardVatDueDate(dated, '2026-10')).toBeNull();
  });

  it('keeps the yearly 2026 return after yearly → quarterly saved on 4 December', () => {
    const admin = changedOn('2026-12-04', 'year', 'quarter');
    expect(vatRows(admin, '2027-01-20').map((d) => d.period)).not.toContain('2026-Q4');
    expect(activeDeadlineReminders(vatRows(admin, '2027-01-20'))).toEqual([]);
    expect(reminded(admin, '2027-03-10')).toEqual([['2026', '2027-03-31']]);
    const offered = allowedVatPeriods(admin, '2027-01-20');
    expect(offered).toContain('2026');
    expect(offered).not.toContain('2026-Q4');
    expect(offered).toContain('2027-Q1');
  });

  it('keeps the fourth quarter after quarterly → monthly saved on 15 November', () => {
    const admin = changedOn('2026-11-15', 'quarter', 'month');
    expect(standardVatDueDate(admin, '2026-Q4')).toBe('2027-01-31');
    for (const today of ['2026-12-20', '2027-01-20']) {
      const periods = vatRows(admin, today).map((d) => d.period);
      expect(periods).toContain('2026-Q4');
      expect(periods).not.toContain('2026-10');
      expect(periods).not.toContain('2026-11');
      expect(periods).not.toContain('2026-12');
    }
    expect(activeDeadlineReminders(vatRows(admin, '2027-01-20')).map((r) => r.period)).toEqual(['2026-Q4']);
  });
});

describe('the VAT return periods of a business', () => {
  it('lists each return period by the cadence and filing in force for it, newest first', () => {
    const admin: DeadlineAdminFacts = {
      ...BV,
      startDate: '2025-07-01',
      vatPeriod: 'quarter',
      ...vatHistoryFrom([
        { version: 2, effectiveFrom: '2025-07-01', changed: { vatFiling: { from: null, to: 'returns' } } },
        { version: 3, effectiveFrom: '2027-01-01', changed: { vatPeriod: { from: 'year', to: 'quarter' } } },
      ]),
    };
    const periods = vatReturnPeriods(admin, '2027-03-10');
    expect(periods).toEqual([
      '2028-Q4',
      '2028-Q3',
      '2028-Q2',
      '2028-Q1',
      '2027-Q4',
      '2027-Q3',
      '2027-Q2',
      '2027-Q1',
      '2026',
      '2025',
    ]);
    expect(
      vatReturnPeriods({ ...BV, vatPeriod: 'month', startDate: '1990-01-01' }, '2027-03-10'),
    ).toHaveLength(VAT_RETURN_PERIODS_MAX);
  });
});

describe('the periods the VAT report offers', () => {
  it('offers every period of the cadence in force begun by today, whatever the filing', () => {
    const kor: DeadlineAdminFacts = {
      ...EZ,
      startDate: '2025-01-01',
      vatFiling: 'kor',
      ...vatHistoryFrom([
        { version: 3, effectiveFrom: '2026-02-01', changed: { vatFiling: { from: 'returns', to: 'kor' } } },
      ]),
    };
    expect(vatReturnPeriods(kor, '2026-12-04')[0]).toBe('2026-Q1');
    expect(vatCadencePeriods(kor, '2026-12-04').slice(0, 4)).toEqual([
      '2026-Q4',
      '2026-Q3',
      '2026-Q2',
      '2026-Q1',
    ]);
    const switched: DeadlineAdminFacts = {
      ...BV,
      startDate: '2025-07-01',
      ...vatHistoryFrom([
        { version: 3, effectiveFrom: '2027-01-01', changed: { vatPeriod: { from: 'year', to: 'quarter' } } },
      ]),
    };
    expect(vatCadencePeriods(switched, '2027-03-10')).toEqual(['2027-Q1', '2026', '2025']);
  });
});

describe('obligation applicability per legal form and filer', () => {
  it('applies VAT to a business set up ahead of its books, with no VAT date before their first day', () => {
    const ahead: DeadlineAdminFacts = { ...BV, startDate: '2027-01-01' };
    for (const today of ['2026-12-04', '2026-12-31']) {
      const { obligations, deadlines } = resolveBusinessDeadlines(ahead, [], [], today);
      expect(obligations.find((o) => o.kind === 'vat')?.applicability).toBe('applies');
      expect(deadlines.filter((d) => d.kind === 'vat')).toEqual([]);
    }
    expect(allowedVatPeriods(ahead, '2026-12-04')[0]).toBe('2027-Q1');
  });

  it('applies VPB and KVK to a BV, IB to an eenmanszaak, and handover when an accountant files', () => {
    expect(obligationApplicability(BV, 'vat')).toBe('applies');
    expect(obligationApplicability(BV, 'handover')).toBe('applies');
    expect(obligationApplicability(BV, 'ib')).toBe('not_applicable');
    expect(obligationApplicability(BV, 'vpb')).toBe('applies');
    expect(obligationApplicability(BV, 'kvk')).toBe('applies');

    expect(obligationApplicability(EZ, 'vat')).toBe('applies');
    expect(obligationApplicability(EZ, 'handover')).toBe('optional');
    expect(obligationApplicability(EZ, 'ib')).toBe('applies');
    expect(obligationApplicability(EZ, 'vpb')).toBe('not_applicable');
    expect(obligationApplicability(EZ, 'kvk')).toBe('not_applicable');

    // Eenmanszaak with custom accountant filer for IB turns handover to applies.
    expect(obligationApplicability(EZ, 'handover', new Map([['ib', 'accountant']]))).toBe('applies');

    // Unconfirmed legal form marks IB, VPB and KVK unconfirmed.
    const unconfirmed: DeadlineAdminFacts = { ...BV, formKind: null };
    expect(obligationApplicability(unconfirmed, 'ib')).toBe('unconfirmed');
    expect(obligationApplicability(unconfirmed, 'vpb')).toBe('unconfirmed');
    expect(obligationApplicability(unconfirmed, 'kvk')).toBe('unconfirmed');
  });
});

describe('resolveBusinessDeadlines, notice override, reminders and pickNextDeadline', () => {
  it('lets a tax-office notice date win over the standard VAT date and flags weekend VAT dates', () => {
    const resolved = resolveBusinessDeadlines(
      BV,
      [
        {
          id: 'fdl_1',
          kind: 'vat',
          period: '2026-Q3',
          dueDate: '2026-11-16',
          note: 'Extension from notice',
          doneAt: null,
        },
      ],
      [{ kind: 'vat', filer: 'whombat' }],
      '2026-10-20',
    );
    const q3 = resolved.deadlines.find((d) => d.kind === 'vat' && d.period === '2026-Q3');
    expect(q3).toMatchObject({
      dueDate: '2026-11-16',
      standardDueDate: '2026-10-31',
      noticeDueDate: '2026-11-16',
      dateSource: 'notice',
      filer: 'whombat',
      weekend: false,
      reminded: false, // 27 days out > 14-day quarterly lead
    });
    const q4 = resolved.deadlines.find((d) => d.kind === 'vat' && d.period === '2026-Q4');
    expect(q4).toMatchObject({
      dueDate: '2027-01-31',
      standardDueDate: '2027-01-31',
      noticeDueDate: null,
      dateSource: 'standard',
      weekend: true,
      payByDate: '2027-01-29',
    });
  });

  it('reminds within lead days, stops standard VAT spam after 14 days overdue, and clears when marked done', () => {
    expect(reminderLeadDays('vat', '2026-Q3')).toBe(14);
    expect(reminderLeadDays('vat', '2026')).toBe(30);
    expect(reminderLeadDays('handover', '2026-Q3')).toBe(14);
    expect(reminderLeadDays('vpb', '2025')).toBe(30);
    expect(reminderLeadDays('kvk', '2025')).toBe(30);

    // 2026-10-20: Q3 due 2026-10-31 (11 days away, Saturday) -> reminded!
    const upcoming = resolveBusinessDeadlines(BV, [], [], '2026-10-20');
    const upReminders = activeDeadlineReminders(upcoming.deadlines);
    expect(upReminders).toHaveLength(1);
    expect(upReminders[0]).toMatchObject({
      kind: 'vat',
      period: '2026-Q3',
      dueDate: '2026-10-31',
      weekend: true,
      payByDate: '2026-10-30',
      overdue: false,
      daysUntil: 11,
    });

    // 2026-11-05: 5 days past Q3 standard due date -> still reminded as overdue.
    const recentOverdue = resolveBusinessDeadlines(BV, [], [], '2026-11-05');
    expect(activeDeadlineReminders(recentOverdue.deadlines)[0]).toMatchObject({
      kind: 'vat',
      period: '2026-Q3',
      overdue: true,
      daysUntil: -5,
    });

    // 2026-12-03: 33 days past Q3 untouched standard due date -> not spammed; Overview picks Q4 next.
    const later = resolveBusinessDeadlines(BV, [], [], '2026-12-03');
    expect(activeDeadlineReminders(later.deadlines)).toEqual([]);
    expect(pickNextDeadline(later.deadlines, '2026-12-03')).toMatchObject({
      kind: 'vat',
      period: '2026-Q4',
      dueDate: '2027-01-31',
      weekend: true,
      payByDate: '2027-01-29',
    });

    // Marked done clears reminder immediately.
    const done = resolveBusinessDeadlines(
      BV,
      [
        {
          id: 'fdl_done',
          kind: 'vat',
          period: '2026-Q3',
          dueDate: null,
          note: null,
          doneAt: '2026-10-25T10:00:00.000Z',
        },
      ],
      [],
      '2026-10-28',
    );
    expect(activeDeadlineReminders(done.deadlines)).toEqual([]);
  });

  it('never computes dates for IB, VPB, KVK or handover, and reminds owner-entered overdue dates until done', () => {
    const empty = resolveBusinessDeadlines(BV, [], [], '2026-05-20');
    expect(empty.deadlines.filter((d) => d.kind !== 'vat')).toEqual([]);

    const withNotice = resolveBusinessDeadlines(
      BV,
      [
        { id: 'fdl_vpb', kind: 'vpb', period: '2025', dueDate: '2026-06-01', note: null, doneAt: null },
        { id: 'fdl_kvk', kind: 'kvk', period: '2025', dueDate: '2026-11-08', note: null, doneAt: null },
      ],
      [],
      '2026-07-01',
    );
    const reminders = activeDeadlineReminders(withNotice.deadlines);
    expect(reminders).toHaveLength(1);
    expect(reminders[0]).toMatchObject({
      kind: 'vpb',
      period: '2025',
      dueDate: '2026-06-01',
      dateSource: 'notice',
      overdue: true,
      daysUntil: -30,
    });
    // Overview prefers the reminded overdue VPB over future VAT.
    expect(pickNextDeadline(withNotice.deadlines, '2026-07-01')).toMatchObject({
      kind: 'vpb',
      period: '2025',
      overdue: true,
    });
  });

  it('keeps monthly VAT filers overdue reminder on days 1 and 14 across month and year boundaries', () => {
    const monthly: DeadlineAdminFacts = { ...BV, vatPeriod: 'month', startDate: '2026-01-01' };
    // Sept 2026 is due Saturday 2026-10-31.
    // Day 1 overdue (2026-11-01, across month boundary): Sept 2026 must remain reminded and be Overview's next date.
    const nov1 = resolveBusinessDeadlines(monthly, [], [], '2026-11-01');
    expect(activeDeadlineReminders(nov1.deadlines)).toContainEqual(
      expect.objectContaining({
        kind: 'vat',
        period: '2026-09',
        dueDate: '2026-10-31',
        overdue: true,
        daysUntil: -1,
      }),
    );
    expect(pickNextDeadline(nov1.deadlines, '2026-11-01')).toMatchObject({
      kind: 'vat',
      period: '2026-09',
      overdue: true,
    });

    // Day 14 overdue (2026-11-14): still inside the 14-day window.
    const nov14 = resolveBusinessDeadlines(monthly, [], [], '2026-11-14');
    expect(activeDeadlineReminders(nov14.deadlines)).toContainEqual(
      expect.objectContaining({
        kind: 'vat',
        period: '2026-09',
        overdue: true,
        daysUntil: -14,
      }),
    );

    // Day 15 overdue (2026-11-15): Sept drops off; Oct (due 2026-11-30, 15 days out) is not yet in 14d lead.
    const nov15 = resolveBusinessDeadlines(monthly, [], [], '2026-11-15');
    expect(nov15.deadlines.find((d) => d.period === '2026-09')).toBeUndefined();
    expect(activeDeadlineReminders(nov15.deadlines)).toEqual([]);

    // Across year boundary: Nov 2026 is due 2026-12-31 -> still reminded on 2027-01-01 and 2027-01-14.
    const jan1 = resolveBusinessDeadlines(monthly, [], [], '2027-01-01');
    expect(activeDeadlineReminders(jan1.deadlines)).toContainEqual(
      expect.objectContaining({
        kind: 'vat',
        period: '2026-11',
        dueDate: '2026-12-31',
        overdue: true,
        daysUntil: -1,
      }),
    );
    const jan14 = resolveBusinessDeadlines(monthly, [], [], '2027-01-14');
    expect(activeDeadlineReminders(jan14.deadlines)).toContainEqual(
      expect.objectContaining({
        kind: 'vat',
        period: '2026-11',
        dueDate: '2026-12-31',
        overdue: true,
        daysUntil: -14,
      }),
    );
  });

  it('keeps a saved VAT notice date visible and reminding after a yearly→quarterly or quarterly→monthly cadence change', () => {
    // Yearly in 2026, moved to quarterly from 2027-01-01; owner saved 2026 notice due 2027-03-31.
    const switchedToQuarterly: DeadlineAdminFacts = { ...BV, vatPeriod: 'quarter', startDate: '2026-01-01' };
    const resolved = resolveBusinessDeadlines(
      switchedToQuarterly,
      [
        {
          id: 'fdl_yearly',
          kind: 'vat',
          period: '2026',
          dueDate: '2027-03-31',
          note: 'Final yearly return',
          doneAt: null,
        },
      ],
      [],
      '2027-03-10',
    );
    const y2026 = resolved.deadlines.find((d) => d.kind === 'vat' && d.period === '2026');
    expect(y2026).toMatchObject({
      id: 'fdl_yearly',
      dueDate: '2027-03-31',
      standardDueDate: null,
      noticeDueDate: '2027-03-31',
      dateSource: 'notice',
      reminded: true,
      daysUntil: 21,
    });
    expect(activeDeadlineReminders(resolved.deadlines)).toContainEqual(
      expect.objectContaining({ kind: 'vat', period: '2026', dueDate: '2027-03-31' }),
    );
    expect(pickNextDeadline(resolved.deadlines, '2027-03-10')).toMatchObject({
      kind: 'vat',
      period: '2026',
      dueDate: '2027-03-31',
    });

    // Quarterly Q3 notice saved before switching to monthly filing stays active and reminds.
    const switchedToMonthly: DeadlineAdminFacts = { ...BV, vatPeriod: 'month', startDate: '2026-01-01' };
    const monthlyResolved = resolveBusinessDeadlines(
      switchedToMonthly,
      [
        {
          id: 'fdl_q3',
          kind: 'vat',
          period: '2026-Q3',
          dueDate: '2026-11-16',
          note: null,
          doneAt: null,
        },
      ],
      [],
      '2026-11-05',
    );
    expect(monthlyResolved.deadlines.find((d) => d.period === '2026-Q3')).toMatchObject({
      dueDate: '2026-11-16',
      standardDueDate: null,
      dateSource: 'notice',
      reminded: true,
    });
  });

  it('suppresses reminders and Overview next date for stored IB/VPB/KVK rows after a legal-form correction', () => {
    // Business was mistakenly BV with stored VPB and KVK dates, then corrected to eenmanszaak.
    const correctedEz = resolveBusinessDeadlines(
      EZ,
      [
        {
          id: 'fdl_vpb',
          kind: 'vpb',
          period: '2025',
          dueDate: '2026-11-01',
          note: 'Old BV date',
          doneAt: null,
        },
        { id: 'fdl_kvk', kind: 'kvk', period: '2025', dueDate: '2026-11-08', note: null, doneAt: null },
      ],
      [],
      '2026-10-15',
    );
    // Stored rows are preserved in deadlines (so Settings can list them with Remove), but never reminded or picked.
    const vpb = correctedEz.deadlines.find((d) => d.kind === 'vpb' && d.period === '2025');
    expect(vpb).toMatchObject({
      id: 'fdl_vpb',
      dueDate: null,
      noticeDueDate: '2026-11-01',
      dateSource: 'none',
      reminded: false,
      overdue: false,
    });
    expect(
      activeDeadlineReminders(correctedEz.deadlines).some((r) => r.kind === 'vpb' || r.kind === 'kvk'),
    ).toBe(false);
    const next = pickNextDeadline(correctedEz.deadlines, '2026-10-15');
    expect(next?.kind).not.toBe('vpb');
    expect(next?.kind).not.toBe('kvk');

    // Reverse: eenmanszaak IB date suppressed after correcting to BV.
    const correctedBv = resolveBusinessDeadlines(
      BV,
      [{ id: 'fdl_ib', kind: 'ib', period: '2025', dueDate: '2026-05-01', note: null, doneAt: null }],
      [],
      '2026-04-15',
    );
    expect(correctedBv.deadlines.find((d) => d.kind === 'ib')).toMatchObject({
      id: 'fdl_ib',
      dueDate: null,
      reminded: false,
    });
    expect(activeDeadlineReminders(correctedBv.deadlines).some((r) => r.kind === 'ib')).toBe(false);
    expect(pickNextDeadline(correctedBv.deadlines, '2026-04-15')?.kind).not.toBe('ib');
  });

  it('caps deadlines list to open rows plus most recent done rows within FINANCE_DEADLINES_MAX', () => {
    const stored = [
      {
        id: 'fdl_open_1',
        kind: 'vpb' as const,
        period: '2025',
        dueDate: '2026-11-01',
        note: null,
        doneAt: null,
      },
      {
        id: 'fdl_open_2',
        kind: 'kvk' as const,
        period: '2025',
        dueDate: '2026-11-08',
        note: null,
        doneAt: null,
      },
      ...Array.from({ length: 215 }, (_, idx) => {
        const year = 1910 + Math.floor(idx / 12);
        const month = String((idx % 12) + 1).padStart(2, '0');
        return {
          id: `fdl_done_${idx}`,
          kind: 'handover' as const,
          period: `${year}-${month}`,
          dueDate: `${year}-${month}-15`,
          note: null,
          doneAt: new Date(Date.UTC(2020, 0, 1 + idx)).toISOString(),
        };
      }),
    ];
    const resolved = resolveBusinessDeadlines(BV, stored, [], '2026-09-23');
    expect(resolved.deadlines.length).toBeGreaterThan(200);
    const capped = capDeadlineList(resolved.deadlines, 200);
    expect(capped).toHaveLength(200);
    // All open rows (the two stored open + active standard VAT periods) are kept.
    expect(capped.some((d) => d.id === 'fdl_open_1')).toBe(true);
    expect(capped.some((d) => d.id === 'fdl_open_2')).toBe(true);
    // Most recent done row is kept; oldest done row is dropped.
    expect(capped.some((d) => d.id === 'fdl_done_214')).toBe(true);
    expect(capped.some((d) => d.id === 'fdl_done_0')).toBe(false);
  });

  it('strips VAT dates and reminders when vatFiling is kor, exempt or unity', () => {
    const kor = resolveBusinessDeadlines(
      { ...EZ, vatFiling: 'kor' },
      [{ id: 'fdl_old', kind: 'vat', period: '2026-Q3', dueDate: '2026-10-31', note: null, doneAt: null }],
      [],
      '2026-10-25',
    );
    expect(activeDeadlineReminders(kor.deadlines)).toEqual([]);
    expect(pickNextDeadline(kor.deadlines, '2026-10-25')).toBeNull();
  });
});

describe('overdue sales invoices and placeTodo integration', () => {
  it('flags only positive open receivables past their due date, excluding payables, receipts and credit notes', () => {
    expect(
      isOverdueSalesInvoice(
        { side: 'receivable', open: 12100, documentKind: 'sales_invoice', dueDate: '2026-11-30' },
        '2026-12-03',
      ),
    ).toBe(true);
    expect(daysBetween('2026-11-30', '2026-12-03')).toBe(3);

    // Due today is not overdue yet.
    expect(
      isOverdueSalesInvoice(
        { side: 'receivable', open: 12100, documentKind: 'sales_invoice', dueDate: '2026-12-03' },
        '2026-12-03',
      ),
    ).toBe(false);
    // Payables, credit notes, receipts, zero/negative balances and missing due dates never match.
    expect(
      isOverdueSalesInvoice(
        { side: 'payable', open: 12100, documentKind: 'purchase_invoice', dueDate: '2026-11-01' },
        '2026-12-03',
      ),
    ).toBe(false);
    expect(
      isOverdueSalesInvoice(
        { side: 'receivable', open: -500, documentKind: 'sales_credit_note', dueDate: '2026-11-01' },
        '2026-12-03',
      ),
    ).toBe(false);
    // Credit notes and receipts with positive open balance are still excluded by documentKind.
    expect(
      isOverdueSalesInvoice(
        { side: 'receivable', open: 500, documentKind: 'sales_credit_note', dueDate: '2026-11-01' },
        '2026-12-03',
      ),
    ).toBe(false);
    expect(
      isOverdueSalesInvoice(
        { side: 'receivable', open: 500, documentKind: 'receipt', dueDate: '2026-11-01' },
        '2026-12-03',
      ),
    ).toBe(false);
    expect(
      isOverdueSalesInvoice(
        { side: 'receivable', open: 500, documentKind: 'sales_invoice', dueDate: null },
        '2026-12-03',
      ),
    ).toBe(false);
  });

  it('places overdue invoices and deadline reminders into To do look group with keys within 80 chars', () => {
    const longRef = `fcp_01234567890123456789012345:${'X'.repeat(100)}`;
    const k1 = overdueInvoiceTodoKey('fad_bv', longRef, 'fds_0123456789abcdef');
    const k2 = overdueInvoiceTodoKey('fad_bv', longRef, null);
    const k3 = deadlineTodoKey('fad_bv', 'vat', '2026-Q3');
    expect(k1.length).toBeLessThanOrEqual(80);
    expect(k2.length).toBeLessThanOrEqual(80);
    expect(k3.length).toBeLessThanOrEqual(80);
    expect(k2).not.toContain('|');

    // Two imported invoices of one customer whose numbers differ only past any prefix get keys of their own.
    const party = 'fcp_0123456789ab';
    const first = overdueInvoiceTodoKey('fad_bv', `${party}:EXAMPLESALESINVOICE2026100001`, null);
    const second = overdueInvoiceTodoKey('fad_bv', `${party}:EXAMPLESALESINVOICE2026100002`, null);
    expect(first).not.toBe(second);
    expect(first).toBe(overdueInvoiceTodoKey('fad_bv', `${party}:EXAMPLESALESINVOICE2026100001`, null));
    expect(overdueInvoiceTodoKey('fad_other', `${party}:EXAMPLESALESINVOICE2026100001`, null)).not.toBe(
      first,
    );
    expect(first.length).toBeLessThanOrEqual(80);

    const placed = placeTodo({
      questions: [],
      dossiers: [],
      drafts: [],
      bankLines: [],
      differences: [],
      overdueInvoices: [
        { administrationId: 'fad_bv', itemRef: 'fcp_1:INV-1', dossierId: 'fds_1', dueDate: '2026-11-20' },
      ],
      deadlines: [{ administrationId: 'fad_bv', kind: 'vat', period: '2026-Q3', dueDate: '2026-10-31' }],
    });
    expect(placed.items.map((i) => ({ key: i.key, group: i.group, kind: i.kind, date: i.date }))).toEqual([
      { key: 'l:fad_bv:vat:2026-Q3', group: 'look', kind: 'deadline', date: '2026-10-31' },
      { key: 'o:fds_1', group: 'look', kind: 'overdue_invoice', date: '2026-11-20' },
    ]);
  });
});

describe('stopped businesses (endedOn)', () => {
  it('keeps the VAT period holding endedOn and stops every VAT period starting after it', () => {
    const stopped: DeadlineAdminFacts = { ...BV, startDate: '2025-01-01', endedOn: '2026-02-15' };
    expect(vatReturnAppliesForPeriod(stopped, '2026-Q1')).toBe(true);
    expect(standardVatDueDate(stopped, '2026-Q1')).toBe('2026-04-30');
    expect(vatReturnAppliesForPeriod(stopped, '2026-Q2')).toBe(false);
    expect(standardVatDueDate(stopped, '2026-Q2')).toBeNull();

    // Monthly cadence stops after 2026-02.
    const monthly: DeadlineAdminFacts = { ...stopped, vatPeriod: 'month' };
    expect(vatReturnAppliesForPeriod(monthly, '2026-02')).toBe(true);
    expect(vatReturnAppliesForPeriod(monthly, '2026-03')).toBe(false);

    // standardVatPeriods keeps the final return while due, then drops it once past its overdue window.
    expect(standardVatPeriods(stopped, '2026-04-20')).toEqual(['2026-Q1']);
    expect(standardVatPeriods(stopped, '2026-06-01')).toEqual([]);

    // Offered VAT return periods and VAT report periods stop at 2026-Q1.
    expect(vatReturnPeriods(stopped, '2026-12-05')[0]).toBe('2026-Q1');
    expect(vatCadencePeriods(stopped, '2026-12-05')[0]).toBe('2026-Q1');
    expect(allowedVatPeriods(stopped, '2026-12-05')).toContain('2026-Q1');
    expect(allowedVatPeriods(stopped, '2026-12-05')).not.toContain('2026-Q2');

    // A business stopped before its books started has no VAT periods in Whombat.
    const beforeBooks: DeadlineAdminFacts = { ...BV, startDate: '2026-01-01', endedOn: '2025-12-31' };
    expect(vatReturnAppliesForPeriod(beforeBooks, '2025-Q4')).toBe(false);
    expect(vatReturnAppliesForPeriod(beforeBooks, '2026-Q1')).toBe(false);
    expect(vatReturnPeriods(beforeBooks, '2026-12-05')).toEqual([]);
    expect(vatCadencePeriods(beforeBooks, '2026-12-05')).toEqual([]);
  });

  it('keeps deadlines in the fiscal year holding endedOn and blocks later ones', () => {
    const stopped: DeadlineAdminFacts = { ...BV, startDate: '2025-01-01', endedOn: '2025-12-31' };
    expect(deadlinePeriodAfterEnd(stopped, 'vpb', '2025')).toBe(false);
    expect(deadlinePeriodAfterEnd(stopped, 'vpb', '2026')).toBe(true);
    expect(deadlinePeriodAfterEnd(stopped, 'kvk', '2025')).toBe(false);
    expect(deadlinePeriodAfterEnd(stopped, 'kvk', '2026')).toBe(true);
    expect(deadlinePeriodAfterEnd(stopped, 'handover', '2025-Q4')).toBe(false);
    expect(deadlinePeriodAfterEnd(stopped, 'handover', '2026-Q1')).toBe(true);

    // Broken fiscal year (starts April): endedOn 2026-02-15 sits inside FY 2025 (2025-04-01..2026-03-31).
    const broken = { fiscalYearStartMonth: 4, endedOn: '2026-02-15' };
    expect(deadlinePeriodAfterEnd(broken, 'vpb', '2025')).toBe(false);
    expect(deadlinePeriodAfterEnd(broken, 'vpb', '2026')).toBe(true);

    const resolved = resolveBusinessDeadlines(
      stopped,
      [
        { id: 'fdl_25', kind: 'vpb', period: '2025', dueDate: '2026-06-01', note: null, doneAt: null },
        { id: 'fdl_26', kind: 'vpb', period: '2026', dueDate: '2027-06-01', note: null, doneAt: null },
      ],
      [],
      '2026-05-15',
    );
    const vpb25 = resolved.deadlines.find((d) => d.kind === 'vpb' && d.period === '2025');
    const vpb26 = resolved.deadlines.find((d) => d.kind === 'vpb' && d.period === '2026');
    expect(vpb25).toMatchObject({ dueDate: '2026-06-01', reminded: true, dateSource: 'notice' });
    expect(vpb26).toMatchObject({ dueDate: null, reminded: false, overdue: false, dateSource: 'none' });
    expect(pickNextDeadline(resolved.deadlines, '2026-05-15')).toMatchObject({
      kind: 'vpb',
      period: '2025',
      dueDate: '2026-06-01',
    });

    // Default annual period caps at endedOn's fiscal year.
    expect(defaultAnnualPeriodFor('2027-06-01', 1, '2025-01-01', '2025-12-31')).toBe('2025');
    expect(defaultAnnualPeriodFor('2026-06-01', 1, '2025-01-01', '2025-12-31')).toBe('2025');
  });
});
