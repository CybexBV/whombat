/** The shared “now” (AP-900): 15-second steps rounded up, one timer while read, the same object between steps. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createNowStore, NOW_STEP_MS, stepUp } from './now';

const START = Date.parse('2026-09-23T09:22:07.250Z');

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(START);
});
afterEach(() => {
  vi.useRealTimers();
});

const clock = () => new Date();

describe('createNowStore (AP-900)', () => {
  it('rounds the clock up to the step, so nothing just sent is later than now, and keeps the same object until the next', () => {
    expect(stepUp(Date.parse('2026-09-23T09:22:07.250Z'))).toBe(Date.parse('2026-09-23T09:22:15.000Z'));
    expect(stepUp(Date.parse('2026-09-23T09:22:15.000Z'))).toBe(Date.parse('2026-09-23T09:22:15.000Z'));
    const store = createNowStore(clock);
    expect(store.get().toISOString()).toBe('2026-09-23T09:22:15.000Z');
    expect(store.get().getTime()).toBeGreaterThanOrEqual(Date.now());
    // The same object until the next step.
    const first = store.get();
    vi.setSystemTime(START + 5_000);
    expect(store.get()).toBe(first);
  });

  it('moves once per step for every reader, with one timer', () => {
    const store = createNowStore(clock);
    const a = vi.fn();
    const b = vi.fn();
    store.subscribe(a);
    store.subscribe(b);
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(7_000);
    expect(a).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1_000);
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);
    expect(store.get().toISOString()).toBe('2026-09-23T09:22:30.000Z');
    vi.advanceTimersByTime(NOW_STEP_MS * 4);
    expect(a).toHaveBeenCalledTimes(5);
    expect(store.get().toISOString()).toBe('2026-09-23T09:23:30.000Z');
    expect(vi.getTimerCount()).toBe(1);
  });

  it('stops when nobody reads it and catches up when someone does again', () => {
    const store = createNowStore(clock);
    const off = store.subscribe(() => {});
    off();
    expect(vi.getTimerCount()).toBe(0);
    vi.setSystemTime(START + 10 * 60_000);
    const listener = vi.fn();
    store.subscribe(listener);
    expect(store.get().toISOString()).toBe('2026-09-23T09:32:15.000Z');
    expect(listener).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(1);
  });

  it('pauses the timer when the app leaves active and emits a fresh tick immediately on return', () => {
    const listeners = new Set<(next: string) => void>();
    const appState = {
      currentState: 'active',
      addEventListener: (_type: 'change', l: (next: string) => void) => {
        listeners.add(l);
        return { remove: () => listeners.delete(l) };
      },
    };
    const store = createNowStore(clock, NOW_STEP_MS, undefined, appState);
    const onTick = vi.fn();
    const off = store.subscribe(onTick);
    expect(vi.getTimerCount()).toBe(1);

    // Move to background: timer stops and no ticks fire while away.
    appState.currentState = 'background';
    for (const l of listeners) l('background');
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(5 * 60_000);
    expect(onTick).not.toHaveBeenCalled();

    // Return to active: catches up and notifies immediately, then resumes ticking.
    appState.currentState = 'active';
    for (const l of listeners) l('active');
    expect(onTick).toHaveBeenCalledTimes(1);
    expect(store.get().toISOString()).toBe('2026-09-23T09:27:15.000Z');
    expect(vi.getTimerCount()).toBe(1);

    off();
    expect(vi.getTimerCount()).toBe(0);
    expect(listeners.size).toBe(0);
  });
});
