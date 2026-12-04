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
import { memberSessionOp } from './members.js';
import { UploadTarget, Welcome } from './messages.js';
import { OPERATION_SAFETY, resendAfterNotFound } from './operation-safety.js';
import {
  API_OPERATIONS,
  createOperationAllowlist,
  EXPORT_READ_OPS,
  receiptDigest,
  SECRET_API_OPS,
  SESSION_OPERATIONS,
} from './operations.js';
import {
  HOUSE_ALARM_MINOR,
  HOUSE_APPLE_HOME_MINOR,
  HOUSE_AUTOMATIONS_MINOR,
  HOUSE_ENERGY_PICKS_MINOR,
  HOUSE_HA_AUTOMATIONS_MINOR,
  HOUSE_HEATING_MOVES_MINOR,
  HOUSE_HISTORY_MINOR,
  HOUSE_INVENTORY_MINOR,
  HOUSE_MEMBER_SCENES_MINOR,
  HOUSE_MEMBERS_MINOR,
  HOUSE_MINOR,
  HOUSE_MOVING_MINOR,
  HOUSE_NATIVE_MINOR,
  HOUSE_PRESENCE_ALERTS_MINOR,
  HOUSE_PROTECT_MINOR,
  HOUSE_ROOM_SCREENS_MINOR,
  HOUSE_SCENES_MINOR,
  HOUSE_SETUP_FIRST_MINOR,
  SESSION_PROTOCOL,
} from './version.js';

const MEMBER_HOUSE_OPS = [
  'house.status',
  'house.overview',
  'house.room',
  'house.device',
  'house.watch',
  'house.act',
  'house.door',
  'house.forYou.set',
  'house.presence',
  'house.presence.set',
  'house.image',
  'house.scenes',
  'house.scene.run',
] as const;

const OWNER_ONLY_HOUSE_OPS = [
  'house.settings',
  'house.devices',
  'house.setup',
  'house.remove',
  'house.rooms.set',
  'house.devices.set',
  'house.people.set',
  'house.permissions.set',
  'house.scene.set',
  'house.scene.remove',
  'house.alarm.get',
  'house.alarm.set',
] as const;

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
  'house.preview',
  'house.remove',
  'house.rooms.set',
  'house.devices.set',
  'house.people.set',
  'house.permissions.set',
  'house.presence',
  'house.presence.set',
  'house.image',
  'house.alarm.get',
  'house.alarm.set',
] as const;

const HOUSE_INVENTORY_API_OPS = [
  'house.inventory.read',
  'house.inventory.refresh',
  'house.inventory.token',
  'house.inventory.decide',
  'house.inventory.related',
] as const;

const HOUSE_NATIVE_API_OPS = [
  'house.native.found',
  'house.native.setupBegin',
  'house.native.setupContinue',
  'house.native.setupCancel',
  'house.native.instances',
  'house.native.instanceRemove',
  'house.native.configure',
  'house.native.deviceRemove',
  'house.native.release',
] as const;

const HOUSE_HA_AUTOMATIONS_API_OPS = [
  'house.haAutomations.read',
  'house.haAutomations.detail',
  'house.haAutomations.refresh',
  'house.haAutomations.import',
  'house.haAutomations.setEnabled',
  'house.haAutomations.switchOffHa',
  'house.haAutomations.remove',
] as const;

const HOUSE_MOVING_API_OPS = [
  'house.move.matches',
  'house.move.preview',
  'house.move.list',
  'house.move.get',
  'house.move.prepare',
  'house.move.switch',
  'house.move.check',
  'house.move.confirm',
  'house.move.rollback',
] as const;

const HOUSE_APPLE_HOME_API_OPS = [
  'house.appleHome',
  'house.appleHome.set',
  'house.appleHome.devices',
  'house.appleHome.fromHa',
  'house.appleHome.unpair',
  'house.appleHome.reset',
] as const;

const HOUSE_HISTORY_MEMBER_OPS = ['house.history', 'house.energy'] as const;
const HOUSE_HISTORY_OWNER_OPS = ['house.history.import', 'house.history.imports'] as const;
const HOUSE_ENERGY_PICKS_OWNER_OPS = [
  'house.energy.picks',
  'house.energy.candidates',
  'house.energy.picks.set',
] as const;

const HOUSE_AUTOMATION_API_OPS = [
  'house.automations.helpers',
  'house.automations.helperSet',
  'house.automations.sequences',
  'house.automations.sequenceSet',
  'house.automations.presenceSet',
  'house.automations.watch',
  'house.automations.setWatch',
] as const;
describe('Whombat House protocol surface (minors 42 to 49, alarm 55)', () => {
  it('registers all House API ops and the ephemeral house.watch session op', () => {
    expect(HOUSE_MINOR).toBe(42);
    expect(HOUSE_MEMBERS_MINOR).toBe(46);
    expect(HOUSE_SCENES_MINOR).toBe(48);
    expect(HOUSE_PRESENCE_ALERTS_MINOR).toBe(49);
    expect(HOUSE_ALARM_MINOR).toBe(55);
    expect(SESSION_PROTOCOL.minor).toBeGreaterThanOrEqual(HOUSE_ALARM_MINOR);

    for (const op of HOUSE_API_OPS) {
      expect(API_OPERATIONS.has(op), op).toBe(true);
    }

    expect(EXPORT_READ_OPS).toContain('house.image');
    expect(API_OPERATIONS.get('house.image')?.exportable).toBe(true);
    expect(OPERATION_SAFETY['house.presence']).toEqual({ destructive: false, retry: 'safe' });
    expect(SECRET_API_OPS).toContain('house.presence.set');
    const presenceSetSpec = API_OPERATIONS.get('house.presence.set');
    expect(presenceSetSpec?.secret).toBe(true);
    expect(OPERATION_SAFETY['house.presence.set']).toEqual({ destructive: false, retry: 'never' });
    expect(resendAfterNotFound('house.presence.set')).toBe(false);
    // Secret receipt digest ignores presence payload so receipts never leak Home/Away history.
    expect(
      receiptDigest(presenceSetSpec as NonNullable<typeof presenceSetSpec>, {
        params: { burrow: 'home' },
        body: { state: 'home', seenAt: '2026-12-03T10:00:00.000Z' },
      }),
    ).toBe(
      receiptDigest(presenceSetSpec as NonNullable<typeof presenceSetSpec>, {
        params: { burrow: 'home' },
        body: { state: 'away', seenAt: '2026-12-03T11:00:00.000Z' },
      }),
    );
    expect(OPERATION_SAFETY['house.image']).toEqual({ destructive: false, retry: 'safe' });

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

    expect(OPERATION_SAFETY['house.permissions.set']).toEqual({ destructive: false, retry: 'receipt' });
    expect(resendAfterNotFound('house.permissions.set')).toBe(true);

    expect(OPERATION_SAFETY['house.alarm.get']).toEqual({ destructive: false, retry: 'safe' });
    expect(OPERATION_SAFETY['house.alarm.set']).toEqual({ destructive: false, retry: 'receipt' });
  });

  it('excludes all House ops from assistant settings tools and allows only member House ops for members', () => {
    const allowlist = createOperationAllowlist();
    for (const op of [
      ...HOUSE_API_OPS,
      ...HOUSE_INVENTORY_API_OPS,
      ...HOUSE_NATIVE_API_OPS,
      ...HOUSE_HA_AUTOMATIONS_API_OPS,
      ...HOUSE_MOVING_API_OPS,
      ...HOUSE_APPLE_HOME_API_OPS,
      ...HOUSE_AUTOMATION_API_OPS,
      'house.watch',
    ]) {
      expect(assistantSetting(op), op).toEqual({ access: 'none' });
      // Owner enrolled sessions resolve every House op.
      expect(allowlist.resolve(op, { enrolled: true, member: false }).ok, op).toBe(true);
    }
    for (const op of MEMBER_HOUSE_OPS) {
      expect(allowlist.resolve(op, { enrolled: true, member: true }).ok, op).toBe(true);
      expect(allowlist.resolve(op, { enrolled: true, member: true, admin: true }).ok, op).toBe(true);
    }
    // Members never receive the owner's management ops, the inventory, the moving tools or Apple Home.
    for (const op of [
      ...OWNER_ONLY_HOUSE_OPS,
      ...HOUSE_INVENTORY_API_OPS,
      ...HOUSE_HA_AUTOMATIONS_API_OPS,
      ...HOUSE_MOVING_API_OPS,
      ...HOUSE_APPLE_HOME_API_OPS,
    ]) {
      expect(allowlist.resolve(op, { enrolled: true, member: true }).ok, op).toBe(false);
      // Admins cannot manage House or set House permissions either.
      expect(allowlist.resolve(op, { enrolled: true, member: true, admin: true }).ok, op).toBe(false);
    }
  });

  it('lets members list and run scenes from minor 63, never change or delete them', () => {
    expect(HOUSE_MEMBER_SCENES_MINOR).toBe(63);
    expect(SESSION_PROTOCOL.minor).toBeGreaterThanOrEqual(HOUSE_MEMBER_SCENES_MINOR);
    expect(memberSessionOp('house.scenes')).toBe(true);
    expect(memberSessionOp('house.scene.run')).toBe(true);
    expect(memberSessionOp('house.scene.set')).toBe(false);
    expect(memberSessionOp('house.scene.remove')).toBe(false);
  });

  it('registers all five House inventory ops at minor 47 with token marked secret and never resent', () => {
    expect(HOUSE_INVENTORY_MINOR).toBe(47);
    expect(SESSION_PROTOCOL.minor).toBeGreaterThanOrEqual(HOUSE_INVENTORY_MINOR);

    for (const op of HOUSE_INVENTORY_API_OPS) {
      expect(API_OPERATIONS.has(op), op).toBe(true);
    }

    expect(API_OPERATIONS.get('house.inventory.token')?.secret).toBe(true);
    expect(OPERATION_SAFETY['house.inventory.token']).toEqual({ destructive: false, retry: 'never' });
    expect(resendAfterNotFound('house.inventory.token')).toBe(false);

    expect(OPERATION_SAFETY['house.inventory.read']).toEqual({ destructive: false, retry: 'safe' });
    expect(OPERATION_SAFETY['house.inventory.related']).toEqual({ destructive: false, retry: 'safe' });
    expect(OPERATION_SAFETY['house.inventory.refresh']).toEqual({ destructive: false, retry: 'receipt' });
    expect(OPERATION_SAFETY['house.inventory.decide']).toEqual({ destructive: true, retry: 'receipt' });
  });

  it('registers all seven HA automation migration ops at minor 56 with safe retry rules', () => {
    expect(HOUSE_HA_AUTOMATIONS_MINOR).toBe(56);
    expect(SESSION_PROTOCOL.minor).toBeGreaterThanOrEqual(HOUSE_HA_AUTOMATIONS_MINOR);

    for (const op of HOUSE_HA_AUTOMATIONS_API_OPS) {
      expect(API_OPERATIONS.has(op), op).toBe(true);
    }

    expect(OPERATION_SAFETY['house.haAutomations.read']).toEqual({ destructive: false, retry: 'safe' });
    expect(OPERATION_SAFETY['house.haAutomations.detail']).toEqual({ destructive: false, retry: 'safe' });
    expect(OPERATION_SAFETY['house.haAutomations.refresh']).toEqual({ destructive: false, retry: 'receipt' });
    expect(OPERATION_SAFETY['house.haAutomations.import']).toEqual({ destructive: false, retry: 'receipt' });
    expect(OPERATION_SAFETY['house.haAutomations.setEnabled']).toEqual({
      destructive: false,
      retry: 'receipt',
    });
    expect(OPERATION_SAFETY['house.haAutomations.switchOffHa']).toEqual({
      destructive: true,
      retry: 'never',
    });
    expect(OPERATION_SAFETY['house.haAutomations.remove']).toEqual({ destructive: true, retry: 'never' });
    expect(resendAfterNotFound('house.haAutomations.switchOffHa')).toBe(false);
    expect(resendAfterNotFound('house.haAutomations.remove')).toBe(false);
    expect(resendAfterNotFound('house.haAutomations.import')).toBe(true);
  });

  it('registers all nine House moving ops at minor 57 with strict safety and owner-only access', () => {
    expect(HOUSE_MOVING_MINOR).toBe(57);
    expect(SESSION_PROTOCOL.minor).toBeGreaterThanOrEqual(HOUSE_MOVING_MINOR);

    for (const op of HOUSE_MOVING_API_OPS) {
      expect(API_OPERATIONS.has(op), op).toBe(true);
      expect(assistantSetting(op), op).toEqual({ access: 'none' });
    }

    for (const op of [
      'house.move.matches',
      'house.move.preview',
      'house.move.list',
      'house.move.get',
    ] as const) {
      expect(OPERATION_SAFETY[op], op).toEqual({ destructive: false, retry: 'safe' });
    }
    for (const op of ['house.move.prepare', 'house.move.check'] as const) {
      expect(OPERATION_SAFETY[op], op).toEqual({ destructive: false, retry: 'receipt' });
    }
    for (const op of ['house.move.switch', 'house.move.confirm', 'house.move.rollback'] as const) {
      expect(OPERATION_SAFETY[op], op).toEqual({ destructive: true, retry: 'never' });
      expect(resendAfterNotFound(op), op).toBe(false);
    }
  });

  it('registers HOUSE_PROTECT_MINOR for UniFi Protect moving and capabilities', () => {
    expect(HOUSE_PROTECT_MINOR).toBe(81);
    expect(SESSION_PROTOCOL.minor).toBeGreaterThanOrEqual(HOUSE_PROTECT_MINOR);
  });
});

describe('Whombat House room screens protocol surface (minor 50)', () => {
  const OWNER_ROOM_SCREEN_OPS = [
    'house.roomScreens.list',
    'house.roomScreens.add',
    'house.roomScreens.update',
    'house.roomScreens.remove',
  ] as const;

  it('registers room-screen ops, welcome.screenKind and enrollment status fields', () => {
    expect(HOUSE_ROOM_SCREENS_MINOR).toBe(50);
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

  it('registers native House setup ops (HOUSE_NATIVE_MINOR), safety rules, secret flag, and upload target', () => {
    expect(HOUSE_NATIVE_MINOR).toBe(53);
    expect(SESSION_PROTOCOL.minor).toBeGreaterThanOrEqual(HOUSE_NATIVE_MINOR);

    for (const op of HOUSE_NATIVE_API_OPS) {
      expect(API_OPERATIONS.has(op), op).toBe(true);
    }

    expect(OPERATION_SAFETY['house.native.found']).toEqual({ destructive: false, retry: 'safe' });
    expect(OPERATION_SAFETY['house.native.instances']).toEqual({ destructive: false, retry: 'safe' });
    expect(OPERATION_SAFETY['house.native.setupBegin']).toEqual({ destructive: false, retry: 'never' });
    expect(OPERATION_SAFETY['house.native.setupContinue']).toEqual({ destructive: false, retry: 'never' });
    expect(OPERATION_SAFETY['house.native.setupCancel']).toEqual({ destructive: false, retry: 'never' });
    expect(OPERATION_SAFETY['house.native.instanceRemove']).toEqual({ destructive: true, retry: 'never' });
    expect(OPERATION_SAFETY['house.native.release']).toEqual({ destructive: false, retry: 'never' });
    expect(resendAfterNotFound('house.native.instanceRemove')).toBe(false);
    expect(OPERATION_SAFETY['house.native.configure']).toEqual({ destructive: false, retry: 'never' });
    expect(resendAfterNotFound('house.native.configure')).toBe(false);
    expect(SESSION_PROTOCOL.minor).toBeGreaterThanOrEqual(HOUSE_HEATING_MOVES_MINOR);
    expect(SESSION_PROTOCOL.minor).toBeGreaterThanOrEqual(HOUSE_SETUP_FIRST_MINOR);
    expect(HOUSE_SETUP_FIRST_MINOR).toBeGreaterThan(HOUSE_HEATING_MOVES_MINOR);
    expect(OPERATION_SAFETY['house.native.deviceRemove']).toEqual({ destructive: true, retry: 'never' });
    expect(resendAfterNotFound('house.native.deviceRemove')).toBe(false);
    expect(API_OPERATIONS.get('house.native.setupContinue')?.secret).toBe(true);

    expect(
      UploadTarget.parse({
        type: 'house-setup-file',
        burrow: 'burrow-hq',
        setupId: 'set_abc123',
        name: 'home.knxproj',
      }),
    ).toMatchObject({ type: 'house-setup-file', setupId: 'set_abc123', name: 'home.knxproj' });
    expect(
      UploadTarget.safeParse({
        type: 'house-setup-file',
        burrow: 'burrow-hq',
        setupId: '../evil',
        name: 'home.knxproj',
      }).success,
    ).toBe(false);
  });

  it('registers the Apple Home ops (HOUSE_APPLE_HOME_MINOR) with their safety and the setup code as a secret', () => {
    expect(HOUSE_APPLE_HOME_MINOR).toBe(58);
    expect(SESSION_PROTOCOL.minor).toBeGreaterThanOrEqual(HOUSE_APPLE_HOME_MINOR);
    for (const op of HOUSE_APPLE_HOME_API_OPS) {
      expect(API_OPERATIONS.has(op), op).toBe(true);
    }
    expect(OPERATION_SAFETY['house.appleHome']).toEqual({ destructive: false, retry: 'safe' });
    expect(OPERATION_SAFETY['house.appleHome.devices']).toEqual({ destructive: false, retry: 'safe' });
    expect(OPERATION_SAFETY['house.appleHome.fromHa']).toEqual({ destructive: false, retry: 'safe' });
    expect(OPERATION_SAFETY['house.appleHome.set']).toEqual({ destructive: false, retry: 'receipt' });
    expect(OPERATION_SAFETY['house.appleHome.unpair']).toEqual({ destructive: true, retry: 'never' });
    expect(OPERATION_SAFETY['house.appleHome.reset']).toEqual({ destructive: true, retry: 'never' });
    expect(resendAfterNotFound('house.appleHome.reset')).toBe(false);
    // The setup code lets an Apple device pair with the house: it travels only in secret ops.
    expect(API_OPERATIONS.get('house.appleHome')?.secret).toBe(true);
    expect(API_OPERATIONS.get('house.appleHome.reset')?.secret).toBe(true);
    expect(API_OPERATIONS.get('house.appleHome.set')?.secret).toBe(false);
  });

  it('registers House history and energy ops at minor 59 with member read access and owner-only import', () => {
    expect(HOUSE_HISTORY_MINOR).toBe(59);
    expect(SESSION_PROTOCOL.minor).toBeGreaterThanOrEqual(HOUSE_HISTORY_MINOR);

    const allowlist = createOperationAllowlist();
    for (const op of [...HOUSE_HISTORY_MEMBER_OPS, ...HOUSE_HISTORY_OWNER_OPS]) {
      expect(API_OPERATIONS.has(op), op).toBe(true);
      expect(assistantSetting(op), op).toEqual({ access: 'none' });
      expect(allowlist.resolve(op, { enrolled: true, member: false }).ok, op).toBe(true);
    }

    for (const op of HOUSE_HISTORY_MEMBER_OPS) {
      expect(allowlist.resolve(op, { enrolled: true, member: true }).ok, op).toBe(true);
    }
    for (const op of HOUSE_HISTORY_OWNER_OPS) {
      expect(allowlist.resolve(op, { enrolled: true, member: true }).ok, op).toBe(false);
    }

    expect(OPERATION_SAFETY['house.history']).toEqual({ destructive: false, retry: 'safe' });
    expect(OPERATION_SAFETY['house.energy']).toEqual({ destructive: false, retry: 'safe' });
    expect(OPERATION_SAFETY['house.history.import']).toEqual({ destructive: false, retry: 'receipt' });
    expect(OPERATION_SAFETY['house.history.imports']).toEqual({ destructive: false, retry: 'safe' });
  });

  it('registers House energy meter picks ops at HOUSE_ENERGY_PICKS_MINOR as owner-only', () => {
    expect(HOUSE_ENERGY_PICKS_MINOR).toBeGreaterThan(HOUSE_HISTORY_MINOR);
    expect(SESSION_PROTOCOL.minor).toBeGreaterThanOrEqual(HOUSE_ENERGY_PICKS_MINOR);

    const allowlist = createOperationAllowlist();
    for (const op of HOUSE_ENERGY_PICKS_OWNER_OPS) {
      expect(API_OPERATIONS.has(op), op).toBe(true);
      expect(assistantSetting(op), op).toEqual({ access: 'none' });
      expect(allowlist.resolve(op, { enrolled: true, member: false }).ok, op).toBe(true);
      expect(allowlist.resolve(op, { enrolled: true, member: true }).ok, op).toBe(false);
    }

    expect(OPERATION_SAFETY['house.energy.picks']).toEqual({ destructive: false, retry: 'safe' });
    expect(OPERATION_SAFETY['house.energy.candidates']).toEqual({ destructive: false, retry: 'safe' });
    expect(OPERATION_SAFETY['house.energy.picks.set']).toEqual({ destructive: false, retry: 'receipt' });
  });

  it('registers house automation supporting ops (HOUSE_AUTOMATIONS_MINOR) as owner-only with receipt/read safety', () => {
    expect(HOUSE_AUTOMATIONS_MINOR).toBe(60);
    expect(SESSION_PROTOCOL.minor).toBeGreaterThanOrEqual(HOUSE_AUTOMATIONS_MINOR);

    for (const op of HOUSE_AUTOMATION_API_OPS) {
      expect(API_OPERATIONS.has(op), op).toBe(true);
    }

    expect(OPERATION_SAFETY['house.automations.helpers']).toEqual({ destructive: false, retry: 'safe' });
    expect(OPERATION_SAFETY['house.automations.sequences']).toEqual({ destructive: false, retry: 'safe' });
    expect(OPERATION_SAFETY['house.automations.watch']).toEqual({ destructive: false, retry: 'safe' });
    expect(OPERATION_SAFETY['house.automations.helperSet']).toEqual({ destructive: false, retry: 'receipt' });
    expect(OPERATION_SAFETY['house.automations.sequenceSet']).toEqual({
      destructive: false,
      retry: 'receipt',
    });
    expect(OPERATION_SAFETY['house.automations.presenceSet']).toEqual({
      destructive: false,
      retry: 'receipt',
    });
    expect(OPERATION_SAFETY['house.automations.setWatch']).toEqual({ destructive: false, retry: 'receipt' });
  });
});
