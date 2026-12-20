/**
 * Unsent drafts: one per burrow, conversation and thread, kept in `localStorage` so a reload, a crash or a closed tab
 * doesn't lose them. Typing updates an in-memory map synchronously and debounces `localStorage` writes (flushing when
 * the tab hides or unloads), while emptying or `clearDrafts` removes from storage immediately. A draft left alone for
 * 30 days is dropped. Where storage refuses (private mode, a sandboxed frame), drafts live for the tab.
 */
import type { QueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useState } from 'react';
import { onForgetPlace, DRAFT_PREFIX as PREFIX, placeScope } from '../../managed/placeStorage';

/** A draft nobody came back to in this long is gone. */
export const DRAFT_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
/** Debounce window for persistence writes during active typing. */
const PERSIST_DEBOUNCE_MS = 300;

interface DraftEntry {
  text: string;
  at: number;
}

const memory = new Map<string, DraftEntry>();
const pendingWrites = new Map<string, DraftEntry>();
let persistTimer: ReturnType<typeof setTimeout> | null = null;
let flushListenersBound = false;

function storage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

function writeStorage(key: string, entry: DraftEntry | null): void {
  const store = storage();
  if (!store) return;
  try {
    if (entry?.text) store.setItem(PREFIX + key, JSON.stringify(entry));
    else store.removeItem(PREFIX + key);
  } catch {
    // Full or refused: the tab's in-memory copy still holds it.
  }
}

/** Persist any debounced drafts to `localStorage` right away. */
export function flushDrafts(): void {
  if (persistTimer !== null) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  if (pendingWrites.size === 0) return;
  const entries = [...pendingWrites.entries()];
  pendingWrites.clear();
  for (const [key, entry] of entries) writeStorage(key, entry);
}

function bindFlushListeners(): void {
  if (flushListenersBound || typeof window === 'undefined') return;
  flushListenersBound = true;
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flushDrafts();
    });
  }
  window.addEventListener('pagehide', flushDrafts);
}

function schedulePersist(key: string, entry: DraftEntry): void {
  pendingWrites.set(key, entry);
  bindFlushListeners();
  if (persistTimer !== null) clearTimeout(persistTimer);
  persistTimer = setTimeout(flushDrafts, PERSIST_DEBOUNCE_MS);
}

/** Where a draft is kept: `<burrow>:<conversation>`, and `:<thread root>` for a thread's reply box. */
export function draftKey(burrow: string, conversationId: string, threadRootId?: string | null): string {
  return `${burrow}:${conversationId}${threadRootId ? `:${threadRootId}` : ''}`;
}

/** Room and thread ids are local to a Whombat. A cache without a viewer may neither read nor keep their text. */
export function draftKeyFor(
  cache: QueryClient,
  burrow: string,
  conversationId: string,
  threadRootId?: string | null,
): string {
  const scope = placeScope(cache);
  return scope === null ? '' : (scope ?? '') + draftKey(burrow, conversationId, threadRootId);
}

/** The draft kept for `key`, or `''`. */
export function readDraft(key: string, now = Date.now()): string {
  if (!key) return '';
  const cached = memory.get(key);
  if (cached) {
    if (now - cached.at <= DRAFT_MAX_AGE_MS) return cached.text;
    memory.delete(key);
    pendingWrites.delete(key);
    writeStorage(key, null);
    return '';
  }
  const store = storage();
  if (store) {
    try {
      const raw = store.getItem(PREFIX + key);
      if (raw === null) return '';
      const parsed = JSON.parse(raw) as unknown;
      if (
        parsed &&
        typeof parsed === 'object' &&
        typeof (parsed as { text?: unknown }).text === 'string' &&
        typeof (parsed as { at?: unknown }).at === 'number' &&
        now - (parsed as { at: number }).at <= DRAFT_MAX_AGE_MS
      ) {
        const entry: DraftEntry = {
          text: (parsed as { text: string }).text,
          at: (parsed as { at: number }).at,
        };
        if (entry.text) memory.set(key, entry);
        return entry.text;
      }
      store.removeItem(PREFIX + key);
      return '';
    } catch {
      return '';
    }
  }
  return '';
}

const draftListeners = new Map<string, Set<(text: string) => void>>();

function notifyDraftListeners(key: string, text: string): void {
  const set = draftListeners.get(key);
  if (!set) return;
  for (const listener of set) listener(text);
}

/** Keeps `text` as the draft for `key` immediately in memory and `localStorage`; an empty one is removed. */
export function writeDraft(key: string, text: string, now = Date.now()): void {
  if (!key) return;
  pendingWrites.delete(key);
  if (text) {
    const entry: DraftEntry = { text, at: now };
    memory.set(key, entry);
    writeStorage(key, entry);
  } else {
    memory.delete(key);
    writeStorage(key, null);
  }
  notifyDraftListeners(key, text);
}

/**
 * Updates `key` synchronously in memory (so `readDraft` never sees stale text) and debounces the `localStorage` write
 * so typing never pays synchronous storage serialization on every keystroke. Clearing (`''`) removes immediately.
 */
function writeDraftDebounced(key: string, text: string, now = Date.now()): void {
  if (!key) return;
  if (text) {
    const entry: DraftEntry = { text, at: now };
    memory.set(key, entry);
    schedulePersist(key, entry);
  } else {
    const hadPending = pendingWrites.delete(key);
    const hadMemory = memory.delete(key);
    if (pendingWrites.size === 0 && persistTimer !== null) {
      clearTimeout(persistTimer);
      persistTimer = null;
    }
    if (hadPending || hadMemory) writeStorage(key, null);
  }
}

// A pending debounce must never put a revoked box's draft back after the wipe.
onForgetPlace((prefix) => {
  for (const key of memory.keys()) {
    if (!key.startsWith(prefix)) continue;
    pendingWrites.delete(key);
    memory.delete(key);
    notifyDraftListeners(key, '');
  }
});

/** Forget every draft on sign-out. */
export function clearDrafts(): void {
  if (persistTimer !== null) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  pendingWrites.clear();
  memory.clear();
  const store = storage();
  if (!store) return;
  try {
    const keys: string[] = [];
    for (let i = 0; i < store.length; i++) {
      const k = store.key(i);
      if (k?.startsWith(PREFIX)) keys.push(k);
    }
    for (const k of keys) store.removeItem(k);
  } catch {
    // Nothing more to do where storage refuses.
  }
}

/** A draft as state: read once for `key`, written to memory immediately and persisted on a debounce. */
export function useDraft(key: string): [string, (value: string) => void] {
  const [state, setState] = useState(() => ({ key, text: readDraft(key) }));
  // Another place in the same component (keyed components make this rare): read its draft.
  const current = state.key === key ? state : { key, text: readDraft(key) };
  if (current !== state) setState(current);
  useEffect(() => {
    let set = draftListeners.get(key);
    if (!set) {
      set = new Set();
      draftListeners.set(key, set);
    }
    const listener = (text: string) => {
      setState((prev) => (prev.key === key && prev.text === text ? prev : { key, text }));
    };
    set.add(listener);
    return () => {
      set.delete(listener);
      if (set.size === 0) draftListeners.delete(key);
    };
  }, [key]);
  const set = useCallback(
    (value: string) => {
      writeDraftDebounced(key, value);
      setState((prev) => (prev.key === key && prev.text === value ? prev : { key, text: value }));
    },
    [key],
  );
  return [current.text, set];
}
