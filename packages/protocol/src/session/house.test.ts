import { describe, expect, it } from 'vitest';
import { assistantSetting } from './assistant-settings/index.js';
import { HouseWatchInput, HouseWatchOutput } from './house.js';
import { OPERATION_SAFETY, resendAfterNotFound } from './operation-safety.js';
import { API_OPERATIONS, createOperationAllowlist, SESSION_OPERATIONS } from './operations.js';
import { HOUSE_MEMBERS_MINOR, HOUSE_MINOR, SESSION_PROTOCOL } from './version.js';

const MEMBER_HOUSE_OPS = [
  'house.status',
  'house.overview',
  'house.room',
  'house.device',
  'house.watch',
  'house.act',
  'house.door',
  'house.forYou.set',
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
] as const;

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
  'house.remove',
  'house.rooms.set',
  'house.devices.set',
  'house.people.set',
  'house.permissions.set',
] as const;

describe('Whombat House protocol surface (minors 42 & 43)', () => {
  it('registers all House API ops and the ephemeral house.watch session op', () => {
    expect(HOUSE_MINOR).toBe(42);
    expect(HOUSE_MEMBERS_MINOR).toBe(43);
    expect(SESSION_PROTOCOL.minor).toBeGreaterThanOrEqual(HOUSE_MEMBERS_MINOR);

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

    expect(OPERATION_SAFETY['house.permissions.set']).toEqual({ destructive: false, retry: 'receipt' });
    expect(resendAfterNotFound('house.permissions.set')).toBe(true);
  });

  it('excludes all House ops from assistant settings tools and allows only member House ops for members', () => {
    const allowlist = createOperationAllowlist();
    for (const op of [...HOUSE_API_OPS, 'house.watch']) {
      expect(assistantSetting(op), op).toEqual({ access: 'none' });
      // Owner enrolled sessions resolve every House op.
      expect(allowlist.resolve(op, { enrolled: true, member: false }).ok, op).toBe(true);
    }
    for (const op of MEMBER_HOUSE_OPS) {
      expect(allowlist.resolve(op, { enrolled: true, member: true }).ok, op).toBe(true);
      expect(allowlist.resolve(op, { enrolled: true, member: true, admin: true }).ok, op).toBe(true);
    }
    for (const op of OWNER_ONLY_HOUSE_OPS) {
      expect(allowlist.resolve(op, { enrolled: true, member: true }).ok, op).toBe(false);
      // Admins cannot manage House or set House permissions either.
      expect(allowlist.resolve(op, { enrolled: true, member: true, admin: true }).ok, op).toBe(false);
    }
  });
});
