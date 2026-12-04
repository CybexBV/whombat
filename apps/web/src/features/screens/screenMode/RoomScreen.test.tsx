import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { RoomScreenController } from '@whombat/client/session';
import { FIXTURE_ROOM_SCREEN_STATE } from '@whombat/screen';
import { describe, expect, it, vi } from 'vitest';
import { renderApp } from '../../../test/renderApp';
import { RoomScreenView } from './RoomScreen';

describe('a House room screen on a tablet', () => {
  it('shows its room’s lights, blinds, scenes and camera still, and a tap changes them', async () => {
    const user = userEvent.setup();
    renderApp('/use-as-screen?as=room');
    await screen.findByRole('heading', { name: 'Kitchen', level: 1 });

    const lights = screen.getByRole('region', { name: 'Lights' });
    const off = within(lights)
      .getAllByRole('button')
      .find((b) => b.getAttribute('aria-pressed') === 'false') as HTMLElement;
    expect(off).toBeTruthy();
    const name = off.querySelector('.tileNm')?.textContent ?? '';
    await user.click(off);
    await waitFor(() =>
      expect(
        within(lights)
          .getAllByRole('button')
          .find((b) => b.querySelector('.tileNm')?.textContent === name)
          ?.getAttribute('aria-pressed'),
      ).toBe('true'),
    );

    const blinds = screen.getByRole('region', { name: 'Blinds and windows' });
    const close = within(blinds).getAllByRole('button', { name: /^Close / })[0] as HTMLElement;
    await user.click(close);
    await waitFor(() => expect(within(blinds).getAllByText('Closed').length).toBeGreaterThan(0));

    const scenes = screen.getByRole('region', { name: 'Scenes' });
    expect(within(scenes).getAllByRole('button', { name: /^Run / }).length).toBeGreaterThan(0);
    // The owner's whole-house scenes run from here too.
    expect(within(scenes).getByRole('button', { name: 'Run Good morning' })).toBeTruthy();
    expect(await screen.findByRole('img')).toBeTruthy();
  });

  it('opens a picked gate after a yes on the screen, without a PIN, and leaves a lock locked on Cancel', async () => {
    const user = userEvent.setup();
    renderApp('/use-as-screen?as=room');
    const doors = await screen.findByRole('region', { name: 'Doors and gates' });
    expect(within(doors).getByText(/Garden · Closed/)).toBeTruthy();

    await user.click(within(doors).getByRole('button', { name: 'Open Gate' }));
    const ask = await screen.findByRole('dialog', { name: 'Open Gate?' });
    expect(screen.queryByLabelText(/PIN/)).toBeNull();
    await user.click(within(ask).getByRole('button', { name: 'Open' }));
    await waitFor(() => expect(within(doors).getByText(/Garden · Open/)).toBeTruthy());

    await user.click(within(doors).getByRole('button', { name: 'Unlock Front door' }));
    const unlock = await screen.findByRole('dialog', { name: 'Unlock Front door?' });
    await user.click(within(unlock).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(within(doors).getByText(/Hall · Locked/)).toBeTruthy();
  });

  it('shows the picked calendar’s next events under Today and Tomorrow', async () => {
    renderApp('/use-as-screen?as=room');
    const calendar = await screen.findByRole('region', { name: 'Family' });
    expect(within(calendar).getByText('Today')).toBeTruthy();
    expect(within(calendar).getByText('Tomorrow')).toBeTruthy();
    expect(within(calendar).getByText('Put the bins out')).toBeTruthy();
    expect(within(calendar).getByText('All day')).toBeTruthy();
  });

  it('says when its room is gone and the owner picks one, and keeps what the owner put on it besides', async () => {
    renderApp('/use-as-screen?as=noroom');
    expect(await screen.findByText(/no room yet/)).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Lights' })).toBeNull();
    expect(screen.getByRole('region', { name: 'Doors and gates' })).toBeTruthy();
  });
});

/** A room screen's controller with the fixture room, whose camera still loads as each test says. */
function fakeRoom(loadCameraImage: RoomScreenController['loadCameraImage']) {
  let snap: ReturnType<RoomScreenController['snapshot']> = {
    status: 'ready',
    state: structuredClone(FIXTURE_ROOM_SCREEN_STATE),
    error: null,
  };
  const listeners = new Set<() => void>();
  const controller = {
    snapshot: () => snap,
    onChange: (fn: () => void) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    act: vi.fn(),
    refresh: vi.fn(async () => snap.state),
    loadCameraImage: vi.fn(loadCameraImage),
    close: vi.fn(),
  } as unknown as RoomScreenController;
  return {
    controller,
    camera(next: { deviceId: string; name: string }) {
      const state = snap.state;
      if (!state?.camera) return;
      snap = { ...snap, state: { ...state, camera: { ...state.camera, ...next } } };
      for (const fn of listeners) fn();
    },
  };
}

describe('a room screen’s camera still', () => {
  it('says there is no picture right now when the still can’t be read, instead of keeping an old one', async () => {
    const room = fakeRoom(async () => {
      throw new Error('refused');
    });
    render(<RoomScreenView controller={room.controller} onRemoved={() => {}} />);
    expect(await screen.findByText('No picture right now')).toBeTruthy();
    expect(screen.queryByRole('img')).toBeNull();
  });

  it('never shows the camera before after a switch to another', async () => {
    let next!: (image: { type: 'image/png'; data: string } | null) => void;
    let calls = 0;
    const room = fakeRoom(() => {
      calls += 1;
      if (calls === 1) return Promise.resolve({ type: 'image/png', data: 'iVBORw0KGgo=' });
      return new Promise((r) => {
        next = r;
      });
    });
    render(<RoomScreenView controller={room.controller} onRemoved={() => {}} />);
    expect(await screen.findByRole('img', { name: 'Front door camera' })).toBeTruthy();
    act(() => room.camera({ deviceId: 'hdv_garden_cam', name: 'Garden camera' }));
    // The new camera's still is on its way: the old picture is gone at once.
    await waitFor(() => expect(screen.queryByRole('img')).toBeNull());
    expect(screen.getAllByText('Garden camera').length).toBeGreaterThan(0);
    act(() => next({ type: 'image/png', data: 'iVBORw0KGgo=' }));
    expect(await screen.findByRole('img', { name: 'Garden camera' })).toBeTruthy();
  });
});
