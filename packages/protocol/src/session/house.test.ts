import { describe, expect, it } from 'vitest';
import { assistantSetting } from './assistant-settings/index.js';
import { HouseWatchInput, HouseWatchOutput } from './house.js';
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
  HOUSE_INVENTORY_MINOR,
  HOUSE_MEMBERS_MINOR,
  HOUSE_MINOR,
  HOUSE_PRESENCE_ALERTS_MINOR,
  HOUSE_SCENES_MINOR,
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
  'house.remove',
  'house.rooms.set',
  'house.devices.set',
  'house.people.set',
  'house.permissions.set',
  'house.presence',
  'house.presence.set',
  'house.image',
] as const;

const HOUSE_INVENTORY_API_OPS = [
  'house.inventory.read',
  'house.inventory.refresh',
  'house.inventory.token',
  'house.inventory.decide',
  'house.inventory.related',
] as const;

describe('Whombat House protocol surface (minors 42 to 46)', () => {
  it('registers all House API ops and the ephemeral house.watch session op', () => {
    expect(HOUSE_MINOR).toBe(42);
    expect(HOUSE_MEMBERS_MINOR).toBe(44);
    expect(HOUSE_SCENES_MINOR).toBe(46);
    expect(HOUSE_PRESENCE_ALERTS_MINOR).toBe(47);
    expect(SESSION_PROTOCOL.minor).toBeGreaterThanOrEqual(HOUSE_PRESENCE_ALERTS_MINOR);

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
  });

  it('excludes all House ops from assistant settings tools and allows only member House ops for members', () => {
    const allowlist = createOperationAllowlist();
    for (const op of [...HOUSE_API_OPS, ...HOUSE_INVENTORY_API_OPS, 'house.watch']) {
      expect(assistantSetting(op), op).toEqual({ access: 'none' });
      // Owner enrolled sessions resolve every House op.
      expect(allowlist.resolve(op, { enrolled: true, member: false }).ok, op).toBe(true);
    }
    for (const op of MEMBER_HOUSE_OPS) {
      expect(allowlist.resolve(op, { enrolled: true, member: true }).ok, op).toBe(true);
      expect(allowlist.resolve(op, { enrolled: true, member: true, admin: true }).ok, op).toBe(true);
    }
    // Members never receive the owner's management ops or the inventory.
    for (const op of [...OWNER_ONLY_HOUSE_OPS, ...HOUSE_INVENTORY_API_OPS]) {
      expect(allowlist.resolve(op, { enrolled: true, member: true }).ok, op).toBe(false);
      // Admins cannot manage House or set House permissions either.
      expect(allowlist.resolve(op, { enrolled: true, member: true, admin: true }).ok, op).toBe(false);
    }
  });

  it('registers all five House inventory ops at minor 45 with token marked secret and never resent', () => {
    expect(HOUSE_INVENTORY_MINOR).toBe(45);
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
    expect(OPERATION_SAFETY['house.inventory.decide']).toEqual({ destructive: false, retry: 'receipt' });
  });
});
