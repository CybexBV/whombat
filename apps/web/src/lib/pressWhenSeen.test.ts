import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pressWhenSeen } from './pressWhenSeen';

let show: (seen: boolean) => void = () => {};
let top = 600;

beforeEach(() => {
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
        show = (isIntersecting) => callback([{ isIntersecting }]);
      }
      observe() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  // Test files share one page: a button left here is found by the next file's `getByRole('button')`.
  document.body.replaceChildren();
});

function button() {
  const el = document.body.appendChild(document.createElement('button'));
  el.getBoundingClientRect = () => ({ top }) as DOMRect;
  const pressed = vi.fn(() => {
    el.disabled = true;
  });
  el.addEventListener('click', pressed);
  const stop = pressWhenSeen(el);
  /** The page that was asked for came in (`by` px of rows), or failed. */
  const loaded = async (by: number) => {
    top += by;
    el.disabled = false;
    await Promise.resolve();
  };
  return { el, pressed, loaded, stop };
}

describe('pressWhenSeen', () => {
  it('asks for the next page each time the end comes into sight, and goes on while it stays there', async () => {
    const { pressed, loaded, stop } = button();
    expect(pressed).not.toHaveBeenCalled();
    show(true);
    expect(pressed).toHaveBeenCalledTimes(1);
    await loaded(120);
    expect(pressed).toHaveBeenCalledTimes(2);
    show(false);
    await loaded(900);
    expect(pressed).toHaveBeenCalledTimes(2);
    stop?.();
  });

  it('doesn’t ask over and over for a page that fails', async () => {
    const { pressed, loaded, stop } = button();
    show(true);
    await loaded(0);
    await loaded(0);
    expect(pressed).toHaveBeenCalledTimes(1);
    // Scrolled away and back: the person tries again.
    show(false);
    show(true);
    expect(pressed).toHaveBeenCalledTimes(2);
    stop?.();
  });
});
