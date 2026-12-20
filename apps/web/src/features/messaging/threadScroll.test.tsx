/**
 * A thread opens at its latest reply and stays at the end while its replies settle; further up, “Scroll to the end”
 * (docs/app/decisions/thread-scroll.md AP-676, AP-6450…). jsdom lays nothing out, so the list's height is faked, the
 * scroll position recorded and the resize observer called by hand.
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PVE_THREAD } from '../../app/chatChannelFixtures';
import { saveReadingPosition } from '../../app/routing/readingPosition';
import { renderApp } from '../../test/renderApp';
import { SCROLL_WORDS, useThreadScroll, waitingCardTop } from './useThreadScroll';

/** Chat's thread about pve-02's memory (`chatChannelFixtures.ts`). */
const THREAD = `/chat?thread=${PVE_THREAD}`;

let height = 4321;
const scrolled = new WeakMap<Element, number>();
const observers: (() => void)[] = [];
const original = {
  scrollTop: Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop'),
  scrollHeight: Object.getOwnPropertyDescriptor(Element.prototype, 'scrollHeight'),
};
const originalObserver = globalThis.ResizeObserver;

beforeEach(() => {
  height = 4321;
  Object.defineProperty(Element.prototype, 'scrollHeight', { configurable: true, get: () => height });
  Object.defineProperty(Element.prototype, 'scrollTop', {
    configurable: true,
    get(this: Element) {
      return scrolled.get(this) ?? 0;
    },
    set(this: Element, value: number) {
      scrolled.set(this, value);
    },
  });
  globalThis.ResizeObserver = class {
    constructor(callback: () => void) {
      observers.push(callback);
    }
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});

afterEach(() => {
  for (const [name, descriptor] of Object.entries(original))
    if (descriptor) Object.defineProperty(Element.prototype, name, descriptor);
  globalThis.ResizeObserver = originalObserver;
  observers.length = 0;
  vi.restoreAllMocks();
});

/** The rows took their real size: what the browser's resize observers would hear. */
function settle(to: number) {
  height = to;
  for (const callback of observers) callback();
}

async function openThread() {
  renderApp(THREAD);
  const pane = await screen.findByRole('complementary', { name: 'Thread' });
  await within(pane).findAllByText(/ZFS cache/);
  const list = pane.querySelector('[data-thread-scroll]') as HTMLElement;
  await waitFor(() => expect(list.scrollTop).toBe(height));
  return { pane, list };
}

describe('opening a thread', () => {
  it.each([false, true])('keeps the restored position as rows settle (with a reply anchor: %s)', (anchor) => {
    // A reply just above the end is still the reader's chosen spot.
    const top = anchor ? height - 50 : 500;
    function Thread() {
      const listRef = useRef<HTMLDivElement>(null);
      function layOutReply(row: HTMLDivElement | null) {
        if (!row) return;
        row.getBoundingClientRect = () => new DOMRect(0, top - (listRef.current?.scrollTop ?? 0), 100, 50);
      }
      useThreadScroll(listRef, { rootId: 'msg_1', count: 10, newest: 'msg_10', typing: 0, target: null });
      return (
        <main>
          <div ref={listRef} data-thread-scroll="" data-testid="saved">
            {anchor && <div data-message-id="msg_10" ref={layOutReply} />}
          </div>
        </main>
      );
    }
    const before = history.state;
    try {
      const shown = render(<Thread />);
      screen.getByTestId('saved').scrollTop = top;
      saveReadingPosition();
      shown.unmount();
      render(<Thread />);
      settle(8000);
      expect(screen.getByTestId('saved').scrollTop).toBe(top);
    } finally {
      history.replaceState(before, '');
    }
  });

  it('finds and highlights a linked reply when an earlier page supplies it', () => {
    function Thread({ loaded }: { loaded: boolean }) {
      const listRef = useRef<HTMLDivElement>(null);
      useThreadScroll(listRef, {
        rootId: 'msg_1',
        count: loaded ? 3 : 2,
        newest: 'msg_10',
        typing: 0,
        target: 'msg_4',
      });
      return <div ref={listRef}>{loaded && <div data-message-id="msg_4" data-testid="linked" />}</div>;
    }
    const view = render(<Thread loaded={false} />);
    view.rerender(<Thread loaded />);
    expect(screen.getByTestId('linked').hasAttribute('data-flash')).toBe(true);
  });

  it('stays at the end while the replies settle', async () => {
    const { list } = await openThread();
    settle(9000);
    expect(list.scrollTop).toBe(9000);
  });

  it('leaves a reader who scrolled up where they are, with a way back to the end', async () => {
    const { pane, list } = await openThread();
    fireEvent.wheel(list, { deltaY: -400 });
    list.scrollTop = 1000;
    fireEvent.scroll(list);
    settle(6000);
    expect(list.scrollTop).toBe(1000);

    fireEvent.click(await within(pane).findByRole('button', { name: SCROLL_WORDS.toEnd }));
    expect(list.scrollTop).toBe(6000);
    await waitFor(() => expect(within(pane).queryByRole('button', { name: SCROLL_WORDS.toEnd })).toBeNull());
    settle(6500);
    expect(list.scrollTop).toBe(6500);
  });
});

describe('something new while the reader reads further up', () => {
  interface Shown {
    count: number;
    newest: string;
    typing?: number;
    newestMine?: boolean;
  }

  /** The hook on a bare list: its replies are faked, as their height is. */
  function Thread({ count, newest, typing = 0, newestMine = false }: Shown) {
    const listRef = useRef<HTMLDivElement>(null);
    const scroll = useThreadScroll(listRef, {
      rootId: 'root',
      count,
      newest,
      typing,
      target: null,
      newestMine,
    });
    return (
      <>
        <div ref={listRef} data-testid="list" onScroll={scroll.onScroll} />
        {scroll.away && (
          <button type="button" onClick={scroll.toEnd}>
            {SCROLL_WORDS.toEnd}
          </button>
        )}
      </>
    );
  }

  /** Opens a thread of three replies and scrolls 200px up from its end (not at the end, too close for the pill). */
  function readAbove() {
    const view = render(<Thread count={3} newest="m3" />);
    const list = screen.getByTestId('list');
    expect(list.scrollTop).toBe(height);
    fireEvent.wheel(list, { deltaY: -200 });
    list.scrollTop = height - 200;
    fireEvent.scroll(list);
    expect(screen.queryByRole('button', { name: SCROLL_WORDS.toEnd })).toBeNull();
    return { list, rerender: (shown: Shown) => view.rerender(<Thread {...shown} />) };
  }

  it('leaves them where they read when a reply comes in, and says there is more below', () => {
    const { list, rerender } = readAbove();
    height += 300;
    rerender({ count: 4, newest: 'm4' });
    expect(list.scrollTop).toBe(4321 - 200);
    expect(screen.getByRole('button', { name: SCROLL_WORDS.toEnd })).toBeTruthy();
  });

  it('leaves them there when someone starts to work', () => {
    const { list, rerender } = readAbove();
    height += 40;
    rerender({ count: 3, newest: 'm3', typing: 1 });
    expect(list.scrollTop).toBe(4321 - 200);
    expect(screen.getByRole('button', { name: SCROLL_WORDS.toEnd })).toBeTruthy();
  });

  it('takes them to the end with their own reply', () => {
    const { list, rerender } = readAbove();
    height += 80;
    rerender({ count: 4, newest: 'm4', newestMine: true });
    expect(list.scrollTop).toBe(height);
    expect(screen.queryByRole('button', { name: SCROLL_WORDS.toEnd })).toBeNull();
  });

  it('follows a reader at the end once their scroll is over, and the pill goes when they get there', () => {
    const { list, rerender } = readAbove();
    height += 300;
    rerender({ count: 4, newest: 'm4' });
    fireEvent.wheel(list, { deltaY: 400 });
    list.scrollTop = height;
    fireEvent.scroll(list);
    expect(screen.queryByRole('button', { name: SCROLL_WORDS.toEnd })).toBeNull();
    // Still under their wheel: a reply doesn't move the list.
    height += 300;
    rerender({ count: 5, newest: 'm5' });
    expect(list.scrollTop).toBe(height - 300);
    // Their scroll is over.
    const later = performance.now() + 1000;
    vi.spyOn(performance, 'now').mockReturnValue(later);
    list.scrollTop = height;
    height += 300;
    rerender({ count: 6, newest: 'm6' });
    expect(list.scrollTop).toBe(height);
  });
});

describe('a tall card at the end that waits for the person', () => {
  /** A list with its last row holding a card of this mark and height; jsdom lays nothing out, so sizes are faked. */
  function listWith(mark: string, cardHeight: number) {
    const list = document.createElement('div');
    list.innerHTML = `<div data-message-id="m1"></div><div data-message-id="m2"><section data-card="plan" data-mark="${mark}"></section></div>`;
    Object.defineProperty(list, 'clientHeight', { configurable: true, get: () => 600 });
    list.getBoundingClientRect = () => ({ top: 100 }) as DOMRect;
    const card = list.querySelector('section') as HTMLElement;
    card.getBoundingClientRect = () => ({ top: 2000, height: cardHeight }) as DOMRect;
    list.scrollTop = 1500;
    return list;
  }

  it('opens at its top, so what it is comes before what to press', () => {
    expect(waitingCardTop(listWith('waiting', 800))).toBe(2000 - 100 + 1500 - 12);
  });

  it('opens at the end when it fits, or doesn’t wait for the person', () => {
    expect(waitingCardTop(listWith('waiting', 300))).toBeNull();
    expect(waitingCardTop(listWith('working', 800))).toBeNull();
  });
});
