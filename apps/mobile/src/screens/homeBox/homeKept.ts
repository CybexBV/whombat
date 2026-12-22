/**
 * The small things a person leaves as they are in a home's pages, on this phone only: which floors are folded, which lines
 * a dashboard hides. Each is read once from the phone's store and then known at once on every page. A floor's id can be
 * made from its name, so all of it goes when the home does (`homeBoxApp/forget.ts`, `homeBoxApp/phoneHomes.ts`).
 */
import { useEffect, useRef, useState } from 'react';
import type { KeyValueStore } from '../../lib/kv';

const KINDS = ['home-floors', 'home-notice'] as const;
type Kind = (typeof KINDS)[number];

const keyOf = (kind: Kind, box: string) => `whombat.${kind}.${box.replace(/[^A-Za-z0-9._-]/g, '-')}`;

/** The phone's own store, loaded only when a page asks (the tests have none). */
export function homeKeptStore(): KeyValueStore | null {
  try {
    return (require('../../lib/storage') as typeof import('../../lib/storage')).secureStore;
  } catch {
    return null;
  }
}

const known = new Map<string, unknown>();
/** How often a home was forgotten: what was still being read for it then comes too late. */
const forgotten = new Map<string, number>();
/** One write at a time, in the order they were asked, so forgetting a home is never overtaken by an older write. */
let writing: Promise<unknown> = Promise.resolve();
const write = (work: () => Promise<unknown> | undefined) => {
  writing = writing.then(work).catch(() => {});
};

/** What is kept for this home, null until it is read, and how to keep something else. */
export function useHomeKept<T>(
  kind: Kind,
  box: string,
  parse: (text: string | null) => T,
  store: KeyValueStore | null,
): { kept: T | null; keep: (next: T, text: string) => void } {
  const at = useRef({ parse, store }).current;
  const [, changed] = useState(0);
  const key = keyOf(kind, box);
  useEffect(() => {
    if (known.has(key)) return;
    let alive = true;
    const times = forgotten.get(box);
    const read = (text: string | null) => {
      if (forgotten.get(box) !== times) return;
      // What was pressed while it was being read is newer.
      if (!known.has(key)) known.set(key, at.parse(text));
      if (alive) changed((n) => n + 1);
    };
    if (!at.store) read(null);
    else at.store.get(key).then(read, () => read(null));
    return () => {
      alive = false;
    };
  }, [key, box, at]);
  const keep = (next: T, text: string) => {
    known.set(key, next);
    changed((n) => n + 1);
    write(() => at.store?.set(key, text));
  };
  return { kept: (known.get(key) as T | undefined) ?? null, keep };
}

/** Forgets what is kept for a home this phone no longer has. */
export function forgetHomeKept(box: string, store: KeyValueStore | null = homeKeptStore()): void {
  forgotten.set(box, (forgotten.get(box) ?? 0) + 1);
  for (const kind of KINDS) {
    known.delete(keyOf(kind, box));
    write(() => store?.remove(keyOf(kind, box)));
  }
}

/** For a test: forgets what was read, as a new start of the app does. */
export function homeKeptUnread(): void {
  known.clear();
}
