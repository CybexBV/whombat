import type { HouseAppleHomeSettings, HouseDevice, HouseRoom, HouseSnapshot } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { appleHomeHouse } from './apple-home-feeder';

const room = (id: string, name: string) => ({ id, name }) as HouseRoom;
const device = (id: string, roomId: string) => ({ id, roomId, capabilities: [] }) as unknown as HouseDevice;

const SNAPSHOT = {
  houseId: 'hse_test',
  name: 'Home',
  climateLimits: null,
  rooms: [room('hrm_living', 'Living room'), room('hrm_hall', 'Hall')],
  devices: [
    device('hdv_lamp', 'hrm_living'),
    device('hdv_lock', 'hrm_hall'),
    device('hdv_fan', 'hrm_living'),
  ],
} as unknown as HouseSnapshot;

function settings(everyday: string[], doors: string[]): HouseAppleHomeSettings {
  return {
    enabled: true,
    picks: {
      exposedDeviceIds: everyday,
      doors: { exposedDeviceIds: doors, actionPolicy: 'read_only', devicePolicies: {} },
    },
  };
}

describe('what the server hands the Apple Home bridge', () => {
  it('hands over only the picked devices, with every room for their names', () => {
    const house = appleHomeHouse(SNAPSHOT, settings(['hdv_lamp', 'hdv_gone'], ['hdv_lock']));
    expect(house.devices.map((d) => d.id)).toEqual(['hdv_lamp', 'hdv_lock']);
    expect(house.rooms.map((r) => r.id)).toEqual(['hrm_living', 'hrm_hall']);
    expect(house).toMatchObject({ houseName: 'Home', temperatureUnit: 'C', climateLimits: null });
  });

  it('hands over no device when nothing is picked', () => {
    expect(appleHomeHouse(SNAPSHOT, settings([], [])).devices).toEqual([]);
  });
});
