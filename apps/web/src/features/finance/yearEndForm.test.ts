/**
 * The year-end form's logic (`yearEndForm.ts`): numbers are read as typed in the page's notation and checked, never
 * rounded or capped; only fields on screen are checked and sent; a save carries only what the owner changed; and a
 * newer checklist keeps the owner's edits over the box's answers.
 */
import type { FinanceYearEnd } from '@whombat/core';
import { yearEndTopicsFor } from '@whombat/core/finance';
import { describe, expect, it } from 'vitest';
import { editedAnswers, readNumbers, rebaseYearEnd, visibleNumbers, yearEndTexts } from './yearEndForm';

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
});

describe('a newer checklist under the owner’s edits', () => {
  it('keeps what the owner changed and takes the rest from the box', () => {
    const next = checklist({
      version: 2,
      answers: { dividend: true, dividendAmount: 100_000, note: 'Theirs' },
    });
    const out = rebaseYearEnd(
      next,
      new Set(['note', 'dgaSalary']),
      { note: 'Mine', dividend: false },
      texts({ dgaSalary: '58000', dividendAmount: '' }),
      'en-GB',
      2,
    );
    expect(out.draft).toEqual({ dividend: true, dividendAmount: 100_000, note: 'Mine' });
    expect(out.texts.dgaSalary).toBe('58000');
    expect(out.texts.dividendAmount).toBe('1000.00');
  });
});
