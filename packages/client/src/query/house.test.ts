import { QueryClient } from '@tanstack/query-core';
import {
  api,
  type HouseAlert,
  type HouseOverview,
  type HousePersonPresence,
  type HousePresenceResponse,
  type HouseRoomDetail,
  type HouseRoomSummary,
} from '@whombat/core';
import { HOUSE_PRESENCE_ALERTS_MINOR, SESSION_PROTOCOL } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import { houseCameraDataUrl, housePresenceAlertsShown } from '../react/house';
import { applyHouseUpdate, installHouseLiveMerge } from './house';
import { queryKeys } from './keys';

function makeRoom(alerts?: HouseAlert[] | null): HouseRoomSummary {
  return {
    id: 'hrm_kitchen',
    groupId: 'hgp_ground',
    name: 'Kitchen',
    icon: null,
    position: 0,
    lightsOn: 1,
    lightsTotal: 2,
    temperature: 20.5,
    tempUnit: 'C',
    humidity: 45,
    deviceCount: 1,
    stale: false,
    ...(alerts != null ? { alerts } : {}),
  };
}

function makeAlert(id: string): HouseAlert {
  return {
    id,
    check: 'house.leak',
    subjectId: 'cap:hcp_leak',
    subjectName: 'Under sink',
    tone: 'bad',
    urgent: true,
    roomId: 'hrm_kitchen',
    roomName: 'Kitchen',
    deviceId: 'hdv_leak',
    capabilityId: 'hcp_leak',
    sourceId: 'hsr_ha',
    since: '2026-12-03T10:00:00.000Z',
  };
}

function makePerson(status: HousePersonPresence['status']): HousePersonPresence {
  return {
    principalId: 'prc_owner',
    name: 'Alex',
    shortName: 'Alex',
    status,
    unknownReason: status === 'unknown' ? 'stale' : null,
    seenAt: '2026-12-03T10:00:00.000Z',
    since: '2026-12-03T10:00:00.000Z',
  };
}

function makeOverview(
  liveVersion: number,
  people: HousePersonPresence[],
  alerts: HouseAlert[] | null,
): HouseOverview {
  return {
    houseId: 'hse_1',
    name: 'Home',
    revision: 1,
    liveVersion,
    serverStartId: 'start_1',
    summary: {
      lightsOn: 1,
      lightsTotal: 2,
      insideTemp: { value: 20.5, unit: 'C', stale: false },
      outsideWeather: null,
      gridPower: null,
      needsLookCount: alerts ? alerts.length : null,
    },
    forYou: [],
    groups: [{ id: 'hgp_ground', name: 'Ground floor', position: 0, rooms: [makeRoom(alerts)] }],
    doors: [],
    technical: [],
    people,
    alerts,
    sourcesNotAnswering: [],
  };
}

describe('House presence, alerts, and camera stills client helpers', () => {
  it('merges live people and alerts onto house.overview, house.presence, and watched rooms', async () => {
    const qc = new QueryClient();
    const unsub = installHouseLiveMerge(qc);
    try {
      const overviewKey = queryKeys.endpoint(api.house.overview, { params: { burrow: 'burrow-hq' } });
      const presenceKey = queryKeys.endpoint(api.house.presence, { params: { burrow: 'burrow-hq' } });
      const roomKey = queryKeys.endpoint(api.house.room, {
        params: { burrow: 'burrow-hq', roomId: 'hrm_kitchen' },
      });

      const initialOverview = makeOverview(1, [makePerson('away')], []);
      qc.setQueryData(overviewKey, initialOverview);

      const initialPresence: HousePresenceResponse = {
        houseId: 'hse_1',
        spot: { lat: 52.37, lon: 4.89, radiusM: 150, label: 'Home' },
        me: {
          sharing: true,
          backgroundAllowed: true,
          status: 'away',
          unknownReason: null,
          seenAt: '2026-12-03T10:00:00.000Z',
          since: '2026-12-03T10:00:00.000Z',
        },
        people: [makePerson('away')],
      };
      qc.setQueryData(presenceKey, initialPresence);

      const initialRoom: HouseRoomDetail = {
        houseId: 'hse_1',
        liveVersion: 1,
        serverStartId: 'start_1',
        room: makeRoom([]),
        devices: [],
        totalDevices: 0,
        nextCursor: null,
        alerts: [],
        sourcesNotAnswering: [],
      };
      qc.setQueryData(roomKey, initialRoom);

      const leak = makeAlert('house.leak:cap:hcp_leak');
      const arrived = makePerson('home');

      applyHouseUpdate(qc, {
        type: 'house.update',
        houseId: 'hse_1',
        revision: 1,
        liveVersion: 3,
        serverStartId: 'start_1',
        seq: 1,
        summary: {
          lightsOn: 1,
          lightsTotal: 2,
          insideTemp: { value: 20.5, unit: 'C', stale: false },
          outsideWeather: null,
          gridPower: null,
          needsLookCount: 1,
        },
        rooms: [makeRoom([leak])],
        people: [arrived],
        alerts: [leak],
        watchedRoom: {
          room: makeRoom([leak]),
          devices: [],
        },
      });

      const patchedOverview = qc.getQueryData<HouseOverview>(overviewKey);
      expect(patchedOverview?.people).toEqual([arrived]);
      expect(patchedOverview?.alerts).toEqual([leak]);
      expect(patchedOverview?.summary.needsLookCount).toBe(1);

      const patchedPresence = qc.getQueryData<HousePresenceResponse>(presenceKey);
      expect(patchedPresence?.people).toEqual([arrived]);

      const patchedRoom = qc.getQueryData<HouseRoomDetail>(roomKey);
      expect(patchedRoom?.room.alerts).toEqual([leak]);
      expect(patchedRoom?.alerts).toEqual([leak]);

      // A slower older overview reply (liveVersion 2 < stamped 3) must not overwrite newer people/alerts.
      await qc.fetchQuery({
        queryKey: overviewKey,
        queryFn: async () => makeOverview(2, [makePerson('away')], []),
      });
      const mergedOverview = qc.getQueryData<HouseOverview>(overviewKey);
      expect(mergedOverview?.people).toEqual([arrived]);
      expect(mergedOverview?.alerts).toEqual([leak]);

      // When the alert clears, the live frame omits `room.alerts`: the watched room's `alerts` clears to `[]`!
      applyHouseUpdate(qc, {
        type: 'house.update',
        houseId: 'hse_1',
        revision: 1,
        liveVersion: 4,
        serverStartId: 'start_1',
        seq: 2,
        summary: {
          lightsOn: 1,
          lightsTotal: 2,
          insideTemp: { value: 20.5, unit: 'C', stale: false },
          outsideWeather: null,
          gridPower: null,
          needsLookCount: 0,
        },
        rooms: [makeRoom(undefined)],
        alerts: [],
        watchedRoom: {
          room: makeRoom(undefined),
          devices: [],
        },
      });
      const clearedRoom = qc.getQueryData<HouseRoomDetail>(roomKey);
      expect(clearedRoom?.room.alerts).toBeUndefined();
      expect(clearedRoom?.alerts).toEqual([]);

      // A stale room reply (liveVersion 3 < stamped 4) carrying the old alert keeps the cleared `[]` list.
      await qc.fetchQuery({
        queryKey: roomKey,
        queryFn: async () => ({
          ...initialRoom,
          liveVersion: 3,
          room: makeRoom([leak]),
          alerts: [leak],
        }),
      });
      const mergedRoomAfterStale = qc.getQueryData<HouseRoomDetail>(roomKey);
      expect(mergedRoomAfterStale?.alerts).toEqual([]);

      // For a viewer without `alerts` permission (`alerts: null`), room updates keep `alerts: null`.
      const noAlertsRoomKey = queryKeys.endpoint(api.house.room, {
        params: { burrow: 'burrow-hq', roomId: 'hrm_kitchen' },
        query: { limit: 20 },
      });
      qc.setQueryData<HouseRoomDetail>(noAlertsRoomKey, {
        ...initialRoom,
        liveVersion: 4,
        room: makeRoom(undefined),
        alerts: null,
      });
      applyHouseUpdate(qc, {
        type: 'house.update',
        houseId: 'hse_1',
        revision: 1,
        liveVersion: 5,
        serverStartId: 'start_1',
        seq: 3,
        summary: {
          lightsOn: 2,
          lightsTotal: 2,
          insideTemp: { value: 20.5, unit: 'C', stale: false },
          outsideWeather: null,
          gridPower: null,
          needsLookCount: null,
        },
        rooms: [{ ...makeRoom(undefined), lightsOn: 2 }],
        watchedRoom: {
          room: { ...makeRoom(undefined), lightsOn: 2 },
          devices: [],
        },
      });
      expect(qc.getQueryData<HouseRoomDetail>(noAlertsRoomKey)?.alerts).toBeNull();
    } finally {
      unsub();
      qc.clear();
    }
  });

  it('gates UI capability checks on HOUSE_PRESENCE_ALERTS_MINOR and formats still data URLs', () => {
    expect(housePresenceAlertsShown(null)).toBe(false);
    expect(housePresenceAlertsShown(undefined)).toBe(false);
    expect(
      housePresenceAlertsShown({
        major: SESSION_PROTOCOL.major,
        minor: HOUSE_PRESENCE_ALERTS_MINOR - 1,
      }),
    ).toBe(false);
    expect(
      housePresenceAlertsShown({
        major: SESSION_PROTOCOL.major,
        minor: HOUSE_PRESENCE_ALERTS_MINOR,
      }),
    ).toBe(true);
    expect(houseCameraDataUrl({ contentType: 'image/jpeg', data: 'abc123' })).toBe(
      'data:image/jpeg;base64,abc123',
    );
  });
});
