/**
 * Prototypes for the `home.overview` path: a compiled phrasebook index (2a), a byte-bounded phrase memo stacked on it
 * (2b) and a single-flight shared read cache that keeps `(outputJson, etag)` and splices each request's own id (2c).
 *
 * 2a and 2b are exact: they return the same string as the server's `localizePhrase` / `localizeTree` for every input
 * (`tests/02-localize.test.ts` proves it across the whole catalog). The phrasebook is rebuilt here the same way the
 * server builds it (same catalog order, same slot shapes, same stable weight sort); only the search over it changes.
 */

import { createHash } from 'node:crypto';
import { SESSION_MAX_DECOMPRESSED_CONTROL_BYTES } from '@whombat/protocol';
import { encodeSessionMessage, RequestId, SessionEncodeError } from '@whombat/protocol/session';
import {
  EN,
  isEnglish,
  type ServerMessageKey,
  serverTranslator,
} from '../../../apps/server/src/i18n/catalog.ts';
import {
  keepFields,
  type LocalizeTreeOptions,
  type PhraseOptions,
} from '../../../apps/server/src/i18n/phrases.ts';
import { ETAG_MIN_BYTES } from '../../../apps/server/src/managed/read-cache.ts';
import { compressControlPayload } from '../../../apps/server/src/managed/wire-compression.ts';
import { formatLocaleNumber, type MessageValue } from '../../../packages/core/src/i18n/index.ts';
import type { SeededRng } from '../lib/prng.ts';

/* The phrasebook, rebuilt with an index (2a) ------------------------------------------------------------------- */

const PHRASE_PREFIXES = ['phrase.', 'things.page.'];
const SLOT = /\{(\w+)\}/g;
const HAS_SLOT = /\{\w+\}/;
const NUMBER = '(\\d+(?:,\\d{3})*(?:\\.\\d+)?)';
const SIZE = '(\\d+(?:,\\d{3})*(?:\\.\\d+)?(?:\\s?(?:[KMGTPE]i?B|B|bytes?))?)';
const PCT = '(\\d+(?:[.,]\\d+)?\\s?%)';
const TIME = '(\\d{1,2}[:.]\\d{2}(?:\\s?[aApP][mM])?)';
const UNIT = '(?:ms|s|secs?|seconds?|min|mins|minutes?|h|hrs?|hours?|d|days?|w|wks?|weeks?|months?|years?)';
const DURATION = `(\\d+(?:[.,]\\d+)?\\s?${UNIT}(?:\\s\\d+(?:[.,]\\d+)?\\s?${UNIT})?)`;
const AMOUNT = '(\\d+(?:,\\d{3})*(?:\\.\\d+)?(?:\\s?[^\\s\\d]\\S*)?)';
const COUNT_SLOTS = new Set(['n', 'count', 'days', 'hours', 'minutes', 'seconds']);
const SIZE_SLOTS = new Set(['size', 'used', 'total']);
const SLOT_SHAPES: Readonly<Record<string, string>> = {
  ...Object.fromEntries([...COUNT_SLOTS].map((name) => [name, NUMBER])),
  ...Object.fromEntries([...SIZE_SLOTS].map((name) => [name, SIZE])),
  pct: PCT,
  time: TIME,
  duration: DURATION,
  range: DURATION,
  value: AMOUNT,
};
const SAID_AGAIN_SLOTS = new Set(['duration', 'range', 'value', 'what']);
const BUTTON_ONLY = new Set<ServerMessageKey>(['phrase.open']);

const looksLikeName = (captured: string): boolean =>
  /[A-Za-z]/.test(captured) && captured.split(/\s+/).every((word) => /[^a-z'’,-]/.test(word));

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function formsOf(value: MessageValue): string[] {
  if (typeof value === 'string') return [value];
  return [...new Set(Object.values(value).filter((v): v is string => typeof v === 'string'))];
}

interface IndexedPattern {
  key: ServerMessageKey;
  re: RegExp;
  names: string[];
  weight: number;
  counted: boolean;
  guarded: Set<string>;
  /** Fixed text before the first slot ('' when the template starts with a slot). */
  prefix: string;
  /** Fixed text after the last slot. */
  suffix: string;
  /** Fixed texts between slots (each must appear in a match). */
  inner: string[];
  /** The shortest string the pattern can match: its fixed characters and one per slot. */
  minLen: number;
  /** Starts with a slot whose shape begins with a digit: only text starting with a digit can match. */
  digitLed: boolean;
}

interface IndexedBook {
  exact: Map<string, ServerMessageKey>;
  /** Every pattern in the server's order (weight descending, catalog order on ties). */
  patterns: IndexedPattern[];
  /** By the text's first character: the patterns that may match it, still in the server's order. */
  byFirst: Map<string, IndexedPattern[]>;
  /** Text whose first character starts no template: only templates that start with a free slot. */
  openFree: IndexedPattern[];
}

function compileIndexed(key: ServerMessageKey, template: string, counted: boolean): IndexedPattern | null {
  const names: string[] = [];
  const literals: string[] = [];
  let source = '';
  let last = 0;
  let weight = 0;
  let slots = 0;
  let firstName: string | null = null;
  for (const m of template.matchAll(SLOT)) {
    const literal = template.slice(last, m.index);
    literals.push(literal);
    source += escapeRegExp(literal);
    weight += literal.length;
    const name = m[1] ?? '';
    if (firstName === null) firstName = name;
    slots += 1;
    const seen = names.indexOf(name);
    if (seen >= 0) source += `\\${seen + 1}`;
    else {
      names.push(name);
      source += SLOT_SHAPES[name] ?? '(.+?)';
    }
    last = (m.index ?? 0) + m[0].length;
  }
  const tail = template.slice(last);
  source += escapeRegExp(tail);
  weight += tail.length;
  if (names.length === 0) return null;
  if (weight < 3 && template !== '{n} h') return null;
  const literal = template.replace(SLOT, ' ').trim();
  const oneSided = template.startsWith('{') || template.endsWith('}');
  const short = literal.split(/\s+/).filter(Boolean).length < 3;
  const guarded = new Set(oneSided && short ? names.filter((name) => !SLOT_SHAPES[name]) : []);
  const prefix = literals[0] ?? '';
  return {
    key,
    re: new RegExp(`^${source}$`, 's'),
    names,
    weight,
    counted,
    guarded,
    prefix,
    suffix: tail,
    inner: literals.slice(1).filter((l) => l.length > 0),
    minLen: weight + slots,
    digitLed: prefix === '' && firstName !== null && SLOT_SHAPES[firstName] !== undefined,
  };
}

let indexed: IndexedBook | null = null;

const isDigit = (c: string): boolean => c >= '0' && c <= '9';

/** The phrasebook with its dispatch index; built once, like the server's. */
export function indexedPhrasebook(): IndexedBook {
  if (indexed) return indexed;
  const exact = new Map<string, ServerMessageKey>();
  const patterns: IndexedPattern[] = [];
  for (const [key, value] of Object.entries(EN) as [ServerMessageKey, MessageValue][]) {
    if (!PHRASE_PREFIXES.some((prefix) => key.startsWith(prefix))) continue;
    const counted = typeof value !== 'string';
    for (const form of formsOf(value)) {
      if (!HAS_SLOT.test(form)) {
        if (!exact.has(form)) exact.set(form, key);
      } else {
        const p = compileIndexed(key, form, counted);
        if (p) patterns.push(p);
      }
    }
  }
  // Array sort is stable: equal weights keep catalog order, as the server's do.
  patterns.sort((a, b) => b.weight - a.weight);
  const firsts = new Set<string>('0123456789');
  for (const p of patterns) if (p.prefix) firsts.add(p.prefix[0] as string);
  const byFirst = new Map<string, IndexedPattern[]>();
  for (const c of firsts) {
    byFirst.set(
      c,
      patterns.filter((p) => (p.prefix ? p.prefix[0] === c : !p.digitLed || isDigit(c))),
    );
  }
  const openFree = patterns.filter((p) => !p.prefix && !p.digitLed);
  indexed = { exact, patterns, byFirst, openFree };
  return indexed;
}

function countOf(raw: string): number | null {
  const n = Number(raw.replace(/,(?=\d{3}\b)/g, '').replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

function numberIn(raw: string, locale: string): string {
  const m = /^(\d+(?:,\d{3})*(?:\.\d+)?)(.*)$/s.exec(raw);
  if (!m) return raw;
  const digits = m[1] ?? '';
  const n = countOf(digits);
  if (n === null) return raw;
  const decimals = /\.(\d+)$/.exec(digits)?.[1]?.length ?? 0;
  const said = formatLocaleNumber(n, locale, {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
  return `${said}${m[2] ?? ''}`;
}

function candidates(book: IndexedBook, text: string): IndexedPattern[] {
  const first = text[0];
  if (first === undefined) return book.openFree;
  return book.byFirst.get(first) ?? book.openFree;
}

function wholeIndexed(text: string, locale: string, button: boolean): string | null {
  const book = indexedPhrasebook();
  const tr = serverTranslator(locale);
  const exactKey = book.exact.get(text);
  if (exactKey && !(BUTTON_ONLY.has(exactKey) && !button)) return tr.t(exactKey);
  const len = text.length;
  for (const p of candidates(book, text)) {
    // Cheap literal guards first: each is a condition every match meets, so skipping on them changes no answer.
    if (len < p.minLen) continue;
    if (p.prefix.length > 1 && !text.startsWith(p.prefix)) continue;
    if (p.suffix && !text.endsWith(p.suffix)) continue;
    let inside = true;
    for (const lit of p.inner) {
      if (!text.includes(lit)) {
        inside = false;
        break;
      }
    }
    if (!inside) continue;
    const m = p.re.exec(text);
    if (!m) continue;
    const captured = p.names.map((_, i) => m[i + 1] ?? '');
    if (p.names.some((name, i) => p.guarded.has(name) && !looksLikeName(captured[i] ?? ''))) continue;
    const vars: Record<string, string | number> = {};
    let count: number | undefined;
    let invalidCount = false;
    p.names.forEach((name, i) => {
      const value = captured[i] ?? '';
      if (COUNT_SLOTS.has(name)) {
        const parsed = countOf(value);
        if (parsed === null) {
          invalidCount = true;
          return;
        }
        count = parsed;
        vars[name] = numberIn(value, locale);
      } else if (SIZE_SLOTS.has(name)) {
        vars[name] = numberIn(value, locale);
      } else if (SAID_AGAIN_SLOTS.has(name)) {
        vars[name] = wholeIndexed(value, locale, false) ?? value;
      } else {
        vars[name] = value;
      }
    });
    if (invalidCount) continue;
    if (p.counted && count !== undefined) return tr.tp(p.key, count, vars);
    return tr.t(p.key, vars);
  }
  return null;
}

/** 2a: the server's `localizePhrase`, searching the indexed phrasebook. */
export function localizePhraseIndexed(
  text: string,
  locale: string | null | undefined,
  options: PhraseOptions = {},
): string {
  if (!text || isEnglish(locale)) return text;
  return phraseOf(text, locale ?? '', options.button === true);
}

function phraseOf(text: string, locale: string, button: boolean): string {
  const own = wholeIndexed(text, locale, button);
  if (own !== null) return own;
  if (text.includes(' · ')) {
    const parts = text.split(' · ');
    let changed = false;
    const said = parts.map((part) => {
      const found = wholeIndexed(part, locale, false);
      if (found === null) return part;
      changed = true;
      return found;
    });
    if (changed) return said.join(' · ');
  }
  if (/[.!?]\s/.test(text)) {
    const sentences = text.split(/(?<=[.!?])\s+/);
    if (sentences.length > 1) {
      let changed = false;
      const said = sentences.map((s) => {
        const found = wholeIndexed(s, locale, false);
        if (found === null) return s;
        changed = true;
        return found;
      });
      if (changed) return said.join(' ');
    }
  }
  return text;
}

/* 2b: a byte-bounded phrase memo on top of 2a ------------------------------------------------------------------ */

export interface PhraseMemoOptions {
  /** Total bytes the memo may hold (keys and values at two bytes a character, plus a per-entry overhead). Default 2 MiB. */
  maxBytes?: number;
  /** Longer strings are never kept (they are rarely repeated and may be private text). Default 256. */
  maxTextLength?: number;
  /** Distinct locales kept at once; a new one past this clears the memo. Default 8. */
  maxLocales?: number;
}

const ENTRY_OVERHEAD_BYTES = 64;

/**
 * Remembers what a finished English string said in a locale. The answer is a pure function of (text, locale, button),
 * so a hit is always the server's answer. Bounded by bytes and string length; `clearOnErase` drops everything (a
 * person's erasure may have put their words in here).
 */
export class PhraseMemo {
  readonly maxBytes: number;
  readonly maxTextLength: number;
  readonly maxLocales: number;
  private readonly entries = new Map<string, string>();
  private readonly locales = new Set<string>();
  private bytes = 0;
  hits = 0;
  misses = 0;
  skipped = 0;

  constructor(options: PhraseMemoOptions = {}) {
    this.maxBytes = options.maxBytes ?? 2 * 1024 * 1024;
    this.maxTextLength = options.maxTextLength ?? 256;
    this.maxLocales = options.maxLocales ?? 8;
  }

  private static key(locale: string, button: boolean, text: string): string {
    return `${locale}\u0000${button ? 'b' : 't'}\u0000${text}`;
  }

  private static cost(key: string, value: string): number {
    return (key.length + value.length) * 2 + ENTRY_OVERHEAD_BYTES;
  }

  phrase(text: string, locale: string | null | undefined, options: PhraseOptions = {}): string {
    if (!text || isEnglish(locale)) return text;
    const loc = locale ?? '';
    const button = options.button === true;
    if (text.length > this.maxTextLength) {
      this.skipped += 1;
      return phraseOf(text, loc, button);
    }
    const key = PhraseMemo.key(loc, button, text);
    const hit = this.entries.get(key);
    if (hit !== undefined) {
      this.hits += 1;
      // Most recently used last.
      this.entries.delete(key);
      this.entries.set(key, hit);
      return hit;
    }
    this.misses += 1;
    const said = phraseOf(text, loc, button);
    this.put(loc, key, said);
    return said;
  }

  private put(locale: string, key: string, value: string): void {
    if (!this.locales.has(locale)) {
      if (this.locales.size >= this.maxLocales) this.clearOnErase();
      this.locales.add(locale);
    }
    const cost = PhraseMemo.cost(key, value);
    if (cost > this.maxBytes) return;
    while (this.bytes + cost > this.maxBytes && this.entries.size > 0) {
      const oldest = this.entries.keys().next().value as string;
      this.bytes -= PhraseMemo.cost(oldest, this.entries.get(oldest) ?? '');
      this.entries.delete(oldest);
    }
    this.entries.set(key, value);
    this.bytes += cost;
  }

  /** Drops every remembered string: call on a person's erasure, as the read caches clear on the bus's erase. */
  clearOnErase(): void {
    this.entries.clear();
    this.locales.clear();
    this.bytes = 0;
  }

  /** Whether any remembered key or answer holds `text` (tests: nothing private stays after an erasure). */
  holds(text: string): boolean {
    for (const [k, v] of this.entries) if (k.includes(text) || v.includes(text)) return true;
    return false;
  }

  stats(): {
    entries: number;
    bytes: number;
    hits: number;
    misses: number;
    skipped: number;
    locales: number;
  } {
    return {
      entries: this.entries.size,
      bytes: this.bytes,
      hits: this.hits,
      misses: this.misses,
      skipped: this.skipped,
      locales: this.locales.size,
    };
  }
}

/* The tree walk, with a pluggable phrase function -------------------------------------------------------------- */

type PhraseFn = (text: string, locale: string | null | undefined, options?: PhraseOptions) => string;

const MACHINE_FIELDS = keepFields();

/** The server's field limits (copied: the server keeps them private); the unit test checks the copy still agrees. */
const FIELD_MAX: Readonly<Record<string, number>> = Object.fromEntries(
  (
    'label:30 button:30 title:60 detail:200 body:300 sub:80 note:40 noteEnd:60 right:40 rest:40 latest:40 text:120 ' +
    'alt:120 value:20 state:60 short:60 help:200 hint:200 reason:160 line:160 words:60 empty:120 caption:120 ' +
    'question:300 questions:200 suggestions:60 labels:12 summary:240 plan:120 fix:32 meta:120'
  )
    .split(' ')
    .map((pair) => [pair.split(':')[0], Number(pair.split(':')[1])]),
);

/** Home's own limits (copied from the server, which keeps them private). */
export const HOME_LIMITS_COPY = {
  title: 200,
  body: 600,
  label: 60,
  line: 160,
  reason: 160,
  note: 80,
  text: 500,
} as const;

const BUTTON_HOLDERS = new Set(['actions', 'buttons', 'toggle', 'link', 'links', 'open', 'confirm']);

interface Where {
  sends: boolean;
  button: boolean;
  panel: string | null;
  firstColumn: string | null;
}

const OUTSIDE: Where = { sends: false, button: false, panel: null, firstColumn: null };
const NO_FIELDS: ReadonlySet<string> = new Set();
const TITLE: ReadonlySet<string> = new Set(['title']);
const LABEL: ReadonlySet<string> = new Set(['label']);

function ownNames(obj: Record<string, unknown>, field: string | null, where: Where): ReadonlySet<string> {
  if (field !== 'items') return NO_FIELDS;
  switch (where.panel) {
    case 'gallery':
      return TITLE;
    case 'list':
      return 'actions' in obj || 'image' in obj || 'url' in obj ? TITLE : NO_FIELDS;
    case 'controls':
      return 'groups' in obj ? NO_FIELDS : LABEL;
    case 'bars':
      return obj.person === true || obj.mono === true || 'href' in obj ? LABEL : NO_FIELDS;
    default:
      return NO_FIELDS;
  }
}

function firstColumnOf(obj: Record<string, unknown>): string | null {
  if (obj.kind !== 'table' || !Array.isArray(obj.columns)) return null;
  const first: unknown = obj.columns[0];
  if (first && typeof first === 'object' && typeof (first as { key?: unknown }).key === 'string') {
    return (first as { key: string }).key;
  }
  return null;
}

function fits(
  field: string | null,
  english: string,
  said: string,
  limits: Readonly<Record<string, number>>,
): boolean {
  if (said.length <= english.length) return true;
  const max = field ? (limits[field] ?? FIELD_MAX[field]) : undefined;
  return max === undefined || said.length <= max;
}

function localizeTreeWith<T>(
  phrase: PhraseFn,
  tree: T,
  locale: string | null | undefined,
  options: LocalizeTreeOptions = {},
): T {
  if (isEnglish(locale)) return tree;
  const keep = options.keep ?? MACHINE_FIELDS;
  const limits = options.max ?? {};
  const walk = (value: unknown, field: string | null, where: Where): unknown => {
    if (typeof value === 'string') {
      if (field !== null && keep.has(field)) return value;
      if (field === 'value' && where.sends) return value;
      const said = phrase(value, locale, { button: where.button });
      return fits(field, value, said, limits) ? said : value;
    }
    if (Array.isArray(value)) {
      const inArray = field === 'choices' ? { ...where, sends: true } : where;
      return value.map((v) => walk(v, field, inArray));
    }
    if (value && typeof value === 'object') {
      if (field !== null && keep.has(field)) return value;
      const obj = value as Record<string, unknown>;
      const sends = where.sends || typeof obj.allowed === 'boolean' || 'target' in obj;
      const button =
        where.button ||
        typeof obj.allowed === 'boolean' ||
        (field !== null && BUTTON_HOLDERS.has(field)) ||
        obj.button === true;
      const isPanel = typeof obj.kind === 'string' && typeof obj.id === 'string' && field !== 'items';
      const inside: Where = {
        sends,
        button,
        panel: isPanel ? (obj.kind as string) : where.panel,
        firstColumn: isPanel ? firstColumnOf(obj) : where.firstColumn,
      };
      const names = ownNames(obj, field, where);
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(obj)) {
        if (names.has(k)) {
          out[k] = v;
          continue;
        }
        if (field === 'cells') {
          const cell = v as Record<string, unknown> | null;
          const named = k === where.firstColumn && cell && cell.button !== true && !('action' in cell);
          out[k] = named ? v : walk(v, null, inside);
          continue;
        }
        out[k] = walk(v, k, inside);
      }
      return out;
    }
    return value;
  };
  return walk(tree, null, OUTSIDE) as T;
}

/** 2a: the server's `localizeTree` over the indexed phrasebook. */
export function localizeTreeIndexed<T>(
  tree: T,
  locale: string | null | undefined,
  options?: LocalizeTreeOptions,
): T {
  return localizeTreeWith(localizePhraseIndexed, tree, locale, options);
}

/** 2b: the server's `localizeTree` over the indexed phrasebook with `memo` in front. */
export function localizeTreeMemo<T>(
  memo: PhraseMemo,
  tree: T,
  locale: string | null | undefined,
  options?: LocalizeTreeOptions,
): T {
  return localizeTreeWith((t, l, o) => memo.phrase(t, l, o), tree, locale, options);
}

/* Phrase samples: every template filled, for tests and the rotated pool ---------------------------------------- */

export interface PhraseTemplate {
  key: string;
  template: string;
}

/** Every English form of every phrasebook message, slots or not, in catalog order. */
export function phraseTemplates(): PhraseTemplate[] {
  const out: PhraseTemplate[] = [];
  for (const [key, value] of Object.entries(EN) as [string, MessageValue][]) {
    if (!PHRASE_PREFIXES.some((prefix) => key.startsWith(prefix))) continue;
    for (const form of formsOf(value)) out.push({ key, template: form });
  }
  return out;
}

const COUNT_FILLS = ['0', '1', '2', '7', '12', '40', '1,250', '3.5', '12,000,000', '1.250'];
const SIZE_FILLS = ['1.2 GB', '40', '512 MiB', '3 TB', '900 KB', '1,024 bytes', '7B', '2.50 GiB'];
const PCT_FILLS = ['45%', '3.5 %', '100%', '7,5%', '0%'];
const TIME_FILLS = ['9:05', '10.30 pm', '23:59', '7:00 AM', '18:45'];
const DURATION_FILLS = [
  '3 hours',
  '5 min',
  '2 h 30 min',
  '1 day',
  '45 s',
  '10 minutes',
  '2.5 weeks',
  '1 hour',
];
const VALUE_FILLS = ['40', '1.2 kWh', '21.5 °C', '3', '1,250 W', '7 of 8'];
export const NAME_FILLS = (
  'Plex|nas-01|Living room|Front door|HA|Unraid|living room|lists|home server|Backup 2|node-3|example.com|' +
  "Kitchen light|K8s|the garage|O'Brien's TV"
).split('|');

/** Fills a template's slots with values of the right shape; a repeated slot sometimes gets another value. */
export function fillTemplate(template: string, rng: SeededRng, unique?: string): string {
  const chosen = new Map<string, string>();
  const exact = [...indexedPhrasebook().exact.keys()];
  return template.replace(SLOT, (_m, name: string) => {
    const again = chosen.get(name);
    if (again !== undefined && rng.next() < 0.8) return again;
    let v: string;
    if (COUNT_SLOTS.has(name)) v = rng.pick(COUNT_FILLS);
    else if (SIZE_SLOTS.has(name)) v = rng.pick(SIZE_FILLS);
    else if (name === 'pct') v = rng.pick(PCT_FILLS);
    else if (name === 'time') v = rng.pick(TIME_FILLS);
    else if (name === 'duration' || name === 'range') v = rng.pick(DURATION_FILLS);
    else if (name === 'value') v = rng.pick(VALUE_FILLS);
    else if (name === 'what') v = rng.next() < 0.6 ? rng.pick(exact) : rng.pick(NAME_FILLS);
    else v = rng.pick(NAME_FILLS);
    if (unique !== undefined && !COUNT_SLOTS.has(name) && !SLOT_SHAPES[name]) v = `${v} ${unique}`;
    chosen.set(name, v);
    return v;
  });
}

/** One sample string: a filled template, a split or sentence mix, or words the book doesn't know. */
export function phraseSample(rng: SeededRng, templates: readonly PhraseTemplate[], unique?: string): string {
  const roll = rng.next();
  const one = () => fillTemplate(rng.pick(templates).template, rng, unique);
  if (roll < 0.6) return one();
  if (roll < 0.75) return `${one()} · ${one()}`;
  if (roll < 0.85) return `${one()}. ${one()}`;
  if (roll < 0.95) return `${rng.pick(NAME_FILLS)} reported ${unique ?? rng.int(1, 99)} things to look at`;
  return `${one()}! ${rng.pick(NAME_FILLS)} said so? ${one()}`;
}

/** At least `count` distinct strings (each carrying its own number), for a pool no bounded memo can hold. */
export function rotatedPool(rng: SeededRng, count: number): string[] {
  const templates = phraseTemplates();
  const seen = new Set<string>();
  let i = 0;
  while (seen.size < count) {
    seen.add(phraseSample(rng, templates, `u${i}`));
    i += 1;
  }
  return [...seen];
}

/* 2c: single-flight shared read with cached (outputJson, etag) ------------------------------------------------- */

/** The server's content ETag, worked out from JSON already made (one stringify instead of two). */
export function etagFromJson(output: unknown, rawJson: string): string {
  let hashSource = rawJson;
  const target = output ?? null;
  if (target && typeof target === 'object' && !Array.isArray(target)) {
    const obj = target as Record<string, unknown>;
    const hasTopVolatile = 'generatedAt' in obj || 'asOf' in obj || 'serverTime' in obj;
    const uptime = obj.uptime;
    const hasUptimeFrom =
      uptime !== null && typeof uptime === 'object' && !Array.isArray(uptime) && 'from' in uptime;
    if (hasTopVolatile || hasUptimeFrom) {
      const { generatedAt: _g, asOf: _a, serverTime: _s, ...stable } = obj;
      if (hasUptimeFrom) {
        const { from: _f, ...stableUptime } = uptime as Record<string, unknown>;
        stable.uptime = stableUptime;
      }
      hashSource = JSON.stringify(stable);
    }
  }
  return `r1:${createHash('sha256').update(hashSource).digest('hex').slice(0, 16)}`;
}

export interface SharedRead {
  outputJson: string;
  etag: string;
  bytes: number;
  busRev: number;
}

interface SharedEntry extends SharedRead {
  expiresAt: number;
}

interface BusLike {
  globalRevision(): number;
  onControl?(fn: () => void): () => void;
  onErase?(fn: () => void): () => void;
}

/**
 * One computation per (read key, bus revision): callers that ask while it runs share it, and a caller that gives up
 * (its abort signal) never stops the work for the others. The finished answer is kept as its JSON and ETag only,
 * never as an encoded or compressed message, so each request still gets its own id, its own deflate and the
 * dispatcher's checks. Kept only while the bus revision stays, at most `ttlMs`, and dropped on control and erase.
 */
export class SingleFlightReadCache {
  private readonly inflight = new Map<string, Promise<SharedRead>>();
  private readonly entries = new Map<string, SharedEntry>();
  private totalBytes = 0;
  private readonly off: (() => void)[] = [];
  computes = 0;
  joins = 0;
  hits = 0;

  constructor(
    private readonly bus: BusLike,
    private readonly options: { ttlMs?: number; maxEntries?: number; maxBytes?: number } = {},
  ) {
    if (bus.onControl) this.off.push(bus.onControl(() => this.clear()));
    if (bus.onErase) this.off.push(bus.onErase(() => this.clear()));
  }

  async read(
    memoKey: string,
    compute: () => Promise<unknown>,
    nowMs = Date.now(),
    signal?: AbortSignal,
  ): Promise<SharedRead> {
    const busRev = this.bus.globalRevision();
    const kept = this.entries.get(memoKey);
    if (kept && kept.busRev === busRev && kept.expiresAt > nowMs) {
      this.hits += 1;
      this.entries.delete(memoKey);
      this.entries.set(memoKey, kept);
      return kept;
    }
    const flightKey = `${memoKey}\u0000${busRev}`;
    let flight = this.inflight.get(flightKey);
    if (flight) this.joins += 1;
    else {
      this.computes += 1;
      flight = this.start(memoKey, flightKey, busRev, compute, nowMs);
      this.inflight.set(flightKey, flight);
    }
    if (!signal) return flight;
    if (signal.aborted) throw signal.reason ?? new Error('aborted');
    return await new Promise<SharedRead>((resolve, reject) => {
      const onAbort = () => reject(signal.reason ?? new Error('aborted'));
      signal.addEventListener('abort', onAbort, { once: true });
      (flight as Promise<SharedRead>).then(
        (v) => {
          signal.removeEventListener('abort', onAbort);
          resolve(v);
        },
        (e: unknown) => {
          signal.removeEventListener('abort', onAbort);
          reject(e);
        },
      );
    });
  }

  private async start(
    memoKey: string,
    flightKey: string,
    busRev: number,
    compute: () => Promise<unknown>,
    nowMs: number,
  ): Promise<SharedRead> {
    try {
      const output = await compute();
      const outputJson = JSON.stringify(output ?? null);
      const read: SharedRead = {
        outputJson,
        etag: etagFromJson(output, outputJson),
        bytes: Buffer.byteLength(outputJson, 'utf8'),
        busRev,
      };
      this.keep(memoKey, read, nowMs);
      return read;
    } finally {
      this.inflight.delete(flightKey);
    }
  }

  private keep(memoKey: string, read: SharedRead, nowMs: number): void {
    const maxBytes = this.options.maxBytes ?? 8 * 1024 * 1024;
    const maxEntries = this.options.maxEntries ?? 128;
    if (read.busRev !== this.bus.globalRevision() || read.bytes > Math.min(maxBytes, 1024 * 1024)) return;
    const prev = this.entries.get(memoKey);
    if (prev) {
      this.totalBytes -= prev.bytes;
      this.entries.delete(memoKey);
    }
    while (
      (this.entries.size >= maxEntries || this.totalBytes + read.bytes > maxBytes) &&
      this.entries.size > 0
    ) {
      const oldestKey = this.entries.keys().next().value as string;
      this.totalBytes -= this.entries.get(oldestKey)?.bytes ?? 0;
      this.entries.delete(oldestKey);
    }
    this.entries.set(memoKey, { ...read, expiresAt: nowMs + (this.options.ttlMs ?? 15_000) });
    this.totalBytes += read.bytes;
  }

  clear(): void {
    this.entries.clear();
    this.totalBytes = 0;
  }

  close(): void {
    for (const off of this.off.splice(0)) off();
    this.clear();
  }
}

export interface SplicedResult {
  /** The CONTROL payload: byte-identical to `encodeSessionMessage` of the same result message. */
  payload: Uint8Array;
  /** Its per-request raw DEFLATE (null: send plain). */
  compressed: Uint8Array | null;
  notModified: boolean;
}

const encoder = new TextEncoder();

/**
 * This request's `result` message around the shared JSON: its own id, the ETag when the answer is big enough and the
 * client may use it, `notModified` when the client's ETag is current. Deflated per request (never shared across ids).
 */
export function spliceResult(
  id: string,
  read: SharedRead,
  clientEtag: string | undefined,
  options: { etag?: boolean; deflate?: boolean } = {},
): SplicedResult {
  const ceiling = options.deflate === false ? 65_536 : SESSION_MAX_DECOMPRESSED_CONTROL_BYTES;
  const emitEtag = (options.etag ?? true) && read.bytes >= ETAG_MIN_BYTES;
  if (emitEtag && clientEtag && clientEtag === read.etag) {
    const payload = encodeSessionMessage(
      { t: 'result', id, kind: 'ok', output: null, etag: read.etag, notModified: true },
      ceiling,
    );
    return { payload, compressed: null, notModified: true };
  }
  if (!RequestId.safeParse(id).success) throw new SessionEncodeError('invalid result: id');
  const json = `{"t":"result","id":${JSON.stringify(id)},"kind":"ok","output":${read.outputJson}${
    emitEtag ? `,"etag":${JSON.stringify(read.etag)}` : ''
  }}`;
  const payload = encoder.encode(json);
  if (payload.length > ceiling)
    throw new SessionEncodeError(`control message of ${payload.length} bytes exceeds ${ceiling}`);
  return {
    payload,
    compressed: options.deflate === false ? null : compressControlPayload(payload),
    notModified: false,
  };
}
