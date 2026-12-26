/** Connections beside the open Whombat's rest in the background after the grace, and come back with the app. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type AppStateSource, holdInBackground, pauseInBackground } from './backgroundPause';

function appState() {
  let listener: ((state: string) => void) | null = null;
  const source: AppStateSource = {
    addEventListener: (_type, l) => {
      listener = l;
      return { remove: () => (listener = null) };
    },
  };
  return { source, go: (state: string) => listener?.(state), listening: () => listener !== null };
}

describe('pausing in the background', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('pauses after the grace, and resumes when the app is active again', () => {
    const app = appState();
    const pause = vi.fn();
    const resume = vi.fn();
    pauseInBackground({ pause, resume, appState: app.source, graceMs: 1000 });
    app.go('background');
    vi.advanceTimersByTime(999);
    expect(pause).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(pause).toHaveBeenCalledTimes(1);
    app.go('active');
    expect(resume).toHaveBeenCalledTimes(1);
  });

  it('keeps it while something holds it, and rests once that is over', () => {
    const app = appState();
    const pause = vi.fn();
    pauseInBackground({ pause, resume: vi.fn(), appState: app.source, graceMs: 1000 });
    const release = holdInBackground();
    app.go('background');
    vi.advanceTimersByTime(5000);
    expect(pause).not.toHaveBeenCalled();
    release();
    release();
    vi.advanceTimersByTime(1000);
    expect(pause).toHaveBeenCalledTimes(1);
  });

  it('a quick look at another app keeps it', () => {
    const app = appState();
    const pause = vi.fn();
    const resume = vi.fn();
    pauseInBackground({ pause, resume, appState: app.source, graceMs: 1000 });
    app.go('background');
    vi.advanceTimersByTime(500);
    app.go('active');
    vi.advanceTimersByTime(5000);
    expect(pause).not.toHaveBeenCalled();
    expect(resume).not.toHaveBeenCalled();
  });

  it('stops listening and waiting once disposed', () => {
    const app = appState();
    const pause = vi.fn();
    const stop = pauseInBackground({ pause, resume: vi.fn(), appState: app.source, graceMs: 1000 });
    app.go('background');
    stop();
    vi.advanceTimersByTime(5000);
    expect(pause).not.toHaveBeenCalled();
    expect(app.listening()).toBe(false);
  });
});
