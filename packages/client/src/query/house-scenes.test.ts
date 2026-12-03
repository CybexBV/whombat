import { QueryClient } from '@tanstack/query-core';
import type { HouseRoomDetail } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { TOPIC_ENDPOINTS } from './connect';
import { applyHouseReset, applyHouseUpdate, HOUSE_READS } from './house';
import { queryKeys } from './keys';

describe('Whombat House scenes client cache integration', () => {
  it('registers house.scenes in HOUSE_READS and TOPIC_ENDPOINTS.house', () => {
    expect(HOUSE_READS).toContain('house.scenes');
    expect(TOPIC_ENDPOINTS.house).toContain('house.scenes');
  });

  it('invalidates cached house.scenes on house.reset', () => {
    const qc = new QueryClient();
    const key = queryKeys.house.scenes({ params: { burrow: 'burrow-hq' }, query: {} });
    qc.setQueryData(key, {
      houseId: 'hse_1',
      revision: 1,
      liveVersion: 10,
      serverStartId: 'srv_1',
      scenes: [],
      totalScenes: 0,
      nextCursor: null,
    });
    expect(qc.getQueryState(key)?.isInvalidated).toBe(false);

    applyHouseReset(qc, { houseId: 'hse_1', revision: 2, serverStartId: 'srv_1' });

    expect(qc.getQueryState(key)?.isInvalidated).toBe(true);
    qc.clear();
  });

  it('preserves room scenes when live house.update frames patch a watched room', () => {
    const qc = new QueryClient();
    const key = queryKeys.house.room({ params: { burrow: 'burrow-hq', roomId: 'hrm_living' }, query: {} });
    const initial: HouseRoomDetail = {
      houseId: 'hse_1',
      serverStartId: 'srv_1',
      liveVersion: 10,
      room: {
        id: 'hrm_living',
        groupId: 'hrg_ground',
        name: 'Living room',
        icon: null,
        position: 0,
        lightsOn: 0,
        lightsTotal: 1,
        temperature: 20,
        tempUnit: 'C',
        humidity: null,
        deviceCount: 1,
        stale: false,
      },
      devices: [],
      totalDevices: 0,
      nextCursor: null,
      scenes: [
        {
          id: 'hsc_alloff_living',
          name: 'All off',
          roomId: 'hrm_living',
          roomName: 'Living room',
          icon: 'power',
          position: 0,
          builtIn: 'all_off',
          actionCount: 1,
          actions: [],
          canAct: true,
          stale: false,
        },
      ],
      sourcesNotAnswering: [],
    };
    qc.setQueryData(key, initial);

    applyHouseUpdate(qc, {
      type: 'house.update',
      houseId: 'hse_1',
      serverStartId: 'srv_1',
      seq: 1,
      revision: 2,
      liveVersion: 20,
      summary: {
        lightsOn: 1,
        lightsTotal: 1,
        insideTemp: null,
        outsideWeather: null,
        gridPower: null,
        needsLookCount: null,
      },
      rooms: [{ ...initial.room, lightsOn: 1 }],
      watchedRoom: {
        room: { ...initial.room, lightsOn: 1 },
        devices: [],
      },
    });

    const updated = qc.getQueryData<HouseRoomDetail>(key);
    expect(updated?.room.lightsOn).toBe(1);
    expect(updated?.scenes).toEqual(initial.scenes);
    qc.clear();
  });
});
