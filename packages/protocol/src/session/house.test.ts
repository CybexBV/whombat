import { describe, expect, it } from 'vitest';
import { assistantSetting } from './assistant-settings/index.js';
import { EnrollDisplayStatusOutput } from './desk-screens.js';
import { ENDPOINT_ENROLLED_VIA } from './enrollment.js';
import {
  HouseRoomScreensAddInput,
  HouseWatchInput,
  HouseWatchOutput,
  isRoomScreenOp,
  ROOM_SCREEN_OPS,
  ScreenHouseActInput,
} from './house.js';
import { Welcome } from './messages.js';
import { OPERATION_SAFETY, resendAfterNotFound } from './operation-safety.js';
import { API_OPERATIONS, createOperationAllowlist, SESSION_OPERATIONS } from './operations.js';
import { HOUSE_MINOR, HOUSE_ROOM_SCREENS_MINOR, HOUSE_SCENES_MINOR, SESSION_PROTOCOL } from './version.js';

const HOUSE_API_OPS = [
  'house.status',
  'house.overview',
  'house.room',
  'house.device',
  'house.act',
  'house.door',
  'house.scenes',
  'house.scene.set',
  'house.scene.remove',
  'house.scene.run',
  'house.forYou.set',
  'house.settings',
  'house.devices',
  'house.setup',
  'house.remove',
  'house.rooms.set',
  'house.devices.set',
  'house.people.set',
] as const;

describe('Whombat House protocol surface (minor 42 and scenes minor 47)', () => {
  it('registers all House API ops and the ephemeral house.watch session op', () => {
    expect(HOUSE_MINOR).toBe(42);
    expect(HOUSE_SCENES_MINOR).toBe(47);
    expect(SESSION_PROTOCOL.minor).toBeGreaterThanOrEqual(HOUSE_SCENES_MINOR);

    for (const op of HOUSE_API_OPS) {
      expect(API_OPERATIONS.has(op), op).toBe(true);
    }

    const watch = SESSION_OPERATIONS.get('house.watch');
    expect(watch).toBeDefined();
    expect(watch?.ephemeral).toBe(true);
    expect(watch?.mutating).toBe(true);
    expect(watch?.retry).toBe('never');

    expect(HouseWatchInput.parse({ roomId: 'hrm_keuken' })).toEqual({ roomId: 'hrm_keuken' });
    expect(HouseWatchInput.parse({ roomId: null })).toEqual({ roomId: null });
    expect(HouseWatchOutput.parse({ ok: true, roomId: null })).toEqual({ ok: true, roomId: null });
  });

  it('classifies house scene ops, keeps house.door and house.remove never resent, and uses receipts for house.act and house.scene.run', () => {
    expect(OPERATION_SAFETY['house.act']).toEqual({ destructive: false, retry: 'receipt' });
    expect(resendAfterNotFound('house.act')).toBe(true);

    expect(OPERATION_SAFETY['house.scenes']).toEqual({ destructive: false, retry: 'safe' });
    expect(OPERATION_SAFETY['house.scene.set']).toEqual({ destructive: false, retry: 'receipt' });
    expect(resendAfterNotFound('house.scene.set')).toBe(true);
    expect(OPERATION_SAFETY['house.scene.remove']).toEqual({ destructive: true, retry: 'receipt' });
    expect(resendAfterNotFound('house.scene.remove')).toBe(false);
    expect(OPERATION_SAFETY['house.scene.run']).toEqual({ destructive: false, retry: 'receipt' });
    expect(resendAfterNotFound('house.scene.run')).toBe(true);

    expect(OPERATION_SAFETY['house.door']).toEqual({ destructive: true, retry: 'never' });
    expect(resendAfterNotFound('house.door')).toBe(false);

    expect(OPERATION_SAFETY['house.remove']).toEqual({ destructive: true, retry: 'never' });
    expect(resendAfterNotFound('house.remove')).toBe(false);

    expect(OPERATION_SAFETY['house.watch']).toEqual({ destructive: false, retry: 'never' });
    expect(resendAfterNotFound('house.watch')).toBe(false);
  });

  it('excludes all House ops from the assistant settings tools and from member allowlist in step 1a', () => {
    const allowlist = createOperationAllowlist();
    for (const op of [...HOUSE_API_OPS, 'house.watch']) {
      expect(assistantSetting(op), op).toEqual({ access: 'none' });
      // Members do not receive House ops yet in step 1a.
      expect(allowlist.resolve(op, { enrolled: true, member: true }).ok, op).toBe(false);
      // Owner enrolled sessions resolve every House op.
      expect(allowlist.resolve(op, { enrolled: true, member: false }).ok, op).toBe(true);
    }
  });
});

describe('Whombat House room screens protocol surface (minor 49)', () => {
  const OWNER_ROOM_SCREEN_OPS = [
    'house.roomScreens.list',
    'house.roomScreens.add',
    'house.roomScreens.update',
    'house.roomScreens.remove',
  ] as const;

  it('registers room-screen ops, welcome.screenKind and enrollment status fields', () => {
    expect(HOUSE_ROOM_SCREENS_MINOR).toBe(49);
    expect(SESSION_PROTOCOL.minor).toBeGreaterThanOrEqual(HOUSE_ROOM_SCREENS_MINOR);
    expect(ENDPOINT_ENROLLED_VIA).toContain('display');
    expect(ENDPOINT_ENROLLED_VIA).not.toContain('room_screen');

    for (const op of [...OWNER_ROOM_SCREEN_OPS, ...ROOM_SCREEN_OPS]) {
      expect(SESSION_OPERATIONS.has(op), op).toBe(true);
      expect(assistantSetting(op), op).toEqual({ access: 'none' });
    }
    expect(isRoomScreenOp('screen.house.state')).toBe(true);
    expect(isRoomScreenOp('screen.house.act')).toBe(true);
    expect(isRoomScreenOp('screen.house.image')).toBe(true);
    expect(isRoomScreenOp('screen.state')).toBe(false);
    expect(isRoomScreenOp('screen.unlock')).toBe(false);

    expect(
      HouseRoomScreensAddInput.parse({ code: 'ABCDFG', name: 'Kitchen tablet', roomId: 'hrm_kitchen' }),
    ).toEqual({
      code: 'ABCDFG',
      name: 'Kitchen tablet',
      roomId: 'hrm_kitchen',
    });

    expect(
      ScreenHouseActInput.parse({
        kind: 'capability',
        deviceId: 'hdv_lamp1',
        capabilityId: 'hcp_lamp1',
        action: { kind: 'turn_on', brightness: 60 },
      }).kind,
    ).toBe('capability');
    expect(ScreenHouseActInput.parse({ kind: 'scene', sceneId: 'hsc_evening' }).kind).toBe('scene');
    // Room screens cannot pass door, temperature, or press actions even at schema level.
    expect(
      ScreenHouseActInput.safeParse({
        kind: 'capability',
        deviceId: 'hdv_lock1',
        capabilityId: 'hcp_lock1',
        action: { kind: 'door', command: 'unlock' },
      }).success,
    ).toBe(false);
    expect(
      ScreenHouseActInput.safeParse({
        kind: 'capability',
        deviceId: 'hdv_therm1',
        capabilityId: 'hcp_therm1',
        action: { kind: 'set_temperature', temperature: 22 },
      }).success,
    ).toBe(false);

    expect(
      EnrollDisplayStatusOutput.parse({
        state: 'added',
        screen: { id: 'hrs_kitchen1', name: 'Kitchen tablet', kind: 'room', roomId: 'hrm_kitchen' },
      }).screen?.kind,
    ).toBe('room');

    expect(Welcome.shape.screenKind.parse('room')).toBe('room');
    expect(Welcome.shape.screenKind.parse('desk')).toBe('desk');
  });

  it('strictly isolates room-screen sessions from desk-screen and app sessions', () => {
    const allowlist = createOperationAllowlist();

    // Room screens resolve ONLY screen.house.*.
    for (const op of ROOM_SCREEN_OPS) {
      expect(allowlist.resolve(op, { enrolled: true, screen: true, roomScreen: true }).ok, op).toBe(true);
      expect(allowlist.resolve(op, { enrolled: true, screen: true }).ok, op).toBe(false);
      expect(allowlist.resolve(op, { enrolled: true, member: false }).ok, op).toBe(false);
      expect(allowlist.resolve(op, { enrolled: true, member: true }).ok, op).toBe(false);
    }

    // Room screens cannot call desk screen ops (unlock/lock/state/image) or app/House ops.
    for (const op of [
      'screen.state',
      'screen.unlock',
      'screen.lock',
      'screen.image',
      'house.overview',
      'house.act',
      'house.door',
      'house.watch',
      'house.roomScreens.list',
      'desk.screens',
      'burrows.list',
    ]) {
      expect(allowlist.resolve(op, { enrolled: true, screen: true, roomScreen: true }).ok, op).toBe(false);
    }

    // Desk screens keep their own ops and cannot call room-screen ops.
    for (const op of ['screen.state', 'screen.unlock', 'screen.lock', 'screen.image']) {
      expect(allowlist.resolve(op, { enrolled: true, screen: true, deskScreen: true }).ok, op).toBe(true);
    }

    // An orphaned display key (neither a desk screen nor a room screen row) fails closed on every op.
    for (const op of [
      'screen.state',
      'screen.unlock',
      'screen.house.state',
      'screen.house.act',
      'house.overview',
      'burrows.list',
      'enroll.display.request',
    ]) {
      expect(
        allowlist.resolve(op, { enrolled: true, screen: true, deskScreen: false, roomScreen: false }).ok,
        op,
      ).toBe(false);
    }

    // Owner app sessions resolve owner management ops; members do not.
    for (const op of OWNER_ROOM_SCREEN_OPS) {
      expect(allowlist.resolve(op, { enrolled: true, member: false }).ok, op).toBe(true);
      expect(allowlist.resolve(op, { enrolled: true, member: true }).ok, op).toBe(false);
    }
  });

  it('classifies room-screen operation safety correctly', () => {
    expect(OPERATION_SAFETY['house.roomScreens.list']).toEqual({ destructive: false, retry: 'safe' });
    expect(OPERATION_SAFETY['house.roomScreens.add']).toEqual({ destructive: false, retry: 'never' });
    expect(OPERATION_SAFETY['house.roomScreens.update']).toEqual({ destructive: false, retry: 'receipt' });
    expect(OPERATION_SAFETY['house.roomScreens.remove']).toEqual({ destructive: true, retry: 'receipt' });
    expect(OPERATION_SAFETY['screen.house.state']).toEqual({ destructive: false, retry: 'safe' });
    expect(OPERATION_SAFETY['screen.house.act']).toEqual({ destructive: false, retry: 'receipt' });
    expect(OPERATION_SAFETY['screen.house.image']).toEqual({ destructive: false, retry: 'safe' });
    expect(resendAfterNotFound('house.roomScreens.add')).toBe(false);
    expect(resendAfterNotFound('house.roomScreens.remove')).toBe(false);
    expect(resendAfterNotFound('screen.house.act')).toBe(true);
  });
});
