import { describe, expect, it, vi } from 'vitest';
import { RELOAD_WINDOW_MS, RELOADED_AT_KEY, reloadOnce, reloadOnPreloadError } from './reloadOnce';

/** A session storage of its own and a clock the test moves. */
function tab(start = 1_000_000) {
  const store = new Map<string, string>();
  const storage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
  } as Storage;
  let now = start;
  const reload = vi.fn();
  return {
    store,
    reload,
    advance: (ms: number) => {
      now += ms;
    },
    deps: { storage: () => storage, now: () => now, reload },
  };
}

function preloadError(target: EventTarget): Event {
  const event = new Event('vite:preloadError', { cancelable: true });
  target.dispatchEvent(event);
  return event;
}

describe('reloading for a code file that failed to load', () => {
  it('reloads once, not again within the minute, and again after it', () => {
    const t = tab();
    expect(reloadOnce(t.deps)).toBe(true);
    expect(t.store.get(RELOADED_AT_KEY)).toBeDefined();
    t.advance(RELOAD_WINDOW_MS - 1);
    expect(reloadOnce(t.deps)).toBe(false);
    t.advance(1);
    expect(reloadOnce(t.deps)).toBe(true);
    expect(t.reload).toHaveBeenCalledTimes(2);
  });

  it('never reloads without session storage, or when it can’t write there', () => {
    const reload = vi.fn();
    expect(reloadOnce({ storage: () => null, reload })).toBe(false);
    const full = {
      getItem: () => null,
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    } as unknown as Storage;
    expect(reloadOnce({ storage: () => full, reload })).toBe(false);
    const blocked = {
      getItem: () => {
        throw new Error('SecurityError');
      },
    } as unknown as Storage;
    expect(reloadOnce({ storage: () => blocked, reload })).toBe(false);
    expect(reload).not.toHaveBeenCalled();
  });

  it('takes over Vite’s preload error only when it reloads', () => {
    const t = tab();
    const target = new EventTarget() as Window;
    const stop = reloadOnPreloadError(target, t.deps);
    expect(preloadError(target).defaultPrevented).toBe(true);
    expect(preloadError(target).defaultPrevented).toBe(false);
    expect(t.reload).toHaveBeenCalledTimes(1);
    stop();
    t.advance(RELOAD_WINDOW_MS);
    expect(preloadError(target).defaultPrevented).toBe(false);
    expect(t.reload).toHaveBeenCalledTimes(1);
  });

  it('uses the tab’s session storage by default', () => {
    const reload = vi.fn();
    expect(reloadOnce({ reload })).toBe(true);
    expect(sessionStorage.getItem(RELOADED_AT_KEY)).not.toBeNull();
    expect(reloadOnce({ reload })).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
