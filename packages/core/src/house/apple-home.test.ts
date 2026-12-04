import { describe, expect, it } from 'vitest';
import type { HouseCapability, HouseDevice } from '../domain/house.js';
import {
  APPLE_HOME_OFF,
  appleHomeActionAllowed,
  appleHomeCandidate,
  appleHomePermissions,
  appleHomePickedIds,
  appleHomePicksWithin,
  checkAppleHomeWrite,
  EMPTY_APPLE_HOME_PICKS,
  type HouseAppleHomePicks,
  HouseAppleHomeSettings,
  normalizeAppleHomePicks,
} from './apple-home.js';

function cap(
  deviceId: string,
  id: string,
  kind: HouseCapability['kind'],
  extra: { meta?: Partial<HouseCapability['meta']>; readOnly?: boolean; doors?: boolean } = {},
): HouseCapability {
  return {
    id,
    deviceId,
    kind,
    name: kind,
    available: true,
    readOnly: extra.readOnly ?? false,
    seenWith: extra.doors ? 'doors' : 'see',
    actedWith: extra.doors ? 'doors' : kind === 'sensor' || kind === 'binary' ? 'none' : 'use',
    meta: { deviceClass: null, unit: null, min: null, max: null, step: null, ...extra.meta },
    source: {
      engine: 'native',
      sourceId: 'hsr_native1',
      externalId: id,
      deviceExternalId: deviceId,
      entityId: null,
      unregistered: false,
      ambiguous: false,
    },
    state: { available: true, stale: false, lastChanged: '2026-12-01T09:00:00.000Z' },
  } as HouseCapability;
}

function device(id: string, capabilities: HouseCapability[], extra: Partial<HouseDevice> = {}): HouseDevice {
  return {
    id,
    placement: 'room',
    roomId: 'hrm_kitchen',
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
    ...extra,
  } as HouseDevice;
}

const LAMP = device('hdv_lamp', [cap('hdv_lamp', 'hcp_lamp', 'light')]);
const LOCK = device('hdv_lock', [cap('hdv_lock', 'hcp_lock', 'lock', { doors: true })], {
  deviceClass: 'door',
});
const CODED = device(
  'hdv_coded',
  [cap('hdv_coded', 'hcp_coded', 'lock', { doors: true, meta: { needsCode: true } })],
  {
    deviceClass: 'door',
  },
);
const GATE = device(
  'hdv_gate',
  [cap('hdv_gate', 'hcp_gate', 'cover', { doors: true, meta: { deviceClass: 'gate', doorKind: 'cover' } })],
  { deviceClass: 'door' },
);
const PULSE = device(
  'hdv_pulse',
  [cap('hdv_pulse', 'hcp_pulse', 'switch', { doors: true, meta: { doorKind: 'pulse' } })],
  { deviceClass: 'door' },
);

function picks(
  over: Partial<HouseAppleHomePicks['doors']> = {},
  everyday: string[] = [],
): HouseAppleHomePicks {
  return {
    exposedDeviceIds: everyday,
    doors: {
      exposedDeviceIds: ['hdv_lock', 'hdv_coded', 'hdv_gate', 'hdv_pulse'],
      actionPolicy: 'read_only',
      devicePolicies: {},
      ...over,
    },
  };
}

const lockCmd = (command: 'lock' | 'unlock') => ({ kind: 'door' as const, command });

describe('Apple Home write rules', () => {
  it('lets an everyday control of a picked device through as house.act only', () => {
    expect(checkAppleHomeWrite(LAMP, 'hcp_lamp', { kind: 'turn_on' }, picks({}, ['hdv_lamp']))).toEqual({
      allowed: true,
      op: 'house.act',
    });
    expect(checkAppleHomeWrite(LAMP, 'hcp_lamp', { kind: 'turn_on' }, picks())).toMatchObject({
      allowed: false,
      reason: 'not_picked',
    });
    expect(
      checkAppleHomeWrite(LAMP, 'hcp_other', { kind: 'turn_on' }, picks({}, ['hdv_lamp'])),
    ).toMatchObject({
      allowed: false,
    });
    // A door never moves through an everyday command, picked or not.
    expect(checkAppleHomeWrite(LOCK, 'hcp_lock', { kind: 'toggle' }, picks())).toMatchObject({
      allowed: false,
      reason: 'not_a_door',
    });
  });

  it('keeps picked doors read only until the owner allows more', () => {
    expect(checkAppleHomeWrite(LOCK, 'hcp_lock', lockCmd('lock'), picks())).toMatchObject({
      allowed: false,
      reason: 'door_policy',
    });
    const safe = picks({ actionPolicy: 'safe_only' });
    expect(checkAppleHomeWrite(LOCK, 'hcp_lock', lockCmd('lock'), safe)).toEqual({
      allowed: true,
      op: 'house.door',
    });
    expect(checkAppleHomeWrite(LOCK, 'hcp_lock', lockCmd('unlock'), safe)).toMatchObject({
      reason: 'door_policy',
    });
    expect(checkAppleHomeWrite(GATE, 'hcp_gate', { kind: 'door', command: 'open' }, safe)).toMatchObject({
      reason: 'door_policy',
    });

    const acting = picks({ devicePolicies: { hdv_lock: 'allow_act' } });
    expect(checkAppleHomeWrite(LOCK, 'hcp_lock', lockCmd('unlock'), acting)).toEqual({
      allowed: true,
      op: 'house.door',
    });
    // One device's own choice doesn't reach another door.
    expect(checkAppleHomeWrite(GATE, 'hcp_gate', { kind: 'door', command: 'open' }, acting)).toMatchObject({
      allowed: false,
    });
  });

  it('never lets a code lock or a pulse door act from Apple Home', () => {
    const all = picks({ devicePolicies: { hdv_coded: 'allow_act', hdv_pulse: 'allow_act' } });
    expect(checkAppleHomeWrite(CODED, 'hcp_coded', lockCmd('unlock'), all)).toMatchObject({ allowed: false });
    expect(checkAppleHomeWrite(PULSE, 'hcp_pulse', { kind: 'door', command: 'open' }, all)).toMatchObject({
      allowed: false,
    });
  });
});

describe('Apple Home actions inside the commit', () => {
  it('lets through only what the picks allow at the moment the action commits', () => {
    const safe = picks({ actionPolicy: 'safe_only' }, ['hdv_lamp']);
    expect(appleHomeActionAllowed(safe, 'hdv_lamp', null, { kind: 'turn_on' }, false)).toBe(true);
    expect(appleHomeActionAllowed(picks(), 'hdv_lamp', null, { kind: 'turn_on' }, false)).toBe(false);
    expect(appleHomeActionAllowed(safe, 'hdv_lock', 'lock', lockCmd('lock'), false)).toBe(true);
    expect(appleHomeActionAllowed(safe, 'hdv_lock', 'lock', lockCmd('unlock'), false)).toBe(false);
    expect(appleHomeActionAllowed(picks(), 'hdv_lock', 'lock', lockCmd('lock'), false)).toBe(false);
    // A door is never moved by an everyday command, nor a code lock at all.
    expect(appleHomeActionAllowed(safe, 'hdv_lock', 'lock', { kind: 'toggle' }, false)).toBe(false);
    expect(appleHomeActionAllowed(safe, 'hdv_coded', 'lock', lockCmd('lock'), true)).toBe(false);
    // A door not picked as one stays out, whatever its own policy says.
    const unpicked = picks({ exposedDeviceIds: [], devicePolicies: {} });
    expect(appleHomeActionAllowed(unpicked, 'hdv_lock', 'lock', lockCmd('lock'), false)).toBe(false);
  });
});

describe('Apple Home picks', () => {
  it('lists each picked device once, everyday picks first', () => {
    const both = picks({ exposedDeviceIds: ['hdv_lock', 'hdv_lamp'] }, ['hdv_fan', 'hdv_lamp']);
    expect(appleHomePickedIds(both)).toEqual(['hdv_fan', 'hdv_lamp', 'hdv_lock']);
  });

  it('drops repeats, door policies of doors not picked and devices the house no longer has', () => {
    const raw: HouseAppleHomePicks = {
      exposedDeviceIds: ['hdv_lamp', 'hdv_lamp', 'hdv_gone'],
      doors: {
        exposedDeviceIds: ['hdv_lock'],
        actionPolicy: 'safe_only',
        devicePolicies: { hdv_lock: 'allow_act', hdv_gate: 'allow_act' },
      },
    };
    const normal = normalizeAppleHomePicks(raw);
    expect(normal.exposedDeviceIds).toEqual(['hdv_lamp', 'hdv_gone']);
    expect(normal.doors.devicePolicies).toEqual({ hdv_lock: 'allow_act' });
    const within = appleHomePicksWithin(normal, new Set(['hdv_lamp']));
    expect(within.exposedDeviceIds).toEqual(['hdv_lamp']);
    expect(within.doors.exposedDeviceIds).toEqual([]);
    expect(within.doors.devicePolicies).toEqual({});
  });

  it('refuses allow_act as the bridge-wide door rule', () => {
    const bad = {
      enabled: true,
      picks: { ...EMPTY_APPLE_HOME_PICKS, doors: { ...picks().doors, actionPolicy: 'allow_act' } },
    };
    expect(HouseAppleHomeSettings.safeParse(bad).success).toBe(false);
    expect(HouseAppleHomeSettings.safeParse(APPLE_HOME_OFF).success).toBe(true);
  });

  it('gives Apple Home doors only when a picked door can act', () => {
    expect(appleHomePermissions({ picks: picks() }).doors).toBe(false);
    expect(appleHomePermissions({ picks: picks({ actionPolicy: 'safe_only' }) }).doors).toBe(true);
    expect(appleHomePermissions({ picks: picks() })).toMatchObject({ see: true, use: true, cameras: false });
  });

  it('describes how each device can show for the picker', () => {
    expect(appleHomeCandidate(LAMP)).toEqual({ everyday: true, door: null });
    expect(appleHomeCandidate(LOCK)).toEqual({
      everyday: false,
      door: { kind: 'lock', commands: ['lock', 'unlock'] },
    });
    expect(appleHomeCandidate(PULSE)?.door?.commands ?? []).toEqual([]);
    expect(appleHomeCandidate({ ...LAMP, placement: 'technical' } as HouseDevice)).toBeNull();
  });
});
