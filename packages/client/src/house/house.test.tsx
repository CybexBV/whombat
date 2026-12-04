// @vitest-environment jsdom
import { QueryClient, type QueryKey } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { api, HOUSE_ERROR_CODES, HOUSE_NAME_KEYS, type HouseStatusResponse } from '@whombat/core';
import { HOUSE_MINOR, HOUSE_SETUP_PREVIEW_MINOR } from '@whombat/protocol/session';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '../http/client';
import { ApiError } from '../http/errors';
import { applyHouseUpdate, installHouseLiveMerge } from '../query/house';
import { endpointKey } from '../query/keys';
import { WhombatClientProvider } from '../react/context';
import type { ApplianceSession, ConnectionState } from '../session/types';
import {
  formatHouseCause,
  formatHouseDoorAction,
  formatHouseDoorConfirm,
  formatHouseDoorState,
  formatHouseError,
  formatHouseName,
  formatHousePower,
  formatHouseRoomLine,
  formatHouseSourceNotAnswering,
  formatHouseStatus,
  formatHouseSummaryParts,
  formatHouseTemp,
  formatHouseWeather,
  HOUSE_PENDING_DELAY_MS,
  houseAvailable,
  houseRefusal,
  houseSetupPreviewAvailable,
  houseShown,
  isHouseStaleRefusal,
} from './index';
import {
  useHouseDevicePages,
  useHouseDevicesSet,
  useHouseRemove,
  useHouseRoomWatch,
  useHouseTapState,
  useHouseWatchReporter,
} from './react';
import {
  clearRememberedHouseStatus,
  configureHouseStatusStorage,
  rememberHouseStatus,
  useHouseStatus,
} from './status';

describe('@whombat/client/house formatting (EN & NL)', () => {
  it('formats HouseStatus values matching the reference wording in EN and NL', () => {
    expect(formatHouseStatus({ kind: 'text', text: 'Charging', powerW: 7400 }, 'en')).toBe(
      'Charging · 7.4 kW',
    );
    expect(formatHouseStatus({ kind: 'text', text: 'Charging', powerW: 7400 }, 'nl')).toBe('Laden · 7,4 kW');
    expect(
      formatHouseStatus({ kind: 'off', since: '2026-12-03T06:35:00.000Z' }, 'en', { timeZone: 'UTC' }),
    ).toBe('Off since 06:35');
    expect(
      formatHouseStatus({ kind: 'off', since: '2026-12-03T06:35:00.000Z' }, 'nl', { timeZone: 'UTC' }),
    ).toBe('Uit sinds 06:35');
    expect(formatHouseStatus({ kind: 'temperature', value: -8, unit: 'C' }, 'en')).toBe('−8°');
    expect(formatHouseStatus({ kind: 'lock', state: 'locked' }, 'en')).toBe('Locked');
    expect(formatHouseStatus({ kind: 'lock', state: 'locked' }, 'nl')).toBe('Op slot');
    expect(formatHouseStatus({ kind: 'cover', state: 'open', position: 40 }, 'en')).toBe('40%');
    expect(formatHouseStatus({ kind: 'unavailable' }, 'en')).toBe('Unavailable');
    expect(formatHouseStatus({ kind: 'unavailable' }, 'nl')).toBe('Niet bereikbaar');
    expect(formatHouseTemp(-8, 'C')).toBe('−8°');
    expect(formatHousePower(1200)).toBe('1.2 kW');
    expect(formatHousePower(420)).toBe('420 W');
  });

  it('formats room lines, summary lines and weather in EN and NL', () => {
    expect(formatHouseRoomLine({ lightsOn: 2, lightsTotal: 4, status: null }, 'en')).toBe('2 lights on');
    expect(formatHouseRoomLine({ lightsOn: 1, lightsTotal: 4, status: null }, 'en')).toBe('1 light on');
    expect(formatHouseRoomLine({ lightsOn: 2, lightsTotal: 4, status: null }, 'nl')).toBe('2 lampen aan');
    expect(formatHouseRoomLine({ lightsOn: 0, lightsTotal: 2, status: null }, 'en')).toBe('Lights off');
    expect(formatHouseRoomLine({ lightsOn: 0, lightsTotal: 2, status: null }, 'nl')).toBe('Lampen uit');
    expect(
      formatHouseRoomLine(
        { lightsOn: 0, lightsTotal: 0, status: { kind: 'text', text: 'Charging', powerW: 7400 } },
        'en',
      ),
    ).toBe('Charging · 7.4 kW');

    const summary = {
      lightsOn: 11,
      lightsTotal: 28,
      insideTemp: { value: 21.4, unit: 'C' as const, stale: false },
      outsideWeather: {
        temp: 4,
        unit: 'C' as const,
        condition: 'cloudy',
        source: 'whombat' as const,
        windBft: 3,
      },
      gridPower: { watts: 1200, direction: 'import' as const, stale: false },
      needsLookCount: null,
    };
    expect(formatHouseSummaryParts(summary, { locale: 'en' })).toEqual([
      '11 lights on',
      '21.4° inside',
      '4° outside, wind 3 Bft',
      '1.2 kW from the grid',
    ]);
    expect(formatHouseSummaryParts(summary, { compact: true, locale: 'en' })).toEqual([
      '11 lights on',
      '21.4° inside',
    ]);
    expect(formatHouseSummaryParts(summary, { locale: 'nl' })).toEqual([
      '11 lampen aan',
      '21,4° binnen',
      '4° buiten, wind 3 Bft',
      '1,2 kW van het net',
    ]);

    expect(
      formatHouseWeather({ temp: 4, unit: 'C', condition: 'partlycloudy_day', source: 'whombat' }, 'en'),
    ).toBe('4° outside, partly cloudy');
    expect(
      formatHouseWeather({ temp: 4, unit: 'C', condition: 'partlycloudy_day', source: 'whombat' }, 'nl'),
    ).toBe('4° buiten, half bewolkt');
    expect(
      formatHouseWeather({ temp: 7, unit: 'C', condition: 'rainy', source: 'homeassistant' }, 'en'),
    ).toBe('7° outside, rainy');
  });

  it('formats causes, doors, source outages, all nameKeys and all error codes in EN and NL', () => {
    expect(
      formatHouseCause(
        {
          kind: 'automation',
          since: '2026-12-03T17:48:00.000Z',
          olderThanDay: false,
          byName: null,
          automationName: 'Lights on at sunset',
          actionId: null,
        },
        null,
        true,
        'en',
        { timeZone: 'UTC' },
      ),
    ).toBe('On since 17:48 · Lights on at sunset');
    expect(
      formatHouseCause(
        {
          kind: 'whombat',
          since: '2026-12-01T17:48:00.000Z',
          olderThanDay: true,
          byName: 'Anna',
          automationName: null,
          actionId: null,
        },
        null,
        true,
        'en',
        { timeZone: 'UTC' },
      ),
    ).toBe('On since Tuesday 17:48 · Anna');
    expect(formatHouseCause(null, null, false, 'en')).toBe('Off');

    expect(
      formatHouseDoorState(
        { doorKind: 'lock', open: null, locked: true, alarmState: null, needsCode: true, available: true },
        'en',
      ),
    ).toBe('Locked · opens with its code');
    expect(formatHouseDoorAction('unlock', 'en')).toBe('Unlock');
    expect(formatHouseDoorConfirm('Poort', 'open', 'en')).toEqual({
      title: 'Open Poort?',
      body: 'Poort opens now.',
      confirm: 'Open',
      cancel: 'Cancel',
    });
    expect(formatHouseDoorConfirm('Achterdeur', 'unlock', 'en')).toEqual({
      title: 'Unlock Achterdeur?',
      body: 'Achterdeur unlocks until someone locks it again.',
      confirm: 'Unlock',
      cancel: 'Cancel',
    });

    expect(
      formatHouseSourceNotAnswering({ name: 'Home Assistant', since: '2026-12-03T18:31:00.000Z' }, 'en', {
        timeZone: 'UTC',
      }),
    ).toEqual({
      title: 'Home Assistant isn’t answering since 18:31',
      subtitle: 'What it said last is shown, dimmed.',
      lastHeard: 'Last heard 18:31',
      settingsButton: 'House settings',
    });

    for (const key of HOUSE_NAME_KEYS) {
      expect(formatHouseName('Fallback', key, null, null, 'en')).not.toBe('Fallback');
      expect(formatHouseName('Fallback', key, null, null, 'nl')).not.toBe('Fallback');
    }
    expect(formatHouseName('Fallback', 'solar_charger', 2, 'L1', 'en')).toBe('Solar charger 2 L1');
    expect(formatHouseName('Custom name', null, null, null, 'nl')).toBe('Custom name');

    for (const code of HOUSE_ERROR_CODES) {
      expect(formatHouseError(code, 'en').length).toBeGreaterThan(0);
      expect(formatHouseError(code, 'nl').length).toBeGreaterThan(0);
    }
    expect(formatHouseError('out_of_range', 'en', { reason: 'device_range' })).toContain('device');
    expect(formatHouseError('out_of_range', 'en', { reason: 'member_limits' })).toContain('limits');
  });

  it('checks protocol gating and parses structured refusals', () => {
    expect(houseAvailable({ protocol: { major: 5, minor: HOUSE_MINOR }, owner: true })).toBe(true);
    expect(houseAvailable({ protocol: { major: 5, minor: HOUSE_MINOR - 1 }, owner: true })).toBe(false);
    expect(houseAvailable({ protocol: { major: 5, minor: HOUSE_MINOR }, owner: false })).toBe(false);
    expect(houseShown({ protocol: { major: 5, minor: HOUSE_MINOR }, owner: true, exists: true })).toBe(true);
    expect(houseShown({ protocol: { major: 5, minor: HOUSE_MINOR }, owner: true, exists: false })).toBe(
      false,
    );
    expect(houseSetupPreviewAvailable({ major: 5, minor: HOUSE_SETUP_PREVIEW_MINOR })).toBe(true);
    expect(houseSetupPreviewAvailable({ major: 5, minor: HOUSE_MINOR })).toBe(false);

    const stale = new ApiError(
      409,
      'conflict',
      'Stale',
      null,
      'house.rooms.set',
      {},
      { code: 'stale', revision: 5 },
    );
    expect(houseRefusal(stale)).toEqual({ code: 'stale', revision: 5, status: 409 });
    expect(isHouseStaleRefusal(stale)).toBe(true);
    const range = new ApiError(
      400,
      'bad_request',
      'Range',
      null,
      'house.act',
      {},
      { code: 'out_of_range', reason: 'device_range' },
    );
    expect(houseRefusal(range)).toEqual({ code: 'out_of_range', reason: 'device_range', status: 400 });
  });
});

function makeFakeSession(
  minor: number,
  onCall: (op: string, input: unknown) => Promise<unknown>,
): ApplianceSession {
  const openState: ConnectionState = {
    status: 'open',
    info: {
      appliance: { id: 'app_1', name: 'Thuis' },
      protocol: { major: 5, minor },
      capabilities: [],
      account: { id: 'acc_1', name: 'Sam', principals: [{ burrowId: 'bur_1', principalId: 'prn_1' }] },
      endpointId: 'ep_1',
      authzGeneration: 1,
      clearCache: false,
      channel: 'app',
      direct: null,
      edition: 'commercial',
    },
  };
  return {
    state: () => openState,
    onState: () => () => {},
    onNotice: () => () => {},
    connect: () => {},
    reconnectNow: () => {},
    close: () => {},
    supports: () => false,
    status: async () => ({ state: 'unknown' }),
    call: (async (op: string | { id: string }, input: unknown) => {
      const opName = typeof op === 'string' ? op : op.id;
      const body = await onCall(opName, input);
      return { status: 200, body };
    }) as unknown as ApplianceSession['call'],
    invoke: (async (op: string, input: unknown) => {
      const result = await onCall(op, input);
      return { status: 200, body: result };
    }) as unknown as ApplianceSession['invoke'],
    subscribe: () => ({ setTopics: () => {}, close: () => {} }),
    openResource: async () => {
      throw new Error('unused');
    },
    upload: async () => {
      throw new Error('unused');
    },
    openCollab: () => null,
    openConsole: () => null,
  };
}

describe('@whombat/client/house React hooks', () => {
  afterEach(() => {
    clearRememberedHouseStatus();
    configureHouseStatusStorage(null);
    vi.useRealTimers();
  });

  it('caches house.status so navigation never jumps while reloading and respects protocol gating', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    let resolveStatus!: (val: unknown) => void;
    const statusPromise = new Promise((r) => {
      resolveStatus = r;
    });
    const session = makeFakeSession(HOUSE_MINOR, async (op) => {
      if (op === 'me.get') {
        return {
          account: { id: 'acc_1', email: 'sam@example.com', name: 'Sam' },
          memberships: [{ burrowId: 'bur_1', burrowSlug: 'thuis', role: 'owner', access: null }],
        };
      }
      if (op === 'house.status') return statusPromise;
      throw new Error(`unexpected op ${op}`);
    });
    const client = createClient({ session });
    qc.setQueryData(endpointKey(api.me.get, {}), {
      account: {
        id: 'acc_1',
        email: 'sam@example.com',
        name: 'Sam',
        title: '',
        createdAt: '2026-01-01T00:00:00Z',
      },
      memberships: [
        {
          burrowId: 'bur_1',
          burrowSlug: 'thuis',
          burrowName: 'Thuis',
          principalId: 'prn_1',
          role: 'owner',
        },
      ],
      preferences: { theme: 'system', timeZone: null },
    });

    rememberHouseStatus('thuis', {
      exists: true,
      houseId: 'hse_1',
      name: 'House',
      role: 'owner',
      permissions: { see: true, use: true, doors: true, cameras: true, alerts: true, technical: true },
    });

    const wrapper = ({ children }: { children: ReactNode }) => (
      <WhombatClientProvider client={client} queryClient={qc}>
        {children}
      </WhombatClientProvider>
    );

    const { result } = renderHook(() => useHouseStatus('thuis'), { wrapper });
    // Immediately shows remembered status while network query is still pending.
    expect(result.current.available).toBe(true);
    expect(result.current.shown).toBe(true);

    resolveStatus({ exists: false });
    await waitFor(() => expect(result.current.shown).toBe(false));
  });

  it('sends house.watch and waits for it to answer before reading house.room', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const calls: string[] = [];
    let releaseWatch!: () => void;
    const watchGate = new Promise<void>((r) => {
      releaseWatch = r;
    });

    const session = makeFakeSession(HOUSE_MINOR, async (op, input) => {
      calls.push(op);
      if (op === 'house.watch') {
        const roomId = (input as { roomId: string | null }).roomId;
        if (roomId) await watchGate;
        return { ok: true, roomId };
      }
      if (op === 'house.room') {
        return {
          houseId: 'hse_1',
          liveVersion: 1,
          serverStartId: 'srv_1',
          room: {
            id: 'hrm_keuken',
            groupId: 'hgp_ruimtes',
            name: 'Keuken',
            icon: 'kitchen',
            position: 0,
            lightsOn: 1,
            lightsTotal: 2,
            temperature: 21.6,
            tempUnit: 'C',
            humidity: null,
            status: null,
            deviceCount: 1,
            stale: false,
          },
          devices: [],
          totalDevices: 0,
          nextCursor: null,
          sourcesNotAnswering: [],
        };
      }
      throw new Error(`unexpected ${op}`);
    });
    const client = createClient({ session });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <WhombatClientProvider client={client} queryClient={qc}>
        {children}
      </WhombatClientProvider>
    );

    const { result, unmount } = renderHook(
      () => {
        const reporter = useHouseWatchReporter();
        return useHouseRoomWatch('thuis', 'hrm_keuken', reporter);
      },
      { wrapper },
    );

    await waitFor(() => expect(calls).toContain('house.watch'));
    // house.room must NOT have been requested while house.watch is still awaiting answer.
    expect(calls).not.toContain('house.room');
    expect(result.current.watchReady).toBe(false);

    releaseWatch();
    await waitFor(() => expect(result.current.room?.name).toBe('Keuken'));
    expect(calls.indexOf('house.watch')).toBeLessThan(calls.indexOf('house.room'));

    unmount();
  });

  it('omits name in house.devices.set unless nameEdited is true (never pins localized nameKey)', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const sentBodies: unknown[] = [];
    const session = makeFakeSession(HOUSE_MINOR, async (op, input) => {
      if (op === 'house.devices.set') {
        sentBodies.push((input as { body: unknown }).body);
        return {
          device: {
            id: 'hdv_1',
            name: 'Solar charger',
            nameKey: 'solar_charger',
            nameNumber: null,
            placement: 'technical',
            roomId: null,
            deviceClass: 'everyday',
            ownerSetClass: true,
            needsClass: false,
            hidden: false,
            available: true,
            ambiguous: false,
            unregistered: false,
            gone: false,
            missingSince: null,
            climateLimits: null,
            engine: 'victron',
            sourceId: 'hsr_1',
            capabilityCount: 2,
            primaryKinds: ['energy'],
            pairedContactId: null,
          },
          removed: false,
        };
      }
      throw new Error(`unexpected ${op}`);
    });
    const client = createClient({ session });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <WhombatClientProvider client={client} queryClient={qc}>
        {children}
      </WhombatClientProvider>
    );

    const { result } = renderHook(() => useHouseDevicesSet('thuis'), { wrapper });
    await act(async () => {
      await result.current.mutateAsync({
        deviceId: 'hdv_1',
        name: 'Zonnelaadregelaar',
        deviceClass: 'everyday',
      });
    });
    expect(sentBodies[0]).toEqual({ deviceId: 'hdv_1', deviceClass: 'everyday' });

    await act(async () => {
      await result.current.mutateAsync({
        deviceId: 'hdv_1',
        name: 'Dak Zuid',
        nameEdited: true,
      });
    });
    expect(sentBodies[1]).toEqual({ deviceId: 'hdv_1', name: 'Dak Zuid' });
  });

  it('shows tap state immediately, flips pending only after 300 ms, and records final outcome', async () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useHouseTapState(HOUSE_PENDING_DELAY_MS));

    let resolveAction!: (r: { actionId: string; outcome: 'done' | 'failed'; errorCode?: 'refused' }) => void;
    const actionPromise = new Promise<{
      actionId: string;
      outcome: 'done' | 'failed';
      errorCode?: 'refused';
    }>((r) => {
      resolveAction = r;
    });

    let pendingRun!: Promise<unknown>;
    act(() => {
      pendingRun = result.current.run('cap_1', true, () => actionPromise);
    });
    // Immediate optimistic feedback, not pending yet.
    expect(result.current.entries.cap_1).toEqual({ optimistic: true, pending: false });

    act(() => {
      vi.advanceTimersByTime(HOUSE_PENDING_DELAY_MS - 1);
    });
    expect(result.current.entries.cap_1?.pending).toBe(false);

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(result.current.entries.cap_1?.pending).toBe(true);

    await act(async () => {
      resolveAction({ actionId: 'hac_1', outcome: 'failed', errorCode: 'refused' });
      await pendingRun;
    });
    expect(result.current.entries.cap_1).toEqual({
      pending: false,
      outcome: { kind: 'failed', errorCode: 'refused', detail: null },
    });
  });

  it('sends a door command once while it is on its way, then lets the next tap through', async () => {
    const { result } = renderHook(() => useHouseTapState(HOUSE_PENDING_DELAY_MS));
    let resolveAction!: (r: { actionId: string; outcome: 'done' }) => void;
    const sent: string[] = [];
    const send = () => {
      sent.push('open');
      return new Promise<{ actionId: string; outcome: 'done' }>((r) => {
        resolveAction = r;
      });
    };

    let first!: Promise<unknown>;
    let second!: Promise<unknown>;
    act(() => {
      first = result.current.runOnce('door:hcp_poort', 'open', send);
      // A second tap in the same moment, before React has drawn the first.
      second = result.current.runOnce('door:hcp_poort', 'open', send);
    });
    expect(sent).toEqual(['open']);
    expect(result.current.busy('door:hcp_poort')).toBe(true);
    await expect(second).resolves.toBeNull();

    await act(async () => {
      resolveAction({ actionId: 'hac_1', outcome: 'done' });
      await first;
    });
    expect(result.current.busy('door:hcp_poort')).toBe(false);

    act(() => {
      void result.current.runOnce('door:hcp_poort', 'open', send);
    });
    expect(sent).toEqual(['open', 'open']);
    await act(async () => {
      resolveAction({ actionId: 'hac_2', outcome: 'done' });
    });
  });

  it('forgets every stored House answer when cleared without a burrow', () => {
    const stored = new Map<string, HouseStatusResponse>([
      ['thuis', { exists: false }],
      ['werk', { exists: false }],
    ]);
    configureHouseStatusStorage({
      get: (burrow) => stored.get(burrow) ?? null,
      set: (burrow, status) => void stored.set(burrow, status),
      clear: (burrow) => void stored.delete(burrow),
      clearAll: () => stored.clear(),
    });
    rememberHouseStatus('thuis', { exists: false });
    clearRememberedHouseStatus();
    // Including the burrow this run never read.
    expect([...stored.keys()]).toEqual([]);
  });

  it('keeps useHouseDevicePages live-merged without throwing when installHouseLiveMerge is active', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const offMerge = installHouseLiveMerge(qc);
    const makeCap = (on: boolean) => ({
      id: 'hcp_1',
      kind: 'light' as const,
      name: 'Spots',
      available: true,
      readOnly: false,
      canAct: true,
      meta: { deviceClass: null, unit: null, min: null, max: null, step: null, matter: true },
      state: { available: true, stale: false, lastChanged: null, on, cause: null },
    });
    const makeDev = (on: boolean) => ({
      id: 'hdv_1',
      roomId: 'hrm_keuken',
      name: 'Spots',
      placement: 'room' as const,
      deviceClass: 'everyday' as const,
      engine: 'homeassistant' as const,
      sourceId: 'hsr_1',
      available: true,
      stale: false,
      capabilities: [makeCap(on)],
      extraReadingCount: 0,
    });
    const session = makeFakeSession(HOUSE_MINOR, async (op) => {
      if (op === 'house.device') {
        return {
          houseId: 'hse_1',
          serverStartId: 'srv_1',
          liveVersion: 1,
          device: makeDev(false),
          allReadings: [makeCap(false)],
          totalReadings: 1,
          nextCursor: null,
          sourcesNotAnswering: [],
        };
      }
      throw new Error(`unexpected ${op}`);
    });
    const client = createClient({ session });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <WhombatClientProvider client={client} queryClient={qc}>
        {children}
      </WhombatClientProvider>
    );

    try {
      const { result } = renderHook(() => useHouseDevicePages('thuis', 'hdv_1'), { wrapper });
      await waitFor(() => expect(result.current.device?.id).toBe('hdv_1'));
      expect(result.current.error).toBeNull();
      expect(result.current.allReadings[0]?.state.on).toBe(false);

      act(() => {
        applyHouseUpdate(qc, {
          type: 'house.update',
          houseId: 'hse_1',
          serverStartId: 'srv_1',
          seq: 1,
          revision: 1,
          liveVersion: 2,
          summary: {
            lightsOn: 1,
            lightsTotal: 1,
            insideTemp: null,
            outsideWeather: null,
            gridPower: null,
            needsLookCount: 0,
          },
          rooms: [],
          watchedRoom: {
            room: {
              id: 'hrm_keuken',
              groupId: 'hgp_1',
              name: 'Keuken',
              icon: 'kitchen',
              position: 0,
              lightsOn: 1,
              lightsTotal: 1,
              temperature: 21,
              tempUnit: 'C',
              humidity: null,
              status: null,
              deviceCount: 1,
              stale: false,
            },
            devices: [makeDev(true)],
          },
        });
      });

      await waitFor(() => expect(result.current.device?.capabilities[0]?.state.on).toBe(true));
      expect(result.current.allReadings[0]?.state.on).toBe(true);
    } finally {
      offMerge();
    }
  });

  it('evicts all cached House queries under the whombat scope when useHouseRemove succeeds', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    // Plain keys: the cached values are stand-ins, only their removal matters here.
    const overviewKey: QueryKey = endpointKey(api.house.overview, { params: { burrow: 'thuis' } });
    const roomKey: QueryKey = endpointKey(api.house.room, { params: { burrow: 'thuis', roomId: 'hrm_1' } });
    const settingsKey: QueryKey = endpointKey(api.house.settings, { params: { burrow: 'thuis' } });
    qc.setQueryData(overviewKey, { houseId: 'hse_1', name: 'House' });
    qc.setQueryData(roomKey, { houseId: 'hse_1' });
    qc.setQueryData(settingsKey, { houseId: 'hse_1' });

    const session = makeFakeSession(HOUSE_MINOR, async (op) => {
      if (op === 'house.remove') return { removed: true };
      throw new Error(`unexpected ${op}`);
    });
    const client = createClient({ session });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <WhombatClientProvider client={client} queryClient={qc}>
        {children}
      </WhombatClientProvider>
    );

    const { result } = renderHook(() => useHouseRemove('thuis'), { wrapper });
    await act(async () => {
      await result.current.mutateAsync({ name: 'House' });
    });

    expect(qc.getQueryData(overviewKey)).toBeUndefined();
    expect(qc.getQueryData(roomKey)).toBeUndefined();
    expect(qc.getQueryData(settingsKey)).toBeUndefined();
    expect(qc.getQueryData(endpointKey(api.house.status, { params: { burrow: 'thuis' } }))).toEqual({
      exists: false,
    });
  });

  it('uses persisted/remembered house.status on cold start before session protocol is known', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(endpointKey(api.me.get, {}), {
      account: {
        id: 'acc_1',
        email: 'sam@example.com',
        name: 'Sam',
        title: '',
        createdAt: '2026-01-01T00:00:00Z',
      },
      memberships: [
        {
          burrowId: 'bur_1',
          burrowSlug: 'thuis',
          burrowName: 'Thuis',
          principalId: 'prn_1',
          role: 'owner',
        },
      ],
      preferences: { theme: 'system', timeZone: null },
    });
    // Hydrated from mobile SecureBox before session handshake reports protocol minor.
    const remembered: HouseStatusResponse = {
      exists: true,
      houseId: 'hse_1',
      name: 'House',
      role: 'owner',
      permissions: { see: true, use: true, doors: true, cameras: true, alerts: true, technical: true },
    };
    qc.setQueryData(endpointKey(api.house.status, { params: { burrow: 'thuis' } }), remembered);

    const calls: string[] = [];
    const connecting: ConnectionState = { status: 'connecting', attempt: 1 };
    const coldSession: ApplianceSession = {
      ...makeFakeSession(HOUSE_MINOR, async (op) => {
        calls.push(op);
        return { exists: true };
      }),
      state: () => connecting,
    };
    const client = createClient({ session: coldSession });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <WhombatClientProvider client={client} queryClient={qc}>
        {children}
      </WhombatClientProvider>
    );

    const { result } = renderHook(() => useHouseStatus('thuis'), { wrapper });
    expect(result.current.shown).toBe(true);
    expect(result.current.exists).toBe(true);
    expect(calls).not.toContain('house.status');
  });
});
