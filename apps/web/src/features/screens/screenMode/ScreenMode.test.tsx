/**
 * The screen page sends a Home widget's controls as the screen (docs/decisions/home.md): a switch's tap goes through
 * `screen.control` on the screen's own session, and the screen reads itself again at once to show what the device
 * reports. How a screen paces what it sends and what a control shows meanwhile are the screen package's
 * (packages/screen/src/homeControl.test.ts); the whole journey on the simulator is `visual/screen-home.spec.ts`.
 */
import { act, fireEvent, render, waitFor, within } from '@testing-library/react';
import {
  DEFAULT_DESK_SETTINGS,
  type ScreenApi,
  type ScreenControlInput,
  type ScreenLock,
  type ScreenState,
} from '@whombat/client/desk';
import { createFakeDesk, defaultFakeDeskWorld, fakeScreenDevice } from '@whombat/client/desk/fake';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type ScreenModeDeps, ScreenModePage } from './ScreenMode';

/** The kitchen wall's size (a Shelly Wall Display XL): its 8 × 5 grid. */
const WALL = { width: 1280, height: 752 };

describe('the screen page’s Home controls', () => {
  const size = { width: window.innerWidth, height: window.innerHeight };
  beforeEach(() => {
    Object.assign(window, { innerWidth: WALL.width, innerHeight: WALL.height });
  });
  afterEach(() => {
    Object.assign(window, { innerWidth: size.width, innerHeight: size.height });
  });

  it('switches a light in another room as the kitchen wall and shows it once the screen reads it again', async () => {
    const desk = createFakeDesk({
      screens: true,
      world: { ...defaultFakeDeskWorld(), home: true },
      initial: {
        paired: { personId: 'per_mara', name: 'Mara', pairedAt: '2026-10-25T09:00:00Z', pin: '2580' },
        settings: DEFAULT_DESK_SETTINGS,
      },
    });
    const device = fakeScreenDevice(desk, 'end_kitchenwall');
    const sent: ScreenControlInput[] = [];
    let reads = 0;
    let sessions = 0;
    const api: ScreenApi = {
      ...device.screen,
      state: (input) => {
        reads++;
        return device.screen.state(input);
      },
      control: (input) => {
        sent.push(input);
        return device.screen.control?.(input) ?? Promise.reject(new Error('no control'));
      },
    };
    const deps: ScreenModeDeps = {
      enrol: () => {
        throw new Error('already a screen');
      },
      screen: () => {
        sessions++;
        return { api, close() {} };
      },
      load: () => ({ id: 'scr_kitchenwall', name: 'Kitchen wall' }),
      save() {},
      label: 'Shelly Wall Display XL',
      onLeave() {},
    };
    const { unmount } = render(<ScreenModePage deps={deps} />);
    // The living room's lights on the kitchen wall.
    const lights = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-widget="w_wall6"]');
      if (!el) throw new Error('no living room lights yet');
      return el;
    });
    const ceiling = within(lights).getByRole('switch', { name: 'Ceiling' });
    expect(ceiling.getAttribute('aria-checked')).toBe('false');
    const before = reads;
    fireEvent.click(ceiling);
    await waitFor(() => expect(ceiling.getAttribute('aria-checked')).toBe('true'));
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ device: 'living-room-ceiling', control: 'on', value: true });
    // Read again at once, on the same session, so the light's own report shows.
    await waitFor(() => expect(reads).toBeGreaterThan(before));
    expect(sessions).toBe(1);
    await waitFor(() =>
      expect(within(lights).getByRole('switch', { name: 'Ceiling' }).className).not.toMatch(/pend/),
    );
    unmount();
  });
});

function makeScreenState(lock: ScreenLock, etag: string): ScreenState {
  return {
    etag,
    now: new Date().toISOString(),
    screen: { id: 'scr_wall', name: 'Wall', popups: 'all' },
    grid: null,
    calm: null,
    whombat: 'Home',
    assistant: 'Dusty',
    timeZone: 'Europe/Amsterdam',
    lock,
  };
}

describe('ScreenMode auto-relock and PIN pad', () => {
  const size = { width: window.innerWidth, height: window.innerHeight };
  beforeEach(() => {
    Object.assign(window, { innerWidth: WALL.width, innerHeight: WALL.height });
  });
  afterEach(() => {
    vi.useRealTimers();
    Object.assign(window, { innerWidth: size.width, innerHeight: size.height });
  });

  it('retries auto-relock after a transient lock() failure until locked state is confirmed', async () => {
    vi.useFakeTimers({ now: new Date('2026-10-25T10:00:00Z') });
    let locked = false;
    let lockAttempts = 0;
    const api: ScreenApi = {
      state: async () =>
        makeScreenState(
          locked
            ? { state: 'locked', view: 'time', hasPin: true }
            : { state: 'unlocked', view: 'time', hasPin: true },
          locked ? 'e_locked' : 'e_unlocked',
        ),
      lock: async () => {
        lockAttempts += 1;
        if (lockAttempts === 1) throw new Error('network blip');
        locked = true;
        return { state: 'locked', view: 'time', hasPin: true };
      },
      unlock: async () => ({ state: 'unlocked', view: 'time', hasPin: true }),
      image: async () => {
        throw new Error('unused');
      },
    };
    const deps: ScreenModeDeps = {
      enrol: () => {
        throw new Error('unused');
      },
      screen: () => ({ api, close() {} }),
      load: () => ({ id: 'scr_wall', name: 'Wall' }),
      save() {},
      label: 'Wall',
      onLeave() {},
    };

    const { unmount } = render(<ScreenModePage deps={deps} />);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(document.querySelector('[data-screen-mode="screen"]')).toBeTruthy();

    // Advance past the 2-minute inactivity threshold: first lock() attempt fails.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(121_000);
    });
    expect(lockAttempts).toBe(1);
    expect(locked).toBe(false);

    // Advance past the 5s retry backoff: second lock() succeeds and confirms locked.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6_000);
    });
    expect(lockAttempts).toBe(2);
    expect(locked).toBe(true);
    unmount();
  });

  it('opens the PIN pad in a Modal with Escape handling and clears expired backoff automatically', async () => {
    vi.useFakeTimers({ now: new Date('2026-10-25T10:00:00Z') });
    const retryAt = new Date('2026-10-25T10:00:10Z').toISOString();
    let currentLock: ScreenLock = { state: 'locked', view: 'time', hasPin: true };
    let etag = 'e_1';
    const unlock = vi.fn(async (pin: string): Promise<ScreenLock> => {
      if (pin === '1111') {
        currentLock = { state: 'backoff', view: 'time', hasPin: true, retryAt };
        etag = 'e_2';
        return currentLock;
      }
      currentLock = { state: 'unlocked', view: 'time', hasPin: true };
      etag = 'e_3';
      return currentLock;
    });
    const api: ScreenApi = {
      state: async () => makeScreenState(currentLock, etag),
      lock: async () => ({ state: 'locked', view: 'time', hasPin: true }),
      unlock,
      image: async () => {
        throw new Error('unused');
      },
    };
    const deps: ScreenModeDeps = {
      enrol: () => {
        throw new Error('unused');
      },
      screen: () => ({ api, close() {} }),
      load: () => ({ id: 'scr_wall', name: 'Wall' }),
      save() {},
      label: 'Wall',
      onLeave() {},
    };

    const { getByRole, queryByRole, unmount } = render(<ScreenModePage deps={deps} />);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    // Open PIN pad from the lock chip button.
    const lockChip = getByRole('button', { name: /Locked/i });
    fireEvent.click(lockChip);
    const dialog = getByRole('dialog');
    expect(dialog).toBeTruthy();

    // Enter wrong PIN to trigger backoff until 10:00:10.
    for (const d of ['1', '1', '1', '1']) fireEvent.click(within(dialog).getByRole('button', { name: d }));
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Unlock' }));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(unlock).toHaveBeenCalledWith('1111');
    // While in backoff, pressing a digit is ignored.
    fireEvent.click(within(dialog).getByRole('button', { name: '2' }));
    expect(within(dialog).getByText('0 digits')).toBeTruthy();

    // Advance past retryAt: backoff expires automatically without closing/reopening the pad.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(11_000);
    });
    fireEvent.click(within(dialog).getByRole('button', { name: '2' }));
    expect(within(dialog).getByText('1 digits')).toBeTruthy();

    // Escape closes the shared Modal.
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(queryByRole('dialog')).toBeNull();
    unmount();
  });
});
