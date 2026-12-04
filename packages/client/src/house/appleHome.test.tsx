// @vitest-environment jsdom
/** House settings → Apple Home in the client: the picks as a draft, the 149 limit, the words, and the code never kept. */
import { QueryClient } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import {
  EMPTY_APPLE_HOME_PICKS,
  type HouseAppleHomeBridgeStatus,
  type HouseAppleHomePicks,
} from '@whombat/core';
import { HOUSE_APPLE_HOME_MINOR, SESSION_PROTOCOL } from '@whombat/protocol/session';
import type { ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import { WhombatClientProvider } from '../react/context';
import { fakeClient } from '../test/session';
import {
  APPLE_HOME_POLL_RUNNING_MS,
  APPLE_HOME_POLL_SOON_MS,
  appleHomeDoorAllowed,
  appleHomeDoorCanAct,
  appleHomeFromHaIds,
  appleHomeOverLimit,
  appleHomePickCount,
  appleHomePollMs,
  appleHomeWithFromHa,
  formatAppleHomeError,
  formatAppleHomeRow,
  formatAppleHomeStatus,
  houseAppleHomeAvailable,
  sameAppleHomePicks,
  setAppleHomeDoor,
  setAppleHomeDoorAllow,
  setAppleHomeEveryday,
} from './appleHome';
import { useHouseAppleHome, useHouseAppleHomeCode, useHouseAppleHomeReset } from './appleHomeReact';
import { createHouseAppleHomeFixtureWorld } from './fixturesAppleHome';

const ids = (n: number) => Array.from({ length: n }, (_, i) => `hdv_d${i}`);

describe('Apple Home picks', () => {
  it('counts each device once and says how many are over 149', () => {
    let picks: HouseAppleHomePicks = { ...EMPTY_APPLE_HOME_PICKS, exposedDeviceIds: ids(149) };
    picks = setAppleHomeDoor(picks, 'hdv_d0', true);
    expect(appleHomePickCount(picks)).toBe(149);
    expect(appleHomeOverLimit(picks)).toBe(0);
    picks = setAppleHomeDoor(picks, 'hdv_gate', true);
    expect(appleHomeOverLimit(picks)).toBe(1);
  });

  it('lets one door act only while it is picked, and drops that choice with the pick', () => {
    let picks = setAppleHomeDoorAllow(EMPTY_APPLE_HOME_PICKS, 'hdv_gate', true);
    expect(appleHomeDoorAllowed(picks, 'hdv_gate')).toBe(false);
    picks = setAppleHomeDoorAllow(setAppleHomeDoor(picks, 'hdv_gate', true), 'hdv_gate', true);
    expect(picks.doors.devicePolicies).toEqual({ hdv_gate: 'allow_act' });
    // Never the bridge-wide default.
    expect(picks.doors.actionPolicy).toBe('read_only');
    picks = setAppleHomeDoor(picks, 'hdv_gate', false);
    expect(picks.doors.devicePolicies).toEqual({});
  });

  it('offers “may also open” only for a door Apple Home could ever move', () => {
    expect(appleHomeDoorCanAct({ door: { kind: 'cover', commands: ['open', 'close'] } })).toBe(true);
    expect(appleHomeDoorCanAct({ door: { kind: 'pulse', commands: [] } })).toBe(false);
    expect(appleHomeDoorCanAct({ door: { kind: 'contact', commands: [] } })).toBe(false);
    expect(appleHomeDoorCanAct({ door: null })).toBe(false);
  });

  it('adds what Home Assistant showed without repeats, and compares picks without their order', () => {
    const picks = setAppleHomeEveryday(EMPTY_APPLE_HOME_PICKS, 'hdv_a', true);
    const next = appleHomeWithFromHa(picks, {
      exposedDeviceIds: ['hdv_a', 'hdv_b'],
      doorDeviceIds: ['hdv_gate'],
    });
    expect(next.exposedDeviceIds).toEqual(['hdv_a', 'hdv_b']);
    expect(next.doors.exposedDeviceIds).toEqual(['hdv_gate']);
    const reordered = { ...next, exposedDeviceIds: ['hdv_b', 'hdv_a'] };
    expect(sameAppleHomePicks(next, reordered)).toBe(true);
    expect(sameAppleHomePicks(next, picks)).toBe(false);
  });

  it('counts a device Home Assistant showed as everyday and as a door once', () => {
    expect(
      appleHomeFromHaIds({ exposedDeviceIds: ['hdv_a', 'hdv_gate'], doorDeviceIds: ['hdv_gate'] }),
    ).toEqual(['hdv_a', 'hdv_gate']);
  });

  it('reads the status again soon while the bridge starts or failed, now and then while it runs, never while off', () => {
    const page = (enabled: boolean, state: HouseAppleHomeBridgeStatus['state']) => ({
      available: true,
      enabled,
      bridge: { state } as HouseAppleHomeBridgeStatus,
    });
    expect(appleHomePollMs(page(true, 'starting'))).toBe(APPLE_HOME_POLL_SOON_MS);
    expect(appleHomePollMs(page(true, 'waiting'))).toBe(APPLE_HOME_POLL_SOON_MS);
    expect(appleHomePollMs(page(true, 'failed'))).toBe(APPLE_HOME_POLL_SOON_MS);
    expect(appleHomePollMs(page(true, 'off'))).toBe(APPLE_HOME_POLL_SOON_MS);
    expect(appleHomePollMs(page(true, 'running'))).toBe(APPLE_HOME_POLL_RUNNING_MS);
    expect(APPLE_HOME_POLL_SOON_MS).toBeLessThanOrEqual(3000);
    expect(appleHomePollMs(page(false, 'off'))).toBe(false);
    expect(appleHomePollMs({ ...page(true, 'running'), available: false })).toBe(false);
    expect(appleHomePollMs(undefined)).toBe(false);
  });

  it('words the row, the status and its own refusals', () => {
    const picks = { ...EMPTY_APPLE_HOME_PICKS, exposedDeviceIds: ['hdv_a', 'hdv_b'] };
    expect(formatAppleHomeRow(true, picks)).toBe('On · 2 devices');
    expect(formatAppleHomeRow(false, picks, 'nl')).toBe('Uit');
    const running = {
      state: 'running',
      problem: null,
      paired: false,
      controllers: [],
      bridgedCount: 2,
    } as const;
    expect(formatAppleHomeStatus(running).line).toBe('2 devices in Apple Home · Not paired yet');
    const failed = { ...running, state: 'failed', problem: 'no_home_network' } as const;
    expect(formatAppleHomeStatus(failed).title).toBe('Not running');
    expect(formatAppleHomeStatus(failed).line).toMatch(/home network/);
    const paused = { ...running, state: 'paused' } as const;
    expect(formatAppleHomeStatus(paused).line).toMatch(/backup/);
    expect(formatAppleHomeStatus(paused, 'nl').line).toMatch(/back-up/);
    expect(formatAppleHomeError('too_many_devices')).toContain('149');
    expect(formatAppleHomeError('already_exists', 'nl')).toContain('ander huis');
    expect(formatAppleHomeError('not_found')).toBeNull();
  });

  it('is the owner’s, from the Apple Home minor', () => {
    const at = { major: SESSION_PROTOCOL.major, minor: HOUSE_APPLE_HOME_MINOR };
    expect(houseAppleHomeAvailable({ protocol: at, owner: true })).toBe(true);
    expect(houseAppleHomeAvailable({ protocol: at, owner: false })).toBe(false);
    expect(houseAppleHomeAvailable({ protocol: { ...at, minor: at.minor - 1 }, owner: true })).toBe(false);
  });
});

describe('Apple Home’s setup code', () => {
  function setup() {
    const world = createHouseAppleHomeFixtureWorld();
    const client = fakeClient(async (url, init) => {
      const res = await world.handle(new Request(new URL(url, 'http://box'), init));
      return res ?? new Response('{}', { status: 404 });
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <WhombatClientProvider client={client} queryClient={queryClient}>
        {children}
      </WhombatClientProvider>
    );
    return { queryClient, wrapper };
  }

  it('never keeps it in the query cache, and holds it only while shown', async () => {
    const { queryClient, wrapper } = setup();
    const { result } = renderHook(
      () => ({ page: useHouseAppleHome('maple'), code: useHouseAppleHomeCode('maple') }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.page.isSuccess).toBe(true));
    expect(result.current.page.data?.bridge.pairing).toBeNull();
    await act(() => result.current.code.show());
    expect(result.current.code.pairing?.setupCode).toBe('284-17-593');
    expect(
      JSON.stringify(
        queryClient
          .getQueryCache()
          .getAll()
          .map((q) => q.state.data),
      ),
    ).not.toContain('284-17-593');
    act(() => result.current.code.hide());
    expect(result.current.code.pairing).toBeNull();
  });

  it('hands a reset’s new code to the screen, never to the mutation’s kept result', async () => {
    const { queryClient, wrapper } = setup();
    const { result } = renderHook(() => useHouseAppleHomeReset('maple'), { wrapper });
    let code: string | null = null;
    await act(async () => {
      await result.current.mutateAsync({
        onPairing: (p) => {
          code = p?.setupCode ?? null;
        },
      });
    });
    expect(code).toBe('531-62-874');
    expect(result.current.data?.pairing).toBeNull();
    expect(
      JSON.stringify(
        queryClient
          .getMutationCache()
          .getAll()
          .map((m) => m.state.data),
      ),
    ).not.toContain('531-62-874');
  });
});
