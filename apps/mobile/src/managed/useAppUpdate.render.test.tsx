import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UPDATE_CHECK_FRESH_MS } from './appUpdate';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const env = vi.hoisted(() => ({
  appState: 'active' as string,
  appListeners: new Set<(next: string) => void>(),
}));

vi.mock('react-native', async (original) => ({
  ...(await original<object>()),
  AppState: {
    get currentState() {
      return env.appState;
    },
    addEventListener: (_type: 'change', listener: (next: string) => void) => {
      env.appListeners.add(listener);
      return { remove: () => env.appListeners.delete(listener) };
    },
  },
}));

vi.mock('./env', () => ({
  PHONE_PLATFORM: 'android',
  phoneClient: () => ({ buildNumber: 100 }),
}));

const { useUpdateCheck } = await import('./useAppUpdate');

describe('useUpdateCheck background timer pausing', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    env.appState = 'active';
    env.appListeners.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('pauses periodic update polling in the background and checks when returning active', async () => {
    const androidDownload = vi.fn(async () => null);
    const control = { androidDownload };

    function Harness() {
      useUpdateCheck(control, true);
      return null;
    }

    let renderer!: ReturnType<typeof create>;
    await act(async () => {
      renderer = create(<Harness />);
    });
    expect(androidDownload).toHaveBeenCalledTimes(1);

    // Move to background: periodic timer is cleared so long stays do not poll.
    env.appState = 'background';
    await act(async () => {
      for (const l of env.appListeners) l('background');
      await vi.advanceTimersByTimeAsync(UPDATE_CHECK_FRESH_MS * 3);
    });
    expect(androidDownload).toHaveBeenCalledTimes(1);

    // Return to active: immediately checks because freshness window elapsed.
    env.appState = 'active';
    await act(async () => {
      for (const l of env.appListeners) l('active');
    });
    expect(androidDownload).toHaveBeenCalledTimes(2);

    await act(async () => renderer.unmount());
  });
});
