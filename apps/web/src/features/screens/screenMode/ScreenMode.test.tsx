/**
 * The screen page sends a Home widget's controls as the screen (docs/decisions/home.md): a switch's tap goes through
 * `screen.control` on the screen's own session, and the screen reads itself again at once to show what the device
 * reports. How a screen paces what it sends and what a control shows meanwhile are the screen package's
 * (packages/screen/src/homeControl.test.ts); the whole journey on the simulator is `visual/screen-home.spec.ts`.
 */
import { fireEvent, render, waitFor, within } from '@testing-library/react';
import { DEFAULT_DESK_SETTINGS, type ScreenApi, type ScreenControlInput } from '@whombat/client/desk';
import { createFakeDesk, defaultFakeDeskWorld, fakeScreenDevice } from '@whombat/client/desk/fake';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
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
