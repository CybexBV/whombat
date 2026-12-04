import { describe, expect, it } from 'vitest';
import { assistantSetting } from './assistant-settings/index.js';
import { HouseWatchInput, HouseWatchOutput } from './house.js';
import { UploadTarget } from './messages.js';
import { OPERATION_SAFETY, resendAfterNotFound } from './operation-safety.js';
import { API_OPERATIONS, createOperationAllowlist, SESSION_OPERATIONS } from './operations.js';
import {
  HOUSE_ALARM_MINOR,
  HOUSE_HA_AUTOMATIONS_MINOR,
  HOUSE_INVENTORY_MINOR,
  HOUSE_MINOR,
  HOUSE_MOVING_MINOR,
  HOUSE_NATIVE_MINOR,
  SESSION_PROTOCOL,
} from './version.js';

const HOUSE_API_OPS = [
  'house.status',
  'house.overview',
  'house.room',
  'house.device',
  'house.act',
  'house.door',
  'house.forYou.set',
  'house.settings',
  'house.devices',
  'house.setup',
  'house.preview',
  'house.remove',
  'house.rooms.set',
  'house.devices.set',
  'house.people.set',
  'house.alarm.get',
  'house.alarm.set',
] as const;

const HOUSE_NATIVE_API_OPS = [
  'house.native.found',
  'house.native.setupBegin',
  'house.native.setupContinue',
  'house.native.setupCancel',
  'house.native.instances',
  'house.native.instanceRemove',
  'house.native.deviceRemove',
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
  'house.move.haAutomationTurnOff',
] as const;

const HOUSE_INVENTORY_API_OPS = [
  'house.inventory.read',
  'house.inventory.refresh',
  'house.inventory.token',
  'house.inventory.decide',
  'house.inventory.related',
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

describe('Whombat House protocol surface (minor 42, alarm minor 45)', () => {
  it('registers all House API ops and the ephemeral house.watch session op', () => {
    expect(HOUSE_MINOR).toBe(42);
    expect(HOUSE_ALARM_MINOR).toBe(45);
    expect(SESSION_PROTOCOL.minor).toBeGreaterThanOrEqual(HOUSE_ALARM_MINOR);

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

  it('keeps house.door and house.remove never resent while house.act uses receipts', () => {
    expect(OPERATION_SAFETY['house.act']).toEqual({ destructive: false, retry: 'receipt' });
    expect(resendAfterNotFound('house.act')).toBe(true);

    expect(OPERATION_SAFETY['house.door']).toEqual({ destructive: true, retry: 'never' });
    expect(resendAfterNotFound('house.door')).toBe(false);

    expect(OPERATION_SAFETY['house.remove']).toEqual({ destructive: true, retry: 'never' });
    expect(resendAfterNotFound('house.remove')).toBe(false);

    expect(OPERATION_SAFETY['house.watch']).toEqual({ destructive: false, retry: 'never' });
    expect(resendAfterNotFound('house.watch')).toBe(false);

    expect(OPERATION_SAFETY['house.alarm.get']).toEqual({ destructive: false, retry: 'safe' });
    expect(OPERATION_SAFETY['house.alarm.set']).toEqual({ destructive: false, retry: 'receipt' });
  });

  it('excludes all House ops from the assistant settings tools and from member allowlist in step 1a', () => {
    const allowlist = createOperationAllowlist();
    for (const op of [
      ...HOUSE_API_OPS,
      ...HOUSE_NATIVE_API_OPS,
      ...HOUSE_INVENTORY_API_OPS,
      ...HOUSE_HA_AUTOMATIONS_API_OPS,
      ...HOUSE_MOVING_API_OPS,
      'house.watch',
    ]) {
      expect(assistantSetting(op), op).toEqual({ access: 'none' });
      // Members do not receive House ops yet in step 1a, and never receive the inventory.
      expect(allowlist.resolve(op, { enrolled: true, member: true }).ok, op).toBe(false);
      // Owner enrolled sessions resolve every House op.
      expect(allowlist.resolve(op, { enrolled: true, member: false }).ok, op).toBe(true);
    }
  });

  it('registers native House setup ops (HOUSE_NATIVE_MINOR), safety rules, secret flag, and upload target', () => {
    expect(HOUSE_NATIVE_MINOR).toBe(44);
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
    expect(resendAfterNotFound('house.native.instanceRemove')).toBe(false);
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

  it('registers all five House inventory ops at minor 46 with token marked secret and never resent', () => {
    expect(HOUSE_INVENTORY_MINOR).toBe(46);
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

  it('registers all seven HA automation migration ops at minor 47 with safe retry rules', () => {
    expect(HOUSE_HA_AUTOMATIONS_MINOR).toBe(47);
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

  it('registers all ten House moving ops at minor 49 with strict safety and owner-only access', () => {
    expect(HOUSE_MOVING_MINOR).toBe(49);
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
    for (const op of [
      'house.move.switch',
      'house.move.confirm',
      'house.move.rollback',
      'house.move.haAutomationTurnOff',
    ] as const) {
      expect(OPERATION_SAFETY[op], op).toEqual({ destructive: true, retry: 'never' });
      expect(resendAfterNotFound(op), op).toBe(false);
    }
  });
});
