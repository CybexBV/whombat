import { describe, expect, it } from 'vitest';
import {
  accountantCutoffPresets,
  accountantDoneUpToOf,
  accountantEmailSpec,
  guidedStartSteps,
  isFiscalYearStart,
  startDateFromAccountantDay,
} from './start-guide.js';

describe('books start date from accountant cutoff day', () => {
  it('starts the day after the accountant finished, or 1 January of this year when unknown', () => {
    expect(startDateFromAccountantDay('2026-09-30', '2026-12-06')).toBe('2026-10-01');
    expect(startDateFromAccountantDay('2025-12-31', '2026-12-06')).toBe('2026-01-01');
    expect(startDateFromAccountantDay('2024-02-28', '2024-05-01')).toBe('2024-02-29');
    expect(startDateFromAccountantDay(null, '2026-12-06')).toBe('2026-01-01');
    expect(startDateFromAccountantDay('', '2026-12-06')).toBe('2026-01-01');
    expect(startDateFromAccountantDay('not-a-date', '2026-12-06')).toBe('2026-01-01');
    expect(accountantDoneUpToOf('2026-10-01')).toBe('2026-09-30');
    expect(accountantDoneUpToOf('2026-01-01')).toBe('2025-12-31');
  });

  it('offers last completed quarter and last year presets, deduplicated in Q1', () => {
    expect(accountantCutoffPresets('2026-12-06')).toEqual([
      { kind: 'last_quarter', date: '2026-09-30' },
      { kind: 'last_year', date: '2025-12-31' },
    ]);
    expect(accountantCutoffPresets('2026-04-14')).toEqual([
      { kind: 'last_quarter', date: '2026-03-31' },
      { kind: 'last_year', date: '2025-12-31' },
    ]);
    expect(accountantCutoffPresets('2026-02-10')).toEqual([{ kind: 'last_year', date: '2025-12-31' }]);
  });
});

describe('guided start step states', () => {
  it('starts on business with steps 2-4 locked and later when no business exists', () => {
    const out = guidedStartSteps({
      hasBusiness: false,
      hasMailSource: false,
      mailSelf: false,
      hasBankStatement: false,
      hasBankLink: false,
      needsAccountantFiles: true,
    });
    expect(out.active).toBe('business');
    expect(out.allDone).toBe(false);
    expect(out.openCount).toBe(4);
    expect(out.steps.map((s) => [s.id, s.state, s.unlocked])).toEqual([
      ['business', 'now', true],
      ['mail', 'later', false],
      ['bank', 'later', false],
      ['accountant', 'later', false],
    ]);
  });

  it('advances step by step as business, mail/self, bank/link, and accountant settle', () => {
    const afterBiz = guidedStartSteps({
      hasBusiness: true,
      hasMailSource: false,
      mailSelf: false,
      hasBankStatement: false,
      hasBankLink: false,
      needsAccountantFiles: true,
    });
    expect(afterBiz.active).toBe('mail');
    expect(afterBiz.steps.map((s) => [s.id, s.state, s.unlocked])).toEqual([
      ['business', 'done', true],
      ['mail', 'now', true],
      ['bank', 'later', true],
      ['accountant', 'later', true],
    ]);

    const afterSelf = guidedStartSteps({
      hasBusiness: true,
      hasMailSource: false,
      mailSelf: true,
      hasBankStatement: false,
      hasBankLink: false,
      needsAccountantFiles: true,
    });
    expect(afterSelf.active).toBe('bank');
    expect(afterSelf.steps.map((s) => [s.id, s.state])).toEqual([
      ['business', 'done'],
      ['mail', 'done'],
      ['bank', 'now'],
      ['accountant', 'later'],
    ]);

    const afterBankLink = guidedStartSteps({
      hasBusiness: true,
      hasMailSource: true,
      mailSelf: false,
      hasBankStatement: false,
      hasBankLink: true,
      needsAccountantFiles: true,
    });
    expect(afterBankLink.active).toBe('accountant');
    expect(afterBankLink.openCount).toBe(1);

    const allDone = guidedStartSteps({
      hasBusiness: true,
      hasMailSource: true,
      mailSelf: false,
      hasBankStatement: true,
      hasBankLink: false,
      needsAccountantFiles: false,
    });
    expect(allDone.allDone).toBe(true);
    expect(allDone.openCount).toBe(0);
    expect(allDone.active).toBeNull();
  });

  it('lets the owner jump to another step once a business exists, keeping done steps done', () => {
    const jumped = guidedStartSteps(
      {
        hasBusiness: true,
        hasMailSource: false,
        mailSelf: false,
        hasBankStatement: false,
        hasBankLink: false,
        needsAccountantFiles: true,
      },
      'accountant',
    );
    expect(jumped.active).toBe('accountant');
    expect(jumped.steps.map((s) => [s.id, s.state])).toEqual([
      ['business', 'done'],
      ['mail', 'later'],
      ['bank', 'later'],
      ['accountant', 'now'],
    ]);
  });
});

describe('accountant email spec', () => {
  it('distinguishes fiscal year start from mid-year start, sorts earlier VAT periods, and tracks deferred VAT filing', () => {
    expect(isFiscalYearStart('2026-01-01', 1)).toBe(true);
    expect(isFiscalYearStart('2026-10-01', 1)).toBe(false);
    expect(isFiscalYearStart('2026-07-01', 7)).toBe(true);

    expect(
      accountantEmailSpec({
        businessName: 'Voorbeeld Holding B.V.',
        startDate: '2026-01-01',
        vatFiling: 'returns',
        earlierPeriods: ['2026-Q3', '2026-Q1', '2026-Q2'],
      }),
    ).toEqual({
      businessName: 'Voorbeeld Holding B.V.',
      startDate: '2026-01-01',
      isYearStart: true,
      earlierPeriods: { first: '2026-Q1', last: '2026-Q3', count: 3 },
      askVatFiling: false,
      filesVatReturns: true,
    });

    expect(
      accountantEmailSpec({
        businessName: 'Example Trading B.V.',
        startDate: '2026-10-01',
        vatFiling: null,
        earlierPeriods: [],
      }),
    ).toEqual({
      businessName: 'Example Trading B.V.',
      startDate: '2026-10-01',
      isYearStart: false,
      earlierPeriods: null,
      askVatFiling: true,
      filesVatReturns: true,
    });
  });

  it('knows a business under KOR or wholly exempt files no VAT returns to ask about', () => {
    for (const vatFiling of ['kor', 'exempt'] as const) {
      expect(
        accountantEmailSpec({ businessName: 'Studio Bakker', startDate: '2026-01-01', vatFiling })
          .filesVatReturns,
      ).toBe(false);
    }
    // An older box that doesn't say: asked, as before.
    expect(
      accountantEmailSpec({ businessName: 'Studio Bakker', startDate: '2026-01-01' }).filesVatReturns,
    ).toBe(true);
  });
});
