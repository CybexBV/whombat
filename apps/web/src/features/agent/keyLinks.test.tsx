import { act, render } from '@testing-library/react';
import type { KeyId } from '@whombat/core/keys';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useKeyLinks } from './keyLinks';

afterEach(() => {
  vi.useRealTimers();
});

/** Renders the hook and hands back its latest links. */
function mountLinks() {
  const latest: { links?: ReturnType<typeof useKeyLinks> } = {};
  function Page() {
    latest.links = useKeyLinks('test');
    return null;
  }
  const view = render(<Page />);
  return { view, links: () => latest.links as ReturnType<typeof useKeyLinks> };
}

describe('useKeyLinks', () => {
  it('highlights the row for a moment', () => {
    vi.useFakeTimers();
    const { links } = mountLinks();
    act(() => links().show('deploy' as KeyId));
    act(() => vi.advanceTimersToNextFrame());
    expect(links().highlighted).toBe('deploy');
    act(() => vi.advanceTimersByTime(1800));
    expect(links().highlighted).toBeNull();
  });

  it('leaves nothing running once its page closed', () => {
    vi.useFakeTimers();
    const { view, links } = mountLinks();
    act(() => links().show('deploy' as KeyId));
    view.unmount();
    expect(vi.getTimerCount()).toBe(0);
    // A link followed a frame late, after the page closed, starts nothing.
    links().show('deploy' as KeyId);
    expect(vi.getTimerCount()).toBe(0);
  });
});
