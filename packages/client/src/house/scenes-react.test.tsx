// @vitest-environment jsdom
import { QueryClient } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { newId } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { HOUSE_MEMBER_SCENES_MINOR, HOUSE_SCENES_MINOR } from '@whombat/protocol/session';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { endpointKey } from '../query/keys';
import { WhombatClientProvider } from '../react/context';
import { fakeClient } from '../test/session';
import { SCENE_RAN_QUIET_MS, useHouseSceneRunner, useHouseScenesAvailable } from './react';

const BURROW = 'burrow-hq';
const SCENE_ID = 'hsc_goedenavond';

function seedMe(queryClient: QueryClient, role: 'owner' | 'member') {
  queryClient.setQueryData(endpointKey(api.me.get, {}), {
    account: {
      id: newId('account'),
      email: 'mara@example.com',
      name: 'Mara',
      title: '',
      createdAt: '2026-01-01T00:00:00.000Z',
    },
    memberships: [
      {
        burrowId: newId('burrow'),
        burrowSlug: BURROW,
        burrowName: 'Home',
        principalId: newId('principal'),
        role,
        ...(role === 'member' ? { access: 'ask' as const, admin: false } : {}),
      },
    ],
    preferences: { theme: 'system', timeZone: null },
  });
}

async function wrapperFor(
  fetchFn: (url: string, init?: RequestInit) => Promise<Response>,
  role: 'owner' | 'member',
  minor: number,
) {
  const client = fakeClient(fetchFn, { fake: { protocolMinor: minor } });
  if (client.session.state().status !== 'open') {
    await new Promise<void>((resolve) => {
      const off = client.session.onState((s) => {
        if (s.status === 'open') {
          off();
          resolve();
        }
      });
      void client.session.connect();
    });
  }
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  seedMe(qc, role);
  return ({ children }: { children: ReactNode }) => (
    <WhombatClientProvider client={client} queryClient={qc} connect={false}>
      {children}
    </WhombatClientProvider>
  );
}

describe('running scenes from a page', () => {
  it('sends one run for a second tap that lands before the first one ends', async () => {
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const runs: unknown[] = [];
    const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).endsWith('/house/scenes/run')) {
        runs.push(init?.body ? JSON.parse(String(init.body)) : null);
        await held;
        return new Response(JSON.stringify({ sceneId: SCENE_ID, outcome: 'done', results: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('{}', { status: 404, headers: { 'content-type': 'application/json' } });
    });
    const wrapper = await wrapperFor(fetchFn, 'owner', HOUSE_MEMBER_SCENES_MINOR);
    const messages: string[] = [];
    const hook = renderHook(() => useHouseSceneRunner(BURROW, 'en', (m) => messages.push(m)), { wrapper });

    let first: Promise<void> = Promise.resolve();
    let second: Promise<void> = Promise.resolve();
    act(() => {
      // Both taps reach the same runner before the page draws again.
      first = hook.result.current.run(SCENE_ID, 'Goedenavond');
      second = hook.result.current.run(SCENE_ID, 'Goedenavond');
    });
    await waitFor(() => expect(runs).toHaveLength(1));
    expect(hook.result.current.busy(SCENE_ID)).toBe(true);

    release();
    await act(async () => {
      await Promise.all([first, second]);
    });
    expect(runs).toEqual([{ sceneId: SCENE_ID }]);
    expect(messages).toHaveLength(1);
    expect(hook.result.current.busy(SCENE_ID)).toBe(false);

    // Right after it ran, a tap again is the same wish: nothing is sent and no second message shows.
    await act(async () => {
      await hook.result.current.run(SCENE_ID, 'Goedenavond');
    });
    expect(runs).toHaveLength(1);
    expect(messages).toHaveLength(1);

    // A while later, the next tap runs it again.
    const later = Date.now() + SCENE_RAN_QUIET_MS + 1;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(later);
    try {
      await act(async () => {
        await hook.result.current.run(SCENE_ID, 'Goedenavond');
      });
    } finally {
      clock.mockRestore();
    }
    expect(runs).toHaveLength(2);
  });

  it('offers scenes to a member only on a box that lets members run them', async () => {
    const fetchFn = async () => new Response('{}', { status: 404 });
    const cases: [role: 'owner' | 'member', minor: number, available: boolean][] = [
      ['owner', HOUSE_SCENES_MINOR, true],
      ['member', HOUSE_SCENES_MINOR, false],
      ['member', HOUSE_MEMBER_SCENES_MINOR - 1, false],
      ['member', HOUSE_MEMBER_SCENES_MINOR, true],
    ];
    for (const [role, minor, available] of cases) {
      const wrapper = await wrapperFor(fetchFn, role, minor);
      const hook = renderHook(() => useHouseScenesAvailable(BURROW), { wrapper });
      expect(hook.result.current, `${role} at ${minor}`).toBe(available);
      hook.unmount();
    }
  });
});
