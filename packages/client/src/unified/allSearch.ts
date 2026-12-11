/**
 * Search across All Whombats (docs/decisions/multi-box.md), on the web and the phone: each Whombat's own search of its
 * chats, and the servers and connections each one knows, put together with every result tagged by its Whombat. Chats
 * go newest first, since one Whombat's scores mean nothing beside another's; things keep the Whombats' order. Asking
 * an assistant stays with one Whombat the person picks.
 */
import type { SearchResult } from '@whombat/core';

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
  reads: ReadonlyMap<string, BoxSearchRead<T>>;
  keyOf: (thing: T) => string;
}): AllSearchView<T> {
  const typed = input.q.trim();
  const reads = input.order.flatMap((device): BoxSearchRead<T>[] => {
    const read = input.reads.get(device);
    if (!read) return [];
    // What it found for the words before is no answer for these: it is still searching.
    if (read.q !== undefined && read.q.trim() !== typed) {
      return [{ device, results: [], things: [], loading: true, failed: false }];
    }
    return [read];
  });
  const failed = reads.filter((r) => r.failed).map((r) => r.device);
  if (!typed) return { state: 'empty', chats: [], things: [], total: 0, loading: false, failed };
  const chats = reads
    .flatMap((r) =>
      r.results.map((result) => ({ device: r.device, result, key: `${r.device}:${result.id}` })),
    )
    .sort((a, b) => ms(b.result.createdAt) - ms(a.result.createdAt));
  const things = reads.flatMap((r) =>
    r.things.map((thing) => ({ device: r.device, thing, key: `${r.device}:${input.keyOf(thing)}` })),
  );
  const loading = reads.some((r) => r.loading);
  const total = chats.length + things.length;
  const state: AllSearchState = total > 0 ? 'results' : loading ? 'loading' : 'none';
  return { state, chats, things, total, loading, failed };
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
