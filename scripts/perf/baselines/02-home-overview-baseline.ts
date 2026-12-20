/**
 * Frozen pre-optimization Path 02 baseline (exact behavior at commit `d2a0de3b8f`, before
 * indexed phrasebook + byte-bounded GDPR-cleared phrase memo (`2b`) and single-flight
 * validated `(outputJson, etag)` `ReadMemoCache` + wire splicing (`2c`)).
 */
import { createHash, randomBytes } from 'node:crypto';
import { formatLocaleNumber, type MessageValue } from '@whombat/core/i18n';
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
import { canonicalInputKey } from '../../../apps/server/src/managed/read-cache.ts';
import type { SessionPrincipal } from '../../../apps/server/src/managed/trust.ts';
import type { RealtimeBus } from '../../../apps/server/src/realtime/bus.ts';

/* Frozen linear phrasebook (`apps/server/src/i18n/phrases.ts` before 2a/2b) ---------------------- */

interface BaselinePattern {
  key: ServerMessageKey;
  re: RegExp;
  names: string[];
  weight: number;
  counted: boolean;
  guarded: Set<string>;
}

interface BaselineBook {
  exact: Map<string, ServerMessageKey>;
  patterns: BaselinePattern[];
}

const PHRASE_PREFIXES = ['phrase.', 'things.page.'];
const SLOT = /\{(\w+)\}/g;
const HAS_SLOT = /\{\w+\}/;

let baselineBook: BaselineBook | null = null;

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

function compileBaseline(key: ServerMessageKey, template: string, counted: boolean): BaselinePattern | null {
  const names: string[] = [];
  let source = '';
  let last = 0;
  let weight = 0;
  for (const m of template.matchAll(SLOT)) {
    const literal = template.slice(last, m.index);
    source += escapeRegExp(literal);
    weight += literal.length;
    const name = m[1] ?? '';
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
  return { key, re: new RegExp(`^${source}$`, 's'), names, weight, counted, guarded };
}

function getBaselineBook(): BaselineBook {
  if (baselineBook) return baselineBook;
  const exact = new Map<string, ServerMessageKey>();
  const patterns: BaselinePattern[] = [];
  for (const [key, value] of Object.entries(EN) as [ServerMessageKey, MessageValue][]) {
    if (!PHRASE_PREFIXES.some((prefix) => key.startsWith(prefix))) continue;
    const counted = typeof value !== 'string';
    for (const form of formsOf(value)) {
      if (!HAS_SLOT.test(form)) {
        if (!exact.has(form)) exact.set(form, key);
      } else {
        const p = compileBaseline(key, form, counted);
        if (p) patterns.push(p);
      }
    }
  }
  patterns.sort((a, b) => b.weight - a.weight);
  baselineBook = { exact, patterns };
  return baselineBook;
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

function wholeBaseline(text: string, locale: string, button: boolean): string | null {
  const tr = serverTranslator(locale);
  const key = getBaselineBook().exact.get(text) ?? null;
  if (key && !(BUTTON_ONLY.has(key) && !button)) return tr.t(key);
  for (const p of getBaselineBook().patterns) {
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
        vars[name] = wholeBaseline(value, locale, false) ?? value;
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

export function localizePhraseBaseline(
  text: string,
  locale: string | null | undefined,
  options: PhraseOptions = {},
): string {
  if (!text || isEnglish(locale)) return text;
  const button = options.button === true;
  const own = wholeBaseline(text, locale ?? '', button);
  if (own !== null) return own;
  if (text.includes(' · ')) {
    const parts = text.split(' · ');
    let changed = false;
    const said = parts.map((part) => {
      const found = wholeBaseline(part, locale ?? '', false);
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
        const found = wholeBaseline(s, locale ?? '', false);
        if (found === null) return s;
        changed = true;
        return found;
      });
      if (changed) return said.join(' ');
    }
  }
  return text;
}

const MACHINE_FIELDS = keepFields();
const FIELD_MAX: Readonly<Record<string, number>> = {
  label: 30,
  button: 30,
  title: 60,
  detail: 200,
  body: 300,
  sub: 80,
  note: 40,
  noteEnd: 60,
  right: 40,
  rest: 40,
  latest: 40,
  text: 120,
  alt: 120,
  value: 20,
  state: 60,
  short: 60,
  help: 200,
  hint: 200,
  reason: 160,
  line: 160,
  words: 60,
  empty: 120,
  caption: 120,
  question: 300,
  questions: 200,
  suggestions: 60,
  labels: 12,
  summary: 240,
  plan: 120,
  fix: 32,
  meta: 120,
};
const BUTTON_HOLDERS = new Set(['actions', 'buttons', 'toggle', 'link', 'links', 'open', 'confirm']);
const NO_FIELDS: ReadonlySet<string> = new Set();
const TITLE: ReadonlySet<string> = new Set(['title']);
const LABEL: ReadonlySet<string> = new Set(['label']);

interface Where {
  sends: boolean;
  button: boolean;
  panel: string | null;
  firstColumn: string | null;
}

const OUTSIDE: Where = { sends: false, button: false, panel: null, firstColumn: null };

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

export function localizeTreeBaseline<T>(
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
      const said = localizePhraseBaseline(value, locale, { button: where.button });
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

/* Frozen ReadMemoCache without single-flight or outputJson splicing (`read-cache.ts` before 2c) -- */

function computeEtagBaseline(output: unknown): { etag: string; bytes: number } {
  let rawSerialized: string;
  try {
    rawSerialized = JSON.stringify(output ?? null);
  } catch {
    return { etag: `r1:${randomBytes(8).toString('hex')}`, bytes: 0 };
  }
  const bytes = Buffer.byteLength(rawSerialized, 'utf8');
  let target = output ?? null;
  let hashSource = rawSerialized;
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
      target = stable;
      hashSource = JSON.stringify(target);
    }
  }
  const hash = createHash('sha256').update(hashSource).digest('hex').slice(0, 16);
  return { etag: `r1:${hash}`, bytes };
}

interface BaselineMemoEntry {
  output: unknown;
  etag: string;
  busRev: number;
  expiresAt: number;
  bytes: number;
}

function viewerKeyBaseline(principal: SessionPrincipal): string {
  const accountId = principal.account?.id ?? `peer:${principal.peerId}`;
  const member = principal.member
    ? `m:${principal.member.admin ? 1 : 0}:${principal.member.burrowId}:${principal.member.principalId}`
    : 'o';
  const assistant = principal.assistant ? `a:${principal.assistant.agentId}` : '';
  return `${accountId}|g${principal.authzGeneration}|${member}|${assistant}|p${principal.protocolMinor ?? 0}`;
}

/** Exact pre-optimization `ReadMemoCache` (no single-flight, no `outputJson` wire splice). */
export class ReadMemoCacheBaseline {
  private readonly entries = new Map<string, BaselineMemoEntry>();
  private totalBytes = 0;
  private readonly off: (() => void)[] = [];

  constructor(
    private readonly bus: RealtimeBus,
    private readonly options: { ttlMs?: number; maxEntries?: number; maxBytes?: number } = {},
  ) {
    this.off.push(this.bus.onControl(() => this.clear()));
    this.off.push(this.bus.onErase(() => this.clear()));
  }

  close(): void {
    for (const off of this.off.splice(0)) off();
    this.clear();
  }

  key(principal: SessionPrincipal, op: string, input: unknown, locale: string): string {
    return `${viewerKeyBaseline(principal)}|${locale}|${op}|${canonicalInputKey(input)}`;
  }

  get(key: string, nowMs = Date.now()): { output: unknown; etag: string; bytes: number } | null {
    const entry = this.entries.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= nowMs || entry.busRev !== this.bus.globalRevision()) {
      this.entries.delete(key);
      this.totalBytes = Math.max(0, this.totalBytes - entry.bytes);
      return null;
    }
    this.entries.delete(key);
    this.entries.set(key, entry);
    return { output: entry.output, etag: entry.etag, bytes: entry.bytes };
  }

  set(key: string, output: unknown, busRev: number, nowMs = Date.now()): { etag: string; bytes: number } {
    const { etag, bytes } = computeEtagBaseline(output);
    const maxBytes = this.options.maxBytes ?? 8 * 1024 * 1024;
    const maxEntries = this.options.maxEntries ?? 128;
    const ttlMs = this.options.ttlMs ?? 15_000;
    if (busRev !== this.bus.globalRevision() || bytes > Math.min(maxBytes, 1024 * 1024))
      return { etag, bytes };
    const prev = this.entries.get(key);
    if (prev) {
      this.totalBytes = Math.max(0, this.totalBytes - prev.bytes);
      this.entries.delete(key);
    }
    while ((this.entries.size >= maxEntries || this.totalBytes + bytes > maxBytes) && this.entries.size > 0) {
      const oldestKey = this.entries.keys().next().value as string;
      const oldest = this.entries.get(oldestKey);
      if (oldest) this.totalBytes = Math.max(0, this.totalBytes - oldest.bytes);
      this.entries.delete(oldestKey);
    }
    this.entries.set(key, { output, etag, busRev, expiresAt: nowMs + ttlMs, bytes });
    this.totalBytes += bytes;
    return { etag, bytes };
  }

  clear(): void {
    this.entries.clear();
    this.totalBytes = 0;
  }
}
