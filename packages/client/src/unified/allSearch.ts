/**
 * Search across All Whombats (docs/decisions/multi-box.md), on the web and the phone: each Whombat's own search of its
 * chats, and the servers and connections each one knows, put together with every result tagged by its Whombat. Chats
 * go newest first, since one Whombat's scores mean nothing beside another's; things keep the Whombats' order. Asking
 * an assistant stays with one Whombat the person picks. Home pages are matched locally and only open in Home.
 */
import type { BurrowAccent, SearchResult } from '@whombat/core';
import { homeBoxAppWords } from '../homeBoxApp/words';
import { clientTree } from '../i18n/catalog';
import { HOME_BOX_WORDS } from '../i18n/messages/homeBox';
import { unifiedWords } from './words';

/** The phone has only links. A browser can also have rooms from an already open Home session. */
export interface SearchHome {
  box: string;
  name: string;
  rooms?: readonly { id: string; name: string; floor: string }[];
}

export interface SearchSource {
  key: string | null;
  kind: 'all' | 'whombat' | 'home';
  device?: string;
  name: string;
  label: string;
  accent?: BurrowAccent | null;
}

/**
 * Scope the readers themselves, as well as their results and Ask. Only an explicit All searches everywhere.
 * A box that disconnects or loses access can't redirect the person's words to another one.
 */
export function allSearchScope(input: {
  source: string | null;
  whombats: readonly { device: string; name: string; accent: BurrowAccent | null }[];
  homes: readonly SearchHome[];
  locale?: string | null;
}) {
  const { source, whombats, homes } = input;
  const w = unifiedWords(input.locale).switcher;
  const filters: SearchSource[] = [{ key: null, kind: 'all', name: w.searchAll, label: w.searchAll }];
  const devices: string[] = [];
  const local: SearchHome[] = [];
  for (const { device, name, accent } of whombats) {
    const key = `whombat:${device}`;
    filters.push({ key, kind: 'whombat', device, name, label: w.searchWhombat(name), accent });
    if (source === null || source === key) devices.push(device);
  }
  for (const home of homes) {
    const key = `home:${home.box}`;
    filters.push({ key, kind: 'home', name: home.name, label: w.searchHome(home.name) });
    if (source === null || source === key) local.push(home);
  }
  const selected = filters.find((f) => f.key === source);
  const intro = !selected
    ? w.searchUnavailable
    : selected.kind === 'home'
      ? w.searchHomeIntro
      : selected.kind === 'whombat'
        ? w.searchOne(selected.name)
        : homes.length
          ? w.searchTogether
          : w.allSearchIntro;
  return { filters, selected, devices, homes: local, intro };
}

export interface HomeSearchResult {
  key: string;
  box: string;
  title: string;
  line: string;
  page: 'home' | 'rooms' | 'devices' | 'energy';
  room?: string;
}

/** Only names and navigation. No commands, readings or search words go into a link. */
function homeResults(
  homes: readonly SearchHome[],
  typed: string,
  locale?: string | null,
): HomeSearchResult[] {
  if (!homes.length) return [];
  const { tabs, devices } = clientTree(locale, HOME_BOX_WORDS);
  const product = homeBoxAppWords(locale).menu.kind;
  const words = typed.toLocaleLowerCase().split(/\s+/);
  const matches = (text: string) => {
    const lower = text.toLocaleLowerCase();
    return words.every((word) => lower.includes(word));
  };
  const results: HomeSearchResult[] = [];
  for (const { box, name, rooms } of homes) {
    const key = `home:${box}`;
    if (typed && matches(`${name} ${tabs.label} ${product}`))
      results.push({ key, box, title: name, line: product, page: 'home' });
    // A home name can narrow a match like "Linden kitchen". On its own it shouldn't match every room.
    const qualifier = matches(name) ? '' : name;
    for (const page of ['rooms', 'energy', 'devices'] as const) {
      const title = tabs[page];
      const singular = page === 'devices' ? devices.colDevice : page === 'rooms' ? devices.colRoom : '';
      if (matches(`${qualifier} ${title} ${singular}`)) {
        results.push({ key: `${key}:${page}`, box, title, line: name, page });
      }
    }
    if (!typed) continue;
    for (const room of rooms ?? []) {
      if (matches(`${qualifier} ${room.name} ${room.floor}`)) {
        results.push({
          key: `${key}:room:${room.id}`,
          box,
          title: room.name,
          line: [name, room.floor.trim()].filter(Boolean).join(' · '),
          page: 'rooms',
          room: room.id,
        });
      }
    }
  }
  return results;
}

/** What one Whombat found for the words, as its page read it. */
export interface BoxSearchRead<T> {
  device: string;
  /** Its chats' results for the words, in its own order. */
  results: readonly SearchResult[];
  /** Its servers and connections the words match. */
  things: readonly T[];
  loading: boolean;
  failed: boolean;
  /** The words it read for, when its page can lag behind the words typed; a read for other words is still on its way. */
  q?: string;
}

export interface AllSearchChat {
  device: string;
  result: SearchResult;
  /** Unique across Whombats (result ids are each Whombat's own). */
  key: string;
}

export interface AllSearchThing<T> {
  device: string;
  thing: T;
  key: string;
}

/**
 * What the page shows: nothing typed (`empty`), the Whombats still searching with nothing found yet (`loading`),
 * nothing found anywhere (`none`), or the results.
 */
export type AllSearchState = 'empty' | 'loading' | 'none' | 'results';

export interface AllSearchView<T> {
  state: AllSearchState;
  chats: AllSearchChat[];
  things: AllSearchThing<T>[];
  homes: HomeSearchResult[];
  total: number;
  /** A Whombat is still searching. */
  loading: boolean;
  /** The Whombats whose search failed this time, in the Whombats' order. */
  failed: string[];
}

function ms(at: string): number {
  const parsed = Date.parse(at);
  return Number.isNaN(parsed) ? 0 : parsed;
}

/**
 * The Whombats' searches as one page: `order` is the Whombats' order (the person's), `keyOf` a thing's key within its
 * Whombat.
 */
export function allSearchView<T>(input: {
  q: string;
  order: readonly string[];
  homes?: readonly SearchHome[];
  browseHome?: boolean;
  locale?: string | null;
  reads: ReadonlyMap<string, BoxSearchRead<T>>;
  keyOf: (thing: T) => string;
}): AllSearchView<T> {
  const typed = input.q.trim();
  const reads = input.order.flatMap((device): BoxSearchRead<T>[] => {
    const read = input.reads.get(device);
    if (!read || read.device !== device) return [];
    // What it found for the words before is no answer for these: it is still searching.
    if (read.q !== undefined && read.q.trim() !== typed) {
      return [{ device, results: [], things: [], loading: true, failed: false }];
    }
    return [read];
  });
  const failed = reads.filter((r) => r.failed).map((r) => r.device);
  if (!typed && !input.browseHome)
    return { state: 'empty', chats: [], things: [], homes: [], total: 0, loading: false, failed };
  const chats = reads
    .flatMap((r) =>
      r.results.map((result) => ({ device: r.device, result, key: `${r.device}:${result.id}` })),
    )
    .sort((a, b) => ms(b.result.createdAt) - ms(a.result.createdAt));
  const things = reads.flatMap((r) =>
    r.things.map((thing) => ({ device: r.device, thing, key: `${r.device}:${input.keyOf(thing)}` })),
  );
  const loading = reads.some((r) => r.loading);
  const homes = homeResults(input.homes ?? [], typed, input.locale);
  const total = chats.length + things.length + homes.length;
  const state: AllSearchState = total > 0 ? 'results' : loading ? 'loading' : 'none';
  return { state, chats, things, homes, total, loading, failed };
}

/**
 * Which Whombat answers an Ask: the one the person picked while it is still there, else the one new chats go to, else
 * the first.
 */
export function askDeviceOf(
  devices: readonly string[],
  picked: string | null,
  preferred: string | null,
): string | null {
  if (picked && devices.includes(picked)) return picked;
  if (preferred && devices.includes(preferred)) return preferred;
  return devices[0] ?? null;
}
