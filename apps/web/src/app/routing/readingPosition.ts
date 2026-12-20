import type { QueryClient } from '@tanstack/react-query';
import { useLayoutEffect } from 'react';
import { onForgetPlace, placeScope } from '../../managed/placeStorage';

declare module '@tanstack/react-router' {
  interface HistoryState {
    /** The entry we left when switching away from this Whombat. */
    whombatResume?: string;
  }
}

/** A short-lived bookmark on a browser entry, never a URL or text from a row. The main screen
 * can contain a list beside a thread, each with a separate scroll position. */
interface Position {
  key?: string;
  reader?: string;
  lists: { indices: number[]; top: number; inbox: boolean }[];
  conversation?: number;
  thread?: { top: number; atEnd: boolean; anchor?: string; offset?: number };
}

// Back owns a snapshot on each entry. A menu switch creates a fresh entry, so also keep
// the most recent snapshot per signed-in reader in this tab, including across router teardown.
interface Reader {
  /** History keeps a random mark instead of browser, box and account IDs. A wipe retires it. */
  id: string;
  key: string;
  place: string | undefined;
  last?: { place: string; scroll: Position };
}
const readers = new Map<string, Reader>();
let active: QueryClient | undefined;

// A mixed list can belong to several viewers. Only keep its message anchors in this tab,
// and retire them together when any of those Whombats is forgotten.
const mixed = new Map<string, Position>();

onForgetPlace((prefix) => {
  for (const scope of readers.keys()) if (scope.startsWith(prefix)) readers.delete(scope);
  mixed.clear();
});

/** Only the foreground browser router can supply a place, even when other sessions stay warm. */
export function bindReadingPosition(cache: QueryClient) {
  active = cache;
  return () => {
    if (active === cache) active = undefined;
  };
}

function readerOf(cache: QueryClient) {
  const scope = placeScope(cache);
  return scope ? readers.get(scope) : undefined;
}

/** Called only after a successful navigation, with the same safe path used to reopen the box. */
export function showReadingPlace(cache: QueryClient, key: string, place: string | undefined) {
  const scope = placeScope(cache);
  if (!scope || active !== cache) return;
  const reader = readers.get(scope) ?? { id: crypto.getRandomValues(new Uint32Array(4)).join('-') };
  readers.set(scope, { ...reader, key, place });
}

/** Only the last-place redirect carries this marker. A link to the same conversation starts fresh. */
export function resumeReading(cache: QueryClient, place: string) {
  const last = readerOf(cache)?.last;
  return last?.place === place ? { whombatResume: last.scroll.key } : {};
}

function position(): Position | undefined {
  const entry = typeof window === 'undefined' ? null : window.history.state;
  const saved: Position | string | undefined = entry?.whombatScroll;
  const scroll = typeof saved === 'string' ? mixed.get(saved) : saved;
  if (!scroll && !entry?.whombatResume) return;
  const reader = active && readerOf(active);
  if (active && !reader) return;
  if (scroll) return scroll.key === entry.__TSR_key && scroll.reader === reader?.id ? scroll : undefined;
  const last = reader?.last;
  if (last && entry.whombatResume === last.scroll.key && !window.location.hash) return last.scroll;
}

export function conversationPosition() {
  return position()?.conversation;
}

export function threadPosition() {
  return position()?.thread;
}

export function saveReadingPosition() {
  const main = document.querySelector('main');
  if (!main) return;
  const reader = active && readerOf(active);
  if (active && (!reader || reader.key !== history.state?.__TSR_key)) return;
  const scroll: Position = { key: history.state?.__TSR_key, lists: [] };
  for (const list of main.querySelectorAll<HTMLElement>('[data-reading-list], [data-inbox-scroll]')) {
    if (list.scrollTop <= 0 || list.matches('[data-conversation-scroll], [data-thread-scroll]')) continue;
    const indices = [];
    let node: Element = list;
    while (node !== main && node.parentElement) {
      indices.unshift(Array.prototype.indexOf.call(node.parentElement.children, node));
      node = node.parentElement;
    }
    scroll.lists.push({ indices, top: list.scrollTop, inbox: list.hasAttribute('data-inbox-scroll') });
  }
  const room = main.querySelector<HTMLElement>('[data-conversation-scroll]');
  if (room && room.scrollHeight - room.clientHeight - room.scrollTop > 1)
    scroll.conversation = room.scrollTop;
  const thread = document.querySelector<HTMLElement>('[data-thread-scroll]');
  if (thread) {
    scroll.thread = {
      top: thread.scrollTop,
      atEnd: thread.scrollHeight - thread.clientHeight - thread.scrollTop <= 1,
    };
  }
  if (thread && scroll.thread && !scroll.thread.atEnd) {
    const edge = thread.getBoundingClientRect().top;
    for (const row of thread.querySelectorAll<HTMLElement>('[data-message-id]')) {
      const rect = row.getBoundingClientRect();
      if (rect.bottom <= edge || !row.dataset.messageId || !/^msg_[\w-]{1,160}$/.test(row.dataset.messageId))
        continue;
      scroll.thread.anchor = row.dataset.messageId;
      scroll.thread.offset = rect.top - edge;
      break;
    }
  }
  let bookmark: Position | string = scroll;
  if (reader) {
    scroll.reader = reader.id;
    if (reader.place) reader.last = { place: reader.place, scroll };
    else delete reader.last;
  } else {
    bookmark = crypto.getRandomValues(new Uint32Array(4)).join('-');
    const oldest = mixed.keys().next().value;
    if (mixed.size >= 24 && oldest) mixed.delete(oldest);
    mixed.set(bookmark, scroll);
  }
  // Recording a position must not ask the current box's router to load the page again.
  History.prototype.replaceState.call(history, { ...history.state, whombatScroll: bookmark }, '');
}

/** Wait for lazy lists and their rows to mount. As soon as a reader takes over, their position wins. */
export function useReadingPosition(navKey?: string) {
  useLayoutEffect(() => {
    void navKey;
    const key = history.state?.__TSR_key;
    const lists = position()?.lists;
    const main = document.querySelector('main');
    if (!lists?.length || !main) return;
    function restore() {
      // The next mutation can also be the viewer leaving or losing access to this page.
      if (history.state?.__TSR_key !== key || !position()) return true;
      let ready = true;
      for (const { indices, top, inbox } of lists ?? []) {
        let node: Element | null = main;
        if (inbox) node = main?.querySelector('[data-inbox-scroll]') ?? null;
        else for (const index of indices) node = node?.children.item(index) ?? null;
        if (node instanceof HTMLElement) node.scrollTop = top;
        if (!node || Math.abs(node.scrollTop - top) >= 1) ready = false;
      }
      return ready;
    }
    if (restore()) return;
    const observer = new MutationObserver(() => {
      if (restore()) stop();
    });
    const cancel = ['wheel', 'touchstart', 'pointerdown', 'keydown'];
    const timeout = setTimeout(stop, 5000);
    function stop() {
      clearTimeout(timeout);
      observer.disconnect();
      for (const event of cancel) window.removeEventListener(event, stop, true);
    }
    for (const event of cancel) window.addEventListener(event, stop, true);
    observer.observe(main, { childList: true, subtree: true });
    return stop;
  }, [navKey]);
}
