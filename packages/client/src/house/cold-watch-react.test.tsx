// @vitest-environment jsdom
import { QueryClient } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { HouseColdWatch } from '@whombat/core';
import type { ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import { WhombatClientProvider } from '../react/context';
import { fakeClient } from '../test/session';
import { createHouseFixtureWorld } from './fixtures';
import { useHouseColdWatchWriter } from './react';

const DEVICE = 'hdv_hrm_bijkeuken_extra_hcp_bijkeuken_freezer';
const CAP = 'hcp_bijkeuken_freezer';
const at = (maxTemp: number): HouseColdWatch => ({ kind: 'freezer', maxTemp, unit: 'C' });

/** The later fixture house, recording each saved limit and holding a save until the test lets it through. */
async function setup() {
  const world = createHouseFixtureWorld({ kind: 'later' });
  const saved: (number | null)[] = [];
  const gates: (() => void)[] = [];
  let holding = false;
  const client = fakeClient(async (url, init) => {
    const req = new Request(new URL(url, 'http://whombat.test'), init);
    if (req.method === 'POST' && new URL(req.url).pathname.endsWith('/house/devices/set')) {
      const body = (await req.clone().json()) as { coldWatch?: { watch: HouseColdWatch | null } };
      saved.push(body.coldWatch?.watch?.maxTemp ?? null);
      if (holding) await new Promise<void>((resolve) => gates.push(resolve));
    }
    return (await world.handle(req)) ?? new Response('{}', { status: 404 });
  });
  await new Promise<void>((resolve) => {
    if (client.session.state().status === 'open') return resolve();
    const off = client.session.onState((s) => {
      if (s.status === 'open') {
        off();
        resolve();
      }
    });
    void client.session.connect();
  });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <WhombatClientProvider client={client} queryClient={qc} connect={false}>
      {children}
    </WhombatClientProvider>
  );
  return {
    wrapper,
    saved,
    hold: () => {
      holding = true;
    },
    release: () => {
      holding = false;
      for (const open of gates.splice(0)) open();
    },
  };
}

describe('the freezer limit writer', () => {
  it('shows each tap at once and saves once after the taps stop, saying Saved once', async () => {
    const env = await setup();
    let saidSaved = 0;
    const hook = renderHook(
      () => useHouseColdWatchWriter('burrow-hq', { onSaved: () => saidSaved++, onError: () => {} }, 40),
      { wrapper: env.wrapper },
    );
    act(() => {
      hook.result.current.set(DEVICE, CAP, at(-13));
      hook.result.current.set(DEVICE, CAP, at(-14));
      hook.result.current.set(DEVICE, CAP, at(-13));
    });
    expect(hook.result.current.watchOf(CAP, at(-12))?.maxTemp).toBe(-13);
    expect(env.saved).toEqual([]);
    await waitFor(() => expect(saidSaved).toBe(1));
    expect(env.saved).toEqual([-13]);
  });

  it('sends a sensor’s saves one after another, so the last tap is the one that stays', async () => {
    const env = await setup();
    const hook = renderHook(
      () => useHouseColdWatchWriter('burrow-hq', { onSaved: () => {}, onError: () => {} }, 40),
      { wrapper: env.wrapper },
    );
    env.hold();
    act(() => hook.result.current.set(DEVICE, CAP, at(-15), { now: true }));
    await waitFor(() => expect(env.saved).toEqual([-15]));
    // The first save is still on its way: the next one waits for it.
    act(() => hook.result.current.set(DEVICE, CAP, null, { now: true }));
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(env.saved).toEqual([-15]);
    env.release();
    await waitFor(() => expect(env.saved).toEqual([-15, null]));
    expect(hook.result.current.watchOf(CAP, at(-12))).toBeNull();
  });
});
