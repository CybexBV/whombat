/**
 * Words of the shared packages that are still English-only there, in the page's language. `liveWords` gives back an
 * object of the same shape whose strings are read from the web catalog at the moment they're used (`prefix.path`
 * keys, copied verbatim from the English source), and whose simple templates fill the catalog's `{placeholders}` with
 * their arguments. Anything without a key keeps the source's English. A language change draws the app's screens again
 * (`LanguageBoundary`), so every read picks the new language.
 */
import type { MessageVars } from '@whombat/core/i18n';
import { catalogPartsVersion, englishWords } from './parts';
import {
  currentLocale,
  loadedDutch,
  type WebMessageKey,
  type WebTranslator,
  webTranslator,
} from './provider';

let cached: { tag: string; dutch: boolean; parts: number; tr: WebTranslator } | null = null;

/** The web catalog's translator for the language the page shows now. */
export function liveTranslator(): WebTranslator {
  const tag = currentLocale() ?? 'en-GB';
  const dutch = loadedDutch() !== null;
  const parts = catalogPartsVersion();
  if (!cached || cached.tag !== tag || cached.dutch !== dutch || cached.parts !== parts)
    cached = { tag, dutch, parts, tr: webTranslator(tag) };
  return cached.tr;
}

/** Translates a web catalog key in the page's language now (for code outside components). */
export function liveT(key: WebMessageKey, vars?: MessageVars): string {
  return liveTranslator().t(key, vars);
}

const hasKey = (key: string): key is WebMessageKey => Object.hasOwn(englishWords(), key);

/**
 * The same words, read in the page's language. `params` names each template function's arguments in order, so
 * `(name) => \`Reply to ${name}…\`` reads the key's “Reply to {name}…”.
 */
export function liveWords<T extends object>(
  source: T,
  prefix: string,
  params: Readonly<Record<string, readonly string[]>> = {},
): T {
  const out: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(source)) {
    const key = `${prefix}.${name}`;
    if (typeof value === 'string' && hasKey(key)) {
      Object.defineProperty(out, name, { enumerable: true, get: () => liveTranslator().t(key) });
    } else if (typeof value === 'function' && hasKey(key) && params[key]) {
      const names = params[key];
      out[name] = (...args: unknown[]) => {
        const vars: MessageVars = {};
        names.forEach((n, i) => {
          const arg = args[i];
          vars[n] = typeof arg === 'number' ? arg : String(arg);
        });
        return liveTranslator().t(key, vars);
      };
    } else if (Array.isArray(value)) {
      const nested = liveList(value, key, params);
      Object.defineProperty(out, name, { enumerable: true, get: () => nested });
    } else if (value && typeof value === 'object') {
      const nested = liveWords(value as object, key, params);
      Object.defineProperty(out, name, { enumerable: true, get: () => nested });
    } else {
      out[name] = value;
    }
  }
  return out as T;
}

/** A list of the same words (`prefix.0.title`): its items read in the page's language like `liveWords`' own. */
function liveList(
  source: readonly unknown[],
  prefix: string,
  params: Readonly<Record<string, readonly string[]>>,
): unknown[] {
  const out: unknown[] = [];
  source.forEach((value, i) => {
    const key = `${prefix}.${i}`;
    if (typeof value === 'string' && hasKey(key)) {
      Object.defineProperty(out, i, { enumerable: true, get: () => liveTranslator().t(key) });
    } else if (Array.isArray(value)) out[i] = liveList(value, key, params);
    else if (value && typeof value === 'object') out[i] = liveWords(value as object, key, params);
    else out[i] = value;
  });
  return out;
}

/**
 * The leaves of a `liveWords` table the web catalog doesn't say in the same English (`prefix.path` keys): its tests
 * use it, so a word added to the table can't stay English by accident. `keep` names leaves that stay as they are
 * (a link).
 */
export function liveWordsGaps(
  source: object,
  prefix: string,
  params: Readonly<Record<string, readonly string[]>> = {},
  keep: readonly string[] = [],
): string[] {
  const gaps: string[] = [];
  const visit = (value: unknown, key: string) => {
    if (keep.includes(key)) return;
    if (typeof value === 'string') {
      if (!hasKey(key) || englishWords()[key] !== value) gaps.push(key);
    } else if (typeof value === 'function') {
      // A function that already reads the catalog itself has no key of its own.
      if (hasKey(key) && !params[key]) gaps.push(`${key} (no params)`);
      else if (!hasKey(key) && /['"`]/.test(String(value)) && !/\bliveT\b/.test(String(value)))
        gaps.push(key);
    } else if (Array.isArray(value)) {
      for (const [i, v] of value.entries()) visit(v, `${key}.${i}`);
    } else if (value && typeof value === 'object') {
      for (const [name, v] of Object.entries(value)) visit(v, `${key}.${name}`);
    }
  };
  for (const [name, v] of Object.entries(source)) visit(v, `${prefix}.${name}`);
  return gaps;
}

/**
 * An object whose words are web catalog keys read in the page's language each time they're used, for word tables
 * outside components (`liveText({ title: 'services.title' })`). `extra` adds the table's templates and other values.
 */
export function liveText<K extends string, E extends object = Record<never, never>>(
  keys: Readonly<Record<K, WebMessageKey>>,
  extra?: E,
): Readonly<Record<K, string>> & E {
  const out = {} as Record<K, string> & E;
  for (const [name, key] of Object.entries(keys) as [K, WebMessageKey][]) {
    Object.defineProperty(out, name, { enumerable: true, get: () => liveTranslator().t(key) });
  }
  if (extra) Object.defineProperties(out, Object.getOwnPropertyDescriptors(extra));
  return out;
}
