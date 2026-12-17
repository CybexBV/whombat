/**
 * The web app's words in parts. What every page may show loads with the page (`EN_BOOT`, `en.ts`); Finance's words
 * (`fin.*`), the servers' (`srv.*`) and the owner's Pixel tools' (`px.*`) are chunks of their own, fetched with the screens that show them
 * (`withCatalogParts` around those routes' imports), and their Dutch only while Dutch is shown. A key whose part isn't
 * here yet reads as empty and fetches its part; the provider draws the page again once it's here.
 */
import type { MessageValue } from '@whombat/core/i18n';
import { EAGER_PARTS } from './eagerParts';
import { EN_BOOT, type WebCatalog } from './en';

export type CatalogPart = 'finance' | 'servers' | 'pixel';
type Words = Readonly<Record<string, MessageValue>>;

const PARTS: Record<CatalogPart, { prefix: string; en: () => Promise<Words>; nl: () => Promise<Words> }> = {
  finance: {
    prefix: 'fin.',
    en: () => import('./en-finance').then((m) => m.EN_FINANCE),
    nl: () => import('./nl-finance').then((m) => m.NL_FINANCE),
  },
  servers: {
    prefix: 'srv.',
    en: () => import('./en-servers').then((m) => m.EN_SERVERS),
    nl: () => import('./nl-servers').then((m) => m.NL_SERVERS),
  },
  pixel: {
    prefix: 'px.',
    en: () => import('./en-pixel').then((m) => m.EN_PIXEL),
    nl: () => import('./nl-pixel').then((m) => m.NL_PIXEL),
  },
};

const NAMES = Object.keys(PARTS) as CatalogPart[];

type Language = 'en' | 'nl';
const loaded: Record<Language, Partial<Record<CatalogPart, Words>>> = { en: {}, nl: {} };
const wantedParts = new Set<CatalogPart>();
const loading = new Map<string, Promise<void>>();
const listeners = new Set<() => void>();
let dutchWanted = false;
let version = 0;
let english: Words = EN_BOOT;
let dutch: Words = {};

function changed() {
  version += 1;
  english = Object.assign({}, EN_BOOT, ...NAMES.map((p) => loaded.en[p] ?? {}));
  dutch = Object.assign({}, ...NAMES.map((p) => loaded.nl[p] ?? {}));
  for (const listener of listeners) listener();
}

function loadOne(language: Language, part: CatalogPart): Promise<void> {
  if (loaded[language][part]) return Promise.resolve();
  const id = `${language}:${part}`;
  let pending = loading.get(id);
  if (!pending) {
    pending = PARTS[part][language]().then(
      (words) => {
        loaded[language][part] = words;
        loading.delete(id);
        changed();
      },
      (err: unknown) => {
        loading.delete(id);
        throw err;
      },
    );
    loading.set(id, pending);
  }
  return pending;
}

/** Fetches a part's words (and its Dutch while Dutch is shown); later calls share the first fetch. */
export function loadCatalogPart(part: CatalogPart): Promise<void> {
  wantedParts.add(part);
  return Promise.all([loadOne('en', part), dutchWanted ? loadOne('nl', part) : undefined]).then(
    () => undefined,
  );
}

/** Fetches several parts' words. */
export function loadCatalogParts(parts: readonly CatalogPart[]): Promise<void> {
  return Promise.all(parts.map(loadCatalogPart)).then(() => undefined);
}

/** A screen's import that also brings the words it shows, so the screen never draws before them. */
export function withCatalogParts<T>(parts: readonly CatalogPart[], load: () => Promise<T>): () => Promise<T> {
  return () => Promise.all([load(), loadCatalogParts(parts)]).then(([module]) => module);
}

/** Dutch is shown: fetches the Dutch of every part loaded or requested so far, and of every part fetched from now on. */
export function loadDutchParts(): Promise<void> {
  dutchWanted = true;
  return Promise.all(
    NAMES.filter((p) => loaded.en[p] || wantedParts.has(p)).map((p) => loadOne('nl', p)),
  ).then(() => undefined);
}

/** The part a key belongs to, by its prefix; null for the page's own words. */
export function partOfKey(key: string): CatalogPart | null {
  return NAMES.find((p) => key.startsWith(PARTS[p].prefix)) ?? null;
}

/** The English words here now: the page's own and every part fetched. */
export function englishWords(): WebCatalog {
  return english as WebCatalog;
}

/** The Dutch words of the parts fetched (the page's own Dutch is `nl.ts`). */
export function dutchPartWords(): Words {
  return dutch;
}

/** Counts up each time a part arrives, so translators made before it are made again. */
export function catalogPartsVersion(): number {
  return version;
}

/** Calls `listener` each time a part arrives; returns the unsubscribe. */
export function onCatalogPart(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

// Tests have every part from the start (`eagerParts.ts`); pages built by Vite get null there.
if (EAGER_PARTS) {
  Object.assign(loaded.en, EAGER_PARTS.en);
  Object.assign(loaded.nl, EAGER_PARTS.nl);
  changed();
}
