// @vitest-environment jsdom

import { act, renderHook } from '@testing-library/react';
import { HOME_BOX } from '@whombat/home-api/v2/examples';
import { describe, expect, it, vi } from 'vitest';
import type { OwnHomeBox } from '../homeBox/v2/boxes';
import type { HomeAppSession } from '../homeBox/v2/session';
import type { HomeConnection, HomeConnectionState } from '../homeBoxApp/connection';
import { homeBoxHandleOf } from '../homeBoxApp/ownLink';
import { homeRenameRefusalOf, seenOf, useManageHomeReach } from './manage-home-reach';

const home: OwnHomeBox = {
  box: HOME_BOX.key,
  fingerprint: HOME_BOX.fingerprint,
  name: 'Linden Lane',
  handle: homeBoxHandleOf(HOME_BOX.fingerprint),
  address: null,
  ownLink: true,
  host: 'linden.whombat.app',
  device: 'wb-home',
  joined: '2026-12-09T10:00:00+01:00',
};

const openAs = (role: 'owner' | 'admin' | 'member') =>
  ({ phase: 'open', you: { role }, route: {}, api: '2.8', reach: null }) as unknown as HomeConnectionState;

/** A connection whose state the test moves, answering `place.set` with the name it was given. */
function fakeConnection() {
  let state: HomeConnectionState = { phase: 'connecting' };
  const listeners = new Set<() => void>();
  const call = vi.fn(async (name: string, input: { name?: string }) => {
    if (name === 'place.set') return { name: input.name };
    throw { error: { code: 'not_supported' } };
  });
  const session = { state: () => ({ state: 'open' }), call } as unknown as HomeAppSession;
  const connection = {
    box: home.box,
    state: () => state,
    subscribe: (l: () => void) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    session: () => (state.phase === 'open' ? session : null),
  } as unknown as HomeConnection;
  const move = (next: HomeConnectionState) => {
    state = next;
    for (const l of [...listeners]) l();
  };
  return { connection, move, call };
}

describe('Manage’s own sessions to the homes', () => {
  it('a row’s word: open, first try, refused, else away', () => {
    expect(seenOf({ phase: 'connecting' }, false)).toBe('trying');
    expect(seenOf({ phase: 'connecting' }, true)).toBe('away');
    expect(seenOf(openAs('owner'), false)).toBe('open');
    expect(seenOf({ phase: 'refused' } as HomeConnectionState, false)).toBe('refused');
    expect(homeRenameRefusalOf({ error: { code: 'not_allowed' } })).toBe('owners');
    expect(homeRenameRefusalOf({ error: { code: 'unreachable' } })).toBe('away');
    expect(homeRenameRefusalOf(new Error('x'))).toBe('failed');
  });

  it('holds one session per home while shown: Online and the role once it opens; rename for owners and admins', async () => {
    const fake = fakeConnection();
    const release = vi.fn();
    const hold = vi.fn(() => ({ connection: fake.connection, release }));
    const { result, unmount } = renderHook(() => useManageHomeReach({ own: [home], hold }));
    expect(result.current.reach(home.box)?.seen).toBe('trying');
    // Not open: nothing to rename over.
    expect(await result.current.rename(home.box, 'Beach house')).toEqual({ refused: 'away' });
    act(() => fake.move(openAs('member')));
    expect(result.current.reach(home.box)).toMatchObject({ seen: 'open', role: 'member' });
    expect(await result.current.rename(home.box, 'Beach house')).toEqual({ refused: 'owners' });
    act(() => fake.move(openAs('admin')));
    expect(await result.current.rename(home.box, 'Beach house')).toEqual({ name: 'Beach house' });
    expect(fake.call).toHaveBeenCalledWith('place.set', { name: 'Beach house' });
    expect(hold).toHaveBeenCalledTimes(1);
    unmount();
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('forget: off the list at once, tidied while the session is up, then let go', async () => {
    const fake = fakeConnection();
    const release = vi.fn();
    const { result } = renderHook(() =>
      useManageHomeReach({ own: [home], hold: () => ({ connection: fake.connection, release }) }),
    );
    act(() => fake.move(openAs('owner')));
    const order: string[] = [];
    let tidied: (() => void) | null = null;
    const tidy = vi.fn(
      (api: unknown) =>
        new Promise<void>((resolve) => {
          order.push(api ? 'tidy with session' : 'tidy without');
          tidied = resolve;
        }),
    );
    act(() => result.current.forget(home.box, { remove: () => order.push('remove'), tidy }));
    expect(order).toEqual(['remove', 'tidy with session']);
    expect(release).not.toHaveBeenCalled();
    await act(async () => (tidied as (() => void) | null)?.());
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('without a way to hold one, it holds none and knows nothing', () => {
    const { result } = renderHook(() => useManageHomeReach({ own: [home] }));
    expect(result.current.reach(home.box)).toBeUndefined();
  });
});
