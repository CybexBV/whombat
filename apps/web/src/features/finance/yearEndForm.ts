/**
 * The year-end checklist's form logic (Reports → For your accountant, `YearEnd.tsx`), kept apart from the card so it
 * stays small: which number fields show, reading what the owner typed in the page's notation, starting again from a
 * newer checklist while keeping the owner's own edits, and taking a save's answer without losing what was typed while
 * it was on its way.
 */
import type { FinanceYearEnd, FormKind, YearEndAnswers } from '@whombat/core';
import {
  currencyExponent,
  yearEndDividendDayWrong,
  yearEndFieldsFor,
  yearEndUnaskedFollowUps,
} from '@whombat/core/finance';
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
/** The fields the card checks before a save and marks when they can't go: the numbers and the dividend's day. */
export type YearEndChecked = YearEndNumber | 'dividendDate';

/** The form of one checklist: the checklist it is based on and what the owner changed on it since. */
export interface YearEndForm {
  /** The checklist the form started from or was last based on: a save is checked against its version and legal form. */
  base: FinanceYearEnd;
  draft: YearEndAnswers;
  texts: YearEndTexts;
  /** The fields the owner changed since `base`: only these are sent, and only these survive a newer checklist. */
  edited: ReadonlySet<string>;
  /**
   * The currency and fiscal year the owner's typing began under, once Settings changed either since (a stale save took
   * the form onto the checklist as it is now): the card names the change until a save goes through.
   */
  moved?: YearEndSettings | undefined;
  /**
   * The numbers typed under `moved`'s settings that the change touches (amounts for another currency, every figure for
   * another year): a save sends none of them until the owner types each again or keeps them.
   */
  recheck?: ReadonlySet<YearEndNumber> | undefined;
}

/** The settings a checklist's figures are typed under: the books' currency and the fiscal year's days. */
export type YearEndSettings = Pick<FinanceYearEnd, 'currency' | 'from' | 'to'>;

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

/** A form on a checklist with nothing changed yet. */
export function startYearEnd(c: FinanceYearEnd, locale: string, exp: number): YearEndForm {
  return { base: c, draft: c.answers, texts: yearEndTexts(c.answers, locale, exp), edited: new Set() };
}

/** What Settings decides about a checklist without changing its version: the legal form, the currency and its days. */
type YearEndFrame = Pick<FinanceYearEnd, 'version' | 'formKind' | 'currency' | 'from'>;

/** Whether two checklists ask the same questions, in the same money, over the same days. */
export function sameYearEndFrame(a: YearEndFrame, b: YearEndFrame): boolean {
  return a.formKind === b.formKind && a.currency === b.currency && a.from === b.from;
}

/**
 * Whether the box's checklist is newer than the one a form is based on: a later version, or the same version under
 * another legal form, currency or fiscal year (a change in Settings leaves the checklist's version as it is). Never an
 * older one, such as the list from before a save while it is read again.
 */
export function newerYearEnd(c: YearEndFrame, base: YearEndFrame): boolean {
  return c.version > base.version || (c.version === base.version && !sameYearEndFrame(c, base));
}

/**
 * The number fields on screen for these answers: a hidden one is neither checked nor sent. The owner's own 31 December
 * figure shows only once that day has ended, and only when the books have none for it (no account, or they start after
 * it).
 */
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
    (c.currentAccount === null || c.currentAccount.balance === null) &&
    c.december31Ended &&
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
 * Whether the dividend's day on screen can't be saved to this checklist: not a day of its fiscal year (the box refuses it
 * too). Only while the checklist asks about a dividend and the answer is *Yes*: a hidden day isn't sent.
 */
export function badDividendDay(c: FinanceYearEnd, draft: YearEndAnswers): boolean {
  return (
    c.topics.includes('dividend') && draft.dividend === true && yearEndDividendDayWrong(draft.dividendDate, c)
  );
}

/**
 * What a save sends: only the fields the owner changed that this form holds and shows, a number only while it shows
 * (read by `readNumbers`), an emptied answer as null. A follow-up its answer no longer asks (the dividend's day under a
 * *No*) stays home: the box would drop it anyway.
 */
export function editedAnswers(
  edited: ReadonlySet<string>,
  fields: ReadonlySet<string>,
  draft: YearEndAnswers,
  numbers: Partial<Record<YearEndNumber, number | null>>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const unasked: ReadonlySet<string> = yearEndUnaskedFollowUps(draft);
  for (const key of edited) {
    if (!fields.has(key) || unasked.has(key)) continue;
    if (isNumber(key)) {
      if (key in numbers) out[key] = numbers[key] ?? null;
    } else out[key] = (draft as Record<string, unknown>)[key] ?? null;
  }
  return out;
}

/**
 * A newer checklist under the owner's edits: what they changed stays as typed, the rest is the box's now. What the new
 * checklist's legal form doesn't hold stays as the form had it, so a changed answer that form leaves out still shows with
 * its question and the answer it follows (a dividend's amount under its *Yes*) until a save leaves it out; it is never
 * sent.
 */
export function rebaseYearEnd(
  next: FinanceYearEnd,
  form: YearEndForm,
  locale: string,
  exp: number,
): YearEndForm {
  const own = yearEndFieldsFor(next.formKind);
  const draft: Record<string, unknown> = { ...next.answers };
  const texts = yearEndTexts(next.answers, locale, exp);
  for (const [key, v] of Object.entries(form.draft)) if (!own.has(key)) draft[key] = v;
  for (const key of YEAR_END_NUMBERS) if (!own.has(key)) texts[key] = form.texts[key];
  for (const key of form.edited) {
    if (isNumber(key)) texts[key] = form.texts[key];
    else draft[key] = (form.draft as Record<string, unknown>)[key];
  }
  // Another currency or another fiscal year than the typing began under: the card names it, and the figures it touches
  // wait for the owner, so none goes in other money or for other days by itself.
  const otherMoney = next.currency !== form.base.currency;
  const otherYear = next.from !== form.base.from;
  if (!otherMoney && !otherYear)
    return { ...form, base: next, draft: draft as YearEndAnswers, texts, edited: form.edited };
  const touched = [...form.edited].filter(
    (key): key is YearEndNumber =>
      isNumber(key) && form.texts[key].trim() !== '' && (otherYear || !(key in YEAR_END_COUNT_MAX)),
  );
  return {
    base: next,
    draft: draft as YearEndAnswers,
    texts,
    edited: form.edited,
    moved: form.moved ?? { currency: form.base.currency, from: form.base.from, to: form.base.to },
    recheck: new Set([...(form.recheck ?? []), ...touched]),
  };
}

/** The form once the owner types a figure again or keeps them all: what they settled no longer waits. */
export function settleYearEnd(form: YearEndForm, keys?: readonly YearEndNumber[]): YearEndForm {
  if (!form.recheck || form.recheck.size === 0) return form;
  const recheck = keys
    ? new Set([...form.recheck].filter((k) => !keys.includes(k)))
    : new Set<YearEndNumber>();
  return { ...form, recheck };
}

/** A field's value in a form as the owner sees it: a number as typed, an answer as chosen. */
const valueIn = (form: YearEndForm, key: string): unknown =>
  isNumber(key) ? form.texts[key] : ((form.draft as Record<string, unknown>)[key] ?? null);

/**
 * The fields the owner changed and gave an answer that another legal form's checklist doesn't hold: a save under that
 * form leaves them out, so the card keeps them on screen and names them until then.
 */
export function leftOutEdits(form: YearEndForm, formKind: FormKind | null): string[] {
  const fields = yearEndFieldsFor(formKind);
  return [...form.edited].filter((key) => {
    if (fields.has(key)) return false;
    const v = valueIn(form, key);
    return typeof v === 'string' ? v.trim() !== '' : v !== null;
  });
}

/**
 * The form once a save is answered: `saved`, the newest checklist known then (the save's answer, or a list read after
 * it, which wins at the same version), with every field the owner changed while the save was on its way (`now` against
 * `sent`, the form as it was sent) kept as typed on top of it, still to be saved. A later version the form took meanwhile
 * stays: the form never goes back to an older one.
 */
export function afterYearEndSave(
  saved: FinanceYearEnd,
  now: YearEndForm,
  sent: YearEndForm,
  locale: string,
): YearEndForm {
  const base = now.base.version > saved.version ? now.base : saved;
  const still = new Set(
    [...now.edited].filter((key) => !sent.edited.has(key) || valueIn(now, key) !== valueIn(sent, key)),
  );
  // Saved under the settings as they are: a change named before is settled, unless a figure it touches is still waiting
  // (one not sent with this save).
  const recheck = new Set([...(now.recheck ?? [])].filter((key) => still.has(key)));
  const waiting = recheck.size > 0;
  return rebaseYearEnd(
    base,
    {
      ...now,
      edited: still,
      moved: waiting ? now.moved : undefined,
      recheck: waiting ? recheck : undefined,
    },
    locale,
    currencyExponent(base.currency),
  );
}
