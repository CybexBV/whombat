import { useLayoutEffect } from 'react';

/** A short-lived bookmark on a browser entry, never a URL or text from a row. The main screen
 * can contain a list beside a thread, each with a separate scroll position. */
interface Position {
  key?: string;
  lists: { indices: number[]; top: number; inbox: boolean }[];
  conversation?: number;
  thread?: { top: number; atEnd: boolean; anchor?: string; offset?: number };
}

function position(): Position | undefined {
  const entry = typeof window === 'undefined' ? null : window.history.state;
  const scroll: Position | undefined = entry?.whombatScroll;
  return scroll?.key === entry?.__TSR_key ? scroll : undefined;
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
      if (rect.bottom <= edge || !row.dataset.messageId) continue;
      scroll.thread.anchor = row.dataset.messageId;
      scroll.thread.offset = rect.top - edge;
      break;
    }
  }
  // Recording a position must not ask the current box's router to load the page again.
  History.prototype.replaceState.call(history, { ...history.state, whombatScroll: scroll }, '');
}

/** Wait for lazy lists and their rows to mount. As soon as a reader takes over, their position wins. */
export function useReadingPosition(navKey?: string) {
  useLayoutEffect(() => {
    void navKey;
    const lists = position()?.lists;
    const main = document.querySelector('main');
    if (!lists?.length || !main) return;
    function restore() {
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
