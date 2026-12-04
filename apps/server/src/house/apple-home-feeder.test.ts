import type {
  HouseAppleHomeSettings,
  HouseCapability,
  HouseDevice,
  HouseRoom,
  HouseSnapshot,
} from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { appleHomeFeedFor, appleHomeHouse, appleHomeSent } from './apple-home-feeder';

const room = (id: string, name: string) => ({ id, name }) as HouseRoom;

function cap(
  deviceId: string,
  id: string,
  kind: HouseCapability['kind'],
  extra: Partial<HouseCapability> = {},
): HouseCapability {
  return {
    id,
    deviceId,
    kind,
    name: kind,
    available: true,
    readOnly: false,
    seenWith: 'see',
    actedWith: 'use',
    meta: { deviceClass: null, unit: null, min: null, max: null, step: null },
    source: {
      engine: 'native',
      sourceId: 'hsr_native1',
      externalId: `${deviceId}/${id}`,
      deviceExternalId: deviceId,
      entityId: null,
      unregistered: false,
      ambiguous: false,
    },
    state: { available: true, stale: false, on: false, lastChanged: '2026-12-01T09:00:00.000Z' },
    ...extra,
  } as HouseCapability;
}

function device(id: string, roomId: string, capabilities: HouseCapability[] = []): HouseDevice {
  return {
    id,
    placement: 'room',
    roomId,
    name: id,
    deviceClass: 'everyday',
    ownerSetClass: false,
    hidden: false,
    available: true,
    stale: false,
    ambiguous: false,
    missingSince: null,
    gone: false,
    climateLimits: null,
    source: {
      engine: 'native',
      sourceId: 'hsr_native1',
      externalId: id,
      deviceExternalId: id,
      entityId: null,
      unregistered: false,
      ambiguous: false,
    },
    capabilities,
  } as HouseDevice;
}

const LAMP = device('hdv_lamp', 'hrm_living', [
  cap('hdv_lamp', 'hcp_light', 'light'),
  // The owner's own setting on the same device: Apple Home never shows it.
  cap('hdv_lamp', 'hcp_setting', 'switch', { seenWith: 'owner', actedWith: 'owner' }),
]);

const SNAPSHOT = {
  houseId: 'hse_test',
  name: 'Home',
  climateLimits: null,
  rooms: [room('hrm_living', 'Living room'), room('hrm_hall', 'Hall')],
  devices: [LAMP, device('hdv_lock', 'hrm_hall'), device('hdv_fan', 'hrm_living')],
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
  it('hands over only the picked devices, in pick order, with every room for their names', () => {
    const house = appleHomeHouse(SNAPSHOT, settings(['hdv_fan', 'hdv_gone', 'hdv_lamp'], ['hdv_lock']));
    // The order the owner picked them in, not the order the database returned them in, so a full bridge keeps the
    // same devices after a restart.
    expect(house.devices.map((d) => d.id)).toEqual(['hdv_fan', 'hdv_lamp', 'hdv_lock']);
    expect(house.rooms.map((r) => r.id)).toEqual(['hrm_living', 'hrm_hall']);
    expect(house).toMatchObject({ houseName: 'Home', temperatureUnit: 'C', climateLimits: null });
  });

  it('leaves out the capabilities Apple Home doesn’t show', () => {
    const house = appleHomeHouse(SNAPSHOT, settings(['hdv_lamp'], []));
    expect(house.devices[0]?.capabilities.map((c) => c.id)).toEqual(['hcp_light']);
  });

  it('hands over no device when nothing is picked', () => {
    expect(appleHomeHouse(SNAPSHOT, settings([], [])).devices).toEqual([]);
  });
});

describe('what the server sends the bridge after a change', () => {
  const picked = settings(['hdv_lamp', 'hdv_fan'], []);
  const withFan = (on: boolean) => ({
    ...SNAPSHOT,
    devices: [
      LAMP,
      device('hdv_fan', 'hrm_living', [
        cap('hdv_fan', 'hcp_fan', 'fan', {
          state: { ...LAMP.capabilities[0]?.state, on } as HouseCapability['state'],
        }),
      ]),
    ],
  });

  it('sends changed states, nothing when nothing changed, and the whole house when its shape changed', () => {
    const before = appleHomeHouse(withFan(false) as HouseSnapshot, picked);
    const sent = appleHomeSent(before);
    expect(appleHomeFeedFor(before, sent)).toBeNull();

    const after = appleHomeHouse(withFan(true) as HouseSnapshot, picked);
    const next = appleHomeFeedFor(after, sent);
    expect(next && 'states' in next ? next.states.map((s) => s.capabilityId) : next).toEqual(['hcp_fan']);

    const renamed = { ...after, houseName: 'Elm Street' };
    expect(appleHomeFeedFor(renamed, sent)).toEqual({ snapshot: renamed });
  });

  it('sends the whole house instead of more states than one update carries', () => {
    const before = appleHomeHouse(withFan(false) as HouseSnapshot, picked);
    const after = appleHomeHouse(withFan(true) as HouseSnapshot, picked);
    expect(appleHomeFeedFor(after, appleHomeSent(before), 0)).toEqual({ snapshot: after });
  });
});
