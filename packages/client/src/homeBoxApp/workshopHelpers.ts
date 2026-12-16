/**
 * A Home box's helpers and its events from outside (Home API 2.21, `rules.workshop`): who sees them, a helper as an
 * editable form and back, what each reads now in words, and the owner's choice of who hears an event source. Pure, so
 * the web and the phone draw the same; `useHomeWorkshopHelpers` makes the calls.
 */
import { formatLocaleOf } from '@whombat/core/i18n';
import {
  type DerivedOf,
  EVENT_SOURCE_RULES_MAX,
  type EventSourceRow,
  HELPER_TEXT_MAX,
  type HelperRow,
  type HelperSetTo,
  HelperSpec,
  HelperText,
  HOME_RULES_WORKSHOP_MINOR,
  type HomeApiVersion,
  type HomeRole,
  type HomeRoute,
  helperReadingKind,
  type PayloadField,
  type Reading,
  StateWord,
  UNITS,
  type Unit,
  ValueWord,
  workshopRouteAllowed,
} from '@whombat/home-api/v2';
import type { HomeEditorChoices } from '../homeBox/ruleForm';
import { homeClock, homeDayKey } from '../homeBox/when';
import { clientTree } from '../i18n/catalog';
import { fillWords } from './words';
import { HOME_WORKSHOP_HELPERS_WORDS } from './workshopHelpersWords';

// The contract's shapes the screens draw, so an app needs no dependency of its own on the contract.
export type { EventSourceRow, HelperRow, HelperSetTo, PayloadField } from '@whombat/home-api/v2';

/** The words of helpers and events from outside, in the page's language. */
export function homeWorkshopHelpersWords(locale?: string | null) {
  return clientTree(locale, HOME_WORKSHOP_HELPERS_WORDS);
}
export type HomeWorkshopHelpersWords = ReturnType<typeof homeWorkshopHelpersWords>;

/* Who sees it ---------------------------------------------------------------------------------------------------- */

/**
 * Whether the Automations tab offers helpers and events from outside: an owner or admin, in a session open now on the
 * home network or the box's own Link (never through a Whombat), with a Home box at 2.21 or later.
 */
export function homeWorkshopHelpersShown(at: {
  role: HomeRole | null | undefined;
  api: HomeApiVersion | null | undefined;
  route: HomeRoute | null | undefined;
}): boolean {
  return (
    (at.role === 'owner' || at.role === 'admin') &&
    !!at.api &&
    at.api.major === 2 &&
    at.api.minor >= HOME_RULES_WORKSHOP_MINOR &&
    !!at.route &&
    workshopRouteAllowed(at.route)
  );
}

/** Choosing who hears an event source is the owner's alone; admins read it. */
export function homeWorkshopMayPermit(role: HomeRole | null | undefined): boolean {
  return role === 'owner';
}

/* Helpers as forms ----------------------------------------------------------------------------------------------- */

export type HelperKind = HelperSpec['kind'];
export const HELPER_KINDS: readonly HelperKind[] = [
  'toggle',
  'number',
  'choice',
  'text',
  'timer',
  'schedule',
  'derived',
];
export type HelperDerivedOp = DerivedOf['op'];
export const HELPER_DERIVED_OPS: readonly HelperDerivedOp[] = [
  'mean',
  'min',
  'max',
  'sum',
  'threshold',
  'any_on',
  'all_on',
  'any_open',
  'all_open',
];
export type HelperWeekday = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun';
export const HELPER_WEEK: readonly HelperWeekday[] = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
export const HELPER_UNITS: readonly Unit[] = UNITS;

/** What kind of reading a derived value's inputs must have for its operator. */
export function helperDerivedInputReads(op: HelperDerivedOp): 'number' | 'on' | 'open' {
  if (op === 'any_on' || op === 'all_on') return 'on';
  if (op === 'any_open' || op === 'all_open') return 'open';
  return 'number';
}

export interface HelperPresetDraft {
  /** The word automations set it by; null makes one from the text when saved. */
  word: string | null;
  text: string;
}

export interface HelperBlockDraft {
  days: HelperWeekday[];
  from: string;
  to: string;
}

/**
 * A helper as its form holds it: one flat set of fields for every kind, as typed (numbers as text), so changing the
 * kind keeps the name and nothing typed is lost before Save.
 */
export interface HelperDraft {
  kind: HelperKind;
  /** The helper's word (`helper.<word>`); fixed once saved. */
  helper: string;
  /** Whether the person changed the word themselves; until then it follows the name. */
  wordChosen: boolean;
  /** Null for a new helper. */
  revision: number | null;
  name: string;
  /** Toggle: `keep`, `on` or `off`; number: a number or empty for keep; choice: an option's word or empty. */
  initial: string;
  min: string;
  max: string;
  step: string;
  unit: Unit;
  options: string;
  presets: HelperPresetDraft[];
  minutes: string;
  seconds: string;
  keeps: boolean;
  blocks: HelperBlockDraft[];
  op: HelperDerivedOp;
  inputs: string[];
  atLeast: string;
  staleMinutes: string;
  above: string;
  below: string;
}

export type HelperDraftProblem =
  | 'name'
  | 'word'
  | 'wordTaken'
  | 'range'
  | 'initial'
  | 'options'
  | 'presets'
  | 'seconds'
  | 'blocks'
  | 'inputs'
  | 'input'
  | 'atLeast'
  | 'stale'
  | 'threshold'
  | 'invalid';

/** A word a person can read made from what they typed: lowercase letters and digits joined by `sep`. */
function wordFrom(text: string, sep: '-' | '_', max: number): string {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, sep)
    .replace(sep === '-' ? /^-+|-+$/g : /^_+|_+$/g, '')
    .slice(0, max)
    .replace(sep === '-' ? /-+$/ : /_+$/, '');
}

/** The helper word a name suggests (`Hall timer` → `hall-timer`), never one already taken. */
export function helperWordFor(name: string, taken: readonly string[] = []): string {
  const base = wordFrom(name, '-', 40) || 'helper';
  if (!taken.includes(base)) return base;
  for (let n = 2; n < 1000; n++) {
    const tail = `-${n}`;
    const word = `${base.slice(0, 40 - tail.length).replace(/-+$/, '')}${tail}`;
    if (!taken.includes(word)) return word;
  }
  return base;
}

/** A state word made from a choice or a line (`Home office` → `home_office`); empty when nothing is left. */
export function helperStateWord(text: string): string {
  const word = wordFrom(text, '_', 40);
  return /^[a-z]/.test(word) ? word : word ? `n_${word}`.slice(0, 40).replace(/_+$/, '') : '';
}

/** The choices typed, as their words, each once and in order. */
export function helperChoiceWords(options: string): string[] {
  const words: string[] = [];
  for (const part of options.split(/[,\n]/)) {
    const word = helperStateWord(part);
    if (word && !words.includes(word)) words.push(word);
  }
  return words;
}

/** A number as a person types it, with a comma or a point; null for anything else. */
export function readHelperNumber(text: string): number | null {
  const t = text.trim().replace(',', '.').replace('−', '-');
  if (!/^-?(?:\d+(?:\.\d*)?|\.\d+)$/.test(t)) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

const show = (n: number) => String(Math.round(n * 1e6) / 1e6);

const BLANK: Omit<HelperDraft, 'kind' | 'helper' | 'name'> = {
  wordChosen: false,
  revision: null,
  initial: '',
  min: '0',
  max: '100',
  step: '1',
  unit: '%',
  options: '',
  presets: [],
  minutes: '5',
  seconds: '0',
  keeps: true,
  blocks: [{ days: ['mon', 'tue', 'wed', 'thu', 'fri'], from: '07:00', to: '08:30' }],
  op: 'mean',
  inputs: ['', ''],
  atLeast: '1',
  staleMinutes: '15',
  above: '',
  below: '',
};

/** A new helper's form: nothing named yet, sensible limits for each kind. */
export function newHelperDraft(kind: HelperKind = 'toggle'): HelperDraft {
  return {
    ...BLANK,
    kind,
    helper: '',
    name: '',
    initial: kind === 'toggle' ? 'keep' : '',
    blocks: BLANK.blocks.map((b) => ({ ...b, days: [...b.days] })),
    inputs: [...BLANK.inputs],
  };
}

/** A saved helper's form, to edit it. */
export function helperDraftOf(row: HelperRow): HelperDraft {
  const d: HelperDraft = { ...newHelperDraft(row.spec.kind), helper: row.helper, wordChosen: true };
  d.revision = row.revision;
  d.name = row.name;
  const spec = row.spec;
  switch (spec.kind) {
    case 'toggle':
      d.initial = spec.initial === null ? 'keep' : spec.initial ? 'on' : 'off';
      break;
    case 'number':
      d.min = show(spec.range.min);
      d.max = show(spec.range.max);
      d.step = show(spec.range.step);
      d.unit = spec.range.unit;
      d.initial = spec.initial === null ? '' : show(spec.initial);
      break;
    case 'choice':
      d.options = spec.options.join(', ');
      d.initial = spec.initial ?? '';
      break;
    case 'text':
      d.presets = spec.presets.map((p) => ({ word: p.word, text: p.text }));
      break;
    case 'timer':
      d.minutes = String(Math.floor(spec.seconds / 60));
      d.seconds = String(spec.seconds % 60);
      d.keeps = spec.keepsAcrossRestart;
      break;
    case 'schedule':
      d.blocks = spec.blocks.map((b) => ({ days: [...b.days], from: b.from, to: b.to }));
      break;
    case 'derived': {
      const of = spec.of;
      d.op = of.op;
      d.staleMinutes = show(of.staleAfter / 60);
      if (of.op === 'threshold') {
        d.inputs = [of.input];
        d.above = show(of.above);
        d.below = show(of.below);
      } else {
        d.inputs = [...of.inputs];
        d.atLeast = String(of.atLeast);
        if (of.op === 'min' || of.op === 'max' || of.op === 'mean' || of.op === 'sum') d.unit = of.unit;
      }
      break;
    }
  }
  return d;
}

/** The form with a new name; a new helper's word follows the name until the person changes it. */
export function helperDraftNamed(draft: HelperDraft, name: string, taken: readonly string[]): HelperDraft {
  const follows = draft.revision === null && !draft.wordChosen;
  return { ...draft, name, helper: follows ? (name.trim() ? helperWordFor(name, taken) : '') : draft.helper };
}

/** The form with another kind: a threshold reads one value, the others two or more. */
export function helperDraftKind(draft: HelperDraft, kind: HelperKind): HelperDraft {
  if (draft.revision !== null) return draft;
  const fresh = newHelperDraft(kind);
  return { ...draft, kind, initial: fresh.initial };
}

/** The form with another operator, keeping the values chosen where they still fit. */
export function helperDraftOp(draft: HelperDraft, op: HelperDerivedOp): HelperDraft {
  const inputs =
    op === 'threshold'
      ? [draft.inputs.find(Boolean) ?? '']
      : draft.inputs.length >= 2
        ? draft.inputs
        : [...draft.inputs, ''].slice(0, 2);
  const kept =
    helperDerivedInputReads(op) === helperDerivedInputReads(draft.op) ? inputs : inputs.map(() => '');
  return { ...draft, op, inputs: kept };
}

function minutesSeconds(minutes: string, seconds: string): number | null {
  const m = minutes.trim() === '' ? 0 : readHelperNumber(minutes);
  const s = seconds.trim() === '' ? 0 : readHelperNumber(seconds);
  if (m === null || s === null || !Number.isInteger(m) || !Number.isInteger(s) || m < 0 || s < 0) return null;
  return m * 60 + s;
}

const fitsStep = (value: number, min: number, step: number) => {
  const steps = (value - min) / step;
  return Math.abs(steps - Math.round(steps)) < 1e-9;
};

/**
 * The helper the form describes, as the Home box takes it, or why it can't be one yet: each problem names the field
 * to fix. `taken` are the other helpers' words, which a new one must not reuse.
 */
export function helperDraftSpec(
  draft: HelperDraft,
  taken: readonly string[] = [],
):
  | { ok: true; helper: string; name: string; spec: HelperSpec }
  | { ok: false; problems: HelperDraftProblem[] } {
  const problems = new Set<HelperDraftProblem>();
  const name = draft.name.trim();
  if (!name || name.length > 80) problems.add('name');
  if (!ValueWord.safeParse(draft.helper).success) problems.add('word');
  else if (draft.revision === null && taken.includes(draft.helper)) problems.add('wordTaken');
  let spec: unknown = null;
  switch (draft.kind) {
    case 'toggle':
      spec = {
        kind: 'toggle',
        initial: draft.initial === 'on' ? true : draft.initial === 'off' ? false : null,
      };
      break;
    case 'number': {
      const min = readHelperNumber(draft.min);
      const max = readHelperNumber(draft.max);
      const step = readHelperNumber(draft.step);
      if (min === null || max === null || step === null || !(min < max) || !(step > 0) || step > max - min)
        problems.add('range');
      const initial = draft.initial.trim() === '' ? null : readHelperNumber(draft.initial);
      if (
        draft.initial.trim() !== '' &&
        (initial === null ||
          min === null ||
          max === null ||
          initial < min ||
          initial > max ||
          (step !== null && step > 0 && !fitsStep(initial, min, step)))
      )
        problems.add('initial');
      spec = { kind: 'number', range: { min, max, step, unit: draft.unit }, initial };
      break;
    }
    case 'choice': {
      const options = helperChoiceWords(draft.options);
      if (options.length < 2 || options.length > 16) problems.add('options');
      const initial = draft.initial ? draft.initial : null;
      if (initial !== null && !options.includes(initial)) problems.add('initial');
      spec = { kind: 'choice', options, initial };
      break;
    }
    case 'text': {
      const presets = draft.presets.map((p) => {
        const text = p.text.trim();
        return { word: p.word ?? helperStateWord(text), text };
      });
      const words = presets.map((p) => p.word);
      if (
        presets.length > 16 ||
        presets.some(
          (p) =>
            !HelperText.safeParse(p.text).success ||
            !StateWord.safeParse(p.word).success ||
            p.word === 'empty' ||
            p.word === 'custom',
        ) ||
        new Set(words).size !== words.length
      )
        problems.add('presets');
      spec = { kind: 'text', presets };
      break;
    }
    case 'timer': {
      const seconds = minutesSeconds(draft.minutes, draft.seconds);
      if (seconds === null || seconds < 1 || seconds > 86_400) problems.add('seconds');
      spec = { kind: 'timer', seconds, keepsAcrossRestart: draft.keeps };
      break;
    }
    case 'schedule': {
      const ok =
        draft.blocks.length >= 1 &&
        draft.blocks.length <= 28 &&
        draft.blocks.every(
          (b) =>
            b.days.length > 0 &&
            /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(b.from) &&
            /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(b.to) &&
            b.from !== b.to,
        );
      if (!ok) problems.add('blocks');
      // Days in the week's order, so the same schedule always reads the same.
      const blocks = draft.blocks.map((b) => ({
        days: HELPER_WEEK.filter((d) => b.days.includes(d)),
        from: b.from,
        to: b.to,
      }));
      spec = { kind: 'schedule', blocks };
      break;
    }
    case 'derived': {
      const stale = readHelperNumber(draft.staleMinutes);
      const staleAfter = stale === null ? null : Math.round(stale * 60);
      if (staleAfter === null || staleAfter < 60 || staleAfter > 86_400) problems.add('stale');
      if (draft.op === 'threshold') {
        const input = draft.inputs[0] ?? '';
        if (!input) problems.add('input');
        const above = readHelperNumber(draft.above);
        const below = readHelperNumber(draft.below);
        if (above === null || below === null || below > above) problems.add('threshold');
        spec = { kind: 'derived', of: { op: 'threshold', input, above, below, staleAfter } };
      } else {
        const inputs = draft.inputs.filter(Boolean);
        if (inputs.length < 2 || inputs.length > 16 || new Set(inputs).size !== inputs.length)
          problems.add('inputs');
        const atLeast = readHelperNumber(draft.atLeast);
        if (
          atLeast === null ||
          !Number.isInteger(atLeast) ||
          atLeast < 1 ||
          atLeast > Math.max(1, inputs.length)
        )
          problems.add('atLeast');
        const numeric = helperDerivedInputReads(draft.op) === 'number';
        spec = {
          kind: 'derived',
          of: { op: draft.op, inputs, ...(numeric ? { unit: draft.unit } : {}), atLeast, staleAfter },
        };
      }
      break;
    }
  }
  if (problems.size) return { ok: false, problems: [...problems] };
  const read = HelperSpec.safeParse(spec);
  if (!read.success) return { ok: false, problems: ['invalid'] };
  return { ok: true, helper: draft.helper, name, spec: read.data };
}

/** A problem of the form in words. */
export function helperDraftProblemText(problem: HelperDraftProblem, w: HomeWorkshopHelpersWords): string {
  return w.form.problems[problem];
}

/* What a helper reads now ---------------------------------------------------------------------------------------- */

/** A length in hours, minutes and seconds as a timer says it: `4:59`, `1:02:03`. */
export function helperTimerClock(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const two = (n: number) => String(n).padStart(2, '0');
  return h ? `${h}:${two(m)}:${two(s % 60)}` : `${m}:${two(s % 60)}`;
}

/** Seconds a running timer has left at `now`; null when it has no end. */
export function helperTimerLeft(row: Pick<HelperRow, 'endsAt'>, now: number): number | null {
  if (!row.endsAt) return null;
  return Math.max(0, Math.ceil((Date.parse(row.endsAt) - now) / 1000));
}

function numberText(value: number, unit: string, locale?: string | null): string {
  const n = new Intl.NumberFormat(formatLocaleOf(locale), { maximumFractionDigits: 2 }).format(value);
  return unit === '%' ? `${n}%` : `${n} ${unit}`;
}

/** What the helper reads now, in words. */
export function helperReadingText(
  row: HelperRow,
  w: HomeWorkshopHelpersWords,
  now: number,
  locale?: string | null,
): string {
  const r: Reading | null = row.reading;
  if (row.spec.kind === 'text') return row.text ?? (r ? w.reading.empty : w.reading.unknown);
  if (!r) return w.reading.unknown;
  if (row.spec.kind === 'timer' && r.kind === 'state') {
    if (r.state === 'active') {
      const left = helperTimerLeft(row, now);
      return left === null
        ? w.reading.activeNoEnd
        : fillWords(w.reading.active, { left: helperTimerClock(left) });
    }
    if (r.state === 'idle' || r.state === 'paused' || r.state === 'finished') return w.reading[r.state];
  }
  switch (r.kind) {
    case 'on':
      return r.on ? w.reading.on : w.reading.off;
    case 'open':
      return r.open ? w.reading.open : w.reading.closed;
    case 'number':
      return numberText(r.value, r.unit, locale);
    case 'state':
      return r.state;
    default:
      return w.reading.unknown;
  }
}

/** Short day names, Monday first, in the page's language. */
export function helperWeekdayNames(locale?: string | null): Record<HelperWeekday, string> {
  const loc = formatLocaleOf(locale);
  const out = {} as Record<HelperWeekday, string>;
  // 7 December 2026 is a Monday; noon in UTC is the same day everywhere a home is.
  HELPER_WEEK.forEach((day, n) => {
    out[day] = new Intl.DateTimeFormat(loc, { weekday: 'short', timeZone: 'UTC' }).format(
      new Date(Date.UTC(2026, 11, 7 + n, 12)),
    );
  });
  return out;
}

/** Days as a person says them: runs of three or more joined (`Mon–Fri`), the rest listed. */
export function helperDaysText(days: readonly string[], locale?: string | null): string {
  const names = helperWeekdayNames(locale);
  const idx = HELPER_WEEK.map((d, i) => (days.includes(d) ? i : -1)).filter((i) => i >= 0);
  const parts: string[] = [];
  for (let i = 0; i < idx.length; ) {
    let j = i;
    while (j + 1 < idx.length && (idx[j + 1] ?? -1) === (idx[j] ?? -2) + 1) j++;
    const first = HELPER_WEEK[idx[i] ?? 0] as HelperWeekday;
    const last = HELPER_WEEK[idx[j] ?? 0] as HelperWeekday;
    if (j - i >= 2) parts.push(`${names[first]}–${names[last]}`);
    else for (let k = i; k <= j; k++) parts.push(names[HELPER_WEEK[idx[k] ?? 0] as HelperWeekday]);
    i = j + 1;
  }
  return parts.join(', ');
}

/** How a timer's length reads in a sentence: `5 min`, `1 h 30 min`, `45 s`. */
export function helperLengthText(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  return [h ? `${h} h` : '', m ? `${m} min` : '', s ? `${s} s` : ''].filter(Boolean).join(' ') || '0 s';
}

/** What the helper is, in one line under its name: its limits, choices, length, hours or what it works out. */
export function helperAboutText(
  row: Pick<HelperRow, 'spec'>,
  w: HomeWorkshopHelpersWords,
  valueName: (value: string) => string,
  locale?: string | null,
): string {
  const spec = row.spec;
  const num = (n: number) =>
    new Intl.NumberFormat(formatLocaleOf(locale), { maximumFractionDigits: 4 }).format(n);
  switch (spec.kind) {
    case 'toggle':
      return w.kindAbout.toggle;
    case 'number':
      return fillWords(w.about.number, {
        min: num(spec.range.min),
        max: num(spec.range.max),
        unit: spec.range.unit,
        step: num(spec.range.step),
      });
    case 'choice':
      return fillWords(w.about.choice, { options: spec.options.join(', ') });
    case 'text':
      return spec.presets.length ? w.about.presets(spec.presets.length) : w.about.noPresets;
    case 'timer':
      return fillWords(spec.keepsAcrossRestart ? w.about.timerKeeps : w.about.timer, {
        length: helperLengthText(spec.seconds),
      });
    case 'schedule':
      return fillWords(w.about.schedule, {
        blocks: spec.blocks.map((b) => `${helperDaysText(b.days, locale)} ${b.from}–${b.to}`).join(' · '),
      });
    case 'derived': {
      const of = spec.of;
      const op = w.form.ops[of.op];
      if (of.op === 'threshold')
        return fillWords(w.about.threshold, {
          above: num(of.above),
          below: num(of.below),
          value: valueName(of.input),
        });
      const count = String(of.inputs.length);
      const line = fillWords(
        of.op === 'min' || of.op === 'max' || of.op === 'mean' || of.op === 'sum'
          ? w.about.derived
          : w.about.anyAll,
        { op, count },
      );
      return of.atLeast > 1 ? `${line} · ${fillWords(w.about.atLeast, { count: String(of.atLeast) })}` : line;
    }
  }
}

/** Why a helper can't do all it should now, in words; null when nothing keeps it. */
export function helperProblemText(
  row: Pick<HelperRow, 'problem'>,
  w: HomeWorkshopHelpersWords,
  valueName: (value: string) => string,
): string | null {
  const p = row.problem;
  if (!p) return null;
  if (p.problem === 'stale') return w.problem.stale;
  return fillWords(w.problem[p.problem], { value: valueName(p.value) });
}

/** What a person may do with a helper by hand: switch it, set a number, choose, type, run a timer, or nothing. */
export type HelperHand = 'toggle' | 'number' | 'choice' | 'text' | 'timer' | null;
export function helperHand(row: Pick<HelperRow, 'spec'>): HelperHand {
  const kind = row.spec.kind;
  return kind === 'schedule' || kind === 'derived' ? null : kind;
}

/** A number typed for a number helper, checked against its limits and step; null when it doesn't fit. */
export function helperNumberTo(row: HelperRow, typed: string): HelperSetTo | null {
  if (row.spec.kind !== 'number') return null;
  const value = readHelperNumber(typed);
  const { min, max, step } = row.spec.range;
  if (value === null || value < min || value > max || !fitsStep(value, min, step)) return null;
  return { kind: 'number', value };
}

/** A line typed for a text helper; empty clears it, more than one line or too long doesn't fit. */
export function helperTextTo(typed: string): HelperSetTo | null {
  const text = typed.trim();
  if (!text) return { kind: 'text', text: null };
  return HelperText.safeParse(text).success && text.length <= HELPER_TEXT_MAX ? { kind: 'text', text } : null;
}

/** The timer's buttons for what it reads now. */
export function helperTimerActions(
  row: Pick<HelperRow, 'reading'>,
): ('start' | 'pause' | 'resume' | 'cancel')[] {
  const state = row.reading?.kind === 'state' ? row.reading.state : null;
  if (state === 'active') return ['pause', 'cancel'];
  if (state === 'paused') return ['resume', 'cancel'];
  return ['start'];
}

/** A value a combined value may read: the home's own and other helpers, with how each reads. */
export interface HelperValueChoice {
  id: string;
  name: string;
  reads: Reading['kind'] | null;
}

/** The home's values as the editors offer them (`homeEditorChoices`), named as their pickers name them. */
export function helperValueChoicesOf(
  choices: Pick<HomeEditorChoices, 'rooms'> | null | undefined,
): HelperValueChoice[] {
  const out: HelperValueChoice[] = [];
  for (const room of choices?.rooms ?? [])
    for (const device of room.devices)
      for (const v of device.values)
        out.push({
          id: v.id,
          name: v.name === v.deviceName ? v.name : `${v.deviceName} · ${v.name}`,
          reads: v.reading?.kind ?? (v.range && v.range.kind !== 'colour' ? v.range.kind : null),
        });
  return out;
}

/** Helpers as values others may read, with how they read. */
export function helperValues(rows: readonly HelperRow[]): HelperValueChoice[] {
  return rows.map((r) => ({ id: r.value, name: r.name, reads: helperReadingKind(r.spec) }));
}

/** Values a combined value may read for its operator, never itself. */
export function helperDerivedCandidates(
  values: readonly HelperValueChoice[],
  op: HelperDerivedOp,
  own: string,
): HelperValueChoice[] {
  const reads = helperDerivedInputReads(op);
  return values.filter((v) => v.reads === reads && v.id !== `helper.${own}`);
}

/* Events from outside -------------------------------------------------------------------------------------------- */

/** The owner's choice for one source, as its form holds it. */
export interface SourcePermissionsDraft {
  source: string;
  revision: number;
  rules: string[];
  fields: string[];
}

export function sourcePermissionsDraft(row: EventSourceRow): SourcePermissionsDraft {
  return {
    source: row.source,
    revision: row.revision,
    rules: row.rules.map((r) => r.rule),
    fields: row.fields.filter((f) => f.exposed).map((f) => f.field.field),
  };
}

/** The draft with a rule or field in or out; a rule past the limit isn't added. */
export function toggleSourceRule(draft: SourcePermissionsDraft, rule: string): SourcePermissionsDraft {
  if (draft.rules.includes(rule)) return { ...draft, rules: draft.rules.filter((r) => r !== rule) };
  if (draft.rules.length >= EVENT_SOURCE_RULES_MAX) return draft;
  return { ...draft, rules: [...draft.rules, rule] };
}
export function toggleSourceField(
  draft: SourcePermissionsDraft,
  row: EventSourceRow,
  field: string,
): SourcePermissionsDraft {
  if (!row.fields.some((f) => f.field.field === field)) return draft;
  const fields = draft.fields.includes(field)
    ? draft.fields.filter((f) => f !== field)
    : [...draft.fields, field];
  // In the source's own order, so the same choice always says the same.
  return { ...draft, fields: row.fields.map((f) => f.field.field).filter((f) => fields.includes(f)) };
}

/** Whether the draft differs from what the source has now. */
export function sourcePermissionsChanged(draft: SourcePermissionsDraft, row: EventSourceRow): boolean {
  const now = sourcePermissionsDraft(row);
  const same = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));
  return !same(draft.rules, now.rules) || !same(draft.fields, now.fields);
}

/** A declared payload field in words: its range, on or off, or its words. */
export function payloadFieldText(
  field: PayloadField,
  w: HomeWorkshopHelpersWords,
  locale?: string | null,
): string {
  const num = (n: number) =>
    new Intl.NumberFormat(formatLocaleOf(locale), { maximumFractionDigits: 4 }).format(n);
  switch (field.type) {
    case 'number':
      return fillWords(w.sources.fieldNumber, { min: num(field.min), max: num(field.max), unit: field.unit });
    case 'switch':
      return w.sources.fieldSwitch;
    case 'choice':
      return fillWords(w.sources.fieldChoice, { options: field.options.join(', ') });
  }
}

/**
 * When a source last brought an event: the time today, else the day. The clock is the one the runs on the same tab
 * use (24 hours, in the Home box's time zone when it is known), so an event and the run it started read alike.
 */
export function sourceLastText(
  row: Pick<EventSourceRow, 'last'>,
  w: HomeWorkshopHelpersWords,
  now: number,
  locale?: string | null,
  timeZone?: string,
): string {
  if (!row.last) return w.sources.never;
  const at = new Date(row.last);
  const o = { locale, ...(timeZone ? { timeZone } : {}) };
  return homeDayKey(at, o) === homeDayKey(new Date(now), o)
    ? fillWords(w.sources.last, { time: homeClock(at, o) })
    : fillWords(w.sources.lastDay, {
        date: new Intl.DateTimeFormat(formatLocaleOf(locale), {
          day: 'numeric',
          month: 'long',
          ...(timeZone ? { timeZone } : {}),
        }).format(at),
      });
}

/** A clock time as the undo line says it, as the runs say theirs. */
export function workshopHelpersClock(iso: string, locale?: string | null, timeZone?: string): string {
  return homeClock(iso, { locale, ...(timeZone ? { timeZone } : {}) });
}
