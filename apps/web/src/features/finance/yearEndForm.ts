/**
 * The year-end checklist's form logic (Reports → For your accountant, `YearEnd.tsx`), kept apart from the card so it
 * stays small: which number fields show, reading what the owner typed in the page's notation, and starting again from
 * a newer checklist while keeping the owner's own edits.
 */
import type { FinanceYearEnd, YearEndAnswers } from '@whombat/core';
import { decimalText, typedAmount } from './model';

/** Answers the form keeps as typed text until they are saved: counts and amounts. */
export const YEAR_END_NUMBERS = [
  'hours',
  'carPrivateKm',
  'carBusinessKm',
  'dgaSalary',
  'dividendAmount',
  'currentAccountEndAmount',
] as const;
export type YearEndNumber = (typeof YEAR_END_NUMBERS)[number];
export type YearEndTexts = Record<YearEndNumber, string>;

/** The largest count each counting field takes (the contract's): more is a typo, shown as one. */
export const YEAR_END_COUNT_MAX: Partial<Record<YearEndNumber, number>> = {
  hours: 8784,
  carPrivateKm: 1_000_000,
  carBusinessKm: 1_000_000,
};

const isNumber = (key: string): key is YearEndNumber => (YEAR_END_NUMBERS as readonly string[]).includes(key);

/** The answers' numbers as the form shows them: whole counts, amounts in the currency's decimals. */
export function yearEndTexts(a: YearEndAnswers, locale: string, exp: number): YearEndTexts {
  const out = {} as YearEndTexts;
  for (const key of YEAR_END_NUMBERS) {
    const v = a[key];
    out[key] =
      v === null || v === undefined ? '' : decimalText(v, locale, key in YEAR_END_COUNT_MAX ? 0 : exp);
  }
  return out;
}

/** The number fields on screen for these answers: a hidden one is neither checked nor sent. */
export function visibleNumbers(c: FinanceYearEnd, draft: YearEndAnswers): Set<YearEndNumber> {
  const topics = new Set(c.topics);
  const shown = new Set<YearEndNumber>();
  if (topics.has('hours')) shown.add('hours');
  if (draft.car === 'business') shown.add('carPrivateKm');
  if (draft.car === 'own') shown.add('carBusinessKm');
  if (topics.has('dga_salary')) shown.add('dgaSalary');
  if (topics.has('dividend') && draft.dividend === true) shown.add('dividendAmount');
  if (
    topics.has('current_account') &&
    c.currentAccount === null &&
    (draft.currentAccountEnd === 'owner_owes' || draft.currentAccountEnd === 'bv_owes')
  )
    shown.add('currentAccountEndAmount');
  return shown;
}

/**
 * The visible numbers read as the owner typed them: a count is a whole number from zero to its largest, an amount is
 * zero or more in the currency's decimals (“122,5” on a Dutch page is 122.5, so not a count). Empty clears. Each field
 * that isn't one is named in `bad`, nothing is rounded or capped.
 */
export function readNumbers(
  texts: YearEndTexts,
  shown: ReadonlySet<YearEndNumber>,
  locale: string,
  exp: number,
): { values: Partial<Record<YearEndNumber, number | null>>; bad: Set<YearEndNumber> } {
  const values: Partial<Record<YearEndNumber, number | null>> = {};
  const bad = new Set<YearEndNumber>();
  for (const key of shown) {
    const text = texts[key].trim();
    if (text === '') {
      values[key] = null;
      continue;
    }
    const max = YEAR_END_COUNT_MAX[key];
    const n = typedAmount(text, locale, max === undefined ? exp : 0);
    if (n === null || n < 0 || (max !== undefined && n > max)) bad.add(key);
    else values[key] = n;
  }
  return { values, bad };
}

/**
 * What a save sends: only the fields the owner changed that this form holds, a number only while it shows (read by
 * `readNumbers`), an emptied answer as null.
 */
export function editedAnswers(
  edited: ReadonlySet<string>,
  fields: ReadonlySet<string>,
  draft: YearEndAnswers,
  numbers: Partial<Record<YearEndNumber, number | null>>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of edited) {
    if (!fields.has(key)) continue;
    if (isNumber(key)) {
      if (key in numbers) out[key] = numbers[key] ?? null;
    } else out[key] = (draft as Record<string, unknown>)[key] ?? null;
  }
  return out;
}

/** A newer checklist under the owner's edits: what they changed stays as typed, the rest is the box's now. */
export function rebaseYearEnd(
  next: FinanceYearEnd,
  edited: ReadonlySet<string>,
  draft: YearEndAnswers,
  texts: YearEndTexts,
  locale: string,
  exp: number,
): { draft: YearEndAnswers; texts: YearEndTexts } {
  const nextDraft: Record<string, unknown> = { ...next.answers };
  const nextTexts = yearEndTexts(next.answers, locale, exp);
  for (const key of edited) {
    if (isNumber(key)) nextTexts[key] = texts[key];
    else nextDraft[key] = (draft as Record<string, unknown>)[key];
  }
  return { draft: nextDraft as YearEndAnswers, texts: nextTexts };
}
