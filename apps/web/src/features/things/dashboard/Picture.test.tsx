import { act, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Picture } from './Picture';

const get = vi.fn((_resource: { ref: string }) => new Promise<{ url: string }>(() => {}));
vi.mock('../../../app/providers', () => ({
  useOptionalAppServices: () => ({ thingImages: { peek: () => null, get } }),
}));

let hidden = false;
let seen: ((entries: { isIntersecting: boolean }[]) => void) | null = null;

class FakeObserver {
  constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
    seen = callback;
  }
  observe() {}
  disconnect() {}
}

const image = (ref: string) => ({ ref, alt: '', shape: 'wide' as const });
const draw = (ref: string) => (
  <Picture burrow="b1" thing="cam" image={image(ref)} shape="wide" title="Door" />
);

describe('<Picture>', () => {
  beforeEach(() => {
    get.mockClear();
    hidden = false;
    seen = null;
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
    vi.stubGlobal('IntersectionObserver', FakeObserver);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('reads a new snapshot only while its box is near the screen', () => {
    const { rerender } = render(draw('snap-1'));
    expect(get).not.toHaveBeenCalled();
    act(() => seen?.([{ isIntersecting: true }]));
    expect(get).toHaveBeenCalledTimes(1);
    act(() => seen?.([{ isIntersecting: false }]));
    rerender(draw('snap-2'));
    expect(get).toHaveBeenCalledTimes(1);
    act(() => seen?.([{ isIntersecting: true }]));
    expect(get).toHaveBeenCalledTimes(2);
    expect(get.mock.calls.at(-1)?.[0]).toEqual(expect.objectContaining({ ref: 'snap-2' }));
  });

  it('waits while the tab is hidden, and reads the newest when it shows again', () => {
    const { rerender } = render(draw('snap-1'));
    act(() => seen?.([{ isIntersecting: true }]));
    expect(get).toHaveBeenCalledTimes(1);
    act(() => {
      hidden = true;
      document.dispatchEvent(new Event('visibilitychange'));
    });
    rerender(draw('snap-2'));
    rerender(draw('snap-3'));
    expect(get).toHaveBeenCalledTimes(1);
    act(() => {
      hidden = false;
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(get).toHaveBeenCalledTimes(2);
    expect(get.mock.calls.at(-1)?.[0]).toEqual(expect.objectContaining({ ref: 'snap-3' }));
  });
});
