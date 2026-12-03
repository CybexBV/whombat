/**
 * The year-end form's logic (`yearEndForm.ts`): numbers are read as typed in the page's notation and checked, never
 * rounded or capped; only fields on screen are checked and sent (the owner's 31 December figure only once that day has
 * ended); a save carries only what the owner changed; a newer checklist keeps the owner's edits over the box's answers,
 * and an older one is never taken; a save's answer keeps what was typed while it was on its way.
 */
import type { FinanceYearEnd } from '@whombat/core';
import { yearEndTopicsFor } from '@whombat/core/finance';
import { describe, expect, it } from 'vitest';
import {
  afterYearEndSave,
  badDividendDay,
  editedAnswers,
  leftOutEdits,
  newerYearEnd,
  readNumbers,
  rebaseYearEnd,
  startYearEnd,
  visibleNumbers,
  type YearEndForm,
  yearEndTexts,
} from './yearEndForm';

const texts = (patch: Partial<ReturnType<typeof yearEndTexts>>) => ({
  ...yearEndTexts({}, 'en-GB', 2),
  ...patch,
});

const checklist = (patch: Partial<FinanceYearEnd> = {}): FinanceYearEnd => ({
  administrationId: 'fad_example',
  fiscalYear: 2026,
  from: '2026-01-01',
  to: '2026-12-31',
  opensOn: '2026-10-01',
  formKind: 'bv',
  topics: yearEndTopicsFor('bv'),
  answers: {},
  answered: 0,
  total: 6,
  handedOverAt: null,
  handedOverOn: null,
  version: 1,
  updatedAt: null,
  currency: 'EUR',
  december31Ended: true,
  currentAccount: null,
  notes: [],
  ...patch,
});

describe('reading what the owner typed', () => {
  it('reads a Dutch “122,5” as 122.5, so not a whole number of hours, and “1.225” as 1225', () => {
    const shown = new Set(['hours'] as const);
    expect(readNumbers(texts({ hours: '122,5' }), shown, 'nl-NL', 2).bad).toEqual(new Set(['hours']));
    expect(readNumbers(texts({ hours: '1.225' }), shown, 'nl-NL', 2).values).toEqual({ hours: 1225 });
    expect(readNumbers(texts({ hours: '1,225' }), shown, 'en-GB', 2).values).toEqual({ hours: 1225 });
  });

  it('refuses a count above its largest and a negative amount instead of changing them', () => {
    const out = readNumbers(
      texts({ hours: '9000', carPrivateKm: '-3', dgaSalary: '-500', dividendAmount: '' }),
      new Set(['hours', 'carPrivateKm', 'dgaSalary', 'dividendAmount'] as const),
      'en-GB',
      2,
    );
    expect(out.bad).toEqual(new Set(['hours', 'carPrivateKm', 'dgaSalary']));
    expect(out.values).toEqual({ dividendAmount: null });
  });

  it('checks only the fields on screen: a hidden dividend amount never blocks a save', () => {
    const c = checklist();
    expect(visibleNumbers(c, { dividend: false }).has('dividendAmount')).toBe(false);
    expect(visibleNumbers(c, { dividend: true }).has('dividendAmount')).toBe(true);
    const shown = visibleNumbers(c, { dividend: false });
    expect(readNumbers(texts({ dividendAmount: 'lots' }), shown, 'en-GB', 2).bad.size).toBe(0);
  });

  it('shows the typed current-account amount only when the chart has no account and a way is chosen', () => {
    expect(visibleNumbers(checklist(), { currentAccountEnd: 'bv_owes' }).has('currentAccountEndAmount')).toBe(
      true,
    );
    expect(visibleNumbers(checklist(), { currentAccountEnd: 'zero' }).has('currentAccountEndAmount')).toBe(
      false,
    );
    // Not before 31 December has ended: there is no figure for that day yet.
    const early = checklist({ december31Ended: false });
    expect(visibleNumbers(early, { currentAccountEnd: 'bv_owes' }).has('currentAccountEndAmount')).toBe(
      false,
    );
    const withAccount = checklist({
      currentAccount: {
        accountCode: '0700',
        accountName: 'Current account',
        december31: '2026-12-31',
        final: false,
        balanceOn: '2026-11-16',
        balance: 0,
        largestOwedByYou: 0,
        largestOwedToYou: 0,
      },
    });
    expect(visibleNumbers(withAccount, { currentAccountEnd: 'bv_owes' }).has('currentAccountEndAmount')).toBe(
      false,
    );
    // The books start after 31 December: they have no figure for it, so the owner's own is asked.
    const beforeBooks = checklist({
      currentAccount: {
        accountCode: '0700',
        accountName: 'Current account',
        december31: '2026-12-31',
        final: true,
        balanceOn: '2026-12-31',
        balance: null,
        largestOwedByYou: 2_000_000,
        largestOwedToYou: 0,
      },
    });
    expect(visibleNumbers(beforeBooks, { currentAccountEnd: 'bv_owes' }).has('currentAccountEndAmount')).toBe(
      true,
    );
  });
});

describe('what a save sends', () => {
  it('only the fields the owner changed that the form holds, a hidden number not at all, a cleared one as null', () => {
    const fields = new Set(['car', 'note', 'dgaSalary', 'dividend', 'dividendAmount']);
    const sent = editedAnswers(
      new Set(['car', 'note', 'dividendAmount', 'dgaSalary', 'hours']),
      fields,
      { car: null, note: 'Moved', dividend: true },
      { dgaSalary: 5_800_000 },
    );
    expect(sent).toEqual({ car: null, note: 'Moved', dgaSalary: 5_800_000 });
  });

  it('leaves out a follow-up its answer no longer asks, such as the dividend’s day under a No', () => {
    const fields = new Set(['dividend', 'dividendDate']);
    const edited = new Set(['dividend', 'dividendDate']);
    expect(editedAnswers(edited, fields, { dividend: false, dividendDate: '2027-01-15' }, {})).toEqual({
      dividend: false,
    });
    expect(editedAnswers(edited, fields, { dividend: true, dividendDate: '2026-06-01' }, {})).toEqual({
      dividend: true,
      dividendDate: '2026-06-01',
    });
  });

  it('marks a dividend day on screen outside the fiscal year or not on the calendar, never a hidden one', () => {
    const c = checklist();
    expect(badDividendDay(c, { dividend: true, dividendDate: '2027-01-15' })).toBe(true);
    expect(badDividendDay(c, { dividend: true, dividendDate: '2026-02-30' })).toBe(true);
    expect(badDividendDay(c, { dividend: true, dividendDate: '2026-06-01' })).toBe(false);
    expect(badDividendDay(c, { dividend: false, dividendDate: '2027-01-15' })).toBe(false);
  });
});

const formOn = (base: FinanceYearEnd, patch: Partial<YearEndForm>): YearEndForm => ({
  ...startYearEnd(base, 'en-GB', 2),
  ...patch,
});

describe('a newer checklist under the owner’s edits', () => {
  it('keeps what the owner changed and takes the rest from the box', () => {
    const next = checklist({
      version: 2,
      answers: { dividend: true, dividendAmount: 100_000, note: 'Theirs' },
    });
    const out = rebaseYearEnd(
      next,
      formOn(checklist(), {
        edited: new Set(['note', 'dgaSalary']),
        draft: { note: 'Mine', dividend: false },
        texts: texts({ dgaSalary: '58000', dividendAmount: '' }),
      }),
      'en-GB',
      2,
    );
    expect(out.base).toBe(next);
    expect(out.draft).toEqual({ dividend: true, dividendAmount: 100_000, note: 'Mine' });
    expect(out.texts.dgaSalary).toBe('58000');
    expect(out.texts.dividendAmount).toBe('1000.00');
  });

  it('takes only a later version, or the same one under another legal form, currency or year; never an older one', () => {
    const base = { version: 2, formKind: 'bv' as const, currency: 'EUR', from: '2026-01-01' };
    expect(newerYearEnd({ ...base, version: 3 }, base)).toBe(true);
    expect(newerYearEnd({ ...base, formKind: 'eenmanszaak' }, base)).toBe(true);
    expect(newerYearEnd({ ...base, currency: 'JPY' }, base)).toBe(true);
    expect(newerYearEnd({ ...base, from: '2026-02-01' }, base)).toBe(true);
    expect(newerYearEnd(base, base)).toBe(false);
    // The list from before a save, still in the cache: never taken over the saved answers.
    expect(newerYearEnd({ ...base, version: 1 }, base)).toBe(false);
    expect(newerYearEnd({ ...base, version: 1, formKind: 'eenmanszaak' }, base)).toBe(false);
  });
});

describe('answers another legal form doesn’t ask', () => {
  it('names the changed fields with an answer that the form doesn’t hold, not those it does or those emptied', () => {
    const form = formOn(checklist(), {
      edited: new Set(['dgaSalary', 'dividend', 'currentAccountLoan', 'car', 'note']),
      draft: { dividend: true, currentAccountLoan: null, car: 'none', note: 'Moved' },
      texts: texts({ dgaSalary: '58000' }),
    });
    expect(leftOutEdits(form, 'eenmanszaak').sort()).toEqual(['dgaSalary', 'dividend']);
    expect(leftOutEdits(form, 'bv')).toEqual([]);
  });
});

describe('a save’s answer', () => {
  it('keeps what was typed while the save was on its way, and counts what was sent as saved', () => {
    const before = checklist({ version: 0 });
    const sent = formOn(before, {
      edited: new Set(['dgaSalary', 'note']),
      draft: { note: 'Moved' },
      texts: texts({ dgaSalary: '58000' }),
    });
    // Meanwhile the note grew, the car was answered and the salary stayed as sent.
    const now: YearEndForm = {
      ...sent,
      edited: new Set(['dgaSalary', 'note', 'car']),
      draft: { note: 'Moved in May', car: 'none' },
    };
    const saved = checklist({ version: 1, answers: { dgaSalary: 5_800_000, note: 'Moved' } });
    const out = afterYearEndSave(saved, now, sent, 'en-GB');
    expect(out.base).toBe(saved);
    expect(out.edited).toEqual(new Set(['note', 'car']));
    expect(out.draft).toEqual({ dgaSalary: 5_800_000, note: 'Moved in May', car: 'none' });
    expect(out.texts.dgaSalary).toBe('58000.00');
  });

  it('never goes back to an older checklist the form already moved past, while counting what was sent as saved', () => {
    const sent = formOn(checklist({ version: 0 }), { edited: new Set(['note']), draft: { note: 'Moved' } });
    // Another device saved version 2 meanwhile and the form took it before this save's version 1 came back.
    const later = checklist({ version: 2, answers: { note: 'Moved', car: 'none' } });
    const now: YearEndForm = { ...sent, base: later };
    const out = afterYearEndSave(checklist({ version: 1, answers: { note: 'Moved' } }), now, sent, 'en-GB');
    expect(out.base).toBe(later);
    expect(out.edited.size).toBe(0);
    expect(out.draft).toEqual({ note: 'Moved', car: 'none' });
  });

  it('stands on a read of the save’s own version made after it, another legal form, with the typing kept', () => {
    const sent = formOn(checklist({ version: 0 }), { edited: new Set(['note']), draft: { note: 'Moved' } });
    const now: YearEndForm = { ...sent, draft: { note: 'Moved in May' } };
    const read = checklist({ version: 1, formKind: 'eenmanszaak', answers: { note: 'Moved' } });
    const out = afterYearEndSave(read, now, sent, 'en-GB');
    expect(out.base).toBe(read);
    expect(out.edited).toEqual(new Set(['note']));
    expect(out.draft).toEqual({ note: 'Moved in May' });
  });

  it('is clean when nothing was typed meanwhile', () => {
    const sent = formOn(checklist({ version: 0 }), { edited: new Set(['car']), draft: { car: 'own' } });
    const saved = checklist({ version: 1, answers: { car: 'own' } });
    const out = afterYearEndSave(saved, sent, sent, 'en-GB');
    expect(out.edited.size).toBe(0);
    expect(out.draft).toEqual({ car: 'own' });
  });
});
