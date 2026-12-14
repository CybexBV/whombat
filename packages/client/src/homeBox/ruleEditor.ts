/**
 * The automation and scene editors' words (docs/decisions/home.md HOM-185, HOM-186): the tests a value offers as one
 * list, the days of the week, a value's range, what keeps a part from being checked and the Home box's refusals, each
 * in plain words. Pure: the web and the phone read the same.
 */
import { formatLocaleOf } from '@whombat/core/i18n';
import type { HomeError } from '@whombat/home-api/v2';
import { clientTree } from '../i18n/catalog';
import { HOME_RULE_EDITOR_WORDS } from '../i18n/messages/homeRuleEditor';
import {
  type HomeEditorChoices,
  type HomeEditorValue,
  type HomeFormProblem,
  type HomeTestForm,
  type HomeWeekday,
  homeTestOfKind,
  homeTestsFor,
} from './ruleForm';

export * from './ruleForm';

/** The editors' words, in the page's language. */
export function homeRuleEditorWords(locale?: string | null) {
  return clientTree(locale, HOME_RULE_EDITOR_WORDS);
}
export type HomeRuleEditorWords = ReturnType<typeof homeRuleEditorWords>;

const fill = (text: string, vars: Record<string, string>) =>
  text.replace(/\{(\w+)\}/g, (all, key: string) => vars[key] ?? all);

/* Tests as one list ---------------------------------------------------------------------------------------------- */

/** One choice of what a value must be: “above”, “off”, “someone there”. */
export type HomeTestKey =
  | 'above'
  | 'below'
  | 'on'
  | 'off'
  | 'open'
  | 'closed'
  | 'someone'
  | 'nobody'
  | 'state';

/** The choice a test is. */
export function homeTestKey(test: HomeTestForm): HomeTestKey {
  switch (test.is) {
    case 'on':
      return test.on ? 'on' : 'off';
    case 'open':
      return test.open ? 'open' : 'closed';
    case 'present':
      return test.present ? 'someone' : 'nobody';
    default:
      return test.is;
  }
}

/** The choices a value offers, in words, each a test. */
export function homeTestChoices(
  value: Pick<HomeEditorValue, 'reading' | 'range'>,
  w: HomeRuleEditorWords,
): { key: HomeTestKey; label: string }[] {
  const t = w.part.test;
  return homeTestsFor(value).flatMap((kind): { key: HomeTestKey; label: string }[] => {
    switch (kind) {
      case 'on':
        return [
          { key: 'on', label: t.on },
          { key: 'off', label: t.off },
        ];
      case 'open':
        return [
          { key: 'open', label: t.open },
          { key: 'closed', label: t.closed },
        ];
      case 'present':
        return [
          { key: 'someone', label: t.someone },
          { key: 'nobody', label: t.nobody },
        ];
      default:
        return [{ key: kind, label: t[kind] }];
    }
  });
}

/** The test of a choice, keeping a number or states it already has. */
export function homeTestOfKey(
  key: HomeTestKey,
  value: Pick<HomeEditorValue, 'reading' | 'range'>,
  before?: HomeTestForm | null,
): HomeTestForm {
  switch (key) {
    case 'on':
    case 'off':
      return { is: 'on', on: key === 'on' };
    case 'open':
    case 'closed':
      return { is: 'open', open: key === 'open' };
    case 'someone':
    case 'nobody':
      return { is: 'present', present: key === 'someone' };
    case 'state': {
      const kept = before?.is === 'state' ? before.states : null;
      return kept?.length ? { is: 'state', states: kept } : homeTestOfKind('state', value);
    }
    default:
      return homeTestOfKind(key, value, before);
  }
}

/* Days ----------------------------------------------------------------------------------------------------------- */

const WEEK: readonly HomeWeekday[] = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];

/** The days of the week from Monday, each with its short name in the page's language (“Mon”, “ma”). */
export function homeWeekdays(locale?: string | null): { day: HomeWeekday; short: string; long: string }[] {
  const loc = formatLocaleOf(locale);
  // 7 December 2026 is a Monday; noon in UTC is the same day everywhere a home is.
  return WEEK.map((day, n) => {
    const at = new Date(Date.UTC(2026, 11, 7 + n, 12));
    return {
      day,
      short: new Intl.DateTimeFormat(loc, { weekday: 'short', timeZone: 'UTC' }).format(at),
      long: new Intl.DateTimeFormat(loc, { weekday: 'long', timeZone: 'UTC' }).format(at),
    };
  });
}

/* Values --------------------------------------------------------------------------------------------------------- */

/** A value as a picker names it: its device and its own name (“Ceiling light · Brightness”), or only the device's when one. */
export function homeValueLabel(value: Pick<HomeEditorValue, 'name' | 'deviceName'>): string {
  return value.name === value.deviceName ? value.name : `${value.deviceName} · ${value.name}`;
}

/** The values a draft sets, by name, as its preview lists them. */
export function homeDraftSetNames(sets: readonly string[], choices: HomeEditorChoices): string[] {
  return sets.map((id) => {
    const v = choices.value(id);
    return v ? homeValueLabel(v) : id;
  });
}

/* Problems and refusals ------------------------------------------------------------------------------------------ */

/** What keeps a part from being checked, in words. */
export function homeFormProblemText(problem: HomeFormProblem, w: HomeRuleEditorWords): string {
  return w.problem[problem.why];
}

/** Why the Home box refused a draft or a save, in plain words, naming the value when it says which. */
export function homeDraftRefusal(
  error: HomeError | null,
  choices: HomeEditorChoices,
  w: HomeRuleEditorWords,
): string {
  const r = w.refused;
  if (!error) return r.other;
  const named = (id: string) => {
    const v = choices.value(id);
    return v ? homeValueLabel(v) : id;
  };
  switch (error.code) {
    case 'not_found':
      if (error.what === 'device') return r.device;
      if (error.what === 'value') return r.value;
      if (error.what === 'scene') return r.scene;
      if (error.what === 'rule') return r.rule;
      if (error.what === 'draft') return r.draft;
      if (error.what === 'person') return r.person;
      return r.other;
    case 'not_controllable':
      return fill(r.readOnly, { value: named(error.value) });
    case 'out_of_range':
      return fill(r.outOfRange, { value: named(error.value) });
    case 'full':
      return error.what === 'scenes' ? r.fullScenes : r.fullRules;
    case 'not_allowed':
      return r.notAllowed;
    case 'rule_not_editable':
      return r.notEditable;
    case 'unreachable':
      return r.unreachable;
    default:
      return r.other;
  }
}
