// @vitest-environment jsdom
/**
 * Client helpers and React hooks for moving a device off Home Assistant (`@whombat/client/house-moving` and
 * `@whombat/client/house-moving/react`).
 */
import { QueryClient } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { HouseMoveRecord } from '@whombat/core';
import { HOUSE_MOVING_MINOR, SESSION_PROTOCOL } from '@whombat/protocol/session';
import type { ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import { ApiError } from '../http/errors';
import { WhombatClientProvider } from '../react/context';
import { fakeClient } from '../test/session';
import { houseMoveNext, houseMoveRefusal, houseMoveSteps, houseMovingAvailable } from './index';
import { useHouseMovePreview, useSwitchHouseMove, useTurnOffMoveHaAutomation } from './react';

const BURROW = 'maple';
const MOVE_ID = 'hmv_move000001';

const record = (over: Partial<HouseMoveRecord> = {}): HouseMoveRecord => ({
  id: MOVE_ID,
  houseId: 'hse_home000001',
  scope: 'device',
  state: 'prepared',
  haSourceId: 'hsr_homeassist01',
  nativeSourceId: 'hsr_nativehue01',
  nativeIntegration: 'hue',
  sharing: 'shared',
  deviceIds: ['hdv_lamp000001'],
  devices: [],
  dependants: {
    haAccessDenied: false,
    haAutomations: [],
    haScripts: [],
    haScenes: [],
    haGroups: [],
    haAreas: [],
    appleHomeBridges: [],
    whombatScenes: [],
    whombatForYouCount: 0,
    whombatScreens: [],
    whombatAutomations: [],
  },
  checkResult: null,
  haAutomationHandoffs: [],
  rewrittenAutomationIds: [],
  canRollback: true,
  createdById: 'prn_mara',
  createdAt: '2026-12-04T08:00:00.000Z',
  updatedAt: '2026-12-04T08:00:00.000Z',
  switchedAt: null,
  checkedAt: null,
  confirmedAt: null,
  rolledBackAt: null,
  ...over,
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function wrap(fetch: Parameters<typeof fakeClient>[0]) {
  const client = fakeClient(fetch);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <WhombatClientProvider client={client} queryClient={queryClient}>
      {children}
    </WhombatClientProvider>
  );
  return wrapper;
}

describe('house moving helpers', () => {
  it('is offered to the owner on a box that knows it', () => {
    expect(houseMovingAvailable({ protocol: SESSION_PROTOCOL, owner: true })).toBe(
      SESSION_PROTOCOL.minor >= HOUSE_MOVING_MINOR,
    );
    expect(houseMovingAvailable({ protocol: { major: 5, minor: HOUSE_MOVING_MINOR }, owner: false })).toBe(
      false,
    );
    expect(houseMovingAvailable({ protocol: { major: 5, minor: HOUSE_MOVING_MINOR - 1 }, owner: true })).toBe(
      false,
    );
    expect(houseMovingAvailable({ protocol: null, owner: true })).toBe(false);
  });

  it('reads the declared refusal of a move op, and nothing else', () => {
    const refusal = (code: string) =>
      new ApiError(
        409,
        'conflict',
        'x',
        { error: { code: 'conflict', details: { code } } },
        'house.move.switch',
      );
    expect(houseMoveRefusal(refusal('native_device_missing'))).toBe('native_device_missing');
    expect(houseMoveRefusal(refusal('made_up'))).toBeNull();
    expect(houseMoveRefusal(new Error('x'))).toBeNull();
  });

  it('shows the steps behind a move done, the next one current, and a move moved back undone', () => {
    expect(houseMoveSteps(record()).map((s) => s.state)).toEqual(['done', 'current', 'waiting', 'waiting']);
    const switched = record({ state: 'switched', switchedAt: '2026-12-04T08:05:00.000Z' });
    expect(houseMoveSteps(switched).map((s) => s.state)).toEqual(['done', 'done', 'current', 'waiting']);
    expect(houseMoveSteps(switched)[1]?.at).toBe('2026-12-04T08:05:00.000Z');
    expect(houseMoveSteps(record({ state: 'confirmed' })).every((s) => s.state === 'done')).toBe(true);
    expect(houseMoveSteps(record({ state: 'rolled_back' })).every((s) => s.state === 'undone')).toBe(true);
    expect(houseMoveNext(record())).toEqual({ next: 'switch', moveBack: true });
    expect(houseMoveNext(record({ state: 'checked' }))).toEqual({ next: 'confirm', moveBack: true });
    expect(houseMoveNext(record({ state: 'confirmed', canRollback: false }))).toEqual({
      next: null,
      moveBack: false,
    });
  });
});

describe('house moving hooks', () => {
  it('waits for the move sheet before it previews', async () => {
    const calls: string[] = [];
    const wrapper = wrap(async (url) => {
      calls.push(new URL(url, 'http://box').pathname);
      throw new Error('unexpected');
    });
    const { result } = renderHook(() => useHouseMovePreview(BURROW, null), { wrapper });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
    expect(result.current.fetchStatus).toBe('idle');
    expect(calls).toEqual([]);
  });

  it('switches a move by its id', async () => {
    const calls: { method: string; path: string }[] = [];
    const wrapper = wrap(async (url, init) => {
      const path = new URL(url, 'http://box').pathname;
      calls.push({ method: init?.method ?? 'GET', path });
      return json({ move: record({ state: 'switched' }) });
    });
    const { result } = renderHook(() => useSwitchHouseMove(BURROW), { wrapper });
    await act(async () => {
      await result.current.mutateAsync({ moveId: MOVE_ID });
    });
    await waitFor(() => expect(result.current.data?.move.state).toBe('switched'));
    expect(calls).toContainEqual({
      method: 'POST',
      path: `/api/v1/burrows/${BURROW}/house/moves/${MOVE_ID}/switch`,
    });
  });

  it('asks for the owner’s yes when it switches a Home Assistant automation off', async () => {
    let sent: unknown = null;
    const wrapper = wrap(async (_url, init) => {
      sent = JSON.parse(String(init?.body));
      return json({
        move: record({ state: 'confirmed', canRollback: false }),
        handoff: {
          moveId: MOVE_ID,
          haSourceId: 'hsr_homeassist01',
          haAutomationEntityId: 'automation.lamp_at_sunset',
          haAutomationName: 'Lamp at sunset',
          replacementAutomationId: null,
          replacementOn: true,
          status: 'manual_required',
          haContextId: null,
          turnedOffAt: null,
          updatedAt: '2026-12-04T09:00:00.000Z',
        },
        outcome: 'manual_required',
      });
    });
    const { result } = renderHook(() => useTurnOffMoveHaAutomation(BURROW), { wrapper });
    await act(async () => {
      await result.current.mutateAsync({
        moveId: MOVE_ID,
        haAutomationEntityId: 'automation.lamp_at_sunset',
        confirm: true,
      });
    });
    expect(sent).toEqual({ haAutomationEntityId: 'automation.lamp_at_sunset', confirm: true });
    await waitFor(() => expect(result.current.data?.outcome).toBe('manual_required'));
  });
});
