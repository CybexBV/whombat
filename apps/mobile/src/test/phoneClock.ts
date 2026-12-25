import { act } from 'react-test-renderer';
import { onTestFinished, vi } from 'vitest';

/** Drive the app's timers and its clock together. React still schedules work on the real event loop. */
export function startPhoneClock() {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
}

/** Give React a chance to draw after each step, including effects that schedule the next timer. */
export async function advancePhoneClock(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

/** Stop as soon as the screen is ready. The deadline is in app time. */
export async function until(screen: { texts(): string[] }, check: () => boolean, ms = 5000) {
  for (let waited = 0; waited < ms && !check(); waited += 50) await advancePhoneClock(50);
  if (!check()) throw new Error(`still waiting: ${screen.texts().join(' | ')}`);
}
